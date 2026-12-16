// Cache kết quả AI theo nội dung câu hỏi + phương án + provider + model + prompt template + trích dẫn SGK.
// Tiết kiệm 30-50% chi phí AI khi nhiều GV kiểm tra câu hỏi trùng hoặc chạy lại đề.
// CHỈ bật khi AI_CACHE_ENABLED=1 (hoặc NODE_ENV=production), KHÔNG cache lỗi/fallback.
import crypto from "node:crypto";
import { db } from "../../db/db.js";
import { aiCacheEnabled } from "../../config.js";

function norm(s) {
  return String(s ?? "").replace(/\s+/g, " ").trim();
}

export function hashPromptTemplate(text = "") {
  return crypto.createHash("sha256").update(String(text ?? ""), "utf8").digest("hex").slice(0, 16);
}

export function buildQuestionCacheKey({ mode, provider = "", model, promptHash = "", question = {}, solverAns = "", citations = null }) {
  const citKey = Array.isArray(citations) && citations.length
    ? crypto.createHash("sha256").update(JSON.stringify(citations.map((c) => ({
        id: c?.id || "",
        title: norm(c?.title),
        chapter: norm(c?.chapter),
        page: c?.page ?? null,
        page_source: c?.page_source || "",
        text_source: c?.text_source || "",
        content: norm(c?.content),
      }))), "utf8").digest("hex")
    : "";
  const payload = JSON.stringify({
    v: 2,
    mode,
    provider: String(provider || "").toLowerCase(),
    model: String(model || ""),
    promptHash: String(promptHash || ""),
    content: norm(question.content),
    opt_a: norm(question.opt_a),
    opt_b: norm(question.opt_b),
    opt_c: norm(question.opt_c),
    opt_d: norm(question.opt_d),
    opt_e: norm(question.opt_e),
    opt_f: norm(question.opt_f),
    expected: mode === "argue" ? norm(question.expected_answer).toUpperCase() : "",
    solverAns: mode === "argue" ? norm(solverAns).toUpperCase() : "",
    citKey,
  });
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}

function cacheTtlDays() {
  const raw = process.env.AI_CACHE_TTL_DAYS;
  if (raw == null || String(raw).trim() === "") return 30;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 30;
}

export function getCachedAiResult(cacheKey) {
  if (!aiCacheEnabled() || !cacheKey) return null;
  try {
    const row = db.prepare("SELECT result_json, created_at FROM ai_question_cache WHERE cache_key=?").get(cacheKey);
    if (!row?.result_json) return null;
    const ttlDays = cacheTtlDays();
    if (ttlDays === 0) return null;
    if (ttlDays > 0) {
      const createdMs = Date.parse(row.created_at || "");
      if (!Number.isFinite(createdMs) || (Date.now() - createdMs) > ttlDays * 86400_000) {
        return null;
      }
    }
    const parsed = JSON.parse(row.result_json);
    if (!parsed || parsed.status === "fallback" || parsed.status === "no-key") return null;
    return {
      ...parsed,
      usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, latencyMs: 0, calls: 0, cacheHit: true },
    };
  } catch {
    return null;
  }
}

export function setCachedAiResult(cacheKey, { model, mode, result }) {
  if (!aiCacheEnabled() || !cacheKey || !result) return;
  if (result.status === "fallback" || result.status === "no-key") return;
  try {
    const clean = { ...result };
    delete clean.usage;
    db.prepare(
      "INSERT OR REPLACE INTO ai_question_cache(cache_key, model, mode, result_json, created_at) VALUES(?,?,?,?,?)"
    ).run(cacheKey, String(model || ""), String(mode || ""), JSON.stringify(clean), new Date().toISOString());
  } catch {
    // Không chặn luồng chính nếu cache lỗi
  }
}

// Singleflight in-memory: gộp các request AI giống hệt nhau đang bay song song thành 1 cuộc gọi mạng.
// Follower dùng lại kết quả (deep-clone + usage=0 để không đếm đúp chi phí); key luôn bị xóa trong finally.
const inflightRequests = new Map();
const instanceIds = new WeakMap();
let nextInstanceSeq = 0;

