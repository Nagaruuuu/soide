// E2E kiểm chứng toàn diện hiệu năng & độ chính xác sau tối ưu API AI:
// 1) Đề 20 câu Standard: batch giảm >=4x HTTP call, bắt đủ đáp án sai; chạy lại với cache = 0 HTTP call.
// 2) Đề 12 câu Deep 2 model: batch song song + tự phục hồi khi gặp 429 giữa chừng (không mất câu).
// 3) Không hồi quy quy trình 3 bước SGK (AGENTS.md) trên bẫy "qua Internet" vs "qua mạng" ở cả Standard & Deep.
// 4) Đề hỗn hợp 4 dạng GDPT 2018 (mcq + true_false + short_answer + essay) ở chế độ Deep batch.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, initDb } from "../src/db/db.js";
import { createCheck, runCheck, getResults } from "../src/routes/checks.js";
import { resetPacers } from "../src/modules/llm/transport.js";
import { ingestTextbook } from "../src/modules/knowledge/ingest.js";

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

test("E2E 1: 20-question Standard exam batches into <=4 solver HTTP calls, catches wrong answers, and 2nd run uses 0 HTTP calls via cache", async (t) => {
  initDb();
  resetPacers();
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });
  const uniq = randomUUID().slice(0, 8);

  await withEnv({
    LLM_API_KEY: "test-gemini",
    LLM_PROVIDER: "gemini",
    LLM_MODEL: "gemini-3.5-flash-lite",
    DEEPSEEK_API_KEY: undefined,
    LLM_MODEL_STRONG: undefined,
    AI_BATCH_SIZE: "6",
    AI_CACHE_ENABLED: "1",
    RAG_IN_PIPELINE: "0",
  }, async () => {
    const counts = { solveHttp: 0, argueHttp: 0 };
    globalThis.fetch = async (_url, init) => {
      const b = JSON.parse(init.body);
      const sys = b.system_instruction?.parts?.[0]?.text || "";
      const user = b.contents?.[0]?.parts?.[0]?.text || "";
      if (sys.includes("ra đề")) {
        counts.solveHttp++;
        const ids = [...user.matchAll(/=== \[id: ([^\]]+)\] ===/g)].map((m) => m[1]);
        const items = ids.map((id) => ({ id, answer: "B", steps: "Giải chuẩn ra B", confidence: "cao", isQuestion: true }));
        const payload = ids.length ? { items } : { answer: "B", steps: "Giải chuẩn ra B", confidence: "cao", isQuestion: true };
        return {
          status: 200, ok: true, headers: { get: () => null },
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
            usageMetadata: { promptTokenCount: 250, candidatesTokenCount: 90, cachedContentTokenCount: 100 },
          }),
        };
      }
      counts.argueHttp++;
      return {
        status: 200, ok: true, headers: { get: () => null },
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify({
            category: "sai_kien_thuc", evidence: "Đáp án đúng phải là B.", suggested_answer: "B",
            fix_suggestion: "Đổi sang B.", severity: "review", confidence: "cao", isQuestion: true,
          }) }] } }],
          usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 35 },
        }),
      };
    };

    // 20 distinct MCQs (tránh rule trung_lap): Q1..Q2 sai đáp án 'A' (AI giải 'B'), Q3..Q20 đúng đáp án 'B'
    const topics = [
      "bộ xử lý trung tâm CPU", "bộ nhớ truy cập ngẫu nhiên RAM", "ổ cứng thể rắn SSD", "giao thức truyền siêu văn bản HTTP",
      "hệ quản trị cơ sở dữ liệu SQL", "mạng cục bộ nội bộ LAN", "địa chỉ giao thức mạng IPv4", "tường lửa bảo vệ hệ thống Firewall",
      "mã hóa khóa công khai RSA", "trình biên dịch ngôn ngữ Compiler", "hệ điều hành mã nguồn mở Linux", "cấu trúc dữ liệu ngăn xếp Stack",
      "cấu trúc dữ liệu hàng đợi Queue", "thuật toán tìm kiếm nhị phân Binary Search", "thuật toán sắp xếp nhanh QuickSort",
      "ngôn ngữ đánh dấu trang web HTML", "bảng kiểu định dạng giao diện CSS", "trình duyệt web mã nguồn mở Chromium",
      "dịch vụ phân giải tên miền DNS", "giao thức truyền tệp tin FTP",
    ];
    const questions = topics.map((topic, i) => ({
      content: `Trong môn Tin học (${uniq}), đặc điểm chính của ${topic} là gì?`,
      opt_a: `Mô tả sai về ${topic}`, opt_b: `Mô tả chuẩn xác về ${topic}`, opt_c: `Khái niệm không liên quan ${i}`, opt_d: `Tính năng phụ ${i}`,
      expected_answer: i < 2 ? "A" : "B",
      question_kind: "mcq",
    }));

    const c1 = fakeRes();
    createCheck({ body: { title: "BenchStd1", subject: "Tin học", grade: "10", questions, check_level: "standard" } }, c1, (e) => { throw e; });
    t.after(() => cleanup(c1.body.check_id));

    const r1 = fakeRes();
    await runCheck({ params: { id: c1.body.check_id }, body: {} }, r1, (e) => { throw e; });
    assert.ok(counts.solveHttp <= 4, `20 questions with batchSize=6 must take <=4 solver HTTP calls, got ${counts.solveHttp}`);
    assert.equal(counts.argueHttp, 2, "Only the 2 mismatched questions should invoke counterArgue");
    assert.ok(r1.body.usage.batchCalls >= 3);

    const out1 = fakeRes();
    getResults({ params: { id: c1.body.check_id } }, out1, (e) => { throw e; });
    assert.equal(out1.body.question_stats.ai_checked, 20);
    assert.equal(out1.body.question_stats.warnings, 2);

    // 2nd identical exam run -> 100% cache hit -> ZERO HTTP calls!
    const beforeSolve = counts.solveHttp;
    const beforeArgue = counts.argueHttp;
    const c2 = fakeRes();
    createCheck({ body: { title: "BenchStd2", subject: "Tin học", grade: "10", questions, check_level: "standard" } }, c2, (e) => { throw e; });
    t.after(() => cleanup(c2.body.check_id));

    const r2 = fakeRes();
    await runCheck({ params: { id: c2.body.check_id }, body: {} }, r2, (e) => { throw e; });
    assert.equal(counts.solveHttp, beforeSolve, "Warm cache must make 0 solver HTTP calls");
    assert.equal(counts.argueHttp, beforeArgue, "Warm cache must make 0 argue HTTP calls");
    assert.ok(r2.body.usage.cacheHits >= 20, `Expected >=20 cacheHits, got ${r2.body.usage.cacheHits}`);
  });
});

