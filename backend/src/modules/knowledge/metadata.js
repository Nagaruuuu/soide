// Metadata sách: subject/grade/bookSeries/title từ body upload (pilot mặc định
// Tin/10/KNTT); chương/bài tách bằng regex tiêu đề; page để null trừ khi ước
// lượng được — KHÔNG bịa số trang.

const CHAPTER_RE = /^\s*(chương|chuong|bài|bai|§)\s*([IVXLC\d]+)[\s.:)\-–—]*(.*)$/i;

// Số chương hợp lệ. Chỉ "Chương" mới dùng số La Mã (Chương I, II, III);
// "Bài" luôn dùng số Ả Rập. Nếu cho "Bài" nhận La Mã thì OCR đọc nhầm 1 -> L/I
// sẽ sinh ra các mục như "Bài L — py", "Bài V — ...". Đó là lý do có hàm này.
function validNumeral(kind, num) {
  if (/^\d+$/.test(num)) return true;
  const k = String(kind || "").toLowerCase();
  return k.startsWith("chương") || k === "chuong"
    ? /^[IVXLC]+$/i.test(num) && num.length <= 5
    : false;
}

// Làm sạch phần tiêu đề sau dấu "—". OCR hay sinh rác ở tiêu đề đậm ("Bài 2 — Ễ3",
// "Bài L — py") và dấu chấm lửng của mục lục ("Bài 34 — Nghề....eeeese").
// Quy tắc: phải có đủ chữ cái; tỉ lệ chữ cái thấp -> coi như rác, bỏ hẳn phần đuôi.
// Tỉ lệ tính trên PHẦN CÓ NGHĨA (bỏ khoảng trắng và chữ số), không phải cả chuỗi —
// nếu tính cả số thì "Chủ đề số 10" (7 chữ / 12 ký tự = 0.58) bị loại oan.
function cleanChapterTitle(raw) {
  let t = String(raw ?? "").trim().replace(/\.{3,}.*$/, "").trim();
  // Dòng mục lục hay dính dấu chấm ở đầu: "Bài 1.. Thông tin và xử lí..."
  t = t.replace(/^[.\s]+/, "").replace(/[.\s]+$/, "").trim();
  if (t.length < 3) return "";
  const letters = (t.match(/\p{L}/gu) || []).length;
  if (letters < 3) return "";
  const meaningful = (t.match(/[^\s\d]/gu) || []).length;
  if (meaningful > 0 && letters / meaningful < 0.6) return "";
  return t.slice(0, 80);
}

