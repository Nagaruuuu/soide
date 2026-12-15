// Tách đề text thành mảng câu trắc nghiệm 4 lựa chọn.
// Hỗ trợ: mỗi option 1 dòng, 4 options trên 1 dòng, (A)/(B)/(C)/(D), numbering loạn,
// xử lý phần tiêu đề/mở đầu đề thi (preamble) không bị nhận nhầm thành câu hỏi rác.

function hasOptions(text) {
  const re = /(?:^|\s)(?:[-*•+–—]\s*)?(?:[\(\[（][A-Da-d][\)\]）]|\*\*[A-Da-d]\.\*\*|[A-Da-d][\.\):\/\-])\s+/g;
  const m = text.match(re);
  return m && m.length >= 2;
}

const QUESTION_START_RE = /^\s*(?:câu|bài|\§)\s*\d+|^\s*\d+\s*[.)]/i;

function detectSectionMeta(line) {
  const t = String(line || "").trim();
  if (!t || t.length > 140) return null;
  // Hỗ trợ: "PHẦN I...", "I. TRẮC NGHIỆM", "A. PHẦN TỰ LUẬN", "Phần trắc nghiệm:", "1. Trắc nghiệm..."
  const m = t.match(/^(?:PHẦN\s+([IVX0-9]+)|([IVX]+)\.\s*(?:PHẦN\s+)?|(?:[AB]\.\s*)?PHẦN\s*)(.*)$/i);
  if (!m) return null;
  const roman = (m[1] || m[2] || "").toUpperCase();
  const rest = (m[3] || "").trim();
  // Tránh nhận nhầm câu hỏi bắt đầu bằng "I. ..." nếu không có từ khóa loại đề
  if (!m[1] && !/phần|trắc\s*nghiệm|tự\s*luận|đúng\s*[-–/]?\s*sai|trả\s*lời\s*ngắn/i.test(t)) return null;

  let kind = null;
  if (/đúng\s*[-–/]?\s*sai/i.test(rest)) kind = "true_false";
  else if (/trả\s*lời\s*ngắn/i.test(rest)) kind = "short_answer";
  else if (/tự\s*luận/i.test(rest)) kind = "essay";
  else if (/nhiều\s*(?:phương\s*án|lựa\s*chọn)|trắc\s*nghiệm/i.test(rest)) kind = "mcq";
  else if (roman === "I") kind = "mcq";
  else if (roman === "II") kind = "true_false";
  else if (roman === "III") kind = "short_answer";
  else if (roman === "IV") kind = "essay";

  const label = roman ? `Phần ${roman}` : (kind === "essay" ? "Tự luận" : kind === "short_answer" ? "Trả lời ngắn" : kind === "true_false" ? "Đúng - Sai" : "Trắc nghiệm");
  return { label, kind };
}

