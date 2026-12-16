// Facade trích xuất file -> JSON thống nhất. Thuần code, không AI, không gửi ra ngoài.
// { text, fileType, pageCount?, warnings[], metadata{} }
import { detectFileType, extractError } from "./fileTypes.js";
import { extractTxt } from "./txtExtractor.js";
import { extractDocx } from "./docxExtractor.js";
import { extractPdf } from "./pdfExtractor.js";
import { extractPptxStub, needsOcr, ocrStub } from "./stubs.js";
import { fileLimits, bookLimits } from "./limits.js";
import { probeTextQuality } from "./textQuality.js";
import { ocrPdf, ocrAvailable } from "./ocrExtractor.js";
import { createHash } from "node:crypto";

const MAX_TEXT_CHARS = 20000; // đề thi: khớp giới hạn exam_text của POST /api/checks

// P0-6: cắt theo ranh câu hỏi / đoạn gần nhất DƯỚI ngưỡng, không cắt giữa câu/đáp án.
export function cutAtBoundary(text, max = MAX_TEXT_CHARS) {
  if (text.length <= max) return { text, cut: false };
  const start = Math.max(0, max - 2500);
  const window = text.slice(start, max);
  const qMarks = [...window.matchAll(/\n\s*(?=(?:Câu|Bài|Question)\s+\d+|[1-9]\d*\.\d+(?:\s|$))/gi)];
  if (qMarks.length) {
    const cutAt = start + qMarks[qMarks.length - 1].index;
    return { text: text.slice(0, cutAt).trimEnd(), cut: true, cutAt };
  }
  // Với đề trắc nghiệm không đánh số (vd C./D. rồi xuống dòng trống sang câu mới), dừng ngay sau phương án kết thúc gần nhất.
  const blanks = [...window.matchAll(/\n[ \t]*\n/g)];
  for (let i = blanks.length - 1; i >= 0; i--) {
    const idx = blanks[i].index;
    const prevStart = i > 0 ? blanks[i - 1].index + blanks[i - 1][0].length : 0;
    const prevBlock = window.slice(prevStart, idx);
    if (/(?:^|\n)[ \t]*[CD][.)][ \t]+\S/.test(prevBlock)) {
      const cutAt = start + idx;
      return { text: text.slice(0, cutAt).trimEnd(), cut: true, cutAt };
    }
  }
  const smallStart = Math.max(0, max - 500);
  const smallWindow = text.slice(smallStart, max);
  const marks = [...smallWindow.matchAll(/([.!?…]\s+|\n\s*\n)/g)];
  const cutAt = marks.length
    ? smallStart + marks[marks.length - 1].index + marks[marks.length - 1][0].length
    : max;
  return { text: text.slice(0, cutAt).trimEnd(), cut: true, cutAt };
}

export function extractLimits() {
  // Giữ tương thích ngược — logic mới dùng fileLimits() từ limits.js.
  return fileLimits();
}

