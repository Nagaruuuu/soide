// AIProvider interface: đổi model/hãng bằng cấu hình, không sửa logic nghiệp vụ.
// - completeJSON({system, user, maxTokens, signal, responseSchema, thinkingBudget, maxRetries}) -> { text, inputTokens, outputTokens }
// - MockAdapter: kịch bản có sẵn cho test/eval, 0 phí. Gemini/DeepSeek dùng chung transport.js.
// - Key chỉ ở server, không log nội dung đề.
import { requestProviderJSON } from "../llm/transport.js";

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

// GeminiAdapter: gọi thật generativelanguage generateContent qua lớp transport thống nhất.
export function createGeminiProvider(cfg = aiConfig()) {
  if (!cfg.apiKey) {
    throw aiError("NO_KEY", "Chưa cấu hình LLM_API_KEY nên không gọi AI thật.", 400, false);
  }
  return {
    name: `gemini/${cfg.model}`,
    managesPerAttemptTimeout: true,
    async completeJSON({ system = "", user = "", maxTokens = 800, timeoutMs = undefined, signal, responseSchema = null, thinkingBudget = undefined, thinkingLevel = undefined, maxRetries = undefined } = {}) {
      return requestProviderJSON({
        provider: "gemini",
        model: cfg.model,
        apiKey: cfg.apiKey,
        baseUrl: cfg.baseUrl,
        system,
        user,
        maxTokens,
        temperature: 0.2,
        timeoutMs: timeoutMs ?? cfg.timeoutMs,
        signal,
        fetch: cfg.fetch,
        responseSchema,
        thinkingBudget,
        thinkingLevel,
        maxRetries: maxRetries ?? cfg.maxRetries ?? 0,
      });
    },
  };
}

// DeepSeekAdapter: POST /chat/completions qua lớp transport thống nhất.
// - `thinking.type=disabled` để không tốn token suy luận ẩn (V4 bật mặc định).
// - `response_format=json_object` + system prompt đã có chữ "JSON".
// - Dùng `prompt_cache_hit_tokens` để tính đúng giá cache-hit.
export function createDeepSeekProvider(cfg = deepseekConfig()) {
  if (!cfg.apiKey) {
    throw aiError("NO_KEY", "Chưa cấu hình DEEPSEEK_API_KEY nên không gọi được model đối chiếu.", 400, false);
  }
  return {
    name: `deepseek/${cfg.model}`,
    managesPerAttemptTimeout: true,
    async completeJSON({ system = "", user = "", maxTokens = 800, timeoutMs = undefined, signal, maxRetries = undefined } = {}) {
      return requestProviderJSON({
        provider: "deepseek",
        model: cfg.model,
        apiKey: cfg.apiKey,
        baseUrl: cfg.baseUrl,
        system,
        user,
        maxTokens,
        temperature: 0.2,
        timeoutMs: timeoutMs ?? cfg.timeoutMs,
        signal,
        fetch: cfg.fetch,
        deepseekThinking: cfg.thinking,
        maxRetries: maxRetries ?? cfg.maxRetries ?? 0,
      });
    },
  };
}

export function createProvider(cfg = aiConfig()) {
  const p = String(cfg.provider || "").toLowerCase();
  if (p === "mock") return createMockProvider({});
  if (p === "deepseek") return createDeepSeekProvider(cfg);
  return createGeminiProvider(cfg);
}
