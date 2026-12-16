import test from "node:test";
import assert from "node:assert/strict";
import { partitionIntoBatches, parseBatchItems } from "../src/modules/llm/batchSolver.js";
import { solveBlindBatch } from "../src/modules/llm/provider.js";
import { solveBatch } from "../src/modules/independentSolver/solver.js";
import { createMockProvider } from "../src/modules/aiReview/provider.js";

test("partitionIntoBatches groups by questionKind and respects batchSize + maxPromptChars", () => {
  const items = [
    { q: { id: "1", content: "Q1?" }, questionKind: "mcq", citations: null },
    { q: { id: "2", content: "Q2?" }, questionKind: "mcq", citations: null },
    { q: { id: "3", content: "Q3?" }, questionKind: "true_false", citations: null },
    { q: { id: "4", content: "Q4?" }, questionKind: "mcq", citations: null },
  ];
  const batches = partitionIntoBatches(items, { batchSize: 2, maxPromptChars: 12000 });
  assert.equal(batches.length, 3);
  assert.deepEqual(batches[0].map((x) => x.q.id), ["1", "2"]);
  assert.deepEqual(batches[1].map((x) => x.q.id), ["4"]);
  assert.deepEqual(batches[2].map((x) => x.q.id), ["3"]);

  // Heavy citation pushes item into its own smaller batch without exceeding maxPromptChars
  const heavy = [
    { q: { id: "a", content: "Q?" }, questionKind: "mcq", citations: [{ content: "x".repeat(4000) }] },
    { q: { id: "b", content: "Q?" }, questionKind: "mcq", citations: [{ content: "y".repeat(4000) }] },
  ];
  const heavyBatches = partitionIntoBatches(heavy, { batchSize: 6, maxPromptChars: 5000 });
  assert.equal(heavyBatches.length, 2);
});

test("parseBatchItems maps strictly by expectedIds and ignores unknown/duplicate IDs", () => {
  const raw = JSON.stringify({
    items: [
      { id: "q2", answer: "B" },
      { id: "q1", answer: "A" },
      { id: "q999", answer: "D" },
      { id: "q1", answer: "C" },
    ],
  });
  const m = parseBatchItems(raw, ["q1", "q2", "q3"]);
  assert.equal(m.size, 2);
  assert.equal(m.get("q1").answer, "A");
  assert.equal(m.get("q2").answer, "B");
  assert.equal(m.has("q3"), false);
  assert.equal(m.has("q999"), false);
});

test("solveBlindBatch solves 6 MCQs in 1 HTTP call and falls back individually when batch omits 1 question", async () => {
  const httpCalls = [];
  const mockFetch = async (_url, init) => {
    const b = JSON.parse(init.body);
    const user = b.contents?.[0]?.parts?.[0]?.text || "";
    httpCalls.push(user);
    if (user.includes("q1") && user.includes("q6")) {
      return {
        status: 200,
        ok: true,
        headers: { get: () => null },
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      items: ["q1", "q2", "q3", "q4", "q5"].map((id) => ({
                        id,
                        answer: "B",
                        steps: `s-${id}`,
                        confidence: "cao",
                        isQuestion: true,
                      })),
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 120 },
        }),
      };
    }
    return {
      status: 200,
      ok: true,
      headers: { get: () => null },
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [{ text: JSON.stringify({ answer: "C", steps: "fallback-q6", confidence: "cao", isQuestion: true }) }],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 25 },
      }),
    };
  };
  const cfg = {
    provider: "gemini",
    model: "gemini-3.5-flash-lite",
    apiKey: "k",
    hasKey: true,
    baseUrl: "https://generativelanguage.googleapis.com",
    timeoutMs: 5000,
    maxTokensSolve: 800,
    fetch: mockFetch,
    batchSize: 6,
  };
  const items = ["q1", "q2", "q3", "q4", "q5", "q6"].map((id, i) => ({
    q: { id, ord: i + 1, content: `Câu ${i + 1}?`, opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d" },
    questionKind: "mcq",
    citations: null,
  }));
  const resMap = await solveBlindBatch(items, cfg);
  assert.equal(httpCalls.length, 2, "1 batch call + 1 fallback call for missing q6 (instead of 6 calls)");
  assert.equal(resMap.get("q1").answer, "B");
  assert.equal(resMap.get("q5").answer, "B");
  assert.equal(resMap.get("q6").answer, "C");
});

