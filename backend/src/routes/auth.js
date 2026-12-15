// Đăng ký / Đăng nhập / Đăng xuất giáo viên (JWT HttpOnly cookie).
import { Router } from "express";
import { randomUUID } from "node:crypto";
import { db } from "../db/db.js";
import { freeQuota, quotaUnlimited } from "../config.js";
import { clearAuthCookie, hashPassword, setAuthCookie, signToken, verifyPassword } from "../modules/auth/auth.js";

const r = Router();

function currentMonth() {
  return new Date().toISOString().slice(0, 7);
}

function normEmail(v) {
  return String(v || "").trim().toLowerCase();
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

r.post("/auth/register", (req, res, next) => {
  try {
    const email = normEmail(req.body?.email);
    const password = String(req.body?.password || "");
    const displayName = String(req.body?.display_name || "").trim().slice(0, 80) || email.split("@")[0] || "Giáo viên";
    if (!isValidEmail(email)) {
      return res.status(400).json({ error_code: "BAD_EMAIL", message_vi: "Email không hợp lệ.", retryable: false });
    }
    const existing = db.prepare("SELECT id FROM users WHERE lower(email)=?").get(email);
    if (existing) {
      return res.status(409).json({ error_code: "EMAIL_EXISTS", message_vi: "Email này đã được đăng ký.", retryable: false });
    }
    const passwordHash = hashPassword(password);
    const id = randomUUID();
    const now = new Date().toISOString();
    const unlimited = quotaUnlimited();
    const plan = unlimited ? "premium" : "free";
    const quota = unlimited ? 999999 : freeQuota();
    try {
      db.prepare(
        "INSERT INTO users(id, display_name, email, password_hash, role, plan, monthly_quota, used_this_month, quota_month, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)"
      ).run(id, displayName, email, passwordHash, "teacher", plan, quota, 0, currentMonth(), now);
    } catch (insErr) {
      if (/UNIQUE constraint/i.test(insErr?.message || "")) {
        return res.status(409).json({ error_code: "EMAIL_EXISTS", message_vi: "Email này đã được đăng ký.", retryable: false });
      }
      throw insErr;
    }

    const u = db.prepare("SELECT * FROM users WHERE id=?").get(id);
    const token = signToken({ sub: u.id, role: u.role, email: u.email });
    setAuthCookie(res, token, req);
    res.status(201).json({ user: publicUser(u), authenticated: true });
  } catch (e) { next(e); }
});

r.post("/auth/login", (req, res, next) => {
  try {
    const email = normEmail(req.body?.email);
    const password = String(req.body?.password || "");
    if (!email || !password) {
      return res.status(400).json({ error_code: "BAD_CREDENTIALS", message_vi: "Vui lòng nhập đầy đủ email và mật khẩu.", retryable: false });
    }
    const u = db.prepare("SELECT * FROM users WHERE lower(email)=?").get(email);
    if (!u || !u.password_hash || !verifyPassword(password, u.password_hash)) {
      return res.status(401).json({ error_code: "INVALID_LOGIN", message_vi: "Email hoặc mật khẩu không đúng.", retryable: false });
    }
    const token = signToken({ sub: u.id, role: u.role || "teacher", email: u.email });
    setAuthCookie(res, token, req);
    res.json({ user: publicUser(u), authenticated: true });
  } catch (e) { next(e); }
});

r.post("/auth/logout", (req, res) => {
  clearAuthCookie(res, req);
  res.json({ ok: true });
});

export default r;
