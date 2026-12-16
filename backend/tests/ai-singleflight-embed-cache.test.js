import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { initDb } from "../src/db/db.js";
import { withInflightDedup, buildEmbedCacheKey } from "../src/modules/llm/cache.js";
import { embedTexts } from "../src/modules/knowledge/embed.js";
import { retrieve } from "../src/modules/knowledge/retrieve.js";
import { solveOne } from "../src/modules/independentSolver/solver.js";
import { adjudicate } from "../src/modules/crossCheck/adjudicate.js";

test("withInflightDedup coalesces concurrent identical calls and clears entry on error", async () => {
  let runs = 0;
  const key = `sf-${randomUUID()}`;
  const [a, b, c] = await Promise.all([
    withInflightDedup(key, async () => {
      runs++;
      await new Promise((r) => setTimeout(r, 20));
      return { answer: "B" };
    }),
    withInflightDedup(key, async () => {
      runs++;
      return { answer: "C" };
    }),
    withInflightDedup(key, async () => {
      runs++;
      return { answer: "D" };
    }),
  ]);
  assert.equal(runs, 1);
  assert.equal(a.answer, "B");
  assert.equal(b.answer, "B");
  assert.equal(c.answer, "B");
  // Shallow clone guard: mutating one caller's result must not mutate another
  a.answer = "MUTATED";
  assert.equal(b.answer, "B");

  const errKey = `sf-err-${randomUUID()}`;
  await assert.rejects(() =>
    withInflightDedup(errKey, async () => {
      throw new Error("boom");
    })
  );
  const after = await withInflightDedup(errKey, async () => ({ ok: true }));
  assert.equal(after.ok, true, "Rejected promise must be evicted from inflight map");
});

test("embedTexts with useCache=true hits SQLite cache on repeated query texts (only embeds misses)", async () => {
  initDb();
  const keep = process.env.AI_CACHE_ENABLED;
  process.env.AI_CACHE_ENABLED = "1";
  try {
    const uniq = randomUUID();
    const sent = [];
    const mockFetch = async (_url, init) => {
      const b = JSON.parse(init.body);
      const reqs = b.requests || [{ content: b.content }];
      sent.push(reqs.length);
      return {
        status: 200,
        ok: true,
        headers: { get: () => null },
        json: async () =>
          b.requests
            ? { embeddings: reqs.map(() => ({ values: Array.from({ length: 8 }, (_, i) => i + 1) })) }
            : { embedding: { values: Array.from({ length: 8 }, (_, i) => i + 1) } },
      };
    };
    const cfg = {
      provider: "gemini",
      model: "gemini-embedding-001",
      apiKey: "k",
      baseUrl: "https://generativelanguage.googleapis.com",
      fetch: mockFetch,
      useCache: true,
    };
    const r1 = await embedTexts([`Câu hỏi A ${uniq}`, `Câu hỏi B ${uniq}`], cfg);
    const r2 = await embedTexts([`Câu hỏi A ${uniq}`, `Câu hỏi C ${uniq}`], cfg);
    assert.deepEqual(sent, [2, 1], "Second call must reuse cached vector for A and only embed miss C");
    assert.equal(r1.vectors.length, 2);
    assert.equal(r2.vectors.length, 2);
    assert.equal(r2.cacheHits, 1);
  } finally {
    if (keep === undefined) delete process.env.AI_CACHE_ENABLED;
    else process.env.AI_CACHE_ENABLED = keep;
  }
});

test("retrieve checks scanVectors BEFORE calling embedTexts when no textbook matches subject/grade", async () => {
  initDb();
  let embedCalled = false;
  const res = await retrieve({
    query: "Câu hỏi môn chưa có sách",
    subject: "Âm nhạc không tồn tại",
    grade: "99",
    embedCfg: {
      provider: "gemini",
      apiKey: "k",
      fetch: async () => {
        embedCalled = true;
        throw new Error("should not embed");
      },
    },
  });
  assert.equal(res.status, "no_reference_found");
  assert.equal(embedCalled, false);
});

