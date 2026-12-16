import test from "node:test";
import assert from "node:assert/strict";
import { db, initDb } from "../src/db/db.js";
import { parseExamText } from "../src/modules/parser/parser.js";
import { needsAiStructureParse } from "../src/modules/parser/aiParser.js";
import { createCheck, createCheckWithAI, runCheck, getResults } from "../src/routes/checks.js";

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

test("needsAiStructureParse skips AI parser for clean structured MCQ text and triggers for broken PDF / empty parse", () => {
  const clean = [
    "Câu 1: Thiết bị nào sau đây là thiết bị vào của máy tính?",
    "A. Chuột   B. Màn hình   C. Máy in   D. Loa",
    "Đáp án: A",
    "",
    "Câu 2: Dung lượng 1 GB bằng bao nhiêu MB?",
    "A. 1000   B. 1024   C. 512   D. 2048",
    "Đáp án: B",
  ].join("\n");
  const roughClean = parseExamText(clean);
  assert.equal(needsAiStructureParse(clean, roughClean, { mode: "auto" }).needed, false);
  assert.equal(needsAiStructureParse(clean, roughClean, { mode: "always" }).needed, true);
  assert.equal(needsAiStructureParse(clean, roughClean, { mode: "off" }).needed, false);

  const brokenPdf = "Phầ\nn I\nN\nguyễn Văn A\nCâu 1: Em hãy trình\nbày khái niệm";
  assert.equal(needsAiStructureParse(brokenPdf, [], { mode: "auto" }).needed, true);

  const brokenLines = "Câu 1: Thiết b\nị nào là thiế\nt bị vào?\nA. Chuộ\nt\nB. Loa\nC. Màn hình\nD. Máy in";
  assert.equal(needsAiStructureParse(brokenLines, parseExamText(brokenLines), { mode: "auto" }).needed, true);

  // CRLF broken PDF wraps must still trigger
  const crlfBroken = "Câu 1: Thiết b\r\nị nào là thiế\r\nt bị vào?\r\nA. Chuộ\r\nt\r\nB. Loa\r\nC. Màn hình\r\nD. Máy in";
  assert.equal(needsAiStructureParse(crlfBroken, parseExamText(crlfBroken), { mode: "auto" }).needed, true);

  // Parser warnings (jumped/duplicate numbering) must trigger AI parser
  const jumped = [
    "Câu 1: Thiết bị vào là gì?",
    "A. Chuột   B. Màn hình   C. Máy in   D. Loa",
    "",
    "Câu 3: 1 GB bằng bao nhiêu MB?",
    "A. 1000   B. 1024   C. 512   D. 2048",
  ].join("\n");
  assert.equal(needsAiStructureParse(jumped, parseExamText(jumped), { mode: "auto" }).needed, true);

  // Collapsed A/B/C/D options stuck inside content with optCount===0 must trigger
  const embedded = [{ content: "Câu 1: Chọn đúng A. Một B. Hai C. Ba D. Bốn", opt_a: "", opt_b: "", opt_c: "", opt_d: "" }];
  assert.equal(needsAiStructureParse("Câu 1: Chọn đúng A. Một B. Hai C. Ba D. Bốn", embedded, { mode: "auto" }).needed, true);
});

test("createCheckWithAI skips blocking parseExamWithAI call on clean structured exam when AI_PARSER_MODE=auto", async (t) => {
  initDb();
  const keep = { ...process.env };
  const origFetch = globalThis.fetch;
  t.after(() => {
    for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
    Object.assign(process.env, keep);
    globalThis.fetch = origFetch;
  });
  process.env.LLM_API_KEY = "test-gemini";
  process.env.LLM_PROVIDER = "gemini";
  process.env.DEEP_FREE_ALLOWED = "1";
  process.env.AI_PARSER_MODE = "auto";

  let aiParserCalls = 0;
  globalThis.fetch = async () => {
    aiParserCalls++;
    return { status: 200, ok: true, headers: { get: () => null }, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"questions":[]}' }] } }] }) };
  };

  const clean = [
    "Câu 1: Thiết bị nào sau đây là thiết bị vào?",
    "A. Chuột   B. Màn hình   C. Máy in   D. Loa",
    "Đáp án: A",
    "",
    "Câu 2: 1 GB bằng bao nhiêu MB?",
    "A. 1000   B. 1024   C. 512   D. 2048",
    "Đáp án: B",
  ].join("\n");

  const res = fakeRes();
  await createCheckWithAI({ body: { title: "CleanDeep", subject: "Tin học", grade: "10", exam_text: clean, check_level: "deep" } }, res, (e) => { throw e; });
  t.after(() => cleanup(res.body.check_id));

  assert.equal(aiParserCalls, 0, "Clean exam must skip blocking parseExamWithAI in auto mode");
  assert.equal(res.body.question_count, 2);
});

test("Deep mode skips redundant 2-AI calls on deterministic Python solver blocker when no SGK citations exist", async (t) => {
  initDb();
  const keep = { ...process.env };
  const origFetch = globalThis.fetch;
  t.after(() => {
    for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
    Object.assign(process.env, keep);
    globalThis.fetch = origFetch;
  });
  process.env.LLM_API_KEY = "test-gemini";
  process.env.LLM_PROVIDER = "gemini";
  process.env.DEEPSEEK_API_KEY = "test-deepseek";
  process.env.CROSS_CHECK_MODE = "all";
  process.env.CROSS_MAX_COST_USD = "0";
  process.env.DEEP_SKIP_SOLVER_PROVEN = "1";
  process.env.RAG_IN_PIPELINE = "0";
  process.env.AI_CACHE_ENABLED = "0";

  let llmCalls = 0;
  globalThis.fetch = async () => {
    llmCalls++;
    return {
      status: 200, ok: true, headers: { get: () => null },
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ isQuestion: true, status: "solved", answer: "B", reasoningSummary: "r", verificationMethod: "model-reasoning", warnings: [] }) }] } }],
        choices: [{ message: { content: JSON.stringify({ isQuestion: true, status: "solved", answer: "B", reasoningSummary: "r", verificationMethod: "model-reasoning", warnings: [] }) } }],
        usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 20 },
        usage: { prompt_tokens: 50, completion_tokens: 20 },
      }),
    };
  };

  const cRes = fakeRes();
  createCheck({
    body: {
      title: "DeepSolverBlocker",
      subject: "Toán",
      grade: "10",
      check_level: "deep",
      questions: [
        // Pure arithmetic with WRONG expected_answer -> Python solver proves blocker dap_an_sai -> no need to waste 2 AI calls!
        { content: "Giá trị của 2 + 3 * 4 bằng bao nhiêu?", opt_a: "20", opt_b: "14", opt_c: "12", opt_d: "24", expected_answer: "A" },
      ],
    },
  }, cRes, (e) => { throw e; });
  t.after(() => cleanup(cRes.body.check_id));

  await runCheck({ params: { id: cRes.body.check_id }, body: {} }, fakeRes(), (e) => { throw e; });
  assert.equal(llmCalls, 0, "Deep mode must skip wasted 2-AI calls when Python solver already proved blocker dap_an_sai and no citations exist");

  const out = fakeRes();
  getResults({ params: { id: cRes.body.check_id } }, out, (e) => { throw e; });
  assert.equal(out.body.questions[0].ai_skip_reason, "khong_can_ai");
  assert.ok(out.body.questions[0].findings.some((f) => f.severity === "blocker" && f.category === "dap_an_sai" && f.suggested_answer === "B"));
});
