// Phân tích cấu trúc & ma trận toàn đề theo Công văn 7991/BGDĐT-GDTrH:
// - Phân loại mức độ nhận thức: Biết (40%) - Hiểu (30%) - Vận dụng (30%)
// - Thống kê dạng thức câu hỏi: Nhiều lựa chọn, Đúng-Sai, Trả lời ngắn, Tự luận
// - Thống kê độ phủ chương/chủ đề theo syllabus/*.json và cảnh báo mất cân đối.
import { detectQuestionKind } from "../parser/parser.js";

const VAN_DUNG_RE = /(?:vận\s+dụng|chứng\s+minh|tối\s+ưu|thiết\s+kế|xây\s+dựng|đề\s+xuất|viết\s+(?:chương\s+trình|hàm|đoạn)|biện\s+luận|tìm\s+(?:giá\s+trị|x|y|m)(?![\p{L}\d])|giải\s+(?:bài\s+toán|phương\s+trình|hệ)|tính\s+(?:giá\s+trị|tổng|tích|xác\s+suất|diện\s+tích|thể\s+tích|vận\s+tốc|công\s+suất)|bao\s+nhiêu\s+(?:cách|nghiệm|giá\s+trị|giây|mét|kg|bit|byte))/iu;
const HIEU_RE = /(?:giải\s+thích|vì\s+sao|tại\s+sao|so\s+sánh|phân\s+biệt|ý\s+nghĩa|mối\s+liên\s+hệ|nhận\s+xét|suy\s+ra|chuyển\s+đổi|biểu\s+diễn|tóm\s+tắt|phân\s+tích|khẳng\s+định\s+nào\s+(?:đúng|sai)|phát\s+biểu\s+nào\s+(?:đúng|sai))/i;
const BIET_RE = /(?:là\s+gì|nêu\s+|kể\s+tên|nhận\s+biết|định\s+nghĩa|khái\s+niệm|chỉ\s+ra|thuộc\s+loại|kí\s+hiệu|ký\s+hiệu|đơn\s+vị\s+(?:nào|là)|năm\s+nào|ở\s+đâu|khi\s+nào|(?<![\p{L}])ai\s+là(?![\p{L}])|tác\s+giả|gồm\s+(?:mấy|những))/iu;

const STOP_WORDS = new Set([
  "bai", "chuong", "chu", "de", "muc", "phan", "cua", "va", "cac", "nhung",
  "trong", "tren", "duoi", "ve", "cho", "voi", "mot", "so", "hoc", "mon",
  "thuc", "hanh", "on", "tap", "khai", "niem", "co", "ban", "unit", "the", "and",
]);

function normTokens(str = "") {
  return String(str || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
}

/**
 * Phân loại mức độ nhận thức theo thang Bloom/CV 7991 ("biết" | "hiểu" | "vận dụng").
 */
export function classifyCognitiveLevel(q = {}) {
  const existing = String(q.cognitive_level || "").trim().toLowerCase();
  if (existing === "biết" || existing === "hiểu" || existing === "vận dụng") {
    return existing;
  }
  const text = `${q.content || ""} ${q.explanation || ""}`;
  if (VAN_DUNG_RE.test(text)) return "vận dụng";
  if (HIEU_RE.test(text)) return "hiểu";
  if (BIET_RE.test(text)) return "biết";
  // Câu tính toán có số liệu hoặc tự luận dài thường ở mức hiểu/vận dụng (loại trừ ngày/tháng/năm và khoảng năm 4 chữ số)
  const mathScan = String(q.content || "")
    .replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g, " ")
    .replace(/\b(?:1\d{3}|20\d{2})\s*[-–—]\s*(?:1\d{3}|20\d{2})\b/g, " ");
  if (/\d+\s*[+\-*/^=]\s*\d+/.test(mathScan)) return "vận dụng";
  return "biết";
}

