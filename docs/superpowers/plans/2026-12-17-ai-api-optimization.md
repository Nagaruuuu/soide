# AI API Optimization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Giảm **60–80% số lượng HTTP request**, **40–65% chi phí token**, **2–4x thời gian chờ** và **loại bỏ lỗi sập giữa chừng do HTTP 429/503** cho cả chế độ Quét bình thường (`standard`), Quét chuyên sâu (`deep`), và RAG Embedding — đồng thời giữ nguyên 100% tính độc lập giải mù (blind-solving) và quy trình thẩm định SGK 3 bước (`AGENTS.md`).

**Architecture:** Thay vì gửi 1 câu = 1–3 HTTP request rời rạc qua 2 lớp HTTP tách biệt (`llm/provider.js` và `aiReview/provider.js`), hợp nhất toàn bộ gọi Gemini/DeepSeek/Embedding qua một lớp vận chuyển dùng chung (`transport.js`) có token-bucket RPM, jittered backoff và điều khiển `thinkingConfig` + `responseSchema`. Tầng pipeline tra cứu cache + singleflight trước, gom các câu cache-miss cùng dạng thành batch 5–8 câu có fallback từng câu khi lỗi, chạy song song RAG với Pha 1, và chỉ gọi `parseExamWithAI` khi đề thô thực sự có dấu hiệu lỗi cấu trúc.

**Tech Stack:** Node.js v22+ ESM (`node:sqlite`, `node:test`, native `fetch`), Gemini REST API (`v1beta` với `responseSchema` & `thinkingConfig`), DeepSeek OpenAI-compatible API (`thinking: { type: "disabled" }`, `prompt_cache_hit_tokens`), SQLite (`ai_question_cache`, `ai_cost_log`).

**Spec:** Thiết kế trực tiếp từ kiểm toán mã nguồn hiện hành tại commit `fb2ec3b` + bản sửa 12 lỗi standard/deep (`backend/src/routes/checks.js`, `backend/src/modules/llm/provider.js`, `backend/src/modules/aiReview/provider.js`, `backend/src/modules/independentSolver/solver.js`, `backend/src/modules/crossCheck/runCrossCheck.js`, `backend/src/modules/knowledge/embed.js`, `backend/src/modules/knowledge/retrieve.js`).

## Global Constraints

- Node.js `>= 22.13`, ESM thuần, **không thêm dependency npm mới** (dùng `fetch`, `AbortController`, `node:crypto`, `node:sqlite` có sẵn).
- **Bảo mật key & dữ liệu đề:** API key chỉ đặt ở HTTP header (`x-goog-api-key`, `Authorization`), tuyệt đối không ghi vào URL hay log; không log nội dung câu hỏi.
- **Bảo toàn rào chắn mù (`assertBlind`):** Mọi batch giải mù tuyệt đối không được chứa `expected_answer`, `explanation`, hay kết luận từ rules/reviewer; nếu phát hiện rò rỉ phải chặn câu đó trước khi gửi mạng.
- **Bảo toàn quy trình 3 bước SGK (`AGENTS.md`):** Khi câu hỏi có trích dẫn `<references>` từ SGK, bắt buộc giữ đủ 3 bước (Ground Truth First — Soi vi mô từng từ khóa — Tách bạch 2 tầng nhận định); không bao giờ bỏ qua đối chiếu SGK vì tối ưu tốc độ.
- **Bảo toàn tính độc lập 2 model ở chế độ Deep:** Không hạ lén về 1 model khi đã cấu hình 2 model; mỗi model vẫn giải mù độc lập hoàn toàn.
- **Tương thích ngược 100%:** Toàn bộ `398/398` backend tests và `33/33` frontend tests hiện hành phải tiếp tục PASS; mọi tối ưu mới đều có biến môi trường bật/tắt an toàn (`AI_BATCH_SIZE=1` tắt batch, `AI_PARSER_MODE=always` ép AI parser, `LLM_RPM_LIMIT=0` tắt pacer).

## Estimated Impact (Đề 40 câu có đáp án)

| Chỉ số | Hiện tại (Standard) | Sau tối ưu (Standard) | Hiện tại (Deep 2 AI) | Sau tối ưu (Deep 2 AI) |
|---|---|---|---|---|
| Số HTTP call (lần đầu, 0 cache) | 40–60 calls | **7–14 calls** (-75%) | 85–110 calls | **16–26 calls** (-75%) |
| Số HTTP call (quét lại / đề trùng) | 40–60 calls (cache tắt ở dev) | **0 calls** (cache + embed cache) | 85–110 calls | **0 calls** |
| Output token lãng phí do thinking ẩn (Gemini 2.5/3.x) | 3x–8x (không tắt thinking) | **0** (`thinkingBudget: 0` cho solve) | 3x–8x | **0** (chỉ bật nhẹ ở trọng tài) |
| Nguy cơ sập cả đợt khi dính 1 lỗi 429/503 | Cao (retry 400ms quá ngắn) | **Rất thấp** (RPM pacer + jitter backoff) | Rất cao (Deep không retry 429/5xx → dừng cả đề) | **Rất thấp** (cooldown + retry 2 lần) |
| Thời gian xử lý (đề 40 câu, 400ms–1.2s/call) | ~12–25s | **~4–8s** | ~30–65s (gồm `aiParser` 5–12s) | **~8–18s** |
| Chi phí ước lượng / đề 40 câu (lần đầu) | ~\$0.004–0.012 | **~\$0.0015–0.004** (-60%) | ~\$0.025–0.060 | **~\$0.009–0.022** (-60%) |

## Review Focus

