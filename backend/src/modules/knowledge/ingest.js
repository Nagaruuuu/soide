// Ingest sách: tái dùng extractFromBuffer (không viết lại đọc file) ->
// chunk -> metadata chương/trang -> embed -> SQLite. Chống trùng bằng sha256.
import { randomUUID } from "node:crypto";
import { db } from "../../db/db.js";
import { extractFromBuffer } from "../extract/extract.js";
import { probeTextQuality } from "../extract/textQuality.js";
import { chunkText, sha256norm } from "./chunk.js";
import { detectChapterMarks, chapterAt, estimatePage, bookMeta, chaptersByPage, chapterForPage, parseTocChapters, detectPageOffset } from "./metadata.js";
import { embedTexts, embedConfig, packVector } from "./embed.js";
import { normKey } from "./keys.js";

// Tra trang THẬT theo bản đồ trang của OCR. `page_source` = 'real' -> UI được
// phép hiện trang chắc chắn thay vì "ước lượng". Không có bản đồ -> lùi về
// estimatePage() và gắn 'estimated' (không được bịa số trang).
function pageFromSpans(spans, charOffset) {
  let page = null;
  for (const entry of spans) {
    const n = Array.isArray(entry) ? entry[0] : entry?.page;
    const start = Array.isArray(entry) ? entry[1] : entry?.start;
    if (start == null || start > charOffset) break;
    page = n;
  }
  return page;
}

