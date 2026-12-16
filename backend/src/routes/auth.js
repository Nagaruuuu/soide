// Đăng ký / Đăng nhập / Đăng xuất giáo viên (JWT HttpOnly cookie).
import { Router } from "express";
import { randomUUID } from "node:crypto";
import { db } from "../db/db.js";
import { freeQuota, quotaUnlimited } from "../config.js";
import {
  DUMMY_PASSWORD_HASH,
  clearAuthCookie,
  hashPasswordAsync,
  setAuthCookie,
  signToken,
  verifyPasswordAsync,
} from "../modules/auth/auth.js";
import { ensureUser } from "../modules/quota/quota.js";
import { rateLimit } from "../middleware/rateLimit.js";

const r = Router();

const loginRateLimit = rateLimit({
  windowMs: Number(process.env.AUTH_LOGIN_RATE_WINDOW_MS || 15 * 60_000),
  max: () => Number(process.env.AUTH_LOGIN_RATE_MAX || 10),
  keyByIp: true,
});

const registerRateLimit = rateLimit({
  windowMs: Number(process.env.AUTH_REGISTER_RATE_WINDOW_MS || 60 * 60_000),
  max: () => Number(process.env.AUTH_REGISTER_RATE_MAX || 5),
  keyByIp: true,
});

function currentMonth() {
  return new Date().toISOString().slice(0, 7);
}

function normEmail(v) {
  return typeof v === "string" ? v.trim().toLowerCase() : "";
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 160;
}

function publicUser(u) {
  const quota = Number(u.monthly_quota ?? freeQuota());
  const used = Number(u.used_this_month ?? 0);
  const premium = String(u.plan || "free").toLowerCase() === "premium" || quotaUnlimited();
  return {
    id: u.id,
    email: u.email || null,
    display_name: u.display_name,
    role: u.role || "teacher",
    plan: premium ? "premium" : u.plan,
    monthly_quota: quota,
    used_this_month: used,
    quota_left: premium ? null : Math.max(0, quota - used),
    unlimited: premium,
  };
}

r.post("/auth/register", registerRateLimit, async (req, res, next) => {
  try {
    if (typeof req.body?.email !== "string" || typeof req.body?.password !== "string") {
      return res.status(400).json({ error_code: "BAD_CREDENTIALS", message_vi: "Email và mật khẩu phải là chuỗi hợp lệ.", retryable: false });
    }
    const email = normEmail(req.body.email);
    const password = req.body.password;
    const rawName = typeof req.body?.display_name === "string" ? req.body.display_name : "";
    const displayName = rawName.trim().slice(0, 80) || email.split("@")[0] || "Giáo viên";
    if (!isValidEmail(email)) {
      return res.status(400).json({ error_code: "BAD_EMAIL", message_vi: "Email không hợp lệ.", retryable: false });
    }
    const existing = db.prepare("SELECT id FROM users WHERE lower(email)=?").get(email);
    if (existing) {
      return res.status(409).json({ error_code: "EMAIL_EXISTS", message_vi: "Email này đã được đăng ký.", retryable: false });
    }
    const passwordHash = await hashPasswordAsync(password);
    const id = randomUUID();
    const now = new Date().toISOString();
    const unlimited = quotaUnlimited();
    const plan = unlimited ? "premium" : "free";
    const quota = unlimited ? 999999 : freeQuota();
    try {
      db.prepare(
        "INSERT INTO users(id, display_name, email, password_hash, role, plan, monthly_quota, used_this_month, quota_month, token_version, byod_ingests_month, created_at) VALUES(?,?,?,?,?,?,?,?,?,1,0,?)"
      ).run(id, displayName, email, passwordHash, "teacher", plan, quota, 0, currentMonth(), now);
    } catch (insErr) {
      if (/UNIQUE constraint/i.test(insErr?.message || "")) {
        return res.status(409).json({ error_code: "EMAIL_EXISTS", message_vi: "Email này đã được đăng ký.", retryable: false });
      }
      throw insErr;
    }

    const u = db.prepare("SELECT * FROM users WHERE id=?").get(id);
    const token = signToken({ sub: u.id, role: u.role, email: u.email, tv: Number(u.token_version ?? 1) });
    setAuthCookie(res, token, req);
    res.status(201).json({ user: publicUser(u), authenticated: true });
  } catch (e) { next(e); }
});

r.post("/auth/login", loginRateLimit, async (req, res, next) => {
  try {
    if (typeof req.body?.email !== "string" || typeof req.body?.password !== "string") {
      return res.status(400).json({ error_code: "BAD_CREDENTIALS", message_vi: "Vui lòng nhập đầy đủ email và mật khẩu hợp lệ.", retryable: false });
    }
    const email = normEmail(req.body.email);
    const password = req.body.password;
    if (!email || !password) {
      return res.status(400).json({ error_code: "BAD_CREDENTIALS", message_vi: "Vui lòng nhập đầy đủ email và mật khẩu.", retryable: false });
    }
    const u = db.prepare("SELECT * FROM users WHERE lower(email)=?").get(email);
    if (!u || !u.password_hash) {
      // Chống timing oracle: luôn chạy scrypt giả để thời gian phản hồi đồng nhất.
      await verifyPasswordAsync(password, DUMMY_PASSWORD_HASH);
      return res.status(401).json({ error_code: "INVALID_LOGIN", message_vi: "Email hoặc mật khẩu không đúng.", retryable: false });
    }
    const ok = await verifyPasswordAsync(password, u.password_hash);
    if (!ok) {
      return res.status(401).json({ error_code: "INVALID_LOGIN", message_vi: "Email hoặc mật khẩu không đúng.", retryable: false });
    }
    // Làm mới hạn mức tháng (reset nếu sang tháng mới) trước khi trả về thông tin user.
    const freshUser = ensureUser(u.id);
    const token = signToken({
      sub: freshUser.id,
      role: freshUser.role || "teacher",
      email: freshUser.email,
      tv: Number(freshUser.token_version ?? 1),
    });
    setAuthCookie(res, token, req);
    res.json({ user: publicUser(freshUser), authenticated: true });
  } catch (e) { next(e); }
});

r.post("/auth/logout", (req, res) => {
  if (req.user?.authenticated && req.user?.id && req.user.id !== "admin-key") {
    try {
      db.prepare("UPDATE users SET token_version = COALESCE(token_version, 1) + 1 WHERE id=?").run(req.user.id);
    } catch { /* không chặn logout nếu DB lỗi tạm */ }
  }
  clearAuthCookie(res, req);
  res.json({ ok: true });
});

export default r;
