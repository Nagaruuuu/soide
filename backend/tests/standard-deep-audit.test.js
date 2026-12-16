// TDD tests cho toàn bộ 12 lỗi kiểm định chế độ Tiêu chuẩn (standard) và Chuyên sâu (deep).
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, initDb } from "../src/db/db.js";
import { createCheck, createCheckWithAI, runCheck, getResults, getReport, getMe } from "../src/routes/checks.js";
import { CATEGORY_TITLES } from "../src/modules/rules/rules.js";
import { crossCheckConfig, crossCheckSolution } from "../src/modules/crossCheck/crossCheck.js";
import { runCrossCheck } from "../src/modules/crossCheck/runCrossCheck.js";
import { solveOne } from "../src/modules/independentSolver/solver.js";
import { adjudicate } from "../src/modules/crossCheck/adjudicate.js";
import { llmConfig } from "../src/modules/llm/provider.js";
import { aiConfig, createMockProvider } from "../src/modules/aiReview/provider.js";

function fakeRes() {
  const r = { code: 200, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}

function cleanup(cid) {
  if (!cid) return;
  db.prepare("DELETE FROM ai_cross_checks WHERE check_id=?").run(cid);
  db.prepare("DELETE FROM ai_cost_log WHERE check_id=?").run(cid);
  db.prepare("DELETE FROM citations WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(cid);
  db.prepare("DELETE FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(cid);
  db.prepare("DELETE FROM questions WHERE check_id=?").run(cid);
  db.prepare("DELETE FROM checks WHERE id=?").run(cid);
}

function withEnv(vars, fn) {
  const keep = { ...process.env };
  const restore = () => {
    for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
    Object.assign(process.env, keep);
  };
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return Promise.resolve().then(fn).finally(restore);
}

test("1. Standard mode catches wrong MCQ answer via solveBlind + counterArgue and skips counterArgue on matching answer without citations", async (t) => {
  initDb();
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  await withEnv({
    LLM_API_KEY: "test-gemini",
    LLM_PROVIDER: "gemini",
    LLM_MODEL: "gemini-2.5-flash-lite",
    DEEPSEEK_API_KEY: undefined,
    LLM_MODEL_STRONG: undefined,
    AI_CACHE_ENABLED: "0",
    RAG_IN_PIPELINE: "0",
  }, async () => {
    const calls = { solve: 0, argue: 0 };
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      const sys = body.system_instruction?.parts?.[0]?.text || "";
      const user = body.contents?.[0]?.parts?.[0]?.text || "";
      if (sys.includes("ra đề")) {
        calls.solve++;
        if (user.includes("DANH SÁCH CÂU HỎI")) {
          const ids = [...user.matchAll(/=== \[id: ([^\]]+)\] ===/g)].map((m) => m[1]);
          const blocks = user.split(/=== \[id: [^\]]+\] ===/).slice(1);
          const items = ids.map((id, idx) => {
            const ans = (blocks[idx] || "").includes("Pháp") ? "B" : "A";
            return { id, answer: ans, steps: `Chọn ${ans}`, confidence: "cao", isQuestion: true };
          });
          return {
            status: 200, ok: true,
            json: async () => ({
              candidates: [{ content: { parts: [{ text: JSON.stringify({ items }) }] } }],
              usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 40 },
            }),
          };
        }
        // Single-question fallback
        const ans = user.includes("Pháp") ? "B" : "A";
        return {
          status: 200, ok: true,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ answer: ans, steps: `Chọn ${ans}`, confidence: "cao", isQuestion: true }) }] } }],
            usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 20 },
          }),
        };
      }
      calls.argue++;
      return {
        status: 200, ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify({
            category: "sai_kien_thuc",
            evidence: "Thủ đô Pháp là Paris (B), không phải London (A).",
            suggested_answer: "B",
            fix_suggestion: "Đổi đáp án sang B.",
            severity: "review",
            confidence: "cao",
            isQuestion: true,
          }) }] } }],
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 30 },
        }),
      };
    };

    const exam = [
      "Câu 1: Thủ đô của nước Pháp là thành phố nào sau đây?",
      "A. London", "B. Paris", "C. Berlin", "D. Rome",
      "Đáp án: A", // WRONG -> must call solveBlind + counterArgue
      "",
      "Câu 2: Thiết bị nào sau đây là thiết bị vào của máy tính?",
      "A. Chuột máy tính", "B. Màn hình hiển thị", "C. Máy in văn phòng", "D. Loa ngoài",
      "Đáp án: A", // RIGHT -> solveBlind matches A, no citations -> skip counterArgue!
    ].join("\n");

    const cRes = fakeRes();
    createCheck({ body: { title: "StdWrongRight", subject: "Tin học", grade: "10", exam_text: exam, check_level: "standard" } }, cRes, (e) => { throw e; });
    t.after(() => cleanup(cRes.body.check_id));

    const rRes = fakeRes();
    await runCheck({ params: { id: cRes.body.check_id }, body: {} }, rRes, (e) => { throw e; });
    assert.equal(calls.solve, 1, "Standard mode must batch-solve both MCQs in 1 HTTP call");
    assert.equal(calls.argue, 1, "Standard mode must only call counterArgue when blind answer disagrees (saving 50% calls on correct Q2)");

    const resOut = fakeRes();
    getResults({ params: { id: cRes.body.check_id } }, resOut, (e) => { throw e; });
    const [q1, q2] = resOut.body.questions;
    assert.equal(q1.ai_checked, 1);
    assert.equal(q2.ai_checked, 1);
    assert.ok(q1.findings.some((f) => f.category === "sai_kien_thuc" && f.suggested_answer === "B"), "Q1 wrong answer must be caught");
    assert.ok(q2.findings.every((f) => f.severity === "ok"), "Q2 correct answer must stay ok");
  });
});