1. **Batch trả thiếu/lệch `id` hoặc JSON bị cắt giữa chừng do `maxOutputTokens`:** Khi batch 6 câu chỉ trả về 4 câu hợp lệ hoặc bị cắt JSON, hệ thống phải giữ lại 4 câu hợp lệ và fallback giải lẻ đúng 2 câu còn thiếu — không được đánh rớt cả 6 câu hoặc gán nhầm đáp án câu 3 sang câu 4.
2. **Rò rỉ đáp án chéo giữa các câu trong batch hoặc qua `expected_answer` của câu khác:** `assertBlind` phải kiểm tra toàn bộ payload batch trước khi gửi; một câu bị lỗi `BLIND_LEAK` chỉ bị loại riêng câu đó, không làm hỏng cả batch.
3. **Bão 429 khi nhiều user chạy đồng thời (3 jobs × 2 models):** Khi 1 worker nhận `429` kèm `Retry-After`, pacer theo provider phải tạm dừng chung (`cooldownUntil`) để các worker anh em không tiếp tục dội thêm request làm kéo dài cửa sổ chặn, đồng thời tôn trọng `AbortSignal` để không treo khi timeout.
4. **Hành vi `thinkingConfig` không tương thích giữa các đời Gemini (2.5 vs 3.x) hoặc endpoint custom:** Nếu một model/proxy từ chối trường `thinkingConfig` với HTTP 400, transport phải tự động ghi nhớ không gửi `thinkingConfig` cho model đó và retry 1 lần không mất dữ liệu thay vì chết hẳn.
5. **Tương tác `cache` + `singleflight` với lỗi mạng/fallback và SGK mới nạp:** Tuyệt đối không cache kết quả `fallback` / `error` / `TIMEOUT`; singleflight phải giải phóng map ngay trong `finally` để lỗi mạng tạm thời không kẹt vĩnh viễn; khi có sách SGK mới nạp (thay đổi `citations`), `citKey` trong cache key phải tự động miss cache để chạy lại đối chiếu SGK 3 bước.

---

## File Structure Map

| File | Trách nhiệm duy nhất |
|---|---|
| `backend/src/modules/llm/transport.js` *(Create)* | Lớp vận chuyển HTTP thống nhất cho Gemini & DeepSeek: token-bucket RPM + concurrency pacer theo provider, shared 429 cooldown, exponential backoff có full jitter, `thinkingConfig` + `responseSchema` + tự động bỏ `thinkingConfig` nếu HTTP 400 không hỗ trợ, chuẩn hóa lỗi `aiError` và usage thật. |
| `backend/src/modules/llm/schemas.js` *(Create)* | Khai báo Gemini `responseSchema` chuẩn cho từng vai trò (`SOLVER_MCQ`, `SOLVER_TF`, `SOLVER_ESSAY`, `ARGUE`, `INDEPENDENT_SOLVER`, `ADJUDICATOR`, `BATCH_SOLVER`, `BATCH_INDEPENDENT_SOLVER`). |
| `backend/src/modules/llm/batchSolver.js` *(Create)* | Gom câu hỏi cache-miss cùng `questionKind` thành batch (mặc định 6 câu, giới hạn ký tự khi có citations), bảo vệ `assertBlind`, map kết quả theo `questionId` an toàn, và fallback giải lẻ từng câu thiếu/lỗi. |
| `backend/src/modules/llm/cache.js` *(Modify)* | Thêm `withInflightDedup(key, fn)` (singleflight in-memory) và helper `getCachedEmbedding` / `setCachedEmbedding` (lưu vector BLOB/JSON vào `ai_question_cache` với `mode='embed'`). |
| `backend/src/modules/llm/provider.js` *(Modify)* | Chuyển `callLLM` sang dùng `transport.js` + `schemas.js`; gắn static `<references>` instruction vào `SYSTEM_*`; dùng singleflight + `thinkingBudget: 0` cho `solveBlind`; hỗ trợ `solveBlindBatch`. |
| `backend/src/modules/aiReview/provider.js` *(Modify)* | Chuyển `createGeminiProvider` & `createDeepSeekProvider` sang dùng `transport.js` (kế thừa ngay RPM pacer, retry 429/5xx với jitter, `thinkingConfig`, `responseSchema`). |
| `backend/src/modules/knowledge/attach.js` *(Modify)* | Rút gọn phần hướng dẫn lặp lại trong `referencesBlock(citations)` (chuyển phần hướng dẫn 3 bước tĩnh lên `SYSTEM` prompt để tăng tỷ lệ prefix cache hit). |
| `backend/src/modules/knowledge/embed.js` & `retrieve.js` *(Modify)* | Dùng `getCachedEmbedding`/`setCachedEmbedding` cho query embedding trong `embedTexts(..., { useCache: true })`; chuyển `scanVectors` lên trước `embedTexts` trong `retrieve()`. |
| `backend/src/modules/independentSolver/prompt.js` & `solver.js` *(Modify)* | Chuyển hướng dẫn 3 bước `<references>` vào `SOLVER_SYSTEM`; thêm `solveBatch` qua `batchSolver.js`; bọc `solveOne` bằng singleflight. |
| `backend/src/modules/crossCheck/crossCheck.js`, `runCrossCheck.js`, `adjudicate.js` *(Modify)* | Thêm pricing riêng cho `LLM_MODEL_STRONG` (`LLM_STRONG_PRICE_IN/OUT/CACHE_HIT_PRICE_IN`); đổi `runCrossCheck` sang giải batch song song Primary ∥ Secondary cho các câu cache-miss; bọc `adjudicate` bằng singleflight + `responseSchema`. |
| `backend/src/modules/parser/aiParser.js` *(Modify)* | Thêm `needsAiStructureParse(examText, roughParsed)` để chỉ gọi AI parser khi đề thô thực sự bị vỡ cấu trúc/ngắt dòng PDF. |
| `backend/src/routes/checks.js` *(Modify)* | Chạy song song RAG `retrieveMany` ∥ Pha 1 (rules + Python solver); dùng `needsAiStructureParse` trong `createCheckWithAI`; dùng `solveBlindBatch` cho chế độ Standard; bỏ gọi 2 AI thừa cho câu đã có `blocker` từ solver Python khi không có citations; ghi telemetry (`cache_hits`, `batch_calls`, `retries`, `rate_limited`). |
| `backend/src/db/db.js`, `backend/src/config.js`, `backend/src/modules/quota/quota.js`, `backend/.env.example` *(Modify)* | Thêm cột telemetry tùy chọn cho `ai_cost_log`, validate các biến môi trường mới trong `validateEnv()`, cập nhật `.env.example`. |

---

### Task 1: Unified AI Transport, Per-Provider RPM Pacer, Backoff & Gemini `thinkingConfig`

**Files:**
- Create: `backend/src/modules/llm/transport.js`
- Modify: `backend/src/modules/llm/provider.js:129-285`
- Modify: `backend/src/modules/aiReview/provider.js:111-245`
- Modify: `backend/src/modules/crossCheck/crossCheck.js:12-65`
- Test: `backend/tests/ai-transport.test.js`