export function parseExamText(text = "") {
  const normalized = String(text || "").replace(/\r\n/g, "\n");
  const chunks = splitChunks(normalized);
  const out = [];
  const warnings = [];
  const seenOrd = new Map();
  let curSection = null;
  let hasMultiSections = false;

  for (let i = 0; i < chunks.length; i++) {
    let rawChunk = chunks[i];
    // Kiểm tra nếu chunk chứa marker PHẦN I/II/III/IV ở đầu hoặc cuối (do split cắt ngang)
    const lines = rawChunk.split("\n");
    let nextSectionAfterThis = null;
    const keptLines = [];
    for (const ln of lines) {
      const sec = detectSectionMeta(ln);
      if (sec) {
        if (keptLines.length === 0 && !QUESTION_START_RE.test(rawChunk)) {
          curSection = sec;
          hasMultiSections = true;
        } else if (keptLines.length === 0) {
          curSection = sec;
          hasMultiSections = true;
        } else {
          // Tiêu đề PHẦN mới nằm ở cuối câu trước -> lưu lại cho câu kế tiếp
          nextSectionAfterThis = sec;
          hasMultiSections = true;
        }
        continue;
      }
      keptLines.push(ln);
    }
    rawChunk = keptLines.join("\n").trim();
    if (!rawChunk) {
      if (nextSectionAfterThis) curSection = nextSectionAfterThis;
      continue;
    }

    const q = parseOne(rawChunk, { sectionKind: curSection?.kind || null });
    const rawOrd = extractOrd(rawChunk);
    if (nextSectionAfterThis) curSection = nextSectionAfterThis;
    if (!q || !q.content) continue;

    // Loại bỏ các đoạn tiêu đề/thông tin trường lớp bị trôi qua nếu:
    // Không có phương án A/B/C/D, không có đáp án, không có số câu (Câu N), và đề có nhiều hơn 1 block
    const hasAnyOpt = Boolean(q.opt_a || q.opt_b || q.opt_c || q.opt_d);
    const hasOrd = rawOrd != null;
    if (!hasAnyOpt && !hasOrd && !q.expected_answer && chunks.length > 1) {
      continue;
    }

    if (rawOrd != null) q.ord = rawOrd;
    // Nếu đề có nhiều phần (Phần I, II, III, IV) đánh số lại từ Câu 1, gắn nhãn phần để khớp 1:1 với file gốc
    if (hasMultiSections && curSection?.label && rawOrd != null && curSection.label !== "Phần I") {
      q.content = `[${curSection.label} - Câu ${rawOrd}] ${q.content}`;
    }

    out.push(q);
    if (rawOrd != null) {
      const ordKey = hasMultiSections && curSection?.label ? `${curSection.label}:${rawOrd}` : rawOrd;
      if (seenOrd.has(ordKey)) warnings.push(`Trùng số câu ${rawOrd} (câu ${seenOrd.get(ordKey)} và câu ${out.length}).`);
      else seenOrd.set(ordKey, out.length);
    }
  }

  // phát hiện nhảy số (chỉ khi đề 1 phần liên tục)
  if (!hasMultiSections) {
    const ords = [...seenOrd.keys()].filter((k) => typeof k === "number").sort((a, b) => a - b);
    for (let i = 1; i < ords.length; i++) {
      if (ords[i] !== ords[i - 1] + 1) {
        warnings.push(`Đánh số nhảy từ câu ${ords[i - 1]} sang câu ${ords[i]} — kiểm tra thiếu câu.`);
        break;
      }
    }
  }
  out.warnings = warnings;
  return out;
}

