import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { reviewQuestions } from "../src/modules/aiReview/review.js";
import { parseAiResponse } from "../src/modules/aiReview/schema.js";
import { createMockProvider } from "../src/modules/aiReview/provider.js";
import { solveOne } from "../src/modules/independentSolver/solver.js";
import { validateSolution } from "../src/modules/independentSolver/schema.js";
import { compareSolution } from "../src/modules/independentSolver/compare.js";
import { crossCheckSolution } from "../src/modules/crossCheck/crossCheck.js";
import { runCrossCheck } from "../src/modules/crossCheck/runCrossCheck.js";
import { adjudicate } from "../src/modules/crossCheck/adjudicate.js";
import { aggregate } from "../src/modules/aggregator/aggregator.js";
import { solveNumeric } from "../src/modules/solver/solver.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SOLVE_PY = path.resolve(__dirname, "..", "sandbox", "solve.py");

test("solve.py & solveNumeric: blocks exponent bomb, skips '3x - 5 = 1' and '2024-2025:'", async () => {
  const pyBin = process.env.PYTHON_BIN || (process.platform === "win32" ? "python" : "python3");
  const bomb = spawnSync(pyBin, [SOLVE_PY, JSON.stringify({ content: "Tính 9^9^9^9?" })], { encoding: "utf8", timeout: 2000 });
  assert.equal(bomb.status, 0);
  assert.equal(JSON.parse(bomb.stdout.trim()).value, null, "Exponent bomb must return null quickly");

  const alg = await solveNumeric({ content: "Giải phương trình 3x - 5 = 1", opt_a: "-15", opt_b: "2", opt_c: "3", opt_d: "4" });
  assert.equal(alg.value, null, "3x - 5 must not evaluate to 3*(-5) = -15");

  const dateR = await solveNumeric({ content: "2024-2025: Đâu là thủ đô?", opt_a: "-1", opt_b: "Hà Nội", opt_c: "Huế", opt_d: "Đà Nẵng" });
  assert.equal(dateR.value, null, "Year range 2024-2025 must not evaluate to -1");
});

test("aiReview: does not double-count REVIEW_SYSTEM tokens on RAG batches and treats JSON 'null' as LLM_BAD_JSON", async () => {
  assert.throws(() => parseAiResponse("null"), (e) => e.code === "LLM_BAD_JSON");
  assert.doesNotThrow(() => parseAiResponse('  ```json\n{"findings": []}\n```  '));

  let calls = 0;
  const p = createMockProvider(() => {
    calls++;
    return calls === 1 ? "null" : { findings: [] };
  });
  const qs = [{ _num: 1, content: "Câu hỏi 1?", opt_a: "A", opt_b: "B", opt_c: "C", opt_d: "D" }];
  const refProvider = async () => [{ id: "c1", title: "Tin 10", chapter: "B1", page: 10, content: "Nội dung tham khảo SGK dài vừa đủ ".repeat(15) }];
  const out = await reviewQuestions({
    questions: qs,
    provider: p,
    refProvider,
    cfg: { maxQuestions: 5, maxInputTokens: 2000, maxOutputTokens: 800, timeoutMs: 5000, priceIn: 0, priceOut: 0 },
  });
  assert.equal(calls, 2, `Expected retry on JSON 'null' without double-counted token skip; skipped=${JSON.stringify(out.skipped)}`);
});

test("independentSolver: no false BLIND_LEAK when answer appears in question options, rejects failed+answer, validates questionNumber", async () => {
  const p = createMockProvider({ status: "solved", answer: "Hà Nội", questionNumber: 99, reasoningSummary: "Theo kiến thức địa lý", verificationMethod: "model-reasoning" });
  const q = { _num: 1, content: "Thủ đô của Việt Nam là gì?", opt_a: "Hà Nội", opt_b: "Huế", opt_c: "Đà Nẵng", opt_d: "Cần Thơ", expected_answer: "Hà Nội" };
  const res = await solveOne({ question: q, provider: p });
  assert.ok(res.solution, `False BLIND_LEAK or error: ${JSON.stringify(res.skipped || res.error)}`);
  assert.equal(res.solution.questionNumber, 1, "Must keep batch questionNumber 1 instead of hallucinated 99");

  assert.throws(() => validateSolution({ status: "failed", answer: "A", reasoningSummary: "r", verificationMethod: "model-reasoning" }), (e) => e.code === "LLM_BAD_JSON");

  assert.equal(compareSolution({ questionNumber: 1, status: "solved", answer: "B. 4" }, "B").verdict, "match");
});

