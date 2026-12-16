// AIProvider interface: đổi model/hãng bằng cấu hình, không sửa logic nghiệp vụ.
// - completeJSON({system, user, maxTokens, signal}) -> { text, inputTokens, outputTokens }
// - MockAdapter: kịch bản có sẵn cho test/eval, 0 phí. GeminiAdapter: gọi thật.
// - Key chỉ ở server, không log nội dung đề. Retry tối đa 1 lần do caller quyết.

export function aiConfig() {
  const provider = process.env.LLM_PROVIDER || "gemini";
  const isDeepSeek = String(provider).toLowerCase() === "deepseek";
  return {
    provider,
    model: process.env.LLM_MODEL || (isDeepSeek ? "deepseek-flash" : "gemini-2.5-flash-lite"),
    apiKey: process.env.LLM_API_KEY || "",
    baseUrl: process.env.LLM_BASE_URL || (isDeepSeek ? "https://api.deepseek.com" : "https://generativelanguage.googleapis.com"),
    timeoutMs: Number(process.env.LLM_TIMEOUT_MS || 20000),
    maxInputTokens: Number(process.env.LLM_MAX_INPUT_TOKENS || 2000),
    maxOutputTokens: Number(process.env.LLM_MAX_OUTPUT_TOKENS || 800),
    maxQuestions: Number(process.env.LLM_MAX_QUESTIONS || 10),
    priceIn: Number(process.env.LLM_PRICE_IN || 0), // USD / 1M input tokens
    priceOut: Number(process.env.LLM_PRICE_OUT || 0), // USD / 1M output tokens
    cacheHitPriceIn: process.env.LLM_CACHE_HIT_PRICE_IN != null && String(process.env.LLM_CACHE_HIT_PRICE_IN).trim() !== ""
      ? Number(process.env.LLM_CACHE_HIT_PRICE_IN)
      : null,
  };
}

// Provider thứ hai cho chế độ Chuyên sâu. Dùng API OpenAI-compatible của
// DeepSeek; key chỉ nằm ở header, không bao giờ ghi vào URL/log.
export function deepseekConfig() {
  return {
    provider: "deepseek",
    model: process.env.DEEPSEEK_MODEL || "deepseek-flash",
    apiKey: process.env.DEEPSEEK_API_KEY || "",
    hasKey: !!process.env.DEEPSEEK_API_KEY,
    baseUrl: process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com",
    timeoutMs: Number(process.env.DEEPSEEK_TIMEOUT_MS || 30000),
    maxInputTokens: Number(process.env.DEEPSEEK_MAX_INPUT_TOKENS || 6000),
    maxOutputTokens: Number(process.env.DEEPSEEK_MAX_OUTPUT_TOKENS || 500),
    thinking: String(process.env.DEEPSEEK_THINKING || "disabled").toLowerCase(),
    // Giá USD/1M token. Điền để costUSD phản ánh đúng chi phí DeepSeek.
    priceIn: Number(process.env.DEEPSEEK_PRICE_IN || 0),
    priceOut: Number(process.env.DEEPSEEK_PRICE_OUT || 0),
    cacheHitPriceIn: process.env.DEEPSEEK_CACHE_HIT_PRICE_IN != null && String(process.env.DEEPSEEK_CACHE_HIT_PRICE_IN).trim() !== ""
      ? Number(process.env.DEEPSEEK_CACHE_HIT_PRICE_IN)
      : null,
  };
}

export function aiError(code, message_vi, status = 500, retryable = false) {
  const e = new Error(message_vi);
  e.code = code; e.status = status; e.retryable = retryable; e.isAiError = true;
  return e;
}

// Ước lượng token khi hãng không trả usage (rất thô: ~4 ký tự/token).
export function estimateTokens(s = "") {
  return Math.max(1, Math.ceil(String(s ?? "").length / 4));
}

