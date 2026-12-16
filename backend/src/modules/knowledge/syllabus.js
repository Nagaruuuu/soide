// Chương trình môn học (mục lục SGK) — dùng để KIỂM TRA ĐỘ PHỦ đề thi, KHÔNG phải RAG.
// Hỗ trợ nạp động từ cả BUILTIN_SYLLABUS_DIR (backend/data/syllabus) và
// CUSTOM_SYLLABUS_DIR (ghi từ API admin hoặc SYLLABUS_DIR / cạnh DATABASE_PATH),
// trong đó CUSTOM_SYLLABUS_DIR được ưu tiên khi đọc và nhận bản ghi mới.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { db } from "../../db/db.js";
import { normKey } from "./keys.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_DATA_DIR = path.resolve(HERE, "..", "..", "..", "data");
export const BUILTIN_SYLLABUS_DIR = path.join(BACKEND_DATA_DIR, "syllabus");

function resolveCustomSyllabusDir() {
  if (process.env.SYLLABUS_DIR && String(process.env.SYLLABUS_DIR).trim()) {
    return path.resolve(String(process.env.SYLLABUS_DIR).trim());
  }
  const configuredDbPath = process.env.DATABASE_PATH;
  if (configuredDbPath && String(configuredDbPath).trim()) {
    const absDb = path.isAbsolute(configuredDbPath)
      ? path.resolve(configuredDbPath)
      : path.resolve(process.cwd(), configuredDbPath);
    const dbDir = path.dirname(absDb);
    const rel = path.relative(BACKEND_DATA_DIR, dbDir);
    const insideBackendData = rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
    if (!insideBackendData) {
      return path.join(dbDir, "syllabus");
    }
  }
  return BUILTIN_SYLLABUS_DIR;
}

export const CUSTOM_SYLLABUS_DIR = resolveCustomSyllabusDir();
export const SYLLABUS_DIR = CUSTOM_SYLLABUS_DIR;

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

const MAX_CACHE_ENTRIES = 500;
const cache = new Map();
let seeded = false;
let jsonIndex = null;
let jsonIndexDir = null;

function cacheSet(k, v) {
  if (cache.size >= MAX_CACHE_ENTRIES && !cache.has(k)) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
  cache.set(k, v);
}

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

function loadDirInto(dir, targetMap, { overwriteFallback = false } = {}) {
  if (!dir || !fs.existsSync(dir)) return;
  try {
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith(".json") || file === "schema.example.json") continue;
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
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
          targetMap.set(k, entry);
          const fallbackKey = key(item.subject, item.grade, "");
          if (item.book_series && (overwriteFallback || !targetMap.has(fallbackKey))) {
            targetMap.set(fallbackKey, entry);
          }
        }
      } catch (e) {
        console.error(`[syllabus] bỏ qua file lỗi ${file}:`, e?.message || e);
      }
    }
  } catch { /* ignore */ }
}

function loadJsonSyllabi() {
  const customDir = resolveCustomSyllabusDir();
  if (jsonIndex && jsonIndexDir === customDir) return jsonIndex;
  jsonIndex = new Map();
  jsonIndexDir = customDir;
  // Đọc builtin trước, custom sau để CUSTOM_SYLLABUS_DIR luôn được ưu tiên.
  loadDirInto(BUILTIN_SYLLABUS_DIR, jsonIndex, { overwriteFallback: false });
  if (path.resolve(customDir) !== path.resolve(BUILTIN_SYLLABUS_DIR)) {
    loadDirInto(customDir, jsonIndex, { overwriteFallback: true });
  }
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
  const customDir = resolveCustomSyllabusDir();
  if (jsonIndexDir && jsonIndexDir !== customDir) {
    clearSyllabusCache();
  }
  const sStr = String(subject).trim();
  const gStr = String(grade).trim();
  const bStr = String(bookSeries || "").trim();
  const k = key(sStr, gStr, bStr);
  if (cache.has(k)) return cache.get(k);

  const allDbRows = db.prepare(
    "SELECT subject, grade, chapter_no, chapter_title, lesson_no, lesson_title, book_series FROM syllabus ORDER BY chapter_no, lesson_no"
  ).all();
  const sKey = normKey(sStr);
  const gKey = normKey(gStr);
  const bKey = normKey(bStr);

  const dbRows = allDbRows.filter((r) => normKey(r.subject) === sKey && normKey(r.grade) === gKey);
  const dbExact = bKey ? dbRows.filter((r) => r.book_series && normKey(r.book_series) === bKey) : [];
  const dbGeneric = dbRows.filter((r) => !r.book_series);

  const jMap = loadJsonSyllabi();
  const jsonExactEntry = bKey ? jMap.get(key(sStr, gStr, bStr)) : null;
  const jsonExact = jsonExactEntry && jsonExactEntry.book_series && normKey(jsonExactEntry.book_series) === bKey
    ? jsonExactEntry
    : null;
  const jsonGeneric = jMap.get(key(sStr, gStr, "")) || null;

  // Ưu tiên khớp chính xác (subject, grade, book_series) trên CẢ DB lẫn JSON
  // trước khi lùi về bản chung book_series=null (tránh DB seed che khuất JSON đúng bộ sách).
  let chosenRows = null;
  if (bKey) {
    if (dbExact.length) chosenRows = dbExact;
    else if (jsonExact) chosenRows = jsonExact.rows;
    else if (dbGeneric.length) chosenRows = dbGeneric;
    else if (jsonGeneric) chosenRows = jsonGeneric.rows;
    else if (dbRows.length) chosenRows = dbRows;
  } else {
    if (dbGeneric.length) chosenRows = dbGeneric;
    else if (dbRows.length) chosenRows = dbRows;
    else if (jsonGeneric) chosenRows = jsonGeneric.rows;
  }

  const info = buildInfo(chosenRows);
  cacheSet(k, info);
  return info;
}

// Cho admin nạp hoặc cập nhật mục lục qua API mà không đụng file builtin.
export function upsertSyllabusJson(spec) {
  const rows = rowsFromJsonSpec(spec);
  const sKey = normKey(spec?.subject);
  const gKey = normKey(spec?.grade);
  if (!sKey || !gKey || !rows.length) {
    const e = new Error("Thiếu subject, grade hoặc chapters hợp lệ.");
    e.code = "BAD_SYLLABUS"; e.status = 400;
    throw e;
  }
  const targetDir = resolveCustomSyllabusDir();
  fs.mkdirSync(targetDir, { recursive: true });
  const bKey = spec.book_series ? normKey(spec.book_series) : "";
  const slug = `${sKey}_${gKey}${bKey ? `_${bKey}` : ""}.json`;
  const filePath = path.join(targetDir, slug);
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
  jsonIndexDir = null;
}
