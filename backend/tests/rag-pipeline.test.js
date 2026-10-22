// T17: RAG trong pipeline — runCheck phải lấy trích dẫn SGK cho cả đề trong
// 1 lượt, ghi vào bảng citations, và trả về cho results/report.
// Dùng embedding `hash` (offline, 0đ) nên test chạy không cần API key.
import test from "node:test";
import assert from "node:assert";
import { randomUUID } from "node:crypto";
import { db, initDb } from "../src/db/db.js";
import { hashEmbed, packVector } from "../src/modules/knowledge/embed.js";
import { retrieveMany, hasAnyTextbook, ragConfig } from "../src/modules/knowledge/retrieve.js";
import { runCheck, getResults, getReport, createCheck, removeCheck } from "../src/routes/checks.js";
import { totalCost } from "../src/modules/quota/quota.js";
import { aggregate, citationLabel } from "../src/modules/aggregator/aggregator.js";
import { normKey } from "../src/modules/knowledge/keys.js";

// Bộ sách RIÊNG cho test này. `node --test` chạy file song song trên cùng DB,
// nên phải tránh trùng môn/lớp/bộ với test khác (vd test perf 20k chunk Toán 10)
// — nếu trùng, các chunk của test khác chiếm hết RAG_MAX_SCAN_MULTI và câu của
// ta "không thấy sách của mình".
const BOOK_SERIES = "Cánh Diều (T17 test)";

