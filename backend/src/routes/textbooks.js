// Quản lý tài liệu đối chiếu:
// - Giáo viên tự đính kèm tài liệu riêng (BYOD, tách theo user_id, có hạn mức theo gói Free/Premium, tắt OCR trên server để tiết kiệm tài nguyên).
// - Admin (x-admin-key hoặc role='admin') có thể nạp tài liệu dùng chung (scope="shared", user_id=NULL).
import { Router } from "express";
import { db } from "../db/db.js";
import { allowServerOcr, byodLimits, quotaUnlimited } from "../config.js";
import { hasValidAdminKey, reqUserId } from "../modules/auth/auth.js";
import { ensureUser, recordCost } from "../modules/quota/quota.js";
import { bookLimits } from "../modules/extract/limits.js";
import { uploadBook, makeUploader, TEXTBOOK_ROUTE_MAX_MB, truncateFilenamePreservingExt } from "../middleware/upload.js";
import { retrieve, hasAnyTextbook } from "../modules/knowledge/retrieve.js";
import { embedConfig } from "../modules/knowledge/embed.js";
import { createJob, enqueue, getJob, scheduleRun } from "../modules/knowledge/jobs.js";
import { listAvailableSyllabi } from "../modules/knowledge/syllabus.js";

const r = Router();

const MAX_REF_QUERY_LEN = 2000;
const planUploaders = new Map();
const loggedIngestCostJobs = new Set();

function getPlanUploader(maxMb) {
  const mb = Math.max(0.1, Number(maxMb) || TEXTBOOK_ROUTE_MAX_MB);
  const key = String(mb);
  let mw = planUploaders.get(key);
  if (!mw) {
    mw = makeUploader(mb);
    if (planUploaders.size > 32) planUploaders.clear();
    planUploaders.set(key, mw);
  }
  return mw;
}

function isAdminReq(req) {
  return hasValidAdminKey(req) || (req.user?.authenticated && req.user?.role === "admin");
}

function firstStr(v, maxLen = 200) {
  const raw = Array.isArray(v) ? v[0] : v;
  if (raw == null) return "";
  return String(raw).trim().slice(0, maxLen);
}

function byodUpgradeHint() {
  return {
    code: "BYOD_LIMIT_REACHED",
    plan: "premium",
    message_vi: "Nâng cấp Premium để đính kèm nhiều tài liệu đối chiếu hơn.",
  };
}

function recordIngestCostIfDone(jobId, userId = null) {
  if (!jobId || loggedIngestCostJobs.has(jobId)) return;
  try {
    const job = getJob(jobId, null);
    if (!job || job.status !== "done") return;
    loggedIngestCostJobs.add(jobId);
    if (loggedIngestCostJobs.size > 5000) loggedIngestCostJobs.clear();
    const ing = job.result?.ingested;
    if (ing && (ing.costUSD > 0 || ing.chars > 0)) {
      recordCost({
        checkId: null,
        userId: userId || "admin",
        model: `embed/${ing.engine || "unknown"}`,
        inputTokens: Math.ceil((ing.chars || 0) / 4),
        outputTokens: 0,
        costUSD: ing.costUSD || 0,
      });
    }
  } catch { /* không làm gián đoạn luồng chính */ }
}

r.get("/syllabus", (_req, res, next) => {
  try {
    res.json({ syllabi: listAvailableSyllabi() });
  } catch (e) { next(e); }
});

