import { Router } from "express";
import { createCheckWithAI, runCheck, createCheckJob, getCheckJob, getResults, review, getReport, removeCheck, listChecks, getMe } from "./checks.js";
import filesRouter from "./files.js";
import validateRouter from "./validate.js";
import aiReviewRouter from "./aiReview.js";
import aiSolveRouter from "./aiSolve.js";
import textbooksRouter from "./textbooks.js";
import authRouter from "./auth.js";
import adminRouter from "./admin.js";
import { requireAuth, reqUserId } from "../modules/auth/auth.js";
import { parseExamText } from "../modules/parser/parser.js";
const r = Router();

// Public auth + /me (trả trạng thái authenticated/auth_required)
r.use(authRouter);
r.get("/me", getMe);

// Protected APIs (yêu cầu đăng nhập khi AUTH_REQUIRED=1 / production)
r.use(requireAuth);
r.use(adminRouter);
r.use(filesRouter);
r.use(validateRouter);
r.use(aiReviewRouter);
r.use(aiSolveRouter);
r.use(textbooksRouter);
r.get("/checks", listChecks);
r.post("/checks", createCheckWithAI);
r.post("/checks/preview", (req, res) => {
  const { exam_text = "" } = req.body ?? {};
  if (exam_text != null && typeof exam_text !== "string") {
    return res.status(400).json({ error_code: "BAD_REQUEST", message_vi: "exam_text phải là chuỗi văn bản.", retryable: false });
  }
  if (exam_text.length > 20_000) return res.status(413).json({ error_code: "INPUT_TOO_LONG", message_vi: "Nội dung quá dài (tối đa ~20.000 ký tự).", retryable: false });
  const parsed = parseExamText(exam_text);
  res.json({ questions: parsed.slice(0, 50), warnings: parsed.warnings || [] });
});
r.post("/checks/:id/run", runCheck);
// Chạy nền: trả 202 ngay + job_id; FE poll /api/check-jobs/:jobId.
r.post("/checks/:id/run-async", (req, res, next) => {
  try {
    const { job, reused } = createCheckJob(req.params.id, reqUserId(req));
    res.status(reused ? 200 : 202).json({ ...job, reused });
  } catch (e) { next(e); }
});
r.get("/check-jobs/:jobId", (req, res, next) => {
  try {
    const job = getCheckJob(req.params.jobId, reqUserId(req));
    if (!job) return res.status(404).json({ error_code: "NOT_FOUND", message_vi: "Không tìm thấy phiên chạy.", retryable: false });
    res.json(job);
  } catch (e) { next(e); }
});
r.get("/checks/:id/results", getResults);
r.patch("/results/:qid", review);
r.get("/checks/:id/report", getReport);
r.delete("/checks/:id", removeCheck);
export default r;

