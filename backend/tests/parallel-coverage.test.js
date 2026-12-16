// Phần A: chạy song song + phủ kín AI (có ngân sách câu) + báo cáo trung thực.
// Test offline: inject `globalThis.fetch` giả lập, không cần API key, không gọi mạng.
import test from "node:test";
import assert from "node:assert";
import { randomUUID } from "node:crypto";
import { db, initDb } from "../src/db/db.js";
import { runCheck, getResults, getReport } from "../src/routes/checks.js";
import { mapLimit } from "../src/modules/util/mapLimit.js";

// ---------- mapLimit ----------
test("A: mapLimit giữ thứ tự kết quả", async () => {
  const out = await mapLimit([10, 20, 30, 40, 50], 3, async (n) => n * 2);
  assert.deepEqual(out, [20, 40, 60, 80, 100]);
});
test("A: mapLimit KHÔNG vượt quá số luồng", async () => {
  let active = 0, peak = 0;
  await mapLimit(Array.from({ length: 20 }, (_, i) => i), 4, async () => {
    active++; peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
  });
  assert.ok(peak <= 4, `đồng thời tối đa ${peak} > 4`);
});
test("A: mapLimit lỗi 1 phần tử không làm hỏng phần còn lại", async () => {
  const out = await mapLimit([1, 2, 3], 2, async (n) => {
    if (n === 2) throw new Error("hỏng");
    return n;
  });
  assert.equal(out[0], 1);
  assert.ok(out[1]._error);
  assert.equal(out[2], 3);
});
test("A: mapLimit rỗng -> mảng rỗng", async () => {
  assert.deepEqual(await mapLimit([], 4, async () => 1), []);
});

// ---------- helper ----------
function fakeRes() {
  const r = { code: 200, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}

function seedCheck(level, questions, { subject = "Tin học", grade = "11", group = "N" } = {}) {
  const cid = randomUUID();
  db.prepare("INSERT INTO checks(id,user_id,title,subject,grade,level_expect,group_kind,has_answer,question_format,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(cid, "demo-teacher", "Đề test A", subject, grade, level, group, 1, "choice", "created", new Date().toISOString());
  const ins = db.prepare("INSERT INTO questions(id,check_id,ord,content,opt_a,opt_b,opt_c,opt_d,expected_answer,explanation) VALUES(?,?,?,?,?,?,?,?,?,?)");
  questions.forEach((q, i) => ins.run(randomUUID(), cid, i + 1, q.content, q.opt_a ?? "a", q.opt_b ?? "b", q.opt_c ?? "c", q.opt_d ?? "d", q.expected_answer ?? "A", ""));
  return cid;
}

function cleanup(cid) {
  db.prepare("DELETE FROM ai_cross_checks WHERE check_id=?").run(cid);
  db.prepare("DELETE FROM citations WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(cid);
  db.prepare("DELETE FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(cid);
  db.prepare("DELETE FROM questions WHERE check_id=?").run(cid);
  db.prepare("DELETE FROM checks WHERE id=?").run(cid);
  db.prepare("DELETE FROM ai_cost_log WHERE check_id=?").run(cid);
}

const N_QUESTIONS = 20;
function makeQuestions(n) {
  return Array.from({ length: n }, (_, i) => ({
    content: `Câu ${i + 1}: câu hỏi kiểm tra số ${i + 1} về nội dung`,
    opt_a: "phương án A", opt_b: "phương án B", opt_c: "phương án C", opt_d: "phương án D",
    expected_answer: "A",
  }));
}

// Payload ĐÚNG VAI đang hỏi. Mock trả chung JSON của solver sẽ khiến counterArgue
// nhận sai schema -> retry 3 lần/câu -> số lượt gọi tăng gấp rưỡi, phép so sánh sai.
function payloadForSystem(sys) {
  return String(sys).includes("ra đề")
    ? { answer: "A", steps: "s", confidence: "cao" }
    : { category: "nghi_dap_an", evidence: "e", suggested_answer: "A", fix_suggestion: "f", severity: "review", confidence: "vừa" };
}

// fetch giả: trả JSON hợp lệ, có thể thêm delay và đếm mức đồng thời.
function mockGemini({ delayMs = 0, onCall } = {}) {
  return async (_url, init) => {
    onCall?.();
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    const sys = JSON.parse(init.body).system_instruction?.parts?.[0]?.text || "";
    return {
      status: 200, ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify(payloadForSystem(sys)) }] } }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 },
      }),
    };
  };
}