export function withTimeout(ms, parentSignal = null) {
  const c = new AbortController();
  const timer = setTimeout(() => c.abort(), ms);
  let onAbort = null;
  if (parentSignal) {
    onAbort = () => c.abort();
    if (parentSignal.aborted) c.abort();
    else parentSignal.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: c.signal,
    done: () => {
      clearTimeout(timer);
      if (parentSignal && onAbort) parentSignal.removeEventListener("abort", onAbort);
    },
  };
}

// MockAdapter: responses có thể là:
// - function(ctx) => JSON-string | object | Error (kịch bản theo prompt), hoặc
// - object { __default, ...keyed } (chọn theo responses[key]), hoặc
// - object/array response duy nhất (dùng cho mọi lượt gọi).
// Dùng cho unit/integration/eval — không mạng, không phí.
export function createMockProvider(responses = {}) {
  const calls = [];
  const pick = (ctx) => {
    if (typeof responses === "function") return responses(ctx);
    if (responses && typeof responses === "object" && "__default" in responses) {
      const key = responses.__default ?? "ok-empty";
      return responses[key] ?? "ok-empty";
    }
    return responses;
  };
  return {
    name: "mock",
    calls,
    async completeJSON({ system = "", user = "", maxTokens = 800 } = {}) {
      calls.push({ system: system.length, user: user.length, maxTokens });
      const scripted = pick({ system, user });
      if (scripted instanceof Error) throw scripted;
      const started = Date.now();
      const text = typeof scripted === "string" ? scripted : JSON.stringify(scripted);
      return {
        text,
        inputTokens: estimateTokens(system + user),
        outputTokens: estimateTokens(text),
        latencyMs: Date.now() - started,
      };
    },
  };
}

// GeminiAdapter: gọi thật generativelanguage generateContent (response JSON).
export function createGeminiProvider(cfg = aiConfig()) {
  if (!cfg.apiKey) {
    throw aiError("NO_KEY", "Chưa cấu hình LLM_API_KEY nên không gọi AI thật.", 400, false);
  }
  const doFetch = cfg.fetch || globalThis.fetch;
  return {
    name: `gemini/${cfg.model}`,
    async completeJSON({ system = "", user = "", maxTokens = 800, signal } = {}) {
      const url = `${cfg.baseUrl.replace(/\/$/, "")}/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent`;
      const started = Date.now();
      let res;
      try {
        res = await doFetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": cfg.apiKey },
          signal,
          body: JSON.stringify({
            system_instruction: { parts: [{ text: system }] },
            contents: [{ parts: [{ text: user }] }],
            generationConfig: { response_mime_type: "application/json", maxOutputTokens: maxTokens, temperature: 0.2 },
          }),
        });
        const data = await res.json().catch((err) => {
          if (err?.name === "AbortError") throw err;
          return {};
        });
        if (res.status === 429) {
          const retryAfter = Number(res.headers?.get?.("retry-after") || 0);
          const e = aiError("RATE_LIMITED", "Dịch vụ AI giới hạn tốc độ, thử lại sau.", 429, true);
          e.retryAfterMs = retryAfter > 0 ? retryAfter * 1000 : 0;
          throw e;
        }
        if (!res.ok) {
          const msg = data?.error?.message || `Dịch vụ AI lỗi HTTP ${res.status}.`;
          throw aiError("LLM_API_ERROR", `AI lỗi: ${String(msg).slice(0, 200)}`, 502, res.status >= 500);
        }
        const parts = data?.candidates?.[0]?.content?.parts || [];
        const text = parts.map((p) => p.text || "").join("");
        if (!String(text).trim()) throw aiError("LLM_BAD_JSON", "AI trả về nội dung rỗng.", 502, true);
        const usage = data?.usageMetadata || {};
        return {
          text,
          inputTokens: usage.promptTokenCount ?? estimateTokens(system + user),
          outputTokens: usage.candidatesTokenCount ?? estimateTokens(text),
          cachedInputTokens: usage.cachedContentTokenCount ?? 0,
          latencyMs: Date.now() - started,
        };
      } catch (e) {
        if (e?.name === "AbortError") throw aiError("TIMEOUT", `AI quá thời gian (${cfg.timeoutMs}ms).`, 504, true);
        if (e?.isAiError || (typeof e?.code === "string" && e.status)) throw e;
        throw aiError("LLM_API_ERROR", "Không kết nối được dịch vụ AI.", 502, true);
      }
    },
  };
}