**Interfaces:**
- Produces (`backend/src/modules/llm/transport.js`):
  - `createProviderPacer({ rpm, concurrency })` -> `{ acquire(signal): Promise<() => void>, cooldown(ms): void, stats(): { waitedMs, cooldowns } }`
  - `resetPacers()` -> `void` (dùng trong test)
  - `requestProviderJSON({ provider, model, apiKey, baseUrl, system, user, maxTokens, temperature, timeoutMs, signal, fetch, responseSchema, thinkingBudget, thinkingLevel, deepseekThinking, maxRetries })` -> `Promise<{ text, inputTokens, outputTokens, cachedInputTokens, latencyMs, calls, retries, rateLimited }>`
- Consumes: `aiError`, `estimateTokens`, `withTimeout` from `../aiReview/provider.js`.

- [ ] **Step 1: Write failing tests in `backend/tests/ai-transport.test.js`**

```js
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
      return { status: 429, ok: false, headers: { get: (k) => (k.toLowerCase() === "retry-after" ? "0" : null) }, json: async () => ({}) };
    }
    if (attempts === 2) {
      return { status: 503, ok: false, headers: { get: () => null }, json: async () => ({ error: { message: "overloaded" } }) };
    }
    return {
      status: 200, ok: true, headers: { get: () => null },
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
        usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 10, cachedContentTokenCount: 20 },
      }),
    };
  };
  const r = await requestProviderJSON({
    provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "k", baseUrl: "https://generativelanguage.googleapis.com",
    system: "s", user: "u", maxTokens: 200, timeoutMs: 5000, fetch: mockFetch, maxRetries: 2, thinkingBudget: 0,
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
      return { status: 400, ok: false, headers: { get: () => null }, json: async () => ({ error: { message: "Unknown name \"thinkingConfig\"" } }) };
    }
    return {
      status: 200, ok: true, headers: { get: () => null },
      json: async () => ({ candidates: [{ content: { parts: [{ text: '{"ok":1}' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }),
    };
  };
  await requestProviderJSON({
    provider: "gemini", model: "legacy-gemini-no-thinking", apiKey: "k", baseUrl: "https://generativelanguage.googleapis.com",
    system: "s", user: "u", maxTokens: 200, timeoutMs: 5000, fetch: mockFetch, thinkingBudget: 0,
  });
  await requestProviderJSON({
    provider: "gemini", model: "legacy-gemini-no-thinking", apiKey: "k", baseUrl: "https://generativelanguage.googleapis.com",
    system: "s", user: "u", maxTokens: 200, timeoutMs: 5000, fetch: mockFetch, thinkingBudget: 0,
  });
  assert.equal(bodies.length, 3, "First call retries without thinkingConfig; second call skips thinkingConfig immediately");
  assert.equal(bodies[2].generationConfig.thinkingConfig, undefined);
});

test("pacer enforces concurrency + shared cooldown and respects AbortSignal", async () => {
  const pacer = createProviderPacer({ rpm: 0, concurrency: 2 });
  let active = 0, peak = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    const rel = await pacer.acquire();
    active++; peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 15));
    active--;
    rel();
  }));
  assert.ok(peak <= 2);

  pacer.cooldown(500);
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 20);
  await assert.rejects(() => pacer.acquire(ac.signal), /AbortError|aborted|TIMEOUT/i);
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test backend/tests/ai-transport.test.js`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `transport.js`.

- [ ] **Step 3: Implement `backend/src/modules/llm/transport.js`**

- Build `createProviderPacer({ rpm, concurrency })`: maintains active slot queue + sliding token bucket (`intervalMs = 60000 / rpm`) + shared `cooldownUntil` timestamp; `acquire(signal)` cleans up timer/listener if `signal` aborts.
- Maintain a process-wide pacer registry keyed by `provider` (`gemini` default `LLM_RPM_LIMIT || 0`, `deepseek` default `DEEPSEEK_RPM_LIMIT || 0`), cleared by `resetPacers()`.
- Maintain `unsupportedThinkingModels = new Set()` so if Gemini returns HTTP 400 mentioning `thinkingConfig` / `thinkingBudget` / `thinkingLevel`, add `${baseUrl}|${model}` to the set and retry immediately without `thinkingConfig`.
- In `requestProviderJSON(...)`:
  - Send `generationConfig.responseSchema` on Gemini when provided, and `generationConfig.thinkingConfig` when `thinkingBudget != null` or `thinkingLevel` is set and model is not in `unsupportedThinkingModels`.
  - On HTTP `429`: call `pacer.cooldown(waitMs)` where `waitMs = retryAfterMs || fullJitterBackoff(attempt, 800, 8000)`, increment `rateLimited`, retry up to `maxRetries` (default `2`), each attempt getting a fresh `withTimeout(timeoutMs, signal)`.
  - On HTTP `5xx` or network error (`!e.status || e.retryable`): retry with `fullJitterBackoff(attempt, 400, 4000)` up to `maxRetries`.
  - Preserve `_spentUsage` across retries when throwing final `aiError`.

- [ ] **Step 4: Wire `llm/provider.js`, `aiReview/provider.js`, and `crossCheck.js` pricing onto `transport.js`**

- `backend/src/modules/llm/provider.js`: delegate `callLLM(...)` body to `requestProviderJSON(...)`, forwarding `responseSchema`, `thinkingBudget` (default `Number(process.env.GEMINI_THINKING_BUDGET ?? 0)` for Gemini when `GEMINI_THINKING_BUDGET !== "auto"`).
- `backend/src/modules/aiReview/provider.js`: delegate `createGeminiProvider().completeJSON` and `createDeepSeekProvider().completeJSON` to `requestProviderJSON(...)` (accepting optional `responseSchema`, `thinkingBudget`, `thinkingLevel` in `completeJSON` options).
- `backend/src/modules/crossCheck/crossCheck.js`: in `useStrongFallback`, read `LLM_STRONG_PRICE_IN`, `LLM_STRONG_PRICE_OUT`, `LLM_STRONG_CACHE_HIT_PRICE_IN` (falling back to `primary.price*` only if unset).

- [ ] **Step 5: Run tests to verify PASS**

Run: `node --test backend/tests/ai-transport.test.js backend/tests/llm-adapter.test.js backend/tests/deepseek-adapter.test.js backend/tests/ai-rag-audit2.test.js`
Expected: ALL PASS.

- [ ] **Step 6: Commit**

```bash
git add backend/src/modules/llm/transport.js backend/src/modules/llm/provider.js backend/src/modules/aiReview/provider.js backend/src/modules/crossCheck/crossCheck.js backend/tests/ai-transport.test.js
git commit -m "feat(ai): add unified transport with RPM pacer, jitter backoff, and Gemini thinkingConfig"
```

---

