// Chương trình môn học (mục lục SGK) — dùng để KIỂM TRA ĐỘ PHỦ đề thi, KHÔNG phải RAG.
//
// VÌ SAO có module này:
// - RAG cần TOÀN VĂN sách, mà SGK là tài liệu có bản quyền (không nạp để bán).
// - Nhưng MỤC LỤC (tên chủ đề + tên bài) là thông tin danh mục, không phải nội dung tác phẩm,
//   dùng để đối chiếu chương trình thì không vướng bản quyền.
// - Nó bắt được một lỗi GV hay mắc: soạn câu hỏi về nội dung CHƯA DẠY hoặc ngoài chương trình.
//
// Mở rộng đa môn THPT: hỗ trợ nạp động từ thư mục `backend/data/syllabus/*.json`
// hoặc qua API admin `/api/admin/syllabus`, đồng thời giữ seed `Tin học 10` trong DB.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { db } from "../../db/db.js";
import { normKey } from "./keys.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SYLLABUS_DIR = path.join(HERE, "..", "..", "..", "data", "syllabus");

// Mục lục SGK Tin học 10 (bộ dùng thực tế năm 2026, 6 chủ đề / 34 bài).
const TIN_HOC_10 = [
  [1, "Máy tính và xã hội tri thức", [
    [1, "Thông tin và xử lí thông tin"],
    [2, "Vai trò của thiết bị thông minh và tin học đối với xã hội"],
    [3, "Một số kiểu dữ liệu và dữ liệu văn bản"],
    [4, "Hệ nhị phân và dữ liệu số nguyên"],
    [5, "Dữ liệu lôgic"],
    [6, "Dữ liệu âm thanh và hình ảnh"],
    [7, "Thực hành sử dụng thiết bị số thông dụng"],
  ]],
  [2, "Mạng máy tính và Internet", [
    [8, "Mạng máy tính trong cuộc sống hiện đại"],
    [9, "An toàn trên không gian mạng"],
    [10, "Thực hành khai thác tài nguyên trên Internet"],
  ]],
  [3, "Đạo đức, pháp luật và văn hóa trong môi trường số", [
    [11, "Ứng xử trên môi trường số"],
  ]],
  [4, "Ứng dụng tin học", [
    [12, "Phần mềm thiết kế đồ họa"],
    [13, "Bổ sung các đối tượng đồ họa"],
    [14, "Làm việc với đối tượng đường và văn bản"],
    [15, "Hoàn thiện hình ảnh đồ họa"],
  ]],
  [5, "Giải quyết vấn đề với sự trợ giúp của máy tính", [
    [16, "Ngôn ngữ lập trình bậc cao và Python"],
    [17, "Biến và lệnh gán"],
    [18, "Các lệnh vào ra đơn giản"],
    [19, "Câu lệnh rẽ nhánh IF"],
    [20, "Câu lệnh lặp FOR"],
    [21, "Câu lệnh lặp WHILE"],
    [22, "Kiểu dữ liệu danh sách"],
    [23, "Một số lệnh làm việc với dữ liệu danh sách"],
    [24, "Xâu kí tự"],
    [25, "Một số lệnh làm việc với xâu kí tự"],
    [26, "Hàm trong Python"],
    [27, "Tham số của hàm"],
    [28, "Phạm vi của biến"],
    [29, "Nhận biết lỗi chương trình"],
    [30, "Kiểm thử và gỡ lỗi chương trình"],
    [31, "Thực hành viết chương trình đơn giản"],
    [32, "Ôn tập lập trình Python"],
  ]],
  [6, "Hướng nghiệp với Tin học", [
    [33, "Nghề thiết kế đồ họa máy tính"],
    [34, "Nghề phát triển phần mềm"],
  ]],
];

const SEEDS = [{
  subject: "Tin học", grade: "10", book_series: null, chapters: TIN_HOC_10,
}];

