// DOCX: mammoth convertToHtml (không nhúng ảnh base64) + fallback extractRawText.
// Giữ nguyên cấu trúc đoạn văn, bảng biểu, danh sách đánh số tự động Word (<ol> -> A/B/C/D hoặc 1/2/3),
// và nhận diện đáp án được tô đậm (<strong>) hoặc gạch chân (<u>) trong Word.
import mammoth from "mammoth";
import crypto from "node:crypto";
import { extractError } from "./fileTypes.js";
import { guardZipBomb } from "./zipGuard.js";
import { fileLimits } from "./limits.js";
import { extractDocxWithOmml } from "./docxOmml.js";
import { allowServerOcr } from "../../config.js";

const _visionCache = new Map();
const MAX_VISION_CACHE = 200;

function setVisionCache(key, val) {
  if (_visionCache.size >= MAX_VISION_CACHE) {
    const oldest = _visionCache.keys().next().value;
    if (oldest !== undefined) _visionCache.delete(oldest);
  }
  _visionCache.set(key, val);
}

function createVisionExtractor(maxImages = 8, deadlineMs = 0) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  let calls = 0;
  const model = process.env.GEMINI_VISION_MODEL || process.env.GEMINI_MODEL || "gemini-2.5-flash";

  return async (imgBuf, targetPath) => {
    if (!imgBuf || imgBuf.length < 100 || imgBuf.length > 4 * 1024 * 1024) return "";
    const hash = crypto.createHash("sha256").update(imgBuf).digest("hex");
    if (_visionCache.has(hash)) return _visionCache.get(hash);
    if (calls >= maxImages) return "";
    if (deadlineMs && Date.now() >= deadlineMs) return "";
    calls++;

    const ext = String(targetPath || "").toLowerCase();
    const mimeType = ext.endsWith(".jpg") || ext.endsWith(".jpeg")
      ? "image/jpeg"
      : ext.endsWith(".webp")
      ? "image/webp"
      : "image/png";

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const ac = new AbortController();
    const rem = deadlineMs ? Math.max(500, Math.min(8000, deadlineMs - Date.now())) : 8000;
    const t = setTimeout(() => ac.abort(), rem);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        signal: ac.signal,
        body: JSON.stringify({
          contents: [{
            parts: [
              { text: "Đọc chính xác công thức toán học hoặc mô tả thật ngắn gọn (1 câu) nội dung hình vẽ/đồ thị trong ảnh này. Chỉ trả về nội dung đọc được, không giải thích." },
              { inline_data: { mime_type: mimeType, data: imgBuf.toString("base64") } },
            ],
          }],
          generationConfig: { temperature: 0, maxOutputTokens: 200 },
        }),
      });
      if (!res.ok) return "";
      const json = await res.json();
      const txt = String(json?.candidates?.[0]?.content?.parts?.[0]?.text || "").trim();
      if (txt) setVisionCache(hash, txt);
      return txt;
    } catch {
      return "";
    } finally {
      clearTimeout(t);
    }
  };
}

function decodeEntities(s = "") {
  return String(s)
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

function stripTags(html = "") {
  return decodeEntities(String(html).replace(/<[^>]+>/g, "")).replace(/[ \t]+/g, " ").trim();
}

function isWhollyEmphasized(liInnerHtml = "") {
  const cleaned = String(liInnerHtml).replace(/<img[^>]*>/gi, "").trim();
  if (!cleaned) return false;
  // Toàn bộ nội dung nằm trong <strong>...</strong> hoặc <u>...</u>
  const mStrong = cleaned.match(/^(?:<(?:strong|b|u)>)+([\s\S]+?)(?:<\/(?:strong|b|u)>)+$/i);
  if (mStrong && stripTags(mStrong[1]).length > 0) return true;
  return false;
}

function convertOlList(olInner = "") {
  const liMatches = [...olInner.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)];
  if (!liMatches.length) return "";
  const items = liMatches.map((m) => ({
    raw: m[1],
    text: stripTags(m[1]),
    emph: isWhollyEmphasized(m[1]),
  })).filter((it) => it.text.length > 0);
  if (!items.length) return "";

  const alreadyLabeled = items.some((it) => /^(?:[A-Da-d][\.\):]|Câu\s*\d+|Bài\s*\d+|\d+[.)])/i.test(it.text));
  const looksLikeMcChoices = !alreadyLabeled && items.length >= 2 && items.length <= 4
    && !items.some((it) => /A[\.\)]\s+.*B[\.\)]\s+/i.test(it.text));

  if (looksLikeMcChoices) {
    const letters = ["A", "B", "C", "D"];
    const lines = items.map((it, idx) => `${letters[idx]}. ${it.text}`);
    const emphIdxs = items.map((it, idx) => (it.emph ? idx : -1)).filter((i) => i >= 0);
    if (emphIdxs.length === 1) {
      lines.push(`Đáp án: ${letters[emphIdxs[0]]}`);
    }
    return `\n${lines.join("\n")}\n`;
  }

  const lines = items.map((it, idx) => (alreadyLabeled ? it.text : `${idx + 1}. ${it.text}`));
  return `\n${lines.join("\n")}\n`;
}