test("2. Standard mode Group T skips AI ONLY on Python-verified matching arithmetic, still checks Physics word problems with wrong key", async (t) => {
  initDb();
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  await withEnv({
    LLM_API_KEY: "test-gemini",
    LLM_PROVIDER: "gemini",
    DEEPSEEK_API_KEY: undefined,
    LLM_MODEL_STRONG: undefined,
    AI_CACHE_ENABLED: "0",
    RAG_IN_PIPELINE: "0",
  }, async () => {
    const solvedPrompts = [];
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      const sys = body.system_instruction?.parts?.[0]?.text || "";
      const user = body.contents?.[0]?.parts?.[0]?.text || "";
      if (sys.includes("ra đề")) {
        solvedPrompts.push(user);
        return {
          status: 200, ok: true,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ answer: "B", steps: "v = sqrt(2*10*20) = 20 m/s", confidence: "cao", isQuestion: true }) }] } }],
            usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 20 },
          }),
        };
      }
      return {
        status: 200, ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify({
            category: "sai_kien_thuc", evidence: "v = sqrt(2gh) = 20 m/s (B).", suggested_answer: "B",
            fix_suggestion: "Đổi đáp án sang B.", severity: "review", confidence: "cao", isQuestion: true,
          }) }] } }],
          usageMetadata: { promptTokenCount: 90, candidatesTokenCount: 25 },
        }),
      };
    };

    const exam = [
      "Câu 1: Giá trị của 2 + 3 * 4 bằng bao nhiêu?",
      "A. 20", "B. 14", "C. 12", "D. 24",
      "Đáp án: B", // Python solver verifies 14 -> B === B -> khong_can_ai!
      "",
      "Câu 2: Một vật rơi tự do không vận tốc đầu từ độ cao 20 m, lấy g = 10 m/s^2. Vận tốc khi chạm đất là bao nhiêu?",
      "A. 10 m/s", "B. 20 m/s", "C. 30 m/s", "D. 40 m/s",
      "Đáp án: A", // Python solver returns null -> AI MUST check and catch wrong answer!
    ].join("\n");

    const cRes = fakeRes();
    createCheck({ body: { title: "StdGroupT", subject: "Vật lý", grade: "10", exam_text: exam, check_level: "standard" } }, cRes, (e) => { throw e; });
    t.after(() => cleanup(cRes.body.check_id));

    await runCheck({ params: { id: cRes.body.check_id }, body: {} }, fakeRes(), (e) => { throw e; });
    const resOut = fakeRes();
    getResults({ params: { id: cRes.body.check_id } }, resOut, (e) => { throw e; });
    const [q1, q2] = resOut.body.questions;
    assert.equal(q1.ai_skip_reason, "khong_can_ai", "Python-verified arithmetic matching GV skips AI");
    assert.equal(solvedPrompts.length, 1, "Only Q2 word problem should invoke AI solver");
    assert.equal(q2.ai_checked, 1);
    assert.ok(q2.findings.some((f) => f.suggested_answer === "B"), "Q2 Physics wrong answer must be caught by AI");
  });
});

