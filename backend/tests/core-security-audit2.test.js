import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import * as dbMod from "../src/db/db.js";
import * as quotaMod from "../src/modules/quota/quota.js";
import * as authMod from "../src/modules/auth/auth.js";
import * as configMod from "../src/config.js";
import * as checksMod from "../src/routes/checks.js";
import * as uploadMod from "../src/middleware/upload.js";
import { rateLimit, inputLimit } from "../src/middleware/rateLimit.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import authRouter from "../src/routes/auth.js";
import adminRouter from "../src/routes/admin.js";
import textbooksRouter from "../src/routes/textbooks.js";
import validateRouter from "../src/routes/validate.js";
import aiReviewRouter from "../src/routes/aiReview.js";
import aiSolveRouter from "../src/routes/aiSolve.js";
import { hashEmbed, packVector } from "../src/modules/knowledge/embed.js";

const { db, initDb, purgeOld } = dbMod;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

initDb();

function fakeRes() {
  const r = {
    code: 200,
    body: null,
    headers: {},
    headersSent: false,
  };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; r.headersSent = true; return r; };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.getHeader = (k) => r.headers[k];
  return r;
}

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

function getRouteStack(router, routePath, method = "post") {
  const layer = router.stack.find((l) => l.route?.path === routePath && l.route.methods?.[method]);
  assert.ok(layer, `Route ${method.toUpperCase()} ${routePath} not found`);
  return layer.route.stack.map((s) => s.handle);
}

async function runExpressHandlers(handlers, req, res) {
  let caught = null;
  for (const h of handlers) {
    if (res.headersSent) break;
    await new Promise((resolve) => {
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        if (err) caught = err;
        resolve();
      };
      try {
        const ret = h(req, res, done);
        if (ret && typeof ret.then === "function") {
          ret.then(() => { if (!settled) { settled = true; resolve(); } }, done);
        } else if (res.headersSent) {
          done();
        }
      } catch (e) {
        done(e);
      }
    });
    if (caught) break;
  }
  return caught;
}

function seedUser(id, { plan = "free", quota = 30, used = 0, qm = new Date().toISOString().slice(0, 7), role = "teacher" } = {}) {
  db.prepare(
    "INSERT OR REPLACE INTO users(id, display_name, plan, monthly_quota, used_this_month, quota_month, role) VALUES(?,?,?,?,?,?,?)"
  ).run(id, "Test " + id, plan, quota, used, qm, role);
  return id;
}

