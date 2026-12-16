import test from "node:test";
import assert from "node:assert/strict";
import { validateEnv } from "../src/config.js";
import { db, initDb } from "../src/db/db.js";
import { recordCost } from "../src/modules/quota/quota.js";

test("validateEnv rejects invalid LLM_RPM_LIMIT and AI_BATCH_SIZE while accepting valid values", () => {
  const keep = { ...process.env };
  try {
    process.env.LLM_RPM_LIMIT = "-5";
    process.env.AI_BATCH_SIZE = "abc";
    const bad = validateEnv();
    assert.ok(bad.some((m) => m.includes("LLM_RPM_LIMIT")));
    assert.ok(bad.some((m) => m.includes("AI_BATCH_SIZE")));

    process.env.LLM_RPM_LIMIT = "30";
    process.env.AI_BATCH_SIZE = "6";
    process.env.LLM_STRONG_PRICE_IN = "0.375";
    process.env.LLM_STRONG_PRICE_OUT = "1.875";
    const ok = validateEnv();
    assert.equal(ok.filter((m) => /LLM_RPM_LIMIT|AI_BATCH_SIZE|LLM_STRONG_PRICE/.test(m)).length, 0);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
    Object.assign(process.env, keep);
  }
});

test("ai_cost_log has additive telemetry columns cache_hits, retries, rate_limited and recordCost persists them", () => {
  initDb();
  const cols = db.prepare("PRAGMA table_info(ai_cost_log)").all().map((c) => c.name);
  assert.ok(cols.includes("cache_hits"));
  assert.ok(cols.includes("retries"));
  assert.ok(cols.includes("rate_limited"));

  const cid = "telemetry-test-" + Date.now();
  recordCost({
    checkId: cid,
    userId: "demo-teacher",
    model: "gemini/gemini-3.5-flash-lite",
    inputTokens: 500,
    outputTokens: 100,
    cachedTokens: 200,
    costUSD: 0.0001,
    cacheHits: 4,
    retries: 1,
    rateLimited: 1,
  });
  const row = db.prepare("SELECT cache_hits, retries, rate_limited FROM ai_cost_log WHERE check_id=?").get(cid);
  db.prepare("DELETE FROM ai_cost_log WHERE check_id=?").run(cid);
  assert.equal(row.cache_hits, 4);
  assert.equal(row.retries, 1);
  assert.equal(row.rate_limited, 1);
});