function parseRomanNumeral(str = "") {
  const s = String(str).toUpperCase().trim();
  const map = { I: 1, V: 5, X: 10, L: 50 };
  let total = 0;
  for (let i = 0; i < s.length; i++) {
    const cur = map[s[i]];
    const next = map[s[i + 1]];
    if (!cur) return NaN;
    total += next && cur < next ? -cur : cur;
  }
  return total;
}

/**
 * Ánh xạ câu hỏi vào chương trong syllabus (nếu có dấu hiệu rõ ràng).
 */
export function matchQuestionChapter(q = {}, syllabus = null) {
  const rows = syllabus?.subjects || [];
  if (!rows.length) return null;
  const text = `${q.content || ""} ${q.opt_a || ""} ${q.opt_b || ""} ${q.opt_c || ""} ${q.opt_d || ""}`;

  // 1. Khớp tường minh "Chương N / Chương II", "Chủ đề N / Chủ đề II", "Unit N", hoặc "Bài N"
  // Số La Mã chỉ khớp IN HOA và có ranh giới Unicode để tránh "unit is" -> Chương 1 hay "chương vừa" -> Chương 5.
  const chNumMatch = text.match(/(?<![\p{L}])(?:chương|chủ\s*đề|unit)\s+(\d+)(?![\p{L}\d])/iu);
  const chRomMatch = !chNumMatch
    ? text.match(/(?<![\p{L}])(?:[cC][hH][ưƯ][ơƠ][nN][gG]|[cC][hH][ủỦ]\s*[đĐ][ềỀ]|[uU][nN][iI][tT])\s+([IVX]+)(?![\p{L}\d])/u)
    : null;
  const chRaw = chNumMatch?.[1] || chRomMatch?.[1] || null;
  if (chRaw) {
    const cno = /^\d+$/.test(chRaw) ? Number(chRaw) : parseRomanNumeral(chRaw);
    if (Number.isFinite(cno)) {
      const found = rows.find((r) => r.chapter_no === cno);
      if (found) return { chapter_no: found.chapter_no, chapter_title: found.chapter_title };
    }
  }
  const lsMatch = text.match(/(?<![\p{L}])bài\s+(\d+)(?![\p{L}\d])/iu);
  if (lsMatch) {
    const lno = Number(lsMatch[1]);
    const found = rows.find((r) => r.lesson_no === lno);
    if (found) return { chapter_no: found.chapter_no, chapter_title: found.chapter_title };
  }

  // 2. Khớp từ khóa tiêu đề bài/chương (yêu cầu >= 2 token trùng để tránh đoán bừa)
  const qTokens = new Set(normTokens(text));
  if (qTokens.size < 2) return null;

  const chapterScores = new Map();
  for (const r of rows) {
    const titleTokens = normTokens(`${r.chapter_title || ""} ${r.lesson_title || ""}`);
    let hits = 0;
    for (const t of new Set(titleTokens)) {
      if (qTokens.has(t)) hits++;
    }
    if (hits >= 2) {
      const prev = chapterScores.get(r.chapter_no);
      if (!prev || hits > prev.hits) {
        chapterScores.set(r.chapter_no, { chapter_no: r.chapter_no, chapter_title: r.chapter_title, hits });
      }
    }
  }
  if (!chapterScores.size) return null;
  const best = [...chapterScores.values()].sort((a, b) => b.hits - a.hits)[0];
  return { chapter_no: best.chapter_no, chapter_title: best.chapter_title };
}

function pct(count, total) {
  return total > 0 ? Math.round((count / total) * 100) : 0;
}

/**
 * Phân tích ma trận & cấu trúc toàn đề theo CV 7991/BGDĐT-GDTrH.
 */
