// Tách đề text thành mảng câu trắc nghiệm 4 lựa chọn.
// Hỗ trợ: mỗi option 1 dòng, 4 options trên 1 dòng, (A)/(B)/(C)/(D), numbering loạn,
// xử lý phần tiêu đề/mở đầu đề thi (preamble) không bị nhận nhầm thành câu hỏi rác.

function hasOptions(text) {
  const re = /(?:^|\s)(?:[-*•+–—]\s*)?(?:[\(\[（][A-Da-d][\)\]）]|\*\*[A-Da-d]\.\*\*|[A-Da-d][\.\):\/\-])\s+/g;
  const m = text.match(re);
  return m && m.length >= 2;
}

const QUESTION_START_RE = /^\s*(?:câu|bài|\§)\s*\d+|^\s*\d+\s*[.)]/i;

export function parseExamText(text = "") {
  const normalized = String(text || "").replace(/\r\n/g, "\n");
  const chunks = splitChunks(normalized);
  const out = [];
  const warnings = [];
  const seenOrd = new Map();

  for (let i = 0; i < chunks.length; i++) {
    const q = parseOne(chunks[i]);
    if (!q || !q.content) continue;

    // Loại bỏ các đoạn tiêu đề/thông tin trường lớp bị trôi qua nếu:
    // Không có phương án A/B/C/D, không có đáp án, không có số câu (Câu N), và đề có nhiều hơn 1 block
    const hasAnyOpt = Boolean(q.opt_a || q.opt_b || q.opt_c || q.opt_d);
    const hasOrd = extractOrd(chunks[i]) != null;
    if (!hasAnyOpt && !hasOrd && !q.expected_answer && chunks.length > 1) {
      continue;
    }

    out.push(q);
    const n = extractOrd(chunks[i]);
    if (n != null) {
      if (seenOrd.has(n)) warnings.push(`Trùng số câu ${n} (câu ${seenOrd.get(n)} và câu ${out.length}).`);
      else seenOrd.set(n, out.length);
    }
  }

  // phát hiện nhảy số: 1,2,4...
  const ords = [...seenOrd.keys()].sort((a, b) => a - b);
  for (let i = 1; i < ords.length; i++) {
    if (ords[i] !== ords[i - 1] + 1) {
      warnings.push(`Đánh số nhảy từ câu ${ords[i - 1]} sang câu ${ords[i]} — kiểm tra thiếu câu.`);
      break;
    }
  }
  out.warnings = warnings;
  return out;
}

// Tách text thô thành block theo mốc Câu/Bài/N. Dùng chung cho validator để block khớp 1:1 với questions.
export function splitQuestionBlocks(text = "") {
  const normalized = String(text || "").replace(/\r\n/g, "\n");
  // Dùng non-capturing group (?:...) để split không chen các delimiter vào mảng kết quả
  const parts = normalized.split(/(?=^\s*(?:câu\s*\d+|bài\s*\d+|\d+\s*[.)]\s))/gim)
    .map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return [normalized].map((s) => s.trim()).filter(Boolean);

  const merged = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const isQStart = QUESTION_START_RE.test(p);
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
        merged.push(p);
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

export function parseOne(block) {
  let text = String(block || "").trim();
  if (!text) return null;
  const q = { content: "", opt_a: "", opt_b: "", opt_c: "", opt_d: "", expected_answer: "", explanation: "" };

  // 1. Lời giải / đáp án ở cuối block (lấy trước để khỏi nuốt vào options)
  let m = text.match(/(lời giải|loi giai|giải thích|giai thich|hướng dẫn|huong dan)\s*[:\-]\s*([\s\S]+)$/i);
  if (m) { q.explanation = m[2].trim(); text = text.slice(0, m.index).trim(); }

  // 2. Dòng đáp án riêng biệt (bắt cả các tiền tố: '-> Đáp án đúng: B', '=> Đáp án: B', '[Đáp án: B]', '* Key: C'...)
  const ansFullLineRe = /(?:^|\n)\s*(?:[-*•>→⇒–—~=]+\s*|\[|\()?\s*(?:đáp\s*án\s*(?:đúng|chính\s*xác)?(?:\s*là)?|dap\s*an\s*(?:dung|chinh\s*xac)?(?:\s*la)?|(?:\bđ\/a|\bđ\.a|\bđa|\bda)\s*[:\-]|answer|key|chọn(?:\s*đáp\s*án)?|chon(?:\s*dap\s*an)?)\s*[:\-]?\s*([A-Da-d])\b[^\n]*/im;
  m = text.match(ansFullLineRe);
  if (m) {
    q.expected_answer = m[1].toUpperCase();
    text = (text.slice(0, m.index) + "\n" + text.slice(m.index + m[0].length)).trim();
  }

  // 3. Thử tách inline 1 dòng: A. xxx B. yyy C. zzz D. www
  const inline = splitInlineOptions(text);
  if (inline) {
    q.content = inline.content;
    q.opt_a = inline.a; q.opt_b = inline.b; q.opt_c = inline.c; q.opt_d = inline.d;
    if (inline._ans && !q.expected_answer) q.expected_answer = inline._ans;
    return cleanup(q);
  }

  // 4. Các dòng phương án thông thường (hỗ trợ cả multiline và định dạng đa dạng)
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const optRe = (letter) => new RegExp(
    `^(?:[-*•+–—]\\s*)?(?:[\\(\\[（]${letter}[\\)\\]）]|\\*\\*${letter}\\.\\*\\*|<b>${letter}\\.?<\\/b>|${letter}[\\.\\):\\/\\-])\\s*(.+)`, "i"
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
  // tìm vị trí A/B/C/D dạng "A. " / "A) " / "(A)" trên cùng block
  const re = /(?:^|\s)(?:[\(（\[]([A-Da-d])[\)）\]]|([A-Da-d])[\.\):\/\-])\s+/g;
  const marks = [];
  let mm;
  while ((mm = re.exec(text)) !== null) {
    marks.push({ letter: (mm[1] || mm[2]).toUpperCase(), index: mm.index, len: mm[0].length });
  }
  const seq = marks.filter((x, i, arr) => i === 0 || x.letter !== arr[i - 1].letter);
  const ia = seq.findIndex((x) => x.letter === "A");
  if (ia < 0) return null;
  const slice4 = seq.slice(ia, ia + 4);
  if (slice4.map((x) => x.letter).join("") !== "ABCD") return null;
  const content = text.slice(0, slice4[0].index).replace(/^(?:Câu\s*\d+|Bài\s*\d+|\d+)\s*[:.)\-\s]*/i, "").trim();
  const parts = slice4.map((mk, i) => {
    const start = mk.index + mk.len;
    const end = i < 3 ? slice4[i + 1].index : text.length;
    return text.slice(start, end).trim();
  });
  if (parts.some((p) => !p)) return null;
  // loại đáp án dính ở cuối D
  const q = { expected_answer: "" };
  parts[3] = stripTrailingAnswer(parts[3], q);
  return { content, a: parts[0], b: parts[1], c: parts[2], d: parts[3], _ans: q.expected_answer };
}

function cleanup(q) {
  if (!q.expected_answer && q._ans) q.expected_answer = q._ans;
  delete q._ans;
  q.content = (q.content || "").replace(/\s+/g, " ").trim();
  for (const k of ["opt_a", "opt_b", "opt_c", "opt_d", "explanation"]) {
    q[k] = (q[k] || "").replace(/\s+/g, " ").trim();
  }
  return q;
}