test("solveBatch blocks BLIND_LEAK question individually without aborting sibling questions in same batch", async () => {
  const provider = createMockProvider(({ user }) => {
    assert.ok(!user.includes("SECRET_EXPLANATION"), "Leaked secret must NEVER reach provider");
    return {
      items: [
        {
          id: "ok1",
          status: "solved",
          answer: "A",
          reasoningSummary: "ok1",
          verificationMethod: "model-reasoning",
          isQuestion: true,
          warnings: [],
        },
        {
          id: "ok3",
          status: "solved",
          answer: "B",
          reasoningSummary: "ok3",
          verificationMethod: "model-reasoning",
          isQuestion: true,
          warnings: [],
        },
      ],
    };
  });
  const res = await solveBatch({
    items: [
      {
        question: { id: "ok1", ord: 1, content: "Q1?", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4", expected_answer: "SECRET_EXPLANATION", explanation: "SECRET_EXPLANATION" },
        scope: { questionType: "choice" },
      },
      {
        question: { id: "ok2", ord: 2, content: "Q2?", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4", expected_answer: "SECRET_EXPLANATION" },
        scope: { questionType: "choice", scope: "SECRET_EXPLANATION" },
      },
      {
        question: { id: "ok3", ord: 3, content: "Q3?", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4", expected_answer: "B" },
        scope: { questionType: "choice" },
      },
    ],
    provider,
    cfg: { provider: "mock", model: "m", maxInputTokens: 6000, maxOutputTokens: 1200, timeoutMs: 5000, batchSize: 6 },
  });
  assert.equal(res.get("ok1").solution.answer, "A");
  assert.equal(res.get("ok3").solution.answer, "B");
  assert.equal(res.get("ok2").error?.code, "BLIND_LEAK");
});

test("parseBatchItems salvages complete valid items when JSON is truncated mid-object", () => {
  const truncated = '{"items":[{"id":"q1","answer":"A","steps":"ok1","confidence":"cao"},{"id":"q2","answer":"B","steps":"có ngoặc } trong chuỗi","confidence":"cao"},{"id":"q3","answer":"C","steps":"bị cắt giữa chừng...';
  const m = parseBatchItems(truncated, ["q1", "q2", "q3", "q4"]);
  assert.equal(m.size, 2, "Must recover the 2 complete items before truncation");
  assert.equal(m.get("q1").answer, "A");
  assert.equal(m.get("q2").answer, "B");
  assert.equal(m.has("q3"), false);
  assert.throws(() => parseBatchItems('{"items":[{"id":"q1","steps":"broken', ["q1"]), (e) => e.code === "LLM_BAD_JSON");
});

test("solveBlindBatch stops on RATE_LIMITED without 429 fan-out and preserves failed-batch tokens on non-429 fallback", async () => {
  let rlCalls = 0;
  const rlFetch = async () => {
    rlCalls++;
    return {
      status: 429,
      ok: false,
      headers: { get: (k) => (k.toLowerCase() === "retry-after" ? "0" : null) },
      json: async () => ({ error: { message: "rate limited" } }),
    };
  };
  const baseCfg = {
    provider: "gemini",
    model: "gemini-3.5-flash-lite",
    apiKey: "k",
    hasKey: true,
    baseUrl: "https://generativelanguage.googleapis.com",
    timeoutMs: 5000,
    maxTokensSolve: 800,
    fetch: rlFetch,
    batchSize: 6,
  };
  const items = ["q1", "q2", "q3", "q4", "q5", "q6"].map((id, i) => ({
    q: { id, ord: i + 1, content: `Câu ${i + 1}?`, opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d" },
    questionKind: "mcq",
    citations: null,
  }));
  const rlMap = await solveBlindBatch(items, baseCfg);
  assert.ok(rlCalls <= 2, `Must NOT fan out 6 single fallbacks on 429 (saw ${rlCalls} calls)`);
  assert.equal(rlMap.size, 6);
  for (const id of ["q1", "q2", "q3", "q4", "q5", "q6"]) {
    assert.equal(rlMap.get(id).status, "fallback");
    assert.equal(rlMap.get(id).error_code, "RATE_LIMITED");
  }
  const totalRl = [...rlMap.values()].reduce((s, r) => s + (r.usage?.rateLimited || 0), 0);
  assert.equal(totalRl, rlCalls, "Total rateLimited telemetry across map must match actual 429 hits");

  // Non-429 failure (invalid batch JSON) must keep failed-batch input/output tokens in total usage
  let callNum = 0;
  const badBatchFetch = async (_url, init) => {
    callNum++;
    const b = JSON.parse(init.body);
    const u = b.contents?.[0]?.parts?.[0]?.text || "";
    if (u.includes("DANH SÁCH CÂU HỎI")) {
      return {
        status: 200,
        ok: true,
        headers: { get: () => null },
        json: async () => ({
          candidates: [{ content: { parts: [{ text: "not json at all" }] } }],
          usageMetadata: { promptTokenCount: 250, candidatesTokenCount: 40 },
        }),
      };
    }
    return {
      status: 200,
      ok: true,
      headers: { get: () => null },
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '{"answer":"A","steps":"ok","confidence":"cao","isQuestion":true}' }] } }],
        usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 10 },
      }),
    };
  };
  const fbMap = await solveBlindBatch(items.slice(0, 2), { ...baseCfg, fetch: badBatchFetch });
  const totalIn = [...fbMap.values()].reduce((s, r) => s + (r.usage?.inputTokens || 0), 0);
  assert.ok(totalIn >= 500 + 100, `Failed batch tokens must be preserved (got ${totalIn})`);
});

