// Hàng đợi nạp sách: POST tạo job -> 202 ngay -> nền chạy -> FE poll.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { db } from "../../db/db.js";
import { ingestTextbook } from "./ingest.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const UPLOAD_DIR = path.join(HERE, "..", "..", "..", "uploads", "books");

const PATCH_COLUMNS = new Set([
  "status", "stage", "progress", "detail", "result", "error_code", "message_vi", "finished_at",
]);

// Chỉ 1 job nạp chạy cùng lúc: OCR đã tốn ~4 nhân CPU (4 tiến trình tesseract).
let running = null;
let queued = [];

function now() {
  return new Date().toISOString();
}

function truncateFilename(name, maxLen = 200) {
  const s = String(name ?? "");
  if (s.length <= maxLen) return s;
  const m = s.match(/(\.[a-z0-9]{1,10})$/i);
  if (!m) return s.slice(0, maxLen);
  const ext = m[1];
  const baseMax = Math.max(0, maxLen - ext.length);
  return s.slice(0, baseMax) + ext;
}

function inferMimetype(originalName = "", buffer = null) {
  const ext = (String(originalName).toLowerCase().match(/\.([a-z0-9]+)$/) || ["", ""])[1];
  if (ext === "pdf") return "application/pdf";
  if (ext === "docx") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (ext === "txt") return "text/plain";
  if (buffer && buffer.length >= 4) {
    if (buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46) return "application/pdf";
    if (buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) {
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    }
  }
  return "application/octet-stream";
}

function unlinkSafe(filePath) {
  if (!filePath) return;
  try { fs.unlinkSync(filePath); } catch {}
}

export function createJob({ originalName, buffer, mimetype = "", meta = {}, userId = null, allowOcr = true, limits = null }) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const id = randomUUID();
  const safeName = truncateFilename(originalName, 200);
  // Giữ đuôi file để công cụ ngoài (pdftoppm) nhận ra loại, và để nhận diện khi xoá.
  const ext = (safeName.match(/\.[a-z0-9]+$/i) || [".bin"])[0].toLowerCase();
  const filePath = path.join(UPLOAD_DIR, id + ext);
  fs.writeFileSync(filePath, buffer);
  const resolvedMime = String(mimetype || "").trim() || inferMimetype(safeName, buffer);
  const fullMeta = { ...meta, _allowOcr: allowOcr, _limits: limits || null, _mimetype: resolvedMime };
  try {
    db.prepare(
      "INSERT INTO ingest_jobs(id,original_name,file_path,meta,user_id,status,stage,progress,detail,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)"
    ).run(
      id,
      safeName,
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
    unlinkSafe(filePath);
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

function patch(id, fields = {}) {
  if (!fields || typeof fields !== "object") return;
  const keys = Object.keys(fields).filter((k) => PATCH_COLUMNS.has(k));
  if (!keys.length) return;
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
  if (!row) return;
  if (row.status !== "queued") {
    if (row.status !== "processing") unlinkSafe(row.file_path);
    return;
  }
  patch(id, { status: "processing", stage: "Đang đọc tài liệu", progress: 5 });

  try {
    const buffer = fs.readFileSync(row.file_path);
    const meta = safeParse(row.meta) || {};
    const { _allowOcr = true, _limits = null, _mimetype = "", ...cleanMeta } = meta;
    const out = await ingestTextbook({
      buffer,
      originalName: row.original_name,
      mimetype: _mimetype || inferMimetype(row.original_name, buffer),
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
  } catch (e) {
    patch(id, {
      status: "error",
      stage: "Thất bại",
      error_code: e?.code || "INGEST_FAILED",
      message_vi: e?.message || "Không nạp được tài liệu.",
      finished_at: now(),
    });
    console.error(`[job] ${id} thất bại: ${e?.code || ""} ${e?.message || e}`);
  } finally {
    // Luôn dọn file tạm dù thành công hay thất bại (sách đã vào DB hoặc job đã lỗi).
    unlinkSafe(row.file_path);
  }
}

/**
 * Khôi phục job dang dở sau khi server khởi động lại, đồng thời dọn các file tạm mồ côi
 * còn sót lại trong UPLOAD_DIR của những job đã hoàn tất/thất bại/bị xóa.
 */
export function recoverJobs() {
  const rows = db
    .prepare("SELECT id, file_path, status FROM ingest_jobs WHERE status IN ('queued','processing')")
    .all();
  let resumed = 0;
  let failed = 0;
  const activePaths = new Set();
  for (const r of rows) {
    if (r.file_path && fs.existsSync(r.file_path)) {
      patch(r.id, { status: "queued", stage: "Tiếp tục sau khi khởi động lại", progress: 0, detail: "" });
      queued.push(r.id);
      activePaths.add(path.resolve(r.file_path));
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
  let swept = 0;
  if (fs.existsSync(UPLOAD_DIR)) {
    try {
      for (const entry of fs.readdirSync(UPLOAD_DIR)) {
        const full = path.resolve(UPLOAD_DIR, entry);
        if (activePaths.has(full)) continue;
        try {
          const st = fs.statSync(full);
          if (st.isFile()) {
            fs.unlinkSync(full);
            swept++;
          }
        } catch {}
      }
    } catch {}
  }
  if (rows.length || swept) {
    console.log(`[job] sau restart: ${resumed} việc tiếp tục, ${failed} việc đánh dấu thất bại, dọn ${swept} file tạm mồ côi`);
  }
  if (resumed) scheduleRun();
  return { resumed, failed, swept };
}

export function jobsForTextbook(textbookId) {
  return db
    .prepare("SELECT id, status, stage, progress, message_vi, created_at FROM ingest_jobs WHERE result LIKE ? ORDER BY created_at DESC LIMIT 5")
    .all(`%"${textbookId}"%`);
}