// Tách text thô thành block theo mốc Câu/Bài/N. Dùng chung cho validator để block khớp 1:1 với questions.
export function splitQuestionBlocks(text = "") {
  const normalized = String(text || "").replace(/\r\n/g, "\n");
  // Dùng non-capturing group (?:...) để tách cả mốc PHẦN / I. TRẮC NGHIỆM / A. TỰ LUẬN lẫn Câu/Bài/N.
  const parts = normalized.split(/(?=^\s*(?:(?:[AB]\.\s*)?phần\s+[ivx0-9a-zÀ-ỹ]+|[ivx]+\.\s*(?:phần\s+)?(?:trắc\s*nghiệm|tự\s*luận|đúng\s*[-–/]?\s*sai|trả\s*lời\s*ngắn)|câu\s*\d+|bài\s*\d+|\d+\s*[.)]\s))/gim)
    .map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return [normalized].map((s) => s.trim()).filter(Boolean);

  const merged = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const isQStart = QUESTION_START_RE.test(p) || detectSectionMeta(p.split("\n")[0]) !== null;
    if (isQStart) {
      merged.push(p);
    } else if (merged.length > 0) {
      // Bỏ qua dòng footer đề thi dạng '--- HẾT ---' hoặc 'Cán bộ coi thi...'
      if (!/^(?:[-=_~*]{3,}|\s*hết\s*|\s*cán bộ coi thi\b)/i.test(p)) {
        merged[merged.length - 1] += "\n" + p;
      }
    } else {
      // Phần đầu tiên không bắt đầu bằng "Câu N":
      // Nếu có các câu phía sau mà phần này KHÔNG có phương án A/B/C/D thì đây là tiêu đề/chỉ dẫn đề thi, bỏ qua!
      if (hasOptions(p) || parts.length === 1) {
        // Lọc bỏ các dòng hành chính/tiêu đề đề thi đứng trước câu dẫn đầu tiên (VD: TRƯỜNG THPT..., PHẦN I..., Thời gian:...)
        const cleanedLines = p.split("\n").filter((ln) => {
          const t = ln.trim();
          if (!t) return false;
          if (/^(?:TRƯỜNG\s+|SỞ\s+GD|UBND\s+|PHÒNG\s+GD|TỔ\s+|NĂM\s+HỌC\b|ĐỀ\s+KIỂM\s+TRA|ĐỀ\s+THI|ĐỀ\s+CHÍNH\s+THỨC|MÔN\s*[:\-]|Thời\s+gian\s*[:\-]|PHẦN\s+[IVX0-9]+[.\s:]|Thí\s+sinh\s+trả\s+lời|Mỗi\s+câu\s+thí\s+sinh|Họ\s+và\s+tên|Số\s+báo\s+danh|Mã\s+đề)/i.test(t)) {
            return false;
          }
          return true;
        });
        let cleaned = cleanedLines.join("\n").trim();
        // Nếu tiêu đề bị dính trên cùng 1 dòng với câu dẫn (do mammoth/XML gộp dòng)
        cleaned = cleaned
          .replace(/^[\s\S]*?(?:Mỗi\s+câu\s+(?:thí\s+sinh|học\s+sinh)\s+chỉ\s+chọn\s+một\s+phương\s+án\.?|Thí\s+sinh\s+trả\s+lời\s+từ\s+câu\s+\d+\s+đến\s+câu\s+\d+\.?|Thời\s+gian\s*:\s*\d+\s*phút(?:\s*\([^)]*\))?)\s*/i, "")
          .replace(/^[\s\S]*?\(Đề\s+thi\s+có[^)]*trang\)\s*/i, "")
          .replace(/^NĂM\s+HỌC\s+\d{4}\s*[–\-]\s*\d{4}[^\n]*?(?:Lớp\s+\d{1,2}|\(Đề\s+thi[^)]*\))\s*/i, "")
          .trim();
        merged.push(cleaned || p);
      }
    }
  }
  return merged.length ? merged : [normalized];
}

function splitChunks(text) {
  // Tách theo Câu/Bài/N. khi ở đầu dòng (hoặc đầu chuỗi)
  return splitQuestionBlocks(text);
}

function extractOrd(chunk) {
  const m = String(chunk).match(/^\s*(Câu|Bài)?\s*(\d+)\s*[.)\:]/i);
  return m ? Number(m[2]) : null;
}

const TRAILING_ANS_RE = /(?:[-*•>→⇒–—~=]*\s*(?:\[|\()?\s*)?(?:đáp\s*án\s*(?:đúng|chính\s*xác)?(?:\s*là)?|dap\s*an\s*(?:dung|chinh\s*xac)?(?:\s*la)?|(?:\bđ\/a|\bđ\.a|\bđa|\bda)\s*[:\-]|answer|key|chọn(?:\s*đáp\s*án)?|chon(?:\s*dap\s*an)?)\s*[:\-]?\s*([A-Da-d])\b(?:\s*[.)\]]|\s+[^\n]*)?$/i;

function stripTrailingAnswer(optText, q) {
  let s = String(optText || "").trim();
  const m = s.match(TRAILING_ANS_RE);
  if (m) {
    if (!q.expected_answer) q.expected_answer = m[1].toUpperCase();
    s = s.slice(0, m.index).trim();
  }
  // Dọn sạch các ký tự mũi tên/dấu gạch/dấu bằng sót lại ở cuối đáp án
  s = s.replace(/[-*•>→⇒–—~=]+\s*$/, "").trim();
  return s;
}

