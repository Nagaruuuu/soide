// Retrieve: lọc metadata (môn/lớp/bộ) NGAY TRONG SQL -> cosine trên tập đã lọc ->
// trên ngưỡng mới trả trích dẫn; không đạt -> { status: "no_reference_found" }.
// Không bao giờ bịa nguồn/trang, không kết luận đúng/sai.
//
// T13: trước đây kéo TOÀN BỘ bảng chunks (kèm embedding) rồi mới filter trong JS.
// Nay lọc bằng WHERE (idx_books_meta) + chỉ đọc `vec` BLOB của dòng khớp, có
// fallback về `embedding` TEXT cho chunk cũ chưa migrate.
import { db } from "../../db/db.js";
import { cosine, cosineBlob, embedTexts, unpackVector } from "./embed.js";
import { normKey } from "./keys.js";

export function ragConfig() {
  return {
    topK: Number(process.env.RAG_TOP_K || 3),
    minScore: Number(process.env.RAG_MIN_SCORE || 0.15),
    // SÀN ĐIỂM TỐI ĐA (T17): ngưỡng minScore không đủ vì hash-embedding cho điểm
    // SÀN ĐIỂM TỐI ĐA — quyết định "không đủ căn cứ -> KHÔNG bịa trích dẫn".
    // Đo thật trên gold-set 43 câu (scripts/gold/eval-rag.mjs, sách tin10.pdf):
    //   câu CÓ trong sách : thấp nhất 0.682, trung vị 0.793
    //   câu NGOÀI sách    : cao nhất 0.655, trung vị 0.577
    // -> hai nhóm tách được quanh 0.67. Chọn 0.70: bịa 0%, hit@1 giữ nguyên 97%.
    // Ngưỡng cũ 0.45 nằm dưới CẢ HAI nhóm nên mọi câu đều được gán nguồn, kể cả
    // câu hỏi ngoài sách -> bịa trích dẫn 100%. Đừng hạ lại nếu chưa đo lại.
    // LƯU Ý: khoảng cách phân tách chỉ 0.027 trên 43 câu — cần gold-set lớn hơn.
    minTopScore: Number(process.env.RAG_MIN_TOP_SCORE || 0.7),
    maxScan: Number(process.env.RAG_MAX_SCAN || 20000),
    maxScanMulti: Number(process.env.RAG_MAX_SCAN_MULTI || 5000),
    inPipeline: String(process.env.RAG_IN_PIPELINE || "1") !== "0",
    timeoutMs: Number(process.env.RAG_TIMEOUT_MS || 3000),
  };
}

// NORMALIZE ở tầng JS rồi so trong SQL: đề so khớp "Vật lý" vs "vat ly" dễ bị sót,
// nên so sánh bằng chuỗi đã lowercase+trim, và bỏ filter nếu người gọi không truyền.
// Lọc theo KHOÁ đã chuẩn hoá (xem keys.js): "Tin học" và "tin_hoc" là một.
// Trước đây so chuỗi thô -> sách "tin_hoc" không khớp đề "Tin học" -> RAG trả 0
// trích dẫn mà không nói lý do, trông như hệ thống hỏng.
function buildFilter({ subject, grade, bookSeries, userId }) {
  const metaClauses = [];
  const params = [];
  const push = (col, val, { allowGeneric = false } = {}) => {
    if (val == null || val === "") return;
    if (allowGeneric) {
      metaClauses.push(`(COALESCE(${col}, '') = ? OR COALESCE(${col}, '') IN ('', 'chung'))`);
    } else {
      metaClauses.push(`COALESCE(${col}, '') = ?`);
    }
    params.push(normKey(val));
  };
  push("t.subject_key", subject);
  push("t.grade_key", grade);
  push("t.book_series_key", bookSeries, { allowGeneric: true });

  const clauses = [];
  if (metaClauses.length) {
    // Bao gồm cả tài liệu quy định chung (subject = 'Chung', VD: CV 7991, CV 3456)
    clauses.push(`((${metaClauses.join(" AND ")}) OR t.subject_key = 'chung')`);
  }
  if (userId) {
    clauses.push("(t.user_id IS NULL OR t.user_id = ?)");
    params.push(String(userId));
  } else {
    clauses.push("t.user_id IS NULL");
  }
  return { where: clauses.length ? ` AND ${clauses.join(" AND ")}` : "", params };
}

