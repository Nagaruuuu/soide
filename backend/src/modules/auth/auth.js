// Auth 0đ phụ thuộc: scrypt (Node built-in) + HMAC-SHA256 JWT trong HttpOnly cookie.
// Hỗ trợ chế độ dev (fallback CURRENT_USER khi AUTH_REQUIRED!=1) và production (AUTH_REQUIRED=1).
import crypto from "node:crypto";
import { promisify } from "node:util";
import { db } from "../../db/db.js";
import { CURRENT_USER, adminApiKey, authRequired, authSecret } from "../../config.js";

const scryptAsync = promisify(crypto.scrypt);
const COOKIE_NAME = "soide_token";
const TOKEN_TTL_SEC = 30 * 24 * 3600; // 30 ngày

// Hash giả cố định dùng để cân bằng thời gian khi email không tồn tại (chống timing oracle).
const DUMMY_SALT = "0123456789abcdef0123456789abcdef";
export const DUMMY_PASSWORD_HASH = `${DUMMY_SALT}:${crypto.scryptSync("soide-dummy-timing-guard", DUMMY_SALT, 64).toString("hex")}`;

function b64uEncode(buf) {
  return Buffer.from(buf).toString("base64url");
}

function b64uDecode(str) {
  return Buffer.from(str, "base64url").toString("utf8");
}

function assertValidPasswordInput(password) {
  if (typeof password !== "string") {
    const e = new Error("Mật khẩu phải là chuỗi hợp lệ.");
    e.code = "BAD_PASSWORD"; e.status = 400;
    throw e;
  }
  if (password.length < 6) {
    const e = new Error("Mật khẩu phải có ít nhất 6 ký tự.");
    e.code = "BAD_PASSWORD"; e.status = 400;
    throw e;
  }
  if (password.length > 200) {
    const e = new Error("Mật khẩu tối đa 200 ký tự.");
    e.code = "BAD_PASSWORD"; e.status = 400;
    throw e;
  }
  return password;
}

export function hashPassword(password) {
  const pw = assertValidPasswordInput(typeof password === "string" ? password : String(password || ""));
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(pw, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password, stored) {
  const pw = typeof password === "string" ? password : String(password || "");
  if (!pw || pw.length > 200) return false;
  const parts = String(stored || "").split(":");
  if (parts.length !== 2) return false;
  const [salt, hashHex] = parts;
  if (!salt || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = crypto.scryptSync(pw, salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

// Phiên bản bất đồng bộ cho HTTP routes (không chặn event loop khi nhiều user đăng nhập đồng thời).
export async function hashPasswordAsync(password) {
  const pw = assertValidPasswordInput(password);
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await scryptAsync(pw, salt, 64);
  return `${salt}:${Buffer.from(derived).toString("hex")}`;
}

export async function verifyPasswordAsync(password, stored) {
  if (typeof password !== "string" || !password || password.length > 200) return false;
  const parts = String(stored || "").split(":");
  if (parts.length !== 2) return false;
  const [salt, hashHex] = parts;
  if (!salt || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = Buffer.from(await scryptAsync(password, salt, 64));
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export function signToken({ sub, role = "teacher", email = "", tv = 1 }) {
  const header = b64uEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const now = Math.floor(Date.now() / 1000);
  const tokenVersion = Number.isInteger(tv) && tv >= 1 ? tv : 1;
  const payload = b64uEncode(JSON.stringify({
    sub,
    role,
    email,
    tv: tokenVersion,
    iat: now,
    exp: now + TOKEN_TTL_SEC,
  }));
  const body = `${header}.${payload}`;
  const sig = crypto.createHmac("sha256", authSecret()).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  const body = `${h}.${p}`;
  const expectedSig = crypto.createHmac("sha256", authSecret()).update(body).digest("base64url");
  const bufA = Buffer.from(s);
  const bufB = Buffer.from(expectedSig);
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) return null;
  try {
    const payload = JSON.parse(b64uDecode(p));
    if (!payload?.sub || typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function parseCookies(header = "") {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function isSecureCookie(req) {
  if (process.env.COOKIE_SECURE === "1") return true;
  if (process.env.COOKIE_SECURE === "0") return false;
  if (req?.secure) return true;
  // Khi đi qua Express (có req.app), Express đã tính req.secure dựa trên cấu hình trust proxy;
  // không tin raw X-Forwarded-Proto do client giả mạo khi req.secure === false.
  if (req?.app && typeof req.app.get === "function") return false;
  // Fallback an toàn cho unit test mock req không có req.app (lấy giá trị ngoài cùng bên phải).
  const raw = String(req?.headers?.["x-forwarded-proto"] || "");
  const parts = raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return parts.length > 0 && parts[parts.length - 1] === "https";
}

export function setAuthCookie(res, token, req = null) {
  const secure = isSecureCookie(req);
  const attrs = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${TOKEN_TTL_SEC}`,
    ...(secure ? ["Secure"] : []),
  ];
  res.setHeader("Set-Cookie", attrs.join("; "));
}

export function clearAuthCookie(res, req = null) {
  const secure = isSecureCookie(req);
  const attrs = [
    `${COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    ...(secure ? ["Secure"] : []),
  ];
  res.setHeader("Set-Cookie", attrs.join("; "));
}

function extractToken(req) {
  const auth = req.headers?.authorization || "";
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, "").trim();
  const cookies = parseCookies(req.headers?.cookie || "");
  return cookies[COOKIE_NAME] || "";
}

export function resolveAuthMiddleware(req, _res, next) {
  const token = extractToken(req);
  const payload = verifyToken(token);
  if (payload?.sub) {
    try {
      const u = db.prepare("SELECT id, email, display_name, plan, role, token_version FROM users WHERE id=?").get(payload.sub);
      if (u) {
        const dbTv = Number(u.token_version ?? 1);
        const tokTv = payload.tv;
        const tvValid = tokTv === undefined ? dbTv === 1 : tokTv === dbTv;
        if (tvValid) {
          req.user = {
            id: u.id,
            email: u.email || payload.email || null,
            display_name: u.display_name,
            plan: u.plan || "free",
            role: u.role || "teacher",
            authenticated: true,
          };
          return next();
        }
      }
    } catch { /* fallback below */ }
  }
  if (hasValidAdminKey(req)) {
    req.user = {
      id: "admin-key",
      display_name: "Admin API",
      role: "admin",
      plan: "premium",
      authenticated: true,
    };
    return next();
  }
  req.user = { id: CURRENT_USER, role: "teacher", authenticated: false };
  next();
}

export function requireAuth(req, res, next) {
  if (!authRequired() || req.user?.authenticated || hasValidAdminKey(req)) return next();
  return res.status(401).json({
    error_code: "AUTH_REQUIRED",
    message_vi: "Vui lòng đăng nhập để sử dụng tính năng này.",
    retryable: false,
  });
}

export function hasValidAdminKey(req) {
  const configured = adminApiKey();
  if (!configured) return false;
  const provided = String(req.headers?.["x-admin-key"] || "");
  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(configured);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function requireAdmin(req, res, next) {
  if (hasValidAdminKey(req)) return next();
  if (req.user?.authenticated && req.user?.role === "admin") return next();
  return res.status(403).json({
    error_code: "FORBIDDEN",
    message_vi: "Chỉ quản trị viên mới có quyền thực hiện thao tác này.",
    retryable: false,
  });
}

// Helper an toàn cho mọi route handler (khi chạy qua Express hay gọi trực tiếp trong test).
export function reqUserId(req) {
  return req?.user?.id || CURRENT_USER;
}
