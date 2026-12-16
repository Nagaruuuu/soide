// E2E chế độ Chuyên sâu: 2 model giải mù -> đối chiếu chéo -> trọng tài khi lệch.
// Mock toàn bộ HTTP, không cần key thật, không gọi mạng.
import test from "node:test";
import assert from "node:assert";
import { randomUUID } from "node:crypto";
import { db, initDb } from "../src/db/db.js";
import { runCheck, getResults, getReport } from "../src/routes/checks.js";

function fakeRes() {
  const r = { code: 200, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}

function seedDeep(questions) {
  const cid = randomUUID();
  db.prepare("INSERT INTO checks(id,user_id,title,subject,grade,level_expect,group_kind,has_answer,question_format,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(cid, "demo-teacher", "Đề deep", "Tin học", "10", "deep", "N", 1, "choice", "created", new Date().toISOString());
  const ins = db.prepare("INSERT INTO questions(id,check_id,ord,content,opt_a,opt_b,opt_c,opt_d,expected_answer,explanation) VALUES(?,?,?,?,?,?,?,?,?,?)");
  questions.forEach((q, i) => ins.run(randomUUID(), cid, i + 1, q.content, q.opt_a, q.opt_b, q.opt_c, q.opt_d, q.expected_answer, ""));
  return cid;
}

function cleanup(cid) {
  db.prepare("DELETE FROM ai_cross_checks WHERE check_id=?").run(cid);
  db.prepare("DELETE FROM ai_cost_log WHERE check_id=?").run(cid);
  db.prepare("DELETE FROM citations WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(cid);
  db.prepare("DELETE FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(cid);
  db.prepare("DELETE FROM questions WHERE check_id=?").run(cid);
  db.prepare("DELETE FROM checks WHERE id=?").run(cid);
}

function mockHttp() {
  const calls = { gemini: 0, deepseekSolve: 0, adjudicator: 0 };
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (String(url).includes("generativelanguage")) {
      calls.gemini++;
      const solution = { status: "solved", answer: "B", reasoningSummary: "giải theo SGK", verificationMethod: "model-reasoning", warnings: [] };
      return {
        status: 200, ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify(solution) }] } }],
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 },
        }),
      };
    }
    if (String(url).includes("/chat/completions")) {
      const sys = body.messages?.[0]?.content || "";
      if (/trọng tài/i.test(sys)) {
        calls.adjudicator++;
        const text = JSON.stringify({ verdict: "teacher_correct", suggested_answer: "", evidence_vi: "Đáp án GV khớp định nghĩa SGK.", citation: "[Nguồn 1]" });
        return {
          status: 200, ok: true,
          json: async () => ({
            choices: [{ message: { content: text } }],
            usage: { prompt_tokens: 80, completion_tokens: 15, prompt_cache_hit_tokens: 10 },
          }),
        };
      }
      calls.deepseekSolve++;
      const solution = { status: "solved", answer: "B", reasoningSummary: "tôi hiểu theo cách khác", verificationMethod: "model-reasoning", warnings: [] };
      return {
        status: 200, ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify(solution) } }],
          usage: { prompt_tokens: 90, completion_tokens: 18, prompt_cache_hit_tokens: 0 },
        }),
      };
    }
    throw new Error(`URL lạ: ${url}`);
  };
  return { fetch, calls };
}