test("singleflight deep-clones nested solution, preserves distinct questionNumber, and never marks coalesced errors as cacheHit", async () => {
  const uniq = randomUUID();
  let calls = 0;
  const provider = {
    name: "mock",
    async completeJSON() {
      calls++;
      await new Promise((r) => setTimeout(r, 25));
      return {
        text: JSON.stringify({
          questionNumber: 1,
          isQuestion: true,
          status: "solved",
          answer: "B",
          reasoningSummary: "ok",
          assumptions: ["a1"],
          alternativeAnswers: [],
          verificationMethod: "model-reasoning",
          warnings: ["w1"],
        }),
        inputTokens: 50,
        outputTokens: 20,
        latencyMs: 25,
      };
    },
  };
  const q1 = { id: `q1-${uniq}`, ord: 1, content: `Câu trùng ${uniq}?`, opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4" };
  const q2 = { id: `q2-${uniq}`, ord: 2, content: `Câu trùng ${uniq}?`, opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4" };
  const cfg = { provider: "mock", model: "m", maxInputTokens: 6000, maxOutputTokens: 800, timeoutMs: 5000 };
  const [r1, r2] = await Promise.all([
    solveOne({ question: q1, scope: { questionType: "choice" }, provider, cfg }),
    solveOne({ question: q2, scope: { questionType: "choice" }, provider, cfg }),
  ]);
  assert.equal(calls, 1, "Identical concurrent solveOne calls should coalesce");
  assert.equal(r1.solution.questionNumber, 1);
  assert.equal(r2.solution.questionNumber, 2, "Follower must keep its own ord=2, not leader's ord=1");
  r1.solution.warnings.push("mutated");
  assert.deepEqual(r2.solution.warnings, ["w1"], "Deep clone must isolate nested arrays");

  // Coalesced error/fallback must NEVER set usage.cacheHit = true
  const errKey = `sf-fallback-${randomUUID()}`;
  const [e1, e2] = await Promise.all([
    withInflightDedup(errKey, async () => {
      await new Promise((r) => setTimeout(r, 15));
      return { status: "fallback", error_code: "TIMEOUT", usage: { inputTokens: 0, outputTokens: 0, calls: 1 } };
    }),
    withInflightDedup(errKey, async () => ({ status: "ok", usage: { calls: 1 } })),
  ]);
  assert.equal(e1.status, "fallback");
  assert.equal(e2.status, "fallback");
  assert.equal(Boolean(e2.usage?.cacheHit), false, "Coalesced fallback must NOT increment cacheHit");
});

test("buildEmbedCacheKey isolates baseUrl/taskType and adjudicate isolates distinct mock providers", async () => {
  const k1 = buildEmbedCacheKey({ provider: "gemini", model: "m", dim: 512, baseUrl: "https://a.example", taskType: "RETRIEVAL_QUERY", text: "abc" });
  const k2 = buildEmbedCacheKey({ provider: "gemini", model: "m", dim: 512, baseUrl: "https://b.example", taskType: "RETRIEVAL_QUERY", text: "abc" });
  const k3 = buildEmbedCacheKey({ provider: "gemini", model: "m", dim: 512, baseUrl: "https://a.example", taskType: "RETRIEVAL_DOCUMENT", text: "abc" });
  assert.notEqual(k1, k2, "Different baseUrl must produce different embed cache key");
  assert.notEqual(k1, k3, "Different taskType must produce different embed cache key");

  const uniq = randomUUID();
  const makeSlowMock = (obj) => ({
    name: "mock",
    async completeJSON() {
      await new Promise((r) => setTimeout(r, 20));
      return { text: JSON.stringify(obj), inputTokens: 10, outputTokens: 5, latencyMs: 20 };
    },
  });
  const p1 = makeSlowMock({ verdict: "teacher_correct", suggested_answer: "", evidence_vi: "p1", citation: "" });
  const p2 = makeSlowMock({ verdict: "alternative_correct", suggested_answer: "C", evidence_vi: "p2", citation: "" });
  const q = { id: `adj-${uniq}`, content: `Adj ${uniq}?`, opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4" };
  const [a1, a2] = await Promise.all([
    adjudicate({ question: q, primary: { status: "solved", answer: "B" }, secondary: { status: "solved", answer: "C" }, expectedAnswer: "A", provider: p1, cfg: { provider: "mock", model: "m" } }),
    adjudicate({ question: q, primary: { status: "solved", answer: "B" }, secondary: { status: "solved", answer: "C" }, expectedAnswer: "A", provider: p2, cfg: { provider: "mock", model: "m" } }),
  ]);
  assert.equal(a1.verdict, "teacher_correct");
  assert.equal(a2.verdict, "alternative_correct", "Distinct mock providers in adjudicate must not coalesce onto each other");
});