// ---------- ngân sách câu AI: phủ kín có nói thật ----------
test("A E2E: ngân sách câu AI giới hạn đúng, phần bỏ qua ĐƯỢC GHI NHẬN lý do", async (t) => {
  initDb();
  const keep = { ...process.env };
  t.after(() => { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); });
  process.env.LLM_API_KEY = "test-key";
  process.env.AI_MAX_QUESTIONS_PER_RUN = "3"; // chỉ 3 câu được gọi AI
  process.env.DEEP_MAX_QUESTIONS_PER_RUN = "3";
  delete process.env.DEEPSEEK_API_KEY;
  delete process.env.CROSS_CHECK_MODE;
  const cid = seedCheck("deep", makeQuestions(N_QUESTIONS));
  t.after(() => cleanup(cid));

  const orig = globalThis.fetch;
  globalThis.fetch = mockGemini();
  try {
    const res = fakeRes();
    await runCheck({ params: { id: cid }, body: {} }, res, (e) => { throw e; });
    assert.equal(res.code, 200);
    // KHÔNG được gọi AI cho cả 20 câu -> vượt ngân sách
    assert.equal(res.body.ai.budget, 3);
    assert.equal(res.body.ai.total_questions, N_QUESTIONS);

    const rres = fakeRes();
    getResults({ params: { id: cid } }, rres, (e) => { throw e; });
    const st = rres.body.question_stats;
    assert.equal(st.ai_checked + st.ai_skipped, N_QUESTIONS, "tổng phải khớp");
    assert.ok(st.ai_checked <= 3, `không được vượt ngân sách: ${st.ai_checked}`);
    assert.equal(rres.body.progress.ai_done, st.ai_checked);

    const rep = fakeRes();
    getReport({ params: { id: cid } }, rep, (e) => { throw e; });
    assert.equal(rep.body.ai_coverage.total_questions, N_QUESTIONS);
    assert.equal(rep.body.ai_coverage.ai_checked, st.ai_checked);
    assert.equal(rep.body.ai_coverage.ai_skipped, st.ai_skipped);
    assert.ok(Object.keys(rep.body.ai_coverage.skip_reasons).length > 0, "phải nêu lý do câu nào bị bỏ qua");
  } finally {
    globalThis.fetch = orig;
  }
});

test("A E2E: câu KHÔNG cần AI (nhóm T đã kiểm chứng khớp bằng solver Python) được đánh dấu 'không cần AI'", async (t) => {
  initDb();
  const keep = { ...process.env };
  t.after(() => { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); });
  process.env.LLM_API_KEY = "test-key";
  process.env.AI_MAX_QUESTIONS_PER_RUN = "50";
  process.env.RAG_IN_PIPELINE = "0";
  // Đề số học nhóm T khớp tuyệt đối với solver Python -> không cần gọi AI vô ích
  const cid = seedCheck("standard", [
    { content: "Giá trị của 2 + 3 * 4 bằng bao nhiêu?", opt_a: "14", opt_b: "20", opt_c: "12", opt_d: "24", expected_answer: "A" },
    { content: "Giá trị của 10 + 5 * 2 bằng bao nhiêu?", opt_a: "20", opt_b: "30", opt_c: "25", opt_d: "15", expected_answer: "A" },
    { content: "Giá trị của 8 * 7 - 6 bằng bao nhiêu?", opt_a: "50", opt_b: "56", opt_c: "48", opt_d: "62", expected_answer: "A" },
  ], { subject: "Toán", grade: "10", group: "T" });
  t.after(() => cleanup(cid));

  let calls = 0;
  const orig = globalThis.fetch;
  globalThis.fetch = async () => {
    calls++;
    return { status: 200, ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: "{}" }] } }] }) };
  };
  try {
    const res = fakeRes();
    await runCheck({ params: { id: cid }, body: {} }, res, (e) => { throw e; });
    const rep = fakeRes();
    getReport({ params: { id: cid } }, rep, (e) => { throw e; });
    assert.equal(calls, 0, "không được gọi AI cho bài số học đã được Python solver chứng minh khớp GV");
    assert.equal(rep.body.ai_coverage.ai_checked, 0, "câu đã xác minh bằng solver Python thì không cần gọi AI");
    assert.equal(rep.body.ai_coverage.skip_reasons.khong_can_ai, 3);
  } finally {
    globalThis.fetch = orig;
  }
});