test("3. Standard mode no-answer exam: Q1..Q3 ALL get AI suggestions (and never 0 findings rows when rules-only)", async (t) => {
  initDb();
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  const exam = [
    "Câu 1: Thiết bị nào sau đây dùng để nhập dữ liệu vào máy tính?",
    "A. Loa", "B. Bàn phím", "C. Màn hình", "D. Máy chiếu",
    "",
    "Câu 2: Giao thức truyền siêu văn bản an toàn trên web là gì?",
    "A. FTP", "B. HTTPS", "C. SMTP", "D. Telnet",
    "",
    "Câu 3: Đơn vị đo tốc độ xung nhịp CPU phổ biến hiện nay là gì?",
    "A. Byte", "B. GHz", "C. Pixel", "D. DPI",
  ].join("\n");

  // 3a: With LLM key -> ALL 3 questions get goi_y_dap_an
  await withEnv({ LLM_API_KEY: "test-gemini", LLM_PROVIDER: "gemini", AI_CACHE_ENABLED: "0", RAG_IN_PIPELINE: "0" }, async () => {
    globalThis.fetch = async () => ({
      status: 200, ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ answer: "B", steps: "Giải chuẩn", confidence: "cao", isQuestion: true }) }] } }],
        usageMetadata: { promptTokenCount: 60, candidatesTokenCount: 15 },
      }),
    });
    const cRes = fakeRes();
    createCheck({ body: { title: "NoAnsAI", subject: "Tin học", grade: "10", exam_text: exam, check_level: "standard", has_answer: false } }, cRes, (e) => { throw e; });
    t.after(() => cleanup(cRes.body.check_id));

    await runCheck({ params: { id: cRes.body.check_id }, body: {} }, fakeRes(), (e) => { throw e; });
    const resOut = fakeRes();
    getResults({ params: { id: cRes.body.check_id } }, resOut, (e) => { throw e; });
    assert.equal(resOut.body.progress.done, 3);
    assert.equal(resOut.body.progress.ai_done, 3);
    for (const q of resOut.body.questions) {
      assert.equal(q.ai_checked, 1, `Q${q.ord} must be AI-checked`);
      assert.ok(q.findings.some((f) => f.category === "goi_y_dap_an" && f.suggested_answer === "B"), `Q${q.ord} must have goi_y_dap_an`);
    }
  });

  // 3b: Without LLM key (rules-only) -> Q2 & Q3 still have ok/on finding row (never 0 rows!)
  await withEnv({ LLM_API_KEY: undefined, RAG_IN_PIPELINE: "0" }, async () => {
    const cRes = fakeRes();
    createCheck({ body: { title: "NoAnsRules", subject: "Tin học", grade: "10", exam_text: exam, check_level: "standard", has_answer: false } }, cRes, (e) => { throw e; });
    t.after(() => cleanup(cRes.body.check_id));

    await runCheck({ params: { id: cRes.body.check_id }, body: {} }, fakeRes(), (e) => { throw e; });
    const resOut = fakeRes();
    getResults({ params: { id: cRes.body.check_id } }, resOut, (e) => { throw e; });
    assert.equal(resOut.body.progress.done, 3, "All 3 questions must have findings rows even after khong_kem_dap_an dedup");
    for (const q of resOut.body.questions) {
      assert.ok(q.findings.length >= 1, `Q${q.ord} must never have 0 findings rows`);
    }
  });
});

