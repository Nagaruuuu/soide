import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, initDb } from "../src/db/db.js";
import { createCheck, createCheckWithAI, recoverCheckJobs, runCheckPipeline } from "../src/routes/checks.js";
import textbooksRouter from "../src/routes/textbooks.js";
import { checkQuota } from "../src/modules/quota/quota.js";

initDb();

function fakeRes() {
  const r = { code: 200, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}

test("createCheckWithAI: exhausted free user does NOT trigger parseExamWithAI LLM call", async (t) => {
  const uid = "q-bypass-" + randomUUID();
  const month = new Date().toISOString().slice(0, 7);
  db.prepare("INSERT INTO users(id, display_name, plan, monthly_quota, used_this_month, quota_month) VALUES(?,?,?,?,?,?)")
    .run(uid, "Free Exhausted", "free", 30, 30, month);

  const origKey = process.env.LLM_API_KEY;
  const origFetch = globalThis.fetch;
  let fetchCalls = 0;
  process.env.LLM_API_KEY = "dummy-test-key";
  globalThis.fetch = async () => {
    fetchCalls++;
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"questions":[{"content":"2+2=?","opt_a":"3","opt_b":"4","opt_c":"5","opt_d":"6"}]}' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 } }) };
  };
  t.after(() => {
    if (origKey === undefined) delete process.env.LLM_API_KEY; else process.env.LLM_API_KEY = origKey;
    globalThis.fetch = origFetch;
    db.prepare("DELETE FROM users WHERE id=?").run(uid);
  });

  let caught = null;
  await createCheckWithAI({
    user: { id: uid, authenticated: true, role: "teacher" },
    body: {
      title: "Test bypass",
      subject: "Toán",
      check_level: "deep",
      exam_text: "Câu 1: 2+2=?\nA. 3\nB. 4\nC. 5\nD. 6",
    },
  }, fakeRes(), (e) => { caught = e; });

  assert.equal(fetchCalls, 0, "LLM was called before quota/paywall check!");
  assert.ok(caught);
  assert.ok(caught.status === 402);
});

test("createCheck: rejects non-array questions and rolls back without orphan check row", () => {
  const uid = "q-tx-" + randomUUID();
  db.prepare("INSERT INTO users(id, display_name, plan, monthly_quota, used_this_month) VALUES(?,?,?,?,?)")
    .run(uid, "U", "free", 30, 0);
  const title = "UniqueTitle-" + randomUUID();
  let caught = null;
  createCheck({
    user: { id: uid, authenticated: true, role: "teacher" },
    body: { title, subject: "Toán", questions: "not-an-array" },
  }, fakeRes(), (e) => { caught = e; });
  assert.ok(caught);
  assert.equal(caught.status, 400);
  const orphan = db.prepare("SELECT id FROM checks WHERE title=?").get(title);
  assert.equal(orphan, undefined);
  db.prepare("DELETE FROM users WHERE id=?").run(uid);
});

test("createCheck: atomic rollback when questions insert throws (no orphan check or quota charge)", () => {
  const uid = "q-tx2-" + randomUUID();
  const month = new Date().toISOString().slice(0, 7);
  db.prepare("INSERT INTO users(id, display_name, plan, monthly_quota, used_this_month, quota_month) VALUES(?,?,?,?,?,?)")
    .run(uid, "U", "free", 30, 0, month);
  const title = "AtomicTitle-" + randomUUID();
  let caught = null;
  createCheck({
    user: { id: uid, authenticated: true, role: "teacher" },
    body: { title, subject: "Toán", questions: [{ content: { nestedObj: 1 }, opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4" }] },
  }, fakeRes(), (e) => { caught = e; });
  assert.ok(caught);
  const orphan = db.prepare("SELECT id FROM checks WHERE title=?").get(title);
  assert.equal(orphan, undefined, "Orphan check row created when question insert failed!");
  const qLeft = checkQuota(0, uid).quota_left;
  assert.equal(qLeft, 30);
  db.prepare("DELETE FROM users WHERE id=?").run(uid);
});

test("runCheckPipeline(force=false) & recoverCheckJobs: does not skip Phase 2 when Phase 1 'ok' findings already exist", async (t) => {
  const uid = "rec-u-" + randomUUID();
  const chkId = "rec-c-" + randomUUID();
  const qId = "rec-q-" + randomUUID();
  const jobId = "rec-j-" + randomUUID();
  const now = new Date().toISOString();
  db.prepare("INSERT INTO users(id, display_name, plan, monthly_quota, used_this_month) VALUES(?,?,?,?,?)").run(uid, "R", "free", 30, 0);
  db.prepare("INSERT INTO checks(id, user_id, title, subject, grade, level_expect, group_kind, has_answer, question_format, status, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(chkId, uid, "Recover Test", "Tin học", "10", "standard", "N", 1, "choice", "created", now);
  db.prepare("INSERT INTO questions(id, check_id, ord, content, opt_a, opt_b, opt_c, opt_d, expected_answer, ai_checked, ai_skip_reason) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(qId, chkId, 1, "Bit là đơn vị nhỏ nhất?", "Đúng", "Sai", "Tùy", "Không", "A", 0, "pending");
  // Simulate Phase 1 having written an 'ok' finding right before server restart
  db.prepare("INSERT INTO findings(id, question_id, severity, category, evidence, status) VALUES(?,?,?,?,?,?)")
    .run("f-" + randomUUID(), qId, "ok", "on", "Không có lỗi hình thức.", "pending");
  db.prepare("INSERT INTO check_jobs(id, check_id, user_id, status, created_at, updated_at) VALUES(?,?,?,?,?,?)")
    .run(jobId, chkId, uid, "processing", now, now);

  t.after(() => {
    db.prepare("DELETE FROM check_jobs WHERE id=?").run(jobId);
    db.prepare("DELETE FROM findings WHERE question_id=?").run(qId);
    db.prepare("DELETE FROM questions WHERE id=?").run(qId);
    db.prepare("DELETE FROM checks WHERE id=?").run(chkId);
    db.prepare("DELETE FROM users WHERE id=?").run(uid);
  });

  const out = await runCheckPipeline({ id: chkId, userId: uid, force: false });
  assert.equal(out.status, "done");
  const chkRow = db.prepare("SELECT status, matrix_summary FROM checks WHERE id=?").get(chkId);
  assert.equal(chkRow.status, "done", "checks.status remained 'created' on force=false recovery!");
  assert.ok(chkRow.matrix_summary, "matrix_summary was skipped on recovery!");
  const qRow = db.prepare("SELECT ai_skip_reason FROM questions WHERE id=?").get(qId);
  assert.notEqual(qRow.ai_skip_reason, "pending", "Phase 2 did not run/finalize question!");
});
