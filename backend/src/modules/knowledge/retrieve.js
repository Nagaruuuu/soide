// Retrieve: lọc metadata (môn/lớp/bộ) NGAY TRONG SQL -> cosine trên tập đã lọc ->
// trên ngưỡng mới trả trích dẫn; không đạt -> { status: "no_reference_found" }.
// Không bao giờ bịa nguồn/trang, không kết luận đúng/sai.
import { db } from "../../db/db.js";
import { cosine, cosineBlob, embedTexts, embedConfig } from "./embed.js";
import { normKey } from "./keys.js";

export function ragConfig() {
  return {
    topK: Number(process.env.RAG_TOP_K || 3),
    minScore: Number(process.env.RAG_MIN_SCORE || 0.15),
    minTopScore: Number(process.env.RAG_MIN_TOP_SCORE || 0.7),
    maxScan: Number(process.env.RAG_MAX_SCAN || 20000),
    maxScanMulti: Number(process.env.RAG_MAX_SCAN_MULTI || 5000),
    inPipeline: String(process.env.RAG_IN_PIPELINE || "1") !== "0",
    timeoutMs: Number(process.env.RAG_TIMEOUT_MS || 3000),
  };
}

function hasEmbedEngineColumn() {
  try {
    return db.prepare("PRAGMA table_info(textbooks)").all().some((c) => c.name === "embed_engine");
  } catch {
    return false;
  }
}

function engineProviderOf(eng) {
  return String(eng || "").split("/")[0].trim().toLowerCase();
}

function buildMetaClauses({ subject, grade, bookSeries }) {
  const clauses = [];
  const params = [];
  const push = (col, val, { allowGeneric = false } = {}) => {
    if (val == null || val === "") return;
    if (allowGeneric) {
      clauses.push(`(COALESCE(${col}, '') = ? OR COALESCE(${col}, '') IN ('', 'chung'))`);
    } else {
      clauses.push(`COALESCE(${col}, '') = ?`);
    }
    params.push(normKey(val));
  };
  push("t.subject_key", subject);
  push("t.grade_key", grade);
  push("t.book_series_key", bookSeries, { allowGeneric: true });
  return { metaClauses: clauses, metaParams: params };
}

function queryTier(whereExtra, params, limit, hasEngineCol) {
  if (limit <= 0) return { rows: [], truncated: false };
  const engineSel = hasEngineCol ? "t.embed_engine" : "NULL AS embed_engine";
  const base = `FROM chunks c JOIN textbooks t ON t.id = c.textbook_id
       WHERE (c.embedding IS NOT NULL OR c.vec IS NOT NULL)${whereExtra}`;
  const rows = db.prepare(
    `SELECT c.id, c.chapter, c.page, c.page_source, c.vec, NULL AS embedding, c.textbook_id,
            t.title, t.subject, t.subject_key, t.grade, t.book_series, t.text_source, ${engineSel}
     ${base}
     AND c.vec IS NOT NULL
     LIMIT ?`
  ).all(...params, limit);

  let truncated = rows.length >= limit;
  const rem = Math.max(0, limit - rows.length);
  if (rem > 0) {
    const missing = db.prepare(`SELECT COUNT(*) AS n ${base} AND c.vec IS NULL`).get(...params).n;
    if (missing > 0) {
      const legacy = db.prepare(
        `SELECT c.id, c.chapter, c.page, c.page_source, NULL AS vec, c.embedding, c.textbook_id,
                t.title, t.subject, t.subject_key, t.grade, t.book_series, t.text_source, ${engineSel}
         ${base}
         AND c.vec IS NULL LIMIT ?`
      ).all(...params, rem);
      if (legacy.length >= rem) truncated = true;
      return { rows: rows.concat(legacy), truncated };
    }
  }
  return { rows, truncated };
}

