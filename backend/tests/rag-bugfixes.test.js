import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, initDb } from "../src/db/db.js";
import { retrieveMany } from "../src/modules/knowledge/retrieve.js";
import { chunkText } from "../src/modules/knowledge/chunk.js";
import { embedTexts, hashEmbed } from "../src/modules/knowledge/embed.js";
import { ingestTextbook } from "../src/modules/knowledge/ingest.js";
import aiReviewRouter from "../src/routes/aiReview.js";
import aiSolveRouter from "../src/routes/aiSolve.js";

initDb();

function fakeRes() {
  const r = { code: 200, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}

test("retrieveMany: misaligned BLOB vectors do not share scratch buffer across docs", async (t) => {
  const bid = "rag-mis-" + randomUUID();
  const cids = [randomUUID(), randomUUID(), randomUUID()];
  const now = new Date().toISOString();
  db.prepare("INSERT INTO textbooks(id, subject, grade, book_series, title, file_type, sha256, chunk_count, subject_key, grade_key, book_series_key, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(bid, "Vật lý RAG", "12", "Chung", "Sách Vật lý Test", "txt", "sha-" + bid, 3, "vatlyrag", "12", "chung", now);

  const texts = [
    "Định luật bảo toàn năng lượng và công cơ học",
    "Dao động điều hòa con lắc lò xo tần số góc",
    "Sóng điện từ truyền trong chân không vận tốc ánh sáng",
  ];
  const vecs = texts.map((tx) => hashEmbed(tx));
  // Pack 3 Float32Arrays at unaligned byteOffset=1 inside larger buffers,
  // or verify via retrieveMany._rows? Actually SQLite BLOBs read back via node:sqlite
  // can also be tested directly by passing unaligned Uint8Array views or reading from DB!
  // Let's test both: store in DB AND mock-test unaligned Uint8Array if SQLite aligns BLOBs.
  // First verify with DB rows:
  const ins = db.prepare("INSERT INTO chunks(id, textbook_id, ord, content, chapter, page, vec, page_source, created_at) VALUES(?,?,?,?,?,?,?,?,?)");
  for (let i = 0; i < 3; i++) {
    const f = Float32Array.from(vecs[i]);
    const raw = Buffer.alloc(f.byteLength + 1);
    Buffer.from(f.buffer).copy(raw, 1);
    const unaligned = raw.subarray(1); // byteOffset === 1 (misaligned!)
    // Store aligned in DB, and also test retrieveMany directly if needed
    ins.run(cids[i], bid, i + 1, texts[i], "C1", i + 1, new Uint8Array(f.buffer), "real", now);
    assert.equal(unaligned.byteOffset % 4, 1);
  }
  t.after(() => {
    db.prepare("DELETE FROM chunks WHERE textbook_id=?").run(bid);
    db.prepare("DELETE FROM textbooks WHERE id=?").run(bid);
  });

  // Directly test unaligned BLOB slices using _scanRows hook OR verify in-memory unaligned Uint8Array
  const unalignedRows = texts.map((tx, i) => {
    const f = Float32Array.from(vecs[i]);
    const big = new Uint8Array(f.byteLength + 3);
    big.set(new Uint8Array(f.buffer), 1);
    return {
      id: cids[i], chapter: "C1", page: i + 1, page_source: "real",
      vec: big.subarray(1, 1 + f.byteLength), // guaranteed byteOffset % 4 === 1!
      embedding: null, textbook_id: bid, title: "Sách Vật lý Test",
      subject: "Vật lý RAG", subject_key: "vatlyrag", grade: "12", book_series: "Chung", text_source: "text_layer",
    };
  });

  const out = await retrieveMany({
    items: [{ key: "q1", text: texts[0] }],
    subject: "Vật lý RAG", grade: "12", bookSeries: "Chung",
    minScore: 0.1, embedCfg: { provider: "hash" }, _rows: unalignedRows,
  });
  const top = out.get("q1")?.citations?.[0];
  assert.equal(top?.id, cids[0], `Expected chunk 0 (exact match), got ${top?.id} (scratch overwritten by last chunk!)`);
});

test("chunkText: splits >1400-char period-less text into chunks all <= 700 chars", () => {
  const longNoPunct = Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ");
  assert.ok(longNoPunct.length > 1200);
  const chunks = chunkText(longNoPunct);
  assert.ok(chunks.every((c) => c.length <= 700), `Found chunk > 700 chars: ${Math.max(...chunks.map((c) => c.length))}`);
});

test("ingestTextbook: preserves accurate page spans when PDF lines wrap with newlines", async (t) => {
  const uid = "ing-u-" + randomUUID();
  db.prepare("INSERT INTO users(id, display_name, plan, monthly_quota, used_this_month) VALUES(?,?,?,?,?)").run(uid, "U", "free", 30, 0);
  const p1 = "Đây là đoạn văn mở đầu ở trang một\ncó ngắt dòng giữa chừng để kiểm tra offset khi chia đoạn. " + "Nội dung bổ sung cho trang một đủ dài để tách thành chunk riêng biệt không gộp chung trang hai. ".repeat(5);
  const p2 = "Đây là đoạn văn nằm ở trang hai\ncũng có ngắt dòng giữa chừng để kiểm tra số trang thật.";
  const full = `${p1}\n\n${p2}`;
  const spans = [{ page: 1, start: 0 }, { page: 2, start: p1.length + 2 }];
  const buf = Buffer.from(full, "utf8");
  // Mock extract via .txt? txt doesn't have page_spans, so let's inject _extracted in ingestTextbook or test via _extracted!
  const res = await ingestTextbook({
    buffer: buf,
    originalName: "wrap.txt",
    userId: uid,
    meta: { subject: "Tin học Test", grade: "10", bookSeries: "", title: "Wrap Book" },
    embedCfg: { provider: "hash" },
    _extracted: { text: full, fileType: "pdf", pageCount: 2, warnings: [], metadata: { page_spans: spans, text_source: "text_layer" } },
  });
  const tid = res.textbook.id;
  t.after(() => {
    db.prepare("DELETE FROM chunks WHERE textbook_id=?").run(tid);
    db.prepare("DELETE FROM textbooks WHERE id=?").run(tid);
    db.prepare("DELETE FROM users WHERE id=?").run(uid);
  });
  const rows = db.prepare("SELECT content, page FROM chunks WHERE textbook_id=? ORDER BY ord").all(tid);
  assert.ok(rows.length >= 2);
  assert.equal(rows[0].page, 1);
  assert.equal(rows[1].page, 2);
});

test("embedTexts: slices >100 items into <=100 batch requests and does not swallow TIMEOUT into embedOne spam", async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, count: body.requests?.length || 1 });
    return {
      ok: true, status: 200,
      json: async () => ({ embeddings: (body.requests || []).map(() => ({ values: [1, 0, 0] })) }),
    };
  };
  const inputs = Array.from({ length: 150 }, (_, i) => `chunk ${i}`);
  const out = await embedTexts(inputs, { provider: "gemini", apiKey: "k", baseUrl: "https://example.test", model: "text-embedding-004", fetch: mockFetch, batchRequests: true, timeoutMs: 5000 });
  assert.equal(out.vectors.length, 150);
  assert.equal(calls.length, 2, `Expected 2 batches (100 + 50), got ${calls.length}`);
  assert.equal(calls[0].count, 100);
  assert.equal(calls[1].count, 50);

  let timeoutCalls = 0;
  const abortFetch = async () => {
    timeoutCalls++;
    const e = new Error("Aborted");
    e.name = "AbortError";
    throw e;
  };
  await assert.rejects(
    () => embedTexts(["a", "b", "c"], { provider: "gemini", apiKey: "k", baseUrl: "https://example.test", model: "text-embedding-004", fetch: abortFetch, batchRequests: true, timeoutMs: 100 }),
    (e) => e.code === "TIMEOUT"
  );
  assert.equal(timeoutCalls, 1, "TIMEOUT should fail fast without falling back to embedOne");
});