### Task 2: Gemini Structured Outputs (`responseSchema`) & Prompt-Cache Prefix Hygiene

**Files:**
- Create: `backend/src/modules/llm/schemas.js`
- Modify: `backend/src/modules/knowledge/attach.js:9-12`
- Modify: `backend/src/modules/llm/provider.js:48-127, 286-375`
- Modify: `backend/src/modules/independentSolver/prompt.js:69-81`
- Modify: `backend/src/modules/crossCheck/adjudicate.js:7-19, 79-91`
- Test: `backend/tests/ai-schemas-cache-prefix.test.js`

**Interfaces:**
- Produces (`backend/src/modules/llm/schemas.js`):
  - `SCHEMA_SOLVER_MCQ`, `SCHEMA_SOLVER_TRUE_FALSE`, `SCHEMA_SOLVER_ESSAY`, `SCHEMA_ARGUE`
  - `SCHEMA_INDEPENDENT_SOLVER`, `SCHEMA_ADJUDICATOR`
  - `SCHEMA_BATCH_SOLVER_MCQ`, `SCHEMA_BATCH_SOLVER_TF`, `SCHEMA_BATCH_SOLVER_ESSAY`, `SCHEMA_BATCH_INDEPENDENT_SOLVER`
- Consumes: `requestProviderJSON` / `provider.completeJSON({ ..., responseSchema })` from Task 1.

- [ ] **Step 1: Write failing tests in `backend/tests/ai-schemas-cache-prefix.test.js`**

```js
import test from "node:test";
import assert from "node:assert/strict";
import { referencesBlock } from "../src/modules/knowledge/attach.js";
import { SYSTEM_SOLVER, SYSTEM_ARGUE, solveBlind, counterArgue } from "../src/modules/llm/provider.js";
import { SOLVER_SYSTEM } from "../src/modules/independentSolver/prompt.js";
import { SCHEMA_SOLVER_MCQ, SCHEMA_ARGUE, SCHEMA_INDEPENDENT_SOLVER, SCHEMA_ADJUDICATOR } from "../src/modules/llm/schemas.js";

test("referencesBlock omits static 3-step instruction boilerplate (moved into cached SYSTEM prompts)", () => {
  const block = referencesBlock([{ title: "Tin 10", chapter: "Bài 9", page: 44, page_source: "real", content: "IoT kết nối qua mạng." }]);
  assert.match(block, /<references>/);
  assert.match(block, /\[Nguồn 1: Tin 10/);
  assert.ok(block.length < 350, `Dynamic user referencesBlock must stay compact for cache efficiency, got ${block.length}`);
  assert.match(SYSTEM_ARGUE, /Ground Truth First/);
  assert.match(SOLVER_SYSTEM, /<references>/);
  assert.match(SYSTEM_SOLVER, /<references>/);
});

test("solveBlind and counterArgue attach Gemini responseSchema in outgoing request payload", async () => {
  const seen = [];
  const mockFetch = async (_url, init) => {
    const b = JSON.parse(init.body);
    seen.push(b);
    const isSolve = String(b.system_instruction?.parts?.[0]?.text || "").includes("ra đề");
    const payload = isSolve
      ? { answer: "B", steps: "ok", confidence: "cao", isQuestion: true }
      : { category: "dap_an_dung", evidence: "ok", suggested_answer: "", fix_suggestion: "", severity: "ok", confidence: "cao", isQuestion: true };
    return { status: 200, ok: true, headers: { get: () => null }, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }], usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 15 } }) };
  };
  const cfg = { provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "k", hasKey: true, baseUrl: "https://generativelanguage.googleapis.com", timeoutMs: 5000, maxTokensSolve: 400, maxTokensArgue: 600, fetch: mockFetch };
  const q = { content: "1+1=?", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4", expected_answer: "B" };
  await solveBlind(q, null, null, cfg);
  await counterArgue(q, "B", null, null, cfg);
  assert.deepEqual(seen[0].generationConfig.responseSchema, SCHEMA_SOLVER_MCQ);
  assert.deepEqual(seen[1].generationConfig.responseSchema, SCHEMA_ARGUE);
  assert.ok(SCHEMA_INDEPENDENT_SOLVER.properties.status);
  assert.ok(SCHEMA_ADJUDICATOR.properties.verdict);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test backend/tests/ai-schemas-cache-prefix.test.js`
Expected: FAIL (`schemas.js` missing & `referencesBlock` length > 350).

- [ ] **Step 3: Create `backend/src/modules/llm/schemas.js` and update `attach.js`, `llm/provider.js`, `independentSolver/prompt.js`, `adjudicate.js`**

- Define exact OpenAPI 3.0 / Gemini-compatible `responseSchema` objects in `schemas.js` (using `type: "OBJECT" | "ARRAY" | "STRING" | "BOOLEAN" | "INTEGER"`, `enum`, `required`, `nullable: true` for `answer` in `SCHEMA_INDEPENDENT_SOLVER`).
- Shorten `referencesBlock(citations)` in `attach.js` to `<references>\n${formatCitations(citations)}\n(Chỉ dùng các [Nguồn N] trên; không bịa nguồn ngoài danh sách.)</references>`.
- Add concise `<references>` SGK-priority rule directly into `SYSTEM_SOLVER`, `SYSTEM_SOLVER_TRUE_FALSE`, `SYSTEM_SOLVER_ESSAY` (matching `SOLVER_SYSTEM` and `SYSTEM_ARGUE` so `AGENTS.md` 3-step rules remain 100% enforced inside cached static system prompts).
- Pass `responseSchema` from `solveBlind`, `counterArgue`, `independentSolver/solver.js` (`callAttempt`), and `adjudicate.js` (`callAttempt`).
- Keep `thinkingBudget: 0` on `solveBlind` & `independentSolver` (configurable via `GEMINI_SOLVE_THINKING_BUDGET`, default `0`), and `GEMINI_ARGUE_THINKING_BUDGET` (default `0`, optional `512` for complex adjudication).

- [ ] **Step 4: Run tests to verify PASS**