export function analyzeExamMatrix(questions = [], _check = {}, syllabus = null) {
  const total = questions.length;
  const cogCounts = { "biết": 0, "hiểu": 0, "vận dụng": 0 };
  const kindCounts = { mcq: 0, true_false: 0, short_answer: 0, essay: 0 };
  const chapterMap = new Map();
  let unmappedCount = 0;

  for (const q of questions) {
    const level = classifyCognitiveLevel(q);
    cogCounts[level] = (cogCounts[level] || 0) + 1;

    const rawKind = q.question_kind || detectQuestionKind(q);
    const kind = Object.hasOwn(kindCounts, rawKind)
      ? rawKind
      : (rawKind === "choice" || rawKind === "single" || rawKind === "multi" ? "mcq" : "essay");
    kindCounts[kind] = (kindCounts[kind] || 0) + 1;

    const hasExplicitChapter = q.chapter_no != null && q.chapter_no !== "" && Number.isFinite(Number(q.chapter_no));
    const ch = hasExplicitChapter
      ? { chapter_no: Number(q.chapter_no), chapter_title: syllabus?.subjects?.find((r) => r.chapter_no === Number(q.chapter_no))?.chapter_title || `Chương ${Number(q.chapter_no)}` }
      : matchQuestionChapter(q, syllabus);

    if (ch) {
      const cur = chapterMap.get(ch.chapter_no) || { chapter_no: ch.chapter_no, chapter_title: ch.chapter_title, count: 0 };
      cur.count += 1;
      chapterMap.set(ch.chapter_no, cur);
    } else {
      unmappedCount += 1;
    }
  }

  const cognitive = {
    "biết": { count: cogCounts["biết"], pct: pct(cogCounts["biết"], total) },
    "hiểu": { count: cogCounts["hiểu"], pct: pct(cogCounts["hiểu"], total) },
    "vận dụng": { count: cogCounts["vận dụng"], pct: pct(cogCounts["vận dụng"], total) },
    target: { "biết": 40, "hiểu": 30, "vận dụng": 30 },
  };

  const chapters = [...chapterMap.values()]
    .sort((a, b) => a.chapter_no - b.chapter_no)
    .map((c) => ({ ...c, pct: pct(c.count, total) }));

  const warnings = [];
  if (total >= 4) {
    if (cognitive["vận dụng"].count === 0) {
      warnings.push({
        code: "THIEU_VAN_DUNG",
        severity: "review",
        title: "Thiếu câu hỏi mức Vận dụng (CV 7991)",
        detail: `Đề có ${total} câu nhưng chưa có câu nào ở mức Vận dụng (tham chiếu CV 7991: ~30%).`,
      });
    }
    if (cognitive["biết"].pct > 60) {
      warnings.push({
        code: "LECH_NHAN_BIET",
        severity: "review",
        title: "Tỉ lệ câu mức Biết cao hơn chuẩn CV 7991",
        detail: `Mức Biết chiếm ${cognitive["biết"].pct}% (${cognitive["biết"].count}/${total} câu), vượt ngưỡng tham chiếu 40%.`,
      });
    }
    if (cognitive["biết"].count === 0) {
      warnings.push({
        code: "THIEU_BIET",
        severity: "hint",
        title: "Thiếu câu hỏi mức Biết",
        detail: `Đề chưa có câu mức Nhận biết (tham chiếu CV 7991: ~40%).`,
      });
    }
  }

  const mappedTotal = total - unmappedCount;
  const totalSyllabusChapters = syllabus?.subjects ? new Set(syllabus.subjects.map((r) => r.chapter_no)).size : 0;
  if (mappedTotal >= 4 && totalSyllabusChapters >= 2 && chapters.length > 0) {
    const top = [...chapters].sort((a, b) => b.count - a.count)[0];
    if (top.count / mappedTotal >= 0.7) {
      warnings.push({
        code: "DON_CHUONG",
        severity: "hint",
        title: "Đề tập trung quá nhiều vào một chương",
        detail: `${top.count}/${mappedTotal} câu đã nhận diện thuộc Chương ${top.chapter_no} (${top.chapter_title}).`,
      });
    }
  }

  return {
    standard: "CV 7991/BGDĐT-GDTrH",
    total_questions: total,
    cognitive,
    question_kinds: kindCounts,
    chapters,
    unmapped_count: unmappedCount,
    total_syllabus_chapters: totalSyllabusChapters,
    warnings,
    status: warnings.length === 0 ? "balanced" : "needs_review",
  };
}
