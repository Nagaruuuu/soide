// Adapter LLM thật (T16-adapter): gọi Gemini, validate JSON, retry có chính sách,
// trả usage thật. Test chạy OFFLINE hoàn toàn bằng cách inject `cfg.fetch` giả lập —
// không cần API key, không gọi mạng.
import test from "node:test";
import assert from "node:assert";
import {
  solveBlind, counterArgue, llmConfig,
  solverPrompt, arguePrompt, validateSolverJSON, validateFindingJSON,
  SYSTEM_SOLVER, SYSTEM_ARGUE,
} from "../src/modules/llm/provider.js";

const Q = {
  content: "Một vật rơi từ độ cao 20m, g=10m/s2 thì tốc độ khi chạm đất là bao nhiêu?",
  opt_a: "20 m/s", opt_b: "10 m/s", opt_c: "5 m/s", opt_d: "40 m/s",
  expected_answer: "A",
};

function fakeGemini(handler) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return handler(calls.length, url, init);
  };
  return { fetch, calls };
}

function okResponse(obj, usage = { promptTokenCount: 1200, candidatesTokenCount: 300 }) {
  return {
    status: 200, ok: true,
    json: async () => ({
      candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }],
      usageMetadata: usage,
    }),
  };
}

function cfgWith(fetch, extra = {}) {
  return {
    provider: "gemini", model: "gemini-2.5-flash-lite", apiKey: "test-key",
    hasKey: true, baseUrl: "https://example.test", timeoutMs: 5000,
    maxTokensSolve: 800, maxTokensArgue: 800, priceIn: 0.1, priceOut: 0.4,
    fetch, ...extra,
  };
}

// ---- prompt: SYSTEM phải TĨNH (prompt caching), động nằm ở user ----
test("adapter: system prompt tĩnh, câu hỏi + SGK nằm ở user", () => {
  const p1 = solverPrompt(Q);
  const p2 = solverPrompt({ ...Q, content: "câu khác hoàn toàn" });
  assert.equal(p1.system, p2.system, "system phải GIỐNG HỆT nhau giữa các câu -> cache được");
  assert.equal(p1.system, SYSTEM_SOLVER);
  assert.match(p1.user, /Một vật rơi từ độ cao/);
  assert.ok(!p1.system.includes("Một vật rơi"), "nội dung câu KHÔNG được lọt vào system");

  const withRefs = solverPrompt(Q, [{ content: "v = sqrt(2gh)", title: "SGK Lý 10", chapter: "Chương 4", page: 88, page_source: "real" }]);
  assert.match(withRefs.user, /<references>/, "citations phải vào user");
  assert.match(withRefs.user, /tr\.88/);
  assert.ok(!withRefs.system.includes("references"), "citations KHÔNG được lọt vào system");

  const a = arguePrompt(Q, "B");
  assert.equal(a.system, SYSTEM_ARGUE);
  assert.match(a.user, /Máy giải mù: B/);
});

// ---- validate JSON ----
test("adapter: JSON hỏng trả LLM_BAD_JSON + retryable (trước đây SyntaxError không retry)", () => {
  assert.throws(() => validateSolverJSON("không phải json"), (e) => e.code === "LLM_BAD_JSON" && e.retryable === true);
  assert.throws(() => validateFindingJSON("<<<hỏng>>>"), (e) => e.code === "LLM_BAD_JSON");
  // sai schema cũng phải là LLM_BAD_JSON để retry được
  assert.throws(() => validateSolverJSON({ answer: "Z", steps: "x", confidence: "cao" }), (e) => e.code === "LLM_BAD_JSON");
});
test("adapter: parse chịu được ```json fence và JSON lẫn chữ", () => {
  assert.equal(validateSolverJSON('```json\n{"answer":"b","steps":"s","confidence":"vừa"}\n```').answer, "B");
  assert.equal(validateSolverJSON('Kết quả: {"answer":"C","steps":"s","confidence":"cao"} hết').answer, "C");
});

// ---- gọi thật qua fetch giả lập ----
test("adapter: solveBlind trả đáp án + usage THẬT từ usageMetadata", async () => {
  const { fetch, calls } = fakeGemini(() => okResponse({ answer: "A", steps: "v=sqrt(2*10*20)=20", confidence: "cao" }));
  const out = await solveBlind(Q, null, null, cfgWith(fetch));
  assert.equal(out.status, undefined, "thành công thì KHÔNG có status");
  assert.equal(out.answer, "A");
  assert.equal(out.confidence, "cao");
  assert.equal(out.usage.inputTokens, 1200, "phải lấy token thật, không ước lượng");
  assert.equal(out.usage.outputTokens, 300);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /gemini-2\.5-flash-lite:generateContent/);
  assert.ok(!calls[0].url.includes("key="), "API key KHÔNG được nằm trong URL (lọt log)");
  assert.equal(calls[0].init.headers["x-goog-api-key"], "test-key", "key phải đi qua header");
  // phải yêu cầu JSON + system_instruction
  assert.equal(calls[0].body.generationConfig.response_mime_type, "application/json");
  assert.ok(calls[0].body.system_instruction, "phải gửi system_instruction riêng");
});