export async function ingestTextbook({ buffer, originalName = "", mimetype = "", meta = {}, userId = null, allowOcr = true, limits = null, embedCfg, onProgress, _extracted = null } = {}) {
  const cfg = embedCfg || embedConfig();
  // T14: profile "book" — dùng bộ giới hạn riêng cho SGK (BOOK_MAX_CHARS=300k,
  // BOOK_MAX_MB=30, BOOK_MAX_PAGES=400) thay vì giới hạn đề thi 20k/10MB/50trang.
  // Nếu dùng chung, 1 chương 30-60 trang chỉ giữ ~20% nội dung.
  const extracted = _extracted || await extractFromBuffer(buffer, { originalName, mimetype, profile: "book", limits, allowOcr, onProgress });
  // Chặn nạp nội dung không đọc được. RAG tìm trong chữ rác vẫn trả kết quả
  // "trông rất có căn cứ" — GV sẽ tin nhầm. Thà không có trích dẫn còn hơn
  // trích dẫn bịa, nên ở đây ta từ chối thay vì cảnh báo rồi nạp.
  const quality = probeTextQuality(extracted.text);
  if (quality.garbled) {
    const e = new Error(
      `Nội dung sách không đọc được (${(quality.ratio * 100).toFixed(0)}% ký tự hợp lệ): ${quality.reasons.join("; ")}. ` +
        "Sách chưa được nạp để tránh trích dẫn sai.",
    );
    e.code = "TEXTBOOK_UNREADABLE"; e.status = 422; e.retryable = false;
    throw e;
  }
  // Giới hạn pilot: extract cắt ~20k ký tự theo ranh câu. Dedup theo hash TOÀN VĂN
  // (metadata.fullHash) để 2 sách khác nhau mà chung phần đầu không bị trùng oan.
  const rawDigest = extracted.metadata?.fullHash || sha256norm(extracted.text);
  const digest = userId ? `${userId}:${rawDigest}` : rawDigest;
  const dup = db.prepare("SELECT id, title FROM textbooks WHERE sha256=?").get(digest);
  if (dup) {
    const e = new Error(`Tài liệu đã tồn tại: "${dup.title || dup.id}".`);
    e.code = "TEXTBOOK_DUPLICATE"; e.status = 409; e.retryable = false;
    throw e;
  }
  const marks = detectChapterMarks(extracted.text, { pageCount: extracted.pageCount || 0 });
  const spans = extracted.metadata?.page_spans || null;
  // Số trang mục lục là trang IN, còn span là trang PDF. Hiệu chỉnh lệch bằng các mỗc
  // "BÀI N" chắc chắn; nếu các mỗc không thống nhất thì để null và ghi cảnh báo
  // thay vì áp lệch sai cho cả cuốn sách.
  const tocList = parseTocChapters(extracted.text);
  const tocMap = tocList.length >= 3 ? new Map(tocList.map((c) => [c.number, c.page])) : new Map();
  const measured = spans
    ? detectPageOffset({
        text: extracted.text,
        toc: tocMap,
        pageAt: (o) => pageFromSpans(spans, o),
      })
    : null;
  const pageOffset = measured ?? (spans ? Number(process.env.BOOK_PAGE_OFFSET || 1) : 0);
  const chapters = tocList.length >= 3 ? chaptersByPage(extracted.text, pageOffset) : [];
  const chunks = chunkText(extracted.text);
  if (chunks.length > cfg.maxChunks) {
    const e = new Error(`Tài liệu tách ra ${chunks.length} đoạn, vượt giới hạn ${cfg.maxChunks} (EMBED_MAX_CHUNKS). Hãy chia nhỏ file.`);
    e.code = "FILE_TOO_LARGE"; e.status = 413; e.retryable = false;
    throw e;
  }
  const { vectors, costUSD, chars, engine } = await embedTexts(chunks, cfg);
  onProgress?.({ stage: "Đang lưu vào kho tri thức", progress: 99 });
  const info = bookMeta(meta);
  const id = randomUUID();
  const now = new Date().toISOString();
  // gán chương/trang theo vị trí ký tự (ước lượng, null nếu không có pageCount).
  // Chunk chứa mốc chương bên trong (vd tiêu đề sách + nội dung chương 1) thì
  // lấy mốc đó thay vì null ở phần mở đầu.
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let offset = 0;
  const rows = chunks.map((content, i) => {
    let at = extracted.text.indexOf(content.slice(0, 60), offset);
    if (at < 0) {
      const words = content.slice(0, 80).trim().split(/\s+/).filter(Boolean).slice(0, 6);
      if (words.length >= 2) {
        const re = new RegExp(words.map(escapeRe).join("\\s+"), "g");
        re.lastIndex = offset;
        const m = re.exec(extracted.text);
        if (m) at = m.index;
      }
    }
    const pos = at >= 0 ? at : offset;
    offset = Math.min(extracted.text.length, pos + content.length);
    const inner = marks.find((m) => m.charOffset >= pos && m.charOffset < pos + content.length);
    const realPage = spans ? pageFromSpans(spans, pos) : null;
    // Có trang thật -> tra chương theo mục lục (chính xác). Chỉ khi thiếu trang thật
    // mới lùi về mốc ước lượng theo vị trí ký tự.
    const chapterByPage = realPage != null ? chapterForPage(chapters, realPage) : null;
    return {
      content,
      chapter: chapterByPage || (inner ? inner.chapter : chapterAt(pos, marks)),
      page: realPage ?? estimatePage(pos, extracted.text.length, extracted.pageCount || null),
      page_source: realPage != null ? "real" : "estimated",
      embedding: JSON.stringify(vectors[i]),
      vec: packVector(vectors[i]),
    };
  });
  db.exec("BEGIN");
  try {
    db.prepare("INSERT INTO textbooks(id,subject,grade,book_series,title,chapter_info,file_type,sha256,chunk_count,text_source,subject_key,grade_key,book_series_key,user_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(id, info.subject, info.grade, info.book_series, info.title || originalName, marks.length ? `${marks.length} mục` : null, extracted.fileType, digest, rows.length, extracted.metadata?.text_source || "text_layer", normKey(info.subject), normKey(info.grade), normKey(info.book_series), userId || null, now);
    const cins = db.prepare("INSERT INTO chunks(id,textbook_id,ord,content,chapter,page,embedding,vec,page_source,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)");
    rows.forEach((r, i) => cins.run(randomUUID(), id, i + 1, r.content, r.chapter, r.page, r.embedding, r.vec, r.page_source || "estimated", now));
    db.exec("COMMIT");
  } catch (txErr) {
    try { db.exec("ROLLBACK"); } catch {}
    throw txErr;
  }
  return {
    textbook: {
      id, ...info, file_type: extracted.fileType, chunk_count: rows.length,
      text_source: extracted.metadata?.text_source || "text_layer",
    },
    ingested: { chunks: rows.length, engine, chars, costUSD, truncated: !!extracted.metadata?.truncated },
    quality: { readableRatio: quality.ratio, garbled: false },
    warnings: [...(extracted.warnings || []), ...(extracted.metadata?.truncated
      ? [`Phần sách dài hơn BOOK_MAX_CHARS nên bị cắt còn ~${Math.round(100 * extracted.text.length / (extracted.metadata.fullLength || 1))}% — nạp từng chương riêng để không mất nội dung.`]
      : [])],
  };
}
