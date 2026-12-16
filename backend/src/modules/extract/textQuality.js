// ĐO CHẤT LƯỢNG TEXT trước khi nạp vào kho tri thức.
//
// Vì sao cần: PDF/DOCX hỏng font vẫn trả về "text" — chỉ là text rác
// (ví dụ tin10.pdf: mã glyph ngẫu nhiên như "WKu{QJ EiR"). Nạp như vậy khiến
// RAG trả trích dẫn trông có vẻ thật nhưng hoàn toàn sai — tệ hơn là không có
// trích dẫn. Vì vậy ingest phải đo trước, và TỪ CHỐI file không đọc được.
//
// NGUYÊN TẮC: nhận diện theo DẢI UNICODE, không liệt kê chữ thủ công.
// Liệt kê tay dễ sót (thiếu chữ thường, thiếu Đ/đ) và tạo ra cảnh báo giả.

const RATIO_MIN = 0.9; // dưới ngưỡng này coi như file hỏng

// Các dải được coi là "đọc được". Thiết kế case-agnostic nên không bao giờ
// nhầm chữ thường/hoa — đây chính là chỗ các bản đo thủ công trước đây sai.
const OK_RANGES = [
  [0x09, 0x0d], // tab, LF, CR
  [0x20, 0x7e], // ASCII in được
  [0xa0, 0xff], // Latin-1: à á â ã ä å è é ê ì í ì ò ó ù ú ý ñ...
  [0x100, 0x17f], // Latin Extended-A: Đ đ Ă ă Ĩ...
  [0x180, 0x24f], // Latin Extended-B
  [0x0370, 0x03ff], // Greek and Coptic: α, β, γ, Δ, θ, π, ω, Ω
  [0x1ea0, 0x1ef9], // Latin Extended Additional: toàn bộ nguyên âm Việt có dấu
  // Ký hiệu toán — BẮT BUỘC: nếu thiếu, đề Toán/Lý hợp lệ (≤ ≥ ≠ × ÷ ⇒ ∈ √)
  // sẽ bị quy oan là file hỏng. Đây là lý do danh sách phải theo dải, không theo chữ.
  [0x2010, 0x206f], // General Punctuation: – — ' " … • °
  [0x2070, 0x209f], // Superscripts and Subscripts: ₀₁₂₃₄₅₆₇₈₉⁰⁴⁵⁶⁷⁸⁹⁺⁻
  [0x20a0, 0x20bf], // Currency
  [0x2100, 0x214f], // Letterlike: ℝ ℕ ℃
  [0x2190, 0x21ff], // Arrows: → ⇒ ← ↔
  [0x2200, 0x22ff], // Math Operators: ≤ ≥ ≠ ± × ÷ ∈ ∩ ∪ √ ∞ ≈ ≡ ∑ ∏
  [0x2300, 0x23ff], // Misc Technical
  [0x2500, 0x257f], // Box Drawing
  [0x25a0, 0x25ff], // Geometric Shapes: ■ □ ● ○ ▲
  [0x2600, 0x26ff], // Misc Symbols
  [0x1d400, 0x1d7ff], // Mathematical Alphanumeric Symbols: 𝐴, 𝐵, 𝐶, 𝑥, 𝑦
];

function isReadable(code) {
  for (const [lo, hi] of OK_RANGES) {
    if (code >= lo && code <= hi) return true;
  }
  return false;
}

/**
 * Tỉ lệ ký tự "đọc được" (chữ Việt + số + câu + khoảng trắng).
 * Bỏ qua khoảng trắng thừa để không tính nhầm xuống cấu trúc trang.
 */
export function countReadable(text) {
  const s = String(text ?? "").normalize("NFC");
  let total = 0;
  let ok = 0;
  for (const ch of s) {
    if (/\s/.test(ch)) continue;
    total += 1;
    if (isReadable(ch.codePointAt(0))) ok += 1;
  }
  return { total, ok, bad: total - ok };
}

export function readableRatio(text) {
  const { total, ok } = countReadable(text);
  if (total === 0) return 1; // rỗng: không phải lỗi chữ, xử lý riêng ở NO_TEXT
  return ok / total;
}

/** Gom ký tự lạ thành mẫu để hiển thị cho người dùng (kèm mã point để debug). */
export function garbledSample(text, limit = 12) {
  const bad = new Map();
  for (const ch of String(text ?? "").normalize("NFC")) {
    if (/\s/.test(ch) || isReadable(ch.codePointAt(0))) continue;
    const key = ch;
    if (!bad.has(key)) bad.set(key, { ch, code: "U+" + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, "0"), n: 0 });
    bad.get(key).n += 1;
  }
  return [...bad.values()].sort((a, b) => b.n - a.n).slice(0, limit);
}

/**
 * Probe chất lượng. Trả về quyết định + lý do để API/FE hiển thị.
 * Không throw: chỗ gọi quyết định raise hay không.
 */
export function probeTextQuality(text, { minRatio = 0.95, minChars = 200 } = {}) {
  const s = String(text ?? "").normalize("NFC");
  const { total, ok, bad } = countReadable(s);
  const ratio = total === 0 ? 1 : ok / total;
  const sample = garbledSample(s);
  const reasons = [];

  if (s.trim().length === 0) reasons.push("file không có nội dung chữ nào để trích xuất");

  // Phát hiện ký tự Cyrillic trong tài liệu tiếng Việt (dấu hiệu điển hình của lỗi font PDF như tin10.pdf)
  const cyrillicMatches = s.match(/[\u0400-\u04FF]/g);
  const cyrillicCount = cyrillicMatches ? cyrillicMatches.length : 0;
  const hasCyrillicCorruption = cyrillicCount > 10;

  // Chỉ cảnh báo khi đủ lớn để kết luận; vài ký tự lạ rác lẻ là bình thường.
  if (hasCyrillicCorruption) {
    reasons.push(
      `phát hiện ${cyrillicCount} ký tự Cyrillic trong văn bản tiếng Việt — lỗi ánh xạ font chữ PDF`,
    );
  } else if (ratio < minRatio) {
    reasons.push(
      `chỉ ${(ratio * 100).toFixed(1)}% ký tự đọc được (yêu cầu ≥ ${(minRatio * 100).toFixed(0)}%)` +
        (sample.length ? ` — ký tự lạ: ${sample.map((x) => `${x.ch} (${x.code})`).join(", ")}` : ""),
    );
  } else if (s.length >= minChars && sample.length) {
    reasons.push(`còn ${bad} ký tự lạ rác lẻ (${(ratio * 100).toFixed(1)}% đọc được)`);
  }

  const garbled = s.trim().length === 0 || ratio < minRatio || hasCyrillicCorruption;
  return {
    ok: !garbled,
    ratio,
    badChars: bad,
    garbled,
    // nghi ngờ font hỏng khi có Cyrillic hoặc rất nhiều ký tự nằm NGOÀI bảng mã Latin
    likelyFontBroken: hasCyrillicCorruption || (garbled && sample.some((x) => !/[À-ỹ]/.test(x.ch))),
    garbledSample: sample,
    reasons,
  };
}
