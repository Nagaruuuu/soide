// Lỗi định dạng đánh số và tham chiếu: trùng số (error), nhảy số (warning —
// có thể chủ ý bỏ câu), câu rỗng (error), đáp án trỏ câu không tồn tại (error).
// Không kết luận lỗi chỉ vì khác mẫu trình bày.
import { splitQuestionBlocks, stripExamRubricFooter } from "../../parser/parser.js";
import { contentBlocks } from "../blocks.js";

const SECTION_BOUNDARY_RE = /^(?:phần\s+(?:[IVX]+|\d+|[A-D]\b)|part\s+(?:[IVX]+|\d+|[A-Z]\b)|section\s+(?:[IVX]+|\d+|[A-Z]\b)|đề\s+(?:số\s*)?\d+\b|(?:[IVX]+|[A-D])\.\s*(?:trắc\s*nghiệm|tự\s*luận|đúng\s*[- ]?sai|trả\s*lời\s*ngắn|đọc\s*[- ]?hiểu|làm\s*văn|language\s+focus|reading|writing|listening|speaking|phonetics|vocabulary|grammar|use\s+of\s+english)\b)/im;

function assignQuestionSections(questions, examText, questionType) {
  const secs = new Array(questions.length).fill(0);
  const src = String(examText ?? "").trim() ? stripExamRubricFooter(String(examText)) : "";
  const blocks = src ? contentBlocks(src) : [];

  if (src && blocks.length === questions.length) {
    let sec = 0;
    let cursor = 0;
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      const probe = b.split("\n")[0].slice(0, 40).trim();
      const idx = probe ? src.indexOf(probe, cursor) : -1;
      if (idx >= 0) {
        const gap = src.slice(cursor, idx);
        if (i > 0 && SECTION_BOUNDARY_RE.test(gap)) sec++;
        cursor = idx + b.length;
      }
      const bLines = b.split("\n");
      const firstQLineIdx = bLines.findIndex((l) => /^\s*(?:câu|bài|question|\d+(?:\.\d+)?[.):\s])/i.test(l));
      const headPart = firstQLineIdx > 0 ? bLines.slice(0, firstQLineIdx).join("\n") : "";
      const tailPart = firstQLineIdx >= 0 ? bLines.slice(firstQLineIdx + 1).join("\n") : b;
      if (i > 0 && headPart && SECTION_BOUNDARY_RE.test(headPart)) sec++;
      secs[i] = sec;
      if (tailPart && SECTION_BOUNDARY_RE.test(tailPart)) sec++;
    }
    return secs;
  }

  // Không có examText khớp block (vd gọi từ DB trong ai-review) với đề hỗn hợp:
  // nếu đánh số khởi động lại về 1 sau khi đã có >= 2 câu -> sang phần mới (GDPT 2018 I/II/III).
  if (questionType === "mixed") {
    const parseOrdNum = (v) => {
      if (v == null || v === "") return null;
      const s = String(v).trim();
      const dm = s.match(/^(\d+)\.(\d+)$/);
      if (dm) return { major: Number(dm[1]), minor: Number(dm[2]), isDecimal: true };
      const num = Number(s);
      return Number.isFinite(num) ? { major: num, minor: 0, isDecimal: false } : null;
    };
    const cmpOrd = (a, b) => (a.major !== b.major ? a.major - b.major : a.minor - b.minor);
    let sec = 0;
    let maxInSec = null;
    for (let i = 0; i < questions.length; i++) {
      const cur = parseOrdNum(questions[i]._num);
      const isResetToOne = cur && !cur.isDecimal && cur.major === 1;
      const hadAtLeastTwo = maxInSec && (maxInSec.major >= 2 || maxInSec.minor >= 2);
      if (isResetToOne && hadAtLeastTwo) {
        sec++;
        maxInSec = null;
      }
      secs[i] = sec;
      if (cur && (!maxInSec || cmpOrd(cur, maxInSec) > 0)) maxInSec = cur;
    }
  }
  return secs;
}

function issue(ruleId, severity, questionNumber, message, evidence, suggestion) {
  return { ruleId, severity, questionNumber, message, evidence, suggestion };
}