// T14: `profile: "exam" | "book"` chọn bộ giới hạn. Mặc định "exam" (20k ký tự)
// để mọi đường cũ giữ nguyên hành vi; ingest SGK gọi profile "book" (300k).
export async function extractFromBuffer(buffer, { originalName = "", mimetype = "", profile = "exam", limits: limitsOverride, allowOcr = true, onProgress } = {}) {
  const isBook = profile === "book";
  const limits = limitsOverride || (isBook ? bookLimits() : fileLimits());
  const maxChars = isBook ? limits.maxChars : MAX_TEXT_CHARS;
  const { maxBytes, maxPages } = limits;
  if (!buffer || buffer.length === 0) {
    throw extractError("EMPTY_FILE", "Tệp rỗng — không có nội dung để trích xuất.", 400);
  }
  if (buffer.length > maxBytes) {
    throw extractError("FILE_TOO_LARGE", `File vượt giới hạn ${limits.maxMb}MB. Hãy tách nhỏ file.`, 413);
  }
  const detected = detectFileType({ buffer, originalName, mimetype });
  if (detected.fileType === "pptx") await extractPptxStub();
  if (!detected.supported) {
    throw extractError("UNSUPPORTED_TYPE", `Định dạng .${detected.ext || "?"} chưa hỗ trợ (chỉ .docx/.pdf/.txt).`, 415);
  }
  let out;
  if (detected.fileType === "txt") out = extractTxt(buffer);
  else if (detected.fileType === "docx") out = await extractDocx(buffer, { limits, allowOcr });
  else out = await extractPdf(buffer, { maxPages, timeoutMs: limits.extractTimeoutMs });

  let text = String(out.text ?? "");
  const warnings = [...(out.warnings ?? [])];
  let ocrInfo;
  let pageSpans;

  // PDF hỏng font: text layer CÓ chữ nhưng là mã glyph rác (vd tin10.pdf: "WKu{QJ EiR").
  // Trước đây chỉ phát hiện PDF không có chữ; nay đo cả chất lượng chữ.
  // Không đo thì app sẽ nạp rác và trả trích dẫn trông như thật nhưng sai hoàn toàn.
  if (detected.fileType === "pdf") {
    text = text.normalize("NFC");
    const probe = probeTextQuality(text);
    if (probe.garbled) {
      const isEmptyText = text.trim().length === 0;
      if (!allowOcr) {
        throw extractError(
          "OCR_DISABLED_FOR_BYOD",
          isEmptyText
            ? "PDF không có lớp chữ (bản scan). Để tiết kiệm tài nguyên server, vui lòng dùng file .docx, .txt hoặc PDF có sẵn lớp chữ."
            : "PDF là bản scan hoặc lỗi font. Để tiết kiệm tài nguyên server, vui lòng dùng file .docx, .txt hoặc PDF có sẵn lớp chữ.",
          422,
        );
      }
      if (ocrAvailable()) {
        warnings.push(
          isEmptyText
            ? "PDF không có lớp chữ (bản scan) — chuyển sang nhận dạng bằng OCR."
            : `Lớp chữ trong PDF không đọc được (${(probe.ratio * 100).toFixed(0)}% ký tự hợp lệ) — chuyển sang nhận dạng bằng OCR.`,
        );
        const ocr = await ocrPdf(buffer, { maxPages, onProgress });
        text = ocr.text;
        warnings.push(...ocr.warnings);
        ocrInfo = ocr.ocr;
        out.pageCount = ocr.pageCount;
        pageSpans = ocr.pageSpans;
      } else if (needsOcr(text) || probe.likelyFontBroken) {
        await ocrStub();
      } else {
        throw extractError(
          "PDF_TEXT_UNREADABLE",
          isEmptyText
            ? "PDF không có lớp chữ (bản scan) và chưa bật được OCR để khôi phục."
            : `Lớp chữ trong PDF không đọc được (${(probe.ratio * 100).toFixed(0)}% ký tự hợp lệ) và chưa bật được OCR để khôi phục.`,
          422,
        );
      }
    }
  }

  if (!ocrInfo) text = String(text || "").normalize("NFC");
  if (!text.trim()) {
    throw extractError("NO_TEXT_EXTRACTED", "Không trích xuất được chữ nào từ file. File có thể rỗng hoặc là bản scan.", 422);
  }
  // Hash toàn văn TRƯỚC khi cắt — dedup theo nội dung thật, không theo bản cắt.
  const fullHash = createHash("sha256").update(text, "utf8").digest("hex");
  const fullLength = text.length;
  let truncatedAt = null;
  if (text.length > maxChars) {
    // P0-6: cắt theo ranh câu/đoạn, không cắt giữa câu/đáp án
    const cut = cutAtBoundary(text, maxChars);
    text = cut.text;
    truncatedAt = cut.cutAt;
    warnings.push(`Đã cắt ở ~${maxChars.toLocaleString("vi-VN")} ký tự theo ranh câu để vừa khung kiểm tra (phần sau bị bỏ, không suy diễn thêm).`);
  }
  return {
    text,
    fileType: detected.fileType,
    ...(out.pageCount ? { pageCount: out.pageCount } : {}),
    warnings,
    metadata: {
      originalName,
      sizeBytes: buffer.length,
      ...(out.pageCount ? { pageCount: out.pageCount } : {}),
      truncated: truncatedAt !== null,
      ...(truncatedAt !== null ? { truncatedAt, fullLength } : {}),
      fullHash,
      extractedAt: new Date().toISOString(),
      // Gắn cờ nguồn chữ: mọi trích dẫn từ sách OCR phải hiện cảnh báo cho GV.
      // Tên khoá snake_case để khớp cột `textbooks.text_source` — viết camelCase ở đây
      // khiến sách OCR bị ghi nhầm là 'text_layer' và im lặng mất cảnh báo.
      ...(ocrInfo ? { ocr: ocrInfo, text_source: "ocr" } : { text_source: "text_layer" }),
      // Bản đồ trang THẬT do OCR cung cấp ([{page,start}]). Chỉ có khi nguồn là OCR.
      // An toàn với việc cắt: cutAtBoundary() chỉ cắt CUỐI văn bản nên mọi offset tính
      // từ đầu vẫn đúng; span nằm sau điểm cắt sẽ rơi ngoài độ dài và bị bỏ qua khi tra.
      ...(pageSpans ? { page_spans: pageSpans.map((s) => [s.page, s.start]) } : {}),
    },
  };
}