// citations: [{ content, title, chapter, page, page_source, score, textbook_id }]
export async function retrieve({ query = "", subject, grade, bookSeries, userId = null, topK, minScore, minTopScore, embedCfg, _rows } = {}) {
  const cfg = {
    ...ragConfig(),
    ...(topK != null ? { topK } : {}),
    ...(minScore != null ? { minScore } : {}),
    ...(minTopScore != null ? { minTopScore } : {}),
  };
  const q = String(query ?? "").trim();
  if (!q) return { status: "no_reference_found", reason: "Câu truy vấn rỗng.", citations: [] };

  const { vectors } = await embedTexts([q], embedCfg);
  const qv = vectors[0];
  if (!qv || !qv.length) {
    return { status: "no_reference_found", reason: "Không lấy được vector câu hỏi.", citations: [] };
  }

  // ---- Pha 1: chấm điểm CHỈ trên vector, KHÔNG kéo cột content ----
  // Cột content là TEXT (hàng trăm byte x 20k dòng) — chỉ cần cho top-K cuối cùng.
  let cand = _rows;
  let truncated = false;
  if (!cand) {
    const scanned = scanVectors({ subject, grade, bookSeries, userId, maxScan: cfg.maxScan });
    cand = scanned.rows;
    truncated = scanned.truncated;
  }
  if (!cand.length) {
    const msg = (subject || grade || bookSeries)
      ? "Không có tài liệu cùng môn/lớp/bộ sách."
      : "Chưa nạp tài liệu nào vào kho SGK.";
    return { status: "no_reference_found", reason: msg, citations: [] };
  }
  const hits = [];
  // Buffer tái dùng cho mọi dòng BLOB: unpackVector() cấp phát mới mỗi dòng thì
  // với 20k chunk sẽ tạo 20k Float32Array và GC gánh nặng (đo thật: chậm hơn JSON).
  let scratch = null;
  for (const r of cand) {
    let score = null;
    if (r.vec) {
      score = cosineBlob(qv, r.vec, scratch);
      scratch = scratch && scratch.length * 4 === r.vec.byteLength ? scratch : new Float32Array(r.vec.byteLength / 4);
    }
    if (score === null && r.embedding) {
      // fallback chunk cũ chưa migrate / JSON hỏng
      let ev = null;
      try {
        const parsed = JSON.parse(r.embedding);
        if (Array.isArray(parsed) && parsed.length) ev = parsed;
      } catch { ev = null; }
      if (ev) score = cosine(qv, ev);
    }
    if (score === null || score < cfg.minScore) continue;
    if (r.subject_key === "chung" && subject && normKey(subject) !== "chung" && score < cfg.minTopScore) continue;
    hits.push({ id: r.id, score, title: r.title, chapter: r.chapter, page: r.page, page_source: r.page_source || "estimated", textbook_id: r.textbook_id, text_source: r.text_source || null });
  }
  if (!hits.length) {
    return { status: "no_reference_found", reason: `Không đoạn nào vượt ngưỡng giống nhau (${cfg.minScore}).`, citations: [], truncated };
  }
  hits.sort((a, b) => b.score - a.score);

  // Sàn điểm tối đa: điểm cao nhất thấp hơn sàn -> không đủ căn cứ, KHÔNG bịa trích dẫn.
  if (hits[0].score < cfg.minTopScore) {
    return { status: "no_reference_found", reason: `Không đoạn nào đủ căn cứ (điểm tối đa ${hits[0].score.toFixed(2)} < ${cfg.minTopScore}).`, citations: [], truncated };
  }

  // ---- Pha 2: lấy nội dung cho đúng top-K, lọc theo id (ít dòng) ----
  const top = hits.slice(0, cfg.topK);
  const wanted = new Set(top.map((h) => h.id));
  const contents = new Map();
  if (!_rows) {
    const byId = db.prepare(
      `SELECT c.id, c.content FROM chunks c WHERE c.id IN (${top.map(() => "?").join(",")})`
    );
    for (const row of byId.all(...top.map((h) => h.id))) contents.set(row.id, row.content);
  } else {
    for (const r of cand) if (wanted.has(r.id)) contents.set(r.id, r.content);
  }
  return {
    status: "found",
    truncated,
    citations: top.map((h) => ({
      // id BẮT BUỘC: dùng để đối chiếu kết quả với gold-set (scripts/gold/eval-rag.mjs)
      // và để debug. Thiếu nó thì mọi phép đo recall đều ra 0%.
      id: h.id,
      content: contents.get(h.id) ?? "",
      title: h.title, chapter: h.chapter, page: h.page,
      page_source: h.page_source,
      // Mang theo để FE/AI hiện cảnh báo "nguồn này đến từ OCR" — không được bỏ,
      // nếu không trích dẫn sách OCR sẽ trông y như trích dẫn bản gốc.
      text_source: h.text_source || null,
      score: Math.round(h.score * 1000) / 1000,
      textbook_id: h.textbook_id,
    })),
  };
}

