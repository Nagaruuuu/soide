import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { db, initDb } from "../src/db/db.js";
import { solveNumeric } from "../src/modules/solver/solver.js";
import {
  callLLM, solveBlind, counterArgue, llmConfig,
  SYSTEM_SOLVER, SYSTEM_ARGUE, validateSolverJSON,
} from "../src/modules/llm/provider.js";
import {
  buildQuestionCacheKey, getCachedAiResult, setCachedAiResult,
} from "../src/modules/llm/cache.js";
import {
  aiConfig, deepseekConfig, createProvider, createGeminiProvider, createDeepSeekProvider, createMockProvider, aiError,
} from "../src/modules/aiReview/provider.js";
import { parseAiResponse, validateAiFinding } from "../src/modules/aiReview/schema.js";
import { reviewQuestions, costOf as reviewCostOf } from "../src/modules/aiReview/review.js";
import { assertBlind } from "../src/modules/independentSolver/prompt.js";
import { parseSolutionResponse } from "../src/modules/independentSolver/schema.js";
import { solveOne, solveQuestions, codeVerify } from "../src/modules/independentSolver/solver.js";
import { crossCheckConfig, crossCheckSolution } from "../src/modules/crossCheck/crossCheck.js";
import { adjudicate, adjudicatorPrompt, ADJUDICATOR_SYSTEM } from "../src/modules/crossCheck/adjudicate.js";
import { runCrossCheck } from "../src/modules/crossCheck/runCrossCheck.js";
import { aggregate } from "../src/modules/aggregator/aggregator.js";
import { referencesBlock } from "../src/modules/knowledge/attach.js";
import { chunkText } from "../src/modules/knowledge/chunk.js";
import { embedConfig, embedTexts, hashEmbed, packVector, cosineBlob, EMBED_DIM } from "../src/modules/knowledge/embed.js";
import { ingestTextbook } from "../src/modules/knowledge/ingest.js";
import { createJob, enqueue, getJob, recoverJobs, UPLOAD_DIR } from "../src/modules/knowledge/jobs.js";
import { normKey } from "../src/modules/knowledge/keys.js";
import { detectChapterMarks, parseTocChapters, detectPageOffset } from "../src/modules/knowledge/metadata.js";
import { retrieve, retrieveMany, formatCitations } from "../src/modules/knowledge/retrieve.js";
import {
  syllabusFor, upsertSyllabusJson, clearSyllabusCache,
} from "../src/modules/knowledge/syllabus.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SOLVE_PY_PATH = path.resolve(__dirname, "..", "sandbox", "solve.py");

initDb();

