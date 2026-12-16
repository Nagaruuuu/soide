import test from "node:test";
import assert from "node:assert/strict";
import { createProviderPacer, requestProviderJSON, resetPacers } from "../src/modules/llm/transport.js";
import { crossCheckConfig } from "../src/modules/crossCheck/crossCheck.js";
import { createGeminiProvider } from "../src/modules/aiReview/provider.js";
import { solveOne } from "../src/modules/independentSolver/solver.js";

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

test("transport parses HTTP-date Retry-After, preserves retry budget on Gemini 2.5 Pro thinking 400, and attaches error telemetry", async () => {
  resetPacers();
  let calls = 0;
  const futureDate = new Date(Date.now() + 80).toUTCString();
  const mockFetch = async (_url, init) => {
    calls++;
    const b = JSON.parse(init.body);
    if (calls === 1) {
      assert.ok(b.generationConfig.thinkingConfig);
      return {
        status: 400, ok: false,
        headers: { get: () => null },
        json: async () => ({ error: { message: "Thinking cannot be disabled for this model." } }),
      };
    }
    if (calls === 2) {
      assert.equal(b.generationConfig.thinkingConfig, undefined);
      return {
        status: 429, ok: false,
        headers: { get: (k) => (k.toLowerCase() === "retry-after" ? futureDate : null) },
        json: async () => ({ error: { message: "quota" } }),
      };
    }
    return {
      status: 200, ok: true,
      headers: { get: () => null },
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
        usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 5 },
      }),
    };
  };
  const r = await requestProviderJSON({
    provider: "gemini",
    model: "gemini-2.5-pro-test",
    apiKey: "k",
    baseUrl: "https://generativelanguage.googleapis.com",
    system: "s",
    user: "u",
    maxTokens: 200,
    timeoutMs: 5000,
    fetch: mockFetch,
    maxRetries: 1,
    thinkingBudget: 0,
    backoffBaseMs: 5,
  });
  assert.equal(calls, 3, "thinkingConfig 400 probe must NOT consume the 1 allowed retry for the subsequent 429");
  assert.equal(r.retries, 1);
  assert.equal(r.rateLimited, 1);

  // Thrown error must carry calls, retries, rateLimited
  let errCaught = null;
  try {
    await requestProviderJSON({
      provider: "gemini",
      model: "gemini-err-telemetry",
      apiKey: "k",
      baseUrl: "https://generativelanguage.googleapis.com",
      system: "s",
      user: "u",
      maxTokens: 200,
      timeoutMs: 5000,
      fetch: async () => ({ status: 429, ok: false, headers: { get: () => "0" }, json: async () => ({}) }),
      maxRetries: 1,
      backoffBaseMs: 5,
    });
  } catch (e) {
    errCaught = e;
  }
  assert.equal(errCaught?.code, "RATE_LIMITED");
  assert.equal(errCaught?.calls, 2);
  assert.equal(errCaught?.retries, 1);
  assert.equal(errCaught?.rateLimited, 2);
});

test("solveOne retries cleanly after per-attempt TIMEOUT without outer withTimeout aborting attempt 2", async () => {
  resetPacers();
  let attempts = 0;
  const mockFetch = async (_url, init) => {
    attempts++;
    if (attempts === 1) {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          const e = new Error("aborted");
          e.name = "AbortError";
          reject(e);
        }, { once: true });
      });
    }
    return {
      status: 200, ok: true,
      headers: { get: () => null },
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                questionNumber: 1,
                isQuestion: true,
                status: "solved",
                answer: "A",
                reasoningSummary: "recovered after timeout",
                verificationMethod: "model-reasoning",
                warnings: [],
              }),
            }],
          },
        }],
        usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 10 },
      }),
    };
  };
  const cfg = {
    provider: "gemini",
    model: "gemini-timeout-retry-test",
    apiKey: "k",
    baseUrl: "https://generativelanguage.googleapis.com",
    timeoutMs: 60,
    maxInputTokens: 6000,
    maxOutputTokens: 500,
    maxRetries: 1,
    fetch: mockFetch,
  };
  const provider = createGeminiProvider(cfg);
  const res = await solveOne({
    question: { id: "t-retry", ord: 1, content: "1+1=?", opt_a: "2", opt_b: "3", opt_c: "4", opt_d: "5" },
    scope: { questionType: "choice" },
    provider,
    cfg,
  });
  assert.equal(attempts, 2, "Attempt 1 timeout must trigger a fresh attempt 2 instead of outer signal killing retry");
  assert.equal(res.solution?.answer, "A");
  assert.equal(res.usage?.retries, 1);
});