// --- helpers ---
function fakeRes() {
  const r = { code: 200, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}

function seedBook(subject = "Tin học", grade = "10", bookSeries = "Kết nối tri thức", chunks = []) {
  const bid = randomUUID();
  const now = new Date().toISOString();
  db.prepare("INSERT INTO textbooks(id,subject,grade,book_series,title,file_type,sha256,chunk_count,subject_key,grade_key,book_series_key,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(bid, subject, grade, bookSeries, `SGK ${subject} ${grade}`, "txt", randomUUID(), chunks.length, normKey(subject), normKey(grade), normKey(bookSeries), now);
  const ins = db.prepare("INSERT INTO chunks(id,textbook_id,ord,content,chapter,page,embedding,vec,page_source,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)");
  chunks.forEach((c, i) => {
    const v = hashEmbed(c.text);
    ins.run(randomUUID(), bid, i + 1, c.text, c.chapter ?? "Chương 1", c.page ?? (i + 3), null, packVector(v), c.page_source ?? "real", now);
  });
  return bid;
}

function seedCheck(subject = "Tin học", grade = "10", questions = []) {
  const cid = randomUUID();
  db.prepare("INSERT INTO checks(id,user_id,title,subject,grade,level_expect,group_kind,has_answer,question_format,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(cid, "demo-teacher", "Đề test RAG", subject, grade, "standard", "N", 1, "choice", "created", new Date().toISOString());
  const ins = db.prepare("INSERT INTO questions(id,check_id,ord,content,opt_a,opt_b,opt_c,opt_d,expected_answer,explanation) VALUES(?,?,?,?,?,?,?,?,?,?)");
  questions.forEach((q, i) => ins.run(randomUUID(), cid, i + 1, q.content, q.opt_a ?? "", q.opt_b ?? "", q.opt_c ?? "", q.opt_d ?? "", q.expected_answer ?? "", q.explanation ?? ""));
  return cid;
}

function cleanup(...ids) {
  for (const cid of ids) {
    db.prepare("DELETE FROM citations WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(cid);
    db.prepare("DELETE FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(cid);
    db.prepare("DELETE FROM questions WHERE check_id=?").run(cid);
    db.prepare("DELETE FROM checks WHERE id=?").run(cid);
  }
}

// ---------- retrieveMany ----------
test("T17: retrieveMany trả citations cho TỪNG câu trong 1 lượt embed", async (t) => {
  initDb();
  const bid = seedBook("Vật lý", "12", BOOK_SERIES, [
    { text: "Định luật II của Newton: lực tổng hợp bằng khối lượng nhân gia tốc", chapter: "Chương 4", page: 88 },
    { text: "Định lý bảo toàn năng lượng cơ trong cơ học chuyển động", chapter: "Chương 4", page: 92 },
  ]);
  t.after(() => { db.prepare("DELETE FROM chunks WHERE textbook_id=?").run(bid); db.prepare("DELETE FROM textbooks WHERE id=?").run(bid); });

  const items = [
    { key: "q1", text: "lực tổng hợp bằng khối lượng nhân gia tốc là định luật nào" },
    { key: "q2", text: "bảo toàn năng lượng cơ học" },
    // Câu KHÔNG liên quan: dùng toàn từ không xuất hiện trong sách.
    // (Lưu ý: hash embedding khớp theo từ láy, nên câu có chứa "toán học cơ học"
    // vẫn được điểm >0 — đây chính là lý do plan §18.1 mục 5 yêu cầu dùng embedding
    // thật ở đường chính (T16), không dùng hash để bán.)
    { key: "q3", text: "xyzzy plugh triệu hồng chiêu bóng đèn xoài" },
  ];
  const res = await retrieveMany({ items, subject: "Vật lý", grade: "12", bookSeries: BOOK_SERIES, minScore: 0.15, embedCfg: { provider: "hash" } });

  assert.ok(res instanceof Map);
  assert.equal(res.size, 3, "mỗi câu phải có 1 mục kết quả");
  assert.equal(res.get("q1").status, "found");
  assert.equal(res.get("q2").status, "found");
  assert.ok(res.get("q1").citations.length <= 3);
  // Không có nguồn -> no_reference_found, KHÔNG bịa trích dẫn
  const q3 = res.get("q3");
  assert.equal(q3.status, "no_reference_found");
  assert.deepEqual(q3.citations, []);
  // mỗi citation phải có page_source để không hứa sai trang
  assert.ok(res.get("q1").citations.every((c) => c.page_source === "real"));
});

test("T17: retrieveMany lọc theo môn — không rò sang sách khác", async (t) => {
  initDb();
  const bid = seedBook("Hóa học", "11", BOOK_SERIES, [{ text: "bảng tuần hoàn các nguyên tố hóa học", chapter: "Chương 1", page: 10 }]);
  t.after(() => { db.prepare("DELETE FROM chunks WHERE textbook_id=?").run(bid); db.prepare("DELETE FROM textbooks WHERE id=?").run(bid); });
  const res = await retrieveMany({
    items: [{ key: "q1", text: "bảng tuần hoàn các nguyên tố" }],
    subject: "Vật lý", grade: "12", bookSeries: BOOK_SERIES, minScore: 0.15, embedCfg: { provider: "hash" },
  });
  assert.equal(res.get("q1").status, "no_reference_found");
});

test("T17: items rỗng -> Map rỗng, không gọi embedding", async () => {
  assert.equal((await retrieveMany({ items: [], subject: "Toán" })).size, 0);
  assert.equal((await retrieveMany({ items: [{ key: "a", text: "   " }] })).size, 0);
});

// ---------- citationLabel / aggregator ----------
test("T17: citationLabel ghi rõ trang thật vs ước lượng", () => {
  assert.equal(citationLabel([]), "");
  assert.equal(citationLabel(null), "");
  assert.equal(
    citationLabel([{ title: "SGK Toán 10", chapter: "Chương 4", page: 88, page_source: "real" }]),
    "SGK Toán 10 — Chương 4 — tr.88"
  );
  assert.match(citationLabel([{ title: "SGK Toán 10", page: 12, page_source: "estimated" }]), /\(ước lượng\)/);
});

test("T17: aggregator chỉ gắn nguồn SGK cho lỗi kiến thức, không cho lỗi hình thức", () => {
  const citations = [{ title: "SGK Lý 10", chapter: "Chương 4", page: 88, page_source: "real" }];
  const q = { content: "?", expected_answer: "A" };
  const solverOut = aggregate(q, { group_kind: "T" }, [], {
    solver: { value: 9.8, matchLetter: "B", steps: "9.8", unavailable: false },
    citations,
  });
  const dp = solverOut.find((f) => f.category === "dap_an_sai");
  assert.ok(dp, "phải có finding dap_an_sai");
  assert.equal(dp.source_reference, "SGK Lý 10 — Chương 4 — tr.88");

  // lỗi hình thức -> KHÔNG gắn nguồn SGK
  const fmt = aggregate(q, { group_kind: "T" }, [{ severity: "blocker", category: "thieu_thanh_phan", evidence: "thiếu D" }], { citations });
  assert.equal(fmt[0].source_reference, undefined);

  // không có citations -> không gắn gì cả (không bịa)
  const none = aggregate(q, { group_kind: "T" }, [], { solver: { value: 9.8, matchLetter: "B", steps: "s", unavailable: false } });
  assert.equal(none.find((f) => f.category === "dap_an_sai").source_reference, undefined);
});

// ---------- lưu bộ sách + xoá đề không để lại dữ liệu mồ côi ----------
test("createCheck lưu book_series; removeCheck xoá citations/findings/decisions_log", () => {
  initDb();
  const res = fakeRes();
  createCheck(
    {
      body: {
        title: "Đề test bộ sách",
        subject: "Tin học",
        grade: "12",
        book_series: "Cánh diều",
        has_answer: false,
        questions: [{ content: "Một byte gồm bao nhiêu bit", opt_a: "4", opt_b: "8", opt_c: "16", opt_d: "32" }],
      },
    },
    res,
    (e) => { throw e; }
  );
  assert.equal(res.code, 200);
  assert.equal(res.body.book_series, "Cánh diều");
  const cid = res.body.check_id;

  const check = db.prepare("SELECT book_series FROM checks WHERE id=?").get(cid);
  assert.equal(check.book_series, "Cánh diều", "book_series phải được lưu để RAG lọc đúng");

  const qid = db.prepare("SELECT id FROM questions WHERE check_id=?").get(cid).id;
  const fid = randomUUID();
  const now = new Date().toISOString();
  db.prepare("INSERT INTO citations(id,question_id,ord,title,content,at) VALUES(?,?,?,?,?,?)")
    .run(randomUUID(), qid, 1, "SGK", "nội dung", now);
  db.prepare("INSERT INTO findings(id,question_id,severity,category,evidence) VALUES(?,?,?,?,?)")
    .run(fid, qid, "review", "test", "evidence");
  db.prepare("INSERT INTO decisions_log(question_id,finding_id,action,at) VALUES(?,?,?,?)")
    .run(qid, fid, "confirmed", now);

  removeCheck({ params: { id: cid } }, fakeRes(), (e) => { throw e; });

  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM questions WHERE check_id=?").get(cid).c, 0);
  for (const table of ["citations", "findings", "decisions_log"]) {
    const n = db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE question_id=?`).get(qid).c;
    assert.equal(n, 0, `${table} phải bị xoá theo đề`);
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM checks WHERE id=?").get(cid).c, 0);
});

// ---------- pipeline end-to-end ----------
test("T17 E2E: runCheck ghi citations + results/report trả nguồn SGK", async (t) => {
  initDb();
  // Dùng lớp 11 để không trùng test khác (Tin học 10 trong knowledge.test.js,
// Toán 10 trong test perf). Kiểm tra cả TIÊU ĐỀ sách để chắc chắn trúng sách
// của test này chứ không phải sách của test chạy song song.
const bid = seedBook("Tin học", "11", BOOK_SERIES, [
    { text: "Dữ liệu trong máy tính được biểu diễn ở dạng nhị phân gồm các chữ số 0 và 1", chapter: "Bài 1", page: 8 },
    { text: "Một byte gồm 8 bit, mỗi bit là đơn vị nhỏ nhất của thông tin", chapter: "Bài 1", page: 9 },
  ]);
  const bookTitle = `SGK Tin học 11`;
  const cid = seedCheck("Tin học", "11", [
    { content: "Dữ liệu trong máy tính được biểu diễn dạng nhị phân gồm những chữ số nào", opt_a: "0 và 1", opt_b: "1 và 2", opt_c: "0 và 9", opt_d: "chữ cái", expected_answer: "A" },
    { content: "Một byte gồm bao nhiêu bit trong hệ nhị phân", opt_a: "4", opt_b: "8", opt_c: "16", opt_d: "32", expected_answer: "B" },
  ]);
  t.after(() => { cleanup(cid); db.prepare("DELETE FROM chunks WHERE textbook_id=?").run(bid); db.prepare("DELETE FROM textbooks WHERE id=?").run(bid); });

  assert.equal(hasAnyTextbook(), true, "kho SGK phải có sách để test RAG bật");
  assert.equal(ragConfig().inPipeline, true, "RAG phải bật mặc định (RAG_IN_PIPELINE=1)");

  const res = fakeRes();
  await runCheck({ params: { id: cid }, body: {} }, res, (e) => { throw e; });
  assert.equal(res.code, 200);
  assert.equal(res.body.status, "done");

  // citations đã lưu trong DB
  const cits = db.prepare("SELECT * FROM citations WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").all(cid);
  assert.ok(cits.length > 0, "runCheck phải ghi trích dẫn SGK cho câu");
  assert.ok(cits.every((c) => c.title && c.page_source));
  assert.ok(cits.every((c) => c.title === bookTitle), `phải trúng sách của test này, thấy: ${[...new Set(cits.map((c) => c.title))].join(", ")}`);

  // results trả citations theo câu
  const rres = fakeRes();
  getResults({ params: { id: cid } }, rres, (e) => { throw e; });
  const withCites = rres.body.questions.filter((q) => q.citations.length > 0);
  assert.ok(withCites.length > 0, "results phải trả citations[] cho câu");
  assert.equal(rres.body.rag_enabled, true);

  // report trả citations + thống kê RAG
  const rep = fakeRes();
  getReport({ params: { id: cid } }, rep, (e) => { throw e; });
  assert.ok(Array.isArray(rep.body.citations) && rep.body.citations.length > 0);
  assert.equal(rep.body.rag.enabled, true);
  assert.equal(rep.body.rag.questions_with_source, withCites.length);
  assert.ok(rep.body.rag.questions_with_source <= 2);
});

test("T17 E2E: kho SGK rỗng -> pipeline vẫn chạy, KHÔNG ghi citations, không lỗi", async (t) => {
  initDb();
  // Tạo check nhưng KHÔNG nạp sách nào cùng môn/lớp
  const cid = seedCheck("Ngữ văn", "12", [
    { content: "Phan Ngọc Tường sinh năm nào", opt_a: "1910", opt_b: "1920", opt_c: "1930", opt_d: "1940", expected_answer: "A" },
  ]);
  t.after(() => cleanup(cid));
  const res = fakeRes();
  await runCheck({ params: { id: cid }, body: {} }, res, (e) => { throw e; });
  assert.equal(res.code, 200, "không có sách vẫn phải chạy được");
  assert.equal(res.body.status, "done");
  const cits = db.prepare("SELECT * FROM citations WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").all(cid);
  assert.equal(cits.length, 0, "không có SGK thì không được bịa trích dẫn");
});

// ---------- LLM thật trong pipeline (adapter + cost thật) ----------
// Dùng `cfg.fetch` giả lập: KHÔNG cần API key, KHÔNG gọi mạng.
test("Adapter E2E: runCheck gọi AI, sinh finding llm-suggest và ghi cost THẬT", async (t) => {
  initDb();
  const keepEnv = { ...process.env };
  // Chế độ "deep" để mọi câu đều được gọi phản biện (không phụ thuộc rule trùng).
  const cid = randomUUID();
  db.prepare("INSERT INTO checks(id,user_id,title,subject,grade,level_expect,group_kind,has_answer,question_format,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(cid, "demo-teacher", "Đề AI", "Tin học", "11", "deep", "N", 1, "choice", "created", new Date().toISOString());
  db.prepare("INSERT INTO questions(id,check_id,ord,content,opt_a,opt_b,opt_c,opt_d,expected_answer,explanation) VALUES(?,?,?,?,?,?,?,?,?,?)")
    .run(randomUUID(), cid, 1, "Một byte gồm bao nhiêu bit", "4", "8", "16", "32", "B", "");
  t.after(() => { cleanup(cid); for (const k of Object.keys(process.env)) if (!(k in keepEnv)) delete process.env[k]; Object.assign(process.env, keepEnv); });

  process.env.LLM_API_KEY = "test-key";
  process.env.LLM_PRICE_IN = "0.1";
  process.env.LLM_PRICE_OUT = "0.4";

  const before = totalCost().calls;
  // provider giả: solver trả B, argue trả finding review
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const isSolve = JSON.parse(init.body).generationConfig.temperature === 0.2 && JSON.parse(init.body).system_instruction.parts[0].text.includes("ra đề");
    const payload = isSolve
      ? { answer: "B", steps: "1 byte = 8 bit", confidence: "cao" }
      : { category: "nghi_dap_an", evidence: "Cần đối chiếu lại", suggested_answer: "B", fix_suggestion: "Giữ nguyên", severity: "review", confidence: "vừa" };
    return {
      status: 200, ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 200 } }),
    };
  };
  try {
    const res = fakeRes();
    await runCheck({ params: { id: cid }, body: {} }, res, (e) => { throw e; });
    assert.equal(res.code, 200);
    // phải có usage THẬT > 0 (trước đây là ước lượng)
    assert.ok(res.body.usage.calls >= 1, "phải có ít nhất 1 lượt gọi AI");
    assert.ok(res.body.usage.inputTokens > 0 && res.body.usage.outputTokens > 0);
    assert.ok(res.body.usage.costUSD > 0, "phải tính được cost khi đã điền LLM_PRICE_IN/OUT");

    // finding AI có mặt
    const rres = fakeRes();
    getResults({ params: { id: cid } }, rres, (e) => { throw e; });
    const f = rres.body.questions[0].findings;
    assert.ok(f.length > 0, "phải có finding");
    assert.ok(f.some((x) => x.verification_method === "llm-suggest"), "phải có finding llm-suggest");

    // cost log đã ghi
    const after = totalCost();
    assert.ok(after.calls >= before + 1, "phải ghi ai_cost_log");
  } finally {
    globalThis.fetch = orig;
  }
});