// Pha 1: quét vector theo khoá sách, KHÔNG đọc cột content.
//
// GHI CHÚ HIỆU NĂNG (đo thật 20k chunks, SQLite 3.53):
//   SQL đọc cột vec .......................... 192ms
//   SQL đọc vec + ORDER BY (c.vec IS NULL) .... 624ms   <- nên tránh!
// `ORDER BY` lên biểu thức khiến SQLite sort toàn bảng, mất index. Thay bằng
// 2 query riêng: ưu tiên `vec IS NOT NULL`, phần chunk cũ chưa migrate thì hỏi riêng.
//
// CẢNH BÁO `truncated`: LIMIT cắt theo thứ tự vật lý nên khi kho SGK lớn hơn
// maxScan, một sách có thể KHÔNG được đọc tới (không phải "không có trích dẫn").
// Vì vậy trả về `truncated` để tầng trên báo cáo trung thực thay vì im lặng.
function scanVectors({ subject, grade, bookSeries, userId = null, maxScan }) {
  const { where, params } = buildFilter({ subject, grade, bookSeries, userId });
  const base = `FROM chunks c JOIN textbooks t ON t.id = c.textbook_id
       WHERE (c.embedding IS NOT NULL OR c.vec IS NOT NULL)${where}`;
  // Query chính: cột BLOB `vec`, KHÔNG kéo embedding TEXT.
  const rows = db.prepare(
    `SELECT c.id, c.chapter, c.page, c.page_source, c.vec, NULL AS embedding, c.textbook_id,
            t.title, t.subject, t.subject_key, t.grade, t.book_series, t.text_source
     ${base}
     AND c.vec IS NOT NULL
     LIMIT ?`
  ).all(...params, maxScan);
  // Chunk cũ chưa migrate (chỉ có embedding TEXT): hỏi riêng, chỉ khi thực sự còn.
  // `missing === 0` là câu hỏi index nhẹ (~38ms với 20k dòng).
  const missing = db.prepare(`SELECT COUNT(*) AS n ${base} AND c.vec IS NULL`).get(...params).n;
  if (missing > 0) {
    const legacy = db.prepare(
      `SELECT c.id, c.chapter, c.page, c.page_source, NULL AS vec, c.embedding, c.textbook_id,
              t.title, t.subject, t.subject_key, t.grade, t.book_series, t.text_source
       ${base}
       AND c.vec IS NULL LIMIT ?`
    ).all(...params, maxScan);
    return { rows: rows.concat(legacy), truncated: rows.length >= maxScan || legacy.length >= maxScan };
  }
  return { rows, truncated: rows.length >= maxScan };
}

export function formatCitations(citations = []) {
  return citations.map((c, i) =>
    `[Nguồn ${i + 1}: ${c.title || "Tài liệu"}${c.chapter ? ` — ${c.chapter}` : ""}${c.page ? ` — tr.${c.page}` : ""}${c.text_source === "ocr" ? " [OCR: có thể sai chính tả, hãy đối chiếu bản gốc]" : ""}]\n${c.content}`
  ).join("\n\n");
}