function cap(s = "") {
  const t = String(s).toLowerCase().replace(/\s+/g, " ").trim();
  if (t === "chuong" || t === "chương") return "Chương";
  if (t === "bai" || t === "bài") return "Bài";
  if (t === "chủ đề" || t === "chu de" || t === "chủ đê" || t === "chu đề") return "Chủ đề";
  if (t === "unit") return "Unit";
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

// Duyệt từng dòng trong `src` nhưng GIỮ NGUYÊN vị trí byte/ký tự thật kể cả khi dùng \r\n.
function iterLinesWithOffsets(src) {
  const lines = [];
  const lineRe = /[^\n]*(?:\n|$)/g;
  let lm;
  while ((lm = lineRe.exec(src)) !== null) {
    if (lm[0] === "" && lm.index >= src.length) break;
    const raw = lm[0].replace(/\r?\n$/, "");
    lines.push({ raw, offset: lm.index });
    if (lm.index + lm[0].length >= src.length) break;
  }
  return lines;
}

// Quét TIÊU ĐỀ theo từng dòng text thô (kể cả khi tiêu đề dính liền thân bài
// chỉ cách 1 xuống dòng — rất thường gặp trong DOCX/PDF trích xuất).
// -> [{ charOffset, chapter }], chapterAt(offset) lấy mục gần nhất phía trước.
export function detectChapterMarks(text = "", { pageCount = 0, preferToc = true } = {}) {
  // Ưu tiên mục lục: tên bài đúng + số trang thật. Regex trên thân bài chỉ là
  // đường dự phòng cho sách không có mục lục (hoặc mục lục OCR quá bẩn).
  if (preferToc) {
    const tocMarks = tocChapterMarks(text, pageCount);
    if (tocMarks.length >= 5) return tocMarks;
  }
  const src = String(text ?? "");
  const marks = [];
  for (const { raw, offset } of iterLinesWithOffsets(src)) {
    const line = raw.trim();
    if (line.length > 0 && line.length < 160) {
      const m = line.match(CHAPTER_RE);
      if (m && validNumeral(m[1], m[2])) {
        const title = cleanChapterTitle(m[3]);
        marks.push({
          charOffset: offset,
          chapter: `${cap(m[1])} ${m[2].toUpperCase()}${title ? ` — ${title}` : ""}`,
        });
      }
    }
  }
  return marks;
}

// ---- Mục lục là nguồn chuẩn cho tên chương ----
// Hỗ trợ Bài / Chương / Chủ đề / Unit; chỉ quét vùng mục lục (đầu/cuối sách) để không
// nhận nhầm dòng trong thân sách; KHÔNG bao giờ phát page: 0.
const TOC_KIND = "(?:b[àa]i|ch(?:ươ|uo)ng|ch[ủu]\\s*đ[ềe]|unit)";
const TOC_RE = new RegExp(`^\\s*(${TOC_KIND})\\s*(\\d{1,2})\\s*[.:\\-–]?\\s*(\\S.*?)\\s*\\.{2,}.*?(\\d{1,3})\\s*$`, "i");
const TOC_NOPAGE_RE = new RegExp(`^\\s*(${TOC_KIND})\\s*(\\d{1,2})\\s*[.:\\-–]?\\s*(\\S.*?)\\s*$`, "i");
const TOC_HEADER_RE = /^\s*(?:mục\s+lục|table\s+of\s+contents|contents)\s*$/gim;

function extractTocWindows(src) {
  const WINDOW = 15000;
  if (src.length <= WINDOW * 2) {
    // Văn bản ngắn: nếu có tiêu đề MỤC LỤC rõ ràng thì lấy vùng quanh nó (nhưng vẫn bảo toàn trường hợp cả chuỗi là mục lục).
    const heads = [...src.matchAll(TOC_HEADER_RE)];
    if (heads.length && src.length > WINDOW) {
      return heads.map((h) => src.slice(h.index, h.index + WINDOW));
    }
    return [src];
  }
  const heads = [...src.matchAll(TOC_HEADER_RE)];
  if (heads.length) {
    return heads.map((h) => src.slice(h.index, h.index + WINDOW));
  }
  // Sách dài không có tiêu đề MỤC LỤC rõ: chỉ quét phần đầu và phần cuối (tránh thân sách ở giữa).
  return [src.slice(0, WINDOW), src.slice(-WINDOW)];
}

/** Đọc mục lục -> [{ kind, number, title, page }], đã nội suy trang cho mục thiếu số trang (không bao giờ trả page=0). */
export function parseTocChapters(text = "") {
  const src = String(text ?? "");
  const windows = extractTocWindows(src);
  const out = [];
  for (const win of windows) {
    const lines = win.replace(/\r\n/g, "\n").split("\n");
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.length > 200) continue;
      const m = line.match(TOC_RE);
      if (m) {
        const title = cleanChapterTitle(m[3].replace(/\.+$/, ""));
        const pg = Number(m[4]);
        if (title) {
          out.push({
            kind: cap(m[1]),
            number: Number(m[2]),
            title,
            page: pg > 0 ? pg : null,
          });
        }
        continue;
      }
      // Dòng mục lục không có số trang ("Bài 4. Hệ nhị phân....ồ.ồcồ") -> ghi số sau.
      const n = line.match(TOC_NOPAGE_RE);
      if (n && /\.{2,}/.test(line)) {
        const title = cleanChapterTitle(n[3].replace(/\.+$/, ""));
        if (title) out.push({ kind: cap(n[1]), number: Number(n[2]), title, page: null });
      }
    }
  }
  // Nội suy trang cho các mục thiếu số, theo mốc lân cận có sẵn (kẹp >= 1, không bao giờ ra 0).
  const known = out.filter((c) => c.page != null && c.page > 0);
  if (known.length < 2) return out;
  for (let i = 0; i < out.length; i++) {
    if (out[i].page != null && out[i].page > 0) continue;
    let loIdx = -1, hiIdx = -1;
    for (let k = i - 1; k >= 0; k--) if (out[k].page != null && out[k].page > 0) { loIdx = k; break; }
    for (let k = i + 1; k < out.length; k++) if (out[k].page != null && out[k].page > 0) { hiIdx = k; break; }
    const lo = loIdx >= 0 ? out[loIdx] : null;
    const hi = hiIdx >= 0 ? out[hiIdx] : null;
    if (lo && hi && hi.page > lo.page) {
      const ratio = (i - loIdx) / (hiIdx - loIdx);
      out[i].page = Math.max(1, Math.round(lo.page + ratio * (hi.page - lo.page)));
    } else if (lo) {
      out[i].page = Math.max(1, lo.page + 1);
    } else if (hi) {
      out[i].page = Math.max(1, hi.page - 1);
    } else {
      out[i].page = null;
    }
  }
  return out;
}