test("deep E2E: chạy 2 model, lưu ai_cross_checks, trọng tài chỉ khi lệch, report nói thật", async (t) => {
  initDb();
  const keep = { ...process.env };
  t.after(() => {
    for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
    Object.assign(process.env, keep);
    globalThis.fetch = orig;
  });
  process.env.LLM_API_KEY = "test-gemini";
  process.env.LLM_PROVIDER = "gemini";
  process.env.DEEPSEEK_API_KEY = "test-deepseek";
  process.env.CROSS_CHECK_MODE = "all";
  process.env.DEEP_MAX_QUESTIONS_PER_RUN = "2";
  process.env.AI_SOLVE_CONCURRENCY = "2";
  process.env.AI_BATCH_SIZE = "1";
  process.env.CROSS_ADJUDICATOR_MODEL = "deepseek-v4-pro";
  process.env.CROSS_MAX_COST_USD = "0";
  process.env.LLM_PRICE_IN = "0.1";
  process.env.LLM_PRICE_OUT = "0.4";
  process.env.DEEPSEEK_PRICE_IN = "0.15";
  process.env.DEEPSEEK_PRICE_OUT = "0.6";

  const cid = seedDeep([
    { content: "Câu 1: Phát biểu nào sau đây đúng về mạng máy tính?", opt_a: "A đúng", opt_b: "B đúng", opt_c: "C đúng", opt_d: "D đúng", expected_answer: "A" },
    { content: "Câu 2: Thiết bị nào dùng để kết nối các máy tính trong mạng?", opt_a: "A", opt_b: "B", opt_c: "C", opt_d: "D", expected_answer: "A" },
  ]);
  t.after(() => cleanup(cid));

  const { fetch, calls } = mockHttp();
  const orig = globalThis.fetch;
  globalThis.fetch = fetch;

  const res = fakeRes();
  await runCheck({ params: { id: cid }, body: {} }, res, (e) => { throw e; });
  assert.equal(res.code, 200);
  assert.equal(res.body.ai.mode, "cross-check");
  assert.equal(res.body.ai.checked, 2);
  assert.equal(res.body.ai.cross_checked, 2);
  assert.equal(res.body.ai.disagreements, 2);
  assert.equal(res.body.ai.adjudicated, 2);
  assert.equal(calls.gemini, 2);
  assert.equal(calls.deepseekSolve, 2);
  assert.equal(calls.adjudicator, 2);
  assert.match(res.body.model, /gemini\/.+ \+ deepseek\/.+/);

  const r = fakeRes();
  getResults({ params: { id: cid } }, r, (e) => { throw e; });
  const qs = r.body.questions;
  assert.equal(qs.length, 2);
  for (const q of qs) {
    assert.ok(q.ai_cross_check, "phải trả dữ liệu đối chiếu chéo thật");
    assert.equal(q.ai_cross_check.verdict, "mismatch");
    assert.equal(q.ai_cross_check.primary_answer, "B");
    assert.equal(q.ai_cross_check.secondary_answer, "B");
    assert.equal(q.ai_cross_check.adjudicator_verdict, "teacher_correct");
  }

  const rep = fakeRes();
  getReport({ params: { id: cid } }, rep, (e) => { throw e; });
  const cc = rep.body.ai_coverage.cross_check;
  assert.equal(cc.checked, 2);
  assert.equal(cc.mismatches, 2);
  assert.equal(cc.adjudicated, 2);

  const costs = db.prepare("SELECT model, COUNT(*) n FROM ai_cost_log WHERE check_id=? GROUP BY model").all(cid);
  assert.equal(costs.length, 3, "phải ghi cost riêng cho 2 solver + trọng tài");
  const byModel = Object.fromEntries(costs.map((c) => [c.model, Number(c.n)]));
  assert.equal(byModel["gemini/gemini-2.5-flash-lite"], 1);
  assert.equal(byModel["deepseek/deepseek-flash"], 1);
  assert.equal(byModel["deepseek/deepseek-v4-pro"], 1);
});

test("deep E2E: thiếu DEEPSEEK_API_KEY -> KHÔNG giả vờ đối chiếu chéo", async (t) => {
  initDb();
  const keep = { ...process.env };
  t.after(() => {
    for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
    Object.assign(process.env, keep);
    globalThis.fetch = orig;
  });
  process.env.LLM_API_KEY = "test-gemini";
  process.env.LLM_PROVIDER = "gemini";
  delete process.env.DEEPSEEK_API_KEY;
  process.env.DEEP_MAX_QUESTIONS_PER_RUN = "2";

  const cid = seedDeep([
    { content: "Câu 1: Phát biểu nào sau đây đúng về mạng máy tính?", opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d", expected_answer: "A" },
  ]);
  t.after(() => cleanup(cid));

  const orig = globalThis.fetch;
  let deepseekCalled = false;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("/chat/completions")) { deepseekCalled = true; throw new Error("không được gọi DeepSeek"); }
    const sys = JSON.parse(init.body).system_instruction?.parts?.[0]?.text || "";
    const out = String(sys).includes("ra đề")
      ? { answer: "A", steps: "s", confidence: "cao" }
      : { category: "ok", evidence: "on", suggested_answer: "", fix_suggestion: "", severity: "ok", confidence: "cao" };
    return {
      status: 200, ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] } }], usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 10 } }),
    };
  };

  const res = fakeRes();
  await runCheck({ params: { id: cid }, body: {} }, res, (e) => { throw e; });
  assert.equal(res.body.ai.mode, "deep-single-model");
  assert.equal(deepseekCalled, false);
  const n = db.prepare("SELECT COUNT(*) n FROM ai_cross_checks WHERE check_id=?").get(cid).n;
  assert.equal(n, 0);

  const r = fakeRes();
  getResults({ params: { id: cid } }, r, (e) => { throw e; });
  assert.equal(r.body.questions[0].ai_cross_check, undefined);
});
