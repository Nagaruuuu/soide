import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normKey } from "../modules/knowledge/keys.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(__dirname, "..", "..", "data");
fs.mkdirSync(dataDir, { recursive: true });
const dbPath = path.join(dataDir, "soide.db");

export const db = new DatabaseSync(dbPath);
// node --test chạy CÁC FILE test song song, tất cả mở cùng file DB.
// Không có busy_timeout thì ghi chồng -> "database is locked".
db.exec("PRAGMA busy_timeout = 10000;");

export function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users(
      id TEXT PRIMARY KEY, display_name TEXT,
      plan TEXT DEFAULT 'free', monthly_quota INTEGER DEFAULT 30, used_this_month INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS checks(
      id TEXT PRIMARY KEY, user_id TEXT, title TEXT, subject TEXT, grade TEXT,
      level_expect TEXT, group_kind TEXT, has_answer INTEGER DEFAULT 1,
      question_format TEXT DEFAULT 'choice',
      status TEXT DEFAULT 'created', created_at TEXT
    );    CREATE TABLE IF NOT EXISTS questions(
      id TEXT PRIMARY KEY, check_id TEXT, ord INTEGER, content TEXT,
      opt_a TEXT, opt_b TEXT, opt_c TEXT, opt_d TEXT, expected_answer TEXT, explanation TEXT,
      cognitive_level TEXT, ai_checked INTEGER DEFAULT 0, ai_skip_reason TEXT
    );
    CREATE TABLE IF NOT EXISTS findings(
      id TEXT PRIMARY KEY, question_id TEXT, severity TEXT, category TEXT, evidence TEXT,
      expected_answer TEXT, suggested_answer TEXT, fix_suggestion TEXT,
      confidence TEXT, verification_method TEXT, status TEXT DEFAULT 'pending',
      source_reference TEXT
    );
    CREATE TABLE IF NOT EXISTS decisions_log(
      id INTEGER PRIMARY KEY AUTOINCREMENT, question_id TEXT, finding_id TEXT, action TEXT, at TEXT
    );
    CREATE TABLE IF NOT EXISTS textbooks(
      id TEXT PRIMARY KEY, subject TEXT, grade TEXT, book_series TEXT, title TEXT,
      chapter_info TEXT, file_type TEXT, sha256 TEXT UNIQUE, chunk_count INTEGER DEFAULT 0, created_at TEXT
    );
    CREATE TABLE IF NOT EXISTS chunks(
      id TEXT PRIMARY KEY, textbook_id TEXT, ord INTEGER, content TEXT,
      chapter TEXT, page INTEGER, embedding TEXT, created_at TEXT
    );
    CREATE TABLE IF NOT EXISTS ai_cost_log(
      id INTEGER PRIMARY KEY AUTOINCREMENT, check_id TEXT, user_id TEXT, model TEXT,
      input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0,
      cost_usd REAL DEFAULT 0, at TEXT
    );
    CREATE TABLE IF NOT EXISTS syllabus(
      id TEXT PRIMARY KEY, subject TEXT, grade TEXT, book_series TEXT,
      chapter_no INTEGER, chapter_title TEXT, lesson_no INTEGER, lesson_title TEXT,
      created_at TEXT
    );
    CREATE TABLE IF NOT EXISTS citations(
      id TEXT PRIMARY KEY, question_id TEXT, ord INTEGER, textbook_id TEXT,
      title TEXT, chapter TEXT, page INTEGER, page_source TEXT DEFAULT 'real',
      score REAL, content TEXT, at TEXT
    );
  `);
  if (!db.prepare("SELECT 1 FROM users WHERE id=?").get("demo-teacher")) {
    db.prepare("INSERT INTO users(id, display_name) VALUES(?,?)").run("demo-teacher", "GV Demo");
  }
  // Migration: đề có kèm đáp án hay không (1 = có, 0 = không). DB cũ thiếu cột -> thêm.
  const cols = db.prepare("PRAGMA table_info(checks)").all().map((c) => c.name);
  if (!cols.includes("has_answer")) {
    db.exec("ALTER TABLE checks ADD COLUMN has_answer INTEGER DEFAULT 1");
  }
  // Migration: định dạng đề (choice = trắc nghiệm, essay = tự luận). Mặc định choice để tương thích cũ.
  if (!cols.includes("question_format")) {
    db.exec("ALTER TABLE checks ADD COLUMN question_format TEXT DEFAULT 'choice'");
  }
  // Migration A: phủ kín AI — đánh dấu câu nào đã được gọi AI, câu nào bị bỏ qua và
// vì sao (ngân sách câu, chưa có key, không đủ dữ liệu...). Không có cột này thì
// không thể nói thật với GV là bao nhiêu câu đã qua AI.
const qCols = db.prepare("PRAGMA table_info(questions)").all().map((c) => c.name);
if (!qCols.includes("cognitive_level")) {
  db.exec("ALTER TABLE questions ADD COLUMN cognitive_level TEXT");
}
if (!qCols.includes("ai_checked")) {
  db.exec("ALTER TABLE questions ADD COLUMN ai_checked INTEGER DEFAULT 0");
}
if (!qCols.includes("ai_skip_reason")) {
  db.exec("ALTER TABLE questions ADD COLUMN ai_skip_reason TEXT");
}

// Migration T17: findings.source_reference — trích dẫn SGK ngắn gắn vào cảnh báo
  // để báo cáo E in được "Nguồn đối chiếu" mà không cần sửa FE.
  const fCols = db.prepare("PRAGMA table_info(findings)").all().map((c) => c.name);
  if (!fCols.includes("source_reference")) {
    db.exec("ALTER TABLE findings ADD COLUMN source_reference TEXT");
  }
  // Migration T18: cột tháng để reset quota, tổng câu đã dùng (không reset).
  const userCols = db.prepare("PRAGMA table_info(users)").all().map((c) => c.name);
  if (!userCols.includes("quota_month")) {
    db.exec("ALTER TABLE users ADD COLUMN quota_month TEXT");
    db.prepare("UPDATE users SET quota_month=? WHERE quota_month IS NULL").run(new Date().toISOString().slice(0, 7));
  }
  if (!userCols.includes("used_ai_month")) {
    db.exec("ALTER TABLE users ADD COLUMN used_ai_month INTEGER DEFAULT 0");
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_q_check ON questions(check_id);
    CREATE INDEX IF NOT EXISTS idx_f_q ON findings(question_id);
    CREATE INDEX IF NOT EXISTS idx_chunks_book ON chunks(textbook_id);
    CREATE INDEX IF NOT EXISTS idx_books_meta ON textbooks(subject, grade, book_series);
    CREATE INDEX IF NOT EXISTS idx_cit_q ON citations(question_id);
    CREATE INDEX IF NOT EXISTS idx_syll ON syllabus(subject, grade);
    PRAGMA journal_mode=WAL;`);
  migrateChunkVectors();
  migrateBookTextSource();
  migrateCitationSource();
  migrateBookKeys(normKey);
  migrateIngestJobs();
  // Mục lục chương trình KHÔNG nạp ở đây để tránh phụ thuộc vòng db <-> syllabus;
  // nó tự nạp lazy lần đầu dùng (xem modules/knowledge/syllabus.js).
}