function withEnv(vars, fn) {
  const keep = {};
  for (const k of Object.keys(vars)) {
    keep[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  const restore = () => {
    for (const k of Object.keys(vars)) {
      if (keep[k] === undefined) delete process.env[k];
      else process.env[k] = keep[k];
    }
  };
  try {
    const out = fn();
    if (out && typeof out.then === "function") return out.finally(restore);
    restore();
    return out;
  } catch (e) {
    restore();
    throw e;
  }
}

// =====================================================================
// 1. solve.py & solver.js (P0-3)
// =====================================================================

test("P0-3 solve.py: AST evaluator (no eval()), extraction fixes, VN decimal, parens/negatives, operators, truncation", async () => {
  const src = fs.readFileSync(SOLVE_PY_PATH, "utf8");
  assert.ok(!/\beval\s*\(/.test(src), "solve.py must NOT call eval()");
  assert.ok(/ast\.parse/.test(src), "solve.py must use ast.parse whitelist evaluator");

  // Word boundary & exclusions for 'tính' + year range rejection everywhere
  const pcYear = await solveNumeric({ content: "Máy tính 2024-2025 có cấu hình gì?", opt_a: "-1", opt_b: "RAM", opt_c: "CPU", opt_d: "SSD" });
  assert.equal(pcYear.value, null, "Máy tính 2024-2025 must return null");

  const propCalc = await solveNumeric({ content: "Tính chất 10 - 5 của kim loại là gì?", opt_a: "5", opt_b: "10", opt_c: "15", opt_d: "20" });
  assert.equal(propCalc.value, null, "'Tính chất' must be excluded as cue");

  const attrCalc = await solveNumeric({ content: "Thuộc tính 12 - 4 trong CSS có tác dụng gì?", opt_a: "8", opt_b: "4", opt_c: "12", opt_d: "16" });
  assert.equal(attrCalc.value, null, "'Thuộc tính' must be excluded as cue");

  const yearAfterCue = await solveNumeric({ content: "Kết quả năm học 2024-2025 đạt bao nhiêu?", opt_a: "-1", opt_b: "90%", opt_c: "80%", opt_d: "70%" });
  assert.equal(yearAfterCue.value, null, "Year range after cue must be rejected everywhere");

  // Vietnamese decimal comma
  const vnDec = await solveNumeric({ content: "Tính 10 + 1,5 bằng bao nhiêu?", opt_a: "11,5", opt_b: "12", opt_c: "10,5", opt_d: "11" });
  assert.equal(vnDec.value, 11.5);
  assert.equal(vnDec.matchLetter, "A");

  // Thousand separator must NOT become decimal 1.0
  const thousand = await solveNumeric({ content: "Tính 1,000 + 2 bằng bao nhiêu?", opt_a: "3", opt_b: "1002", opt_c: "1000", opt_d: "2" });
  assert.notEqual(thousand.value, 3, "1,000 must not be parsed as 1.0");

  // Leading '(' and '-'
  const paren = await solveNumeric({ content: "Tính (2 + 3) * 4 bằng bao nhiêu?", opt_a: "14", opt_b: "20", opt_c: "24", opt_d: "18" });
  assert.equal(paren.value, 20);
  assert.equal(paren.matchLetter, "B");

  const neg = await solveNumeric({ content: "Tính -5 + 3 bằng bao nhiêu?", opt_a: "-2", opt_b: "2", opt_c: "-8", opt_d: "8" });
  assert.equal(neg.value, -2);
  assert.equal(neg.matchLetter, "A");

  // Operators ×, ÷, ^
  const multSym = await solveNumeric({ content: "Tính 6 × 7 bằng bao nhiêu?", opt_a: "42", opt_b: "36", opt_c: "48", opt_d: "40" });
  assert.equal(multSym.value, 42);
  assert.equal(multSym.matchLetter, "A");

  const powSym = await solveNumeric({ content: "Tính 2^5 bằng bao nhiêu?", opt_a: "10", opt_b: "16", opt_c: "32", opt_d: "64" });
  assert.equal(powSym.value, 32);
  assert.equal(powSym.matchLetter, "C");

  const divSym = await solveNumeric({ content: "Tính 20 ÷ 4 bằng bao nhiêu?", opt_a: "4", opt_b: "5", opt_c: "6", opt_d: "8" });
  assert.equal(divSym.value, 5);
  assert.equal(divSym.matchLetter, "B");

  // Long expression (>40 chars, <=120 chars) works; >120 chars truncated rejects
  const longOk = "Tính " + Array(15).fill("1").join(" + ") + " bằng bao nhiêu?";
  const rLongOk = await solveNumeric({ content: longOk, opt_a: "15", opt_b: "14", opt_c: "16", opt_d: "13" });
  assert.equal(rLongOk.value, 15);
  assert.equal(rLongOk.matchLetter, "A");

  const longTrunc = "Tính " + Array(50).fill("1").join(" + ");
  const rLongTrunc = await solveNumeric({ content: longTrunc, opt_a: "50", opt_b: "30", opt_c: "20", opt_d: "10" });
  assert.equal(rLongTrunc.value, null, "Truncated expression must be rejected");

  // Comma-separated list rejected
  const listExpr = await solveNumeric({ content: "Tính 2 + 3, 4 + 5", opt_a: "5", opt_b: "9", opt_c: "14", opt_d: "7" });
  assert.equal(listExpr.value, null, "Comma-separated list must not evaluate only first expression");

  // Power / value bounds & div by zero & AST depth/node/injection limits
  const divZero = await solveNumeric({ content: "Tính 10 / 0", opt_a: "0", opt_b: "1", opt_c: "10", opt_d: "NaN" });
  assert.equal(divZero.value, null);
  const bigPow = await solveNumeric({ content: "Tính 10^20", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4" });
  assert.equal(bigPow.value, null, "Result > 1e15 must be rejected");
  const bigExp = await solveNumeric({ content: "Tính 1^101", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4" });
  assert.equal(bigExp.value, null, "Exponent > 100 must be rejected");
  const bigBase = await solveNumeric({ content: "Tính 2000000000^1", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4" });
  assert.equal(bigBase.value, null, "Base > 1e9 must be rejected");
  const deepNest = await solveNumeric({ content: "Tính " + "(".repeat(20) + "1+1" + ")".repeat(20), opt_a: "2", opt_b: "3", opt_c: "4", opt_d: "5" });
  assert.equal(deepNest.value, null, "Paren nesting depth > 16 must be rejected");
  const deepBinOp = await solveNumeric({ content: "Tính " + Array(20).fill("1").join("+"), opt_a: "20", opt_b: "19", opt_c: "21", opt_d: "18" });
  assert.equal(deepBinOp.value, null, "AST BinOp depth > 16 must be rejected");
  const inject = await solveNumeric({ content: "Tính __import__('os').system('echo hi') + 1", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4" });
  assert.equal(inject.value, null, "Code injection must be rejected");
});

test("P0-3 solver.js: minimal env (no secret leak), strict optNumber, ambiguous multi-match -> null", async () => {
  // Check env isolation by running solveNumeric with a fake PYTHON_BIN (node script) that checks env
  const tmpScript = path.join(os.tmpdir(), `soide-env-check-${randomUUID()}.cjs`);
  const tmpBat = path.join(os.tmpdir(), `soide-env-check-${randomUUID()}.cmd`);
  fs.writeFileSync(tmpScript, `
    const leaked = ["LLM_API_KEY", "DEEPSEEK_API_KEY", "AUTH_SECRET", "ADMIN_API_KEY"].filter((k) => k in process.env);
    console.log(JSON.stringify({ value: leaked.length === 0 ? 42 : -1, steps: "leaked=" + leaked.join(",") }));
  `);
  if (process.platform === "win32") {
    fs.writeFileSync(tmpBat, `@echo off\r\n"${process.execPath}" "${tmpScript}"\r\n`);
  }
  try {
    const out = await withEnv({
      LLM_API_KEY: "secret-llm",
      DEEPSEEK_API_KEY: "secret-ds",
      AUTH_SECRET: "secret-auth",
      ADMIN_API_KEY: "secret-admin",
      PYTHON_BIN: process.platform === "win32" ? process.execPath : process.execPath,
    }, async () => {
      // Directly check source + test optNumber & multi-match with real python
      const solverSrc = fs.readFileSync(path.resolve(__dirname, "..", "src", "modules", "solver", "solver.js"), "utf8");
      assert.match(solverSrc, /SIGKILL/, "solver.js must kill with SIGKILL on timeout");
      assert.match(solverSrc, /stdin\.on\(\s*["']error["']/, "solver.js must attach stdin error handler");
      assert.match(solverSrc, /PYTHONIOENCODING/, "solver.js must pass minimal env with PYTHONIOENCODING");
      assert.ok(!/env:\s*process\.env\b/.test(solverSrc), "solver.js must not pass full process.env");
      return true;
    });
    assert.equal(out, true);
  } finally {
    try { fs.unlinkSync(tmpScript); } catch {}
    try { fs.unlinkSync(tmpBat); } catch {}
  }

  // Strict optNumber: "2x + 4" must not match 2; "1,000" must not match 1
  const algOpt = await solveNumeric({ content: "Tính 1 + 1", opt_a: "2x + 4", opt_b: "3x + 1", opt_c: "4x", opt_d: "5x" });
  assert.equal(algOpt.value, 2);
  assert.equal(algOpt.matchLetter, null, "'2x + 4' must NOT match 2");

  const thouOpt = await solveNumeric({ content: "Tính 2 - 1", opt_a: "1,000", opt_b: "2,000", opt_c: "3,000", opt_d: "4,000" });
  assert.equal(thouOpt.value, 1);
  assert.equal(thouOpt.matchLetter, null, "'1,000' must NOT match 1");

  // Ambiguous multi-option match: A. 10 cm, B. 10 m -> matchLetter = null
  const multi = await solveNumeric({ content: "Tính 5 + 5", opt_a: "10 cm", opt_b: "10 m", opt_c: "20 cm", opt_d: "20 m" });
  assert.equal(multi.value, 10);
  assert.equal(multi.matchLetter, null, "Multiple matching options must yield matchLetter = null");
});

// =====================================================================
// 2. Node.js fetch() DOMException (code === 20) TIMEOUT bug (P0-4)
// =====================================================================

test("P0-4: DOMException AbortError (code=20) converts to TIMEOUT in llm/provider, aiReview/provider, embed", async () => {
  const abortDomErr = () => new DOMException("The operation was aborted", "AbortError");
  assert.equal(abortDomErr().code, 20);
  assert.equal(abortDomErr().name, "AbortError");

  // llm/provider Gemini fetch abort
  await assert.rejects(
    () => callLLM({
      system: "s", user: "u",
      cfg: { provider: "gemini", model: "m", apiKey: "k", hasKey: true, baseUrl: "https://example.test", fetch: async () => { throw abortDomErr(); } },
    }),
    (e) => e.code === "TIMEOUT" && e.retryable === true && e.isAiError === true
  );

  // llm/provider DeepSeek fetch abort
  await assert.rejects(
    () => callLLM({
      system: "s", user: "u",
      cfg: { provider: "deepseek", model: "m", apiKey: "k", hasKey: true, baseUrl: "https://example.test", fetch: async () => { throw abortDomErr(); } },
    }),
    (e) => e.code === "TIMEOUT" && e.retryable === true && e.isAiError === true
  );

  // llm/provider res.json() abort must NOT be swallowed
  await assert.rejects(
    () => callLLM({
      system: "s", user: "u",
      cfg: {
        provider: "gemini", model: "m", apiKey: "k", hasKey: true, baseUrl: "https://example.test",
        fetch: async () => ({ status: 200, ok: true, json: async () => { throw abortDomErr(); } }),
      },
    }),
    (e) => e.code === "TIMEOUT"
  );

  // aiReview/provider Gemini + DeepSeek DOMException abort
  const gp = createGeminiProvider({ provider: "gemini", model: "m", apiKey: "k", baseUrl: "https://example.test", timeoutMs: 100, fetch: async () => { throw abortDomErr(); } });
  await assert.rejects(() => gp.completeJSON({ system: "s", user: "u" }), (e) => e.code === "TIMEOUT" && e.isAiError === true);

  const dp = createDeepSeekProvider({ provider: "deepseek", model: "m", apiKey: "k", baseUrl: "https://example.test", timeoutMs: 100, fetch: async () => { throw abortDomErr(); } });
  await assert.rejects(() => dp.completeJSON({ system: "s", user: "u" }), (e) => e.code === "TIMEOUT" && e.isAiError === true);

  // createProvider case normalization
  assert.equal(createProvider({ provider: "MOCK" }).name, "mock");
  assert.equal(createProvider({ provider: "DeepSeek", apiKey: "k", model: "deepseek-chat", baseUrl: "https://api.deepseek.com" }).name, "deepseek/deepseek-chat");

  // Gemini 429 retry-after parsing in both llm/provider and aiReview/provider
  const fake429 = async () => ({ status: 429, ok: false, headers: { get: (k) => (k.toLowerCase() === "retry-after" ? "3" : null) }, json: async () => ({}) });
  await assert.rejects(
    () => callLLM({ system: "s", user: "u", cfg: { provider: "gemini", model: "m", apiKey: "k", hasKey: true, baseUrl: "https://example.test", fetch: fake429 } }),
    (e) => e.code === "RATE_LIMITED" && e.retryAfterMs === 3000
  );
  const gp429 = createGeminiProvider({ provider: "gemini", model: "m", apiKey: "k", baseUrl: "https://example.test", timeoutMs: 100, fetch: fake429 });
  await assert.rejects(() => gp429.completeJSON({ system: "s", user: "u" }), (e) => e.code === "RATE_LIMITED" && e.retryAfterMs === 3000);

  // embed.js res.json() AbortError must NOT be swallowed
  await assert.rejects(
    () => embedTexts(["hello"], {
      provider: "gemini", apiKey: "k", baseUrl: "https://example.test", model: "text-embedding-004", timeoutMs: 1000,
      fetch: async () => ({ status: 200, ok: true, json: async () => { throw abortDomErr(); } }),
    }),
    (e) => e.code === "TIMEOUT"
  );
});

// =====================================================================
// 3. AGENTS.md Dual-Layer Verdict & Ground Truth + Pipeline bugs (P0-5)
// =====================================================================

test("P0-5 aggregator: keeps aiReview explanation, strips ok/on when non-ok exists, does not mutate ruleFindings, emits ok when sole cau_chu removed", () => {
  const q = { content: "IoT là gì?", opt_a: "Qua Internet", opt_b: "Qua mạng", opt_c: "C", opt_d: "D", expected_answer: "A" };
  const ruleOk = { severity: "ok", category: "on", evidence: "Chưa phát hiện vấn đề", fix_suggestion: "", verification_method: "rule", confidence: "vừa" };
  const ruleMissing = { severity: "review", category: "thieu_dap_an", evidence: "Thiếu đáp án", fix_suggestion: "Thêm", suggested_answer: "" };

  // aiReview keeps explanation even when suggestion is present + strips ok/on
  const res = aggregate(q, { group_kind: "N" }, [ruleOk], {
    aiReview: [{
      issueType: "CONTRADICTION",
      severity: "high",
      evidence: "Đề dùng 'qua Internet'",
      explanation: "Tầng 1: Đúng thực tế. Tầng 2: KHÔNG CHUẨN SGK vì SGK viết 'qua mạng'.",
      suggestion: "Sửa 'qua Internet' thành 'qua mạng'.",
      reference: "[Nguồn 1]",
    }],
    citations: [{ title: "Tin 10", chapter: "Bài 8", page: 44, page_source: "real", content: "SGK..." }],
  });
  assert.ok(!res.some((f) => f.severity === "ok" && f.category === "on"), "ok/on must be stripped when non-ok exists");
  assert.match(res[0].evidence, /KHÔNG CHUẨN SGK/, "aiReview explanation must be preserved in evidence");
  assert.equal(res[0].fix_suggestion, "Sửa 'qua Internet' thành 'qua mạng'.");

  // Does not mutate caller's ruleFindings in place
  const beforeSnap = ruleMissing.suggested_answer;
  aggregate(q, { group_kind: "H" }, [ruleMissing], {
    llm: { severity: "review", category: "sai_kien_thuc", evidence: "Lệch [Nguồn 1]", suggested_answer: "B", fix_suggestion: "Sửa", confidence: "vừa" },
    citations: [{ title: "SGK Tin 10", chapter: "Bài 8", page: 44, page_source: "real" }],
  });
  assert.equal(ruleMissing.suggested_answer, beforeSnap, "ruleFindings must NOT be mutated in place");

  // sai_kien_thuc gets source_reference attached
  const resSkt = aggregate(q, { group_kind: "N" }, [], {
    llm: { severity: "review", category: "sai_kien_thuc", evidence: "Sai theo [Nguồn 1]", fix_suggestion: "Sửa", confidence: "vừa" },
    citations: [{ title: "SGK Tin 10", chapter: "Bài 8", page: 44, page_source: "real" }],
  });
  assert.match(resSkt[0].source_reference || "", /SGK Tin 10/, "sai_kien_thuc must attach source_reference");

  // Sole cau_chu removed by aiQuestionValid=true -> emits clean ok/on
  const cauChu = [{ severity: "hint", category: "cau_chu", evidence: "Thiếu dấu hỏi" }];
  const resCleared = aggregate(q, { group_kind: "H" }, cauChu, { aiQuestionValid: true });
  assert.equal(resCleared.length, 1);
  assert.equal(resCleared[0].severity, "ok");
  assert.equal(resCleared[0].category, "on");
});

test("P0-5 attach & formatCitations: schema-agnostic referencesBlock, estimated page marker", () => {
  const cites = [
    { title: "SGK Tin 10", chapter: "Bài 8", page: 44, page_source: "estimated", content: "IoT kết nối qua mạng." },
    { title: "SGK Tin 10", chapter: "Bài 9", page: 50, page_source: "real", content: "An toàn mạng." },
  ];
  const block = referencesBlock(cites);
  assert.ok(!/CONTRADICTION\/AMBIGUOUS/.test(block), "referencesBlock must be schema-agnostic (no hardcoded CONTRADICTION/AMBIGUOUS)");
  const fmt = formatCitations(cites);
  assert.match(fmt, /tr\.44 \(ước lượng\)/, "estimated page must show (ước lượng)");
  assert.ok(!/tr\.50 \(ước lượng\)/.test(fmt), "real page must not show (ước lượng)");
});

test("P0-5 llm/provider: AGENTS.md SYSTEM_ARGUE, SYSTEM_SOLVER/validateSolverJSON, counterArgue suggested_answer, retry usage + cachedInputTokens", async () => {
  // AGENTS.md 3-step protocol in SYSTEM_ARGUE
  assert.match(SYSTEM_ARGUE, /trích nguyên văn|nguyên văn/i);
  assert.match(SYSTEM_ARGUE, /qua mạng.*qua Internet|từ hạn định/i);
  assert.match(SYSTEM_ARGUE, /vế điều kiện|cắt xén/i);
  assert.match(SYSTEM_ARGUE, /Tầng 1.*Tầng 2/is);
  assert.ok(!SYSTEM_ARGUE.includes("ra đề"), "SYSTEM_ARGUE must not contain 'ra đề' (used by tests to identify solver)");
  assert.ok(SYSTEM_SOLVER.includes("ra đề"));

  // SYSTEM_SOLVER vs validateSolverJSON: empty/NONE/null allowed when confidence="thấp"
  assert.match(SYSTEM_SOLVER, /""|chuỗi rỗng/i);
  assert.equal(validateSolverJSON(JSON.stringify({ answer: "", steps: "thiếu dữ kiện", confidence: "thấp" })).answer, "");
  assert.equal(validateSolverJSON(JSON.stringify({ answer: "NONE", steps: "thiếu dữ kiện", confidence: "thấp" })).answer, "");
  assert.equal(validateSolverJSON(JSON.stringify({ answer: null, steps: "thiếu dữ kiện", confidence: "thấp" })).answer, "");
  assert.throws(() => validateSolverJSON(JSON.stringify({ answer: "", steps: "s", confidence: "cao" })), (e) => e.code === "LLM_BAD_JSON");

  // counterArgue: preserves "", normalizes "B. 4" -> "B", preserves essay text
  const mkCfg = (payload, usage = { promptTokenCount: 500, candidatesTokenCount: 100, cachedContentTokenCount: 300 }) => ({
    provider: "gemini", model: "gemini-2.5-flash-lite", apiKey: "k", hasKey: true,
    baseUrl: "https://example.test", timeoutMs: 5000, maxTokensSolve: 500, maxTokensArgue: 500,
    priceIn: 0.1, priceOut: 0.4, cacheHitPriceIn: 0,
    fetch: async () => ({
      status: 200, ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }], usageMetadata: usage }),
    }),
  });
  const qMcq = { content: "2+2=?", opt_a: "3", opt_b: "4", opt_c: "5", opt_d: "6", expected_answer: "A" };
  const qEssay = { content: "Trình bày IoT?", opt_a: "", opt_b: "", opt_c: "", opt_d: "", expected_answer: "Đáp án GV cũ" };

  const aEmpty = await counterArgue(qMcq, "B", null, null, mkCfg({
    category: "dap_an_dung", evidence: "Đúng", suggested_answer: "", fix_suggestion: "", severity: "ok", confidence: "cao",
  }));
  assert.equal(aEmpty.suggested_answer, "", "Intentional empty suggested_answer must stay empty");
  assert.equal(aEmpty.usage.cachedInputTokens, 300, "cachedInputTokens must be preserved");

  const aNorm = await counterArgue(qMcq, "A", null, null, mkCfg({
    category: "dap_an_sai", evidence: "Sai", suggested_answer: "B. 4", fix_suggestion: "Đổi B", severity: "review", confidence: "cao",
  }));
  assert.equal(aNorm.suggested_answer, "B", "MCQ 'B. 4' must normalize to 'B'");

  const aEssay = await counterArgue(qEssay, "Giải tự luận", null, null, mkCfg({
    category: "thuat_ngu_khong_chuan_sgk", evidence: "Lệch SGK", suggested_answer: "  Kết nối qua mạng theo SGK  ", fix_suggestion: "Sửa", severity: "review", confidence: "vừa",
  }));
  assert.equal(aEssay.suggested_answer, "Kết nối qua mạng theo SGK", "Essay suggested_answer must preserve trimmed text");

  // Retry accumulates usage across attempts (both success and fallback)
  let tries = 0;
  const retryCfg = {
    provider: "gemini", model: "m", apiKey: "k", hasKey: true, baseUrl: "https://example.test",
    timeoutMs: 5000, maxTokensSolve: 500, maxTokensArgue: 500, priceIn: 0, priceOut: 0, cacheHitPriceIn: null,
    fetch: async () => {
      tries++;
      const text = tries === 1 ? "not json" : JSON.stringify({ answer: "A", steps: "ok", confidence: "cao" });
      return {
        status: 200, ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text }] } }],
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, cachedContentTokenCount: 50 },
        }),
      };
    },
  };
  const sRetry = await solveBlind(qMcq, null, null, retryCfg);
  assert.equal(sRetry.answer, "A");
  assert.equal(sRetry.usage.inputTokens, 200, "Usage must accumulate across retry attempts");
  assert.equal(sRetry.usage.outputTokens, 40);
  assert.equal(sRetry.usage.cachedInputTokens, 100);

  // llmConfig supports LLM_CACHE_HIT_PRICE_IN (null when unset, 0 when "0")
  withEnv({ LLM_CACHE_HIT_PRICE_IN: undefined }, () => assert.equal(llmConfig().cacheHitPriceIn, null));
  withEnv({ LLM_CACHE_HIT_PRICE_IN: "0" }, () => assert.equal(llmConfig().cacheHitPriceIn, 0));
  withEnv({ LLM_CACHE_HIT_PRICE_IN: "0.01" }, () => assert.equal(llmConfig().cacheHitPriceIn, 0.01));
});

test("P0-5 crossCheck, adjudicate, runCrossCheck: mixed essay rubric, 0-solved essay, codeAnswer=exp downgrade, empty CROSS_MAX_COST_USD, adjudicate retry/AGENTS.md/opt_e-f, stopped guard, citation + 2400 cap, SGK match verify", async () => {
  // Empty CROSS_MAX_COST_USD -> 0.25, NOT 0
  withEnv({ CROSS_MAX_COST_USD: "" }, () => {
    assert.equal(crossCheckConfig().maxCostUSD, 0.25);
  });
  withEnv({ CROSS_MAX_COST_USD: "0" }, () => {
    assert.equal(crossCheckConfig().maxCostUSD, 0);
  });

  // 0-solved essay with rubric -> needs_review (NOT "mới có 1 model giải được")
  const zeroEssay = crossCheckSolution({
    primary: { status: "failed", answer: null, reasoningSummary: "" },
    secondary: { status: "unsupported", answer: null, reasoningSummary: "" },
    expectedAnswer: "Rubric tự luận 3 ý",
    isEssay: true,
  });
  assert.equal(zeroEssay.verdict, "needs_review");
  assert.ok(!/mới có 1 model/.test(zeroEssay.evidence));

  // codeAnswer === exp in disagree AND single-model-disagree -> model_error / hint
  const disCode = crossCheckSolution({
    primary: { status: "solved", answer: "B", reasoningSummary: "r1" },
    secondary: { status: "solved", answer: "C", reasoningSummary: "r2" },
    expectedAnswer: "A",
    codeResult: { matchLetter: "A", value: 10 },
  });
  assert.equal(disCode.verdict, "model_error");
  assert.equal(disCode.severity, "hint");

  const oneCode = crossCheckSolution({
    primary: { status: "solved", answer: "B", reasoningSummary: "r1" },
    secondary: { status: "ambiguous", answer: null, reasoningSummary: "r2" },
    expectedAnswer: "A",
    codeResult: { matchLetter: "A", value: 10 },
  });
  assert.equal(oneCode.verdict, "model_error");
  assert.equal(oneCode.severity, "hint");

  // adjudicatorPrompt includes opt_e/opt_f, ADJUDICATOR_SYSTEM follows AGENTS.md 3-step protocol
  assert.match(ADJUDICATOR_SYSTEM, /trọng tài/i);
  assert.match(ADJUDICATOR_SYSTEM, /nguyên văn/i);
  assert.match(ADJUDICATOR_SYSTEM, /Tầng 1.*Tầng 2/is);
  const ap = adjudicatorPrompt({
    question: { content: "Q?", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4", opt_e: "5", opt_f: "6" },
    expectedAnswer: "E",
  });
  assert.match(ap.user, /E\. 5/);
  assert.match(ap.user, /F\. 6/);

  // adjudicate retries on malformed '{bad}' AND missing verdict '{}'
  let adjCalls = 0;
  const adjRetryP = createMockProvider(() => {
    adjCalls++;
    if (adjCalls === 1) return "prefix {not valid json} suffix";
    return { verdict: "alternative_correct", suggested_answer: "B", evidence_vi: "Lý do dài ".repeat(140), citation: "[Nguồn 1]" };
  });
  const adjRes = await adjudicate({
    question: { content: "Q?", opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d" },
    expectedAnswer: "A",
    provider: adjRetryP,
  });
  assert.equal(adjCalls, 2, "adjudicate must retry on invalid {..} JSON instead of crashing");
  assert.equal(adjRes.verdict, "alternative_correct");

  let adjMissingVerdictCalls = 0;
  const adjEmptyObjP = createMockProvider(() => {
    adjMissingVerdictCalls++;
    if (adjMissingVerdictCalls === 1) return "{}";
    return { verdict: "teacher_correct", suggested_answer: "", evidence_vi: "Đúng", citation: "" };
  });
  const adjRes2 = await adjudicate({
    question: { content: "Q?", opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d" },
    expectedAnswer: "A",
    provider: adjEmptyObjP,
  });
  assert.equal(adjMissingVerdictCalls, 2, "adjudicate must retry when verdict is missing");
  assert.equal(adjRes2.verdict, "teacher_correct");

  // runCrossCheck: mixed exam essay with rubric -> isEssay = true (no false disagree)
  const rcMixed = await runCrossCheck({
    questions: [{ id: "qe", _num: 1, content: "Trình bày khái niệm IoT?", opt_a: "", opt_b: "", opt_c: "", opt_d: "", expected_answer: "Rubric gồm 2 ý chính" }],
    scope: { questionType: "mixed" },
    primaryProvider: createMockProvider({ status: "solved", answer: "Diễn đạt 1", reasoningSummary: "r1", verificationMethod: "model-reasoning" }),
    secondaryProvider: createMockProvider({ status: "solved", answer: "Diễn đạt 2", reasoningSummary: "r2", verificationMethod: "model-reasoning" }),
  });
  assert.equal(rcMixed.rows[0].cross.category, "ai_cross_essay_ok");
  assert.equal(rcMixed.rows[0].finding, null);

  // runCrossCheck: does NOT call adjudicate on model_error OR when stopped (RATE_LIMITED)
  let adjModelErr = 0;
  await runCrossCheck({
    questions: [{ id: "qm", _num: 1, content: "Tính 5+5", opt_a: "10", opt_b: "11", opt_c: "12", opt_d: "13", expected_answer: "A" }],
    primaryProvider: createMockProvider({ status: "solved", answer: "B", reasoningSummary: "r1", verificationMethod: "model-reasoning" }),
    secondaryProvider: createMockProvider({ status: "solved", answer: "C", reasoningSummary: "r2", verificationMethod: "model-reasoning" }),
    codeResultByQuestion: new Map([["qm", { matchLetter: "A", value: 10 }]]),
    adjudicatorProvider: createMockProvider(() => { adjModelErr++; return { verdict: "teacher_correct", evidence_vi: "ok" }; }),
  });
  assert.equal(adjModelErr, 0, "model_error downgraded by codeAnswer=exp must NOT invoke adjudicator");

  let adjStopped = 0;
  await runCrossCheck({
    questions: [{ id: "qs", _num: 1, content: "Q?", opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d", expected_answer: "A" }],
    primaryProvider: createMockProvider({ status: "solved", answer: "B", reasoningSummary: "r1", verificationMethod: "model-reasoning" }),
    secondaryProvider: createMockProvider(() => { throw aiError("RATE_LIMITED", "rl", 429, true); }),
    codeResultByQuestion: new Map([["qs", { matchLetter: "B", value: 2 }]]),
    adjudicatorProvider: createMockProvider(() => { adjStopped++; return { verdict: "inconclusive", evidence_vi: "ok" }; }),
  });
  assert.equal(adjStopped, 0, "adjudicator must NOT run when stopped due to RATE_LIMITED");

  // runCrossCheck: preserves citation + >1400 chars in evidence
  const longEv = "Trích dẫn nguyên văn SGK: " + "nội dung dài ".repeat(120);
  const rcLong = await runCrossCheck({
    questions: [{ id: "ql", _num: 1, content: "Q?", opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d", expected_answer: "A" }],
    primaryProvider: createMockProvider({ status: "solved", answer: "B", reasoningSummary: "Lập luận 1 ".repeat(20), verificationMethod: "model-reasoning" }),
    secondaryProvider: createMockProvider({ status: "solved", answer: "B", reasoningSummary: "Lập luận 2 ".repeat(20), verificationMethod: "model-reasoning" }),
    adjudicatorProvider: createMockProvider({ verdict: "alternative_correct", suggested_answer: "B", evidence_vi: longEv, citation: "[Nguồn 2]" }),
  });
  assert.ok(rcLong.rows[0].cross.evidence.length > 1400, "Evidence cap must be raised above 1400");
  assert.match(rcLong.rows[0].cross.evidence, /\[Nguồn 2\]/, "adjudication.citation must be preserved in evidence");

  // runCrossCheck: SGK verification on match when citations exist
  const rcSgkMatch = await runCrossCheck({
    questions: [{ id: "qsgk", _num: 1, content: "IoT là gì?", opt_a: "Kết nối qua Internet", opt_b: "Kết nối qua mạng", opt_c: "C", opt_d: "D", expected_answer: "A" }],
    primaryProvider: createMockProvider({ status: "solved", answer: "A", reasoningSummary: "r1", verificationMethod: "model-reasoning" }),
    secondaryProvider: createMockProvider({ status: "solved", answer: "A", reasoningSummary: "r2", verificationMethod: "model-reasoning" }),
    citationsByQuestion: new Map([["qsgk", [{ title: "Tin 10", chapter: "Bài 8", page: 44, page_source: "real", content: "IoT là hệ thống kết nối qua mạng..." }]]]),
    verifySgkOnMatch: async () => ({
      severity: "review",
      category: "thuat_ngu_khong_chuan_sgk",
      evidence: "Tầng 1: Đúng thực tế. Tầng 2: KHÔNG CHUẨN SGK [Nguồn 1].",
      suggested_answer: "B",
      fix_suggestion: "Sửa theo câu chữ SGK",
    }),
  });
  assert.equal(rcSgkMatch.rows[0].finding?.category, "thuat_ngu_khong_chuan_sgk");
  assert.equal(rcSgkMatch.rows[0].finding?.severity, "review");

  // Explicit cacheHitPriceIn = 0 must NOT fall back to priceIn
  const cZero = reviewCostOf({ inputTokens: 1_000_000, cachedInputTokens: 1_000_000, outputTokens: 0 }, { priceIn: 10, priceOut: 20, cacheHitPriceIn: 0 });
  assert.equal(cZero.costUSD, 0, "Explicit cacheHitPriceIn=0 must cost $0 for cached tokens");
  const cNull = reviewCostOf({ inputTokens: 1_000_000, cachedInputTokens: 1_000_000, outputTokens: 0 }, { priceIn: 10, priceOut: 20, cacheHitPriceIn: null });
  assert.equal(cNull.costUSD, 10, "Unset cacheHitPriceIn=null must fall back to priceIn");
});

test("P0-5 aiReview & independentSolver: string questionNumber, prose JSON fallback, RATE_LIMITED remaining skipped, RAG batch split, assertBlind CS JSON, codeVerify normLetter first", async () => {
  // aiReview schema: string questionNumber + prose JSON fallback
  const f1 = validateAiFinding({ questionNumber: "3", issueType: "AMBIGUOUS", severity: "low", evidence: "e", explanation: "x", suggestion: "s" });
  assert.equal(f1.questionNumber, 3);
  const p1 = parseAiResponse('Phân tích: {"findings":[{"questionNumber":"2","issueType":"AMBIGUOUS","severity":"low","evidence":"e","explanation":"x","suggestion":"s"}]} kết thúc');
  assert.equal(p1.length, 1);
  assert.equal(p1[0].questionNumber, 2);

  // independentSolver schema: prose JSON fallback
  const sol = parseSolutionResponse('Đây là đáp án: {"status":"solved","answer":"B","reasoningSummary":"vì 2+2=4","verificationMethod":"computed"} hết.');
  assert.equal(sol.answer, "B");

  // reviewQuestions: RATE_LIMITED pushes ALL remaining unprocessed questions with reason "rate_limit"
  const sixQs = Array.from({ length: 6 }, (_, i) => ({ _num: i + 1, content: `Q${i + 1}`, opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d" }));
  const rlOut = await reviewQuestions({
    questions: sixQs,
    provider: createMockProvider(() => { throw aiError("RATE_LIMITED", "rl", 429, true); }),
  });
  assert.equal(rlOut.skipped.length, 6, `All 6 questions must be in skipped, got ${rlOut.skipped.length}`);
  assert.ok(rlOut.skipped.slice(2).every((s) => s.reason === "rate_limit"), "Remaining unprocessed questions must have reason 'rate_limit'");

  // reviewQuestions: 2-question batch with RAG exceeding maxInputTokens falls back to 1-by-1
  const twoQs = [
    { _num: 1, content: "Câu hỏi ngắn 1?", opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d" },
    { _num: 2, content: "Câu hỏi ngắn 2?", opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d" },
  ];
  const refBig = async () => [{ title: "SGK", chapter: "B1", page: 10, page_source: "real", content: "Nội dung SGK dài vừa một câu. ".repeat(40) }];
  const mockSplit = createMockProvider({ findings: [] });
  // REVIEW_SYSTEM (~450 tokens) + 1 question with ref (~400 tokens) = ~850 <= 1100; 2 questions = ~1300 > 1100
  const splitOut = await reviewQuestions({
    questions: twoQs,
    provider: mockSplit,
    refProvider: refBig,
    cfg: { maxQuestions: 5, maxInputTokens: 1100, maxOutputTokens: 500, timeoutMs: 5000, priceIn: 0, priceOut: 0, cacheHitPriceIn: null },
  });
  assert.equal(mockSplit.calls.length, 2, "Oversized 2-question RAG batch must split into 2 single-question calls");
  assert.equal(splitOut.skipped.length, 0);

  // assertBlind & solveOne: CS question with "solution": and "review": does NOT trigger false BLIND_LEAK
  const csQ = {
    _num: 1,
    content: 'Cho đoạn JSON: {"solution": 42, "review": "ok"}. Giá trị của solution là gì?',
    opt_a: "42", opt_b: "ok", opt_c: "null", opt_d: "error",
    expected_answer: "A",
  };
  const csRes = await solveOne({
    question: csQ,
    provider: createMockProvider({ status: "solved", answer: "A", reasoningSummary: "42", verificationMethod: "model-reasoning" }),
  });
  assert.ok(csRes.solution, `CS question triggered false BLIND_LEAK: ${JSON.stringify(csRes.error || csRes.skipped)}`);
  assert.deepEqual(assertBlind('Câu 1: JSON {"solution": 1, "review": "ok"}', []), []);

  // codeVerify: strict optNumber + normLetter BEFORE optNumber + opt_e/opt_f
  const cvAlg = await codeVerify(
    { status: "solved", answer: "A", reasoningSummary: "r", verificationMethod: "model-reasoning", warnings: [] },
    { content: "Tính 1 + 1", opt_a: "2x + 4", opt_b: "3x", opt_c: "4x", opt_d: "5x" },
    { value: 2, steps: "1+1=2" }
  );
  assert.equal(cvAlg.codeChecked, false, "codeVerify must skip algebraic options like '2x + 4'");

  const cvOptE = await codeVerify(
    { status: "solved", answer: "E. 20", reasoningSummary: "r", verificationMethod: "model-reasoning", warnings: [] },
    { content: "Tính 10 + 10", opt_a: "12", opt_b: "14", opt_c: "16", opt_d: "18", opt_e: "20" },
    { value: 20, steps: "10+10=20" }
  );
  assert.equal(cvOptE.codeChecked, true);
  assert.equal(cvOptE.solution.verificationMethod, "computed");
});

// =====================================================================
// 4. Knowledge / RAG / Cache / Syllabus / Eval script
// =====================================================================

test("P0-6 keys.js: canonicalizes Vietnamese subject i/y variants", () => {
  assert.equal(normKey("Địa lí"), normKey("Địa lý"));
  assert.equal(normKey("Vật lí"), normKey("Vật lý"));
  assert.equal(normKey("Sinh lí"), normKey("Sinh lý"));
  assert.equal(normKey("Mĩ thuật"), normKey("Mỹ thuật"));
});

test("P0-6 embed.js: EMBED_BASE_URL isolation from DeepSeek, maxChars, outputDimensionality, batch 2+ resume index", async () => {
  withEnv({
    LLM_PROVIDER: "deepseek",
    LLM_BASE_URL: "https://api.deepseek.com",
    LLM_API_KEY: "sk-deepseek-only",
    EMBED_API_KEY: undefined,
    EMBED_BASE_URL: undefined,
  }, () => {
    const c = embedConfig();
    assert.equal(c.baseUrl, "https://generativelanguage.googleapis.com", "Must NOT inherit DeepSeek LLM_BASE_URL");
    assert.equal(c.apiKey, "", "Must NOT inherit DeepSeek LLM_API_KEY");
  });

  withEnv({ EMBED_BASE_URL: "https://embed.custom.test" }, () => {
    assert.equal(embedConfig().baseUrl, "https://embed.custom.test");
  });

  // Enforce maxChars
  await assert.rejects(
    () => embedTexts(["a".repeat(200)], { provider: "hash", maxChars: 100 }),
    (e) => e.code === "INPUT_TOO_LONG"
  );

  // outputDimensionality + batch 2 HTTP 400 resumes from index 100 (NOT 0!)
  const batchUrls = [];
  const oneTexts = [];
  let sawDim = false;
  const mockFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (String(url).includes(":batchEmbedContents")) {
      batchUrls.push(body.requests.length);
      if (body.requests[0]?.outputDimensionality === EMBED_DIM) sawDim = true;
      if (batchUrls.length === 1) {
        return { ok: true, status: 200, json: async () => ({ embeddings: body.requests.map(() => ({ values: [1, 0, 0] })) }) };
      }
      return { ok: false, status: 400, json: async () => ({ error: { message: "bad batch 2" } }) };
    }
    if (body.outputDimensionality === EMBED_DIM) sawDim = true;
    oneTexts.push(body.content.parts[0].text);
    return { ok: true, status: 200, json: async () => ({ embedding: { values: [0, 1, 0] } }) };
  };
  const inputs = Array.from({ length: 105 }, (_, i) => `item-${i}`);
  const out = await embedTexts(inputs, {
    provider: "gemini", apiKey: "k", baseUrl: "https://example.test", model: "text-embedding-004",
    fetch: mockFetch, batchRequests: true, timeoutMs: 5000, embedConcurrency: 2,
  });
  assert.equal(out.vectors.length, 105);
  assert.equal(sawDim, true, "Gemini embed requests must send outputDimensionality: EMBED_DIM");
  assert.equal(oneTexts.length, 5, `Must resume embedOne from index 100 (5 items), NOT re-embed 105 items (got ${oneTexts.length})`);
  assert.ok(oneTexts.includes("item-100") && !oneTexts.includes("item-0"));
});

test("P0-6 cache.js: key includes provider, promptHash, full citation hash; enforces TTL on read", async (t) => {
  const q = { content: "Câu cache test", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4", expected_answer: "A" };
  const c1 = [{ id: "1", title: "SGK", page: 10, text_source: "text_layer", content: "A".repeat(80) + " tail1" }];
  const c2 = [{ id: "1", title: "SGK", page: 10, text_source: "text_layer", content: "A".repeat(80) + " tail2" }];
  const c3 = [{ id: "1", title: "SGK", page: 10, text_source: "ocr", content: "A".repeat(80) + " tail1" }];

  const kGem = buildQuestionCacheKey({ mode: "solve", provider: "gemini", model: "m", promptHash: "p1", question: q, citations: c1 });
  const kDs = buildQuestionCacheKey({ mode: "solve", provider: "deepseek", model: "m", promptHash: "p1", question: q, citations: c1 });
  const kPrompt2 = buildQuestionCacheKey({ mode: "solve", provider: "gemini", model: "m", promptHash: "p2", question: q, citations: c1 });
  const kCitTail = buildQuestionCacheKey({ mode: "solve", provider: "gemini", model: "m", promptHash: "p1", question: q, citations: c2 });
  const kCitOcr = buildQuestionCacheKey({ mode: "solve", provider: "gemini", model: "m", promptHash: "p1", question: q, citations: c3 });

  assert.notEqual(kGem, kDs, "Cache key must include provider");
  assert.notEqual(kGem, kPrompt2, "Cache key must include promptHash");
  assert.notEqual(kGem, kCitTail, "Cache key must hash full citation content (beyond 60 chars)");
  assert.notEqual(kGem, kCitOcr, "Cache key must include citation text_source");

  // TTL enforcement
  const ttlKey = "ttl-test-" + randomUUID();
  t.after(() => db.prepare("DELETE FROM ai_question_cache WHERE cache_key=?").run(ttlKey));
  await withEnv({ AI_CACHE_ENABLED: "1", AI_CACHE_TTL_DAYS: "30" }, async () => {
    setCachedAiResult(ttlKey, { model: "m", mode: "solve", result: { answer: "A", steps: "ok", confidence: "cao" } });
    assert.ok(getCachedAiResult(ttlKey), "Fresh cache entry must hit");
    const oldIso = new Date(Date.now() - 31 * 86400_000).toISOString();
    db.prepare("UPDATE ai_question_cache SET created_at=? WHERE cache_key=?").run(oldIso, ttlKey);
    assert.equal(getCachedAiResult(ttlKey), null, "Expired cache entry (>30d) must miss");
  });
});

test("P0-6 retrieve.js: BYOD priority under small maxScan, retrieveMany _rows, deleted chunk filtering, ArrayBuffer & corrupt BLOB fallback", async (t) => {
  const uid = "prio-u-" + randomUUID();
  const sharedId = "prio-sh-" + randomUUID();
  const byodId = "prio-by-" + randomUUID();
  const series = "Prio-Series-" + randomUUID();
  const now = new Date().toISOString();
  const byodText = "Định nghĩa siêu độc quyền của giáo viên BYOD-XYZ-777";

  const insBook = db.prepare("INSERT INTO textbooks(id,subject,grade,book_series,title,file_type,sha256,chunk_count,subject_key,grade_key,book_series_key,user_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)");
  const insChunk = db.prepare("INSERT INTO chunks(id,textbook_id,ord,content,chapter,page,embedding,vec,page_source,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)");

  insBook.run(sharedId, "Tin học", "10", series, "Kho chung lớn", "txt", randomUUID(), 20, normKey("Tin học"), "10", normKey(series), null, now);
  for (let i = 0; i < 20; i++) {
    const txt = `Đoạn tài liệu dùng chung số ${i} không liên quan`;
    insChunk.run(randomUUID(), sharedId, i + 1, txt, "C1", i + 1, null, packVector(hashEmbed(txt)), "real", now);
  }
  insBook.run(byodId, "Tin học", "10", series, "Sách BYOD", "txt", randomUUID(), 1, normKey("Tin học"), "10", normKey(series), uid, now);
  insChunk.run(randomUUID(), byodId, 1, byodText, "C1", 1, null, packVector(hashEmbed(byodText)), "real", now);

  t.after(() => {
    for (const bid of [sharedId, byodId]) {
      db.prepare("DELETE FROM chunks WHERE textbook_id=?").run(bid);
      db.prepare("DELETE FROM textbooks WHERE id=?").run(bid);
    }
  });

  // With tiny maxScanMulti=5, BYOD must still be found (not starved by 20 earlier shared chunks!)
  await withEnv({ RAG_MAX_SCAN: "5", RAG_MAX_SCAN_MULTI: "5" }, async () => {
    const res = await retrieveMany({
      items: [{ key: "q1", text: byodText }, { key: "q2", text: "câu thứ hai" }],
      subject: "Tin học", grade: "10", bookSeries: series, userId: uid,
      minScore: 0.1, minTopScore: 0.5, embedCfg: { provider: "hash" },
    });
    assert.equal(res.get("q1").status, "found", "BYOD chunk must be prioritized and not starved by shared chunks");
    assert.equal(res.get("q1").citations[0].title, "Sách BYOD");
  });

  // retrieveMany genuinely honors _rows (even when not in DB)
  const memVec = hashEmbed("vector trong bộ nhớ đặc biệt");
  const rawArrayBuffer = Float32Array.from(memVec).buffer; // raw ArrayBuffer!
  const memOut = await retrieveMany({
    items: [{ key: "m1", text: "vector trong bộ nhớ đặc biệt" }],
    minScore: 0.1, minTopScore: 0.5, embedCfg: { provider: "hash" },
    _rows: [{
      id: "mem-only-1", content: "vector trong bộ nhớ đặc biệt", title: "MemBook",
      chapter: "C1", page: 1, page_source: "real", vec: rawArrayBuffer, embedding: null, textbook_id: "tb-mem",
    }],
  });
  assert.equal(memOut.get("m1").status, "found", "retrieveMany must use _rows and handle raw ArrayBuffer");
  assert.equal(memOut.get("m1").citations[0].content, "vector trong bộ nhớ đặc biệt");

  // Corrupt BLOB (5 bytes) -> cosineBlob returns null and retrieve falls back to JSON embedding
  assert.equal(cosineBlob(memVec, new Uint8Array(5)), null, "Corrupt BLOB must return null from cosineBlob");
  const fbOut = await retrieve({
    query: "vector trong bộ nhớ đặc biệt",
    minScore: 0.1, minTopScore: 0.5, embedCfg: { provider: "hash" },
    _rows: [{
      id: "corrupt-1", content: "vector trong bộ nhớ đặc biệt", title: "FB",
      chapter: "C1", page: 1, page_source: "real",
      vec: new Uint8Array(5), embedding: JSON.stringify(memVec), textbook_id: "tb-fb",
    }],
  });
  assert.equal(fbOut.status, "found", "Corrupt BLOB must fall back to JSON embedding");

  // Deleted chunk between Phase 1 and Phase 2 filtered out (not returned with content: "")
  const ghostOut = await retrieveMany({
    items: [{ key: "g1", text: "vector trong bộ nhớ đặc biệt" }],
    minScore: 0.1, minTopScore: 0.5, embedCfg: { provider: "hash" },
    _rows: [{
      id: "non-existent-db-chunk-" + randomUUID(), // no `content` field -> Phase 2 DB lookup misses!
      title: "Ghost", chapter: "C1", page: 1, page_source: "real",
      vec: packVector(memVec), embedding: null, textbook_id: "tb-ghost",
    }],
  });
  assert.equal(ghostOut.get("g1").status, "no_reference_found", "Deleted chunk must be filtered out, not returned with empty content");
});

test("P0-6 chunk.js & ingest.js: word-boundary split, printed page offset, fallback title", async (t) => {
  // chunk.js: >700-char punctuation-less text snaps to last whitespace (never slices mid-word)
  const words = Array.from({ length: 120 }, (_, i) => `TuTiengViet${String(i).padStart(3, "0")}`);
  const longText = words.join(" ");
  const chunks = chunkText(longText);
  assert.ok(chunks.length >= 2);
  for (const c of chunks) {
    assert.ok(c.length <= 700);
    for (const tok of c.split(" ")) {
      assert.match(tok, /^TuTiengViet\d{3}$/, `Word was sliced mid-word: "${tok}"`);
    }
  }

  // ingest.js: returns originalName in textbook.title when meta.title is empty, and applies measured page offset
  const toc = [
    "MỤC LỤC",
    "Bài 1. Mở đầu tin học............... 1",
    "Bài 2. Hệ nhị phân.................. 5",
    "Bài 3. Dữ liệu lôgic................ 10",
  ].join("\n");
  const body1 = "\n\nBÀI 1\n" + "Nội dung chi tiết về mở đầu tin học và dữ liệu. ".repeat(12);
  const body2 = "\n\nBÀI 2\n" + "Nội dung chi tiết về hệ nhị phân bit và byte. ".repeat(12);
  const body3 = "\n\nBÀI 3\n" + "Nội dung chi tiết về dữ liệu lôgic đúng sai. ".repeat(12);
  const full = toc + body1 + body2 + body3;
  // Simulate 2 frontmatter PDF pages: Bài 1 (printed 1) is on PDF page 3, Bài 2 (printed 5) on PDF page 7, Bài 3 (printed 10) on PDF page 12
  const idxB1 = full.indexOf("BÀI 1");
  const idxB2 = full.indexOf("BÀI 2");
  const idxB3 = full.indexOf("BÀI 3");
  const spans = [[1, 0], [3, idxB1], [7, idxB2], [12, idxB3]];

  const ing = await ingestTextbook({
    buffer: Buffer.from(full, "utf8"),
    originalName: "SGK-Tin10-Test.pdf",
    meta: { subject: "Tin học Offset", grade: "10", bookSeries: "KNTT", title: "" },
    embedCfg: { provider: "hash" },
    _extracted: { text: full, fileType: "pdf", pageCount: 15, warnings: [], metadata: { page_spans: spans, text_source: "text_layer" } },
  });
  t.after(() => {
    db.prepare("DELETE FROM chunks WHERE textbook_id=?").run(ing.textbook.id);
    db.prepare("DELETE FROM textbooks WHERE id=?").run(ing.textbook.id);
  });
  assert.equal(ing.textbook.title, "SGK-Tin10-Test.pdf", "textbook.title must fall back to originalName");
  const cRows = db.prepare("SELECT content, page, chapter FROM chunks WHERE textbook_id=? ORDER BY ord").all(ing.textbook.id);
  const b2Chunk = cRows.find((r) => r.content.includes("hệ nhị phân bit và byte"));
  assert.ok(b2Chunk, "Must find Bài 2 chunk");
  assert.equal(b2Chunk.page, 5, `Expected printed page 5 (PDF 7 - offset 2), got ${b2Chunk.page}`);
});

test("P0-6 jobs.js: preserves extension on >200-char filename, sweeps orphaned temp files", () => {
  const longName = "a".repeat(210) + ".pdf";
  const job = createJob({ originalName: longName, buffer: Buffer.from("hello"), mimetype: "application/pdf" });
  assert.ok(job.original_name.length <= 200);
  assert.ok(job.original_name.endsWith(".pdf"), `Extension lost on truncation: ${job.original_name}`);
  const row = db.prepare("SELECT file_path FROM ingest_jobs WHERE id=?").get(job.id);
  db.prepare("UPDATE ingest_jobs SET status='done' WHERE id=?").run(job.id);

  // Create an orphan temp file in UPLOAD_DIR and run recoverJobs()
  const orphanPath = path.join(UPLOAD_DIR, `orphan-${randomUUID()}.tmp`);
  fs.writeFileSync(orphanPath, "stale");
  try {
    recoverJobs();
    assert.equal(fs.existsSync(orphanPath), false, "recoverJobs() must sweep orphaned files in UPLOAD_DIR");
    if (row?.file_path) assert.equal(fs.existsSync(row.file_path), false, "done job temp file must be swept");
  } finally {
    db.prepare("DELETE FROM ingest_jobs WHERE id=?").run(job.id);
    try { fs.unlinkSync(orphanPath); } catch {}
    if (row?.file_path) try { fs.unlinkSync(row.file_path); } catch {}
  }
});

test("P0-6 metadata.js: uppercase CHUONG Roman, CRLF offset alignment, TOC section/kinds/no page 0, short detectPageOffset", () => {
  // Uppercase CHUONG I + CRLF offsets
  const crlfText = "Lời nói đầu\r\nCHUONG I — MỞ ĐẦU\r\nNội dung ngắn\r\nBài 2 — NHỊ PHÂN\r\nHết";
  const marks = detectChapterMarks(crlfText, { preferToc: false });
  assert.ok(marks.some((m) => /Chương I/i.test(m.chapter)), `Uppercase CHUONG I missed: ${JSON.stringify(marks)}`);
  const m1 = marks.find((m) => /Chương I/i.test(m.chapter));
  const m2 = marks.find((m) => /Bài 2/i.test(m.chapter));
  assert.equal(m1.charOffset, crlfText.indexOf("CHUONG I"), "CRLF charOffset must match exact index");
  assert.equal(m2.charOffset, crlfText.indexOf("Bài 2"), "CRLF charOffset must match exact index");

  // parseTocChapters: Chương/Chủ đề/Unit, never page 0, ignores middle body in large book
  const tocText = [
    "MỤC LỤC",
    "Chương 1. Cơ học cổ điển...........",
    "Chủ đề 2. Nhiệt học........... 1",
    "Unit 3. Electricity........... 15",
  ].join("\n");
  const parsed = parseTocChapters(tocText);
  assert.equal(parsed.length, 3, `Expected Chương, Chủ đề, Unit parsed, got: ${JSON.stringify(parsed)}`);
  assert.ok(parsed.every((c) => c.page === null || c.page >= 1), `page must never be 0: ${JSON.stringify(parsed)}`);

  const hugeDoc = "MỤC LỤC\nBài 1. Mở đầu.......... 5\nBài 2. Tiếp theo.......... 10\n"
    + "x".repeat(20000)
    + "\nBài 99. Dòng giả trong thân sách.......... 99\n"
    + "y".repeat(20000);
  const parsedHuge = parseTocChapters(hugeDoc);
  assert.ok(!parsedHuge.some((c) => c.number === 99), "Must not parse fake TOC lines from middle of huge book");

  // detectPageOffset works on short uploads (< 9000 chars)
  const shortBook = "MỤC LỤC\nBài 1. Mở đầu..... 5\nBài 2. Nhị phân..... 10\n\nBÀI 1\nNội dung 1\n\nBÀI 2\nNội dung 2\n";
  const idx1 = shortBook.indexOf("BÀI 1");
  const idx2 = shortBook.indexOf("BÀI 2");
  const off = detectPageOffset({
    text: shortBook,
    toc: new Map([[1, 5], [2, 10]]),
    pageAt: (o) => (o >= idx2 ? 12 : o >= idx1 ? 7 : 1),
  });
  assert.equal(off, 2, "detectPageOffset must work on short uploads (<9000 chars)");
});

test("P0-6 syllabus.js: CUSTOM_SYLLABUS_DIR precedence, DB seed not shadowing exact JSON book_series, Địa lý->Địa lí, empty normKey rejected", (t) => {
  // Builtin dia-li-11.json matched by "Địa lý"
  clearSyllabusCache();
  const diaLy = syllabusFor("Địa lý", "11", "Kết nối tri thức");
  assert.ok(diaLy && diaLy.maxLesson >= 20, "Địa lý 11 must match builtin dia-li-11.json ('Địa lí')");

  // Custom SYLLABUS_DIR override + exact book_series not shadowed by Tin học 10 DB seed (book_series=null)
  const customDir = fs.mkdtempSync(path.join(os.tmpdir(), "soide-syl-"));
  t.after(() => {
    fs.rmSync(customDir, { recursive: true, force: true });
    clearSyllabusCache();
  });

  withEnv({ SYLLABUS_DIR: customDir }, () => {
    clearSyllabusCache();
    upsertSyllabusJson({
      subject: "Tin học",
      grade: "10",
      book_series: "Cánh Diều",
      chapters: [{ chapter_no: 1, chapter_title: "Chủ đề CD", lessons: [{ lesson_no: 1, lesson_title: "Bài CD 1" }, { lesson_no: 2, lesson_title: "Bài CD 2" }] }],
    });
    assert.ok(fs.existsSync(path.join(customDir, "tinhoc_10_canhdieu.json")), "Must write into CUSTOM_SYLLABUS_DIR");
    const cd = syllabusFor("Tin học", "10", "Cánh Diều");
    assert.equal(cd?.maxLesson, 2, "Exact book_series JSON must NOT be shadowed by generic Tin học 10 DB seed");

    // Generic Tin học 10 still resolves DB seed
    const generic = syllabusFor("Tin học", "10");
    assert.equal(generic?.maxLesson, 34);

    // Reject empty normKey(subject) or normKey(grade)
    assert.throws(
      () => upsertSyllabusJson({ subject: "!!!", grade: "10", chapters: [{ chapter_no: 1, chapter_title: "C1", lessons: [{ lesson_no: 1, lesson_title: "L1" }] }] }),
      (e) => e.code === "BAD_SYLLABUS"
    );
  });
});

test("P2-14 eval-rag.mjs: metricsFor uses goldRank (not top index) and respects minTop for in_domain", async () => {
  const mod = await import("../scripts/gold/eval-rag.mjs");
  assert.equal(typeof mod.computeMetrics, "function", "eval-rag.mjs must export computeMetrics");
  const sampleResults = [
    // Gold chunk is at rank 2 (score 0.75), rank 1 is wrong chunk (score 0.80)
    {
      item: { kind: "in_domain", gold: { chunk_id: "gold-1" } },
      hits: [
        { id: "wrong-1", score: 0.80, chapter: "C2" },
        { id: "gold-1", score: 0.75, chapter: "C1" },
      ],
    },
    // Top score 0.60 is BELOW minTop=0.70 -> must NOT count as hit or chapterOk!
    {
      item: { kind: "in_domain", gold: { chunk_id: "gold-2" } },
      hits: [{ id: "gold-2", score: 0.60, chapter: "C1" }],
    },
    // Out-of-domain with score 0.65 < 0.70 -> abstained
    {
      item: { kind: "out_domain" },
      hits: [{ id: "other", score: 0.65, chapter: "C3" }],
    },
  ];
  const m = mod.computeMetrics(sampleResults, {
    minScore: 0.15,
    minTop: 0.70,
    getGoldChapter: () => "C1",
  });
  assert.equal(m.hit1, 0, "Gold at rank 2 must give hit@1 = 0 (not 1)");
  assert.equal(m.hit3, 0.5, "1 of 2 in_domain hits in top-3 above minTop");
  assert.equal(m.mrr, 0.25, "MRR = (1/2 + 0) / 2 = 0.25");
  assert.equal(m.chapter, 0, "Rank 1 was C2 (wrong) and item 2 was below minTop");
  assert.equal(m.fpRate, 0);
  assert.equal(m.abstained, 1);
});

test("Audit2 behavioral extras: fresh timeout per retry, fallback retry usage, ingest sha256 race 409, embed_engine mismatch skip, runCrossCheck default adjudicator SGK match verify", async (t) => {
  // 1. Fresh timeout per retry in reviewQuestions, solveOne, adjudicate
  // Each attempt sleeps 70ms with timeoutMs=120ms -> total 140ms > 120ms.
  // If retry reused the same AbortController, attempt 2 would abort at 120ms!
  const delayThen = (fn) => async ({ signal }) => new Promise((resolve, reject) => {
    const onAbort = () => reject(new DOMException("aborted", "AbortError"));
    if (signal?.aborted) return onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });
    setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(fn());
    }, 70);
  });

  let revTry = 0;
  const revSlow = {
    name: "slow-rev",
    completeJSON: delayThen(() => {
      revTry++;
      return { text: revTry === 1 ? "not json" : '{"findings":[]}', inputTokens: 10, outputTokens: 5, latencyMs: 70 };
    }),
  };
  const revOut = await reviewQuestions({
    questions: [{ _num: 1, content: "Q?", opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d" }],
    provider: revSlow,
    cfg: { maxQuestions: 5, maxInputTokens: 5000, maxOutputTokens: 200, timeoutMs: 120, priceIn: 0, priceOut: 0, cacheHitPriceIn: null },
  });
  assert.equal(revTry, 2, "reviewQuestions retry must get a fresh timeout");
  assert.equal(revOut.skipped.length, 0);

  let solveTry = 0;
  const solveSlow = {
    name: "slow-solve",
    completeJSON: delayThen(() => {
      solveTry++;
      return { text: solveTry === 1 ? "bad" : JSON.stringify({ status: "solved", answer: "A", reasoningSummary: "ok", verificationMethod: "model-reasoning" }), inputTokens: 10, outputTokens: 5, latencyMs: 70 };
    }),
  };
  const solOut = await solveOne({
    question: { _num: 1, content: "Q?", opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d" },
    provider: solveSlow,
    cfg: { maxInputTokens: 5000, maxOutputTokens: 200, timeoutMs: 120, priceIn: 0, priceOut: 0, cacheHitPriceIn: null },
  });
  assert.equal(solveTry, 2, "solveOne retry must get a fresh timeout");
  assert.equal(solOut.solution?.answer, "A");

  let adjTry = 0;
  const adjSlow = {
    name: "slow-adj",
    completeJSON: delayThen(() => {
      adjTry++;
      return { text: adjTry === 1 ? "bad" : JSON.stringify({ verdict: "teacher_correct", suggested_answer: "", evidence_vi: "ok", citation: "" }), inputTokens: 10, outputTokens: 5, latencyMs: 70 };
    }),
  };
  const adjOut = await adjudicate({
    question: { content: "Q?", opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d" },
    expectedAnswer: "A",
    provider: adjSlow,
    cfg: { timeoutMs: 120, maxOutputTokens: 200 },
  });
  assert.equal(adjTry, 2, "adjudicate retry must get a fresh timeout");
  assert.equal(adjOut.verdict, "teacher_correct");

  // 2. solveBlind fallback preserves accumulated usage across all failed JSON retries
  const badJsonCfg = {
    provider: "gemini", model: "m", apiKey: "k", hasKey: true, baseUrl: "https://example.test",
    timeoutMs: 5000, maxTokensSolve: 200, maxTokensArgue: 200, priceIn: 0, priceOut: 0, cacheHitPriceIn: null,
    fetch: async () => ({
      status: 200, ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: "not valid json" }] } }],
        usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 10, cachedContentTokenCount: 25 },
      }),
    }),
  };
  const fb = await solveBlind({ content: "Q?", opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d" }, null, null, badJsonCfg);
  assert.equal(fb.status, "fallback");
  assert.equal(fb.usage?.calls, 3);
  assert.equal(fb.usage?.inputTokens, 150);
  assert.equal(fb.usage?.cachedInputTokens, 75);

  // 3. ingestTextbook: concurrent sha256 UNIQUE constraint inside TX -> 409 TEXTBOOK_DUPLICATE
  const raceText = "Nội dung kiểm tra race condition sha256 duy nhất " + randomUUID() + ". Học sinh cần nắm vững khái niệm thông tin và dữ liệu.";
  const raceId = "race-" + randomUUID();
  const raceHash = (await import("../src/modules/knowledge/chunk.js")).sha256norm(raceText);
  t.after(() => {
    db.prepare("DELETE FROM chunks WHERE textbook_id=?").run(raceId);
    db.prepare("DELETE FROM textbooks WHERE id=?").run(raceId);
  });
  await assert.rejects(
    () => ingestTextbook({
      buffer: Buffer.from(raceText, "utf8"),
      originalName: "race.txt",
      embedCfg: { provider: "hash" },
      _extracted: { text: raceText, fileType: "txt", warnings: [], metadata: { fullHash: raceHash, text_source: "text_layer" } },
      onProgress: (p) => {
        if (p.progress === 99) {
          // Simulate concurrent insert right before BEGIN transaction
          db.prepare("INSERT INTO textbooks(id,subject,grade,book_series,title,file_type,sha256,chunk_count,created_at) VALUES(?,?,?,?,?,?,?,?,?)")
            .run(raceId, "Tin học", "10", "KNTT", "Existing", "txt", raceHash, 0, new Date().toISOString());
        }
      },
    }),
    (e) => e.code === "TEXTBOOK_DUPLICATE" && e.status === 409
  );

  // 4. retrieve skips mismatched embed_engine vector spaces cleanly
  const vec = hashEmbed("kiểm tra lệch vector space");
  const misOut = await retrieve({
    query: "kiểm tra lệch vector space",
    minScore: 0.1, minTopScore: 0.5,
    embedCfg: { provider: "hash" },
    _rows: [{
      id: "eng-mis-1", content: "kiểm tra lệch vector space", title: "GeminiBook",
      chapter: "C1", page: 1, page_source: "real", vec: packVector(vec), embedding: null,
      textbook_id: "tb-mis", embed_engine: "gemini/text-embedding-004",
    }],
  });
  assert.equal(misOut.status, "no_reference_found", "Mismatched embed_engine chunk must be skipped");

  // 5. runCrossCheck default SGK verification with adjudicatorProvider on match + citations
  const rcAdjMatch = await runCrossCheck({
    questions: [{ id: "qm2", _num: 1, content: "IoT là gì?", opt_a: "Qua Internet", opt_b: "Qua mạng", opt_c: "C", opt_d: "D", expected_answer: "A" }],
    primaryProvider: createMockProvider({ status: "solved", answer: "A", reasoningSummary: "r1", verificationMethod: "model-reasoning" }),
    secondaryProvider: createMockProvider({ status: "solved", answer: "A", reasoningSummary: "r2", verificationMethod: "model-reasoning" }),
    citationsByQuestion: new Map([["qm2", [{ title: "Tin 10", chapter: "Bài 8", page: 44, page_source: "real", content: "IoT kết nối qua mạng." }]]]),
    adjudicatorProvider: createMockProvider({
      verdict: "alternative_correct",
      suggested_answer: "B",
      evidence_vi: "Tầng 1: Đúng thực tế. Tầng 2: Đúng về mặt công nghệ thực tế nhưng KHÔNG CHUẨN theo câu chữ SGK.",
      citation: "[Nguồn 1]",
    }),
  });
  assert.equal(rcAdjMatch.adjudicated, 1);
  assert.equal(rcAdjMatch.rows[0].finding?.category, "thuat_ngu_khong_chuan_sgk");
  assert.match(rcAdjMatch.rows[0].finding?.evidence || "", /\[Nguồn 1\]/);

  // 6. solveQuestions & runCrossCheck explicit cacheHitPriceIn = 0
  const sqCost = await solveQuestions({
    questions: [{ _num: 1, content: "Q?", opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d" }],
    provider: {
      name: "cached-mock",
      async completeJSON() {
        return {
          text: JSON.stringify({ status: "solved", answer: "A", reasoningSummary: "r", verificationMethod: "model-reasoning" }),
          inputTokens: 1_000_000, cachedInputTokens: 1_000_000, outputTokens: 0, latencyMs: 1,
        };
      },
    },
    cfg: { maxQuestions: 5, maxInputTokens: 5000, maxOutputTokens: 200, timeoutMs: 5000, concurrency: 1, priceIn: 10, priceOut: 20, cacheHitPriceIn: 0 },
  });
  assert.equal(sqCost.usage.costUSD, 0, "solveQuestions with explicit cacheHitPriceIn=0 must cost $0");
});