// Pha 1: quét vector ưu tiên 3 tầng để tài liệu BYOD của GV không bao giờ bị đói ngân sách quét:
//   Tầng 1: tài liệu BYOD của user (`t.user_id = ?`)
//   Tầng 2: tài liệu dùng chung khớp môn/lớp/bộ (`t.user_id IS NULL`)
//   Tầng 3: tài liệu quy định chung (`t.subject_key = 'chung'`), có trần riêng
function scanVectors({ subject, grade, bookSeries, userId = null, maxScan }) {
  const { metaClauses, metaParams } = buildMetaClauses({ subject, grade, bookSeries });
  const hasMeta = metaClauses.length > 0;
  const subjectIsChung = Boolean(subject && normKey(subject) === "chung");
  const hasEngineCol = hasEmbedEngineColumn();

  const allRows = [];
  const seen = new Set();
  let truncated = false;

  const pushUnique = (res) => {
    if (res.truncated) truncated = true;
    for (const r of res.rows) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      allRows.push(r);
    }
  };

  // Tầng 1: BYOD của user (ưu tiên quét trước)
  if (userId) {
    const metaSql = hasMeta ? ` AND ((${metaClauses.join(" AND ")}) OR t.subject_key = 'chung')` : "";
    const tier1 = queryTier(` AND t.user_id = ?${metaSql}`, [String(userId), ...metaParams], maxScan, hasEngineCol);
    pushUnique(tier1);
  }

  // Tầng 2: Tài liệu dùng chung khớp môn/lớp/bộ (tách riêng 'chung' để không chiếm chỗ môn chính)
  const remAfterByod = Math.max(0, maxScan - allRows.length);
  if (remAfterByod > 0) {
    if (hasMeta && !subjectIsChung) {
      const tier2 = queryTier(
        ` AND t.user_id IS NULL AND (${metaClauses.join(" AND ")}) AND COALESCE(t.subject_key, '') != 'chung'`,
        metaParams,
        remAfterByod,
        hasEngineCol
      );
      pushUnique(tier2);
    } else {
      const metaSql = hasMeta ? ` AND (${metaClauses.join(" AND ")})` : "";
      const tier2 = queryTier(` AND t.user_id IS NULL${metaSql}`, metaParams, remAfterByod, hasEngineCol);
      pushUnique(tier2);
    }
  }

  // Tầng 3: Tài liệu quy định chung ('chung', vd CV 7991) — giới hạn trần để không đè sách môn
  if (hasMeta && !subjectIsChung) {
    const remForChung = Math.max(0, maxScan - allRows.length);
    const chungCap = Math.min(500, Math.max(50, Math.floor(maxScan * 0.2)), remForChung);
    if (chungCap > 0) {
      const tier3 = queryTier(` AND t.user_id IS NULL AND t.subject_key = 'chung'`, [], chungCap, hasEngineCol);
      pushUnique(tier3);
    }
  }

  return { rows: allRows, truncated };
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

  const effEmbed = { ...embedConfig(), ...(embedCfg || {}), useCache: true };
  const activeProvider = String(effEmbed.provider || "hash").toLowerCase();

  // ---- Pha 1: kiểm tra xem có sách khớp môn/lớp/bộ TRƯỚC khi gọi embedding API ----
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

  const { vectors } = await embedTexts([q], effEmbed);
  const qv = vectors[0];
  if (!qv || !qv.length) {
    return { status: "no_reference_found", reason: "Không lấy được vector câu hỏi.", citations: [] };
  }
  const hits = [];
  let scratch = null;
  let warnedMismatch = false;
  for (const r of cand) {
    if (r.embed_engine && engineProviderOf(r.embed_engine) !== activeProvider) {
      if (!warnedMismatch) {
        warnedMismatch = true;
        console.warn(`[rag] bỏ qua chunk lệch vector space: sách dùng "${r.embed_engine}", hiện hành "${activeProvider}"`);
      }
      continue;
    }
    let score = null;
    if (r.vec) {
      if (r.vec.byteLength >= 4 && r.vec.byteLength % 4 === 0) {
        if (!scratch || scratch.length * 4 !== r.vec.byteLength) {
          scratch = new Float32Array(r.vec.byteLength / 4);
        }
        score = cosineBlob(qv, r.vec, scratch);
      }
    }
    if (score === null && r.embedding) {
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

  // ---- Pha 2: lấy nội dung cho đúng top-K, loại bỏ chunk đã bị xóa giữa 2 pha ----
  const top = hits.slice(0, cfg.topK);
  const wanted = new Set(top.map((h) => h.id));
  const contents = new Map();
  if (_rows) {
    for (const r of cand) if (wanted.has(r.id) && r.content !== undefined) contents.set(r.id, r.content);
  }
  const missingIds = top.map((h) => h.id).filter((id) => !contents.has(id));
  if (missingIds.length) {
    const byId = db.prepare(
      `SELECT c.id, c.content FROM chunks c WHERE c.id IN (${missingIds.map(() => "?").join(",")})`
    );
    for (const row of byId.all(...missingIds)) contents.set(row.id, row.content);
  }
  const validTop = top.filter((h) => contents.has(h.id));
  if (!validTop.length) {
    return { status: "no_reference_found", reason: "Đoạn trích dẫn không còn tồn tại trong kho SGK.", citations: [], truncated };
  }
  return {
    status: "found",
    truncated,
    citations: validTop.map((h) => ({
      id: h.id,
      content: contents.get(h.id),
      title: h.title, chapter: h.chapter, page: h.page,
      page_source: h.page_source,
      text_source: h.text_source || null,
      score: Math.round(h.score * 1000) / 1000,
      textbook_id: h.textbook_id,
    })),
  };
}

export function formatCitations(citations = []) {
  return citations.map((c, i) =>
    `[Nguồn ${i + 1}: ${c.title || "Tài liệu"}${c.chapter ? ` — ${c.chapter}` : ""}${c.page ? ` — tr.${c.page}${c.page_source === "real" ? "" : " (ước lượng)"}` : ""}${c.text_source === "ocr" ? " [OCR: có thể sai chính tả, hãy đối chiếu bản gốc]" : ""}]\n${c.content}`
  ).join("\n\n");
}

// ---- T17: retrieve cho N câu trong 1 lần ----
// items: [{ key, text }] -> Map<key, { status, reason?, citations[] }>
export async function retrieveMany({ items = [], subject, grade, bookSeries, userId = null, topK, minScore, minTopScore, embedCfg, _rows } = {}) {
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
  let rows = _rows;
  let truncated = false;
  if (!rows) {
    const scanned = scanVectors({ subject, grade, bookSeries, userId, maxScan });
    rows = scanned.rows;
    truncated = scanned.truncated;
  }
  if (!rows.length) {
    const msg = (subject || grade || bookSeries)
      ? "Không có tài liệu cùng môn/lớp/bộ sách."
      : "Chưa nạp tài liệu nào vào kho SGK.";
    for (const it of list) out.set(it.key, { status: "no_reference_found", reason: msg, citations: [], truncated });
    return out;
  }

  const effEmbed = { ...embedConfig(), ...(embedCfg || {}), useCache: true };
  const activeProvider = String(effEmbed.provider || "hash").toLowerCase();
  const { vectors } = await embedTexts(list.map((it) => String(it.text)), effEmbed);
  const qs = vectors || [];

  // Chuẩn hóa vector chunk về mảng Float32Array 1 lần, tái dùng cho mọi câu.
  const docs = [];
  let warnedMismatch = false;
  for (const r of rows) {
    if (r.embed_engine && engineProviderOf(r.embed_engine) !== activeProvider) {
      if (!warnedMismatch) {
        warnedMismatch = true;
        console.warn(`[rag] bỏ qua chunk lệch vector space: sách dùng "${r.embed_engine}", hiện hành "${activeProvider}"`);
      }
      continue;
    }
    let ev = null;
    if (r.vec) {
      ev = viewVec(r.vec);
    }
    if (!ev && r.embedding) {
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

  // Pha 2: nạp cột content cho đúng các top-K hits; lọc bỏ chunk đã bị xóa giữa Pha 1 và Pha 2.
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
    if (_rows) {
      const idSet = new Set(uniqueIds);
      for (const r of rows) {
        if (idSet.has(r.id) && r.content !== undefined) contentsMap.set(r.id, r.content);
      }
    }
    const missingIds = uniqueIds.filter((id) => !contentsMap.has(id));
    if (missingIds.length) {
      const dbRows = db.prepare(`SELECT id, content FROM chunks WHERE id IN (${missingIds.map(() => "?").join(",")})`).all(...missingIds);
      for (const r of dbRows) contentsMap.set(r.id, r.content);
    }
    for (const it of list) {
      const res = out.get(it.key);
      if (res?.status === "found" && res.citations?.length) {
        const valid = [];
        for (const c of res.citations) {
          if (!contentsMap.has(c.id)) continue;
          c.content = contentsMap.get(c.id);
          valid.push(c);
        }
        if (valid.length) {
          res.citations = valid;
        } else {
          out.set(it.key, { status: "no_reference_found", reason: "Đoạn trích dẫn không còn tồn tại trong kho SGK.", citations: [], truncated });
        }
      }
    }
  }

  return out;
}

// viewVec: xem Float32Array trực tiếp trên BLOB/ArrayBuffer khi byteOffset chia hết 4 (không copy);
// khi lệch alignment, cấp phát Float32Array riêng để không bị ghi đè khi giữ nhiều vector trong docs[].
function viewVec(blob) {
  if (!blob || !blob.byteLength || blob.byteLength < 4 || blob.byteLength % 4 !== 0) return null;
  const buf = blob.buffer ?? blob;
  const off = blob.byteOffset ?? 0;
  if (off % 4 === 0) {
    return new Float32Array(buf, off, blob.byteLength / 4);
  }
  const n = blob.byteLength / 4;
  const v = new Float32Array(n);
  new Uint8Array(v.buffer).set(new Uint8Array(buf, off, blob.byteLength));
  return v;
}

// Có sách trong kho chưa? (kiểm tra rẻ để không gọi embedding vô ích)
export function hasAnyTextbook(userId = null) {
  if (userId) {
    return !!db.prepare("SELECT 1 FROM textbooks WHERE user_id IS NULL OR user_id=? LIMIT 1").get(String(userId));
  }
  return !!db.prepare("SELECT 1 FROM textbooks WHERE user_id IS NULL LIMIT 1").get();
}