// Nhập mục lục mặc định 1 lần; chạy lại không nhân bản.
export function seedSyllabus() {
  const now = new Date().toISOString();
  const exists = db.prepare("SELECT 1 FROM syllabus WHERE subject=? AND grade=? LIMIT 1").get("Tin học", "10");
  if (exists) return { seeded: 0, skipped: true };
  const ins = db.prepare(
    "INSERT INTO syllabus(id,subject,grade,book_series,chapter_no,chapter_title,lesson_no,lesson_title,created_at) VALUES(?,?,?,?,?,?,?,?,?)"
  );
  let n = 0;
  db.exec("BEGIN");
  try {
    for (const s of SEEDS) {
      for (const [cno, ctitle, lessons] of s.chapters) {
        for (const [lno, ltitle] of lessons) {
          ins.run(`${s.subject}-${s.grade}-${cno}-${lno}`, s.subject, s.grade, s.book_series, cno, ctitle, lno, ltitle, now);
          n++;
        }
      }
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return { seeded: n, skipped: false };
}

const cache = new Map();
let seeded = false;
let jsonIndex = null;

function ensureSeeded() {
  if (seeded) return;
  seeded = true;
  try {
    seedSyllabus();
  } catch (e) {
    console.error("[syllabus] nạp mục lục lỗi (không chặn kiểm tra đề):", e?.message || e);
  }
}

function key(subject, grade, bookSeries = "") {
  return `${normKey(subject)}|${normKey(grade)}|${normKey(bookSeries)}`;
}

// Chuẩn hoá 1 file JSON syllabus thành rows giống bảng DB.
function rowsFromJsonSpec(spec) {
  if (!spec || !spec.subject || !spec.grade || !Array.isArray(spec.chapters)) return [];
  const rows = [];
  for (const ch of spec.chapters) {
    const cno = Number(ch.chapter_no ?? ch[0]);
    const ctitle = String(ch.chapter_title ?? ch[1] ?? "");
    const lessons = Array.isArray(ch.lessons) ? ch.lessons : (Array.isArray(ch[2]) ? ch[2] : []);
    if (!Number.isFinite(cno)) continue;
    if (!lessons.length) {
      rows.push({ chapter_no: cno, chapter_title: ctitle, lesson_no: 0, lesson_title: "" });
      continue;
    }
    for (const ls of lessons) {
      const lno = Number(ls.lesson_no ?? ls[0]);
      const ltitle = String(ls.lesson_title ?? ls[1] ?? "");
      if (!Number.isFinite(lno)) continue;
      rows.push({ chapter_no: cno, chapter_title: ctitle, lesson_no: lno, lesson_title: ltitle });
    }
  }
  return rows;
}

function loadJsonSyllabi() {
  if (jsonIndex) return jsonIndex;
  jsonIndex = new Map();
  if (!fs.existsSync(SYLLABUS_DIR)) return jsonIndex;
  try {
    for (const file of fs.readdirSync(SYLLABUS_DIR)) {
      if (!file.endsWith(".json") || file === "schema.example.json") continue;
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(SYLLABUS_DIR, file), "utf8"));
        const list = Array.isArray(raw) ? raw : [raw];
        for (const item of list) {
          const rows = rowsFromJsonSpec(item);
          if (!rows.length) continue;
          const k = key(item.subject, item.grade, item.book_series || "");
          const entry = {
            subject: item.subject,
            grade: String(item.grade),
            book_series: item.book_series || null,
            rows,
          };
          jsonIndex.set(k, entry);
          const fallbackKey = key(item.subject, item.grade, "");
          if (item.book_series && !jsonIndex.has(fallbackKey)) {
            jsonIndex.set(fallbackKey, entry);
          }
        }
      } catch (e) {
        console.error(`[syllabus] bỏ qua file lỗi ${file}:`, e?.message || e);
      }
    }
  } catch { /* ignore */ }
  return jsonIndex;
}

function buildInfo(rows) {
  if (!rows || !rows.length) return null;
  const lessonNums = rows.map((r) => r.lesson_no).filter((n) => Number.isFinite(n) && n > 0);
  return {
    subjects: rows,
    maxChapter: Math.max(...rows.map((r) => r.chapter_no)),
    maxLesson: lessonNums.length ? Math.max(...lessonNums) : 0,
  };
}