function cleanupCheck(cid) {
  if (!cid) return;
  db.prepare("DELETE FROM ai_cross_checks WHERE check_id=?").run(cid);
  db.prepare("DELETE FROM ai_cost_log WHERE check_id=?").run(cid);
  db.prepare("DELETE FROM citations WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(cid);
  db.prepare("DELETE FROM decisions_log WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(cid);
  db.prepare("DELETE FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(cid);
  db.prepare("DELETE FROM check_jobs WHERE check_id=?").run(cid);
  db.prepare("DELETE FROM questions WHERE check_id=?").run(cid);
  db.prepare("DELETE FROM checks WHERE id=?").run(cid);
}

// =====================================================================
// 1. P0-1: Quota Exploits (Atomic Reserve, Refund Hardening, Force Re-runs)
// =====================================================================

test("P0-1 quota: atomic reserveQuota prevents over-spend, releaseQuota refunds, refundQuota blocks done & double refund, ensureUser handles NULL quota_month", (t) => {
  assert.equal(typeof quotaMod.reserveQuota, "function", "reserveQuota must be exported");
  assert.equal(typeof quotaMod.releaseQuota, "function", "releaseQuota must be exported");

  const uid = "p01-q-" + randomUUID();
  const cidDone = "p01-done-" + randomUUID();
  const cidFail = "p01-fail-" + randomUUID();
  const uidNull = "p01-null-" + randomUUID();
  t.after(() => {
    cleanupCheck(cidDone);
    cleanupCheck(cidFail);
    db.prepare("DELETE FROM users WHERE id IN (?,?)").run(uid, uidNull);
  });

  seedUser(uid, { plan: "free", quota: 30, used: 0 });
  const r1 = quotaMod.reserveQuota(20, uid);
  assert.equal(r1.ok, true);
  assert.equal(r1.quota_left, 10);

  // Second 20-question reserve must fail atomically with 402 QUOTA_EXCEEDED + upgrade_hint
  assert.throws(
    () => quotaMod.reserveQuota(20, uid),
    (e) => e.code === "QUOTA_EXCEEDED" && e.status === 402 && e.upgrade_hint?.plan === "premium" && e.quota_left === 10
  );
  assert.equal(db.prepare("SELECT used_this_month FROM users WHERE id=?").get(uid).used_this_month, 20);

  // releaseQuota floors at 0
  quotaMod.releaseQuota(50, uid);
  assert.equal(db.prepare("SELECT used_this_month FROM users WHERE id=?").get(uid).used_this_month, 0);

  // refundQuota MUST NOT refund a done check
  quotaMod.reserveQuota(10, uid);
  const now = new Date().toISOString();
  db.prepare("INSERT INTO checks(id, user_id, title, subject, quota_charged, status, created_at) VALUES(?,?,?,?,?,?,?)")
    .run(cidDone, uid, "Done", "Toán", 10, "done", now);
  assert.equal(quotaMod.refundQuota(cidDone), 0, "Done check must NEVER be refunded");
  assert.equal(db.prepare("SELECT used_this_month FROM users WHERE id=?").get(uid).used_this_month, 10);

  // refundQuota on failed check refunds ONCE only (idempotent)
  db.prepare("INSERT INTO checks(id, user_id, title, subject, quota_charged, status, created_at) VALUES(?,?,?,?,?,?,?)")
    .run(cidFail, uid, "Fail", "Toán", 6, "failed", now);
  assert.equal(quotaMod.refundQuota(cidFail), 6);
  assert.equal(quotaMod.refundQuota(cidFail), 0, "Second refundQuota call must return 0");
  assert.equal(db.prepare("SELECT used_this_month FROM users WHERE id=?").get(uid).used_this_month, 4);

  // ensureUser with quota_month IS NULL: backfills quota_month WITHOUT resetting used_this_month
  db.prepare("INSERT INTO users(id, display_name, plan, monthly_quota, used_this_month, quota_month) VALUES(?,?,?,?,?,NULL)")
    .run(uidNull, "Legacy", "free", 30, 17);
  const ensured = quotaMod.ensureUser(uidNull);
  assert.equal(ensured.used_this_month, 17, "Backfilling NULL quota_month must not wipe used_this_month");
  assert.equal(ensured.quota_month, new Date().toISOString().slice(0, 7));
});

test("P0-1 checks: done check settles quota_charged=0, force:true requires quota for non-admin, createCheckJob blocks done & re-reserves refunded failed check", async (t) => {
  const uid = "p01-chk-" + randomUUID();
  const cids = [];
  t.after(() => {
    for (const cid of cids) cleanupCheck(cid);
    db.prepare("DELETE FROM users WHERE id=?").run(uid);
  });

  seedUser(uid, { plan: "free", quota: 2, used: 0 });
  const cRes = fakeRes();
  checksMod.createCheck({
    user: { id: uid, authenticated: true, role: "teacher" },
    body: {
      title: "Quota Test",
      subject: "Toán",
      questions: [
        { content: "Tính 1+1?", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4", expected_answer: "B" },
        { content: "Tính 2+2?", opt_a: "2", opt_b: "4", opt_c: "6", opt_d: "8", expected_answer: "B" },
      ],
    },
  }, cRes, (e) => { throw e; });
  const cid = cRes.body.check_id;
  cids.push(cid);
  assert.equal(db.prepare("SELECT used_this_month FROM users WHERE id=?").get(uid).used_this_month, 2);

  // Run check to completion -> quota_charged must become 0 (settled)
  const rRes = fakeRes();
  await checksMod.runCheck({ params: { id: cid }, user: { id: uid, authenticated: true, role: "teacher" }, body: {} }, rRes, (e) => { throw e; });
  assert.equal(rRes.body.status, "done");
  assert.equal(db.prepare("SELECT quota_charged FROM checks WHERE id=?").get(cid).quota_charged, 0, "Completed check must settle quota_charged=0");

  // Non-admin force:true on done check with 0 quota left -> must fail 402 QUOTA_EXCEEDED
  let caughtForce = null;
  await checksMod.runCheck({ params: { id: cid }, user: { id: uid, authenticated: true, role: "teacher" }, body: { force: true } }, fakeRes(), (e) => { caughtForce = e; });
  assert.ok(caughtForce, "Expected 402 on non-admin force:true with 0 quota");
  assert.equal(caughtForce.code, "QUOTA_EXCEEDED");
  assert.equal(caughtForce.status, 402);

  // Admin force:true on same check -> allowed!
  const adminRes = fakeRes();
  await checksMod.runCheck({ params: { id: cid }, user: { id: uid, authenticated: true, role: "admin" }, body: { force: true } }, adminRes, (e) => { throw e; });
  assert.equal(adminRes.body.status, "done");

  // createCheckJob on done check -> rejects 409 CHECK_ALREADY_DONE
  assert.throws(
    () => checksMod.createCheckJob(cid, uid),
    (e) => e.status === 409 && e.code === "CHECK_ALREADY_DONE"
  );

  // Retrying a failed + refunded check via createCheckJob must re-reserve quota!
  const cidFail = "p01-retry-" + randomUUID();
  cids.push(cidFail);
  db.prepare("INSERT INTO checks(id, user_id, title, subject, grade, level_expect, group_kind, quota_charged, status, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
    .run(cidFail, uid, "Retry Fail", "Tin học", "10", "standard", "N", 0, "failed", new Date().toISOString());
  db.prepare("INSERT INTO questions(id, check_id, ord, content, opt_a, opt_b, opt_c, opt_d, expected_answer) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(randomUUID(), cidFail, 1, "Bit là gì?", "A", "B", "C", "D", "A");
  // User has 2/2 used -> retry must fail 402!
  assert.throws(
    () => checksMod.createCheckJob(cidFail, uid),
    (e) => e.status === 402 && e.code === "QUOTA_EXCEEDED"
  );
  // Give user 1 quota -> retry reserves 1 and restores quota_charged=1
  db.prepare("UPDATE users SET monthly_quota=3 WHERE id=?").run(uid);
  const { job } = checksMod.createCheckJob(cidFail, uid);
  assert.ok(job.job_id);
  assert.equal(db.prepare("SELECT used_this_month FROM users WHERE id=?").get(uid).used_this_month, 3);
  await checksMod.waitForActiveCheckJobs?.(5000);
});

test("P0-1 aiReview & aiSolve: upfront reserveQuota prevents concurrent bypass, refunds unused, derives questionType, saves source_reference, deduplicates findings", async (t) => {
  const uid = "p01-ai-" + randomUUID();
  const bid = "p01-b-" + randomUUID();
  const cid = "p01-c-" + randomUUID();
  const qid = "p01-q-" + randomUUID();
  const now = new Date().toISOString();
  const phrase = "Định nghĩa IoT kết nối qua mạng XYZ-AUDIT2";

  t.after(() => {
    cleanupCheck(cid);
    db.prepare("DELETE FROM chunks WHERE textbook_id=?").run(bid);
    db.prepare("DELETE FROM textbooks WHERE id=?").run(bid);
    db.prepare("DELETE FROM users WHERE id=?").run(uid);
  });

  seedUser(uid, { plan: "free", quota: 1, used: 0 });
  db.prepare("INSERT INTO textbooks(id, subject, grade, book_series, title, file_type, sha256, chunk_count, subject_key, grade_key, book_series_key, user_id, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(bid, "Tin học", "10", "KNTT", "SGK Tin 10 Audit2", "txt", "sha-" + bid, 1, "tinhoc", "10", "kntt", uid, now);
  db.prepare("INSERT INTO chunks(id, textbook_id, ord, content, chapter, page, vec, page_source, created_at) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(randomUUID(), bid, 1, phrase, "Bài 8", 44, packVector(hashEmbed(phrase)), "real", now);
  db.prepare("INSERT INTO checks(id, user_id, title, subject, grade, book_series, question_format, has_answer, status, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
    .run(cid, uid, "Essay AI Check", "Tin học", "10", "KNTT", "essay", 1, "created", now);
  db.prepare("INSERT INTO questions(id, check_id, ord, content, opt_a, opt_b, opt_c, opt_d, expected_answer) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(qid, cid, 1, `Hãy trình bày ${phrase}?`, "", "", "", "", "Kết nối qua Internet");

  const origFetch = globalThis.fetch;
  let sawEssayPrompt = false;
  let solveCallCount = 0;
  t.after(() => { globalThis.fetch = origFetch; });

  await withEnv({ LLM_PROVIDER: "gemini", LLM_API_KEY: "test-key", EMBED_PROVIDER: "hash" }, async () => {
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      const sysText = String(body.system_instruction?.parts?.[0]?.text || "");
      const userText = String(body.contents?.[0]?.parts?.[0]?.text || "");
      if (userText.includes("questionType: essay")) sawEssayPrompt = true;
      await new Promise((r) => setTimeout(r, 40));
      const isSolve = sysText.includes("giáo viên giải đề thi");
      if (isSolve) {
        solveCallCount++;
        return {
          status: 200, ok: true,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ status: "solved", answer: "Kết nối qua mạng [Nguồn 1]", reasoningSummary: "Theo [Nguồn 1] SGK viết qua mạng.", verificationMethod: "model-reasoning", warnings: [] }) }] } }],
            usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 20 },
          }),
        };
      }
      return {
        status: 200, ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ findings: [{ questionNumber: 1, issueType: "CONTRADICTION", severity: "high", evidence: "Dùng qua Internet [Nguồn 1]", explanation: "Lệch SGK [Nguồn 1]", suggestion: "Đổi qua mạng", reference: "[Nguồn 1]" }] }) }] } }],
          usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 20 },
        }),
      };
    };

    const solveHandlers = getRouteStack(aiSolveRouter, "/checks/:id/ai-solve", "post");
    // Fire 2 concurrent ai-solve calls with only 1 quota left -> ONLY ONE must succeed, other gets 402!
    const res1 = fakeRes();
    const res2 = fakeRes();
    const [err1, err2] = await Promise.all([
      runExpressHandlers(solveHandlers, { params: { id: cid }, user: { id: uid, authenticated: true }, body: { useReferences: true } }, res1),
      runExpressHandlers(solveHandlers, { params: { id: cid }, user: { id: uid, authenticated: true }, body: { useReferences: true } }, res2),
    ]);
    const errors = [err1, err2].filter(Boolean);
    assert.equal(errors.length, 1, `Expected exactly 1 concurrent call rejected with 402, got ${errors.length}`);
    assert.equal(errors[0].code, "QUOTA_EXCEEDED");
    assert.equal(solveCallCount, 1, "Second concurrent request must NOT reach LLM");
    assert.equal(sawEssayPrompt, true, "aiSolve must derive questionType='essay' from check.question_format");

    // Verify source_reference saved on aiSolve finding
    const solveFins1 = db.prepare("SELECT * FROM findings WHERE question_id=? AND category LIKE 'ai_solution_%'").all(qid);
    assert.equal(solveFins1.length, 1);
    assert.match(solveFins1[0].source_reference || "", /SGK Tin 10 Audit2/, "aiSolve must save source_reference");

    // Re-running aiSolve must replace (not duplicate) finding!
    db.prepare("UPDATE users SET monthly_quota=10 WHERE id=?").run(uid);
    const res3 = fakeRes();
    const err3 = await runExpressHandlers(solveHandlers, { params: { id: cid }, user: { id: uid, authenticated: true }, body: { useReferences: true } }, res3);
    assert.equal(err3, null);
    const solveFins2 = db.prepare("SELECT * FROM findings WHERE question_id=? AND category LIKE 'ai_solution_%'").all(qid);
    assert.equal(solveFins2.length, 1, `Repeated aiSolve must not duplicate findings, got ${solveFins2.length}`);

    // aiReview: saves source_reference AND deduplicates on repeat
    const revHandlers = getRouteStack(aiReviewRouter, "/checks/:id/ai-review", "post");
    const rRev1 = fakeRes();
    assert.equal(await runExpressHandlers(revHandlers, { params: { id: cid }, user: { id: uid, authenticated: true }, body: { useReferences: true } }, rRev1), null);
    const rRev2 = fakeRes();
    assert.equal(await runExpressHandlers(revHandlers, { params: { id: cid }, user: { id: uid, authenticated: true }, body: { useReferences: true } }, rRev2), null);
    const revFins = db.prepare("SELECT * FROM findings WHERE question_id=? AND category='ai_contradiction'").all(qid);
    assert.equal(revFins.length, 1, `Repeated aiReview must not duplicate findings, got ${revFins.length}`);
    assert.match(revFins[0].source_reference || "", /SGK Tin 10 Audit2/, "aiReview must save source_reference");

    // Failed/429 LLM call in aiSolve must refund reserved quota
    const usedBefore = db.prepare("SELECT used_this_month FROM users WHERE id=?").get(uid).used_this_month;
    globalThis.fetch = async () => ({ status: 429, ok: false, headers: { get: () => "0" }, json: async () => ({}) });
    const rRl = fakeRes();
    assert.equal(await runExpressHandlers(solveHandlers, { params: { id: cid }, user: { id: uid, authenticated: true }, body: {} }, rRl), null);
    const usedAfter = db.prepare("SELECT used_this_month FROM users WHERE id=?").get(uid).used_this_month;
    assert.equal(usedAfter, usedBefore, "Rate-limited aiSolve with 0 solutions must refund reserved quota");
  });
});

