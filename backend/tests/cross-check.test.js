// Đối chiếu chéo 2 lời giải mù: test ma trận verdict + orchestrator.
// Nguyên tắc bất biến: không kết luận thay GV, tối đa `review`, không bịa khi thiếu nguồn.
import test from "node:test";
import assert from "node:assert";
import { crossCheckSolution } from "../src/modules/crossCheck/crossCheck.js";
import { runCrossCheck } from "../src/modules/crossCheck/runCrossCheck.js";
import { createMockProvider } from "../src/modules/aiReview/provider.js";

const solved = (answer, reasoningSummary = "vì đề cho như vậy") => ({
  status: "solved",
  answer,
  reasoningSummary,
  verificationMethod: "model-reasoning",
  warnings: [],
});
const notSure = (status = "ambiguous") => ({
  status,
  answer: null,
  reasoningSummary: "không đủ căn cứ",
  verificationMethod: "model-reasoning",
  warnings: [],
});

test("crossCheck: 2 model cùng khớp GV -> match, KHÔNG tạo finding", () => {
  const c = crossCheckSolution({ primary: solved("A"), secondary: solved("A"), expectedAnswer: "A" });
  assert.equal(c.verdict, "match");
  assert.equal(c.severity, null);
  assert.equal(c.category, "ai_cross_match");
});

test("crossCheck: 2 model cùng lệch GV -> mismatch/review, chỉ gợi ý chứ không khẳng định", () => {
  const c = crossCheckSolution({ primary: solved("B"), secondary: solved("B"), expectedAnswer: "A" });
  assert.equal(c.verdict, "mismatch");
  assert.equal(c.severity, "review");
  assert.equal(c.suggested_answer, "B");
  assert.match(c.fix_suggestion, /KHÔNG đủ căn cứ|kiểm tra lại/i);
});

test("crossCheck: solver code khớp GV trong khi 2 model cùng lệch -> hạ xuống hint", () => {
  const c = crossCheckSolution({
    primary: solved("B"), secondary: solved("B"), expectedAnswer: "A",
    codeResult: { matchLetter: "A", value: 42 },
  });
  assert.equal(c.verdict, "model_error");
  assert.equal(c.severity, "hint");
  assert.match(c.evidence, /solver code/i);
});

test("crossCheck: 1 model khớp, 1 model không kết luận -> partial/hint, không đủ 2 nguồn", () => {
  const c = crossCheckSolution({ primary: solved("A"), secondary: notSure(), expectedAnswer: "A" });
  assert.equal(c.verdict, "partial");
  assert.equal(c.severity, "hint");
  assert.equal(c.suggested_answer, "");
});

test("crossCheck: 2 model bất đồng -> disagree/review, không chọn bên đúng", () => {
  const c = crossCheckSolution({ primary: solved("B"), secondary: solved("C"), expectedAnswer: "A" });
  assert.equal(c.verdict, "disagree");
  assert.equal(c.severity, "review");
  assert.match(c.fix_suggestion, /không kết luận thay GV/i);
});

test("crossCheck: đề không đáp án, 2 model cùng chọn -> suggest/hint (GV chốt)", () => {
  const c = crossCheckSolution({ primary: solved("C"), secondary: solved("C"), expectedAnswer: "" });
  assert.equal(c.verdict, "suggest");
  assert.equal(c.severity, "hint");
  assert.equal(c.suggested_answer, "C");
  assert.match(c.fix_suggestion, /GV xác nhận/i);
});

test("crossCheck: cả 2 không giải được -> needs_review, KHÔNG bịa finding", () => {
  const c = crossCheckSolution({ primary: notSure("insufficient_information"), secondary: notSure("unsupported"), expectedAnswer: "A" });
  assert.equal(c.verdict, "needs_review");
  assert.equal(c.severity, null);
  assert.equal(c.suggested_answer, "");
});

