import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { db, initDb } from "../src/db/db.js";
import {
  hashPassword, verifyPassword, signToken, verifyToken,
  resolveAuthMiddleware, requireAuth, requireAdmin,
} from "../src/modules/auth/auth.js";
import { createCheck, listChecks, getOwnedCheck, removeCheck } from "../src/routes/checks.js";
import { hashEmbed, packVector } from "../src/modules/knowledge/embed.js";
import { retrieveMany, hasAnyTextbook } from "../src/modules/knowledge/retrieve.js";
import { normKey } from "../src/modules/knowledge/keys.js";
import { extractFromBuffer } from "../src/modules/extract/extract.js";
import { solveBlind, counterArgue } from "../src/modules/llm/provider.js";
import { upsertSyllabusJson, syllabusFor, listAvailableSyllabi, clearSyllabusCache, SYLLABUS_DIR } from "../src/modules/knowledge/syllabus.js";
import { runRules } from "../src/modules/rules/rules.js";

initDb();

function fakeRes() {
  const r = { code: 200, body: null, headers: {} };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  return r;
}

test("Auth: password scrypt hash + JWT sign/verify + tamper detection", () => {
  const h = hashPassword("matkhau123");
  assert.ok(verifyPassword("matkhau123", h));
  assert.equal(verifyPassword("saimatkhau", h), false);

  const tok = signToken({ sub: "user-1", role: "teacher", email: "gv@thpt.edu.vn" });
  const payload = verifyToken(tok);
  assert.equal(payload.sub, "user-1");
  assert.equal(payload.role, "teacher");

  const tampered = tok.slice(0, -4) + "AAAA";
  assert.equal(verifyToken(tampered), null);
});