// DeepSeekAdapter: POST /chat/completions (OpenAI-compatible).
// - `thinking.type=disabled` để không tốn token suy luận ẩn (V4 bật mặc định).
// - `response_format=json_object` + system prompt đã có chữ "JSON".
// - Dùng `prompt_cache_hit_tokens` để tính đúng giá cache-hit.
export function createDeepSeekProvider(cfg = deepseekConfig()) {
  if (!cfg.apiKey) {
    throw aiError("NO_KEY", "Chưa cấu hình DEEPSEEK_API_KEY nên không gọi được model đối chiếu.", 400, false);
  }
  const doFetch = cfg.fetch || globalThis.fetch;
  return {
    name: `deepseek/${cfg.model}`,
    async completeJSON({ system = "", user = "", maxTokens = 800, signal } = {}) {
      if (typeof doFetch !== "function") {
        throw aiError("LLM_API_ERROR", "Môi trường không có fetch.", 500, false);
      }
      const url = `${String(cfg.baseUrl).replace(/\/$/, "")}/chat/completions`;
      const started = Date.now();
      let res;
      try {
        res = await doFetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cfg.apiKey}`,
          },
          signal,
          body: JSON.stringify({
            model: cfg.model,
            messages: [
              { role: "system", content: system },
              { role: "user", content: user },
            ],
            response_format: { type: "json_object" },
            max_tokens: maxTokens,
            temperature: 0.2,
            thinking: { type: cfg.thinking === "enabled" ? "enabled" : "disabled" },
            stream: false,
          }),
        });
        const data = await res.json().catch((err) => {
          if (err?.name === "AbortError") throw err;
          return {};
        });
        if (res.status === 429) {
          const retryAfter = Number(res.headers?.get?.("retry-after") || 0);
          const e = aiError("RATE_LIMITED", "Dịch vụ AI giới hạn tốc độ, thử lại sau.", 429, true);
          e.retryAfterMs = retryAfter > 0 ? retryAfter * 1000 : 0;
          throw e;
        }
        if (!res.ok) {
          const msg = data?.error?.message || `Dịch vụ AI lỗi HTTP ${res.status}.`;
          throw aiError("LLM_API_ERROR", `AI lỗi: ${String(msg).slice(0, 200)}`, 502, res.status >= 500);
        }
        const text = data?.choices?.[0]?.message?.content || "";
        if (!String(text).trim()) throw aiError("LLM_BAD_JSON", "AI trả về nội dung rỗng.", 502, true);
        const usage = data?.usage || {};
        return {
          text,
          inputTokens: usage.prompt_tokens ?? estimateTokens(system + user),
          outputTokens: usage.completion_tokens ?? estimateTokens(text),
          cachedInputTokens: usage.prompt_cache_hit_tokens ?? 0,
          latencyMs: Date.now() - started,
        };
      } catch (e) {
        if (e?.name === "AbortError") throw aiError("TIMEOUT", `AI quá thời gian (${cfg.timeoutMs}ms).`, 504, true);
        if (e?.isAiError || (typeof e?.code === "string" && e.status)) throw e;
        throw aiError("LLM_API_ERROR", "Không kết nối được dịch vụ AI.", 502, true);
      }
    },
  };
}

export function createProvider(cfg = aiConfig()) {
  const p = String(cfg.provider || "").toLowerCase();
  if (p === "mock") return createMockProvider({});
  if (p === "deepseek") return createDeepSeekProvider(cfg);
  return createGeminiProvider(cfg);
}