function objectInstanceId(obj) {
  if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return "";
  let id = instanceIds.get(obj);
  if (!id) {
    id = ++nextInstanceSeq;
    instanceIds.set(obj, id);
  }
  return String(id);
}

// Tạo khóa singleflight cách ly mock provider riêng biệt, custom fetch và endpoint baseUrl khác nhau.
export function inflightKeyFor(baseKey, { provider = null, fetchFn = null, baseUrl = "" } = {}) {
  if (!baseKey) return "";
  const parts = [];
  if (provider && String(provider.name || "").toLowerCase() === "mock") {
    parts.push(`mock#${objectInstanceId(provider)}`);
  }
  if (typeof fetchFn === "function" && fetchFn !== globalThis.fetch) {
    parts.push(`fetch#${objectInstanceId(fetchFn)}`);
  }
  if (baseUrl) {
    parts.push(`url:${String(baseUrl).replace(/\/$/, "").toLowerCase()}`);
  }
  return parts.length ? `${parts.join("|")}:${baseKey}` : baseKey;
}

function deepClonePlain(val) {
  if (!val || typeof val !== "object" || val instanceof Error) return val;
  if (Array.isArray(val)) return val.map(deepClonePlain);
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    out[k] = deepClonePlain(v);
  }
  return out;
}

function cloneResult(val, isFollower = false) {
  if (!val || typeof val !== "object" || Array.isArray(val)) return val;
  const copy = deepClonePlain(val);
  const isFailure = Boolean(copy.error || copy.error_code || copy.status === "fallback" || copy.status === "no-key");
  if (isFollower && copy.usage && typeof copy.usage === "object") {
    copy.usage = {
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      latencyMs: 0,
      calls: 0,
      batchCalls: 0,
      retries: 0,
      rateLimited: 0,
      cacheHit: !isFailure,
      coalesced: true,
    };
  }
  return copy;
}

export async function withInflightDedup(key, fn) {
  if (!key) return fn();
  if (inflightRequests.has(key)) {
    const shared = await inflightRequests.get(key);
    return cloneResult(shared, true);
  }
  const promise = Promise.resolve().then(fn);
  inflightRequests.set(key, promise);
  try {
    const result = await promise;
    return cloneResult(result, false);
  } finally {
    if (inflightRequests.get(key) === promise) {
      inflightRequests.delete(key);
    }
  }
}

export function buildEmbedCacheKey({ provider = "gemini", model = "", dim = 512, baseUrl = "", taskType = "", text = "" } = {}) {
  const payload = JSON.stringify({
    v: 2,
    mode: "embed",
    provider: String(provider || "").toLowerCase(),
    model: String(model || ""),
    dim: Number(dim || 512),
    baseUrl: String(baseUrl || "").replace(/\/$/, "").toLowerCase(),
    taskType: String(taskType || ""),
    text: norm(text).slice(0, 8000),
  });
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}

export function getCachedEmbedding(cacheKey) {
  if (!aiCacheEnabled() || !cacheKey) return null;
  try {
    const row = db.prepare("SELECT result_json, created_at FROM ai_question_cache WHERE cache_key=? AND mode='embed'").get(cacheKey);
    if (!row?.result_json) return null;
    const ttlDays = cacheTtlDays();
    if (ttlDays === 0) return null;
    if (ttlDays > 0) {
      const createdMs = Date.parse(row.created_at || "");
      if (!Number.isFinite(createdMs) || (Date.now() - createdMs) > ttlDays * 86400_000) {
        return null;
      }
    }
    const parsed = JSON.parse(row.result_json);
    return Array.isArray(parsed) && parsed.length ? parsed : null;
  } catch {
    return null;
  }
}

export function setCachedEmbedding(cacheKey, { model = "", vector = null } = {}) {
  if (!aiCacheEnabled() || !cacheKey || !Array.isArray(vector) || !vector.length) return;
  try {
    const compact = vector.map((n) => Math.round(Number(n) * 1e6) / 1e6);
    db.prepare(
      "INSERT OR REPLACE INTO ai_question_cache(cache_key, model, mode, result_json, created_at) VALUES(?,?,?,?,?)"
    ).run(cacheKey, String(model || ""), "embed", JSON.stringify(compact), new Date().toISOString());
  } catch {
    // Không chặn luồng chính nếu cache lỗi
  }
}
