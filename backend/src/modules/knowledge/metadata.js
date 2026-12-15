// Metadata sách: subject/grade/bookSeries/title từ body upload (pilot mặc định
// Tin/10/KNTT); chương/bài tách bằng regex tiêu đề; page để null trừ khi ước
// lượng được — KHÔNG bịa số trang.

const CHAPTER_RE = /^\s*(chương|chuong|bài|bai|§)\s*([IVXLC\d]+)[\s.:)\-–—]*(.*)$/i;

// Số chương hợp lệ. Chỉ "Chương" mới dùng số La Mã (Chương I, II, III);
// "Bài" luôn dùng số Ả Rập. Nếu cho "Bài" nhận La Mã thì OCR đọc nhầm 1 -> L/I
// sẽ sinh ra các mục như "Bài L — py", "Bài V — ...". Đó là lý do có hàm này.
function validNumeral(kind, num) {
  if (/^\d+$/.test(num)) return true;
  return kind.toLowerCase().startsWith("chương") || kind === "chuong"
    ? /^[IVXLC]+$/i.test(num) && num.length <= 5
    : false;
}

// Làm sạch phần tiêu đề sau dấu "—". OCR hay sinh rác ở tiêu đề đầm ("Bài 2 — Ễ3",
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
  const t = String(s).toLowerCase();
  if (t === "chuong") return "Chương";
  if (t === "bai") return "Bài";
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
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
  const marks = [];
  let offset = 0;
  for (const raw of String(text ?? "").replace(/\r\n/g, "\n").split("\n")) {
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
    offset += raw.length + 1;
  }
  return marks;
}

// ---- Mục lục là nguồn chuẩn cho tên chương ----
// Vì sao không dựa vào tiêu đề trong thân bài: OCR tiêu đề in đậm rất bẩn
// ("BÀI Ð" = Bài 6, "BÀI /lCj", "BÀI VÀ DỮ LIỆU VĂN BẢN" — mất luôn số).
// Mục lục thì luôn sạch: "Bài 11. Ứng xử trên môi trường số. Nghĩa vụ tôn trọng
// bản quyền......... 55" — có tên đúng VÀ số trang thật.
const TOC_RE = /^\s*b[àa]i\s*(\d{1,2})\s*\.?\s*(\S.*?)\s*\.{2,}.*?(\d{1,3})\s*$/i;
const TOC_NOPAGE_RE = /^\s*b[àa]i\s*(\d{1,2})\s*\.?\s*(\S.*?)\s*$/i;