// questions đã parse (có _num) + exam_text (để bắt câu rỗng parser đã lọc bỏ).
// Hỗ trợ đề nhiều phần GDPT 2018 (PHẦN I / PHẦN II / PHẦN III) đánh số lại từ Câu 1 ở mỗi phần.
export function checkNumbering(questions = [], examText = "", { questionType = "single" } = {}) {
  const issues = [];
  const sections = assignQuestionSections(questions, examText, questionType);
  const bySec = new Map();
  questions.forEach((q, i) => {
    if (q._num == null) return;
    const sec = sections[i] ?? 0;
    if (!bySec.has(sec)) bySec.set(sec, new Map());
    const secCounts = bySec.get(sec);
    secCounts.set(q._num, (secCounts.get(q._num) || 0) + 1);
  });
  for (const secCounts of bySec.values()) {
    for (const [num, c] of secCounts) {
      if (c > 1) {
        issues.push(issue("NUM_DUP", "error", num,
          `Trùng số câu ${num} (${c} câu).`,
          `Số ${num} xuất hiện ${c} lần trong cùng phần đề.`,
          "Đánh lại số thứ tự liên tục trước khi chấm/tính điểm."));
      }
    }
  }
  for (const secCounts of bySec.values()) {
    const rawKeys = [...secCounts.keys()];
    const hasDecimal = rawKeys.some((k) => typeof k === "string" && k.includes("."));
    if (hasDecimal) {
      const parsed = rawKeys
        .map((k) => {
          const m = String(k).match(/^(\d+)\.(\d+)$/);
          return m ? { raw: k, major: Number(m[1]), minor: Number(m[2]) } : { raw: k, major: Number(k), minor: 0 };
        })
        .filter((x) => Number.isFinite(x.major))
        .sort((a, b) => a.major - b.major || a.minor - b.minor);
      for (let i = 1; i < parsed.length; i++) {
        const prev = parsed[i - 1];
        const cur = parsed[i];
        if (cur.major === prev.major && cur.minor !== prev.minor + 1) {
          issues.push(issue("NUM_GAP", "warning", cur.raw,
            `Nhảy số từ câu ${prev.raw} sang câu ${cur.raw}.`,
            `Thiếu các số ${prev.major}.${prev.minor + 1}–${cur.major}.${cur.minor - 1} trong dãy đánh số.`,
            "Nếu bỏ câu chủ ý thì bỏ qua; nếu thiếu câu thật thì bổ sung."));
          break;
        }
      }
      continue;
    }
    const ords = rawKeys.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
    for (let i = 1; i < ords.length; i++) {
      if (ords[i] !== ords[i - 1] + 1) {
        issues.push(issue("NUM_GAP", "warning", ords[i],
          `Nhảy số từ câu ${ords[i - 1]} sang câu ${ords[i]}.`,
          `Thiếu các số ${ords[i - 1] + 1}–${ords[i] - 1} trong dãy đánh số.`,
          "Nếu bỏ câu chủ ý thì bỏ qua; nếu thiếu câu thật thì bổ sung."));
        break; // chỉ báo 1 lần mỗi phần để khỏi spam
      }
    }
  }
  // Câu rỗng: block đánh số có dấu phân cách nhưng không còn nội dung
  // (vd "Câu 5:" trơ trụi). Mảnh vụn split ("Câu 2" không dấu phân cách) thì bỏ qua.
  if (examText && String(examText).trim()) {
    const blocks = splitQuestionBlocks(String(examText));
    for (const block of blocks) {
      const m = block.match(/^\s*(Câu|Bài|Question)?\s*(\d+(?:\.\d+)?)([\s.):]*)/i);
      if (!m) continue;
      const body = block.slice(m[0].length).trim();
      if (!body && /[.):]/.test(m[3] || "")) {
        const qNum = m[2].includes(".") ? m[2] : Number(m[2]);
        issues.push(issue("Q_EMPTY", "error", qNum,
          `Câu ${m[2]} không có nội dung.`,
          `Sau số câu ${m[2]} không còn chữ nào.`,
          "Bổ sung nội dung câu hỏi hoặc xóa số câu thừa."));
      }
    }
  }
  return issues;
}

// ANS_REF_MISSING (error): bảng đáp án cuối đề trỏ tới số câu không tồn tại.
// answerKey: { [num]: "A" } — ví dụ parse từ đoạn "Đáp án: 1A 2B ..." truyền vào.
export function checkAnswerRefs(answerKey = {}, existingNums = []) {
  const issues = [];
  const set = new Set(existingNums.map(String));
  for (const [numStr, ans] of Object.entries(answerKey)) {
    const key = String(numStr);
    if (!set.has(key)) {
      const num = key.includes(".") ? key : Number(key);
      issues.push(issue("ANS_REF_MISSING", "error", num,
        `Đáp án trỏ tới câu ${num} không tồn tại trong đề.`,
        `Bảng đáp án ghi câu ${num} = ${ans} nhưng đề không có câu này.`,
        "Sửa số câu trong bảng đáp án hoặc bổ sung câu còn thiếu."));
    }
  }
  return issues;
}