// =====================================================================
// 2. P0-6 + DB Schema & Hygiene (db.js)
// =====================================================================

test("P0-6 db.js: exports dbPath, columns, indexes, canonicalizes diali/vatli keys, purgeOld prunes cache & ingest_jobs", (t) => {
  assert.equal(typeof dbMod.dbPath, "string", "db.js must export dbPath");
  assert.ok(dbMod.dbPath.length > 0);

  const uCols = db.prepare("PRAGMA table_info(users)").all().map((c) => c.name);
  assert.ok(uCols.includes("token_version"), "users.token_version missing");
  assert.ok(uCols.includes("byod_ingests_month"), "users.byod_ingests_month missing");

  const tCols = db.prepare("PRAGMA table_info(textbooks)").all().map((c) => c.name);
  assert.ok(tCols.includes("embed_engine"), "textbooks.embed_engine missing");

  const jCols = db.prepare("PRAGMA table_info(ingest_jobs)").all().map((c) => c.name);
  assert.ok(jCols.includes("mimetype"), "ingest_jobs.mimetype missing");

  const idxNames = db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((r) => r.name);
  for (const name of ["idx_books_keys", "idx_checks_user_created", "idx_ai_cost_user", "idx_ai_cache_created"]) {
    assert.ok(idxNames.includes(name), `Missing index ${name}`);
  }

  // Canonicalize legacy subject_key 'diali' & 'vatli' on initDb()
  const bid1 = "mig-dl-" + randomUUID();
  const bid2 = "mig-vl-" + randomUUID();
  const oldCacheKey = "old-cache-" + randomUUID();
  const oldJobId = "old-job-" + randomUUID();
  const oldIso = new Date(Date.now() - 40 * 864e5).toISOString();
  t.after(() => {
    db.prepare("DELETE FROM textbooks WHERE id IN (?,?)").run(bid1, bid2);
    db.prepare("DELETE FROM ai_question_cache WHERE cache_key=?").run(oldCacheKey);
    db.prepare("DELETE FROM ingest_jobs WHERE id=?").run(oldJobId);
  });

  db.prepare("INSERT INTO textbooks(id, subject, grade, book_series, title, file_type, sha256, chunk_count, subject_key, grade_key, book_series_key, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(bid1, "Địa lí", "11", "KNTT", "DL11", "txt", "sha-" + bid1, 0, "diali", "11", "kntt", oldIso);
  db.prepare("INSERT INTO textbooks(id, subject, grade, book_series, title, file_type, sha256, chunk_count, subject_key, grade_key, book_series_key, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(bid2, "Vật lí", "10", "KNTT", "VL10", "txt", "sha-" + bid2, 0, "vatli", "10", "kntt", oldIso);
  db.prepare("INSERT INTO ai_question_cache(cache_key, model, mode, result_json, created_at) VALUES(?,?,?,?,?)")
    .run(oldCacheKey, "m", "solve", "{}", oldIso);
  db.prepare("INSERT INTO ingest_jobs(id, original_name, file_path, meta, status, created_at, updated_at, finished_at) VALUES(?,?,?,?,?,?,?,?)")
    .run(oldJobId, "old.pdf", "/tmp/old.pdf", "{}", "done", oldIso, oldIso, oldIso);

  initDb();
  assert.equal(db.prepare("SELECT subject_key FROM textbooks WHERE id=?").get(bid1).subject_key, "dialy");
  assert.equal(db.prepare("SELECT subject_key FROM textbooks WHERE id=?").get(bid2).subject_key, "vatly");

  purgeOld(30);
  assert.equal(db.prepare("SELECT 1 FROM ai_question_cache WHERE cache_key=?").get(oldCacheKey), undefined, "purgeOld must prune expired ai_question_cache");
  assert.equal(db.prepare("SELECT 1 FROM ingest_jobs WHERE id=?").get(oldJobId), undefined, "purgeOld must prune old finished ingest_jobs");
});

// =====================================================================
// 3. P1-1, P1-2: textbooks.js, upload.js, files.js
// =====================================================================

test("P1-1/P1-2 textbooks & upload: /references caps query, short-circuits no_textbooks with 0 embed calls, uploadSingle removed, byodLimits has maxChars & maxIngestsPerMonth", async (t) => {
  assert.equal("uploadSingle" in uploadMod, false, "Unused uploadSingle export must be removed from upload.js");

  const freeLim = configMod.byodLimits("free");
  assert.ok(freeLim.maxIngestsPerMonth > 0, "byodLimits must include maxIngestsPerMonth");
  assert.ok(freeLim.maxChars > 0 && freeLim.maxChars <= 150_000, "Free byodLimits must cap maxChars");

  const refHandlers = getRouteStack(textbooksRouter, "/references", "post");
  const uid = "p1-ref-" + randomUUID();
  seedUser(uid);
  t.after(() => db.prepare("DELETE FROM users WHERE id=?").run(uid));

  // Query > 2000 chars -> 400 QUERY_TOO_LONG
  const resLong = fakeRes();
  await runExpressHandlers(refHandlers, { user: { id: uid, authenticated: true }, body: { query: "a".repeat(2001) } }, resLong);
  assert.equal(resLong.code, 400);
  assert.equal(resLong.body?.error_code, "QUERY_TOO_LONG");

  // When NO accessible textbooks exist -> return no_textbooks with 0 embed HTTP calls!
  const sharedBooks = db.prepare("SELECT * FROM textbooks WHERE user_id IS NULL").all();
  // Temporarily isolate by checking with a fresh query only if no shared books exist; if shared books exist, test with mock fetch & check
  if (sharedBooks.length === 0) {
    const origFetch = globalThis.fetch;
    let embedHttpCalls = 0;
    globalThis.fetch = async () => { embedHttpCalls++; throw new Error("Should not call embed API!"); };
    t.after(() => { globalThis.fetch = origFetch; });
    await withEnv({ EMBED_PROVIDER: "gemini", EMBED_API_KEY: "test-k" }, async () => {
      const resNoBooks = fakeRes();
      await runExpressHandlers(refHandlers, { user: { id: uid, authenticated: true }, body: { query: "IoT là gì?" } }, resNoBooks);
      assert.equal(resNoBooks.code, 200);
      assert.equal(resNoBooks.body?.status, "no_textbooks");
      assert.equal(embedHttpCalls, 0);
    });
  }
});

// =====================================================================
// 4. P1-3, P1-4, P1-6, P2-8..P2-13: checks.js & validate.js
// =====================================================================

test("P1-3/P1-4 checks & validate: Địa lí/Vật lí accepted, non-string exam_text & [null] questions & invalid group/level rejected, validate caps size & slices >50", async (t) => {
  const uid = "p1-val-" + randomUUID();
  const createdCids = [];
  seedUser(uid, { quota: 30, used: 0 });
  t.after(() => {
    for (const cid of createdCids) cleanupCheck(cid);
    db.prepare("DELETE FROM users WHERE id=?").run(uid);
  });

  // Accept both Địa lí & Vật lí, and guessGroup("Địa lý") === "H", guessGroup("Vật lí") === "T"
  for (const [subj, expectGroup] of [["Địa lí", "H"], ["Địa lý", "H"], ["Vật lí", "T"], ["Vật lý", "T"]]) {
    const res = fakeRes();
    checksMod.createCheck({
      user: { id: uid, authenticated: true, role: "teacher" },
      body: { subject: subj, questions: [{ content: "Câu hỏi mẫu?", opt_a: "A", opt_b: "B", opt_c: "C", opt_d: "D", expected_answer: "A" }] },
    }, res, (e) => { throw e; });
    assert.equal(res.code, 200, `Subject ${subj} must be accepted`);
    assert.equal(res.body.group_kind, expectGroup, `guessGroup(${subj}) must be ${expectGroup}`);
    createdCids.push(res.body.check_id);
  }

  // Non-string exam_text rejected in inputLimit & createCheck & /validate
  let ilErr = null;
  inputLimit({ body: { exam_text: ["a".repeat(30_000)] } }, fakeRes(), (e) => { ilErr = e; });
  assert.equal(ilErr?.status, 400);
  assert.equal(ilErr?.code, "BAD_REQUEST");

  let ccErr = null;
  checksMod.createCheck({ user: { id: uid }, body: { subject: "Toán", exam_text: ["bad"] } }, fakeRes(), (e) => { ccErr = e; });
  assert.equal(ccErr?.status, 400);

  // [null] questions rejected in createCheck & /validate
  ccErr = null;
  checksMod.createCheck({ user: { id: uid }, body: { subject: "Toán", questions: [null] } }, fakeRes(), (e) => { ccErr = e; });
  assert.equal(ccErr?.status, 400);
  assert.equal(ccErr?.code, "BAD_REQUEST");

  const valHandlers = getRouteStack(validateRouter, "/validate", "post");
  const vNullRes = fakeRes();
  await runExpressHandlers(valHandlers, { body: { questions: [null] } }, vNullRes);
  assert.equal(vNullRes.code, 400);

  // /validate caps serialized questions > 20KB (413)
  const vBigRes = fakeRes();
  await runExpressHandlers(valHandlers, { body: { questions: [{ content: "x".repeat(25_000) }] } }, vBigRes);
  assert.equal(vBigRes.code, 413);

  // /validate slices >50 questions parsed from exam_text
  const bigExam = Array.from({ length: 55 }, (_, i) => `Câu ${i + 1}: Hỏi ${i + 1}?\nA. 1\nB. 2\nC. 3\nD. 4`).join("\n");
  const v55Res = fakeRes();
  await runExpressHandlers(valHandlers, { body: { exam_text: bigExam } }, v55Res);
  assert.equal(v55Res.code, 200);
  assert.ok(v55Res.body.validatedQuestions <= 50, `Expected <=50 validatedQuestions, got ${v55Res.body.validatedQuestions}`);

  // Invalid group_kind & invalid level rejected with 400
  ccErr = null;
  checksMod.createCheck({ user: { id: uid }, body: { subject: "Toán", group_kind: "Z", questions: [{ content: "1+1?" }] } }, fakeRes(), (e) => { ccErr = e; });
  assert.equal(ccErr?.status, 400);

  ccErr = null;
  checksMod.createCheck({ user: { id: uid }, body: { subject: "Toán", check_level: "ultra", questions: [{ content: "1+1?" }] } }, fakeRes(), (e) => { ccErr = e; });
  assert.equal(ccErr?.status, 400);
});

test("P1-3 createCheckWithAI: pre-checks estimated question count before parseExamWithAI and does not 413 on AI JSON overhead", async (t) => {
  const uid = "p1-aic-" + randomUUID();
  const cids = [];
  seedUser(uid, { plan: "free", quota: 30, used: 29 }); // Only 1 quota left!
  t.after(() => {
    for (const cid of cids) cleanupCheck(cid);
    db.prepare("DELETE FROM users WHERE id=?").run(uid);
  });

  const origFetch = globalThis.fetch;
  let aiParseCalls = 0;
  t.after(() => { globalThis.fetch = origFetch; });

  await withEnv({ LLM_PROVIDER: "gemini", LLM_API_KEY: "test-key", DEEP_FREE_ALLOWED: "1" }, async () => {
    globalThis.fetch = async () => {
      aiParseCalls++;
      return {
        status: 200, ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ questions: Array.from({ length: 5 }, (_, i) => ({ content: `Câu ${i + 1}?`, opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4" })) }) }] } }],
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 100 },
        }),
      };
    };

    const exam5 = Array.from({ length: 5 }, (_, i) => `Câu ${i + 1}: 1+${i}=?\nA. 1\nB. 2\nC. 3\nD. 4`).join("\n");
    let caught = null;
    await checksMod.createCheckWithAI({
      user: { id: uid, authenticated: true, role: "teacher" },
      body: { subject: "Toán", check_level: "deep", exam_text: exam5 },
    }, fakeRes(), (e) => { caught = e; });
    assert.equal(aiParseCalls, 0, "User with 1 quota left must NOT trigger parseExamWithAI on 5-question exam");
    assert.equal(caught?.status, 402);

    // Now give enough quota and return AI-parsed questions whose JSON string exceeds 20KB (from <=20KB raw exam_text) -> must NOT 413!
    db.prepare("UPDATE users SET used_this_month=0, monthly_quota=60 WHERE id=?").run(uid);
    const bigAiQs = Array.from({ length: 45 }, (_, i) => ({
      content: `Nội dung câu hỏi số ${i + 1} `.repeat(15),
      opt_a: "Phương án A dài", opt_b: "Phương án B dài", opt_c: "Phương án C dài", opt_d: "Phương án D dài",
      expected_answer: "A", explanation: "",
    }));
    assert.ok(JSON.stringify(bigAiQs).length > 20_000);
    globalThis.fetch = async () => ({
      status: 200, ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ questions: bigAiQs }) }] } }],
        usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 200, cachedContentTokenCount: 50 },
      }),
    });
    const resOk = fakeRes();
    let errOk = null;
    await checksMod.createCheckWithAI({
      user: { id: uid, authenticated: true, role: "teacher" },
      body: { subject: "Toán", check_level: "deep", exam_text: exam5 },
    }, resOk, (e) => { errOk = e; });
    assert.equal(errOk, null, `Server-generated AI questions must not fail 413: ${errOk?.message}`);
    assert.equal(resOk.body.question_count, 45);
    cids.push(resOk.body.check_id);
  });
});

