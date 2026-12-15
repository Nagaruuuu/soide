import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, initDb } from "../src/db/db.js";
import { runCheck, getCheckJob } from "../src/routes/checks.js";
import { getJob } from "../src/modules/knowledge/jobs.js";
import { rateLimit } from "../src/middleware/rateLimit.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import adminRouter from "../src/routes/admin.js";

initDb();

function fakeRes() {
  const r = { code: 200, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}

test("runCheck: ignores userId, id, and non-function onProgress in req.body (blocks IDOR/pollution)", async (t) => {
  const victim = "victim-" + randomUUID();
  const attacker = "attacker-" + randomUUID();
  const checkId = "chk-" + randomUUID();
  const qId = "q-" + randomUUID();
  db.prepare("INSERT INTO users(id, display_name, plan, monthly_quota, used_this_month) VALUES(?,?,?,?,?)").run(victim, "V", "free", 30, 0);
  db.prepare("INSERT INTO users(id, display_name, plan, monthly_quota, used_this_month) VALUES(?,?,?,?,?)").run(attacker, "A", "free", 30, 0);
  db.prepare("INSERT INTO checks(id, user_id, title, subject, grade, level_expect, group_kind, status, created_at) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(checkId, victim, "Victim Exam", "Toán", "10", "standard", "T", "created", new Date().toISOString());
  db.prepare("INSERT INTO questions(id, check_id, ord, content, opt_a, opt_b, opt_c, opt_d, expected_answer) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(qId, checkId, 1, "2+2=?", "3", "4", "5", "6", "B");

  t.after(() => {
    db.prepare("DELETE FROM findings WHERE question_id=?").run(qId);
    db.prepare("DELETE FROM questions WHERE id=?").run(qId);
    db.prepare("DELETE FROM checks WHERE id=?").run(checkId);
    db.prepare("DELETE FROM users WHERE id IN (?,?)").run(victim, attacker);
  });

  // Attacker tries to run own non-existent check while injecting victim's id & userId in req.body
  const req = {
    params: { id: "non-existent-" + randomUUID() },
    user: { id: attacker, authenticated: true, role: "teacher" },
    body: { id: checkId, userId: victim, onProgress: "not-a-function" },
  };
  let caught = null;
  await runCheck(req, fakeRes(), (e) => { caught = e; });
  assert.ok(caught, "Expected runCheck to reject with NOT_FOUND, not run victim's check");
  assert.equal(caught.code, "NOT_FOUND");
});

test("getJob & getCheckJob: null user_id jobs are hidden from non-admin users", (t) => {
  const ingestId = "ing-" + randomUUID();
  const chkId = "chk-" + randomUUID();
  const chkJobId = "cj-" + randomUUID();
  const now = new Date().toISOString();
  db.prepare("INSERT INTO ingest_jobs(id, original_name, file_path, meta, user_id, status, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?)")
    .run(ingestId, "shared.pdf", "/tmp/x.pdf", "{}", null, "queued", now, now);
  db.prepare("INSERT INTO check_jobs(id, check_id, user_id, status, created_at, updated_at) VALUES(?,?,?,?,?,?)")
    .run(chkJobId, chkId, null, "queued", now, now);

  t.after(() => {
    db.prepare("DELETE FROM ingest_jobs WHERE id=?").run(ingestId);
    db.prepare("DELETE FROM check_jobs WHERE id=?").run(chkJobId);
  });

  assert.equal(getJob(ingestId, "teacher-123"), null);
  assert.ok(getJob(ingestId, null));
  assert.equal(getCheckJob(chkJobId, "teacher-123"), null);
  assert.ok(getCheckJob(chkJobId, null));
});

test("rateLimit: unauthenticated users are bucketed by IP, not shared demo-teacher ID", () => {
  const mw = rateLimit({ windowMs: 60_000, max: 2 });
  const hit = (ip) => {
    let err = null;
    mw({ ip, user: { id: "demo-teacher", authenticated: false } }, {}, (e) => { err = e || null; });
    return err;
  };
  assert.equal(hit("1.1.1.1"), null);
  assert.equal(hit("1.1.1.1"), null);
  assert.equal(hit("1.1.1.1")?.status, 429);
  assert.equal(hit("2.2.2.2"), null);
});

test("admin /admin/upgrade: rejects non-numeric monthly_quota with 400", async (t) => {
  const uid = "adm-u-" + randomUUID();
  db.prepare("INSERT INTO users(id, display_name, plan, monthly_quota, used_this_month) VALUES(?,?,?,?,?)")
    .run(uid, "U", "free", 30, 0);
  t.after(() => { db.prepare("DELETE FROM users WHERE id=?").run(uid); });

  const layer = adminRouter.stack.find((l) => l.route?.path === "/admin/upgrade");
  const handler = layer.route.stack[0].handle;
  const res = fakeRes();
  await handler({ body: { user_id: uid, plan: "premium", monthly_quota: "not-a-number" } }, res, () => {});
  assert.equal(res.code, 400);
  const row = db.prepare("SELECT monthly_quota FROM users WHERE id=?").get(uid);
  assert.equal(row.monthly_quota, 30);
});

test("errorHandler: hides internal error message on HTTP 500", () => {
  const res = fakeRes();
  const origErr = console.error;
  console.error = () => {};
  try {
    errorHandler(new Error("SQLITE_ERROR: near SELECT syntax at /app/src/db.js"), {}, res, () => {});
  } finally {
    console.error = origErr;
  }
  assert.equal(res.code, 500);
  assert.ok(!/SQLITE_ERROR|\/app\//.test(res.body.message_vi), `Leaked internal message: ${res.body.message_vi}`);
});