test("E2E 2: 12-question Deep 2-model exam batches concurrently and recovers cleanly from transient HTTP 429 burst", async (t) => {
  initDb();
  resetPacers();
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });
  const uniq = randomUUID().slice(0, 8);

  await withEnv({
    LLM_API_KEY: "test-gemini",
    LLM_PROVIDER: "gemini",
    LLM_MODEL: "gemini-3.5-flash-lite",
    DEEPSEEK_API_KEY: "test-deepseek",
    DEEPSEEK_MODEL: "deepseek-flash",
    CROSS_CHECK_MODE: "all",
    CROSS_MAX_COST_USD: "0",
    AI_BATCH_SIZE: "6",
    AI_HTTP_MAX_RETRIES: "2",
    AI_CACHE_ENABLED: "0",
    RAG_IN_PIPELINE: "0",
  }, async () => {
    let geminiCalls = 0;
    let deepseekCalls = 0;
    let injected429 = false;

    globalThis.fetch = async (url, init) => {
      const uStr = String(url);
      const b = JSON.parse(init.body);
      if (uStr.includes("generativelanguage")) {
        geminiCalls++;
        if (!injected429) {
          injected429 = true;
          return { status: 429, ok: false, headers: { get: (k) => (k.toLowerCase() === "retry-after" ? "0" : null) }, json: async () => ({}) };
        }
        const user = b.contents?.[0]?.parts?.[0]?.text || "";
        const ids = [...user.matchAll(/=== \[id: ([^\]]+)\] ===/g)].map((m) => m[1]);
        const items = ids.map((id) => ({ id, isQuestion: true, status: "solved", answer: "A", reasoningSummary: "Gemini chọn A", verificationMethod: "model-reasoning", warnings: [] }));
        const payload = ids.length ? { items } : { isQuestion: true, status: "solved", answer: "A", reasoningSummary: "Gemini chọn A", verificationMethod: "model-reasoning", warnings: [] };
        return {
          status: 200, ok: true, headers: { get: () => null },
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
            usageMetadata: { promptTokenCount: 220, candidatesTokenCount: 80 },
          }),
        };
      }
      deepseekCalls++;
      const user = b.messages?.[1]?.content || "";
      const ids = [...user.matchAll(/=== \[id: ([^\]]+)\] ===/g)].map((m) => m[1]);
      const items = ids.map((id) => ({ id, isQuestion: true, status: "solved", answer: "A", reasoningSummary: "DeepSeek chọn A", verificationMethod: "model-reasoning", warnings: [] }));
      const payload = ids.length ? { items } : { isQuestion: true, status: "solved", answer: "A", reasoningSummary: "DeepSeek chọn A", verificationMethod: "model-reasoning", warnings: [] };
      return {
        status: 200, ok: true, headers: { get: () => null },
        json: async () => ({
          choices: [{ message: { content: JSON.stringify(payload) } }],
          usage: { prompt_tokens: 210, completion_tokens: 75, prompt_cache_hit_tokens: 50 },
        }),
      };
    };

    const questions = Array.from({ length: 12 }, (_, i) => ({
      content: `Câu Deep ${uniq} số ${i + 1}: Khẳng định nào sau đây đúng?`,
      opt_a: "Đáp án đúng A", opt_b: "Sai B", opt_c: "Sai C", opt_d: "Sai D",
      expected_answer: "A",
      question_kind: "mcq",
    }));

    const cRes = fakeRes();
    createCheck({ body: { title: "BenchDeep", subject: "Tin học", grade: "10", questions, check_level: "deep" } }, cRes, (e) => { throw e; });
    t.after(() => cleanup(cRes.body.check_id));

    const rRes = fakeRes();
    await runCheck({ params: { id: cRes.body.check_id }, body: {} }, rRes, (e) => { throw e; });

    assert.equal(rRes.body.ai.mode, "cross-check");
    assert.equal(rRes.body.ai.stopped, false, "Transient 429 must recover via retry without stopping the exam");
    assert.equal(rRes.body.ai.cross_checked, 12);
    assert.ok(geminiCalls <= 4, `12 questions batched (6/call) + 1 retry for 429 must be <=4 Gemini calls, got ${geminiCalls}`);
    assert.ok(deepseekCalls <= 2, `12 questions batched (6/call) must be <=2 DeepSeek calls, got ${deepseekCalls}`);
    assert.ok(rRes.body.usage.rateLimited >= 1, "Telemetry must record recovered 429");
  });
});

