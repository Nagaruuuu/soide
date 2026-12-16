// Lớp vận chuyển HTTP thống nhất cho Gemini & DeepSeek:
// - Token-bucket RPM + concurrency pacer dùng chung theo provider (chống bão 429 khi nhiều job chạy song song).
// - Shared cooldown khi bất kỳ worker nào dính HTTP 429 (tôn trọng Retry-After + full-jitter backoff).
// - Hỗ trợ Gemini `responseSchema` + `thinkingConfig` (tự động ghi nhớ & bỏ `thinkingConfig` nếu model cũ trả 400).
// - Không bao giờ đưa API key vào URL hay log nội dung câu hỏi.
import { aiError, estimateTokens, withTimeout } from "../aiReview/provider.js";

const pacers = new Map();
const unsupportedThinkingModels = new Set();

function sleepAbortable(ms, signal) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(aiError("TIMEOUT", "AI quá thời gian.", 504, true));
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(aiError("TIMEOUT", "AI quá thời gian.", 504, true));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function fullJitterBackoff(attempt, baseMs = 400, capMs = 8000) {
  const exp = Math.min(capMs, baseMs * Math.pow(2, attempt));
  return Math.max(1, Math.floor(Math.random() * exp));
}

export function createProviderPacer({ rpm = 0, concurrency = 0 } = {}) {
  const maxConc = Number.isFinite(Number(concurrency)) && Number(concurrency) > 0 ? Math.floor(Number(concurrency)) : 0;
  const maxRpm = Number.isFinite(Number(rpm)) && Number(rpm) > 0 ? Number(rpm) : 0;
  const minGapMs = maxRpm > 0 ? Math.ceil(60_000 / maxRpm) : 0;

  let active = 0;
  const waiters = [];
  let nextSlotAt = 0;
  let cooldownUntil = 0;
  let waitedMs = 0;
  let cooldowns = 0;

  const acquireConcurrency = (signal) => {
    if (!maxConc || active < maxConc) {
      active++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(aiError("TIMEOUT", "AI quá thời gian.", 504, true));
      const entry = {
        resolve: () => {
          signal?.removeEventListener("abort", onAbort);
          active++;
          resolve();
        },
      };
      const onAbort = () => {
        const idx = waiters.indexOf(entry);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(aiError("TIMEOUT", "AI quá thời gian.", 504, true));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      waiters.push(entry);
    });
  };

  const releaseConcurrency = () => {
    active = Math.max(0, active - 1);
    while (waiters.length > 0 && (!maxConc || active < maxConc)) {
      const next = waiters.shift();
      next.resolve();
    }
  };

  return {
    async acquire(signal) {
      await acquireConcurrency(signal);
      try {
        for (;;) {
          const now = Date.now();
          const gateAt = Math.max(cooldownUntil, minGapMs > 0 ? nextSlotAt : 0);
          if (gateAt <= now) {
            if (minGapMs > 0) nextSlotAt = now + minGapMs;
            break;
          }
          const wait = gateAt - now;
          waitedMs += wait;
          await sleepAbortable(wait, signal);
        }
      } catch (e) {
        releaseConcurrency();
        throw e;
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        releaseConcurrency();
      };
    },
    cooldown(ms) {
      const dur = Math.max(0, Number(ms) || 0);
      if (!dur) return;
      cooldowns++;
      const until = Date.now() + dur;
      if (until > cooldownUntil) cooldownUntil = until;
    },
    stats() {
      return { waitedMs, cooldowns, active };
    },
  };
}

export function getProviderPacer(provider = "gemini") {
  const key = String(provider || "gemini").toLowerCase();
  const rpm = key === "deepseek"
    ? Number(process.env.DEEPSEEK_RPM_LIMIT || 0)
    : Number(process.env.LLM_RPM_LIMIT || 0);
  const conc = key === "deepseek"
    ? Number(process.env.DEEPSEEK_MAX_CONCURRENCY || 0)
    : Number(process.env.LLM_MAX_CONCURRENCY || 0);
  const cacheKey = `${key}:${rpm}:${conc}`;
  if (!pacers.has(cacheKey)) {
    pacers.set(cacheKey, createProviderPacer({ rpm, concurrency: conc }));
  }
  return pacers.get(cacheKey);
}

export function resetPacers() {
  pacers.clear();
  unsupportedThinkingModels.clear();
}

function parseRetryAfterMs(raw) {
  if (raw == null) return 0;
  const s = String(raw).trim();
  if (!s) return 0;
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    return Math.max(0, Math.round(Number(s) * 1000));
  }
  const ts = Date.parse(s);
  if (Number.isFinite(ts)) {
    return Math.max(0, ts - Date.now());
  }
  return 0;
}

