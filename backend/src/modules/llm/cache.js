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