test("Auth middleware: requireAuth chặn 401 khi AUTH_REQUIRED=1, cho qua khi có cookie hợp lệ", (t) => {
  const uid = "auth-u-" + randomUUID();
  db.prepare("INSERT INTO users(id, display_name, email, role, plan, monthly_quota, used_this_month) VALUES(?,?,?,?,?,?,?)")
    .run(uid, "Cô Hoa", `${uid}@school.vn`, "teacher", "free", 30, 0);
  const keep = process.env.AUTH_REQUIRED;
  process.env.AUTH_REQUIRED = "1";
  t.after(() => {
    if (keep === undefined) delete process.env.AUTH_REQUIRED;
    else process.env.AUTH_REQUIRED = keep;
    db.prepare("DELETE FROM users WHERE id=?").run(uid);
  });

  // Unauthenticated -> 401
  const reqAnon = { headers: {} };
  resolveAuthMiddleware(reqAnon, fakeRes(), () => {});
  assert.equal(reqAnon.user.authenticated, false);
  const res401 = fakeRes();
  let nextCalled = false;
  requireAuth(reqAnon, res401, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res401.code, 401);
  assert.equal(res401.body.error_code, "AUTH_REQUIRED");

  // Authenticated via cookie -> passes
  const token = signToken({ sub: uid, role: "teacher", email: `${uid}@school.vn` });
  const reqOk = { headers: { cookie: `soide_token=${encodeURIComponent(token)}` } };
  resolveAuthMiddleware(reqOk, fakeRes(), () => {});
  assert.equal(reqOk.user.authenticated, true);
  assert.equal(reqOk.user.id, uid);
  const resOk = fakeRes();
  requireAuth(reqOk, resOk, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});

test("Admin middleware: từ chối GV thường (403), chấp nhận x-admin-key", (t) => {
  const keep = process.env.ADMIN_API_KEY;
  process.env.ADMIN_API_KEY = "super-secret-admin-key";
  t.after(() => {
    if (keep === undefined) delete process.env.ADMIN_API_KEY;
    else process.env.ADMIN_API_KEY = keep;
  });

  const res403 = fakeRes();
  let passed = false;
  requireAdmin({ headers: {}, user: { authenticated: true, role: "teacher" } }, res403, () => { passed = true; });
  assert.equal(passed, false);
  assert.equal(res403.code, 403);

  const resOk = fakeRes();
  requireAdmin({ headers: { "x-admin-key": "super-secret-admin-key" }, user: { authenticated: false } }, resOk, () => { passed = true; });
  assert.equal(passed, true);
});

test("Multi-user IDOR: User A không xem/xóa được đề của User B", (t) => {
  const uA = "uA-" + randomUUID();
  const uB = "uB-" + randomUUID();
  db.prepare("INSERT INTO users(id, display_name, plan, monthly_quota, used_this_month) VALUES(?,?,?,?,?)").run(uA, "GV A", "free", 30, 0);
  db.prepare("INSERT INTO users(id, display_name, plan, monthly_quota, used_this_month) VALUES(?,?,?,?,?)").run(uB, "GV B", "free", 30, 0);
  let checkIdA = null;
  t.after(() => {
    if (checkIdA) {
      db.prepare("DELETE FROM questions WHERE check_id=?").run(checkIdA);
      db.prepare("DELETE FROM checks WHERE id=?").run(checkIdA);
    }
    db.prepare("DELETE FROM users WHERE id IN (?,?)").run(uA, uB);
  });

  const resA = fakeRes();
  createCheck({
    user: { id: uA, authenticated: true, role: "teacher" },
    body: {
      title: "Đề của A",
      subject: "Toán",
      grade: "12",
      exam_text: "Câu 1: Giá trị 2+3=? \nA. 4\nB. 5\nC. 6\nD. 7\nĐáp án: B",
    },
  }, resA, (e) => { throw e; });
  checkIdA = resA.body.check_id;

  const listB = fakeRes();
  listChecks({ user: { id: uB } }, listB, (e) => { throw e; });
  assert.equal(listB.body.checks.some((c) => c.id === checkIdA), false);

  assert.throws(() => getOwnedCheck(checkIdA, uB), (e) => e.code === "NOT_FOUND");
  assert.throws(() => removeCheck({ params: { id: checkIdA }, user: { id: uB } }, fakeRes(), (e) => { throw e; }), (e) => e.code === "NOT_FOUND");
});

test("BYOD RAG isolation: GV thấy tài liệu chung + của mình, KHÔNG rò sang tài liệu GV khác", async (t) => {
  const uA = "byodA-" + randomUUID();
  const uB = "byodB-" + randomUUID();
  const bookShared = randomUUID();
  const bookA = randomUUID();
  const bookB = randomUUID();
  const series = "BYOD-Isolation-Test";
  const now = new Date().toISOString();

  const insBook = db.prepare("INSERT INTO textbooks(id,subject,grade,book_series,title,file_type,sha256,chunk_count,subject_key,grade_key,book_series_key,user_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)");
  const insChunk = db.prepare("INSERT INTO chunks(id,textbook_id,ord,content,chapter,page,embedding,vec,page_source,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)");

  insBook.run(bookShared, "Vật lý", "12", series, "Kho chung", "txt", randomUUID(), 1, normKey("Vật lý"), normKey("12"), normKey(series), null, now);
  insChunk.run(randomUUID(), bookShared, 1, "Dao động điều hòa có phương trình x = A cos(omega t + phi)", "Ch1", 10, null, packVector(hashEmbed("Dao động điều hòa có phương trình")), "real", now);

  insBook.run(bookA, "Vật lý", "12", series, "Đề cương của A", "txt", randomUUID(), 1, normKey("Vật lý"), normKey("12"), normKey(series), uA, now);
  insChunk.run(randomUUID(), bookA, 1, "Sóng cơ học truyền trong môi trường đàn hồi riêng của cô A", "Ch2", 20, null, packVector(hashEmbed("Sóng cơ học truyền trong môi trường đàn hồi riêng của cô A")), "real", now);

  insBook.run(bookB, "Vật lý", "12", series, "Đề cương của B", "txt", randomUUID(), 1, normKey("Vật lý"), normKey("12"), normKey(series), uB, now);
  insChunk.run(randomUUID(), bookB, 1, "Hạt nhân nguyên tử phóng xạ riêng của thầy B", "Ch7", 99, null, packVector(hashEmbed("Hạt nhân nguyên tử phóng xạ riêng của thầy B")), "real", now);

  t.after(() => {
    for (const bid of [bookShared, bookA, bookB]) {
      db.prepare("DELETE FROM chunks WHERE textbook_id=?").run(bid);
      db.prepare("DELETE FROM textbooks WHERE id=?").run(bid);
    }
  });

  assert.equal(hasAnyTextbook(uA), true);

  const resA = await retrieveMany({
    items: [
      { key: "q1", text: "Sóng cơ học truyền trong môi trường đàn hồi riêng của cô A" },
      { key: "q2", text: "Hạt nhân nguyên tử phóng xạ riêng của thầy B" },
    ],
    subject: "Vật lý",
    grade: "12",
    bookSeries: series,
    userId: uA,
    minScore: 0.15,
    embedCfg: { provider: "hash" },
  });
  assert.equal(resA.get("q1").status, "found");
  assert.equal(resA.get("q2").status, "no_reference_found", "GV A không được thấy tài liệu của GV B");
});

test("extractFromBuffer: allowOcr=false chặn PDF rỗng/scan bằng mã OCR_DISABLED_FOR_BYOD", async () => {
  // Minimal empty PDF bytes (valid %PDF- header, 0 text) -> probeTextQuality garbled=true
  const emptyPdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF", "utf8");
  await assert.rejects(
    () => extractFromBuffer(emptyPdf, { originalName: "scan.pdf", profile: "book", allowOcr: false }),
    (e) => ["OCR_DISABLED_FOR_BYOD", "NO_TEXT_EXTRACTED", "EXTRACT_FAILED"].includes(e.code)
  );
});

test("AI Cache: khi AI_CACHE_ENABLED=1, lần gọi 2 dùng cache (0 token, 0 HTTP call)", async (t) => {
  const keep = process.env.AI_CACHE_ENABLED;
  process.env.AI_CACHE_ENABLED = "1";
  const uniqueContent = `Câu hỏi cache ${randomUUID()}: 1 + 1 bằng mấy?`;
  const q = { content: uniqueContent, opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4", expected_answer: "B" };
  t.after(() => {
    if (keep === undefined) delete process.env.AI_CACHE_ENABLED;
    else process.env.AI_CACHE_ENABLED = keep;
    db.prepare("DELETE FROM ai_question_cache").run();
  });

  let calls = 0;
  const fakeFetch = async (_url, init) => {
    calls++;
    const body = JSON.parse(init.body);
    const sys = body.system_instruction?.parts?.[0]?.text || "";
    const payload = sys.includes("ra đề")
      ? { answer: "B", steps: "1+1=2", confidence: "cao" }
      : { category: "dap_an_dung", evidence: "Khớp", suggested_answer: "B", fix_suggestion: "", severity: "ok", confidence: "cao" };
    return {
      status: 200,
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
        usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 50 },
      }),
    };
  };
  const cfg = {
    provider: "gemini", model: "gemini-2.5-flash-lite", apiKey: "cache-test",
    hasKey: true, baseUrl: "https://example.test", timeoutMs: 5000,
    maxTokensSolve: 500, maxTokensArgue: 500, priceIn: 0.1, priceOut: 0.4,
    fetch: fakeFetch,
  };

  const s1 = await solveBlind(q, null, null, cfg);
  assert.equal(s1.answer, "B");
  assert.equal(calls, 1);

  const s2 = await solveBlind(q, null, null, cfg);
  assert.equal(s2.answer, "B");
  assert.equal(s2.usage.cacheHit, true);
  assert.equal(s2.usage.inputTokens, 0);
  assert.equal(calls, 1, "Lần 2 phải lấy từ cache, không gọi HTTP");

  const a1 = await counterArgue(q, "B", null, null, cfg);
  assert.equal(a1.severity, "ok");
  assert.equal(calls, 2);

  const a2 = await counterArgue(q, "B", null, null, cfg);
  assert.equal(a2.usage.cacheHit, true);
  assert.equal(calls, 2, "counterArgue lần 2 phải lấy từ cache");
});