export function parseOne(block, { sectionKind = null } = {}) {
  let text = String(block || "").trim();
  if (!text) return null;
  const q = { content: "", opt_a: "", opt_b: "", opt_c: "", opt_d: "", expected_answer: "", explanation: "" };
  if (sectionKind) q.question_kind = sectionKind;

  // 1. Lời giải / đáp án ở cuối block (lấy trước để khỏi nuốt vào options; hỗ trợ cả dấu ':', '.', '-' hoặc xuống dòng, kể cả khi đứng cuối không có chữ)
  let m = text.match(/(?:^|\n|\s)(lời giải|loi giai|bài giải|bai giai|giải thích|giai thich|hướng dẫn(?:\s*giải)?|huong dan(?:\s*giai)?)\s*(?:[:.\-]\s*|\n|$)([\s\S]*)$/i);
  if (m) { q.explanation = (m[2] || "").trim(); text = text.slice(0, m.index).trim(); }

  // 1b. Tách "Đáp số: ..." (thường dùng cho câu trả lời ngắn / tự luận)
  const dapSoM = text.match(/(?:^|\n|\s)đáp\s*số\s*[:\-]\s*([^\n]+)/i);
  if (dapSoM) {
    if (!q.expected_answer) q.expected_answer = dapSoM[1].trim();
    text = (text.slice(0, dapSoM.index) + "\n" + text.slice(dapSoM.index + dapSoM[0].length)).trim();
  }

  // 2. Dòng đáp án riêng biệt (bắt cả các tiền tố: '-> Đáp án đúng: B', '=> Đáp án: B', '[Đáp án: B]', '* Key: C'...)
  const ansFullLineRe = /(?:^|\n)\s*(?:[-*•>→⇒–—~=]+\s*|\[|\()?\s*(?:đáp\s*án\s*(?:đúng|chính\s*xác)?(?:\s*là)?|dap\s*an\s*(?:dung|chinh\s*xac)?(?:\s*la)?|(?:\bđ\/a|\bđ\.a|\bđa|\bda)\s*[:\-]|answer|key|chọn(?:\s*đáp\s*án)?|chon(?:\s*dap\s*an)?)\s*[:\-]?\s*([A-Da-d])\b[^\n]*/im;
  m = text.match(ansFullLineRe);
  if (m) {
    q.expected_answer = m[1].toUpperCase();
    text = (text.slice(0, m.index) + "\n" + text.slice(m.index + m[0].length)).trim();
  }

  // Nếu là Tự luận (essay) hoặc Trả lời ngắn (short_answer): KHÔNG tách ý a), b), c) thành phương án trắc nghiệm!
  if (sectionKind === "essay" || sectionKind === "short_answer") {
    q.content = text.replace(/^(?:Câu\s*\d+|Bài\s*\d+|\d+)\s*[:.)\-\s]*/i, "").trim();
    return cleanup(q);
  }

  // 3. Thử tách inline 1 dòng: A. xxx B. yyy C. zzz D. www
  const inline = splitInlineOptions(text);
  if (inline) {
    q.content = inline.content;
    q.opt_a = inline.a; q.opt_b = inline.b; q.opt_c = inline.c; q.opt_d = inline.d;
    if (inline._ans && !q.expected_answer) q.expected_answer = inline._ans;
    return cleanup(q);
  }

  // 4. Các dòng phương án thông thường: chỉ bắt chữ HOA A/B/C/D cho trắc nghiệm, hoặc a/b/c/d nếu là câu Đúng-Sai
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const allowLowerOpts = sectionKind === "true_false" || /(?:đúng\s*[-–/]\s*sai|đúng\s+hay\s+sai)/i.test(text);
  const optRe = (letter) => new RegExp(
    `^(?:[-*•+–—]\\s*)?(?:[\\(\\[（]${letter}[\\)\\]）]|\\*\\*${letter}\\.\\*\\*|<b>${letter}\\.?<\\/b>|${letter}[\\.\\):\\/\\-])\\s*(.+)`,
    allowLowerOpts ? "i" : ""
  );

  let currentOpt = null;
  for (const ln of lines) {
    let mm = ln.match(optRe("A"));
    if (mm && !q.opt_a) { q.opt_a = stripTrailingAnswer(mm[1], q); currentOpt = "opt_a"; continue; }
    mm = ln.match(optRe("B"));
    if (mm && !q.opt_b) { q.opt_b = stripTrailingAnswer(mm[1], q); currentOpt = "opt_b"; continue; }
    mm = ln.match(optRe("C"));
    if (mm && !q.opt_c) { q.opt_c = stripTrailingAnswer(mm[1], q); currentOpt = "opt_c"; continue; }
    mm = ln.match(optRe("D"));
    if (mm && !q.opt_d) { q.opt_d = stripTrailingAnswer(mm[1], q); currentOpt = "opt_d"; continue; }

    // Dòng đáp án chưa bắt được ở trên
    mm = ln.match(TRAILING_ANS_RE);
    if (mm) {
      if (!q.expected_answer) q.expected_answer = mm[1].toUpperCase();
      continue;
    }

    if (currentOpt) {
      // Dòng nối tiếp của phương án hiện tại
      q[currentOpt] += " " + stripTrailingAnswer(ln, q);
    } else {
      // Nội dung câu hỏi
      const cleanLn = ln.replace(/^(?:Câu\s*\d+|Bài\s*\d+|\d+)\s*[:.)\-\s]*/i, "").trim();
      if (!q.content) q.content = cleanLn;
      else q.content += " " + cleanLn;
    }
  }

  return cleanup(q);
}

