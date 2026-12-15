// Hàng đợi nạp sách: POST tạo job -> 202 ngay -> nền chạy -> FE poll.
//
// VÌ SAO KHÔNG LÀM ĐỒNG BỘ:
//   PDF hỏng font phải OCR. Đo thật: 170 trang = 9 phút (pdftoppm 255s + tesseract).
//   Route đồng bộ sẽ bị proxy/trình duyệt cắt timeout; GV thấy lỗi mạng trong khi
//   server vẫn đang làm việc — tệ hơn cả không có tính năng.
//
// VÌ SAO KHÔNG DÙNG THƯ VIỆN HÀNG ĐỢI:
//   1 job nạp sách, chạy tuần tự, đủ bộ nhớ và không cần phân tán. Thêm Redis là
//   chi phí vận hành cho một việc không cần.
//   Mọi việc dở dang đều nằm trong DB nên chịu được restart.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { db } from "../../db/db.js";
import { ingestTextbook } from "./ingest.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const UPLOAD_DIR = path.join(HERE, "..", "..", "..", "uploads", "books");

// Chỉ 1 job nạp chạy cùng lúc: OCR đã tốn ~4 nhân CPU (4 tiến trình tesseract).
// Chạy 2 job sẽ khiến cả hai chậm và dễ chết tiến trình con.
let running = null;
let queued = [];

function now() {
  return new Date().toISOString();
}

export function createJob({ originalName, buffer, meta = {}, userId = null, allowOcr = true, limits = null }) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const id = randomUUID();
  // Giữ đuôi file để công cụ ngoài (pdftoppm) nhận ra loại, và để nhận diện khi xoá.
  const ext = (String(originalName).match(/\.[a-z0-9]+$/i) || [".bin"])[0].toLowerCase();
  const filePath = path.join(UPLOAD_DIR, id + ext);
  fs.writeFileSync(filePath, buffer);
  const fullMeta = { ...meta, _allowOcr: allowOcr, _limits: limits || null };
  try {
    db.prepare(
      "INSERT INTO ingest_jobs(id,original_name,file_path,meta,user_id,status,stage,progress,detail,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)"
    ).run(
      id,
      String(originalName).slice(0, 200),
      filePath,
      JSON.stringify(fullMeta),
      userId || null,
      "queued",
      "Đang chờ xử lý",
      0,
      "",
      now(),
      now(),
    );
  } catch (e) {
    try { fs.unlinkSync(filePath); } catch {}
    throw e;
  }
  return getJob(id);
}

export function getJob(id, userId = null) {
  const r = db.prepare("SELECT * FROM ingest_jobs WHERE id=?").get(id);
  if (!r) return null;
  if (userId && r.user_id !== userId) return null;
  return {
    id: r.id,
    original_name: r.original_name,
    status: r.status,
    stage: r.stage,
    progress: r.progress ?? 0,
    detail: r.detail || "",
    result: r.result ? safeParse(r.result) : null,
    error_code: r.error_code || null,
    message_vi: r.message_vi || null,
    created_at: r.created_at,
    finished_at: r.finished_at,
  };
}

function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function patch(id, fields) {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE ingest_jobs SET ${keys.map((k) => `${k}=?`).join(", ")}, updated_at=? WHERE id=?`)
    .run(...keys.map((k) => fields[k]), now(), id);
}

/** Chạy mọi job đang chờ, tuần tự. Không chặn caller. */
export function scheduleRun() {
  if (running) return running;
  running = (async () => {
    while (queued.length) {
      const id = queued.shift();
      try {
        await runJob(id);
      } catch (e) {
        console.error("[job] lỗi ngoài dự kiến:", e?.message || e);
      }
    }
  })().finally(() => {
    running = null;
  });
  return running;
}

export function enqueue(jobId) {
  queued.push(jobId);
  scheduleRun();
  return getJob(jobId);
}

async function runJob(id) {
  const row = db.prepare("SELECT * FROM ingest_jobs WHERE id=?").get(id);
  if (!row || row.status !== "queued") return;
  patch(id, { status: "processing", stage: "Đang đọc tài liệu", progress: 5 });

  try {
    const buffer = fs.readFileSync(row.file_path);
    const meta = safeParse(row.meta) || {};
    const { _allowOcr = true, _limits = null, ...cleanMeta } = meta;
    const out = await ingestTextbook({
      buffer,
      originalName: row.original_name,
      mimetype: "application/octet-stream",
      meta: cleanMeta,
      userId: row.user_id || null,
      allowOcr: _allowOcr,
      limits: _limits,
      onProgress: (p) => patch(id, p),
    });
    patch(id, {
      status: "done",
      stage: "Hoàn tất",
      progress: 100,
      result: JSON.stringify(out),
      finished_at: now(),
    });
    // Xoá file tạm ngay khi xong: sách đã nằm trong DB, giữ lại chỉ tốn đĩa.
    fs.rm(row.file_path, { force: true }, () => {});
  } catch (e) {
    patch(id, {
      status: "error",
      stage: "Thất bại",
      error_code: e?.code || "INGEST_FAILED",
      message_vi: e?.message || "Không nạp được tài liệu.",
      finished_at: now(),
    });
    fs.rm(row.file_path, { force: true }, () => {});
    console.error(`[job] ${id} thất bại: ${e?.code || ""} ${e?.message || e}`);
  }
}

/**
 * Khôi phục job dang dở sau khi server khởi động lại.
 *
 * Job sống trong RAM (tiến trình chết là mất), nhưng file tạm và DB vẫn còn. Nên:
 *   - còn file trên đĩa -> đưa lại hàng đợi chạy tiếp (OCR đã xong phần nào thì cache).
 *   - mất file -> đánh dấu thất bại KÈM LÝ DO, không để treo "đang xử lý" mãi mãi.
 *     Treo vô hạn tệ hơn nói thật là thất bại: GV nhìn thanh tiến độ đứng yên rồi đợi cả buổi.
 * Gọi từ index.js sau initDb (không gọi trong db.js để tránh vòng import db <-> jobs).
 */
export function recoverJobs() {
  const rows = db
    .prepare("SELECT id, file_path, status FROM ingest_jobs WHERE status IN ('queued','processing')")
    .all();
  let resumed = 0;
  let failed = 0;
  for (const r of rows) {
    if (r.file_path && fs.existsSync(r.file_path)) {
      patch(r.id, { status: "queued", stage: "Tiếp tục sau khi khởi động lại", progress: 0, detail: "" });
      queued.push(r.id);
      resumed++;
    } else {
      patch(r.id, {
        status: "error",
        stage: "Thất bại",
        error_code: "SERVER_RESTARTED",
        message_vi: "Máy chủ khởi động lại giữa chừng và file tạm đã mất. Hãy nạp lại tài liệu.",
        finished_at: now(),
      });
      failed++;
    }
  }
  if (rows.length) console.log(`[job] sau restart: ${resumed} việc tiếp tục, ${failed} việc đánh dấu thất bại`);
  if (resumed) scheduleRun();
  return { resumed, failed };
}

export function jobsForTextbook(textbookId) {
  return db
    .prepare("SELECT id, status, stage, progress, message_vi, created_at FROM ingest_jobs WHERE result LIKE ? ORDER BY created_at DESC LIMIT 5")
    .all(`%"${textbookId}"%`);
}