// Nạp tài liệu chạy NỀN, trả 202 ngay.
// Kiểm tra hạn mức BYOD & giới hạn dung lượng theo gói TRƯỚC khi đệm file lớn vào RAM.
r.post("/textbooks", (req, res, next) => {
  const admin = isAdminReq(req);
  let uploader = uploadBook;
  let routeMaxMb = TEXTBOOK_ROUTE_MAX_MB;

  if (!admin) {
    try {
      const preUid = reqUserId(req);
      const u = ensureUser(preUid);
      const limits = byodLimits(u.plan);
      const isPrem = String(u.plan || "free").toLowerCase() === "premium" || quotaUnlimited();
      const currentBooks = db.prepare("SELECT COUNT(*) AS c FROM textbooks WHERE user_id=?").get(preUid).c || 0;
      const inFlightJobs = db.prepare("SELECT COUNT(*) AS c FROM ingest_jobs WHERE user_id=? AND status IN ('queued','processing')").get(preUid).c || 0;
      if (currentBooks + inFlightJobs >= limits.maxBooks) {
        return res.status(402).json({
          error_code: "BYOD_LIMIT_REACHED",
          message_vi: `Gói hiện tại chỉ cho phép đính kèm tối đa ${limits.maxBooks} tài liệu riêng. Hãy xóa tài liệu cũ hoặc nâng cấp Premium.`,
          upgrade_hint: byodUpgradeHint(),
          retryable: false,
        });
      }
      if (!isPrem && Number(u.byod_ingests_month || 0) >= limits.maxIngestsPerMonth) {
        return res.status(402).json({
          error_code: "BYOD_LIMIT_REACHED",
          message_vi: `Gói hiện tại chỉ cho phép nạp tối đa ${limits.maxIngestsPerMonth} lượt tài liệu riêng trong tháng này. Hãy nâng cấp Premium để tiếp tục.`,
          upgrade_hint: byodUpgradeHint(),
          retryable: false,
        });
      }
      routeMaxMb = Math.min(TEXTBOOK_ROUTE_MAX_MB, limits.maxMb);
      uploader = getPlanUploader(routeMaxMb);
    } catch (e) {
      return next(e);
    }
  }

  uploader(req, res, async (multerErr) => {
    try {
      if (multerErr) {
        if (multerErr.code === "LIMIT_FILE_SIZE") {
          return res.status(413).json({ error_code: "FILE_TOO_LARGE", message_vi: `File vượt giới hạn ${routeMaxMb}MB. Hãy nạp từng chương riêng.`, retryable: false });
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
      const rawName = String(req.file.originalname || "");
      if (rawName.includes("..") || rawName.includes("/") || rawName.includes("\\") || rawName.includes("\0")) {
        const e = new Error("Tên file không hợp lệ.");
        e.code = "UNSUPPORTED_TYPE"; e.status = 415;
        throw e;
      }
      const originalName = truncateFilenamePreservingExt(rawName, 200);

      const scope = firstStr(req.body?.scope, 20).toLowerCase();
      const wantShared = scope === "shared";
      if (wantShared && !admin) {
        return res.status(403).json({
          error_code: "FORBIDDEN",
          message_vi: "Chỉ quản trị viên mới được nạp tài liệu dùng chung hệ thống.",
          retryable: false,
        });
      }

      const userId = wantShared ? null : reqUserId(req);
      let customLimits = null;
      let reservedByodIngest = false;
      if (!wantShared) {
        const u = ensureUser(userId);
        const limits = byodLimits(u.plan);
        const isPrem = String(u.plan || "free").toLowerCase() === "premium" || quotaUnlimited();
        const currentBooks = db.prepare("SELECT COUNT(*) AS c FROM textbooks WHERE user_id=?").get(userId).c || 0;
        const inFlightJobs = db.prepare("SELECT COUNT(*) AS c FROM ingest_jobs WHERE user_id=? AND status IN ('queued','processing')").get(userId).c || 0;
        if (currentBooks + inFlightJobs >= limits.maxBooks) {
          return res.status(402).json({
            error_code: "BYOD_LIMIT_REACHED",
            message_vi: `Gói hiện tại chỉ cho phép đính kèm tối đa ${limits.maxBooks} tài liệu riêng. Hãy xóa tài liệu cũ hoặc nâng cấp Premium.`,
            upgrade_hint: byodUpgradeHint(),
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
        if (isPrem) {
          db.prepare("UPDATE users SET byod_ingests_month = COALESCE(byod_ingests_month, 0) + 1 WHERE id=?").run(userId);
          reservedByodIngest = true;
        } else {
          const upd = db.prepare(
            `UPDATE users
             SET byod_ingests_month = COALESCE(byod_ingests_month, 0) + 1
             WHERE id = ?
               AND COALESCE(byod_ingests_month, 0) < ?`
          ).run(userId, limits.maxIngestsPerMonth);
          if (upd.changes !== 1) {
            return res.status(402).json({
              error_code: "BYOD_LIMIT_REACHED",
              message_vi: `Gói hiện tại chỉ cho phép nạp tối đa ${limits.maxIngestsPerMonth} lượt tài liệu riêng trong tháng này. Hãy nâng cấp Premium để tiếp tục.`,
              upgrade_hint: byodUpgradeHint(),
              retryable: false,
            });
          }
          reservedByodIngest = true;
        }
        const base = bookLimits();
        customLimits = {
          ...base,
          maxMb: limits.maxMb,
          maxBytes: limits.maxMb * 1024 * 1024,
          maxPages: limits.maxPages,
          maxChars: Math.min(base.maxChars, limits.maxChars),
        };
      }

      const subject = firstStr(req.body?.subject, 80);
      const grade = firstStr(req.body?.grade, 80);
      const bookSeries = firstStr(req.body?.bookSeries ?? req.body?.book_series, 80);
      const title = firstStr(req.body?.title, 200);
      const chapterInfo = firstStr(req.body?.chapter_info, 120);

      const allowOcr = admin ? true : allowServerOcr();
      let job;
      try {
        job = createJob({
          originalName,
          buffer: req.file.buffer,
          mimetype: req.file.mimetype || "",
          userId,
          allowOcr,
          limits: customLimits,
          meta: {
            subject,
            grade,
            bookSeries,
            title,
            ...(chapterInfo ? { chapter_info: chapterInfo } : {}),
          },
        });
      } catch (jobErr) {
        if (reservedByodIngest && userId) {
          try {
            db.prepare("UPDATE users SET byod_ingests_month = MAX(0, COALESCE(byod_ingests_month, 0) - 1) WHERE id=?").run(userId);
          } catch {}
        }
        throw jobErr;
      }
      enqueue(job.id);
      Promise.resolve(scheduleRun()).then(() => recordIngestCostIfDone(job.id, userId)).catch(() => {});
      res.status(202).json({
        job_id: job.id,
        status: "queued",
        scope: wantShared ? "shared" : "personal",
        message_vi: "Đã nhận tài liệu, đang xử lý nền.",
        poll_url: `/api/textbooks/jobs/${job.id}`,
      });
    } catch (e) {
      next(e);
    } finally {
      if (req.file) req.file.buffer = null;
    }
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
    if (job.status === "done") {
      recordIngestCostIfDone(job.id, admin ? null : reqUserId(req));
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
      limits: { ...limits, used_books: personalCount, used_ingests_month: Number(u.byod_ingests_month || 0) },
    });
  } catch (e) { next(e); }
});

r.delete("/textbooks/:id", (req, res, next) => {
  try {
    const userId = reqUserId(req);
    const admin = isAdminReq(req);
    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = db.prepare("SELECT id, user_id FROM textbooks WHERE id=?").get(req.params.id);
      if (!existing) {
        db.exec("ROLLBACK");
        const e = new Error("Không tìm thấy tài liệu.");
        e.code = "NOT_FOUND"; e.status = 404;
        throw e;
      }
      if (!admin && existing.user_id !== userId) {
        db.exec("ROLLBACK");
        return res.status(403).json({
          error_code: "FORBIDDEN",
          message_vi: "Bạn không có quyền xóa tài liệu này.",
          retryable: false,
        });
      }
      db.prepare("DELETE FROM chunks WHERE textbook_id=?").run(req.params.id);
      db.prepare("DELETE FROM textbooks WHERE id=?").run(req.params.id);
      db.exec("COMMIT");
    } catch (txErr) {
      try { db.exec("ROLLBACK"); } catch {}
      throw txErr;
    }
    res.json({ ok: true });
  } catch (e) { next(e); }
});

r.post("/references", async (req, res, next) => {
  try {
    const b = req.body ?? {};
    if (b.query != null && typeof b.query !== "string") {
      return res.status(400).json({ error_code: "BAD_REQUEST", message_vi: "query phải là chuỗi văn bản.", retryable: false });
    }
    const q = String(b.query ?? "").trim();
    if (!q) {
      return res.status(400).json({ error_code: "INPUT_EMPTY", message_vi: "Cần query (nội dung câu hỏi).", retryable: false });
    }
    if (q.length > MAX_REF_QUERY_LEN) {
      return res.status(400).json({ error_code: "QUERY_TOO_LONG", message_vi: `Truy vấn tối đa ${MAX_REF_QUERY_LEN} ký tự.`, retryable: false });
    }
    const userId = reqUserId(req);
    if (!hasAnyTextbook(userId)) {
      return res.json({ status: "no_textbooks", reason: "Chưa có tài liệu đối chiếu nào trong kho.", citations: [] });
    }
    const out = await retrieve({
      query: q,
      subject: b.subject, grade: b.grade, bookSeries: b.bookSeries,
      userId,
      topK: b.topK != null ? Math.max(1, Math.min(5, Number(b.topK) || 3)) : undefined,
    });
    if (out?.usage && (out.usage.costUSD > 0 || out.usage.chars > 0)) {
      recordCost({
        checkId: null,
        userId,
        model: out.usage.engine ? `embed/${out.usage.engine}` : "embed/retrieve",
        inputTokens: Math.ceil((out.usage.chars || 0) / 4),
        outputTokens: 0,
        costUSD: out.usage.costUSD || 0,
      });
    } else {
      const ecfg = embedConfig();
      if (String(ecfg.provider || "").toLowerCase() === "gemini") {
        const chars = q.length;
        const costUSD = (chars / 1000) * (ecfg.pricePer1kChars || 0);
        if (costUSD > 0 || chars > 0) {
          recordCost({
            checkId: null,
            userId,
            model: `embed/gemini/${ecfg.model}`,
            inputTokens: Math.ceil(chars / 4),
            outputTokens: 0,
            costUSD,
          });
        }
      }
    }
    res.json(out);
  } catch (e) { next(e); }
});

export default r;
