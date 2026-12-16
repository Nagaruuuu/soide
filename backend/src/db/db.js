import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normKey } from "../modules/knowledge/keys.js";
import { authRequired, freeQuota } from "../config.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(__dirname, "..", "..", "data");
fs.mkdirSync(dataDir, { recursive: true });
// DATABASE_PATH cho phép tách DB test/production; tương đối tính theo cwd.
const configuredDbPath = process.env.DATABASE_PATH;
export const dbPath = configuredDbPath
  ? (path.isAbsolute(configuredDbPath) ? configuredDbPath : path.resolve(process.cwd(), configuredDbPath))
  : path.join(dataDir, "soide.db");
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

export const db = new DatabaseSync(dbPath);
// node --test chạy CÁC FILE test song song, tất cả mở cùng file DB.
// Không có busy_timeout thì ghi chồng -> "database is locked".
db.exec("PRAGMA busy_timeout = 10000;");
// WAL + synchronous=NORMAL: ghi nhanh hơn, vẫn an toàn khi tắt máy đột ngột
// (chỉ có thể mất giao dịch cuối, không hỏng DB).
db.exec("PRAGMA synchronous = NORMAL;");

// Thêm cột an toàn khi nhiều tiến trình test cùng migrate một DB cũ:
// hai tiến trình có thể cùng thấy cột chưa tồn tại rồi cùng ALTER.
function addColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (cols.includes(column)) return false;
  try {
    db.exec(ddl);
    return true;
  } catch (e) {
    if (/duplicate column name/i.test(e?.message || "")) return false;
    throw e;
  }
}