// Migration OCR: đánh dấu nguồn chữ của sách.
// `text_layer` = đọc thẳng từ PDF; `ocr` = nhận dạng từ ảnh trang.
// Cần để mọi trích dẫn từ sách OCR hiện cảnh báo "có thể sai chính tả"
// thay vì trình bày y như trích dẫn từ bản gốc.
function migrateBookTextSource() {
  const cols = db.prepare("PRAGMA table_info(textbooks)").all().map((c) => c.name);
  if (!cols.includes("text_source")) {
    db.exec("ALTER TABLE textbooks ADD COLUMN text_source TEXT DEFAULT 'text_layer'");
  }
}


// Cột `embedding` (TEXT JSON) CỐ Ý GIỮ LẠI -> rollback được nếu cần.
// Chunk cũ chưa biết số trang thật -> đánh dấu 'estimated' để UI không hứa nhầm.
// Migration T13: thêm cột vec (BLOB float32) + page_source cho chunks.
// Cột `embedding` (TEXT JSON) CỐ Ý GIỮ LẠI -> rollback được nếu cần.
// Chunk cũ chưa biết số trang thật -> đánh dấu 'estimated' để UI không hứa nhầm.
// Migration: citations ghi nhận nguồn chữ của sách (text_layer | ocr).
// UI cần cột này để hiện cảnh báo "đây là OCR, có thể sai chính tả".
// Thiếu nó thì trích dẫn sách OCR trông y hệt trích dẫn bản gốc -> GV tin nhầm.
// Migration: khoá chuẩn hoá để lọc môn/lớp không vỡ vì khác dấu/khoảng trắng.
function migrateBookKeys(normKey) {
  const cols = db.prepare("PRAGMA table_info(textbooks)").all().map((c) => c.name);
  for (const c of ["subject_key", "grade_key", "book_series_key"]) {
    if (!cols.includes(c)) db.exec(`ALTER TABLE textbooks ADD COLUMN ${c} TEXT`);
  }
  // Backfill dữ liệu đã nạp trước khi có cột này.
  const up = db.prepare(
    "UPDATE textbooks SET subject_key=?, grade_key=?, book_series_key=? WHERE id=?"
  );
  let n = 0;
  for (const r of db.prepare("SELECT id, subject, grade, book_series FROM textbooks").all()) {
    up.run(normKey(r.subject), normKey(r.grade), normKey(r.book_series), r.id);
    n++;
  }
  if (n) console.log(`[soide] migrate textbooks *_key: ${n} dòng`);
}

