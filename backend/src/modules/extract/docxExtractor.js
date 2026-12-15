// DOCX: mammoth extractRawText — giữ thứ tự đoạn văn + bảng ở mức text thô.
// Giới hạn đã biết: công thức OMML thành text phẳng, ảnh bị bỏ qua, merge-cell mất cấu trúc.
import mammoth from "mammoth";
import crypto from "node:crypto";
import { extractError } from "./fileTypes.js";
import { guardZipBomb } from "./zipGuard.js";
import { fileLimits } from "./limits.js";
import { extractDocxWithOmml } from "./docxOmml.js";

const _visionCache = new Map();

function createVisionExtractor(maxImages = 8) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  let calls = 0;
  const model = process.env.GEMINI_VISION_MODEL || process.env.GEMINI_MODEL || "gemini-2.5-flash";

  return async (imgBuf, targetPath) => {
    if (!imgBuf || imgBuf.length < 100 || imgBuf.length > 4 * 1024 * 1024) return "";
    const hash = crypto.createHash("sha256").update(imgBuf).digest("hex");
    if (_visionCache.has(hash)) return _visionCache.get(hash);
    if (calls >= maxImages) return "";
    calls++;

    const ext = String(targetPath || "").toLowerCase();
    const mimeType = ext.endsWith(".jpg") || ext.endsWith(".jpeg")
      ? "image/jpeg"
      : ext.endsWith(".webp")
      ? "image/webp"
      : "image/png";

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 8000);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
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
      if (txt) _visionCache.set(hash, txt);
      return txt;
    } catch {
      return "";
    } finally {
      clearTimeout(t);
    }
  };
}

export async function extractDocx(buffer, { timeoutMs } = {}) {
  if (!buffer || buffer.length === 0) {
    throw extractError("EMPTY_FILE", "Tệp rỗng — không có nội dung để trích xuất.", 400);
  }
  const limits = fileLimits();
  const ms = timeoutMs ?? limits.extractTimeoutMs;
  // P0-1: chặn zip-bomb theo central directory TRƯỚC khi mammoth inflate RAM
  guardZipBomb(buffer, limits);
  let timer;
  const run = mammoth.extractRawText({ buffer });
  // P0-4: promise nền phải có catch để không thành unhandledRejection khi timeout thắng
  run.catch(() => {});
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      console.error(`[extract] DOCX timeout sau ${ms}ms (tác vụ nền vẫn chạy, đã tách handler).`);
      reject(extractError("EXTRACT_FAILED", "Trích xuất DOCX quá lâu (timeout). File có thể quá phức tạp.", 500, true));
    }, ms);
  });
  let result;
  try {
    result = await Promise.race([run, timeout]);
  } catch (e) {
    if (e?.code) throw e;
    throw extractError("EXTRACT_FAILED", "Không đọc được file DOCX. File có thể bị hỏng hoặc đặt mật khẩu.", 422);
  } finally {
    clearTimeout(timer);
  }
  let text = String(result?.value ?? "").replace(/\r\n/g, "\n").trim();
  const warnings = [];
  for (const m of result?.messages ?? []) {
    if (m?.message) warnings.push(`DOCX: ${m.message}`);
  }
  // Nếu DOCX có công thức Word Equation (<m:oMath>) hoặc MathType (<w:object>) hoặc ảnh, ưu tiên bộ trích xuất giữ nguyên công thức
  try {
    const visionFn = createVisionExtractor(8);
    const out = await extractDocxWithOmml(buffer, { visionFn });
    if (out) {
      console.log("[extract-docx] stats:", JSON.stringify(out.stats));
    }
    if (out && out.text && out.text.length > 0) {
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