function convertUlList(ulInner = "") {
  const liMatches = [...ulInner.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)];
  if (!liMatches.length) return "";
  const lines = liMatches
    .map((m) => stripTags(m[1]))
    .filter(Boolean)
    .map((t) => (/^[-•*+]\s/.test(t) ? t : `- ${t}`));
  return lines.length ? `\n${lines.join("\n")}\n` : "";
}

export function docxHtmlToText(html = "") {
  // Dùng token placeholder để text đã decodeEntities (như "5 < a <= 7") KHÔNG bị
  // bước strip tag `.replace(/<[^>]+>/g, "")` ở dưới ăn nhầm thành thẻ HTML!
  const tokens = [];
  const hold = (text) => {
    const id = tokens.length;
    tokens.push(text);
    return `\n\uE000BLK_${id}\uE001\n`;
  };

  let s = String(html || "").replace(/<img[^>]*>/gi, "");

  // 1. Bảng 3-4 ô mà MỖI ô chứa đúng 1 <ol><li>...</li></ol> (Word auto-numbering đặt mỗi phương án 1 ô)
  // -> Chuyển thành A./B./C./D. thay vì bị đánh lại thành "1. ... 1. ... 1. ... 1. ..."
  s = s.replace(/<table[^>]*>([\s\S]*?)<\/table>/gi, (tblFull, tblInner) => {
    const cells = [...tblInner.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)];
    if (cells.length >= 3 && cells.length <= 4) {
      const cellOls = cells.map((c) => {
        const inner = c[1].trim();
        const m = inner.match(/^<ol[^>]*>\s*<li[^>]*>([\s\S]*?)<\/li>\s*<\/ol>$/i);
        return m ? { raw: m[1], text: stripTags(m[1]), emph: isWhollyEmphasized(m[1]) } : null;
      });
      if (cellOls.every(Boolean)) {
        const already = cellOls.some((it) => /^(?:[A-Da-d][\.\):]|Câu\s*\d+|Bài\s*\d+)/i.test(it.text));
        const hasAnyText = cellOls.some((it) => it.text.length > 0);
        if (!already && hasAnyText) {
          const letters = ["A", "B", "C", "D"];
          const lines = cellOls.map((it, idx) => `${letters[idx]}. ${it.text}`.trim());
          const emphIdxs = cellOls.map((it, idx) => (it.emph ? idx : -1)).filter((i) => i >= 0);
          if (emphIdxs.length === 1) lines.push(`Đáp án: ${letters[emphIdxs[0]]}`);
          return hold(lines.join("\n"));
        }
      }
    }
    return tblFull;
  });

  s = s
    .replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, (_, inner) => {
      const converted = convertOlList(inner).trim();
      return converted ? hold(converted) : "";
    })
    .replace(/<ul[^>]*>([\s\S]*?)<\/ul>/gi, (_, inner) => {
      const converted = convertUlList(inner).trim();
      return converted ? hold(converted) : "";
    });

  // 2. Xử lý thẻ lá <p>/<h1-6> TRƯỚC rồi mới tới <td>/<th> (tránh <td> nuốt nhầm thẻ </p> đầu tiên bên trong ô nhiều dòng)
  const paraBlocks = [];
  const extractBlock = (_, inner) => {
    const txt = stripTags(inner);
    if (!txt) return "\n";
    const mOpt = txt.match(/^([A-D])[\.\):]\s+/);
    const hasMarkerEmph = mOpt && /<(?:strong|b|u)[^>]*>\s*[A-D][\.\):]?\s*<\/(?:strong|b|u)>/i.test(inner);
    const emph = Boolean(mOpt && (hasMarkerEmph || isWhollyEmphasized(inner)));
    paraBlocks.push({ txt, opt: mOpt ? mOpt[1] : null, emph });
    return hold(txt);
  };
  s = s
    .replace(/<(?:p|h[1-6])[^>]*>([\s\S]*?)<\/(?:p|h[1-6])>/gi, extractBlock)
    .replace(/<(?:td|th)[^>]*>([\s\S]*?)<\/(?:td|th)>/gi, (m, inner) => {
      // Nếu trong ô chỉ chứa placeholder từ <p> thì giữ nguyên, không push lặp
      if (!inner.replace(/\uE000BLK_\d+\uE001/g, "").replace(/<[^>]+>/g, "").trim()) {
        return inner;
      }
      return extractBlock(m, inner);
    });

  // 3. Dọn các thẻ HTML còn sót lại, decode entities ở lớp ngoài rồi mới phục hồi nhiều vòng placeholder lồng nhau
  let restored = decodeEntities(
    s.replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:tr|div|table|section|article|blockquote)>/gi, "\n")
      .replace(/<[^>]+>/g, "")
  );
  for (let pass = 0; pass < 12 && /\uE000BLK_\d+\uE001/.test(restored); pass++) {
    const next = restored.replace(/\uE000BLK_(\d+)\uE001/g, (_, id) => tokens[Number(id)] ?? "");
    if (next === restored) break;
    restored = next;
  }
  const stripped = restored;

  const plain = stripped
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // Kiểm tra nhóm 4 dòng A/B/C/D liên tiếp trong <p> có đúng 1 dòng được đánh dấu bold/underline (chỉ thêm nếu chưa có Đáp án:)
  const lines = plain.split("\n");
  const out = [];
  let paraCursor = 0;
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    if (/^D[\.\):]\s+/.test(lines[i])) {
      const nonEmptyTail = [];
      for (let j = i; j >= 0 && nonEmptyTail.length < 4; j--) {
        if (lines[j].trim()) nonEmptyTail.unshift(lines[j]);
      }
      if (nonEmptyTail.length === 4 && /^A[\.\):]\s+/.test(nonEmptyTail[0]) && /^B[\.\):]\s+/.test(nonEmptyTail[1]) && /^C[\.\):]\s+/.test(nonEmptyTail[2])) {
        let nextLine = "";
        for (let j = i + 1; j < lines.length; j++) {
          if (lines[j].trim()) { nextLine = lines[j].trim(); break; }
        }
        const hasExplicitAns = /^(?:đáp\s*án|key|answer|[A-D]\s*$)/i.test(nextLine);
        if (!hasExplicitAns) {
          let pIdx = -1;
          for (let k = paraCursor; k + 3 < paraBlocks.length; k++) {
            if (paraBlocks[k].txt === nonEmptyTail[0]
              && paraBlocks[k + 1].txt === nonEmptyTail[1]
              && paraBlocks[k + 2].txt === nonEmptyTail[2]
              && paraBlocks[k + 3].txt === nonEmptyTail[3]) {
              pIdx = k;
              break;
            }
          }
          if (pIdx >= 0) {
            paraCursor = pIdx + 4;
            const grp = paraBlocks.slice(pIdx, pIdx + 4);
            if (grp.map((g) => g.opt).join("") === "ABCD") {
              const emphs = grp.filter((g) => g.emph);
              if (emphs.length === 1) {
                out.push(`Đáp án: ${emphs[0].opt}`);
              }
            }
          }
        }
      }
    }
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export async function extractDocx(buffer, { timeoutMs, limits: customLimits = null, allowOcr = true } = {}) {
  if (!buffer || buffer.length === 0) {
    throw extractError("EMPTY_FILE", "Tệp rỗng — không có nội dung để trích xuất.", 400);
  }
  const limits = customLimits || fileLimits();
  const ms = timeoutMs ?? limits.extractTimeoutMs;
  // P0-1: chặn zip-bomb theo central directory TRƯỚC khi mammoth inflate RAM
  guardZipBomb(buffer, limits);
  const startedAt = Date.now();
  let timer;
  const run = Promise.all([
    mammoth.extractRawText({ buffer }),
    mammoth.convertToHtml(
      { buffer },
      { convertImage: mammoth.images.imgElement(() => ({ src: "" })), styleMap: ["u => u"] }
    ).catch(() => null),
  ]);
  // P0-4: promise nền phải có catch để không thành unhandledRejection khi timeout thắng
  run.catch(() => {});
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      console.error(`[extract] DOCX timeout sau ${ms}ms (tác vụ nền vẫn chạy, đã tách handler).`);
      reject(extractError("EXTRACT_FAILED", "Trích xuất DOCX quá lâu (timeout). File có thể quá phức tạp.", 500, true));
    }, ms);
  });
  let results;
  try {
    results = await Promise.race([run, timeout]);
  } catch (e) {
    if (e?.code) throw e;
    throw extractError("EXTRACT_FAILED", "Không đọc được file DOCX. File có thể bị hỏng hoặc đặt mật khẩu.", 422);
  } finally {
    clearTimeout(timer);
  }
  const [rawRes, htmlRes] = results;
  const rawText = String(rawRes?.value ?? "").replace(/\r\n/g, "\n").trim();
  const htmlText = htmlRes?.value ? docxHtmlToText(htmlRes.value) : "";
  let text = htmlText && htmlText.length >= rawText.length * 0.6 ? htmlText : rawText;
  const warnings = [];
  for (const m of rawRes?.messages ?? []) {
    if (m?.message) warnings.push(`DOCX: ${m.message}`);
  }
  // Chỉ dùng bộ OMML/MathType khi thật sự có công thức toán học (hoặc ảnh mà text mammoth chưa tách được A/B/C/D)
  try {
    const remainingMs = Math.max(2000, ms - (Date.now() - startedAt));
    const visionFn = (allowOcr && allowServerOcr()) ? createVisionExtractor(8, Date.now() + remainingMs) : null;
    const ommlPromise = extractDocxWithOmml(buffer, { visionFn });
    ommlPromise.catch(() => {});
    let ommlTimer;
    const out = await Promise.race([
      ommlPromise,
      new Promise((_, reject) => { ommlTimer = setTimeout(() => reject(new Error("OMML_TIMEOUT")), remainingMs); }),
    ]).finally(() => clearTimeout(ommlTimer));
    if (out) {
      console.log("[extract-docx] stats:", JSON.stringify(out.stats));
    }
    const hasFormula = Boolean(out?.stats?.ommlCount > 0 || out?.stats?.mathtypeDecoded > 0);
    const hasRichHtmlChoices = /(?:^|\n)[A-D]\.\s+\S/m.test(htmlText) || /(?:^|\n)Đáp án:\s*[A-D]/m.test(htmlText);
    if (out && out.text && out.text.length > 0 && (hasFormula || !hasRichHtmlChoices)) {
      text = out.text;
      const notes = [];
      if (out.stats?.mathtypeDecoded > 0) notes.push(`${out.stats.mathtypeDecoded} công thức MathType`);
      if (out.stats?.images > 0) notes.push(`${out.stats.images} hình ảnh`);
      if (notes.length) {
        warnings.push(`Đã trích xuất kèm công thức Toán (${notes.join(", ")}).`);
      } else {
        warnings.push("Đã trích xuất kèm công thức Toán (Word Equation / OMML).");
      }
      return { text, warnings };
    }
  } catch {
    // Fallback an toàn về text của mammoth nếu đọc OMML/MathType gặp lỗi
  }
  // mammoth bỏ ảnh: báo rõ để GV biết
  warnings.push("Ảnh/công thức trong DOCX chỉ trích xuất ở dạng text thô hoặc bị bỏ qua.");
  return { text, warnings };
}