Run: `node --test backend/tests/ai-schemas-cache-prefix.test.js backend/tests/rag-pipeline.test.js backend/tests/ai-rag-audit2.test.js`
Expected: ALL PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/modules/llm/schemas.js backend/src/modules/knowledge/attach.js backend/src/modules/llm/provider.js backend/src/modules/independentSolver/prompt.js backend/src/modules/crossCheck/adjudicate.js backend/src/modules/independentSolver/solver.js backend/tests/ai-schemas-cache-prefix.test.js
git commit -m "feat(ai): add Gemini responseSchema and move static SGK rules into cached system prompts"
```

---

### Task 3: Singleflight Coalescing & Query Embedding Cache

**Files:**
- Modify: `backend/src/modules/llm/cache.js:1-91`
- Modify: `backend/src/modules/llm/provider.js:286-370`
- Modify: `backend/src/modules/independentSolver/solver.js:63-114`
- Modify: `backend/src/modules/crossCheck/adjudicate.js:93-140`
- Modify: `backend/src/modules/knowledge/embed.js:187-210`
- Modify: `backend/src/modules/knowledge/retrieve.js:143-175, 287-291`
- Test: `backend/tests/ai-singleflight-embed-cache.test.js`

**Interfaces:**
- Produces (`backend/src/modules/llm/cache.js`):
  - `withInflightDedup(key, fn)` -> `Promise<T>` (coalesces concurrent identical keys; deletes key in `finally` regardless of resolve/reject; returns shallow clone so callers cannot mutate shared objects)
  - `buildEmbedCacheKey({ provider, model, dim, text })` -> `string`
  - `getCachedEmbedding(key)` -> `number[] | null`
  - `setCachedEmbedding(key, { model, vector })` -> `void`
- Consumes: `ai_question_cache` table in `db.js` (reuse existing table with `mode = 'embed'`, zero schema migration risk!).

- [ ] **Step 1: Write failing tests in `backend/tests/ai-singleflight-embed-cache.test.js`**

```js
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
    withInflightDedup(key, async () => { runs++; await new Promise((r) => setTimeout(r, 20)); return { answer: "B" }; }),
    withInflightDedup(key, async () => { runs++; return { answer: "C" }; }),
    withInflightDedup(key, async () => { runs++; return { answer: "D" }; }),
  ]);
  assert.equal(runs, 1);
  assert.equal(a.answer, "B");
  assert.equal(b.answer, "B");
  assert.equal(c.answer, "B");

  const errKey = `sf-err-${randomUUID()}`;
  await assert.rejects(() => withInflightDedup(errKey, async () => { throw new Error("boom"); }));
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
        status: 200, ok: true, headers: { get: () => null },
        json: async () => (b.requests
          ? { embeddings: reqs.map(() => ({ values: Array.from({ length: 8 }, (_, i) => i + 1) })) }
          : { embedding: { values: Array.from({ length: 8 }, (_, i) => i + 1) } }),
      };
    };
    const cfg = { provider: "gemini", model: "gemini-embedding-001", apiKey: "k", baseUrl: "https://generativelanguage.googleapis.com", fetch: mockFetch, useCache: true };
    await embedTexts([`Câu hỏi A ${uniq}`, `Câu hỏi B ${uniq}`], cfg);
    await embedTexts([`Câu hỏi A ${uniq}`, `Câu hỏi C ${uniq}`], cfg);
    assert.deepEqual(sent, [2, 1], "Second call must reuse cached vector for A and only embed miss C");
  } finally {
    if (keep === undefined) delete process.env.AI_CACHE_ENABLED; else process.env.AI_CACHE_ENABLED = keep;
  }
});