/** Đọc mục lục -> [{ number, title, page }], đã nội suy trang cho mục thiếu số trang. */
export function parseTocChapters(text = "") {
  const lines = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (line.length > 200) continue;
    const m = line.match(TOC_RE);
    if (m) {
      const title = cleanChapterTitle(m[2].replace(/\.+$/, ""));
      if (title) out.push({ number: Number(m[1]), title, page: Number(m[3]) });
      continue;
    }
    // Dòng mục lục không có số trang ("Bài 4. Hệ nhị phân....ồ.ồcồ") -> ghi số sau.
    const n = line.match(TOC_NOPAGE_RE);
    if (n && /\.{2,}/.test(line)) {
      const title = cleanChapterTitle(n[2].replace(/\.+$/, ""));
      if (title) out.push({ number: Number(n[1]), title, page: null });
    }
  }
  // Nội suy trang cho các mục thiếu số, theo mốc lân cận có sẵn.
  const known = out.filter((c) => c.page != null);
  if (known.length < 2) return out;
  for (let i = 0; i < out.length; i++) {
    if (out[i].page != null) continue;
    let lo = null, hi = null;
    for (let k = i - 1; k >= 0; k--) if (out[k].page != null) { lo = out[k]; break; }
    for (let k = i + 1; k < out.length; k++) if (out[k].page != null) { hi = out[k]; break; }
    if (lo && hi && hi.page > lo.page) {
      const ratio = (i - out.indexOf(lo)) / (out.indexOf(hi) - out.indexOf(lo));
      out[i].page = Math.round(lo.page + ratio * (hi.page - lo.page));
    } else out[i].page = lo ? lo.page + 1 : hi ? hi.page - 1 : null;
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

// Khoá so khớp: vài từ đầu có dấu tiếng Việt đủ dài. Dùng "vài từ đầu" thay vì
// cả tên bài vì phần cuối tiêu đề hay bị OCR cắt ("...và tin học đối với").
function matchKey(title) {
  const words = foldText(title).split(" ").filter((w) => w.length >= 3);
  return words.slice(0, 4).join(" ");
}

/**
 * Dựng mốc chương từ mục lục.
 *
 * KHÔNG dùng phép tính tuyến tính "trang thật x tỉ lệ ký tự": mật độ chữ mỗi trang
 * không đều (trang có hình ít chữ, mục lục dày chữ), nên phép tính đó trôi dần.
 * Đo thật trên tin10.pdf: "Câu lệnh rẽ nhánh if" (Bài 19, TOC ghi tr.103) thực tế
 * nằm ở trang ước lượng 114 — lệch 11 trang, đủ để gán nhầm sang Bài 20-23.
 *
 * Cách đúng: THÂN SÁCH chỉ in "BÀI 17" (chỉ số, không kèm tên) nên không định vị
 * được bằng tên. Thay vào đó, lấy các mỏc "BÀI N" đứng riêng trong thân, ghép với
 * số trang của mục lục để có cặp (trang thật -> trang ước lượng), rồi nội suy.
 */
function bodyAnchors(src, tocByNumber, pageCount, total) {
  const anchors = [];
  let offset = 0;
  for (const raw of src.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    // Chỉ nhận "BÀI 17" đứng một mình: có tên bài hoặc dấu chấm lửng là dòng mục lục.
    const m = line.match(/^b[àa]i\s+(\d{1,2})$/i);
    if (m && line.length < 12) {
      const n = Number(m[1]);
      const real = tocByNumber.get(n);
      if (real != null) {
        anchors.push({ realPage: real, estPage: Math.floor((offset / total) * pageCount) + 1, n });
      }
    }
    offset += raw.length + 1;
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
 *
 * Số trang mục lục là TRANG IN, còn ta tra cứu bằng TRANG PDF của file — hai vế lệch
 * nhau một hằng số bằng số trang lời đầu (bao nhiêu trang bìa/mục lục chưa đánh số).
 * Bỏ qua điều này thì mọi nhãn chương lệch đúng 1 bài về phía trước.
 *
 * Không đoán mò: chỉ dùng các mỗc CHẮC CHẮN (dòng "BÀI 17" đứng một mình trong thân
 * sách) rồi kiểm tra chúng có thống nhất không. Lệch từ chân trang thì không dùng:
 * đo thật trên tin10.pdf, chân trang có số nhưng cũng có số trong ảnh/bảng, chỉ
 * 5/113 trang cho ra lệch đúng — độ tin cậy không đủ để chi phối kết quả.
 */
export function detectPageOffset({ text = "", pageAt = () => null, toc = new Map(), minAnchors = 2 } = {}) {
  const deltas = [];
  const src = String(text);
  // Bỏ qua 9000 ký tự đầu = khối mục lục (số bài trùng với số trang, gây nhiễu).
  const start = Math.min(9000, src.length);
  const re = /^b[àa]i\s+([0-9]{1,2})(?![0-9])/gim;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (m.index < start) continue;
    const lineEnd = src.indexOf("\n", m.index);
    const line = src.slice(m.index, lineEnd === -1 ? src.length : lineEnd).trim();
    if (line.length > 14) continue; // dòng có nội dung thêm -> không phải tiêu đề
    const printed = toc.get(Number(m[1]));
    const real = pageAt(m.index);
    if (printed != null && real != null) deltas.push(real - printed);
  }
  if (deltas.length < minAnchors) return null;
  const hist = new Map();
  for (const d of deltas) hist.set(d, (hist.get(d) || 0) + 1);
  const [offset, count] = [...hist.entries()].sort((a, b) => b[1] - a[1])[0];
  // Nhiều mỗc mà vẫn bất đồng -> không đủ tin cậy, để người gọi tự quyết định.
  return count / deltas.length >= 0.6 ? offset : null;
}

/**
 * Danh sách chương theo TRANG THẬT, đọc từ mục lục.
 *
 * Khi nguồn chữ là OCR thì ta ĐÃ CÓ số trang thật của từng đoạn (xem ingest.js).
 * Vậy không cần ước lượng "số trang -> vị trí ký tự" nữa: cứ so trang của đoạn với
 * số trang trong mục lục là ra chương, chính xác tuyệt đối.
 * Đo thực tế: nội suy trên tỉ lệ chữ chỉ đúng 13/16 mốc; cách này đúng theo
 * định nghĩa vì cả hai vế đều là trang thật.
 */
export function chaptersByPage(text = "", offset = 0) {
  return parseTocChapters(text)
    .filter((c) => c.page > 0)
    .sort((a, b) => a.page - b.page)
    // `offset` = trang PDF - trang in, đưa số trang mục lục sang trang PDF.
    .map((c) => ({ page: c.page + offset, chapter: `Bài ${c.number} — ${c.title}`, printedPage: c.page }));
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
    marks.push({ charOffset, chapter: `Bài ${c.number} — ${c.title}`, source: "toc" });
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