test("solveBlindBatch enforces assertBlind per question, scales maxTokens for true_false/essay, and solveBatch handles missing IDs", async () => {
  const sentPayloads = [];
  const mockFetch = async (_url, init) => {
    const b = JSON.parse(init.body);
    sentPayloads.push(b);
    const u = b.contents?.[0]?.parts?.[0]?.text || "";
    const ids = [...u.matchAll(/=== \[id: ([^\]]+)\] ===/g)].map((m) => m[1]);
    return {
      status: 200,
      ok: true,
      headers: { get: () => null },
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                items: ids.map((id) => ({ id, answer: "Đ, S, Đ, S", steps: "ok", confidence: "cao", isQuestion: true })),
              }),
            }],
          },
        }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50 },
      }),
    };
  };
  const cfg = {
    provider: "gemini",
    model: "gemini-3.5-flash-lite",
    apiKey: "k",
    hasKey: true,
    baseUrl: "https://generativelanguage.googleapis.com",
    timeoutMs: 5000,
    maxTokensSolve: 800,
    fetch: mockFetch,
    batchSize: 6,
  };
  const resMap = await solveBlindBatch([
    { q: { id: "tf1", content: "Câu Đ/S 1?", opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d", expected_answer: "Đ, S, Đ, S" }, questionKind: "true_false" },
    { q: { id: "tf2", content: "Câu Đ/S 2?", opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d", expected_answer: "Đ, S, Đ, S" }, questionKind: "true_false" },
    { q: { id: "tf3", content: "Câu Đ/S 3?", opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d", expected_answer: "Đ, S, Đ, S" }, questionKind: "true_false" },
    { q: { id: "tf4", content: "Câu Đ/S 4?", opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d", expected_answer: "Đ, S, Đ, S" }, questionKind: "true_false" },
    {
      q: { id: "leak1", content: "Câu bị rò?", opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d", expected_answer: "LEAK_SECRET_TOKEN" },
      questionKind: "true_false",
      refsBlock: () => "LEAK_SECRET_TOKEN",
    },
  ], cfg);
  assert.equal(resMap.get("leak1").error_code, "BLIND_LEAK", "Leaking question must be blocked individually in solveBlindBatch");
  assert.equal(resMap.get("tf1").answer, "Đ, S, Đ, S");
  const tfPayload = sentPayloads.find((p) => (p.contents?.[0]?.parts?.[0]?.text || "").includes("tf1"));
  assert.ok(tfPayload.generationConfig.maxOutputTokens >= 1920, `true_false 4-item batch needs >= 1920 maxOutputTokens (got ${tfPayload.generationConfig.maxOutputTokens})`);

  // solveBatch with questions lacking id/_num/ord must assign deterministic fallback IDs instead of colliding on ""
  const p = createMockProvider(({ user }) => {
    const ids = [...user.matchAll(/=== \[id: ([^\]]+)\] ===/g)].map((m) => m[1]);
    return {
      items: ids.map((id, idx) => ({
        id,
        status: "solved",
        answer: idx === 0 ? "A" : "B",
        reasoningSummary: `r-${id}`,
        verificationMethod: "model-reasoning",
        isQuestion: true,
        warnings: [],
      })),
    };
  });
  const noIdRes = await solveBatch({
    items: [
      { question: { content: "Q no id 1?", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4" }, scope: { questionType: "choice" } },
      { question: { content: "Q no id 2?", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4" }, scope: { questionType: "choice" } },
    ],
    provider: p,
    cfg: { provider: "mock", model: "m", maxInputTokens: 6000, maxOutputTokens: 1200, timeoutMs: 5000, batchSize: 6 },
  });
  assert.equal(noIdRes.size, 2, "Questions without id/_num/ord must not collide onto empty string key");
  assert.equal(noIdRes.get("q_0").solution.answer, "A");
  assert.equal(noIdRes.get("q_1").solution.answer, "B");
});
