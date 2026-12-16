// Quản trị hệ thống (khóa bởi ADMIN_API_KEY hoặc user.role='admin'):
// - Xem chi phí AI thực tế & thống kê người dùng
// - Nâng/hạ gói Premium cho user sau khi nhận chuyển khoản VietQR
// - Nạp/cập nhật mục lục chương trình theo môn/lớp
import { Router } from "express";
import { db } from "../db/db.js";
import { freeQuota } from "../config.js";
import { requireAdmin } from "../modules/auth/auth.js";
import { upsertSyllabusJson } from "../modules/knowledge/syllabus.js";

const r = Router();

r.use("/admin", requireAdmin);

r.get("/admin/stats", (_req, res, next) => {
  try {
    const users = db.prepare(
      "SELECT COUNT(*) AS total, SUM(CASE WHEN lower(plan)='premium' THEN 1 ELSE 0 END) AS premium FROM users"
    ).get();
    const checks = db.prepare("SELECT COUNT(*) AS total FROM checks").get();
    const cost = db.prepare(
      "SELECT COALESCE(SUM(cost_usd),0) AS cost_usd, COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens, COALESCE(SUM(cached_tokens),0) AS cached_tokens, COUNT(*) AS calls FROM ai_cost_log"
    ).get();
    const byModel = db.prepare(
      "SELECT model, COUNT(*) AS calls, COALESCE(SUM(cost_usd),0) AS cost_usd, COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens FROM ai_cost_log GROUP BY model ORDER BY cost_usd DESC"
    ).all();
    const cache = db.prepare("SELECT COUNT(*) AS entries FROM ai_question_cache").get();
    const books = db.prepare(
      "SELECT COUNT(*) AS total, SUM(CASE WHEN user_id IS NULL THEN 1 ELSE 0 END) AS shared, SUM(CASE WHEN user_id IS NOT NULL THEN 1 ELSE 0 END) AS byod FROM textbooks"
    ).get();
    res.json({
      users: { total: users.total || 0, premium: users.premium || 0 },
      checks: { total: checks.total || 0 },
      ai_cost: cost,
      ai_cost_by_model: byModel,
      ai_cache_entries: cache.entries || 0,
      textbooks: { total: books.total || 0, shared: books.shared || 0, byod: books.byod || 0 },
    });
  } catch (e) { next(e); }
});

r.post("/admin/upgrade", (req, res, next) => {
  try {
    const { user_id, email, plan = "premium", monthly_quota } = req.body ?? {};
    const uidStr = typeof user_id === "string" ? user_id.trim() : "";
    const emailStr = typeof email === "string" ? email.trim().toLowerCase() : "";
    if (!uidStr && !emailStr) {
      return res.status(400).json({ error_code: "BAD_REQUEST", message_vi: "Cần truyền user_id hoặc email.", retryable: false });
    }
    const rawPlan = typeof plan === "string" ? plan.trim().toLowerCase() : "";
    if (rawPlan !== "free" && rawPlan !== "premium") {
      return res.status(400).json({ error_code: "BAD_PLAN", message_vi: "Gói không hợp lệ (chỉ nhận 'free' hoặc 'premium').", retryable: false });
    }
    const targetPlan = rawPlan;
    let u = null;
    if (uidStr) u = db.prepare("SELECT * FROM users WHERE id=?").get(uidStr);
    else if (emailStr) u = db.prepare("SELECT * FROM users WHERE lower(email)=?").get(emailStr);
    if (!u) {
      return res.status(404).json({ error_code: "NOT_FOUND", message_vi: "Không tìm thấy người dùng.", retryable: false });
    }
    let nextQuota;
    if (monthly_quota != null) {
      const parsedQuota = Number(monthly_quota);
      if (!Number.isFinite(parsedQuota) || parsedQuota < 0) {
        return res.status(400).json({ error_code: "BAD_QUOTA", message_vi: "Hạn mức tháng không hợp lệ.", retryable: false });
      }
      nextQuota = Math.floor(parsedQuota);
    } else {
      nextQuota = targetPlan === "premium" ? 999999 : freeQuota();
    }
    db.prepare("UPDATE users SET plan=?, monthly_quota=? WHERE id=?").run(targetPlan, nextQuota, u.id);
    const updated = db.prepare("SELECT id, email, display_name, plan, monthly_quota, used_this_month FROM users WHERE id=?").get(u.id);
    res.json({ ok: true, user: updated });
  } catch (e) { next(e); }
});

r.post("/admin/syllabus", (req, res, next) => {
  try {
    const out = upsertSyllabusJson(req.body ?? {});
    res.json({ ok: true, ...out });
  } catch (e) { next(e); }
});

export default r;
