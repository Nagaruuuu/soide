// DeepSeek adapter: chốt shape request/response để không lệch API thật.
// 100% mock fetch, không gọi mạng, không phí.
import test from "node:test";
import assert from "node:assert";
import { deepseekConfig, createDeepSeekProvider } from "../src/modules/aiReview/provider.js";

function withEnv(env, fn) {
  const keep = { ...process.env };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
    Object.assign(process.env, keep);
  }
}

test("deepseekConfig: đọc env, mặc định tắt thinking + giá cache riêng", () => {
  withEnv({
    DEEPSEEK_API_KEY: "sk-test",
    DEEPSEEK_MODEL: undefined,
    DEEPSEEK_THINKING: undefined,
    DEEPSEEK_PRICE_IN: "0.15",
    DEEPSEEK_PRICE_OUT: "0.6",
    DEEPSEEK_CACHE_HIT_PRICE_IN: "0.003",
  }, () => {
    const cfg = deepseekConfig();
    assert.equal(cfg.provider, "deepseek");
    assert.equal(cfg.model, "deepseek-flash");
    assert.equal(cfg.hasKey, true);
    assert.equal(cfg.thinking, "disabled");
    assert.equal(cfg.priceIn, 0.15);
    assert.equal(cfg.priceOut, 0.6);
    assert.equal(cfg.cacheHitPriceIn, 0.003);
  });
});

test("deepseek: thiếu key -> NO_KEY, KHÔNG gọi fetch", () => {
  withEnv({ DEEPSEEK_API_KEY: undefined }, () => {
    let called = false;
    const cfg = { ...deepseekConfig(), fetch: async () => { called = true; } };
    assert.throws(() => createDeepSeekProvider(cfg), (e) => e.code === "NO_KEY");
    assert.equal(called, false);
  });
});

test("deepseek: request đúng endpoint/header/thinking/json + usage thật", async () => {
  let seen = null;
  const cfg = {
    ...deepseekConfig(),
    apiKey: "sk-test",
    model: "deepseek-flash",
    baseUrl: "https://api.deepseek.com/",
    fetch: async (url, init) => {
      seen = { url, init, body: JSON.parse(init.body) };
      return {
        status: 200,
        ok: true,
        json: async () => ({
          choices: [{ message: { content: '{"status":"solved","answer":"A"}' } }],
          usage: { prompt_tokens: 120, completion_tokens: 30, prompt_cache_hit_tokens: 80 },
        }),
      };
    },
  };
  const p = createDeepSeekProvider(cfg);
  const out = await p.completeJSON({ system: "sys", user: "u", maxTokens: 321 });
  assert.equal(seen.url, "https://api.deepseek.com/chat/completions");
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.headers.Authorization, "Bearer sk-test");
  assert.equal(seen.body.model, "deepseek-flash");
  assert.equal(seen.body.thinking.type, "disabled");
  assert.deepEqual(seen.body.response_format, { type: "json_object" });
  assert.equal(seen.body.max_tokens, 321);
  assert.equal(out.text, '{"status":"solved","answer":"A"}');
  assert.equal(out.inputTokens, 120);
  assert.equal(out.outputTokens, 30);
  assert.equal(out.cachedInputTokens, 80);
});

test("deepseek: 429 -> RATE_LIMITED kèm retryAfterMs; 400 -> không retryable", async () => {
  const cfg = {
    ...deepseekConfig(),
    apiKey: "sk-test",
    fetch: async () => ({
      status: 429,
      ok: false,
      headers: { get: () => "2" },
      json: async () => ({ error: { message: "rate" } }),
    }),
  };
  await assert.rejects(
    () => createDeepSeekProvider(cfg).completeJSON({ system: "s", user: "u" }),
    (e) => e.code === "RATE_LIMITED" && e.retryAfterMs === 2000
  );

  const cfg400 = {
    ...deepseekConfig(),
    apiKey: "sk-test",
    fetch: async () => ({
      status: 400,
      ok: false,
      headers: { get: () => null },
      json: async () => ({ error: { message: "bad key" } }),
    }),
  };
  await assert.rejects(
    () => createDeepSeekProvider(cfg400).completeJSON({ system: "s", user: "u" }),
    (e) => e.code === "LLM_API_ERROR" && e.retryable === false
  );
});
