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
