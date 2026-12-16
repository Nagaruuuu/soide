import crypto from "node:crypto";

// Cấu hình dùng chung. App hiện chạy CHẾ ĐỘ MỘT NGƯỜI DÙNG tường minh:
// user lấy từ server (APP_USER_ID), KHÔNG tin header x-user-id do client gửi.
// Khi có đăng nhập thật, chỉ cần thay resolveUser bằng session/JWT.
export const CURRENT_USER = process.env.APP_USER_ID || "demo-teacher";

// Bí mật ngẫu nhiên theo tiến trình cho chế độ dev khi AUTH_SECRET chưa cấu hình
// (tránh dùng chuỗi tĩnh dễ đoán). Production/AUTH_REQUIRED=1 vẫn bắt buộc AUTH_SECRET >= 16 ký tự.
const EPHEMERAL_DEV_SECRET = crypto.randomBytes(32).toString("hex");

function envNumber(name, fallback) {
  const raw = process.env[name];
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function freeQuota() {
  return Math.floor(envNumber("QUOTA_FREE", 30));
}

export function quotaUnlimited() {
  return String(process.env.QUOTA_UNLIMITED || "") === "1";
}

export function authRequired() {
  if (process.env.AUTH_REQUIRED === "1") return true;
  if (process.env.AUTH_REQUIRED === "0") return false;
  return process.env.NODE_ENV === "production";
}

export function authSecret() {
  return process.env.AUTH_SECRET || EPHEMERAL_DEV_SECRET;
}

export function adminApiKey() {
  return process.env.ADMIN_API_KEY || "";
}

export function allowServerOcr() {
  if (process.env.ALLOW_SERVER_OCR === "1") return true;
  if (process.env.ALLOW_SERVER_OCR === "0") return false;
  return process.env.NODE_ENV !== "production";
}

export function aiCacheEnabled() {
  if (process.env.AI_CACHE_ENABLED === "1") return true;
  if (process.env.AI_CACHE_ENABLED === "0") return false;
  return process.env.NODE_ENV === "production";
}

export function byodLimits(plan = "free") {
  const isPremium = String(plan || "").toLowerCase() === "premium" || quotaUnlimited();
  return {
    maxBooks: isPremium
      ? Math.floor(envNumber("BYOD_PREMIUM_MAX_BOOKS", 10))
      : Math.floor(envNumber("BYOD_FREE_MAX_BOOKS", 1)),
    maxMb: isPremium
      ? envNumber("BYOD_PREMIUM_MAX_MB", 15)
      : envNumber("BYOD_FREE_MAX_MB", 5),
    maxPages: isPremium
      ? Math.floor(envNumber("BYOD_PREMIUM_MAX_PAGES", 120))
      : Math.floor(envNumber("BYOD_FREE_MAX_PAGES", 40)),
    maxChars: isPremium
      ? Math.floor(envNumber("BYOD_PREMIUM_MAX_CHARS", 300_000))
      : Math.floor(envNumber("BYOD_FREE_MAX_CHARS", 100_000)),
    maxIngestsPerMonth: isPremium
      ? Math.floor(envNumber("BYOD_PREMIUM_MAX_INGESTS_MONTH", 100))
      : Math.floor(envNumber("BYOD_FREE_MAX_INGESTS_MONTH", 5)),
  };
}

export function corsOrigins() {
  const raw = process.env.CORS_ORIGIN;
  if (raw && raw.trim()) {
    return raw.split(",").map((s) => s.trim()).filter(Boolean);
  }
  return ["http://localhost:5176", "http://127.0.0.1:5176"];
}

// Kiểm tra sớm các biến số/bắt buộc. Trả về danh sách lỗi cấu hình nghiêm trọng.
export function validateEnv() {
  const problems = [];
  const positiveNumeric = [
    "RATE_LIMIT_MAX", "RATE_LIMIT_WINDOW_MS", "RATE_LIMIT_POLL_MAX",
    "LLM_TIMEOUT_MS", "DEEPSEEK_TIMEOUT_MS", "RAG_TIMEOUT_MS",
    "LLM_CONCURRENCY", "SOLVER_CONCURRENCY", "AI_SOLVE_CONCURRENCY",
    "CHECK_JOB_CONCURRENCY", "MAX_ACTIVE_JOBS_PER_USER",
    "FILE_MAX_MB", "FILE_MAX_PAGES", "BOOK_MAX_MB", "BOOK_MAX_PAGES",
    "EXTRACT_MAX_MB", "AUTH_LOGIN_RATE_MAX", "AUTH_REGISTER_RATE_MAX",
  ];
  for (const key of positiveNumeric) {
    const raw = process.env[key];
    if (raw == null || raw === "") continue;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) problems.push(`${key}="${raw}" phải là số dương (> 0)`);
  }
  const nonNegativeNumeric = [
    "PORT", "QUOTA_FREE",
    "LLM_MAX_OUTPUT_TOKENS", "LLM_SOLVE_MAX_OUTPUT_TOKENS",
    "AI_MAX_QUESTIONS_PER_RUN",
    "LLM_RPM_LIMIT", "DEEPSEEK_RPM_LIMIT",
    "LLM_MAX_CONCURRENCY", "DEEPSEEK_MAX_CONCURRENCY",
    "AI_BATCH_SIZE", "AI_HTTP_MAX_RETRIES",
    "LLM_STRONG_PRICE_IN", "LLM_STRONG_PRICE_OUT", "LLM_STRONG_CACHE_HIT_PRICE_IN",
    "DEEPSEEK_MAX_OUTPUT_TOKENS", "DEEPSEEK_MAX_INPUT_TOKENS",
    "DEEP_MAX_QUESTIONS_PER_RUN", "CROSS_ADJUDICATOR_MAX",
    "CROSS_MAX_COST_USD",
    "RAG_TOP_K", "RAG_MIN_SCORE", "RAG_MIN_TOP_SCORE",
    "BYOD_FREE_MAX_BOOKS", "BYOD_PREMIUM_MAX_BOOKS",
    "BYOD_FREE_MAX_MB", "BYOD_PREMIUM_MAX_MB",
    "BYOD_FREE_MAX_PAGES", "BYOD_PREMIUM_MAX_PAGES",
    "BYOD_FREE_MAX_CHARS", "BYOD_PREMIUM_MAX_CHARS",
    "BYOD_FREE_MAX_INGESTS_MONTH", "BYOD_PREMIUM_MAX_INGESTS_MONTH",
  ];
  for (const key of nonNegativeNumeric) {
    const raw = process.env[key];
    if (raw == null || raw === "") continue;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) problems.push(`${key}="${raw}" không phải số không âm`);
  }
  const port = Number(process.env.PORT || 8010);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    problems.push(`PORT="${process.env.PORT}" không hợp lệ (1-65535)`);
  }
  if (authRequired() && (!process.env.AUTH_SECRET || process.env.AUTH_SECRET.length < 16)) {
    problems.push("AUTH_SECRET phải có ít nhất 16 ký tự khi AUTH_REQUIRED=1 hoặc NODE_ENV=production");
  }
  return problems;
}