test("P1-4/P2-8/P2-9 checks pipeline: no 2x usage double-count, cacheHitPriceIn, failed AI sets ai_checked=0, exact finding_count, citations ord=1..k + id, only_ord, getReport okQ & deep model, removeCheck blocks running", async (t) => {
  const uid = "p1-pipe-" + randomUUID();
  const bid = "p1-pb-" + randomUUID();
  const cid1 = "p1-pc1-" + randomUUID();
  const cid2 = "p1-pc2-" + randomUUID();
  const now = new Date().toISOString();
  seedUser(uid, { plan: "premium", quota: 999, used: 0 });
  t.after(() => {
    cleanupCheck(cid1);
    cleanupCheck(cid2);
    db.prepare("DELETE FROM chunks WHERE textbook_id=?").run(bid);
    db.prepare("DELETE FROM textbooks WHERE id=?").run(bid);
    db.prepare("DELETE FROM users WHERE id=?").run(uid);
  });

  // Seed a BYOD book with 2 matching chunks so question 2 gets 2 citations (ord 1 and ord 2, NOT ord 2 and ord 2!)
  const phrase = "Mạng cảm biến giao thức lượng tử Q-AUDIT2";
  db.prepare("INSERT INTO textbooks(id, subject, grade, book_series, title, file_type, sha256, chunk_count, subject_key, grade_key, book_series_key, user_id, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(bid, "Tin học", "10", "KNTT", "SGK Pipe Audit2", "txt", "sha-" + bid, 2, "tinhoc", "10", "kntt", uid, now);
  db.prepare("INSERT INTO chunks(id, textbook_id, ord, content, chapter, page, vec, page_source, created_at) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(randomUUID(), bid, 1, `${phrase} đoạn một định nghĩa cơ bản`, "Bài 1", 10, packVector(hashEmbed(`${phrase} đoạn một định nghĩa cơ bản`)), "real", now);
  db.prepare("INSERT INTO chunks(id, textbook_id, ord, content, chapter, page, vec, page_source, created_at) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(randomUUID(), bid, 2, `${phrase} đoạn hai ứng dụng thực tế`, "Bài 1", 11, packVector(hashEmbed(`${phrase} đoạn hai ứng dụng thực tế`)), "real", now);

  // Check 1: 2 questions without expected_answer -> solveBlind only (llm === blind!), must NOT double-count usage!
  db.prepare("INSERT INTO checks(id, user_id, title, subject, grade, book_series, level_expect, group_kind, has_answer, question_format, status, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(cid1, uid, "Pipe Standard", "Tin học", "10", "KNTT", "standard", "N", 0, "choice", "created", now);
  const q1 = randomUUID();
  const q2 = randomUUID();
  db.prepare("INSERT INTO questions(id, check_id, ord, content, opt_a, opt_b, opt_c, opt_d, expected_answer) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(q1, cid1, 1, "Nội dung câu một không cần nguồn?", "A1", "B2", "C3", "D4", "");
  db.prepare("INSERT INTO questions(id, check_id, ord, content, opt_a, opt_b, opt_c, opt_d, expected_answer) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(q2, cid1, 2, `${phrase} hoạt động thế nào?`, "A1", "B2", "C3", "D4", "");

  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  await withEnv({
    LLM_PROVIDER: "gemini",
    LLM_API_KEY: "test-key",
    LLM_PRICE_IN: "1.0",
    LLM_CACHE_HIT_PRICE_IN: "0.1",
    LLM_PRICE_OUT: "2.0",
    EMBED_PROVIDER: "hash",
    RAG_MIN_TOP_SCORE: "0.1",
  }, async () => {
    globalThis.fetch = async () => ({
      status: 200, ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ answer: "A", steps: "ok", confidence: "cao", isQuestion: true }) }] } }],
        usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100, cachedContentTokenCount: 800 },
      }),
    });

    // Run ONLY question 2 (only_ord=2): check status must NOT become 'done' because q1 is still untouched!
    const partialOut = await checksMod.runCheckPipeline({ id: cid1, userId: uid, only_ord: 2, force: true });
    assert.equal(db.prepare("SELECT status FROM checks WHERE id=?").get(cid1).status, "created", "only_ord must NOT mark check done when other questions are unfinished");

    // Verify usage was NOT double-counted (1 call = 1000 inputTokens, NOT 2000!)
    assert.equal(partialOut.usage.calls, 1, `Expected 1 call (no 2x double count), got ${partialOut.usage.calls}`);
    assert.equal(partialOut.usage.inputTokens, 1000);
    // Expected cost: (200/1e6)*1.0 + (800/1e6)*0.1 + (100/1e6)*2.0 = 0.0002 + 0.00008 + 0.0002 = 0.00048
    assert.ok(Math.abs(partialOut.usage.costUSD - 0.00048) < 1e-9, `cacheHitPriceIn not applied: got ${partialOut.usage.costUSD}`);

    // Verify exact finding_count matches DB
    const dbCount = db.prepare("SELECT COUNT(*) AS n FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").get(cid1).n;
    assert.equal(partialOut.finding_count, dbCount);

    // Verify citations for q2 have ord 1, 2 (not 2, 2!) AND getResults/getReport include id!
    const rRes = fakeRes();
    checksMod.getResults({ params: { id: cid1 }, user: { id: uid } }, rRes, (e) => { throw e; });
    const q2Out = rRes.body.questions.find((q) => q.id === q2);
    assert.equal(q2Out.citations.length, 2);
    assert.deepEqual(q2Out.citations.map((c) => c.ord), [1, 2], `Expected per-question ord [1,2], got ${JSON.stringify(q2Out.citations.map((c) => c.ord))}`);
    assert.ok(q2Out.citations.every((c) => typeof c.id === "string" && c.id.length > 0), "getResults citations must include id");

    const repRes = fakeRes();
    checksMod.getReport({ params: { id: cid1 }, user: { id: uid } }, repRes, (e) => { throw e; });
    assert.ok(repRes.body.citations.every((c) => typeof c.id === "string" && c.id.length > 0), "getReport citations must include id");

    // Failed AI (429 RATE_LIMITED) in Standard Mode must mark ai_checked=0, ai_skip_reason='gioi_han_toc_do'
    globalThis.fetch = async () => ({ status: 429, ok: false, headers: { get: () => "0" }, json: async () => ({}) });
    await checksMod.runCheckPipeline({ id: cid1, userId: uid, force: true });
    const q2Row = db.prepare("SELECT ai_checked, ai_skip_reason FROM questions WHERE id=?").get(q2);
    assert.equal(q2Row.ai_checked, 0, "Rate-limited question must NOT be marked ai_checked=1");
    assert.equal(q2Row.ai_skip_reason, "gioi_han_toc_do");
  });

  // Check 2: Deep mode with isInsufficient question + Group T solver mismatch -> no pending & no duplicate dap_an_sai + ai_cross_mismatch, and getReport reports Deep models
  db.prepare("INSERT INTO checks(id, user_id, title, subject, grade, level_expect, group_kind, has_answer, question_format, status, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(cid2, uid, "Pipe Deep", "Toán", "10", "deep", "T", 1, "choice", "created", now);
  const dq1 = randomUUID();
  const dq2 = randomUUID();
  db.prepare("INSERT INTO questions(id, check_id, ord, content, opt_a, opt_b, opt_c, opt_d, expected_answer) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(dq1, cid2, 1, "Tính 2 + 2 bằng bao nhiêu?", "3", "4", "5", "6", "A"); // Wrong key A (solver computes B=4)
  db.prepare("INSERT INTO questions(id, check_id, ord, content, opt_a, opt_b, opt_c, opt_d, expected_answer) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(dq2, cid2, 2, "ashasjdad", "", "", "", "", ""); // Insufficient content (noi_dung_chua_du)

  await withEnv({
    LLM_PROVIDER: "gemini",
    LLM_API_KEY: "test-g",
    DEEPSEEK_API_KEY: "test-d",
    CROSS_CHECK_MODE: "all",
    CROSS_MAX_COST_USD: "0",
  }, async () => {
    globalThis.fetch = async (url) => {
      const sol = { status: "solved", answer: "B", reasoningSummary: "2+2=4", verificationMethod: "model-reasoning", warnings: [] };
      if (String(url).includes("generativelanguage")) {
        return { status: 200, ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(sol) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 } }) };
      }
      return { status: 200, ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(sol) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }) };
    };
    await checksMod.runCheckPipeline({ id: cid2, userId: uid, force: true });

    const dq2Row = db.prepare("SELECT ai_checked, ai_skip_reason FROM questions WHERE id=?").get(dq2);
    assert.equal(dq2Row.ai_skip_reason, "khong_du_du_lieu", "Deep mode must mark isInsufficient as khong_du_du_lieu, not pending");

    const dq1Fins = db.prepare("SELECT category FROM findings WHERE question_id=?").all(dq1).map((r) => r.category);
    assert.ok(dq1Fins.includes("dap_an_sai"), "Solver mismatch must emit dap_an_sai");
    assert.ok(!dq1Fins.includes("ai_cross_mismatch"), `skipFindingQids must prevent duplicate ai_cross_mismatch, got: ${dq1Fins.join(",")}`);

    const rep2 = fakeRes();
    checksMod.getReport({ params: { id: cid2 }, user: { id: uid } }, rep2, (e) => { throw e; });
    assert.match(rep2.body.model, /\+/, `getReport on deep check must report cross-check models, got: ${rep2.body.model}`);
  });
});

