// OCR PDF bằng Tesseract — lớp cứu vã cho PDF hỏng font.
//
// Bối cảnh: nhiều SGK Việt Nam được "in ra PDF" bằng công cụ sai nên không có
// /ToUnicode. Text layer vẫn tồn tại nhưng là mã glyph ngẫu nhiên
// (tin10.pdf: "WKu{QJ EiR" thay vì "CÂU LỆNH RẼ NHÁNH IF").
// Không thư viện nào giải mã được; chỉ đọc từ ẢNH của trang mới khôi phục được.
//
// Lưu ý về chi phí độ chính xác: OCR tiếng Việt có dấu luôn có lỗi
// ("THIẾT" -> "THIÊT", "có" -> "vâ"). Vì vậy kết quả OCR luôn kèm cảnh báo,
// và probe vẫn phải chạy sau OCR để chặn trường hợp xấu hơn.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { extractError } from "./fileTypes.js";
import { fileLimits } from "./limits.js";
import { probeTextQuality } from "./textQuality.js";
import { mapLimit } from "../util/mapLimit.js";

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const TESSDATA_DIR = join(HERE, "..", "..", "..", "vendor", "tessdata_best");

// poppler cài qua winget nằm trong thư mục version động; dò các đường dẫn thường gặp
// thay vì hardcode số version.
const POPPLER_GLOBS = [
  "C:/Program Files/poppler/Library/bin/pdftoppm.exe",
  join(process.env.LOCALAPPDATA ?? "", "Microsoft/WinGet/Packages"),
];
const TESSERACT_CANDIDATES = [
  process.env.TESSERACT_BIN,
  "C:/Program Files/Tesseract-OCR/tesseract.exe",
  "C:/Program Files (x86)/Tesseract-OCR/tesseract.exe",
];

function findTesseract() {
  return TESSERACT_CANDIDATES.find((p) => p && existsSync(p)) ?? null;
}

function findPdftoppm() {
  const direct = process.env.PDFTOPPM_BIN;
  if (direct && existsSync(direct)) return direct;
  const fixed = POPPLER_GLOBS[0];
  if (existsSync(fixed)) return fixed;
  const base = POPPLER_GLOBS[1];
  if (!existsSync(base)) return null;
  // .../Packages/oschwartz10612.Poppler_*/poppler-*/Library/bin/pdftoppm.exe
  // Bắt lỗi TỪNG thư mục: nếu bọc cả vòng lặp, một thư mục không đọc được
  // (đang bị khoá/đang xóa) sẽ nuốt luôn kết quả của các thư mục phía sau
  // và OCR báo thiếu dù poppler vẫn cài đúng.
  for (const pkg of safeReaddir(base)) {
    if (!pkg.toLowerCase().startsWith("oschwartz10612.poppler")) continue;
    for (const ver of safeReaddir(join(base, pkg))) {
      const exe = join(base, pkg, ver, "Library", "bin", "pdftoppm.exe");
      if (existsSync(exe)) return exe;
    }
  }
  return null;
}