test("crossCheck & adjudicate & runCrossCheck: Unicode normLetter, incremental spentUSD, essay alternative_correct", async () => {
  const cc = crossCheckSolution({
    primary: { status: "solved", answer: "Có 2 phương án đúng", reasoningSummary: "r1" },
    secondary: { status: "solved", answer: "Có 2 phương án đúng", reasoningSummary: "r2" },
    expectedAnswer: "Cần kiểm tra lại",
  });
  assert.notEqual(cc.verdict, "match", "Vietnamese 'Có...' and 'Cần...' must NOT be normalized to letter 'C'");

  const noKeyMcq = crossCheckSolution({
    primary: { status: "solved", answer: "A", reasoningSummary: "r1" },
    secondary: { status: "solved", answer: "A. 4", reasoningSummary: "r2" },
    expectedAnswer: "",
  });
  assert.equal(noKeyMcq.verdict, "suggest", "MCQ without expectedAnswer should match 'A' and 'A. 4'");

  const adj = await adjudicate({
    question: { content: "Viết định nghĩa?", expected_answer: "Định nghĩa 1" },
    primary: { status: "solved", answer: "Định nghĩa 2" },
    secondary: { status: "solved", answer: "Định nghĩa 2" },
    expectedAnswer: "Định nghĩa 1",
    provider: createMockProvider({ verdict: "alternative_correct", suggested_answer: "Định nghĩa 2", evidence_vi: "Theo SGK [Nguồn 1]" }),
  });
  assert.equal(adj.suggested_answer, "Định nghĩa 2");

  // Incremental spentUSD check: 3 mismatched questions with expensive adjudicator should NOT prematurely halt at O(k^2)
  const qs = Array.from({ length: 3 }, (_, i) => ({ _num: i + 1, id: `q${i}`, content: `Q${i}`, opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4", expected_answer: "A" }));
  const m1 = createMockProvider({ status: "solved", answer: "B", reasoningSummary: "r", verificationMethod: "model-reasoning" });
  const m2 = createMockProvider({ status: "solved", answer: "B", reasoningSummary: "r", verificationMethod: "model-reasoning" });
  const adjP = createMockProvider({ verdict: "alternative_correct", suggested_answer: "B", evidence_vi: "ok" });
  const rc = await runCrossCheck({
    questions: qs,
    primaryProvider: m1,
    secondaryProvider: m2,
    adjudicatorProvider: adjP,
    primaryCfg: { priceIn: 0, priceOut: 0, maxInputTokens: 5000, maxOutputTokens: 500, timeoutMs: 5000 },
    secondaryCfg: { priceIn: 0, priceOut: 0, maxInputTokens: 5000, maxOutputTokens: 500, timeoutMs: 5000 },
    adjudicatorCfg: { priceIn: 1000, priceOut: 1000, maxOutputTokens: 500, timeoutMs: 5000 }, // ~0.40 USD/call -> O(k^2) would hit 1.5 USD early, linear stays ~1.20 USD
    concurrency: 1,
    maxCostUSD: 1.5,
  });
  const expectedSingleTotal = rc.usage.primary.costUSD + rc.usage.secondary.costUSD + rc.usage.adjudicator.costUSD;
  assert.equal(rc.rows.length, 3, `Expected all 3 rows processed linearly, got ${rc.rows.length} (stopped: ${rc.stopReason})`);
  assert.ok(Math.abs(rc.totalCostUSD - expectedSingleTotal) < 1e-9);
});

test("aggregator: normalizes expected_answer, keeps solveBlind without key, caps group N, attaches SGK citations + OCR warning", () => {
  const q = { content: "2+2=?", opt_a: "3", opt_b: "4", opt_c: "5", opt_d: "6", expected_answer: "b." };
  const resNorm = aggregate(q, { group_kind: "T" }, [], { solver: { value: 4, steps: "2+2=4", method: "computed", matchLetter: "B" } });
  assert.ok(!resNorm.some((f) => f.category === "dap_an_sai"), `False blocker on 'b.' vs 'B': ${JSON.stringify(resNorm)}`);

  const qNoKey = { content: "1+1=?", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4", expected_answer: "" };
  const resBlind = aggregate(qNoKey, { group_kind: "H" }, [], { llm: { answer: "B", steps: "1+1=2", confidence: "vừa", isQuestion: true } });
  assert.ok(resBlind.some((f) => f.category === "goi_y_dap_an" && f.suggested_answer === "B"), `solveBlind dropped: ${JSON.stringify(resBlind)}`);

  const resN = aggregate({ content: "Q?", expected_answer: "A" }, { group_kind: "N" }, [], {
    llm: { severity: "blocker", category: "dap_an_sai", evidence: "Sai", fix_suggestion: "Sửa" },
  });
  assert.equal(resN[0].severity, "review");

  const resSgk = aggregate(
    { content: "Phần mềm độc hại là gì?", opt_a: "A", opt_b: "B", opt_c: "C", opt_d: "D", expected_answer: "A" },
    { group_kind: "N" },
    [],
    {
      llm: { severity: "review", category: "thuat_ngu_khong_chuan_sgk", evidence: "Lệch SGK [Nguồn 2]", fix_suggestion: "Sửa theo SGK" },
      citations: [
        { title: "SGK A", chapter: "C1", page: 10, page_source: "real", text_source: "text_layer", content: "Định nghĩa A" },
        { title: "SGK B", chapter: "C2", page: 44, page_source: "real", text_source: "ocr", content: "Phần mềm độc hại là phần mềm viết ra với ý đồ xấu." },
      ],
    }
  );
  assert.ok(resSgk[0].source_reference?.includes("SGK B"), `Expected [Nguồn 2] SGK B, got: ${resSgk[0].source_reference}`);
  assert.match(resSgk[0].source_reference, /OCR/i);
});