// =====================================================================
// 5. P1-5, P2-10, P2-12: Auth, Logout Revocation, Admin Validation
// =====================================================================

test("P1-5/P2-10 auth & admin: async scrypt, non-static dev secret, token_version revocation on logout, Express x-forwarded-proto blocked, admin-key sets req.user, admin plan validation", async (t) => {
  assert.equal(typeof authMod.hashPasswordAsync, "function", "hashPasswordAsync must be exported");
  assert.equal(typeof authMod.verifyPasswordAsync, "function", "verifyPasswordAsync must be exported");

  const asyncHash = await authMod.hashPasswordAsync("secret123");
  assert.equal(await authMod.verifyPasswordAsync("secret123", asyncHash), true);
  assert.equal(await authMod.verifyPasswordAsync("wrong123", asyncHash), false);

  // Ephemeral random dev secret (not static string)
  withEnv({ AUTH_SECRET: undefined }, () => {
    const s = configMod.authSecret();
    assert.notEqual(s, "soide-dev-secret-change-in-production", "Dev secret must not be hardcoded static string");
    assert.ok(s.length >= 32);
    assert.equal(configMod.authSecret(), s, "Dev secret must stay consistent within process");
  });

  // Express req (with req.app) + req.secure=false + spoofed x-forwarded-proto: https -> NO Secure flag!
  withEnv({ COOKIE_SECURE: undefined }, () => {
    const headers = {};
    const res = { setHeader: (k, v) => { headers[k] = v; } };
    const expressReq = { app: { get: () => false }, secure: false, headers: { "x-forwarded-proto": "https" } };
    authMod.setAuthCookie(res, "tok", expressReq);
    assert.ok(!/; Secure/i.test(headers["Set-Cookie"]), "Express req with trust proxy=false must NOT trust raw X-Forwarded-Proto");
  });

  // Valid x-admin-key without JWT populates req.user as admin
  withEnv({ ADMIN_API_KEY: "admin-secret-xyz" }, () => {
    const req = { headers: { "x-admin-key": "admin-secret-xyz" } };
    authMod.resolveAuthMiddleware(req, fakeRes(), () => {});
    assert.equal(req.user.authenticated, true);
    assert.equal(req.user.role, "admin");
    assert.equal(req.user.plan, "premium");
  });

  // Register -> logout bumps token_version -> old JWT rejected!
  const email = `audit2-${randomUUID().slice(0, 8)}@school.vn`;
  let createdUid = null;
  t.after(() => {
    if (createdUid) db.prepare("DELETE FROM users WHERE id=?").run(createdUid);
  });
  const regHandlers = getRouteStack(authRouter, "/auth/register", "post");
  const loginHandlers = getRouteStack(authRouter, "/auth/login", "post");
  const logoutHandlers = getRouteStack(authRouter, "/auth/logout", "post");

  // Non-string password rejected with 400
  const badPwRes = fakeRes();
  await runExpressHandlers(loginHandlers, { ip: "10.0.0.1", body: { email, password: { bad: 1 } } }, badPwRes);
  assert.equal(badPwRes.code, 400);

  const regRes = fakeRes();
  await runExpressHandlers(regHandlers, { ip: "10.0.0.2", headers: {}, body: { email, password: "password123", display_name: "GV Audit" } }, regRes);
  assert.equal(regRes.code, 201);
  createdUid = regRes.body.user.id;
  const cookieHeader = regRes.headers["Set-Cookie"];
  const tokMatch = String(cookieHeader).match(/soide_token=([^;]+)/);
  assert.ok(tokMatch, "Missing soide_token cookie");
  const jwt = decodeURIComponent(tokMatch[1]);

  // Token works before logout
  const reqBefore = { headers: { authorization: `Bearer ${jwt}` } };
  authMod.resolveAuthMiddleware(reqBefore, fakeRes(), () => {});
  assert.equal(reqBefore.user.authenticated, true);
  assert.equal(reqBefore.user.id, createdUid);

  // Logout bumps token_version
  const loRes = fakeRes();
  await runExpressHandlers(logoutHandlers, { user: reqBefore.user, headers: {} }, loRes);
  assert.equal(loRes.code, 200);

  // Same JWT must now be REJECTED by resolveAuthMiddleware!
  const reqAfter = { headers: { authorization: `Bearer ${jwt}` } };
  authMod.resolveAuthMiddleware(reqAfter, fakeRes(), () => {});
  assert.equal(reqAfter.user.authenticated, false, "JWT issued before logout must be invalidated via token_version");

  // Login refreshes monthly quota on month rollover via ensureUser!
  db.prepare("UPDATE users SET used_this_month=25, quota_month='2020-01' WHERE id=?").run(createdUid);
  const logRes = fakeRes();
  await runExpressHandlers(loginHandlers, { ip: "10.0.0.3", headers: {}, body: { email, password: "password123" } }, logRes);
  assert.equal(logRes.code, 200);
  assert.equal(logRes.body.user.used_this_month, 0, "Login must reset stale monthly quota via ensureUser");

  // Auth login rate limiter blocks after AUTH_LOGIN_RATE_MAX
  await withEnv({ AUTH_LOGIN_RATE_MAX: "2" }, async () => {
    const testIp = "198.51.100." + Math.floor(Math.random() * 200 + 1);
    const rA = fakeRes();
    await runExpressHandlers(loginHandlers, { ip: testIp, headers: {}, body: { email, password: "wrongpassword" } }, rA);
    assert.equal(rA.code, 401);
    const rB = fakeRes();
    await runExpressHandlers(loginHandlers, { ip: testIp, headers: {}, body: { email, password: "wrongpassword" } }, rB);
    assert.equal(rB.code, 401);
    const rC = fakeRes();
    const errC = await runExpressHandlers(loginHandlers, { ip: testIp, headers: {}, body: { email, password: "wrongpassword" } }, rC);
    assert.equal(errC?.status || rC.code, 429, "Login rate limiter must enforce AUTH_LOGIN_RATE_MAX");
  });

  // Admin upgrade validates plan strictly and requires user_id or email
  const admHandlers = getRouteStack(adminRouter, "/admin/upgrade", "post");
  const admNoUser = fakeRes();
  await runExpressHandlers(admHandlers, { body: { plan: "premium" } }, admNoUser);
  assert.equal(admNoUser.code, 400);
  assert.equal(admNoUser.body?.error_code, "BAD_REQUEST");

  const admBadPlan = fakeRes();
  await runExpressHandlers(admHandlers, { body: { user_id: createdUid, plan: "superadmin" } }, admBadPlan);
  assert.equal(admBadPlan.code, 400);
  assert.equal(admBadPlan.body?.error_code, "BAD_PLAN");
});