function splitInlineOptions(text) {
  // Chèn khoảng trắng giữa dấu câu kết thúc và nhãn B./C./D. nếu bị dính liền (VD: "2 .B.", "!D.")
  const normText = String(text || "").replace(/([.!?)\]])([B-D]\.)/g, "$1 $2");
  // tìm vị trí A/B/C/D dạng "A. " / "A) " / "(A)" trên cùng block
  const re = /(?:^|\s)(?:[\(（\[]([A-Da-d])[\)）\]]|([A-Da-d])[\.\):\/\-])\s+/g;
  const marks = [];
  let mm;
  while ((mm = re.exec(normText)) !== null) {
    marks.push({ letter: (mm[1] || mm[2]).toUpperCase(), index: mm.index, len: mm[0].length });
  }
  const seq = marks.filter((x, i, arr) => i === 0 || x.letter !== arr[i - 1].letter);
  const ia = seq.findIndex((x) => x.letter === "A");
  if (ia < 0) return null;
  const slice4 = seq.slice(ia, ia + 4);
  if (slice4.map((x) => x.letter).join("") !== "ABCD") return null;
  const content = normText.slice(0, slice4[0].index).replace(/^(?:Câu\s*\d+|Bài\s*\d+|\d+)\s*[:.)\-\s]*/i, "").trim();
  const parts = slice4.map((mk, i) => {
    const start = mk.index + mk.len;
    const end = i < 3 ? slice4[i + 1].index : normText.length;
    return normText.slice(start, end).trim();
  });
  if (parts.some((p) => !p)) return null;
  // loại đáp án dính ở cuối D
  const q = { expected_answer: "" };
  parts[3] = stripTrailingAnswer(parts[3], q);
  return { content, a: parts[0], b: parts[1], c: parts[2], d: parts[3], _ans: q.expected_answer };
}

/**
 * Phân loại dạng thức câu hỏi theo CV 7991/BGDĐT-GDTrH:
 * mcq (nhiều lựa chọn) | true_false (đúng-sai 4 ý) | short_answer (trả lời ngắn) | essay (tự luận).
 */
export function detectQuestionKind(q = {}) {
  const content = String(q.content || "");
  const opts = [q.opt_a, q.opt_b, q.opt_c, q.opt_d].filter((o) => String(o ?? "").trim() !== "");
  if (/(?:đúng\s*[-–/]\s*sai|đúng\s+hay\s+sai|xác\s+định\s+tính\s+đúng\s+sai)/i.test(content)) {
    return "true_false";
  }
  if (opts.length >= 2) return "mcq";
  if (/(?:trả\s+lời\s+ngắn|điền\s+(?:số|từ|vào\s+chỗ\s+trống)|kết\s+quả\s+là|___+)/i.test(content)) {
    return "short_answer";
  }
  return "essay";
}

function cleanup(q) {
  if (!q.expected_answer && q._ans) q.expected_answer = q._ans;
  delete q._ans;
  q.content = (q.content || "").replace(/\s+/g, " ").trim();
  for (const k of ["opt_a", "opt_b", "opt_c", "opt_d", "explanation"]) {
    q[k] = (q[k] || "").replace(/\s+/g, " ").trim();
  }
  if (!q.question_kind) q.question_kind = detectQuestionKind(q);
  return q;
}