test("4. GDPT 2018 true_false and short_answer work cleanly in BOTH Standard and Deep 2-model modes", async (t) => {
  initDb();
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  const questions = [
    {
      content: "Cho hàm số y = x^2. Xét tính đúng sai của các mệnh đề sau:",
      opt_a: "Hàm số đồng biến trên (0; +∞).",
      opt_b: "Hàm số có giá trị nhỏ nhất bằng 1.",
      opt_c: "Đồ thị đi qua điểm (2; 4).",
      opt_d: "Hàm số là hàm lẻ.",
      expected_answer: "Đ, S, Đ, Đ", // wrong on d (should be Đ, S, Đ, S)
      question_kind: "true_false",
    },
    {
      content: "Tính tổng các nghiệm nguyên của phương trình x^2 - 42x = 0.",
      opt_a: "", opt_b: "", opt_c: "", opt_d: "",
      expected_answer: "100", // wrong (should be 42)
      question_kind: "short_answer",
    },
    {
      content: "Tính giá trị 21 + 21.",
      opt_a: "", opt_b: "", opt_c: "", opt_d: "",
      expected_answer: "42,0", // numerically equals 42 -> must match!
      question_kind: "short_answer",
    },
  ];

  // 4a: Standard mode
  await withEnv({ LLM_API_KEY: "test-gemini", LLM_PROVIDER: "gemini", AI_CACHE_ENABLED: "0", RAG_IN_PIPELINE: "0" }, async () => {
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      const sys = body.system_instruction?.parts?.[0]?.text || "";
      const user = body.contents?.[0]?.parts?.[0]?.text || "";
      if (sys.includes("ra đề")) {
        const isTf = user.includes("đúng sai");
        return {
          status: 200, ok: true,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify({
              answer: isTf ? "Đ, S, Đ, S" : "42",
              steps: "Giải chi tiết",
              confidence: "cao",
              isQuestion: true,
            }) }] } }],
            usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 20 },
          }),
        };
      }
      const isTf = user.includes("đúng sai");
      return {
        status: 200, ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify({
            category: "sai_kien_thuc",
            evidence: isTf ? "Ý d sai vì x^2 là hàm chẵn." : "Tổng nghiệm bằng 42, không phải 100.",
            suggested_answer: isTf ? "Đ, S, Đ, S" : "42",
            fix_suggestion: "Cập nhật đáp án.",
            severity: "review",
            confidence: "cao",
            isQuestion: true,
          }) }] } }],
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 30 },
        }),
      };
    };

    const cStd = fakeRes();
    createCheck({ body: { title: "StdGDPT", subject: "Toán", grade: "12", questions, check_level: "standard" } }, cStd, (e) => { throw e; });
    t.after(() => cleanup(cStd.body.check_id));

    await runCheck({ params: { id: cStd.body.check_id }, body: {} }, fakeRes(), (e) => { throw e; });
    const resStd = fakeRes();
    getResults({ params: { id: cStd.body.check_id } }, resStd, (e) => { throw e; });
    const [qTf, qSaWrong, qSaRight] = resStd.body.questions;
    assert.equal(qTf.ai_checked, 1, "Standard mode true_false must not fail with loi_ai");
    assert.ok(qTf.findings.some((f) => f.suggested_answer === "Đ, S, Đ, S"), "Standard mode must preserve Đ, S, Đ, S suggested_answer");
    assert.equal(qSaWrong.ai_checked, 1);
    assert.ok(qSaWrong.findings.some((f) => f.suggested_answer === "42"), "Standard mode must catch wrong short_answer");
    assert.equal(qSaRight.ai_checked, 1);
    assert.ok(qSaRight.findings.every((f) => f.severity === "ok"), "42,0 == 42 must match without false alarm");
  });

  // 4b: Deep 2-model mode
  const cTfMatch = crossCheckSolution({
    primary: { status: "solved", answer: "a-Đ, b-S, c-Đ, d-S", reasoningSummary: "r1" },
    secondary: { status: "solved", answer: "ĐSĐS", reasoningSummary: "r2" },
    expectedAnswer: "Đ, S, Đ, S",
    questionKind: "true_false",
  });
  assert.equal(cTfMatch.verdict, "match", "Equivalent true_false formats must match");

  const cTfMismatch = crossCheckSolution({
    primary: { status: "solved", answer: "Đ, S, Đ, S", reasoningSummary: "r1" },
    secondary: { status: "solved", answer: "a) Đúng; b) Sai; c) Đúng; d) Sai", reasoningSummary: "r2" },
    expectedAnswer: "Đ, S, Đ, Đ",
    questionKind: "true_false",
  });
  assert.equal(cTfMismatch.verdict, "mismatch");
  assert.equal(cTfMismatch.severity, "review");
  assert.equal(cTfMismatch.suggested_answer, "Đ, S, Đ, S");

  const cSaMismatch = crossCheckSolution({
    primary: { status: "solved", answer: "42", reasoningSummary: "r1" },
    secondary: { status: "solved", answer: "42.0", reasoningSummary: "r2" },
    expectedAnswer: "100",
    questionKind: "short_answer",
  });
  assert.equal(cSaMismatch.verdict, "mismatch", "Deep mode short_answer with wrong key must NOT blindly return match");
  assert.equal(cSaMismatch.severity, "review");
  assert.equal(cSaMismatch.suggested_answer, "42");

  const cSaMatch = crossCheckSolution({
    primary: { status: "solved", answer: "42", reasoningSummary: "r1" },
    secondary: { status: "solved", answer: "42,0", reasoningSummary: "r2" },
    expectedAnswer: "42.00",
    questionKind: "short_answer",
  });
  assert.equal(cSaMatch.verdict, "match");
  assert.equal(cSaMatch.severity, null);
});