/** Chuẩn hoá để so khớp bỏ dấu (OCR hay đọc "kiểu" thành "kiều"). */
export function foldText(s = "") {
  return String(s)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Dựng mốc chương từ mục lục (giữ đúng offset khi có \r\n).
 */
function bodyAnchors(src, tocByNumber, pageCount, total) {
  const anchors = [];
  for (const { raw, offset } of iterLinesWithOffsets(src)) {
    const line = raw.trim();
    // Chỉ nhận "BÀI 17" đứng một mình: có tên bài hoặc dấu chấm lửng là dòng mục lục.
    const m = line.match(/^(?:b[àa]i|ch(?:ươ|uo)ng|ch[ủu]\s*đ[ềe]|unit)\s+(\d{1,2})$/i);
    if (m && line.length < 16) {
      const n = Number(m[1]);
      const real = tocByNumber.get(n);
      if (real != null) {
        anchors.push({ realPage: real, estPage: Math.floor((offset / total) * pageCount) + 1, n });
      }
    }
  }
  return anchors.sort((a, b) => a.realPage - b.realPage);
}

// Nội suy tuyến tính theo từng đoạn; ngoài hai đầu thì ngoại suy theo cặp gần nhất.
function mapPage(realPage, anchors) {
  if (!anchors.length) return realPage;
  if (anchors.length === 1) return anchors[0].estPage;
  if (realPage <= anchors[0].realPage) {
    const a = anchors[0], b = anchors[1];
    return a.estPage + ((realPage - a.realPage) * (b.estPage - a.estPage)) / (b.realPage - a.realPage || 1);
  }
  const last = anchors[anchors.length - 1];
  if (realPage >= last.realPage) {
    const b = anchors[anchors.length - 2], a = last;
    return a.estPage + ((realPage - a.realPage) * (a.estPage - b.estPage)) / (a.realPage - b.realPage || 1);
  }
  for (let i = 0; i < anchors.length - 1; i++) {
    const a = anchors[i], b = anchors[i + 1];
    if (realPage >= a.realPage && realPage <= b.realPage) {
      return a.estPage + ((realPage - a.realPage) * (b.estPage - a.estPage)) / (b.realPage - a.realPage || 1);
    }
  }
  return realPage;
}

/**
 * Lệch giữa "trang trong PDF" và "trang in trên sách".
 * Hoạt động với cả tài liệu ngắn (<9000 ký tự) lẫn sách dài: tự bỏ qua khối mục lục
 * (dựa trên dòng mục lục có dấu chấm) thay vì cắt cứng 9000 ký tự đầu.
 */
export function detectPageOffset({ text = "", pageAt = () => null, toc = new Map(), minAnchors = 2 } = {}) {
  const deltas = [];
  const src = String(text);
  // Tìm ranh kết thúc của khối mục lục đầu sách (nếu có) để tránh trùng dòng mục lục,
  // nhưng không bao giờ vượt quá nửa đầu văn bản (tránh bỏ sót toàn bộ file ngắn <9000 ký tự).
  let start = 0;
  const frontLimit = Math.min(9000, Math.floor(src.length * 0.5));
  if (frontLimit > 0) {
    const front = src.slice(0, frontLimit);
    let lastTocEnd = 0;
    for (const { raw, offset } of iterLinesWithOffsets(front)) {
      const trimmed = raw.trim();
      if (TOC_RE.test(trimmed) || (TOC_NOPAGE_RE.test(trimmed) && /\.{2,}/.test(trimmed))) {
        lastTocEnd = offset + raw.length;
      }
    }
    start = lastTocEnd;
  }

  const re = /^(?:b[àa]i|ch(?:ươ|uo)ng|ch[ủu]\s*đ[ềe]|unit)\s+([0-9]{1,2})(?![0-9])/gim;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (m.index < start) continue;
    const lineEnd = src.indexOf("\n", m.index);
    const line = src.slice(m.index, lineEnd === -1 ? src.length : lineEnd).trim();
    if (line.length > 16 || /\.{2,}/.test(line)) continue; // dòng có nội dung thêm / mục lục -> bỏ qua
    const printed = toc.get(Number(m[1]));
    const real = pageAt(m.index);
    if (printed != null && real != null) deltas.push(real - printed);
  }
  if (deltas.length < minAnchors) return null;
  const hist = new Map();
  for (const d of deltas) hist.set(d, (hist.get(d) || 0) + 1);
  const [offset, count] = [...hist.entries()].sort((a, b) => b[1] - a[1])[0];
  // Nhiều mốc mà vẫn bất đồng -> không đủ tin cậy, để người gọi tự quyết định.
  return count / deltas.length >= 0.6 ? offset : null;
}