test("retrieve checks scanVectors BEFORE calling embedTexts when no textbook matches subject/grade", async () => {
  initDb();
  let embedCalled = false;
  const res = await retrieve({
    query: "Câu hỏi môn chưa có sách",
    subject: "Âm nhạc không tồn tại",
    grade: "99",
    embedCfg: { provider: "gemini", apiKey: "k", fetch: async () => { embedCalled = true; throw new Error("should not embed"); } },
  });
  assert.equal(res.status, "no_reference_found");
  assert.equal(embedCalled, false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test backend/tests/ai-singleflight-embed-cache.test.js`
Expected: FAIL (`withInflightDedup` not exported, `embedTexts` ignores `useCache`, `retrieve` calls `embedTexts` before `scanVectors`).

- [ ] **Step 3: Implement singleflight + embedding cache + `retrieve` short-circuit**

- In `cache.js`: add `const inflight = new Map()` + `withInflightDedup(key, fn)` (returns `{ ...res }` or structured clone when object, deletes key in `finally`), plus `buildEmbedCacheKey`, `getCachedEmbedding`, `setCachedEmbedding` storing compact rounded float arrays in `ai_question_cache` (`mode = 'embed'`).
- Wrap `solveBlind`, `counterArgue`, `solveOne`, `adjudicate` network execution with `withInflightDedup(cacheKey, ...)` (so even when `AI_CACHE_ENABLED=0`, concurrent duplicate questions in the same exam still coalesce into 1 call!).
- In `embed.js`: when `cfg.useCache` is true and `cfg.provider === "gemini"`, resolve cache hits per text first, call `geminiEmbed` only on unique miss texts, store hits back, and return vectors in original order (reporting `cacheHits` count!).
- In `retrieve.js`:
  - In `retrieve()`: move `scanVectors` BEFORE `embedTexts([q], { ...effEmbed, useCache: true })` so mismatched subject/grade returns immediately with 0 embedding API calls.
  - In `retrieveMany()`: pass `{ ...effEmbed, useCache: true }` to `embedTexts`.

- [ ] **Step 4: Run tests to verify PASS**

Run: `node --test backend/tests/ai-singleflight-embed-cache.test.js backend/tests/rag-pipeline.test.js backend/tests/rag-bugfixes.test.js`
Expected: ALL PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/modules/llm/cache.js backend/src/modules/llm/provider.js backend/src/modules/independentSolver/solver.js backend/src/modules/crossCheck/adjudicate.js backend/src/modules/knowledge/embed.js backend/src/modules/knowledge/retrieve.js backend/tests/ai-singleflight-embed-cache.test.js
git commit -m "perf(ai): add singleflight dedup, query embedding cache, and retrieve pre-check"
```

---

### Task 4: Batch Blind Solver for Standard & Deep Modes (with Blind Guard & Per-Question Fallback)

**Files:**
- Create: `backend/src/modules/llm/batchSolver.js`
- Modify: `backend/src/modules/llm/provider.js` (export `solveBlindBatch`)
- Modify: `backend/src/modules/independentSolver/solver.js` (export `solveBatch`)
- Modify: `backend/src/modules/crossCheck/runCrossCheck.js:73-110`
- Modify: `backend/src/routes/checks.js:740-810`
- Test: `backend/tests/ai-batch-solver.test.js`

**Interfaces:**
- Produces (`backend/src/modules/llm/batchSolver.js`):
  - `partitionIntoBatches(items, { batchSize, maxPromptChars })` -> `Array<Array<item>>` (groups by `questionKind`, splits when `items.length >= batchSize` OR cumulative chars including citations exceed `maxPromptChars` ~`10000`, so questions with heavy SGK citations automatically run in smaller batches of 1–2 without truncating output)
  - `parseBatchItems(text, expectedIds)` -> `Map<string, object>` (maps strictly by returned `id` string; drops unknown or duplicate IDs so answers can NEVER shift across questions)
- Produces (`backend/src/modules/llm/provider.js`):
  - `solveBlindBatch(items, cfg)` -> `Promise<Map<questionId, solveResult>>` (checks `ai_question_cache` first → batches misses via `partitionIntoBatches` → validates each item with `validateSolverJSON`/`validateTrueFalseSolverJSON`/`validateEssaySolverJSON` → falls back to `solveBlind` for any missing/invalid item → caches every valid item individually in `ai_question_cache`!)
- Produces (`backend/src/modules/independentSolver/solver.js`):
  - `solveBatch({ items, scope, provider, cfg, concurrency })` -> `Promise<Map<questionId, { solution?, error?, usage, skipped? }>>` (same cache-first + `assertBlind` per question + batch call + per-question `solveOne` fallback + `codeVerify` + proportional usage attribution!)
- Consumes: `schemas.js`, `transport.js`, `cache.js` from Tasks 1–3.

- [ ] **Step 1: Write failing tests in `backend/tests/ai-batch-solver.test.js`**

```js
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
});

test("solveBlindBatch solves 6 MCQs in 1 HTTP call and falls back individually when batch omits 1 question", async () => {
  const httpCalls = [];
  const mockFetch = async (_url, init) => {
    const b = JSON.parse(init.body);
    const user = b.contents?.[0]?.parts?.[0]?.text || "";
    httpCalls.push(user);
    // Batch call omits q6 intentionally -> must trigger exactly 1 single-question fallback for q6
    if (user.includes("q1") && user.includes("q6")) {
      return {
        status: 200, ok: true, headers: { get: () => null },
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify({
            items: ["q1", "q2", "q3", "q4", "q5"].map((id) => ({ id, answer: "B", steps: `s-${id}`, confidence: "cao", isQuestion: true })),
          }) }] } }],
          usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 120 },
        }),
      };
    }
    return {
      status: 200, ok: true, headers: { get: () => null },
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ answer: "C", steps: "fallback-q6", confidence: "cao", isQuestion: true }) }] } }],
        usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 25 },
      }),
    };
  };
  const cfg = { provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "k", hasKey: true, baseUrl: "https://generativelanguage.googleapis.com", timeoutMs: 5000, maxTokensSolve: 800, fetch: mockFetch, batchSize: 6 };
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
      items: [{ id: "ok1", status: "solved", answer: "A", reasoningSummary: "ok", verificationMethod: "model-reasoning", isQuestion: true, warnings: [] }],
    };
  });
  const res = await solveBatch({
    items: [
      { question: { id: "ok1", ord: 1, content: "Q1?", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4", expected_answer: "A" }, scope: { questionType: "choice" } },
      { question: { id: "leak1", ord: 2, content: "Q2?", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4", expected_answer: "SECRET_EXPLANATION", explanation: "SECRET_EXPLANATION" }, scope: { questionType: "choice" } },
    ],
    provider,
    cfg: { provider: "mock", model: "m", maxInputTokens: 6000, maxOutputTokens: 1200, timeoutMs: 5000, batchSize: 6 },
  });
  assert.equal(res.get("ok1").solution.answer, "A");
  assert.equal(res.get("leak1").error?.code, "BLIND_LEAK");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test backend/tests/ai-batch-solver.test.js`
Expected: FAIL (`batchSolver.js` not found).

- [ ] **Step 3: Implement `batchSolver.js`, `solveBlindBatch`, and `solveBatch`**

- Implement `partitionIntoBatches(items, { batchSize = Number(process.env.AI_BATCH_SIZE || 6), maxPromptChars = 10000 })` and `parseBatchItems(text, expectedIds)` in `backend/src/modules/llm/batchSolver.js`.
- Note: when `batchSize <= 1`, `partitionIntoBatches` returns 1-item batches and callers invoke single-question `solveBlind`/`solveOne` directly (zero prompt change when batching is disabled!).
- Scale `maxTokens` for a batch of `k` items: `Math.min(4096, Math.max(cfg.maxOutputTokens || 800, k * 260))` so 6 concise solutions never truncate.
- In `solveBlindBatch` (`llm/provider.js`) and `solveBatch` (`independentSolver/solver.js`):
  - Resolve `ai_question_cache` hits first.
  - Sanitize and run `assertBlind` on every miss before adding to batch (never send `expected_answer` or `explanation`).
  - Run batches via `mapLimit(batches, concurrency, ...)`.
  - Parse `items` by `id`; validate each item; cache every valid item individually in `ai_question_cache`; collect any missing/invalid IDs and fall back to single-question `solveBlind`/`solveOne`.
  - Distribute batch `usage` proportionally across resolved items so per-check and per-model cost accounting stays exact (no double counting!).

- [ ] **Step 4: Wire `runCrossCheck.js` and `routes/checks.js` to batch blind solving**

- In `runCrossCheck.js`: when `questions.length > 1` and `Number(process.env.AI_BATCH_SIZE ?? 6) > 1`, run `Promise.all([solveBatch(primary), solveBatch(secondary)])` (observing `maxCostUSD` per batch chunk so cost ceiling still stops early!), then run `crossCheckSolution` + selective `adjudicate`/`verifySgkOnMatch` per question as before.
- In `routes/checks.js` (`!deepCrossUsed`): run `solveBlindBatch(candidates, cfg)` first, then run `mapLimit` only for the subset of questions where `shouldArgue === true` (`counterArgue`), writing findings & `ai_checked` cleanly.

- [ ] **Step 5: Run tests to verify PASS**

Run: `node --test backend/tests/ai-batch-solver.test.js backend/tests/deep-pipeline.test.js backend/tests/cross-check.test.js backend/tests/standard-deep-audit.test.js backend/tests/parallel-coverage.test.js`
Expected: ALL PASS.

- [ ] **Step 6: Commit**

```bash
git add backend/src/modules/llm/batchSolver.js backend/src/modules/llm/provider.js backend/src/modules/independentSolver/solver.js backend/src/modules/crossCheck/runCrossCheck.js backend/src/routes/checks.js backend/tests/ai-batch-solver.test.js
git commit -m "perf(ai): add cache-aware batch blind solving with per-question fallback for standard and deep"
```

---

### Task 5: Pipeline Overlap (RAG ∥ Phase 1), Smart `parseExamWithAI` Gate & Skip Redundant Solver-Proven Calls

**Files:**
- Modify: `backend/src/modules/parser/aiParser.js:1-86`
- Modify: `backend/src/routes/checks.js:250-285, 430-605`
- Test: `backend/tests/ai-pipeline-efficiency.test.js`

**Interfaces:**
- Produces (`backend/src/modules/parser/aiParser.js`):
  - `needsAiStructureParse(examText, roughParsed, { mode = process.env.AI_PARSER_MODE || "auto" })` -> `{ needed: boolean, reason: string }`
- Consumes: `parseExamText` from `./parser.js`, `runRules` from `../rules/rules.js`.

- [ ] **Step 1: Write failing tests in `backend/tests/ai-pipeline-efficiency.test.js`**

```js
import test from "node:test";
import assert from "node:assert/strict";
import { parseExamText } from "../src/modules/parser/parser.js";
import { needsAiStructureParse } from "../src/modules/parser/aiParser.js";

test("needsAiStructureParse skips AI parser for clean structured MCQ text and triggers for broken PDF / empty parse", () => {
  const clean = [
    "Câu 1: Thiết bị nào sau đây là thiết bị vào của máy tính?",
    "A. Chuột   B. Màn hình   C. Máy in   D. Loa",
    "Đáp án: A",
    "",
    "Câu 2: Dung lượng 1 GB bằng bao nhiêu MB?",
    "A. 1000   B. 1024   C. 512   D. 2048",
    "Đáp án: B",
  ].join("\n");
  const roughClean = parseExamText(clean);
  assert.equal(needsAiStructureParse(clean, roughClean, { mode: "auto" }).needed, false);
  assert.equal(needsAiStructureParse(clean, roughClean, { mode: "always" }).needed, true);
  assert.equal(needsAiStructureParse(clean, roughClean, { mode: "off" }).needed, false);

  // Broken PDF mid-word newline wraps or 0 parsed questions -> MUST trigger AI parser
  const brokenPdf = "Phầ\nn I\nN\nguyễn Văn A\nCâu 1: Em hãy trình\nbày khái niệm";
  assert.equal(needsAiStructureParse(brokenPdf, [], { mode: "auto" }).needed, true);
  const brokenLines = "Câu 1: Thiết b\nị nào là thiế\nt bị vào?\nA. Chuộ\nt\nB. Loa\nC. Màn hình\nD. Máy in";
  assert.equal(needsAiStructureParse(brokenLines, parseExamText(brokenLines), { mode: "auto" }).needed, true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test backend/tests/ai-pipeline-efficiency.test.js`
Expected: FAIL (`needsAiStructureParse` not exported).

- [ ] **Step 3: Implement `needsAiStructureParse`, RAG ∥ Phase 1 overlap, and Deep solver-proven skip**

- In `aiParser.js`: export `needsAiStructureParse(examText, roughParsed, { mode })`:
  - `mode === "always"` → `{ needed: true, reason: "forced" }`.
  - `mode === "off"` → `{ needed: false, reason: "disabled" }`.
  - `mode === "auto"`: return `needed: true` when ANY of:
    1. `!Array.isArray(roughParsed) || roughParsed.length === 0`,
    2. Mid-word PDF breaks detected in raw text (`/[a-zà-ỹ]\n[a-zà-ỹ]/u` appearing ≥ 2 times),
    3. Any MCQ candidate has missing options (`1..3` options instead of 4) or suspiciously huge merged block (> 2200 chars),
    4. Exam has non-question administrative roster lines or > 30% questions with empty/tiny content (< 12 chars).
  - Otherwise return `{ needed: false, reason: "clean_structure" }`.
- In `routes/checks.js` `createCheckWithAI`: call `needsAiStructureParse(b.exam_text, roughParsed)` before calling `parseExamWithAI` — saves 5–12s and 2k–6k tokens on clean `.docx`/text uploads while still fixing messy PDFs automatically!
- In `routes/checks.js` `runCheckPipelineLocked`:
  - Overlap RAG `retrieveMany` with Phase 1 `runRules` + Python `solveNumeric` via `Promise.all([ragPromise, phase1Promise])`, then attach `myCitations` to each `phase1Items` entry before writing Phase 1 findings.
  - In Deep mode (`checks.js:561`), when a question is in `skipFindingQids` due to deterministic Python solver `blocker` (`dap_an_sai`) AND `!it.myCitations?.length`, exclude it from `eligible` for 2-AI calls and mark `setAi.run(0, "khong_can_ai", it.q.id)` so we don't spend 2 LLM calls whose finding will be thrown away anyway.

- [ ] **Step 4: Run tests to verify PASS**

Run: `node --test backend/tests/ai-pipeline-efficiency.test.js backend/tests/core-security-audit2.test.js backend/tests/standard-deep-audit.test.js`
Expected: ALL PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/modules/parser/aiParser.js backend/src/routes/checks.js backend/tests/ai-pipeline-efficiency.test.js
git commit -m "perf(pipeline): overlap RAG with phase 1 and gate AI structure parser on messy inputs"
```

---

### Task 6: AI Telemetry, Env Validation & Config Documentation

**Files:**
- Modify: `backend/src/db/db.js:120-135` (additive migration columns on `ai_cost_log`)
- Modify: `backend/src/modules/quota/quota.js` (`recordCost` optional telemetry fields)
- Modify: `backend/src/routes/checks.js:760-825` (expose `usage.cacheHits`, `usage.batchCalls`, `usage.retries`, `usage.rateLimited`)
- Modify: `backend/src/config.js:82-127` (`validateEnv` for new numeric env vars)
- Modify: `backend/.env.example` (document optimal presets cleanly)
- Test: `backend/tests/ai-telemetry-config.test.js`

**Interfaces:**
- Produces:
  - `ai_cost_log` additive columns: `cache_hits INTEGER DEFAULT 0`, `retries INTEGER DEFAULT 0`, `rate_limited INTEGER DEFAULT 0`
  - `runCheck` response `usage`: `{ inputTokens, outputTokens, cachedInputTokens, latencyMs, calls, costUSD, cacheHits, batchCalls, retries, rateLimited }`
  - `validateEnv()` validates `LLM_RPM_LIMIT`, `DEEPSEEK_RPM_LIMIT`, `AI_BATCH_SIZE`, `LLM_STRONG_PRICE_IN`, `LLM_STRONG_PRICE_OUT` as non-negative numbers.

- [ ] **Step 1: Write failing tests in `backend/tests/ai-telemetry-config.test.js`**

```js
import test from "node:test";
import assert from "node:assert/strict";
import { validateEnv } from "../src/config.js";
import { db, initDb } from "../src/db/db.js";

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
    const ok = validateEnv();
    assert.equal(ok.filter((m) => /LLM_RPM_LIMIT|AI_BATCH_SIZE/.test(m)).length, 0);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
    Object.assign(process.env, keep);
  }
});