test("E2E 3: AGENTS.md 3-step SGK wording trap ('qua Internet' vs 'qua mạng') is still caught under batched Standard & Deep modes", async (t) => {
  initDb();
  resetPacers();
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  const uniqSubj = "Tin học";
  const uniqSeries = `KNTT-SGK-TRAP-${randomUUID().slice(0, 6)}`;
  let bookId = null;

  await withEnv({
    EMBED_PROVIDER: "hash",
    RAG_IN_PIPELINE: "1",
    RAG_MIN_SCORE: "0.05",
    RAG_MIN_TOP_SCORE: "0.05",
    LLM_API_KEY: "test-gemini",
    LLM_PROVIDER: "gemini",
    DEEPSEEK_API_KEY: "test-deepseek",
    CROSS_CHECK_MODE: "all",
    CROSS_MAX_COST_USD: "0",
    AI_BATCH_SIZE: "6",
    AI_CACHE_ENABLED: "0",
  }, async () => {
    const sgkText = `Bài 9: Mạng máy tính và Internet (trang 44, mã ${uniqSeries}). IoT là việc liên kết các thiết bị thông minh qua mạng để thu thập và xử lý dữ liệu tự động mà không nhất thiết có sự tương tác trực tiếp của con người. Câu hỏi thảo luận: Có nhất thiết chỉ nối qua Internet không? Không, các thiết bị IoT có thể kết nối qua mạng cục bộ LAN, Bluetooth hoặc mạng nội bộ.`;
    const ing = await ingestTextbook({
      buffer: Buffer.from(sgkText, "utf8"),
      originalName: `tin10-${uniqSeries}.txt`,
      mimetype: "text/plain",
      meta: {
        title: "SGK Tin học 10",
        subject: uniqSubj,
        grade: "10",
        bookSeries: uniqSeries,
      },
    });
    bookId = ing.textbook?.id || null;
    t.after(() => {
      if (bookId) {
        db.prepare("DELETE FROM chunks WHERE textbook_id=?").run(bookId);
        db.prepare("DELETE FROM textbooks WHERE id=?").run(bookId);
      }
    });

    globalThis.fetch = async (url, init) => {
      const uStr = String(url);
      const b = JSON.parse(init.body);
      if (uStr.includes("generativelanguage")) {
        const sys = b.system_instruction?.parts?.[0]?.text || "";
        const user = b.contents?.[0]?.parts?.[0]?.text || "";
        if (sys.includes("phản biện đáp án")) {
          // counterArgue (Standard)
          assert.match(user, /<references>/, "SGK citations must reach counterArgue");
          return {
            status: 200, ok: true, headers: { get: () => null },
            json: async () => ({
              candidates: [{ content: { parts: [{ text: JSON.stringify({
                category: "thuat_ngu_khong_chuan_sgk",
                evidence: "Tầng 1 (Công nghệ): Đúng về mặt công nghệ thực tế nhưng KHÔNG CHUẨN theo câu chữ SGK. Tầng 2 (SGK): SGK Tin học 10 Bài 9 tr.44 ghi 'qua mạng' chứ không chỉ 'qua Internet' [Nguồn 1].",
                suggested_answer: "",
                fix_suggestion: "Sửa 'qua Internet' thành 'qua mạng' theo nguyên văn SGK.",
                severity: "review",
                confidence: "cao",
                isQuestion: true,
              }) }] } }],
              usageMetadata: { promptTokenCount: 150, candidatesTokenCount: 60 },
            }),
          };
        }
        const ids = [...user.matchAll(/=== \[id: ([^\]]+)\] ===/g)].map((m) => m[1]);
        const isDeep = sys.includes("NHIỆM VỤ DUY NHẤT");
        const mk = (id) => isDeep
          ? { id, isQuestion: true, status: "solved", answer: "A", reasoningSummary: "Chọn A", verificationMethod: "reference", warnings: [] }
          : { id, answer: "A", steps: "Chọn A", confidence: "cao", isQuestion: true };
        const payload = ids.length ? { items: ids.map(mk) } : mk("single");
        return {
          status: 200, ok: true, headers: { get: () => null },
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
            usageMetadata: { promptTokenCount: 150, candidatesTokenCount: 40 },
          }),
        };
      }
      // DeepSeek (secondary solver OR adjudicator)
      const sys = b.messages?.[0]?.content || "";
      const user = b.messages?.[1]?.content || "";
      if (sys.includes("trọng tài")) {
        assert.match(user, /<references>/, "SGK citations must reach adjudicator");
        return {
          status: 200, ok: true, headers: { get: () => null },
          json: async () => ({
            choices: [{ message: { content: JSON.stringify({
              verdict: "alternative_correct",
              suggested_answer: "",
              evidence_vi: "Đúng về mặt công nghệ thực tế nhưng KHÔNG CHUẨN theo câu chữ SGK: SGK Bài 9 ghi 'qua mạng' thay vì 'qua Internet' [Nguồn 1].",
              citation: "[Nguồn 1]",
            }) } }],
            usage: { prompt_tokens: 180, completion_tokens: 55, prompt_cache_hit_tokens: 0 },
          }),
        };
      }
      const ids = [...user.matchAll(/=== \[id: ([^\]]+)\] ===/g)].map((m) => m[1]);
      const mk = (id) => ({ id, isQuestion: true, status: "solved", answer: "A", reasoningSummary: "Chọn A", verificationMethod: "reference", warnings: [] });
      const payload = ids.length ? { items: ids.map(mk) } : mk("single");
      return {
        status: 200, ok: true, headers: { get: () => null },
        json: async () => ({
          choices: [{ message: { content: JSON.stringify(payload) } }],
          usage: { prompt_tokens: 140, completion_tokens: 35, prompt_cache_hit_tokens: 0 },
        }),
      };
    };

    const qs = [
      {
        content: "IoT là việc liên kết các thiết bị thông minh qua Internet để thu thập và xử lý dữ liệu tự động?",
        opt_a: "Đúng theo định nghĩa IoT", opt_b: "Sai hoàn toàn", opt_c: "Chỉ dùng cho máy in", opt_d: "Chỉ dùng ở văn phòng",
        expected_answer: "A",
        question_kind: "mcq",
      },
      {
        content: "Trong bài học IoT, thiết bị thông minh có thể kết nối qua mạng cục bộ LAN hay không?",
        opt_a: "Có thể kết nối qua mạng cục bộ", opt_b: "Không bao giờ", opt_c: "Chỉ qua vệ tinh", opt_d: "Chỉ qua cáp đồng trục",
        expected_answer: "A",
        question_kind: "mcq",
      },
    ];

    // Standard batched
    const cStd = fakeRes();
    createCheck({ body: { title: "SGK-Std", subject: uniqSubj, grade: "10", book_series: uniqSeries, questions: qs, check_level: "standard" } }, cStd, (e) => { throw e; });
    t.after(() => cleanup(cStd.body.check_id));
    await runCheck({ params: { id: cStd.body.check_id }, body: {} }, fakeRes(), (e) => { throw e; });
    const outStd = fakeRes();
    getResults({ params: { id: cStd.body.check_id } }, outStd, (e) => { throw e; });
    assert.ok(outStd.body.questions[0].findings.some((f) => f.category === "thuat_ngu_khong_chuan_sgk" && f.severity === "review"), "Batched Standard must catch SGK trap");

    // Deep batched
    const cDeep = fakeRes();
    createCheck({ body: { title: "SGK-Deep", subject: uniqSubj, grade: "10", book_series: uniqSeries, questions: qs, check_level: "deep" } }, cDeep, (e) => { throw e; });
    t.after(() => cleanup(cDeep.body.check_id));
    await runCheck({ params: { id: cDeep.body.check_id }, body: {} }, fakeRes(), (e) => { throw e; });
    const outDeep = fakeRes();
    getResults({ params: { id: cDeep.body.check_id } }, outDeep, (e) => { throw e; });
    assert.equal(outDeep.body.questions[0].ai_cross_check.verdict, "sgk_mismatch");
    assert.ok(outDeep.body.questions[0].findings.some((f) => f.category === "thuat_ngu_khong_chuan_sgk" && f.severity === "review"), "Batched Deep must catch SGK trap");
  });
});