export function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users(
      id TEXT PRIMARY KEY, display_name TEXT,
      plan TEXT DEFAULT 'free', monthly_quota INTEGER DEFAULT 30, used_this_month INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS checks(
      id TEXT PRIMARY KEY, user_id TEXT, title TEXT, subject TEXT, grade TEXT,
      book_series TEXT,
      level_expect TEXT, group_kind TEXT, has_answer INTEGER DEFAULT 1,
      question_format TEXT DEFAULT 'choice', quota_charged INTEGER DEFAULT 0,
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
    CREATE TABLE IF NOT EXISTS ai_cross_checks(
      id TEXT PRIMARY KEY, question_id TEXT UNIQUE, check_id TEXT,
      primary_model TEXT, secondary_model TEXT,
      primary_status TEXT, primary_answer TEXT, primary_reasoning TEXT,
      secondary_status TEXT, secondary_answer TEXT, secondary_reasoning TEXT,
      expected_answer TEXT, code_answer TEXT,
      verdict TEXT, severity TEXT, evidence TEXT,
      adjudicator_model TEXT, adjudicator_verdict TEXT,
      created_at TEXT
    );
  `);
  // Migration: đề có kèm đáp án hay không (1 = có, 0 = không). DB cũ thiếu cột -> thêm.
  addColumn("checks", "has_answer", "ALTER TABLE checks ADD COLUMN has_answer INTEGER DEFAULT 1");
  // Migration: định dạng đề (choice = trắc nghiệm, essay = tự luận). Mặc định choice để tương thích cũ.
  addColumn("checks", "question_format", "ALTER TABLE checks ADD COLUMN question_format TEXT DEFAULT 'choice'");
  // Migration: bộ sách đã chọn khi tạo đề — RAG dùng cột này để lọc đúng kho SGK.
  // Trước đây UI có chọn bộ sách nhưng không lưu, khiến lọc RAG luôn bị bỏ qua.
  addColumn("checks", "book_series", "ALTER TABLE checks ADD COLUMN book_series TEXT");
  // Số câu đã trừ quota khi tạo đề — dùng để hoàn quota nếu job nền thất bại.
  addColumn("checks", "quota_charged", "ALTER TABLE checks ADD COLUMN quota_charged INTEGER DEFAULT 0");
  // Migration A: phủ kín AI — đánh dấu câu nào đã được gọi AI, câu nào bị bỏ qua và
  // vì sao (ngân sách câu, chưa có key, không đủ dữ liệu...). Không có cột này thì
  // không thể nói thật với GV là bao nhiêu câu đã qua AI.
  addColumn("questions", "cognitive_level", "ALTER TABLE questions ADD COLUMN cognitive_level TEXT");
  addColumn("questions", "question_kind", "ALTER TABLE questions ADD COLUMN question_kind TEXT");
  addColumn("questions", "chapter_no", "ALTER TABLE questions ADD COLUMN chapter_no INTEGER");
  addColumn("questions", "ai_checked", "ALTER TABLE questions ADD COLUMN ai_checked INTEGER DEFAULT 0");
  addColumn("questions", "ai_skip_reason", "ALTER TABLE questions ADD COLUMN ai_skip_reason TEXT");
  addColumn("checks", "matrix_summary", "ALTER TABLE checks ADD COLUMN matrix_summary TEXT");

  // Migration T17: findings.source_reference — trích dẫn SGK ngắn gắn vào cảnh báo
  // để báo cáo E in được "Nguồn đối chiếu" mà không cần sửa FE.
  addColumn("findings", "source_reference", "ALTER TABLE findings ADD COLUMN source_reference TEXT");
  // Migration: token cache-hit của DeepSeek (giá rẻ hơn input thường ~98%) + telemetry tối ưu AI.
  addColumn("ai_cost_log", "cached_tokens", "ALTER TABLE ai_cost_log ADD COLUMN cached_tokens INTEGER DEFAULT 0");
  addColumn("ai_cost_log", "cache_hits", "ALTER TABLE ai_cost_log ADD COLUMN cache_hits INTEGER DEFAULT 0");
  addColumn("ai_cost_log", "retries", "ALTER TABLE ai_cost_log ADD COLUMN retries INTEGER DEFAULT 0");
  addColumn("ai_cost_log", "rate_limited", "ALTER TABLE ai_cost_log ADD COLUMN rate_limited INTEGER DEFAULT 0");
  // Migration T18: cột tháng để reset quota.
  if (addColumn("users", "quota_month", "ALTER TABLE users ADD COLUMN quota_month TEXT")) {
    db.prepare("UPDATE users SET quota_month=? WHERE quota_month IS NULL").run(new Date().toISOString().slice(0, 7));
  }
  // Giữ cột used_ai_month để tương thích ngược schema DB cũ.
  addColumn("users", "used_ai_month", "ALTER TABLE users ADD COLUMN used_ai_month INTEGER DEFAULT 0");
  addColumn("users", "token_version", "ALTER TABLE users ADD COLUMN token_version INTEGER DEFAULT 1");
  addColumn("users", "byod_ingests_month", "ALTER TABLE users ADD COLUMN byod_ingests_month INTEGER DEFAULT 0");
  addColumn("textbooks", "embed_engine", "ALTER TABLE textbooks ADD COLUMN embed_engine TEXT");
  db.exec(`CREATE INDEX IF NOT EXISTS idx_q_check ON questions(check_id);
    CREATE INDEX IF NOT EXISTS idx_f_q ON findings(question_id);
    CREATE INDEX IF NOT EXISTS idx_cross_check ON ai_cross_checks(check_id, question_id);
    CREATE INDEX IF NOT EXISTS idx_chunks_book ON chunks(textbook_id);
    CREATE INDEX IF NOT EXISTS idx_books_meta ON textbooks(subject, grade, book_series);
    CREATE INDEX IF NOT EXISTS idx_cit_q ON citations(question_id);
    CREATE INDEX IF NOT EXISTS idx_syll ON syllabus(subject, grade);
    CREATE INDEX IF NOT EXISTS idx_checks_user_created ON checks(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ai_cost_user ON ai_cost_log(user_id);
    PRAGMA journal_mode=WAL;`);
  migrateChunkVectors();
  migrateBookTextSource();
  migrateCitationSource();
  migrateBookKeys(normKey);
  migrateIngestJobs();
  migrateCheckJobs();
  migrateAuthAndByod();
  db.exec(`CREATE INDEX IF NOT EXISTS idx_books_keys ON textbooks(subject_key, grade_key, book_series_key, user_id);
    CREATE INDEX IF NOT EXISTS idx_ai_cache_created ON ai_question_cache(created_at);`);
  // Chỉ tự tạo demo-teacher ở chế độ dev (!authRequired). Production phải đăng ký/đăng nhập.
  if (!authRequired() && !db.prepare("SELECT 1 FROM users WHERE id=?").get("demo-teacher")) {
    db.prepare(
      "INSERT OR IGNORE INTO users(id, display_name, plan, monthly_quota, used_this_month, quota_month) VALUES(?,?,?,?,?,?)"
    ).run("demo-teacher", "GV Demo", "free", freeQuota(), 0, new Date().toISOString().slice(0, 7));
  }
  // Mục lục chương trình KHÔNG nạp ở đây để tránh phụ thuộc vòng db <-> syllabus;
  // nó tự nạp lazy lần đầu dùng (xem modules/knowledge/syllabus.js).
}

function migrateAuthAndByod() {
  addColumn("users", "email", "ALTER TABLE users ADD COLUMN email TEXT");
  addColumn("users", "password_hash", "ALTER TABLE users ADD COLUMN password_hash TEXT");
  addColumn("users", "role", "ALTER TABLE users ADD COLUMN role TEXT DEFAULT 'teacher'");
  addColumn("users", "created_at", "ALTER TABLE users ADD COLUMN created_at TEXT");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(lower(email)) WHERE email IS NOT NULL;");

  addColumn("textbooks", "user_id", "ALTER TABLE textbooks ADD COLUMN user_id TEXT");
  db.exec("CREATE INDEX IF NOT EXISTS idx_books_user ON textbooks(user_id);");

  addColumn("ingest_jobs", "user_id", "ALTER TABLE ingest_jobs ADD COLUMN user_id TEXT");
  addColumn("ingest_jobs", "mimetype", "ALTER TABLE ingest_jobs ADD COLUMN mimetype TEXT");

  db.exec(`CREATE TABLE IF NOT EXISTS ai_question_cache(
    cache_key TEXT PRIMARY KEY,
    model TEXT,
    mode TEXT,
    result_json TEXT,
    created_at TEXT
  )`);
}

// Migration OCR: đánh dấu nguồn chữ của sách.
// `text_layer` = đọc thẳng từ PDF; `ocr` = nhận dạng từ ảnh trang.
// Cần để mọi trích dẫn từ sách OCR hiện cảnh báo "có thể sai chính tả"
// thay vì trình bày y như trích dẫn từ bản gốc.
function migrateBookTextSource() {
  addColumn("textbooks", "text_source", "ALTER TABLE textbooks ADD COLUMN text_source TEXT DEFAULT 'text_layer'");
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
  for (const c of ["subject_key", "grade_key", "book_series_key"]) {
    addColumn("textbooks", c, `ALTER TABLE textbooks ADD COLUMN ${c} TEXT`);
  }
  // Backfill dữ liệu đã nạp trước khi có cột này.
  // CHỈ quét dòng còn thiếu khoá — trước đây ghi lại TOÀN BỘ textbooks mỗi lần
  // khởi động, làm chậm boot và tranh lock với tiến trình khác.
  const up = db.prepare(
    "UPDATE textbooks SET subject_key=?, grade_key=?, book_series_key=? WHERE id=?"
  );
  let n = 0;
  for (const r of db.prepare(
    `SELECT id, subject, grade, book_series FROM textbooks
     WHERE subject_key IS NULL OR grade_key IS NULL OR book_series_key IS NULL
        OR subject_key IN ('diali', 'vatli', 'sinhli', 'mithuat')`
  ).all()) {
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

// Hàng đợi chạy thẩm định đề. runCheck có thể mất hàng chục giây (AI/RAG) nên
// chạy nền + FE poll, tránh request bị proxy cắt timeout.
function migrateCheckJobs() {
  db.exec(`CREATE TABLE IF NOT EXISTS check_jobs(
    id TEXT PRIMARY KEY,
    check_id TEXT NOT NULL,
    user_id TEXT,
    status TEXT DEFAULT 'queued',      -- queued | processing | done | error
    stage TEXT,
    progress INTEGER DEFAULT 0,
    error_code TEXT, message_vi TEXT,
    result TEXT,
    created_at TEXT, updated_at TEXT, finished_at TEXT
  )`);
  db.exec("CREATE INDEX IF NOT EXISTS idx_check_jobs_check ON check_jobs(check_id, created_at DESC)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_check_jobs_status ON check_jobs(status)");
}

function migrateCitationSource() {
  addColumn("citations", "text_source", "ALTER TABLE citations ADD COLUMN text_source TEXT");
}

function migrateChunkVectors() {
  addColumn("chunks", "vec", "ALTER TABLE chunks ADD COLUMN vec BLOB");
  addColumn("chunks", "page_source", "ALTER TABLE chunks ADD COLUMN page_source TEXT DEFAULT 'estimated'");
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
  db.exec("BEGIN IMMEDIATE");
  try {
    const ids = db.prepare("SELECT id FROM checks WHERE created_at < ?").all(cutoff).map((r) => r.id);
    for (const id of ids) {
      db.prepare("DELETE FROM citations WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(id);
      db.prepare("DELETE FROM ai_cross_checks WHERE check_id=?").run(id);
      db.prepare("DELETE FROM decisions_log WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(id);
      db.prepare("DELETE FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(id);
      db.prepare("DELETE FROM check_jobs WHERE check_id=?").run(id);
      db.prepare("DELETE FROM questions WHERE check_id=?").run(id);
      db.prepare("DELETE FROM checks WHERE id=?").run(id);
    }
    db.prepare("DELETE FROM ai_question_cache WHERE created_at < ?").run(cutoff);
    db.prepare("DELETE FROM ingest_jobs WHERE status IN ('done','error') AND finished_at IS NOT NULL AND finished_at < ?").run(cutoff);
    db.exec("COMMIT");
    return ids.length;
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch {}
    throw e;
  }
}