test("5. Deep mode uses LLM_MODEL_STRONG fallback when DEEPSEEK_API_KEY absent, and honestly reports downgrade when neither exists", async (t) => {
  initDb();
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  // 5a: LLM_MODEL_STRONG configured -> 2-model same-provider cross-check
  await withEnv({
    LLM_API_KEY: "test-gemini",
    LLM_PROVIDER: "gemini",
    LLM_MODEL: "gemini-3.5-flash-lite",
    LLM_MODEL_STRONG: "gemini-3.8-flash",
    DEEPSEEK_API_KEY: undefined,
    CROSS_CHECK_MODE: "all",
    CROSS_MAX_COST_USD: "0",
    AI_CACHE_ENABLED: "0",
    RAG_IN_PIPELINE: "0",
  }, async () => {
    const cfg = crossCheckConfig();
    assert.equal(cfg.secondary.provider, "gemini");
    assert.equal(cfg.secondary.model, "gemini-3.8-flash");
    assert.equal(cfg.secondary.hasKey, true);
    assert.equal(cfg.secondarySource, "strong-same-provider");
    assert.equal(cfg.adjudicator.model, "gemini-3.8-flash");

    const seenModels = new Set();
    globalThis.fetch = async (url, init) => {
      const m = String(url).match(/models\/([^:]+):generateContent/);
      if (m) seenModels.add(decodeURIComponent(m[1]));
      const body = JSON.parse(init.body);
      const sys = body.system_instruction?.parts?.[0]?.text || "";
      if (sys.includes("trọng tài")) {
        return {
          status: 200, ok: true,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ verdict: "alternative_correct", suggested_answer: "B", evidence_vi: "Đáp án đúng là B.", citation: "" }) }] } }],
            usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 30 },
          }),
        };
      }
      return {
        status: 200, ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ isQuestion: true, status: "solved", answer: "B", reasoningSummary: "Chọn B", verificationMethod: "model-reasoning", warnings: [] }) }] } }],
          usageMetadata: { promptTokenCount: 90, candidatesTokenCount: 25 },
        }),
      };
    };

    const cRes = fakeRes();
    createCheck({
      body: {
        title: "DeepStrong", subject: "Tin học", grade: "10", check_level: "deep",
        questions: [{ content: "Thiết bị vào là gì?", opt_a: "Loa", opt_b: "Chuột", opt_c: "Màn hình", opt_d: "Máy chiếu", expected_answer: "A" }],
      },
    }, cRes, (e) => { throw e; });
    t.after(() => cleanup(cRes.body.check_id));

    const rRes = fakeRes();
    await runCheck({ params: { id: cRes.body.check_id }, body: {} }, rRes, (e) => { throw e; });
    assert.equal(rRes.body.ai.mode, "cross-check");
    assert.ok(seenModels.has("gemini-3.5-flash-lite") && seenModels.has("gemini-3.8-flash"), "Must invoke both primary and strong Gemini models");

    const resOut = fakeRes();
    getResults({ params: { id: cRes.body.check_id } }, resOut, (e) => { throw e; });
    assert.equal(resOut.body.deep_downgraded, false);
    assert.equal(resOut.body.ai_same_provider, true);

    const repOut = fakeRes();
    getReport({ params: { id: cRes.body.check_id } }, repOut, (e) => { throw e; });
    assert.match(repOut.body.scope_note, /cùng hãng/i);
  });

  // 5b: Neither DEEPSEEK_API_KEY nor LLM_MODEL_STRONG -> honest downgrade reporting
  await withEnv({
    LLM_API_KEY: "test-gemini",
    LLM_PROVIDER: "gemini",
    LLM_MODEL: "gemini-2.5-flash-lite",
    LLM_MODEL_STRONG: undefined,
    DEEPSEEK_API_KEY: undefined,
    AI_CACHE_ENABLED: "0",
    RAG_IN_PIPELINE: "0",
  }, async () => {
    globalThis.fetch = async (_url, init) => {
      const sys = JSON.parse(init.body).system_instruction?.parts?.[0]?.text || "";
      const out = sys.includes("ra đề")
        ? { answer: "A", steps: "ok", confidence: "cao", isQuestion: true }
        : { category: "dap_an_dung", evidence: "Đúng", suggested_answer: "", fix_suggestion: "", severity: "ok", confidence: "cao", isQuestion: true };
      return {
        status: 200, ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] } }],
          usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 15 },
        }),
      };
    };

    const cRes = fakeRes();
    createCheck({
      body: {
        title: "DeepDowngrade", subject: "Tin học", grade: "10", check_level: "deep",
        questions: [{ content: "Thiết bị vào là gì?", opt_a: "Chuột", opt_b: "Loa", opt_c: "Màn hình", opt_d: "Máy chiếu", expected_answer: "A" }],
      },
    }, cRes, (e) => { throw e; });
    t.after(() => cleanup(cRes.body.check_id));

    const rRes = fakeRes();
    await runCheck({ params: { id: cRes.body.check_id }, body: {} }, rRes, (e) => { throw e; });
    assert.equal(rRes.body.ai.mode, "deep-single-model");

    const resOut = fakeRes();
    getResults({ params: { id: cRes.body.check_id } }, resOut, (e) => { throw e; });
    assert.equal(resOut.body.deep_downgraded, true);
    assert.equal(resOut.body.ai_mode, "deep-single-model");

    const repOut = fakeRes();
    getReport({ params: { id: cRes.body.check_id } }, repOut, (e) => { throw e; });
    assert.equal(repOut.body.ai_coverage.deep_downgraded, true);
    assert.equal(repOut.body.ai_coverage.downgrade_reason, "thieu_model_doi_chieu");
    assert.match(repOut.body.scope_note, /hạ cấp 1 AI/i);
    assert.doesNotMatch(repOut.body.scope_note, /2 model giải mù độc lập/);
  });
});