test("Syllabus động THPT: upsertSyllabusJson nạp JSON và runRules bắt lỗi ngoài phạm vi", (t) => {
  const testSubject = "Địa lý THPT Test";
  const slugPath = path.join(SYLLABUS_DIR, "dialythpttest_12.json");
  t.after(() => {
    if (fs.existsSync(slugPath)) fs.unlinkSync(slugPath);
    clearSyllabusCache();
  });

  const info = upsertSyllabusJson({
    subject: testSubject,
    grade: "12",
    chapters: [
      {
        chapter_no: 1,
        chapter_title: "Địa lí tự nhiên",
        lessons: [
          { lesson_no: 1, lesson_title: "Vị trí địa lí" },
          { lesson_no: 2, lesson_title: "Thiên nhiên nhiệt đới ẩm gió mùa" },
        ],
      },
    ],
  });
  assert.equal(info.chapters, 1);
  assert.equal(info.lessons, 2);

  const loaded = syllabusFor(testSubject, "12");
  assert.equal(loaded.maxChapter, 1);
  assert.equal(loaded.maxLesson, 2);
  assert.ok(listAvailableSyllabi().some((s) => s.subject === testSubject && s.grade === "12"));

  const findings = runRules(
    { content: "Theo Bài 15, vùng đồng bằng có đặc điểm gì?", opt_a: "A1", opt_b: "B2", opt_c: "C3", opt_d: "D4", expected_answer: "A" },
    { subject: testSubject, grade: "12", group_kind: "H", question_format: "choice", has_answer: 1 },
    []
  );
  assert.ok(findings.some((f) => f.category === "ngoai_pham_vi_sgk"));
});