// Đọc 1 lần rồi cache trong bộ nhớ (rules chạy cho từng câu, không query DB mỗi câu).
export function syllabusFor(subject, grade, bookSeries = "") {
  if (!subject || !grade) return null;
  ensureSeeded();
  const sStr = String(subject).trim();
  const gStr = String(grade).trim();
  const bStr = String(bookSeries || "").trim();
  const k = key(sStr, gStr, bStr);
  if (cache.has(k)) return cache.get(k);

  // 1. Ưu tiên DB (nếu có bản ghi khớp môn/lớp theo normKey)
  const allDbRows = db.prepare(
    "SELECT subject, grade, chapter_no, chapter_title, lesson_no, lesson_title, book_series FROM syllabus ORDER BY chapter_no, lesson_no"
  ).all();
  const sKey = normKey(sStr);
  const gKey = normKey(gStr);
  const dbRows = allDbRows.filter((r) => normKey(r.subject) === sKey && normKey(r.grade) === gKey);
  if (dbRows.length) {
    const matched = bStr
      ? dbRows.filter((r) => !r.book_series || normKey(r.book_series) === normKey(bStr))
      : dbRows;
    const info = buildInfo(matched.length ? matched : dbRows);
    cache.set(k, info);
    return info;
  }

  // 2. Fallback: thư mục JSON động backend/data/syllabus/*.json
  const jMap = loadJsonSyllabi();
  const entry = jMap.get(key(sStr, gStr, bStr)) || jMap.get(key(sStr, gStr, ""));
  const info = entry ? buildInfo(entry.rows) : null;
  cache.set(k, info);
  return info;
}

// Cho admin nạp hoặc cập nhật mục lục qua API mà không đụng file cứng.
export function upsertSyllabusJson(spec) {
  const rows = rowsFromJsonSpec(spec);
  if (!spec?.subject || !spec?.grade || !rows.length) {
    const e = new Error("Thiếu subject, grade hoặc chapters hợp lệ.");
    e.code = "BAD_SYLLABUS"; e.status = 400;
    throw e;
  }
  fs.mkdirSync(SYLLABUS_DIR, { recursive: true });
  const slug = `${normKey(spec.subject)}_${normKey(spec.grade)}${spec.book_series ? `_${normKey(spec.book_series)}` : ""}.json`;
  const filePath = path.join(SYLLABUS_DIR, slug);
  fs.writeFileSync(filePath, JSON.stringify({
    subject: String(spec.subject).trim(),
    grade: String(spec.grade).trim(),
    book_series: spec.book_series ? String(spec.book_series).trim() : null,
    chapters: spec.chapters,
  }, null, 2), "utf8");
  clearSyllabusCache();
  return { file: slug, chapters: new Set(rows.map((r) => r.chapter_no)).size, lessons: rows.filter((r) => r.lesson_no > 0).length };
}

export function listAvailableSyllabi() {
  ensureSeeded();
  const out = [];
  const seen = new Set();
  for (const r of db.prepare(
    "SELECT subject, grade, book_series, COUNT(DISTINCT chapter_no) AS chapters, COUNT(*) AS lessons FROM syllabus GROUP BY subject, grade, book_series"
  ).all()) {
    const k = key(r.subject, r.grade, r.book_series || "");
    seen.add(k);
    out.push({ subject: r.subject, grade: r.grade, book_series: r.book_series || null, chapters: r.chapters, lessons: r.lessons, source: "db" });
  }
  for (const [k, v] of loadJsonSyllabi().entries()) {
    const canonicalKey = key(v.subject, v.grade, v.book_series || "");
    if (k !== canonicalKey || seen.has(canonicalKey)) continue;
    seen.add(canonicalKey);
    out.push({
      subject: v.subject,
      grade: v.grade,
      book_series: v.book_series,
      chapters: new Set(v.rows.map((r) => r.chapter_no)).size,
      lessons: v.rows.filter((r) => r.lesson_no > 0).length,
      source: "json",
    });
  }
  return out;
}

export function clearSyllabusCache() {
  cache.clear();
  jsonIndex = null;
}