test("ai_cost_log has additive telemetry columns cache_hits, retries, rate_limited", () => {
  initDb();
  const cols = db.prepare("PRAGMA table_info(ai_cost_log)").all().map((c) => c.name);
  assert.ok(cols.includes("cache_hits"));
  assert.ok(cols.includes("retries"));
  assert.ok(cols.includes("rate_limited"));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test backend/tests/ai-telemetry-config.test.js`
Expected: FAIL (missing `validateEnv` checks & columns).

- [ ] **Step 3: Implement additive DB columns, `recordCost` telemetry, `validateEnv`, and `.env.example`**

- Add `addColumn("ai_cost_log", ...)` for `cache_hits`, `retries`, `rate_limited` in `db.js`.
- Accept optional `cacheHits = 0, retries = 0, rateLimited = 0` in `quota.js` `recordCost(...)`.
- Propagate `cacheHits`, `batchCalls`, `retries`, `rateLimited` into `usage` returned by `runCheckPipelineLocked` and logged in `recordCost`.
- Add `LLM_RPM_LIMIT`, `DEEPSEEK_RPM_LIMIT`, `AI_BATCH_SIZE`, `LLM_STRONG_PRICE_IN`, `LLM_STRONG_PRICE_OUT`, `LLM_STRONG_CACHE_HIT_PRICE_IN`, `GEMINI_SOLVE_THINKING_BUDGET`, `GEMINI_ARGUE_THINKING_BUDGET` to `config.js` `validateEnv()` and document recommended production/local values in `backend/.env.example`.

- [ ] **Step 4: Run tests to verify PASS**

Run: `node --test backend/tests/ai-telemetry-config.test.js backend/tests/quota.test.js`
Expected: ALL PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/db/db.js backend/src/modules/quota/quota.js backend/src/routes/checks.js backend/src/config.js backend/.env.example backend/tests/ai-telemetry-config.test.js
git commit -m "feat(ai): add AI telemetry columns, env validation, and optimization config docs"
```

---

### Task 7: End-to-End Offline Benchmark & Full Regression Verification

**Files:**
- Create: `backend/tests/ai-optimization-e2e.test.js`
- Modify: `backend/package.json` (register all 7 new test files in `npm test`)

**Interfaces:**
- Verifies end-to-end across `createCheckWithAI` → `runCheck` → `getResults` → `getReport` for both `standard` and `deep`.

- [ ] **Step 1: Write E2E verification test `backend/tests/ai-optimization-e2e.test.js`**

Cover 4 critical E2E invariants:
1. **20-question Standard exam:** `AI_BATCH_SIZE=6` uses ≤ 5 solver HTTP calls (vs 20 unbatched) and catches all wrong answers; 2nd run with `AI_CACHE_ENABLED=1` uses **0 HTTP calls** (`usage.cacheHits >= 20`).
2. **12-question Deep 2-model exam under simulated 429 bursts:** primary + secondary batch concurrently, transient HTTP `429` recovers cleanly via jittered retry (0 questions lost, `stopped === false`), total solver HTTP calls ≤ 6 (vs 24 unbatched).
3. **SGK 3-step `AGENTS.md` regression guard:** IoT `"qua Internet"` vs SGK Tin 10 tr.44 `"qua mạng"` is STILL caught with `severity: "review"`, `category: "thuat_ngu_khong_chuan_sgk"`, verbatim quote + `[Nguồn 1]` in BOTH batched Standard and batched Deep modes!
4. **Mixed GDPT 2018 (`mcq` + `true_false` + `short_answer` + `essay`) in batched Deep mode:** no cross-kind mixing inside batches, all 4 kinds resolved accurately.

- [ ] **Step 2: Register all new test files in `backend/package.json`**

Add `tests/ai-transport.test.js tests/ai-schemas-cache-prefix.test.js tests/ai-singleflight-embed-cache.test.js tests/ai-batch-solver.test.js tests/ai-pipeline-efficiency.test.js tests/ai-telemetry-config.test.js tests/ai-optimization-e2e.test.js` to `backend/package.json` `scripts.test`.

- [ ] **Step 3: Run full verification suite (Backend + Frontend + Build)**

Run:
```powershell
cd c:\Users\HP\Desktop\soide\backend; npm test
cd c:\Users\HP\Desktop\soide\frontend; npm test; npm run build
```
Expected: Backend 100% PASS, Frontend 100% PASS, Vite production build PASS with 0 warnings.

- [ ] **Step 4: Commit**

```bash
git add backend/tests/ai-optimization-e2e.test.js backend/package.json
git commit -m "test(ai): add end-to-end AI API optimization and SGK regression tests"
```

---

## Cấu hình `.env` khuyến nghị ngay sau khi triển khai

```env
# Bật cache kết quả AI & query embedding (tiết kiệm 30-80% khi quét lại hoặc câu trùng)
AI_CACHE_ENABLED=1
AI_CACHE_TTL_DAYS=30

# Batch giải mù (giảm 5x-6x số HTTP request, tránh đụng RPM)
AI_BATCH_SIZE=6
LLM_RPM_LIMIT=25

# Tắt thinking ẩn ở bước giải mù (giảm 50-80% output token + latency ở Gemini 2.5/3.x)
GEMINI_SOLVE_THINKING_BUDGET=0
GEMINI_ARGUE_THINKING_BUDGET=0

# Chỉ gọi AI parser khi đề thô có dấu hiệu vỡ cấu trúc PDF
AI_PARSER_MODE=auto

# Điền đúng đơn giá cho LLM_MODEL_STRONG (gemini-3.8-flash) để cost_usd chính xác
LLM_STRONG_PRICE_IN=0.375
LLM_STRONG_PRICE_OUT=1.875
```
