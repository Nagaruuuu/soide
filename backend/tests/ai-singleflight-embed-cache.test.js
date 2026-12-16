import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { initDb } from "../src/db/db.js";
import { withInflightDedup } from "../src/modules/llm/cache.js";
import { embedTexts } from "../src/modules/knowledge/embed.js";
import { retrieve } from "../src/modules/knowledge/retrieve.js";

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