test("adapter: counterArgue trả finding + usage", async () => {
  const { fetch, calls } = fakeGemini(() => okResponse({
    category: "dap_an_nghi_ngo", evidence: "Tính lại thấy khác", suggested_answer: "B",
    fix_suggestion: "Đổi đáp án", severity: "review", confidence: "vừa",
  }));
  const out = await counterArgue(Q, "B", null, null, cfgWith(fetch));
  assert.equal(out.category, "dap_an_nghi_ngo");
  assert.equal(out.suggested_answer, "B");
  assert.equal(out.severity, "review");
  assert.equal(out.verification_method, "llm-suggest");
  assert.equal(out.usage.inputTokens, 1200);
  assert.equal(calls.length, 1);
});

// ---- retry có chính sách ----
test("adapter: JSON hỏng -> RETRY rồi mới fallback", async () => {
  const { fetch, calls } = fakeGemini((n) =>
    n === 1 ? okResponse("garbage") : okResponse({ answer: "A", steps: "s", confidence: "vừa" })
  );
  const out = await solveBlind(Q, null, null, cfgWith(fetch));
  assert.equal(calls.length, 2, "lần 1 JSON hỏng phải retry lần 2");
  assert.equal(out.answer, "A", "lần 2 thành công thì dùng kết quả");
});

test("adapter: 429 -> RATE_LIMITED và được retry", async () => {
  const { fetch, calls } = fakeGemini((n) =>
    n === 1
      ? { status: 429, ok: false, json: async () => ({ error: { message: "slow down" } }) }
      : okResponse({ answer: "D", steps: "s", confidence: "thấp" })
  );
  const out = await solveBlind(Q, null, null, cfgWith(fetch));
  assert.equal(calls.length, 2);
  assert.equal(out.answer, "D");
});

test("adapter: 400 -> KHÔNG retry (lỗi cấu hình, retry là phí thời gian)", async () => {
  const { fetch, calls } = fakeGemini(() => ({ status: 400, ok: false, json: async () => ({ error: { message: "bad prompt" } }) }));
  const out = await solveBlind(Q, null, null, cfgWith(fetch));
  assert.equal(calls.length, 1, "4xx phải fail ngay");
  assert.equal(out.status, "fallback");
  assert.equal(out.error_code, "LLM_API_ERROR");
});

test("adapter: 500 hết số lần retry -> fallback, KHÔNG làm sập pipeline", async () => {
  const { fetch, calls } = fakeGemini(() => ({ status: 500, ok: false, json: async () => ({}) }));
  const out = await solveBlind(Q, null, null, cfgWith(fetch));
  assert.equal(calls.length, 3, "1 lần đầu + 2 retry");
  assert.equal(out.status, "fallback");
  assert.equal(out.error_code, "LLM_API_ERROR");
  assert.equal(out.confidence, "thấp");
});

test("adapter: không có key -> no-key và KHÔNG gọi mạng", async () => {
  const { fetch, calls } = fakeGemini(() => okResponse({ answer: "A", steps: "s", confidence: "cao" }));
  const out = await solveBlind(Q, null, null, cfgWith(fetch, { hasKey: false, apiKey: "" }));
  assert.equal(out.status, "no-key");
  assert.equal(calls.length, 0, "không key thì không được gọi fetch");
});

test("adapter: timeout -> TIMEOUT, không để lỗi lọt ra ngoài", async () => {
  const fetch = async (_url, init) => new Promise((_, rej) => {
    init.signal?.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
  });
  const out = await solveBlind(Q, null, null, cfgWith(fetch, { timeoutMs: 30, maxTokensSolve: 800 }));
  assert.equal(out.status, "fallback");
  assert.equal(out.error_code, "TIMEOUT");
});

test("adapter: response rỗng -> LLM_BAD_JSON", async () => {
  const { fetch } = fakeGemini(() => ({ status: 200, ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: "  " }] } }] }) }));
  const out = await solveBlind(Q, null, null, cfgWith(fetch));
  assert.equal(out.status, "fallback");
  assert.equal(out.error_code, "LLM_BAD_JSON");
});

test("adapter: thiếu usageMetadata thì vẫn có số (fallback ước lượng)", async () => {
  const { fetch } = fakeGemini(() => ({
    status: 200, ok: true,
    json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ answer: "B", steps: "s", confidence: "vừa" }) }] } }] }),
  }));
  const out = await solveBlind(Q, null, null, cfgWith(fetch));
  assert.equal(out.answer, "B");
  assert.ok(out.usage.inputTokens > 0 && out.usage.outputTokens > 0);
});

test("adapter: không log nội dung câu hỏi ra lỗi (đề thi chứa dữ liệu GV)", async () => {
  const secret = "Học sinh Nguyễn Văn A đạt điểm 9";
  const q = { ...Q, content: secret };
  const { fetch } = fakeGemini(() => ({ status: 400, ok: false, json: async () => ({ error: { message: "bad" } }) }));
  const out = await solveBlind(q, null, null, cfgWith(fetch));
  assert.equal(out.status, "fallback");
  assert.ok(!JSON.stringify(out).includes("Nguyễn Văn A"), "lỗi không được chứa nội dung câu hỏi");
  assert.ok(!JSON.stringify(out).includes(secret));
});

test("adapter: llmConfig đọc env, model mặc định là flash-lite (bỏ model cũ)", () => {
  const c = llmConfig();
  assert.equal(c.model, "gemini-2.5-flash-lite");
  assert.equal(typeof c.priceIn, "number");
  assert.equal(typeof c.fetch, "function");
});