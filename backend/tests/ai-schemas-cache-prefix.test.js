import test from "node:test";
import assert from "node:assert/strict";
import { referencesBlock } from "../src/modules/knowledge/attach.js";
import { SYSTEM_SOLVER, SYSTEM_ARGUE, solveBlind, counterArgue } from "../src/modules/llm/provider.js";
import { SOLVER_SYSTEM } from "../src/modules/independentSolver/prompt.js";
import {
  SCHEMA_SOLVER_MCQ,
  SCHEMA_SOLVER_TRUE_FALSE,
  SCHEMA_SOLVER_ESSAY,
  SCHEMA_ARGUE,
  SCHEMA_INDEPENDENT_SOLVER,
  SCHEMA_ADJUDICATOR,
  SCHEMA_BATCH_SOLVER_MCQ,
  SCHEMA_BATCH_INDEPENDENT_SOLVER,
} from "../src/modules/llm/schemas.js";

test("referencesBlock omits repeated static boilerplate (moved into cached SYSTEM prompts) while keeping SGK grounding intact", () => {
  const block = referencesBlock([
    { title: "Tin 10", chapter: "Bài 9", page: 44, page_source: "real", content: "IoT kết nối qua mạng." },
  ]);
  assert.match(block, /<references>/);
  assert.match(block, /\[Nguồn 1: Tin 10/);
  assert.ok(block.length < 350, `Dynamic user referencesBlock must stay compact for cache efficiency, got ${block.length}`);
  assert.match(SYSTEM_ARGUE, /Ground Truth First/);
  assert.match(SOLVER_SYSTEM, /<references>/);
  assert.match(SYSTEM_SOLVER, /trích dẫn SGK/i);
  assert.ok(!SYSTEM_SOLVER.includes("references"), "Must preserve llm-adapter.test.js invariant");
});

test("solveBlind and counterArgue attach Gemini responseSchema in outgoing request payload", async () => {
  const seen = [];
  const mockFetch = async (_url, init) => {
    const b = JSON.parse(init.body);
    seen.push(b);
    const isSolve = String(b.system_instruction?.parts?.[0]?.text || "").includes("ra đề");
    const payload = isSolve
      ? { answer: "B", steps: "ok", confidence: "cao", isQuestion: true }
      : {
          category: "dap_an_dung",
          evidence: "ok",
          suggested_answer: "",
          fix_suggestion: "",
          severity: "ok",
          confidence: "cao",
          isQuestion: true,
        };
    return {
      status: 200,
      ok: true,
      headers: { get: () => null },
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
        usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 15 },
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
    maxTokensSolve: 400,
    maxTokensArgue: 600,
    fetch: mockFetch,
  };
  const q = { content: "1+1=?", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4", expected_answer: "B" };
  await solveBlind(q, null, null, cfg);
  await counterArgue(q, "B", null, null, cfg);
  assert.deepEqual(seen[0].generationConfig.responseSchema, SCHEMA_SOLVER_MCQ);
  assert.deepEqual(seen[1].generationConfig.responseSchema, SCHEMA_ARGUE);
  assert.ok(SCHEMA_SOLVER_TRUE_FALSE.properties.answer);
  assert.ok(SCHEMA_SOLVER_ESSAY.properties.answer);
  assert.ok(SCHEMA_INDEPENDENT_SOLVER.properties.status);
  assert.ok(SCHEMA_ADJUDICATOR.properties.verdict);
  assert.ok(SCHEMA_BATCH_SOLVER_MCQ.properties.items);
  assert.ok(SCHEMA_BATCH_INDEPENDENT_SOLVER.properties.items);
});
