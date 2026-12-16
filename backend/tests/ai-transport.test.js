import test from "node:test";
import assert from "node:assert/strict";
import { createProviderPacer, requestProviderJSON, resetPacers } from "../src/modules/llm/transport.js";
import { crossCheckConfig } from "../src/modules/crossCheck/crossCheck.js";

test("transport retries transient 429 and 503 with jittered backoff and respects Retry-After without failing whole run", async () => {
  resetPacers();
  let attempts = 0;
  const mockFetch = async () => {
    attempts++;
    if (attempts === 1) {
      return {
        status: 429, ok: false,
        headers: { get: (k) => (k.toLowerCase() === "retry-after" ? "0" : null) },
        json: async () => ({}),
      };
    }
    if (attempts === 2) {
      return {
        status: 503, ok: false,
        headers: { get: () => null },
        json: async () => ({ error: { message: "overloaded" } }),
      };
    }
    return {
      status: 200, ok: true,
      headers: { get: () => null },
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
        usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 10, cachedContentTokenCount: 20 },
      }),
    };
  };
  const r = await requestProviderJSON({
    provider: "gemini",
    model: "gemini-3.5-flash-lite",
    apiKey: "k",
    baseUrl: "https://generativelanguage.googleapis.com",
    system: "s",
    user: "u",
    maxTokens: 200,
    timeoutMs: 5000,
    fetch: mockFetch,
    maxRetries: 2,
    thinkingBudget: 0,
    backoffBaseMs: 5,
  });
  assert.equal(attempts, 3);
  assert.equal(r.retries, 2);
  assert.equal(r.rateLimited, 1);
  assert.equal(r.cachedInputTokens, 20);
  assert.equal(r.text, '{"ok":true}');
});

test("transport auto-falls back when Gemini model rejects thinkingConfig with HTTP 400 and caches capability", async () => {
  resetPacers();
  const bodies = [];
  const mockFetch = async (_url, init) => {
    const b = JSON.parse(init.body);
    bodies.push(b);
    if (b.generationConfig?.thinkingConfig) {
      return {
        status: 400, ok: false,
        headers: { get: () => null },
        json: async () => ({ error: { message: 'Unknown name "thinkingConfig"' } }),
      };
    }
    return {
      status: 200, ok: true,
      headers: { get: () => null },
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '{"ok":1}' }] } }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
      }),
    };
  };
  await requestProviderJSON({
    provider: "gemini",
    model: "legacy-gemini-no-thinking",
    apiKey: "k",
    baseUrl: "https://generativelanguage.googleapis.com",
    system: "s",
    user: "u",
    maxTokens: 200,
    timeoutMs: 5000,
    fetch: mockFetch,
    thinkingBudget: 0,
  });
  await requestProviderJSON({
    provider: "gemini",
    model: "legacy-gemini-no-thinking",
    apiKey: "k",
    baseUrl: "https://generativelanguage.googleapis.com",
    system: "s",
    user: "u",
    maxTokens: 200,
    timeoutMs: 5000,
    fetch: mockFetch,
    thinkingBudget: 0,
  });
  assert.equal(bodies.length, 3, "First call retries without thinkingConfig; second call skips thinkingConfig immediately");
  assert.equal(bodies[2].generationConfig.thinkingConfig, undefined);
});

test("pacer enforces concurrency + shared cooldown and respects AbortSignal", async () => {
  const pacer = createProviderPacer({ rpm: 0, concurrency: 2 });
  let active = 0;
  let peak = 0;
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      const rel = await pacer.acquire();
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 15));
      active--;
      rel();
    })
  );
  assert.ok(peak <= 2);

  pacer.cooldown(500);
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 20);
  await assert.rejects(() => pacer.acquire(ac.signal), (e) => e.code === "TIMEOUT");
});

test("crossCheckConfig uses dedicated LLM_STRONG_PRICE_IN/OUT when falling back to LLM_MODEL_STRONG", () => {
  const keep = { ...process.env };
  try {
    process.env.LLM_API_KEY = "k";
    process.env.LLM_PROVIDER = "gemini";
    process.env.LLM_MODEL = "gemini-3.5-flash-lite";
    process.env.LLM_MODEL_STRONG = "gemini-3.8-flash";
    process.env.LLM_PRICE_IN = "0.10";
    process.env.LLM_PRICE_OUT = "0.40";
    process.env.LLM_STRONG_PRICE_IN = "0.375";
    process.env.LLM_STRONG_PRICE_OUT = "1.875";
    delete process.env.DEEPSEEK_API_KEY;
    const cfg = crossCheckConfig();
    assert.equal(cfg.secondary.priceIn, 0.375);
    assert.equal(cfg.secondary.priceOut, 1.875);
    assert.equal(cfg.adjudicator.priceIn, 0.375);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
    Object.assign(process.env, keep);
  }
});