function isThinkingConfigReject(status, msg = "") {
  return status === 400
    && /thinkingConfig|thinkingBudget|thinkingLevel|thinking_config|thinking_budget|thinking_level|thinking cannot be disabled|budget\s*0\s*is\s*invalid|budget\s+is\s+invalid/i.test(String(msg || ""));
}

function buildGeminiThinkingConfig({ thinkingBudget, thinkingLevel }) {
  if (thinkingLevel && String(thinkingLevel).trim()) {
    return { thinkingLevel: String(thinkingLevel).trim() };
  }
  if (thinkingBudget != null && thinkingBudget !== "" && thinkingBudget !== "auto") {
    const n = Number(thinkingBudget);
    if (Number.isFinite(n) && n >= 0) return { thinkingBudget: Math.floor(n) };
  }
  return null;
}

async function singleFetch({
  provider,
  model,
  apiKey,
  baseUrl,
  system,
  user,
  maxTokens,
  temperature,
  timeoutMs,
  signal,
  doFetch,
  responseSchema,
  thinkingCfg,
  deepseekThinking,
}) {
  const isDeepSeek = String(provider || "").toLowerCase() === "deepseek";
  const started = Date.now();
  const { signal: effSignal, done } = withTimeout(timeoutMs || 20000, signal || null);
  try {
    if (isDeepSeek) {
      const base = String(baseUrl || "https://api.deepseek.com").replace(/\/$/, "");
      const url = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
      const res = await doFetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        signal: effSignal,
        body: JSON.stringify({
          model: model || "deepseek-flash",
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          response_format: { type: "json_object" },
          max_tokens: maxTokens,
          temperature,
          thinking: { type: deepseekThinking === "enabled" ? "enabled" : "disabled" },
          stream: false,
        }),
      });
      const data = await (typeof res.json === "function"
        ? res.json().catch((err) => {
            if (err?.name === "AbortError") throw err;
            return {};
          })
        : Promise.resolve({}));
      if (res.status === 429) {
        const raMs = parseRetryAfterMs(res.headers?.get?.("retry-after"));
        const e = aiError("RATE_LIMITED", "Dịch vụ AI giới hạn tốc độ, thử lại sau.", 429, true);
        e.retryAfterMs = raMs;
        e.httpStatus = 429;
        throw e;
      }
      if (!res.ok) {
        const msg = data?.error?.message || `Dịch vụ AI lỗi HTTP ${res.status}.`;
        const e = aiError("LLM_API_ERROR", `AI lỗi HTTP ${res.status}: ${String(msg).slice(0, 180)}`, 502, res.status >= 500);
        e.httpStatus = res.status;
        e.rawMessage = msg;
        throw e;
      }
      const text = String(data?.choices?.[0]?.message?.content || "");
      if (!text.trim()) throw aiError("LLM_BAD_JSON", "AI trả về nội dung rỗng.", 502, true);
      const u = data?.usage || {};
      return {
        text,
        inputTokens: u.prompt_tokens ?? estimateTokens(system + user),
        outputTokens: u.completion_tokens ?? estimateTokens(text),
        cachedInputTokens: u.prompt_cache_hit_tokens ?? 0,
        latencyMs: Date.now() - started,
      };
    }

    // Gemini generateContent — API key chỉ đi qua header `x-goog-api-key`.
    const url = `${String(baseUrl || "https://generativelanguage.googleapis.com").replace(/\/$/, "")}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const generationConfig = {
      response_mime_type: "application/json",
      temperature,
      maxOutputTokens: maxTokens,
    };
    if (responseSchema) generationConfig.responseSchema = responseSchema;
    if (thinkingCfg) generationConfig.thinkingConfig = thinkingCfg;

    const res = await doFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      signal: effSignal,
      body: JSON.stringify({
        system_instruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: user }] }],
        generationConfig,
      }),
    });
    const data = await (typeof res.json === "function"
      ? res.json().catch((err) => {
          if (err?.name === "AbortError") throw err;
          return {};
        })
      : Promise.resolve({}));
    if (res.status === 429) {
      const raMs = parseRetryAfterMs(res.headers?.get?.("retry-after"));
      const e = aiError("RATE_LIMITED", "AI giới hạn tốc độ, thử lại sau.", 429, true);
      e.retryAfterMs = raMs;
      e.httpStatus = 429;
      throw e;
    }
    if (!res.ok) {
      const msg = data?.error?.message || "";
      const e = aiError(
        "LLM_API_ERROR",
        `AI lỗi HTTP ${res.status}${msg ? `: ${String(msg).slice(0, 180)}` : ""}`,
        502,
        res.status >= 500
      );
      e.httpStatus = res.status;
      e.rawMessage = msg;
      throw e;
    }
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const text = parts.map((p) => p.text || "").join("");
    if (!text.trim()) throw aiError("LLM_BAD_JSON", "AI trả về nội dung rỗng.", 502, true);
    const u = data?.usageMetadata || {};
    return {
      text,
      inputTokens: u.promptTokenCount ?? estimateTokens(system + user),
      outputTokens: u.candidatesTokenCount ?? estimateTokens(text),
      cachedInputTokens: u.cachedContentTokenCount ?? 0,
      latencyMs: Date.now() - started,
    };
  } catch (e) {
    if (e?.name === "AbortError") throw aiError("TIMEOUT", `AI quá thời gian (${timeoutMs || 20000}ms).`, 504, true);
    if (e?.isAiError || (typeof e?.code === "string" && e.status)) throw e;
    throw aiError("LLM_API_ERROR", isDeepSeek ? "Không kết nối được dịch vụ DeepSeek." : "Không kết nối được dịch vụ AI.", 502, true);
  } finally {
    done();
  }
}

export async function requestProviderJSON({
  provider = "gemini",
  model = "gemini-2.5-flash-lite",
  apiKey = "",
  baseUrl = "",
  system = "",
  user = "",
  maxTokens = 800,
  temperature = 0.2,
  timeoutMs = 20000,
  signal = null,
  fetch: customFetch = null,
  responseSchema = null,
  thinkingBudget = undefined,
  thinkingLevel = undefined,
  deepseekThinking = "disabled",
  maxRetries = 0,
  backoffBaseMs = 400,
} = {}) {
  if (!apiKey) {
    throw aiError("NO_KEY", "Chưa cấu hình API key nên không gọi được AI.", 400, false);
  }
  const doFetch = customFetch || globalThis.fetch;
  if (typeof doFetch !== "function") {
    throw aiError("LLM_API_ERROR", "Môi trường không có fetch.", 500, false);
  }

  const isDeepSeek = String(provider || "").toLowerCase() === "deepseek";
  const modelCapKey = `${String(baseUrl || "").replace(/\/$/, "")}|${model}`;
  let thinkingCfg = !isDeepSeek && !unsupportedThinkingModels.has(modelCapKey)
    ? buildGeminiThinkingConfig({ thinkingBudget, thinkingLevel })
    : null;

  const pacer = getProviderPacer(provider);
  const retriesMax = Math.max(0, Math.floor(Number(maxRetries) || 0));
  let retries = 0;
  let rateLimited = 0;
  let calls = 0;
  let thinkingRetried = false;
  const startedAll = Date.now();

  for (let attempt = 0; ; attempt++) {
    const release = await pacer.acquire(signal);
    try {
      calls++;
      const res = await singleFetch({
        provider,
        model,
        apiKey,
        baseUrl,
        system,
        user,
        maxTokens,
        temperature,
        timeoutMs,
        signal,
        doFetch,
        responseSchema,
        thinkingCfg,
        deepseekThinking,
      });
      return {
        ...res,
        latencyMs: Date.now() - startedAll,
        calls,
        retries,
        rateLimited,
      };
    } catch (e) {
      // Nếu Gemini model không hỗ trợ thinkingConfig -> bỏ trường này, ghi nhớ và thử lại ngay 1 lần KHÔNG trừ vào ngân sách retry
      if (!isDeepSeek && thinkingCfg && !thinkingRetried && isThinkingConfigReject(e?.httpStatus, e?.rawMessage || e?.message)) {
        unsupportedThinkingModels.add(modelCapKey);
        thinkingCfg = null;
        thinkingRetried = true;
        attempt--;
        continue;
      }

      if (e?.code === "RATE_LIMITED") {
        rateLimited++;
        const waitMs = e.retryAfterMs > 0
          ? Math.min(15_000, e.retryAfterMs)
          : fullJitterBackoff(attempt, Math.max(backoffBaseMs, 5), 8000);
        if (retriesMax > 0) pacer.cooldown(waitMs);
        if (attempt < retriesMax) {
          retries++;
          await sleepAbortable(waitMs, signal);
          continue;
        }
        e.calls = calls;
        e.rateLimited = rateLimited;
        e.retries = retries;
        throw e;
      }

      if (e?.retryable && attempt < retriesMax) {
        retries++;
        const waitMs = fullJitterBackoff(attempt, backoffBaseMs, 4000);
        await sleepAbortable(waitMs, signal);
        continue;
      }
      e.calls = calls;
      e.rateLimited = rateLimited;
      e.retries = retries;
      throw e;
    } finally {
      release();
    }
  }
}
