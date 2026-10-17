// Quản lý tài liệu kiến thức (user upload, có quyền sử dụng — không crawl SGK).
// POST /api/textbooks (multipart file + subject/grade/bookSeries/title)
// GET /api/textbooks, DELETE /api/textbooks/:id, POST /api/references
import { Router } from "express";
import { db } from "../db/db.js";
import { uploadBook, TEXTBOOK_ROUTE_MAX_MB } from "../middleware/upload.js";
import { retrieve } from "../modules/knowledge/retrieve.js";
import { createJob, enqueue, getJob } from "../modules/knowledge/jobs.js";

const r = Router();

// Nạp sách chạy NỀN, trả 202 ngay.
// Lý do đo được: OCR 170 trang mất ~9 phút; POST đồng bộ sẽ bị proxy cắt timeout
// và GV thấy lỗi mạng trong khi server vẫn đang nạp.
r.post("/textbooks", (req, res, next) => {
  uploadBook(req, res, async (multerErr) => {
    try {
      if (multerErr) {
        if (multerErr.code === "LIMIT_FILE_SIZE") {
          return res.status(413).json({ error_code: "FILE_TOO_LARGE", message_vi: `File vượt giới hạn ${TEXTBOOK_ROUTE_MAX_MB}MB. Hãy nạp từng chương riêng.`, retryable: false });
        }
        return next(multerErr);
      }
      if (!req.file?.buffer) {
        const e = new Error("Chưa chọn file (field `file`).");
        e.code = "EMPTY_FILE"; e.status = 400;
        throw e;
      }
      const originalName = String(req.file.originalname || "").slice(0, 200);
      if (originalName.includes("..") || originalName.includes("/") || originalName.includes("\\")) {
        const e = new Error("Tên file không hợp lệ.");
        e.code = "UNSUPPORTED_TYPE"; e.status = 415;
        throw e;
      }
      const job = createJob({
        originalName,
        buffer: req.file.buffer,
        meta: {
          subject: req.body?.subject, grade: req.body?.grade,
          bookSeries: req.body?.bookSeries, title: req.body?.title,
        },
      });
      // P0-2: giải phóng buffer upload ngay — job đã có bản sao trên đĩa.
      req.file.buffer = null;
      enqueue(job.id);
      res.status(202).json({
        job_id: job.id,
        status: "queued",
        message_vi: "Đã nhận tài liệu, đang xử lý nền. Có thể mất vài phút nếu phải nhận dạng chữ bằng OCR.",
        poll_url: `/api/textbooks/jobs/${job.id}`,
      });
    } catch (e) { next(e); }
  });
});

// Theo dõi tiến độ nạp. FE poll endpoint này.
r.get("/textbooks/jobs/:id", (req, res, next) => {
  try {
    const job = getJob(req.params.id);
    if (!job) {
      return res.status(404).json({ error_code: "NOT_FOUND", message_vi: "Không tìm thấy phiên nạp.", retryable: false });
    }
    res.json(job);
  } catch (e) { next(e); }
});

r.get("/textbooks", (_req, res, next) => {
  try {
    const rows = db.prepare("SELECT id,subject,grade,book_series,title,chapter_info,file_type,chunk_count,created_at FROM textbooks ORDER BY created_at DESC").all();
    res.json({ textbooks: rows });
  } catch (e) { next(e); }
});

r.delete("/textbooks/:id", (req, res, next) => {
  try {
    db.prepare("DELETE FROM chunks WHERE textbook_id=?").run(req.params.id);
    const d = db.prepare("DELETE FROM textbooks WHERE id=?").run(req.params.id);
    if (!d.changes) {
      const e = new Error("Không tìm thấy tài liệu.");
      e.code = "NOT_FOUND"; e.status = 404;
      throw e;
    }
    res.json({ ok: true });
  } catch (e) { next(e); }
});

r.post("/references", async (req, res, next) => {
  try {
    const b = req.body ?? {};
    if (!String(b.query ?? "").trim()) {
      return res.status(400).json({ error_code: "INPUT_EMPTY", message_vi: "Cần query (nội dung câu hỏi).", retryable: false });
    }
    const out = await retrieve({
      query: b.query,
      subject: b.subject, grade: b.grade, bookSeries: b.bookSeries,
      topK: b.topK != null ? Math.max(1, Math.min(5, Number(b.topK) || 3)) : undefined,
    });
    res.json(out);
  } catch (e) { next(e); }
});

export default r;