// ---- T17: retrieve cho N câu trong 1 lần ----
// Vì sao không gọi retrieve() N lần: mỗi lần phải đọc lại vector từ SQLite
// (20k chunks ~ 350ms) và gọi embedding riêng. Với 50 câu là ~17s + 50 lượt gọi.
// Ở đây: đọc vector ĐÚNG MỘT LẦN, rồi chấm điểm mọi câu trong một lượt duyệt,
// và nhét tất cả câu vào 1 lượt embedding (embedTexts tự batch).
// items: [{ key, text }] -> Map<key, { status, reason?, citations[] }>
export async function retrieveMany({ items = [], subject, grade, bookSeries, userId = null, topK, minScore, minTopScore, embedCfg } = {}) {
  const cfg = {
    ...ragConfig(),
    ...(topK != null ? { topK } : {}),
    ...(minScore != null ? { minScore } : {}),
    ...(minTopScore != null ? { minTopScore } : {}),
  };
  const out = new Map();
  const list = items.filter((it) => it && String(it.text ?? "").trim());
  if (!list.length) return out;

  // Quét giới hạn thấp hơn khi nhiều câu: chấm N câu x N chunk là N lần công CPU.
  const many = list.length > 1;
  const maxScan = many ? Math.min(cfg.maxScan, cfg.maxScanMulti) : cfg.maxScan;
  const { rows, truncated } = scanVectors({ subject, grade, bookSeries, userId, maxScan });
  if (!rows.length) {
    const msg = (subject || grade || bookSeries)
      ? "Không có tài liệu cùng môn/lớp/bộ sách."
      : "Chưa nạp tài liệu nào vào kho SGK.";
    for (const it of list) out.set(it.key, { status: "no_reference_found", reason: msg, citations: [], truncated });
    return out;
  }

  const { vectors } = await embedTexts(list.map((it) => String(it.text)), embedCfg);
  const qs = vectors || [];

  // Chuẩn hóa vector chunk về mảng Float32Array 1 lần, tái dùng cho mọi câu.
  const docs = [];
  for (const r of rows) {
    let ev = null;
    if (r.vec) {
      ev = viewVec(r.vec);
    } else if (r.embedding) {
      try {
        const p = JSON.parse(r.embedding);
        if (Array.isArray(p) && p.length) ev = p;
      } catch { ev = null; }
    }
    if (ev) docs.push({ row: r, vec: ev });
  }
  if (!docs.length) {
    for (const it of list) out.set(it.key, { status: "no_reference_found", reason: "Không đọc được vector đoạn nào.", citations: [], truncated });
    return out;
  }

  list.forEach((it, i) => {
    const qv = qs[i];
    if (!qv || !qv.length) {
      out.set(it.key, { status: "no_reference_found", reason: "Không lấy được vector câu hỏi.", citations: [], truncated });
      return;
    }
    const hits = [];
    for (const d of docs) {
      const score = cosine(qv, d.vec);
      if (score < cfg.minScore) continue;
      if (d.row.subject_key === "chung" && subject && normKey(subject) !== "chung" && score < cfg.minTopScore) continue;
      hits.push({
        id: d.row.id, score,
        title: d.row.title, chapter: d.row.chapter, page: d.row.page,
        page_source: d.row.page_source || "estimated",
        textbook_id: d.row.textbook_id,
        text_source: d.row.text_source || null,
      });
    }
    if (!hits.length) {
      out.set(it.key, { status: "no_reference_found", reason: `Không đoạn nào vượt ngưỡng giống nhau (${cfg.minScore}).`, citations: [], truncated });
      return;
    }
    hits.sort((a, b) => b.score - a.score);
    // Sàn điểm tối đa — xem giải thích ở ragConfig().minTopScore.
    if (hits[0].score < cfg.minTopScore) {
      out.set(it.key, {
        status: "no_reference_found",
        reason: `Không đoạn nào đủ căn cứ (điểm tối đa ${hits[0].score.toFixed(2)} < ${cfg.minTopScore}).`,
        citations: [],
        truncated,
      });
      return;
    }
    out.set(it.key, { status: "found", truncated, citations: hits.slice(0, cfg.topK).map((h) => ({
      ...h, score: Math.round(h.score * 1000) / 1000,
    })) });
  });

  // Pha 2: nạp cột content cho đúng các top-K hits (tránh quét content trên 20k dòng)
  const allTopIds = [];
  for (const it of list) {
    const res = out.get(it.key);
    if (res?.status === "found" && res.citations?.length) {
      for (const c of res.citations) {
        if (c.id) allTopIds.push(c.id);
      }
    }
  }
  if (allTopIds.length) {
    const uniqueIds = [...new Set(allTopIds)];
    const contentsMap = new Map();
    const rows = db.prepare(`SELECT id, content FROM chunks WHERE id IN (${uniqueIds.map(() => "?").join(",")})`).all(...uniqueIds);
    for (const r of rows) contentsMap.set(r.id, r.content);
    for (const it of list) {
      const res = out.get(it.key);
      if (res?.status === "found" && res.citations?.length) {
        for (const c of res.citations) {
          c.content = contentsMap.get(c.id) ?? "";
        }
      }
    }
  }

  return out;
}

// viewVec: xem Float32Array trực tiếp trên BLOB khi byteOffset chia hết 4 (không copy);
// khi lệch alignment, cấp phát Float32Array riêng để không bị ghi đè khi giữ nhiều vector trong docs[].
function viewVec(blob) {
  if (!blob || blob.byteLength < 4 || blob.byteLength % 4 !== 0) return null;
  if (blob.buffer && blob.byteOffset % 4 === 0) {
    return new Float32Array(blob.buffer, blob.byteOffset, blob.byteLength / 4);
  }
  const n = blob.byteLength / 4;
  const v = new Float32Array(n);
  new Uint8Array(v.buffer).set(new Uint8Array(blob.buffer, blob.byteOffset, blob.byteLength));
  return v;
}

// Có sách trong kho chưa? (kiểm tra rẻ để không gọi embedding vô ích)
export function hasAnyTextbook(userId = null) {
  if (userId) {
    return !!db.prepare("SELECT 1 FROM textbooks WHERE user_id IS NULL OR user_id=? LIMIT 1").get(String(userId));
  }
  return !!db.prepare("SELECT 1 FROM textbooks WHERE user_id IS NULL LIMIT 1").get();
}