/**
 * Danh sách chương theo TRANG THẬT, đọc từ mục lục.
 */
export function chaptersByPage(text = "", offset = 0) {
  return parseTocChapters(text)
    .filter((c) => c.page > 0)
    .sort((a, b) => a.page - b.page)
    // `offset` = trang PDF - trang in, đưa số trang mục lục sang trang PDF.
    .map((c) => ({ page: c.page + offset, chapter: `${c.kind || "Bài"} ${c.number} — ${c.title}`, printedPage: c.page }));
}

/** Chương chứa trang PDF này. */
export function chapterForPage(list = [], page) {
  if (!list.length || page == null) return null;
  let cur = null;
  for (const c of list) {
    if (c.page <= page) cur = c.chapter;
    else break;
  }
  return cur;
}

export function tocChapterMarks(text = "", pageCount = 0) {
  const src = String(text ?? "");
  const toc = parseTocChapters(src).filter((c) => c.page > 0).sort((a, b) => a.page - b.page);
  if (toc.length < 5) return [];
  const total = src.length;
  if (!pageCount) return [];

  const tocByNumber = new Map(toc.map((c) => [c.number, c.page]));
  const anchors = bodyAnchors(src, tocByNumber, pageCount, total);
  const marks = [];
  for (const c of toc) {
    const estPage = mapPage(c.page, anchors);
    const charOffset = Math.min(
      Math.max(Math.round(((estPage - 1) / pageCount) * total), 0),
      Math.max(total - 1, 0),
    );
    marks.push({ charOffset, chapter: `${c.kind || "Bài"} ${c.number} — ${c.title}`, source: "toc" });
  }
  marks.sort((a, b) => a.charOffset - b.charOffset);
  return marks;
}

export function chapterAt(charOffset, marks = []) {
  let cur = null;
  for (const m of marks) {
    if (m.charOffset <= charOffset) cur = m.chapter;
    else break;
  }
  return cur;
}

// Ước lượng trang theo tỷ lệ ký tự (chỉ khi có pageCount thật từ PDF).
// Không có pageCount -> null, tuyệt đối không đoán.
export function estimatePage(charOffset, totalChars, pageCount) {
  if (!pageCount || pageCount <= 0 || !totalChars) return null;
  const p = Math.floor((charOffset / totalChars) * pageCount) + 1;
  return Math.min(Math.max(p, 1), pageCount);
}

export function bookMeta({ subject, grade, bookSeries, title } = {}) {
  const series = bookSeries === undefined ? "Kết nối tri thức" : String(bookSeries ?? "").trim();
  return {
    subject: (subject || "Tin học").trim(),
    grade: (grade || "10").trim(),
    book_series: series,
    title: (title || "").trim().slice(0, 200),
  };
}