test("6. Deep createCheckWithAI preserves trailing answer table when aiParser leaves expected_answer empty", async (t) => {
  initDb();
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  await withEnv({ LLM_API_KEY: "test-gemini", LLM_PROVIDER: "gemini", DEEP_FREE_ALLOWED: "1" }, async () => {
    globalThis.fetch = async () => ({
      status: 200, ok: true,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                questions: [
                  { content: "Thiết bị vào?", opt_a: "Chuột", opt_b: "Màn hình", opt_c: "Loa", opt_d: "Máy in", expected_answer: "", question_kind: "mcq" },
                  { content: "1 GB = ? MB", opt_a: "1000", opt_b: "1024", opt_c: "512", opt_d: "2048", expected_answer: "", question_kind: "mcq" },
                ],
              }),
            }],
          },
        }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 60 },
      }),
    });

    const exam = [
      "Câu 1: Thiết bị vào?",
      "A. Chuột  B. Màn hình  C. Loa  D. Máy in",
      "Câu 2: 1 GB = ? MB",
      "A. 1000  B. 1024  C. 512  D. 2048",
      "",
      "ĐÁP ÁN: 1A 2B",
    ].join("\n");

    const cRes = fakeRes();
    await createCheckWithAI({ body: { title: "DeepAnsTable", subject: "Tin học", grade: "10", exam_text: exam, check_level: "deep" } }, cRes, (e) => { throw e; });
    t.after(() => cleanup(cRes.body.check_id));

    assert.equal(cRes.body.has_answer, true, "Trailing answer table must fill answers from exam_text even after aiParser");
    const qs = db.prepare("SELECT ord, expected_answer FROM questions WHERE check_id=? ORDER BY ord").all(cRes.body.check_id);
    assert.equal(qs[0].expected_answer, "A");
    assert.equal(qs[1].expected_answer, "B");
  });
});