// Parse bảng đáp án cuối đề (best-effort). CHỈ parse phần sau tiêu đề đáp án
// ("Đáp án"/"Answer key"/"Bảng đáp án") để khỏi nhận nhầm nội dung câu hỏi
// (vd "Câu 2: Dung..." sẽ thành {2:"D"} nếu quét thô). Không thấy tiêu đề thì
// trả {} để caller ghi skippedChecks thay vì đoán.
export function parseAnswerTable(text = "") {
  const src = String(text ?? "");
  const lines = src.split("\n");
  const headerIndices = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^(đáp án|dap an|answer\s*key|bảng đáp án|bang dap an)\b/i.test(lines[i].trim())) {
      headerIndices.push(i);
    }
  }
  if (!headerIndices.length) return {};

  // Xác định vị trí dòng đầu của block câu hỏi cuối cùng trong phần đề (trước rubric)
  // để khi lùi lên các tiêu đề Đáp án trước đó, không lấn ngược vào phần câu hỏi.
  let lastQStartLine = 0;
  const bodyLineCount = stripExamRubricFooter(src).split("\n").length;
  const blocks = contentBlocks(src);
  if (blocks.length > 0) {
    const firstLineLastBlk = blocks[blocks.length - 1].split("\n")[0].trim();
    if (firstLineLastBlk) {
      for (let i = Math.min(lines.length, bodyLineCount) - 1; i >= 0; i--) {
        if (lines[i].trim().includes(firstLineLastBlk.slice(0, 40))) {
          lastQStartLine = i;
          break;
        }
      }
    }
  }

  const scanFrom = (start, endExclusive) => {
    const out = {};
    const headerRest = lines[start].trim().replace(/^(đáp án|dap an|answer\s*key|bảng đáp án|bang dap an)\s*[:\-]?\s*/i, "");
    const scanLines = [headerRest, ...lines.slice(start + 1, Math.min(endExclusive, start + 150))];
    let found = 0;
    for (const line of scanLines) {
      const t = line.trim();
      if (!t) continue; // bảng đáp án hay cách dòng
      if (found >= 120) break;
      // Dạng 1: cả dòng là 1 đáp án — "Câu 1: A" / "1.1: A" / "2-B".
      const m = t.match(/^(?:câu\s*)?(\d{1,3}(?:\.\d{1,2})?)\s*[:\-.)]\s*([A-Fa-f])\s*$/i);
      if (m) { out[m[1].includes(".") ? m[1] : Number(m[1])] = m[2].toUpperCase(); found++; continue; }
      // Dạng 2: dãy compact "1A 2B 3C" / "1. A  2. B" / "1.1 A 1.2 B" / "1-A, 2-B" — cả dòng chỉ gồm token đáp án.
      const toks = t.replace(/(\d{1,3}(?:\.\d{1,2})?)[:\-.)]?\s+([A-Fa-f])(?=\s|$|[,;])/gi, "$1$2").split(/[\s,;]+/).filter(Boolean);
      if (toks.length && toks.every((tok) => /^(\d{1,3}(?:\.\d{1,2})?)[:\-.)]?([A-Fa-f])$/i.test(tok))) {
        for (const tok of toks) {
          const mm = tok.match(/^(\d{1,3}(?:\.\d{1,2})?)[:\-.)]?([A-Fa-f])$/i);
          out[mm[1].includes(".") ? mm[1] : Number(mm[1])] = mm[2].toUpperCase();
          found++;
        }
      }
      // Dòng khác (câu chữ, số liệu): bỏ qua, không đoán.
    }
    return { out, found };
  };

  for (let hi = 0; hi < headerIndices.length; hi++) {
    const start = headerIndices[hi];
    // Luôn quét tiêu đề Đáp án cuối cùng; nếu trả về 0 mục, tiếp tục lùi lên các tiêu đề Đáp án phía trên nhưng vẫn sau block câu hỏi cuối.
    if (hi > 0 && start <= lastQStartLine) break;
    const endLimit = hi === 0 ? lines.length : headerIndices[hi - 1];
    const { out, found } = scanFrom(start, endLimit);
    if (found > 0) return out;
  }
  return {};
}
