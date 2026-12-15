// Quản lý tài liệu đối chiếu:
// - Giáo viên tự đính kèm tài liệu riêng (BYOD, tách theo user_id, có hạn mức theo gói Free/Premium, tắt OCR trên server để tiết kiệm tài nguyên).
// - Admin (x-admin-key hoặc role='admin') có thể nạp tài liệu dùng chung (scope="shared", user_id=NULL).
import { Router } from "express";
import { db } from "../db/db.js";
import { allowServerOcr, byodLimits } from "../config.js";
import { hasValidAdminKey, reqUserId } from "../modules/auth/auth.js";
import { ensureUser } from "../modules/quota/quota.js";
import { bookLimits } from "../modules/extract/limits.js";
import { uploadBook, TEXTBOOK_ROUTE_MAX_MB } from "../middleware/upload.js";
import { retrieve } from "../modules/knowledge/retrieve.js";
import { createJob, enqueue, getJob } from "../modules/knowledge/jobs.js";
import { listAvailableSyllabi } from "../modules/knowledge/syllabus.js";

const r = Router();

function isAdminReq(req) {
  return hasValidAdminKey(req) || (req.user?.authenticated && req.user?.role === "admin");
}

r.get("/syllabus", (_req, res, next) => {
  try {
    res.json({ syllabi: listAvailableSyllabi() });
  } catch (e) { next(e); }
});

// Nạp tài liệu chạy NỀN, trả 202 ngay.
r.post("/textbooks", (req, res, next) => {
  uploadBook(req, res, async (multerErr) => {
    try {
      if (multerErr) {
        if (multerErr.code === "LIMIT_FILE_SIZE") {
          return res.status(413).json({ error_code: "FILE_TOO_LARGE", message_vi: `File vượt giới hạn ${TEXTBOOK_ROUTE_MAX_MB}MB. Hãy nạp từng chương riêng.`, retryable: false });
        }
        if (multerErr.code === "LIMIT_UNEXPECTED_FILE") {
          return res.status(400).json({ error_code: "EMPTY_FILE", message_vi: "Chưa chọn file (field `file`).", retryable: false });
        }
        if (String(multerErr.code || "").startsWith("LIMIT_")) {
          return res.status(413).json({ error_code: "FILE_TOO_LARGE", message_vi: "File gửi lên vượt giới hạn cho phép.", retryable: false });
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

      const wantShared = String(req.body?.scope || "").toLowerCase() === "shared";
      const admin = isAdminReq(req);
      if (wantShared && !admin) {
        return res.status(403).json({
          error_code: "FORBIDDEN",
          message_vi: "Chỉ quản trị viên mới được nạp tài liệu dùng chung hệ thống.",
          retryable: false,
        });
      }

      const userId = wantShared ? null : reqUserId(req);
      let customLimits = null;
      if (!wantShared) {
        const u = ensureUser(userId);
        const limits = byodLimits(u.plan);
        const currentBooks = db.prepare("SELECT COUNT(*) AS c FROM textbooks WHERE user_id=?").get(userId).c || 0;
        const inFlightJobs = db.prepare("SELECT COUNT(*) AS c FROM ingest_jobs WHERE user_id=? AND status IN ('queued','processing')").get(userId).c || 0;
        if (currentBooks + inFlightJobs >= limits.maxBooks) {
          return res.status(402).json({
            error_code: "BYOD_LIMIT_REACHED",
            message_vi: `Gói hiện tại chỉ cho phép đính kèm tối đa ${limits.maxBooks} tài liệu riêng. Hãy xóa tài liệu cũ hoặc nâng cấp Premium.`,
            retryable: false,
          });
        }
        if (req.file.buffer.length > limits.maxMb * 1024 * 1024) {
          return res.status(413).json({
            error_code: "FILE_TOO_LARGE",
            message_vi: `Tài liệu đính kèm vượt giới hạn ${limits.maxMb}MB của gói hiện tại.`,
            retryable: false,
          });
        }
        const base = bookLimits();
        customLimits = {
          ...base,
          maxMb: limits.maxMb,
          maxBytes: limits.maxMb * 1024 * 1024,
          maxPages: limits.maxPages,
        };
      }

      const allowOcr = admin ? true : allowServerOcr();
      const job = createJob({
        originalName,
        buffer: req.file.buffer,
        userId,
        allowOcr,
        limits: customLimits,
        meta: {
          subject: req.body?.subject,
          grade: req.body?.grade,
          bookSeries: req.body?.bookSeries,
          title: req.body?.title,
        },
      });
      req.file.buffer = null;
      enqueue(job.id);
      res.status(202).json({
        job_id: job.id,
        status: "queued",
        scope: wantShared ? "shared" : "personal",
        message_vi: "Đã nhận tài liệu, đang xử lý nền.",
        poll_url: `/api/textbooks/jobs/${job.id}`,
      });
    } catch (e) { next(e); }
  });
});

// Theo dõi tiến độ nạp. FE poll endpoint này.
r.get("/textbooks/jobs/:id", (req, res, next) => {
  try {
    const admin = isAdminReq(req);
    const job = getJob(req.params.id, admin ? null : reqUserId(req));
    if (!job) {
      return res.status(404).json({ error_code: "NOT_FOUND", message_vi: "Không tìm thấy phiên nạp.", retryable: false });
    }
    res.json(job);
  } catch (e) { next(e); }
});

r.get("/textbooks", (req, res, next) => {
  try {
    const userId = reqUserId(req);
    const admin = isAdminReq(req);
    const includeShared = admin || String(req.query?.include_shared || "") === "1";
    const rows = includeShared
      ? db.prepare("SELECT id,subject,grade,book_series,title,chapter_info,file_type,chunk_count,user_id,created_at FROM textbooks WHERE user_id IS NULL OR user_id=? ORDER BY created_at DESC").all(userId)
      : db.prepare("SELECT id,subject,grade,book_series,title,chapter_info,file_type,chunk_count,user_id,created_at FROM textbooks WHERE user_id=? ORDER BY created_at DESC").all(userId);
    const u = ensureUser(userId);
    const limits = byodLimits(u.plan);
    const personalCount = db.prepare("SELECT COUNT(*) AS c FROM textbooks WHERE user_id=?").get(userId).c || 0;
    res.json({
      textbooks: rows.map((row) => ({ ...row, scope: row.user_id ? "personal" : "shared" })),
      limits: { ...limits, used_books: personalCount },
    });
  } catch (e) { next(e); }
});

r.delete("/textbooks/:id", (req, res, next) => {
  try {
    const userId = reqUserId(req);
    const admin = isAdminReq(req);
    const existing = db.prepare("SELECT id, user_id FROM textbooks WHERE id=?").get(req.params.id);
    if (!existing) {
      const e = new Error("Không tìm thấy tài liệu.");
      e.code = "NOT_FOUND"; e.status = 404;
      throw e;
    }
    if (!admin && existing.user_id !== userId) {
      return res.status(403).json({
        error_code: "FORBIDDEN",
        message_vi: "Bạn không có quyền xóa tài liệu này.",
        retryable: false,
      });
    }
    db.prepare("DELETE FROM chunks WHERE textbook_id=?").run(req.params.id);
    db.prepare("DELETE FROM textbooks WHERE id=?").run(req.params.id);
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
      userId: reqUserId(req),
      topK: b.topK != null ? Math.max(1, Math.min(5, Number(b.topK) || 3)) : undefined,
    });
    res.json(out);
  } catch (e) { next(e); }
});

export default r;