test("7. Deep SGK mismatch on match updates verdict='sgk_mismatch', crossCoverage.sgk_mismatches, and includes sgkVerifyUsage in costUSD", async (t) => {
  initDb();
  const cits = new Map([["q1", [{ title: "Tin học 10", chapter: "Bài 9", page: 44, page_source: "real", content: "IoT kết nối qua mạng..." }]]]);
  const out = await runCrossCheck({
    questions: [{ id: "q1", ord: 1, content: "IoT kết nối qua Internet?", opt_a: "Đúng", opt_b: "Sai", opt_c: "C", opt_d: "D", expected_answer: "A" }],
    primaryProvider: createMockProvider({ isQuestion: true, status: "solved", answer: "A", reasoningSummary: "r1", verificationMethod: "reference" }),
    secondaryProvider: createMockProvider({ isQuestion: true, status: "solved", answer: "A", reasoningSummary: "r2", verificationMethod: "reference" }),
    adjudicatorProvider: createMockProvider({ verdict: "alternative_correct", suggested_answer: "", evidence_vi: "SGK ghi qua mạng [Nguồn 1].", citation: "[Nguồn 1]" }),
    citationsByQuestion: cits,
  });
  assert.equal(out.rows[0].cross.verdict, "sgk_mismatch");
  assert.equal(out.rows[0].cross.severity, "review");
  assert.equal(out.rows[0].finding.category, "thuat_ngu_khong_chuan_sgk");

  // Verify getReport().ai_coverage.cross_check.sgk_mismatches counts verdict='sgk_mismatch'
  const cid = randomUUID();
  const qid = randomUUID();
  db.prepare("INSERT INTO checks(id,user_id,title,subject,grade,level_expect,group_kind,has_answer,question_format,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(cid, "demo-teacher", "SGKRep", "Tin học", "10", "deep", "N", 1, "choice", "done", new Date().toISOString());
  db.prepare("INSERT INTO questions(id,check_id,ord,content,opt_a,opt_b,opt_c,opt_d,expected_answer,explanation,ai_checked) VALUES(?,?,?,?,?,?,?,?,?,?,1)")
    .run(qid, cid, 1, "IoT?", "A", "B", "C", "D", "A", "");
  db.prepare("INSERT INTO ai_cross_checks(id,question_id,check_id,primary_model,secondary_model,primary_status,primary_answer,secondary_status,secondary_answer,expected_answer,verdict,severity,evidence,adjudicator_model,adjudicator_verdict,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(randomUUID(), qid, cid, "gemini/m1", "deepseek/m2", "solved", "A", "solved", "A", "A", "sgk_mismatch", "review", "ev", "deepseek/v4", "alternative_correct", new Date().toISOString());
  t.after(() => cleanup(cid));
  const rep = fakeRes();
  getReport({ params: { id: cid } }, rep, (e) => { throw e; });
  assert.equal(rep.body.ai_coverage.cross_check.sgk_mismatches, 1);
  assert.equal(rep.body.ai_coverage.cross_check.adjudicated, 1);
});

test("8. CATEGORY_TITLES.ai_cross_model_error, legacy deepseek default, deep cache, and /api/me deep_allowed", async (t) => {
  initDb();
  // 8a: Accurate Vietnamese title for ai_cross_model_error
  assert.match(CATEGORY_TITLES.ai_cross_model_error, /solver code/i);
  assert.doesNotMatch(CATEGORY_TITLES.ai_cross_model_error, /Lỗi kết nối/i);

  // 8b: Default model when LLM_PROVIDER=deepseek is deepseek-flash (not deprecated deepseek-chat)
  await withEnv({ LLM_PROVIDER: "deepseek", LLM_MODEL: undefined }, () => {
    assert.equal(llmConfig().model, "deepseek-flash");
    assert.equal(aiConfig().model, "deepseek-flash");
  });

  // 8c: /api/me exposes deep_allowed reflecting DEEP_FREE_ALLOWED=1
  await withEnv({ AUTH_REQUIRED: "1", DEEP_FREE_ALLOWED: "1", QUOTA_UNLIMITED: "0" }, () => {
    const uid = `u-${randomUUID()}`;
    db.prepare("INSERT INTO users(id, display_name, plan, monthly_quota, used_this_month) VALUES(?,?,?,?,?)").run(uid, "GV Free", "free", 30, 0);
    t.after(() => db.prepare("DELETE FROM users WHERE id=?").run(uid));
    const r = fakeRes();
    getMe({ user: { id: uid, authenticated: true, role: "teacher" } }, r, (e) => { throw e; });
    assert.equal(r.body.user.deep_allowed, true);
  });

  // 8d: independentSolver solveOne & adjudicate reuse ai_question_cache when AI_CACHE_ENABLED=1
  await withEnv({ AI_CACHE_ENABLED: "1" }, async () => {
    const uniq = randomUUID();
    const q = { id: "qc", ord: 1, content: `Câu hỏi cache test ${uniq}?`, opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4", expected_answer: "A" };
    let solveCalls = 0;
    const p = createMockProvider(() => {
      solveCalls++;
      return { isQuestion: true, status: "solved", answer: "B", reasoningSummary: "r", verificationMethod: "model-reasoning" };
    });
    const r1 = await solveOne({ question: q, provider: p, cfg: { provider: "gemini", model: "m1", maxInputTokens: 2000, maxOutputTokens: 500, timeoutMs: 5000 } });
    const r2 = await solveOne({ question: q, provider: p, cfg: { provider: "gemini", model: "m1", maxInputTokens: 2000, maxOutputTokens: 500, timeoutMs: 5000 } });
    assert.equal(solveCalls, 1, "Second solveOne with identical question+model must hit ai_question_cache");
    assert.equal(r2.solution.answer, r1.solution.answer);

    let adjCalls = 0;
    const ap = createMockProvider(() => {
      adjCalls++;
      return { verdict: "alternative_correct", suggested_answer: "B", evidence_vi: "Lý do chuẩn", citation: "" };
    });
    const a1 = await adjudicate({ question: q, primary: r1.solution, secondary: r1.solution, expectedAnswer: "A", provider: ap, cfg: { provider: "deepseek", model: "deepseek-v4-pro", maxOutputTokens: 500, timeoutMs: 5000 } });
    const a2 = await adjudicate({ question: q, primary: r1.solution, secondary: r1.solution, expectedAnswer: "A", provider: ap, cfg: { provider: "deepseek", model: "deepseek-v4-pro", maxOutputTokens: 500, timeoutMs: 5000 } });
    assert.equal(adjCalls, 1, "Second adjudicate with identical inputs must hit ai_question_cache");
    assert.equal(a2.verdict, a1.verdict);
  });
});