// pdftoppm nhiều khi được winget tạo symlink/junction -> đọc có thể lỗi.
function safeReaddir(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function getTessdataDir() {
  return process.env.OCR_TESSDATA_DIR || TESSDATA_DIR;
}

function hasVieTrainedData() {
  return existsSync(join(getTessdataDir(), "vie.traineddata"));
}

export function ocrAvailable() {
  return Boolean(findTesseract() && findPdftoppm() && hasVieTrainedData());
}

// Báo chi tiết từng thành phần: khi OCR không chạy, phải biết THIẾU CÁI GÌ,
// không phải chỉ nhận "false" rồi đoán mò.
export function ocrStatus() {
  const tess = findTesseract();
  const ppm = findPdftoppm();
  const dir = getTessdataDir();
  const data = existsSync(join(dir, "vie.traineddata"));
  return {
    available: Boolean(tess && ppm && data),
    tesseract: tess,
    pdftoppm: ppm,
    tessdata: data ? dir : null,
    missing: [
      !tess && "Tesseract OCR (winget install UB-Mannheim.TesseractOCR)",
      !ppm && "Poppler/pdftoppm (winget install oschwartz10612.Poppler)",
      !data && "vie.traineddata tại backend/vendor/tessdata_best",
    ].filter(Boolean),
  };
}

// ---- Cache OCR theo sha256(file) ----
// Lý do: OCR 170 trang mất ~9 phút CPU. Nạp lại cùng một file (sửa logic chunk,
// chạy lại pipeline, GV thử lại) không được phép trả tiền bằng 9 phút máy mỗi lần.
// Cache gắn với hash NỘI DUNG file nên tự vô hiệu khi file đổi.
const CACHE_VERSION = 2;
const CACHE_DIR = join(HERE, "..", "..", "..", ".cache", "ocr");

async function readCache(key) {
  try {
    return JSON.parse(await readFile(join(CACHE_DIR, `${key}.json`), "utf8"));
  } catch {
    return null;
  }
}

async function writeCache(key, value) {
  try {
    await mkdir(CACHE_DIR, { recursive: true });
    await writeFile(join(CACHE_DIR, `${key}.json`), JSON.stringify(value), "utf8");
  } catch (e) {
    // Cache hỏng không được làm hỏng lần OCR: chỉ ghi log rồi đi tiếp.
    console.error(`[ocr] không ghi được cache: ${e.message}`);
  }
}

/** Tài liệu khi thiếu công cụ — nêu rõ cách cài để GV/ops tự xử lý. */
function ocrMissingError() {
  const miss = [];
  if (!findTesseract()) miss.push("Tesseract OCR (winget install UB-Mannheim.TesseractOCR)");
  if (!findPdftoppm()) miss.push("Poppler/pdftoppm (winget install oschwartz10612.Poppler)");
  if (!hasVieTrainedData()) miss.push("vie.traineddata tại backend/vendor/tessdata_best");
  return extractError(
    "OCR_UNAVAILABLE",
    `Chưa bật được OCR (thiếu: ${miss.join("; ")}). File này không có lớp chữ đọc được.`,
    501,
  );
}

async function run(bin, args, timeoutMs) {
  return execFileAsync(bin, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
}

// Báo tiến độ ra ngoài là việc phụ (ghi DB, cập nhật UI). Lỗi ở đây KHÔNG được
// làm hỏng việc nạp sách đang chạy — nuốt lỗi, chỉ ghi log.
function safeReport(onProgress, payload) {
  if (typeof onProgress !== "function") return;
  try {
    onProgress(payload);
  } catch (e) {
    console.error("[ocr] onProgress lỗi (bỏ qua):", e?.message || e);
  }
}

/**
 * OCR toàn bộ PDF.
 * @returns {{text:string,pageCount:number,warnings:string[],method:string,ocr:{...}}}
 */
export async function ocrPdf(buffer, { maxPages, dpi, concurrency, timeoutMs, minRatio, renderTimeoutMs, onProgress } = {}) {
  const limits = fileLimits();
  const maxP = maxPages ?? limits.maxPages;
  const res = dpi ?? (Number(process.env.OCR_DPI) || 300);
  const conc = concurrency ?? (Number(process.env.OCR_CONCURRENCY) || 4);
  const ms = timeoutMs ?? (Number(process.env.OCR_PAGE_TIMEOUT_MS) || 60000);
  // Mặc định 30 phút cho bước render toàn bộ (170 trang @300dpi ≈ 255s đo thực tế).
  const renderTimeoutMs2 = renderTimeoutMs ?? (Number(process.env.OCR_RENDER_TIMEOUT_MS) || 30 * 60000);
  if (!buffer || buffer.length === 0) {
    throw extractError("EMPTY_FILE", "Tệp rỗng: không có nội dung để trích xuất.", 400);
  }
  if (!ocrAvailable()) throw ocrMissingError();

  const tesseract = findTesseract();
  const pdftoppm = findPdftoppm();
  const tessdataDir = getTessdataDir();
  const effectiveMinRatio = minRatio ?? 0.9;
  const cacheKey = createHash("sha256").update(buffer).digest("hex");
  const cached = await readCache(cacheKey);
  // Cache có PHIÊN BẢN: bản cũ thiếu `spans` (trang thật) thì vô dụng với nhu cầu
  // hiện tại — phải bỏ để tính lại, không được âm thầm trả bản thiếu thông tin.
  if (cached?.text && cached.v === CACHE_VERSION) {
    if (cached.pageCount && cached.pageCount > maxP) {
      throw extractError("TOO_MANY_PAGES", `PDF có ${cached.pageCount} trang, vượt giới hạn ${maxP} trang.`, 413);
    }
    const quality = probeTextQuality(cached.text, { minRatio: effectiveMinRatio });
    const baseWarning =
      "Nội dung được nhận dạng bằng OCR (Tesseract) vì PDF không có lớp chữ đọc được. " +
      "OCR tiếng Việt có dấu có thể sai chính tả ở một số từ — hãy đối chiếu với bản gốc khi trích dẫn.";
    const cachedWarnings = Array.isArray(cached.warnings) && cached.warnings.length
      ? cached.warnings.filter((w) => !String(w).startsWith("OCR xong nhưng chất lượng vẫn thấp:"))
      : [baseWarning];
    if (!quality.ok) {
      cachedWarnings.push(`OCR xong nhưng chất lượng vẫn thấp: ${quality.reasons.join("; ")}`);
    }
    const cachedEmpty = Array.isArray(cached.ocr?.emptyPages) ? cached.ocr.emptyPages : [];
    if (cachedEmpty.length && !cachedWarnings.some((w) => String(w).startsWith("OCR không đọc được "))) {
      cachedWarnings.push(
        `OCR không đọc được ${cachedEmpty.length}/${cached.pageCount} trang (${cachedEmpty.slice(0, 20).join(", ")}${cachedEmpty.length > 20 ? "…" : ""}). ` +
          "Nội dung các trang này KHÔNG có trong kho tri thức — câu hỏi liên quan sẽ không được dẫn nguồn.",
      );
    }
    return {
      text: cached.text,
      pageCount: cached.pageCount,
      pageSpans: cached.spans || null,
      warnings: cachedWarnings,
      method: "ocr",
      ocr: { ...cached.ocr, cached: true, readableRatio: quality.ratio, garbled: quality.garbled },
    };
  }
  const dir = await mkdtemp(join(tmpdir(), "soide-ocr-"));
  const started = Date.now();

  try {
    const pdfPath = join(dir, "in.pdf");
    await writeFile(pdfPath, buffer);
    // Render trước tối đa maxP + 1 trang: tránh PDF hàng trăm/nghìn trang làm tràn /tmp trước khi chặn quá trang.
    safeReport(onProgress, { stage: "Đang chuyển trang thành ảnh (bước này có thể mất vài phút)", progress: 25 });
    const renderLastPage = Math.max(1, maxP + 1);
    await run(
      pdftoppm,
      ["-png", "-r", String(res), "-f", "1", "-l", String(renderLastPage), pdfPath, join(dir, "pg")],
      renderTimeoutMs2,
    );
    const pageNum = (name) => Number(name.replace(/^pg-/, "").replace(/\.png$/, ""));
    const pages = (await readdir(dir)).filter((f) => /^pg-\d+\.png$/.test(f)).sort((a, b) => pageNum(a) - pageNum(b));
    if (pages.length === 0) {
      throw extractError("EXTRACT_FAILED", "Không render được trang nào từ PDF để nhận dạng chữ.", 422);
    }
    if (pages.length > maxP) {
      throw extractError("TOO_MANY_PAGES", `PDF có hơn ${maxP} trang (ít nhất ${pages.length} trang), vượt giới hạn ${maxP} trang.`, 413);
    }

let done = 0;
    const out = await mapLimit(pages, conc, async (name, idx) => {
      const stem = `t-${name.replace(/^pg-/, "").replace(/\.png$/, "")}`;
      const pageNo = Number(name.replace(/^pg-/, "").replace(/\.png$/, ""));
      // Tiến độ theo từng trang: GV nhìn 9 phút "đang xử lý" không biết còn bao lâu,
      // dễ bỏ đi rồi tưởng treo. Biết "đang ở trang 87/170" thì chịu được.
      // Đếm trang ĐÃ BẮT ĐẦU (không phải đã xong): đơn giản, đơn điệu, không cần
      // khoá — JS chạy một luồng, mapLimit chỉ gọi fn khi có slot trống.
      done += 1;
      safeReport(onProgress, {
        stage: `Đang nhận dạng chữ (trang ${pageNo}/${pages.length})`,
        progress: 30 + Math.round((done / pages.length) * 65),
        detail: `${done}/${pages.length} trang`,
      });
      // Retry: tesseract thỉnh thoảng chết tạm thời khi máy chật (nhiều tiến trình
      // song song + pdf.js còn giữ buffer). Một lần chết không được biến thành
      // "mất nội dung sách" — nhưng cũng không lặp vô hạn.
      const maxTries = 2;
      for (let attempt = 1; attempt <= maxTries; attempt++) {
        try {
          await rm(join(dir, `${stem}.txt`), { force: true });
          await run(
            tesseract,
            [join(dir, name), join(dir, stem), "-l", "vie", "--tessdata-dir", tessdataDir, "--psm", "3"],
            ms,
          );
          const txt = await readFile(join(dir, `${stem}.txt`), "utf8").catch(() => "");
          if (txt.trim()) return txt.replace(/\r\n/g, "\n").trim();
          if (attempt === maxTries) break; // trang trắng thật -> không thử lại
        } catch (e) {
          if (attempt === maxTries) {
            console.error(`[ocr] trang ${pageNo} lỗi sau ${maxTries} lần: ${e.message.split("\n")[0]}`);
          }
        }
      }
      // Trang hỏng -> ghi nhận rỗng; phần bị thiếu sẽ được BÁO Ở warnings, không im lặng.
      return "";
    });

    // Số trang THẬT: OCR chạy từng trang nên biết chính xác đoạn text nào của trang nào.
    // Trước đây gộp bằng \n\n rồi estimatePage() suy ra trang từ tỉ lệ ký tự -> luôn
    // sai lệch. Giữ lại danh sách (page, startOffset) để ingest gán trang chính xác.
    // Lưu ý: KHÔNG normalize lại chuỗi đã nối, mọi biến đổi phải xảy ra TRƯỚC khi
    // tính offset — nếu không, mọi span sẽ lệch.
    const pageNos = pages.map((name) => Number(name.replace(/^pg-/, "").replace(/\.png$/, "")));
    const parts = out.map((t, i) => ({
      page: pageNos[i],
      text: String(t ?? "").normalize("NFC").replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(),
    }));
    const spans = [];
    const pieces = [];
    let pos = 0;
    for (const p of parts) {
      if (!p.text) continue; // trang rỗng -> không có nội dung để trích dẫn
      if (pieces.length) {
        pieces.push("\n\n");
        pos += 2;
      }
      spans.push({ page: p.page, start: pos });
      pieces.push(p.text);
      pos += p.text.length;
    }
    const text = pieces.join("");
    safeReport(onProgress, { stage: "Đang kiểm tra chất lượng nội dung", progress: 96 });
    const quality = probeTextQuality(text, { minRatio: effectiveMinRatio });

    const warnings = [
      "Nội dung được nhận dạng bằng OCR (Tesseract) vì PDF không có lớp chữ đọc được. " +
        "OCR tiếng Việt có dấu có thể sai chính tả ở một số từ — hãy đối chiếu với bản gốc khi trích dẫn.",
    ];
    if (!quality.ok) {
      warnings.push(`OCR xong nhưng chất lượng vẫn thấp: ${quality.reasons.join("; ")}`);
    }
    const empty = parts.map((p, i) => (p.text ? -1 : p.page)).filter((n) => n > 0);
    if (empty.length) {
      // Nói rõ phần nào MẤT, không chỉ "đã xong" — GV cần biết chỗ nào không có căn cứ.
      warnings.push(
        `OCR không đọc được ${empty.length}/${pages.length} trang (${empty.slice(0, 20).join(", ")}${empty.length > 20 ? "…" : ""}). ` +
          "Nội dung các trang này KHÔNG có trong kho tri thức — câu hỏi liên quan sẽ không được dẫn nguồn.",
      );
    }

    const ocrMeta = {
      dpi: res,
      pages: pages.length,
      emptyPages: empty,
      concurrency: conc,
      elapsedMs: Date.now() - started,
      readableRatio: quality.ratio,
      garbled: quality.garbled,
      realPageMap: spans.length === pages.length,
    };
    if (text.trim() && empty.length === 0) {
      await writeCache(cacheKey, { v: CACHE_VERSION, text, pageCount: pages.length, spans, warnings, ocr: ocrMeta });
    }

    return {
      text,
      pageCount: pages.length,
      pageSpans: spans,
      warnings,
      method: "ocr",
      ocr: { ...ocrMeta, cached: false },
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