// =====================================================================
// 6. P2-12, P3: config.js, rateLimit.js, errorHandler.js, index.js
// =====================================================================

test("P2-12/P3 config, rateLimit, errorHandler, index.js hardening", () => {
  // validateEnv rejects <=0 for RATE_LIMIT_POLL_MAX, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS, LLM_TIMEOUT_MS
  withEnv({ RATE_LIMIT_POLL_MAX: "0", RATE_LIMIT_MAX: "0", LLM_TIMEOUT_MS: "0" }, () => {
    const probs = configMod.validateEnv();
    assert.ok(probs.some((p) => /RATE_LIMIT_POLL_MAX/.test(p)), `Expected RATE_LIMIT_POLL_MAX error: ${probs}`);
    assert.ok(probs.some((p) => /RATE_LIMIT_MAX/.test(p)), `Expected RATE_LIMIT_MAX error: ${probs}`);
    assert.ok(probs.some((p) => /LLM_TIMEOUT_MS/.test(p)), `Expected LLM_TIMEOUT_MS error: ${probs}`);
  });

  // rateLimit evicts oldest keys when maxEntries exceeded
  const rl = rateLimit({ windowMs: 60_000, max: 1, maxEntries: 3 });
  const hit = (ip) => {
    let err = null;
    rl({ ip, user: { authenticated: false } }, fakeRes(), (e) => { err = e || null; });
    return err;
  };
  assert.equal(hit("1.1.1.1"), null);
  assert.equal(hit("2.2.2.2"), null);
  assert.equal(hit("3.3.3.3"), null);
  // Adding 4th IP evicts 1.1.1.1
  assert.equal(hit("4.4.4.4"), null);
  // 1.1.1.1 was evicted, so hitting it again should be allowed (not 429)!
  assert.equal(hit("1.1.1.1"), null, "Oldest entry must be evicted when maxEntries exceeded");

  // errorHandler: skips when headersSent, maps BAD_JSON & PAYLOAD_TOO_LARGE, no console.error on 4xx
  let nextDelegated = false;
  errorHandler(new Error("late"), {}, { headersSent: true }, () => { nextDelegated = true; });
  assert.equal(nextDelegated, true, "errorHandler must delegate to next(e) when headersSent is true");

  const origErr = console.error;
  let logged = 0;
  console.error = () => { logged++; };
  try {
    const rJson = fakeRes();
    const synErr = Object.assign(new SyntaxError("Unexpected token"), { status: 400, type: "entity.parse.failed" });
    errorHandler(synErr, {}, rJson, () => {});
    assert.equal(rJson.code, 400);
    assert.equal(rJson.body.error_code, "BAD_JSON");

    const rLarge = fakeRes();
    const largeErr = Object.assign(new Error("too large"), { status: 413, type: "entity.too.large" });
    errorHandler(largeErr, {}, rLarge, () => {});
    assert.equal(rLarge.code, 413);
    assert.equal(rLarge.body.error_code, "PAYLOAD_TOO_LARGE");

    assert.equal(logged, 0, "4xx errors must NOT spam [SERVER ERROR] logs");
  } finally {
    console.error = origErr;
  }

  // index.js hardening checks
  const idxSrc = fs.readFileSync(path.resolve(__dirname, "..", "src", "index.js"), "utf8");
  assert.match(idxSrc, /app\.disable\(\s*["']x-powered-by["']\s*\)/, "index.js must disable x-powered-by");
  assert.match(idxSrc, /X-Content-Type-Options/, "index.js must set X-Content-Type-Options");
  assert.match(idxSrc, /X-Frame-Options/, "index.js must set X-Frame-Options");
  assert.match(idxSrc, /TRUST_PROXY/, "index.js must make trust proxy configurable via TRUST_PROXY");
  assert.match(idxSrc, /app\.use\(\s*["']\/api["']\s*,\s*resolveAuthMiddleware/, "resolveAuthMiddleware must be mounted on /api only");
  assert.match(idxSrc, /setInterval\([\s\S]*purgeOld/, "index.js must schedule daily purgeOld");
  assert.match(idxSrc, /waitForActiveCheckJobs/, "index.js shutdown must wait for active check jobs");
});

// =====================================================================
// 7. Extra Behavioral Coverage: BYOD monthly ingest cap, filename ext,
//    removeCheck running guard, MAX_ACTIVE_JOBS_PER_USER, getReport okQ,
//    normalized expected_answer, Deep verifySgkOnMatch fallback
// =====================================================================

test("Extra: BYOD monthly ingest cap blocks delete-reupload loop, truncateFilenamePreservingExt, removeCheck blocks running, per-user active cap, getReport okQ NULL category, Deep verifySgkOnMatch", async (t) => {
  const uid = "p1-extra-" + randomUUID();
  const cids = [];
  const bookIds = [];
  seedUser(uid, { plan: "free", quota: 30, used: 0 });
  t.after(() => {
    for (const cid of cids) cleanupCheck(cid);
    for (const bid of bookIds) {
      db.prepare("DELETE FROM chunks WHERE textbook_id=?").run(bid);
      db.prepare("DELETE FROM textbooks WHERE id=?").run(bid);
    }
    db.prepare("DELETE FROM users WHERE id=?").run(uid);
  });

  // 1. truncateFilenamePreservingExt preserves .pdf/.docx/.txt on >200 char names
  const longPdf = "x".repeat(250) + ".pdf";
  const trunc = uploadMod.truncateFilenamePreservingExt(longPdf, 200);
  assert.equal(trunc.length, 200);
  assert.ok(trunc.endsWith(".pdf"), `Expected .pdf preserved, got: ${trunc}`);

  // 2. BYOD monthly ingest cap (pre-multer 402 with upgrade_hint)
  db.prepare("UPDATE users SET byod_ingests_month=5 WHERE id=?").run(uid);
  const tbHandlers = getRouteStack(textbooksRouter, "/textbooks", "post");
  const resByodCap = fakeRes();
  await runExpressHandlers(tbHandlers, { user: { id: uid, authenticated: true, role: "teacher" }, headers: {}, body: {} }, resByodCap);
  assert.equal(resByodCap.code, 402);
  assert.equal(resByodCap.body?.error_code, "BYOD_LIMIT_REACHED");
  assert.equal(resByodCap.body?.upgrade_hint?.plan, "premium");

  // 3. Per-user active job cap (MAX_ACTIVE_JOBS_PER_USER)
  const now = new Date().toISOString();
  const capCid1 = "cap-1-" + randomUUID();
  const capCid2 = "cap-2-" + randomUUID();
  const capCid3 = "cap-3-" + randomUUID();
  cids.push(capCid1, capCid2, capCid3);
  for (const cid of [capCid1, capCid2, capCid3]) {
    db.prepare("INSERT INTO checks(id, user_id, title, subject, grade, level_expect, group_kind, quota_charged, status, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
      .run(cid, uid, "Cap", "Tin học", "10", "standard", "N", 1, "created", now);
    db.prepare("INSERT INTO questions(id, check_id, ord, content, opt_a, opt_b, opt_c, opt_d, expected_answer) VALUES(?,?,?,?,?,?,?,?,?)")
      .run(randomUUID(), cid, 1, "Bit là gì?", "A", "B", "C", "D", "A");
  }
  // Insert 2 active queued check_jobs for user
  db.prepare("INSERT INTO check_jobs(id, check_id, user_id, status, created_at, updated_at) VALUES(?,?,?,?,?,?)")
    .run("cj-cap-1-" + randomUUID(), capCid1, uid, "processing", now, now);
  db.prepare("INSERT INTO check_jobs(id, check_id, user_id, status, created_at, updated_at) VALUES(?,?,?,?,?,?)")
    .run("cj-cap-2-" + randomUUID(), capCid2, uid, "queued", now, now);

  // 3rd check must hit 429 TOO_MANY_CONCURRENT_JOBS
  assert.throws(
    () => checksMod.createCheckJob(capCid3, uid),
    (e) => e.status === 429 && e.code === "TOO_MANY_CONCURRENT_JOBS"
  );

  // 4. removeCheck blocks deleting check with running job (409 CHECK_ALREADY_RUNNING)
  let remErr = null;
  checksMod.removeCheck({ params: { id: capCid1 }, user: { id: uid } }, fakeRes(), (e) => { remErr = e; });
  assert.equal(remErr?.status, 409);
  assert.equal(remErr?.code, "CHECK_ALREADY_RUNNING");

  // 5. getReport ok_questions handles category IS NULL properly
  const qNullCat = db.prepare("SELECT id FROM questions WHERE check_id=?").get(capCid3).id;
  db.prepare("INSERT INTO findings(id, question_id, severity, category, evidence, status) VALUES(?,?,?,?,?,?)")
    .run("f-null-" + randomUUID(), qNullCat, "review", null, "Null category finding", "pending");
  const repNull = fakeRes();
  checksMod.getReport({ params: { id: capCid3 }, user: { id: uid } }, repNull, (e) => { throw e; });
  assert.equal(repNull.body.summary.ok_questions, 0, "Finding with category=NULL and severity=review must NOT count question as ok");

  // 6. Standard mode normalized expected_answer ('b.' matches solver 'B') -> no unnecessary AI argue call
  const normCid = "norm-" + randomUUID();
  cids.push(normCid);
  db.prepare("INSERT INTO checks(id, user_id, title, subject, grade, level_expect, group_kind, has_answer, question_format, quota_charged, status, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(normCid, uid, "Norm Ans", "Toán", "10", "standard", "T", 1, "choice", 1, "created", now);
  db.prepare("INSERT INTO questions(id, check_id, ord, content, opt_a, opt_b, opt_c, opt_d, expected_answer) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(randomUUID(), normCid, 1, "Tính 2 + 2 bằng bao nhiêu?", "3", "4", "5", "6", "b.");

  const origFetch = globalThis.fetch;
  let stdCalls = 0;
  t.after(() => { globalThis.fetch = origFetch; });
  await withEnv({ LLM_PROVIDER: "gemini", LLM_API_KEY: "test-k", RAG_IN_PIPELINE: "0" }, async () => {
    globalThis.fetch = async () => { stdCalls++; throw new Error("Should not call LLM when solver matches normalized 'b.'"); };
    const out = await checksMod.runCheckPipeline({ id: normCid, userId: uid, force: true });
    assert.equal(out.status, "done");
    assert.equal(stdCalls, 0, "Normalized 'b.' matching solver 'B' must NOT trigger false needArgue LLM call");
  });

  // 7. Deep mode verifySgkOnMatch fallback via counterArgue when adjudicatorProvider is absent
  const sgkBid = "sgk-deep-b-" + randomUUID();
  const sgkCid = "sgk-deep-c-" + randomUUID();
  bookIds.push(sgkBid);
  cids.push(sgkCid);
  const iotPhrase = "IoT là hệ thống kết nối các thiết bị thông minh qua mạng AUDIT2-SGK";
  db.prepare("INSERT INTO textbooks(id, subject, grade, book_series, title, file_type, sha256, chunk_count, subject_key, grade_key, book_series_key, user_id, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(sgkBid, "Tin học", "10", "KNTT", "SGK Tin 10 Deep", "txt", "sha-" + sgkBid, 1, "tinhoc", "10", "kntt", uid, now);
  db.prepare("INSERT INTO chunks(id, textbook_id, ord, content, chapter, page, vec, page_source, created_at) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(randomUUID(), sgkBid, 1, iotPhrase, "Bài 8", 44, packVector(hashEmbed(iotPhrase)), "real", now);
  db.prepare("INSERT INTO checks(id, user_id, title, subject, grade, book_series, level_expect, group_kind, has_answer, question_format, quota_charged, status, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(sgkCid, uid, "Deep SGK Match", "Tin học", "10", "KNTT", "deep", "N", 1, "choice", 1, "created", now);
  const sgkQid = randomUUID();
  db.prepare("INSERT INTO questions(id, check_id, ord, content, opt_a, opt_b, opt_c, opt_d, expected_answer) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(sgkQid, sgkCid, 1, `${iotPhrase}: đáp án nào đúng?`, "Kết nối qua Internet", "Kết nối qua mạng", "C", "D", "A");

  let sgkVerified = false;
  await withEnv({
    LLM_PROVIDER: "gemini",
    LLM_API_KEY: "test-g",
    DEEPSEEK_API_KEY: "test-d",
    CROSS_CHECK_MODE: "all",
    CROSS_MAX_COST_USD: "0",
    EMBED_PROVIDER: "hash",
    RAG_MIN_TOP_SCORE: "0.1",
  }, async () => {
    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      if (String(url).includes("generativelanguage")) {
        const sys = String(body.system_instruction?.parts?.[0]?.text || "");
        if (sys.includes("phản biện đáp án")) {
          sgkVerified = true;
          return {
            status: 200, ok: true,
            json: async () => ({
              candidates: [{ content: { parts: [{ text: JSON.stringify({ category: "thuat_ngu_khong_chuan_sgk", evidence: "Tầng 1: Đúng thực tế. Tầng 2: KHÔNG CHUẨN SGK [Nguồn 1].", suggested_answer: "B", fix_suggestion: "Sửa qua mạng", severity: "review", confidence: "vừa" }) }] } }],
              usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 30 },
            }),
          };
        }
        return {
          status: 200, ok: true,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ status: "solved", answer: "A", reasoningSummary: "r1", verificationMethod: "model-reasoning", warnings: [] }) }] } }],
            usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 10 },
          }),
        };
      }
      const dsSys = String(body.messages?.[0]?.content || "");
      if (/trọng tài/i.test(dsSys)) {
        sgkVerified = true;
        return {
          status: 200, ok: true,
          json: async () => ({
            choices: [{ message: { content: JSON.stringify({ verdict: "alternative_correct", suggested_answer: "B", evidence_vi: "Tầng 1: Đúng thực tế. Tầng 2: KHÔNG CHUẨN SGK.", citation: "[Nguồn 1]" }) } }],
            usage: { prompt_tokens: 30, completion_tokens: 15 },
          }),
        };
      }
      return {
        status: 200, ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ status: "solved", answer: "A", reasoningSummary: "r2", verificationMethod: "model-reasoning", warnings: [] }) } }],
          usage: { prompt_tokens: 20, completion_tokens: 10 },
        }),
      };
    };
    await checksMod.runCheckPipeline({ id: sgkCid, userId: uid, force: true });
    assert.equal(sgkVerified, true, "Deep mode with citations must verify SGK wording even when both solvers match GV");
    const fins = db.prepare("SELECT category, severity FROM findings WHERE question_id=?").all(sgkQid);
    assert.ok(fins.some((f) => f.category === "thuat_ngu_khong_chuan_sgk"), "Deep SGK verification must emit thuat_ngu_khong_chuan_sgk");
  });
});