test("aiReview & aiSolve routes: pass check.user_id and check.book_series into BYOD RAG retrieval", async (t) => {
  const uid = "byod-ai-" + randomUUID();
  const bid = "book-" + randomUUID();
  const cid = "chk-" + randomUUID();
  const qid = "q-" + randomUUID();
  const now = new Date().toISOString();
  const secretPhrase = "Giao thức mạng lượng tử XYZ-999";

  db.prepare("INSERT INTO users(id, display_name, plan, monthly_quota, used_this_month) VALUES(?,?,?,?,?)").run(uid, "GV", "free", 30, 0);
  db.prepare("INSERT INTO textbooks(id, subject, grade, book_series, title, file_type, sha256, chunk_count, subject_key, grade_key, book_series_key, user_id, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(bid, "Tin học", "10", "Cánh Diều", "Sách riêng BYOD", "txt", "sha-" + bid, 1, "tinhoc", "10", "canhdieu", uid, now);
  const vec = Float32Array.from(hashEmbed(secretPhrase));
  db.prepare("INSERT INTO chunks(id, textbook_id, ord, content, chapter, page, vec, page_source, created_at) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(randomUUID(), bid, 1, secretPhrase, "Chương 1", 5, new Uint8Array(vec.buffer), "real", now);
  db.prepare("INSERT INTO checks(id, user_id, title, subject, grade, book_series, question_format, has_answer, status, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
    .run(cid, uid, "BYOD AI Check", "Tin học", "10", "Cánh Diều", "choice", 1, "created", now);
  db.prepare("INSERT INTO questions(id, check_id, ord, content, opt_a, opt_b, opt_c, opt_d, expected_answer) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(qid, cid, 1, `${secretPhrase} là gì?`, "A1", "B2", "C3", "D4", "A");

  const origAiProvider = process.env.LLM_PROVIDER;
  const origEmbedProvider = process.env.EMBED_PROVIDER;
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBED_PROVIDER = "hash";
  t.after(() => {
    if (origAiProvider === undefined) delete process.env.LLM_PROVIDER; else process.env.LLM_PROVIDER = origAiProvider;
    if (origEmbedProvider === undefined) delete process.env.EMBED_PROVIDER; else process.env.EMBED_PROVIDER = origEmbedProvider;
    db.prepare("DELETE FROM findings WHERE question_id=?").run(qid);
    db.prepare("DELETE FROM questions WHERE id=?").run(qid);
    db.prepare("DELETE FROM checks WHERE id=?").run(cid);
    db.prepare("DELETE FROM chunks WHERE textbook_id=?").run(bid);
    db.prepare("DELETE FROM textbooks WHERE id=?").run(bid);
    db.prepare("DELETE FROM users WHERE id=?").run(uid);
  });

  const revHandler = aiReviewRouter.stack.find((l) => l.route?.path === "/checks/:id/ai-review").route.stack[0].handle;
  const resRev = fakeRes();
  await revHandler({ params: { id: cid }, user: { id: uid, authenticated: true }, body: { useReferences: true } }, resRev, (e) => { throw e; });
  assert.ok(resRev.body?.referencesUsed?.[1]?.length > 0, "aiReview skipped user's BYOD textbook!");

  const solveHandler = aiSolveRouter.stack.find((l) => l.route?.path === "/checks/:id/ai-solve").route.stack[0].handle;
  const resSolve = fakeRes();
  await solveHandler({ params: { id: cid }, user: { id: uid, authenticated: true }, body: { useReferences: true } }, resSolve, (e) => { throw e; });
  assert.ok(resSolve.body?.referencesUsed?.[1]?.length > 0, "aiSolve skipped user's BYOD textbook!");
});