test("E2E 4: Mixed GDPT 2018 (mcq + true_false + short_answer + essay) keeps kinds separated in batched Deep mode", async (t) => {
  initDb();
  resetPacers();
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  await withEnv({
    LLM_API_KEY: "test-gemini",
    LLM_PROVIDER: "gemini",
    DEEPSEEK_API_KEY: "test-deepseek",
    CROSS_CHECK_MODE: "all",
    CROSS_MAX_COST_USD: "0",
    AI_BATCH_SIZE: "6",
    AI_CACHE_ENABLED: "0",
    RAG_IN_PIPELINE: "0",
  }, async () => {
    const answerByUser = (user) => {
      if (user.includes("Đúng/Sai")) return "Đ, S, Đ, S";
      if (user.includes("trả lời ngắn")) return "42";
      if (user.includes("Trình bày")) return "Nêu đủ 2 ý chính của giao thức HTTP";
      return "B";
    };
    const makeResp = (isGemini, user) => {
      const ids = [...user.matchAll(/=== \[id: ([^\]]+)\] ===/g)].map((m) => m[1]);
      const blocks = user.split(/=== \[id: [^\]]+\] ===/).slice(1);
      const payload = ids.length
        ? { items: ids.map((id, i) => ({ id, isQuestion: true, status: "solved", answer: answerByUser(blocks[i] || user), reasoningSummary: "r", verificationMethod: "model-reasoning", warnings: [] })) }
        : { isQuestion: true, status: "solved", answer: answerByUser(user), reasoningSummary: "r", verificationMethod: "model-reasoning", warnings: [] };
      return isGemini
        ? { candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }], usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 25 } }
        : { choices: [{ message: { content: JSON.stringify(payload) } }], usage: { prompt_tokens: 80, completion_tokens: 25, prompt_cache_hit_tokens: 0 } };
    };
    globalThis.fetch = async (url, init) => {
      const isGemini = String(url).includes("generativelanguage");
      const b = JSON.parse(init.body);
      const sys = isGemini ? (b.system_instruction?.parts?.[0]?.text || "") : (b.messages?.[0]?.content || "");
      if (sys.includes("trọng tài")) {
        return {
          status: 200, ok: true, headers: { get: () => null },
          json: async () => ({
            choices: [{ message: { content: JSON.stringify({ verdict: "alternative_correct", suggested_answer: "42", evidence_vi: "Kết quả đúng là 42.", citation: "" }) } }],
            usage: { prompt_tokens: 90, completion_tokens: 25 },
          }),
        };
      }
      const user = isGemini ? (b.contents?.[0]?.parts?.[0]?.text || "") : (b.messages?.[1]?.content || "");
      return { status: 200, ok: true, headers: { get: () => null }, json: async () => makeResp(isGemini, user) };
    };

    const questions = [
      { content: "Thiết bị vào?", opt_a: "Loa", opt_b: "Chuột", opt_c: "Màn hình", opt_d: "Máy chiếu", expected_answer: "B", question_kind: "mcq" },
      { content: "Xét tính đúng sai các mệnh đề:", opt_a: "Ý 1", opt_b: "Ý 2", opt_c: "Ý 3", opt_d: "Ý 4", expected_answer: "Đ, S, Đ, S", question_kind: "true_false" },
      { content: "Giá trị nghiệm phương trình là bao nhiêu?", opt_a: "", opt_b: "", opt_c: "", opt_d: "", expected_answer: "99", question_kind: "short_answer" },
      { content: "Trình bày vai trò của giao thức HTTP.", opt_a: "", opt_b: "", opt_c: "", opt_d: "", expected_answer: "", question_kind: "essay" },
    ];

    const cRes = fakeRes();
    createCheck({ body: { title: "Mixed4Kinds", subject: "Tin học", grade: "12", questions, check_level: "deep" } }, cRes, (e) => { throw e; });
    t.after(() => cleanup(cRes.body.check_id));

    await runCheck({ params: { id: cRes.body.check_id }, body: {} }, fakeRes(), (e) => { throw e; });
    const out = fakeRes();
    getResults({ params: { id: cRes.body.check_id } }, out, (e) => { throw e; });
    const [qMcq, qTf, qSa, qEssay] = out.body.questions;
    assert.equal(qMcq.ai_cross_check.verdict, "match");
    assert.equal(qTf.ai_cross_check.verdict, "match");
    assert.equal(qSa.ai_cross_check.verdict, "mismatch", "Wrong short_answer 99 vs 42 must be flagged");
    assert.equal(qEssay.ai_cross_check.verdict, "match");
  });
});