test("runCrossCheck: chạy 2 model, gọi trọng tài khi lệch, cộng usage/cost đúng", async () => {
  let adjudicatorCalls = 0;
  const primary = createMockProvider(solved("B"));
  const secondary = createMockProvider(solved("C"));
  const adjudicator = {
    name: "adjudicator-mock",
    async completeJSON() {
      adjudicatorCalls++;
      return {
        text: JSON.stringify({ verdict: "inconclusive", suggested_answer: "", evidence_vi: "hai bên đều có lý", citation: "" }),
        inputTokens: 100, outputTokens: 20, cachedInputTokens: 0, latencyMs: 5,
      };
    },
  };
  const q = { id: "q1", _num: 1, content: "2+2=?", opt_a: "4", opt_b: "5", opt_c: "6", opt_d: "7", expected_answer: "A" };
  const out = await runCrossCheck({
    questions: [q],
    primaryProvider: primary,
    secondaryProvider: secondary,
    primaryCfg: { priceIn: 1, priceOut: 2, cacheHitPriceIn: 0.1 },
    secondaryCfg: { priceIn: 0.5, priceOut: 1 },
    adjudicatorProvider: adjudicator,
    adjudicatorCfg: { priceIn: 1, priceOut: 2 },
    adjudicatorMax: 5,
    concurrency: 2,
  });
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].cross.verdict, "disagree");
  assert.equal(out.rows[0].finding.severity, "review");
  assert.equal(adjudicatorCalls, 1);
  assert.equal(out.adjudicated, 1);
  assert.equal(out.usage.primary.calls, 1);
  assert.equal(out.usage.secondary.calls, 1);
  assert.equal(out.usage.adjudicator.calls, 1);
  assert.ok(out.totalCostUSD > 0);
});

test("runCrossCheck: 2 model khớp GV -> KHÔNG gọi trọng tài", async () => {
  let adjudicatorCalls = 0;
  const out = await runCrossCheck({
    questions: [{ id: "q1", _num: 1, content: "1+1=?", opt_a: "2", opt_b: "3", opt_c: "4", opt_d: "5", expected_answer: "A" }],
    primaryProvider: createMockProvider(solved("A")),
    secondaryProvider: createMockProvider(solved("A")),
    adjudicatorProvider: { name: "adj", async completeJSON() { adjudicatorCalls++; return { text: "{}" }; } },
    adjudicatorMax: 5,
  });
  assert.equal(out.rows[0].cross.verdict, "match");
  assert.equal(out.rows[0].finding, null);
  assert.equal(adjudicatorCalls, 0);
});

test("runCrossCheck: trọng tài alternative_correct thì giữ review + gắn gợi ý, không tự nâng blocker", async () => {
  const primary = createMockProvider(solved("B"));
  const secondary = createMockProvider(solved("B"));
  const adjudicator = {
    name: "adj",
    async completeJSON() {
      return {
        text: JSON.stringify({ verdict: "alternative_correct", suggested_answer: "B", evidence_vi: "SGK trang 12 định nghĩa khác", citation: "[Nguồn 1]" }),
        inputTokens: 50, outputTokens: 10, latencyMs: 3,
      };
    },
  };
  const out = await runCrossCheck({
    questions: [{ id: "q1", _num: 1, content: "c", opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d", expected_answer: "A" }],
    primaryProvider: primary, secondaryProvider: secondary,
    adjudicatorProvider: adjudicator, adjudicatorMax: 5,
  });
  assert.equal(out.rows[0].cross.verdict, "mismatch");
  assert.equal(out.rows[0].cross.severity, "review");
  assert.equal(out.rows[0].cross.suggested_answer, "B");
  assert.match(out.rows[0].cross.evidence, /Trọng tài/);
});

test("runCrossCheck: vượt ngân sách -> bỏ qua có lý do, không âm thầm coi đã kiểm", async () => {
  const questions = Array.from({ length: 3 }, (_, i) => ({
    id: `q${i}`, _num: i + 1, content: "c", opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d", expected_answer: "A",
  }));
  const out = await runCrossCheck({
    questions,
    primaryProvider: createMockProvider(solved("A")),
    secondaryProvider: createMockProvider(solved("A")),
    primaryCfg: { priceIn: 1, priceOut: 1 },
    secondaryCfg: { priceIn: 1, priceOut: 1 },
    maxCostUSD: 1e-12,
    concurrency: 1,
  });
  assert.ok(out.stopped);
  assert.ok(out.stopReason.length > 0);
  assert.ok(out.skipped.length > 0);
});