// Migration: hàng đợi nạp sách.
//
// VÌ SAO CẦN: OCR 170 trang mất ~9 phút. Nếu route POST chạy đồng bộ, request sẽ
// vượt timeout của proxy/Nginx/trình duyệt và GV thấy lỗi mạng, dù server vẫn
// đang làm xong. Đây là lỗi "sản phẩm nói dối người dùng" chứ không phải lỗi kỹ thuật.
// Nạp -> tạo job -> 202 -> FE poll. Tiến độ lưu vào DB để chịu được cả restart.
function migrateIngestJobs() {
  db.exec(`CREATE TABLE IF NOT EXISTS ingest_jobs(
    id TEXT PRIMARY KEY,
    original_name TEXT,
    file_path TEXT,
    meta TEXT,
    status TEXT DEFAULT 'queued',      -- queued | processing | done | error
    stage TEXT,                        -- giai đoạn để hiện cho GV
    progress INTEGER DEFAULT 0,        -- 0..100
    detail TEXT,
    result TEXT,
    error_code TEXT, message_vi TEXT,
    created_at TEXT, updated_at TEXT, finished_at TEXT
  )`);
  db.exec("CREATE INDEX IF NOT EXISTS idx_jobs_created ON ingest_jobs(created_at DESC)");
}

function migrateCitationSource() {
  const cols = db.prepare("PRAGMA table_info(citations)").all().map((c) => c.name);
  if (!cols.includes("text_source")) db.exec("ALTER TABLE citations ADD COLUMN text_source TEXT");
}

function migrateChunkVectors() {
  const cols = db.prepare("PRAGMA table_info(chunks)").all().map((c) => c.name);
  if (!cols.includes("vec")) db.exec("ALTER TABLE chunks ADD COLUMN vec BLOB");
  if (!cols.includes("page_source")) {
    db.exec("ALTER TABLE chunks ADD COLUMN page_source TEXT DEFAULT 'estimated'");
  }
  // Chuyển JSON -> BLOB cho chunk còn thiếu (chạy 1 lần; bỏ qua dòng đã có vec).
  const rows = db.prepare("SELECT id, embedding FROM chunks WHERE vec IS NULL AND embedding IS NOT NULL").all();
  if (!rows.length) return;
  const up = db.prepare("UPDATE chunks SET vec=? WHERE id=?");
  let ok = 0, skip = 0;
  for (const r of rows) {
    let vec = null;
    try {
      const arr = JSON.parse(r.embedding);
      if (Array.isArray(arr) && arr.length) {
        const f = Float32Array.from(arr);
        vec = new Uint8Array(f.buffer);
      }
    } catch { /* JSON hỏng -> giữ nguyên TEXT, đọc fallback lúc retrieve */ }
    if (vec) { up.run(vec, r.id); ok++; } else skip++;
  }
  if (ok || skip) console.log(`[soide] migrate chunks->vec BLOB: ${ok} chuyển, ${skip} bỏ qua`);
}

export function purgeOld(days = 30) {
  const cutoff = new Date(Date.now() - days * 864e5).toISOString();
  const ids = db.prepare("SELECT id FROM checks WHERE created_at < ?").all(cutoff).map((r) => r.id);
  for (const id of ids) {
    db.prepare("DELETE FROM citations WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(id);
    db.prepare("DELETE FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(id);
    db.prepare("DELETE FROM questions WHERE check_id=?").run(id);
    db.prepare("DELETE FROM checks WHERE id=?").run(id);
  }
  return ids.length;
}