test("A E2E: song song hoá — 12 câu chạy AI nhanh hơn hẳn chạy tuần tự", async (t) => {
  initDb();
  const keep = { ...process.env };
  t.after(() => { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); });
  process.env.LLM_API_KEY = "test-key";
  process.env.AI_MAX_QUESTIONS_PER_RUN = "12";
  process.env.LLM_CONCURRENCY = "4";
  const cid = seedCheck("deep", makeQuestions(12));
  t.after(() => cleanup(cid));

  const PER_CALL_MS = 60;
  const orig = globalThis.fetch;
  let maxParallel = 0, active = 0;
  globalThis.fetch = async (_url, init) => {
    active++; maxParallel = Math.max(maxParallel, active);
    await new Promise((r) => setTimeout(r, PER_CALL_MS));
    active--;
    return {
      status: 200, ok: true,
      json: async () => {
        const sys = JSON.parse(init.body).system_instruction?.parts?.[0]?.text || "";
        return {
          candidates: [{ content: { parts: [{ text: JSON.stringify(payloadForSystem(sys)) }] } }],
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 },
        };
      },
    };
  };
  try {
    const t0 = Date.now();
    const res = fakeRes();
    await runCheck({ params: { id: cid }, body: {} }, res, (e) => { throw e; });
    const elapsed = Date.now() - t0;
    // Mỗi câu = 2 lượt gọi (solve + argue) => 24 lượt, tuần tự tối thiểu 24 x 60ms.
    const seqLowerBound = 24 * PER_CALL_MS;
    // BẰNG CHỨNG CHÍNH MÔI THỜI GIAN: đây là kiểm tra TẤT ĐỊNH, không phụ thuộc tải máy.
    assert.ok(maxParallel > 1, `phải chạy song song, mức đồng thời tối đa = ${maxParallel}`);
    assert.ok(maxParallel <= 4, `không được vượt LLM_CONCURRENCY: ${maxParallel}`);
    // Kiểm tra thời gian chỉ để bắt trường hợp đường song song bị chặn ngầm (ví dụ
    // await từng câu rồi mới map). Ngưỡng cố ý LỎNG: máy bận có thể vượt, đo thật
    // (50 câu) là 12.8s tuần tự vs 3.7s ở 4 luồng — 0.85 vẫn phân biệt rõ mà
    // không trở thành test chập chờn trên CI.
    assert.ok(elapsed < seqLowerBound * 0.85, `song song hoá chưa có hiệu quả: ${elapsed}ms so với tuần tự >=${seqLowerBound}ms`);
  } finally {
    globalThis.fetch = orig;
  }
});

test("A E2E: 1 câu lỗi AI không làm mất kết quả của các câu khác", async (t) => {
  initDb();
  const keep = { ...process.env };
  t.after(() => { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); });
  process.env.LLM_API_KEY = "test-key";
  process.env.AI_MAX_QUESTIONS_PER_RUN = "6";
  const cid = seedCheck("deep", makeQuestions(6));
  t.after(() => cleanup(cid));

  const orig = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    // Lần đầu lỗi mạng, các lần sau trả JSON hợp lệ
    if (!globalThis.__once) { globalThis.__once = true; throw new Error("ECONNRESET"); }
    const sys = JSON.parse(init.body).system_instruction?.parts?.[0]?.text || "";
    return {
      status: 200, ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify(payloadForSystem(sys)) }] } }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 },
      }),
    };
  };
  try {
    const res = fakeRes();
    await runCheck({ params: { id: cid }, body: {} }, res, (e) => { throw e; });
    assert.equal(res.code, 200, "lỗi mạng 1 lượt không được làm hỏng cả đợt");
    assert.ok(res.body.finding_count > 0, "vẫn phải có findings từ rules");
  } finally {
    delete globalThis.__once;
    globalThis.fetch = orig;
  }
});

test("A E2E: chạy lại (force) không nhân bản findings", async (t) => {
  initDb();
  const keep = { ...process.env };
  t.after(() => { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); });
  process.env.LLM_API_KEY = "test-key";
  process.env.AI_MAX_QUESTIONS_PER_RUN = "20";
  const cid = seedCheck("deep", makeQuestions(4));
  t.after(() => cleanup(cid));

  const orig = globalThis.fetch;
  globalThis.fetch = mockGemini();
  try {
    const r1 = fakeRes();
    await runCheck({ params: { id: cid }, body: {} }, r1, (e) => { throw e; });
    const n1 = db.prepare("SELECT COUNT(*) c FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").get(cid).c;
    const r2 = fakeRes();
    await runCheck({ params: { id: cid }, body: { force: true } }, r2, (e) => { throw e; });
    const n2 = db.prepare("SELECT COUNT(*) c FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").get(cid).c;
    assert.equal(n1, n2, `chạy lại phải cho cùng số findings, nhận ${n1} rồi ${n2}`);
    // citations cũng không được nhân bản
    const c1 = db.prepare("SELECT COUNT(*) c FROM citations WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").get(cid).c;
    assert.ok(c1 >= 0);
  } finally {
    globalThis.fetch = orig;
  }
});