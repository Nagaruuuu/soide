// AIProvider: 1 LLM, 2 vai (Solver mù + Phản biện có điều kiện), validate JSON + retry.
//
// Ba nguyên tắc đã chốt trong plan (§15.1, §15.2, §18.1):
// 1. SYSTEM prompt TĨNH (không nhét câu hỏi vào system) để provider cache input —
//    cached input rẻ hơn ~90%, đây là khoản tiết kiệm lớn nhất.
// 2. Trả usage THẬT từ provider (không ước lượng theo độ dài chuỗi) để cost_usd
//    trong ai_cost_log là con số thật — T21 dùng nó để chốt giá.
// 3. Fail-soft: lỗi AI không được làm sập cả đợt, chỉ trả `status:"fallback"`
//    kèm mã lỗi để GV biết là "chưa thể kết luận" chứ không phải "đã kiểm".
import { aiError, estimateTokens, withTimeout } from "../aiReview/provider.js";
import { referencesBlock } from "../knowledge/attach.js";
import { buildQuestionCacheKey, getCachedAiResult, setCachedAiResult } from "./cache.js";

const SEV = ["blocker", "review", "hint", "ok"];
const CONF = ["thấp", "vừa", "cao"];
const VER = ["rule", "computed", "llm-suggest"];

export function llmConfig() {
  const provider = process.env.LLM_PROVIDER || "gemini";
  const isDeepSeek = String(provider).toLowerCase() === "deepseek";
  return {
    provider,
    model: process.env.LLM_MODEL || (isDeepSeek ? "deepseek-chat" : "gemini-2.5-flash-lite"),
    apiKey: process.env.LLM_API_KEY || "",
    hasKey: !!process.env.LLM_API_KEY,
    baseUrl: process.env.LLM_BASE_URL || (isDeepSeek ? "https://api.deepseek.com" : "https://generativelanguage.googleapis.com"),
    timeoutMs: Number(process.env.LLM_TIMEOUT_MS || 20000),
    maxTokensSolve: Number(process.env.LLM_SOLVE_MAX_OUTPUT_TOKENS || 800),
    maxTokensArgue: Number(process.env.LLM_MAX_OUTPUT_TOKENS || 800),
    // Chỉ điền giá thật thì costUSD mới khác 0 (xem .env.example + plan §15.2).
    priceIn: Number(process.env.LLM_PRICE_IN || 0), // USD / 1M input tokens
    priceOut: Number(process.env.LLM_PRICE_OUT || 0), // USD / 1M output tokens
    // Inject để test offline không cần mạng (mặc định fetch của Node).
    fetch: globalThis.fetch,
  };
}

// ---- SYSTEM prompt tĩnh ----
// Phần động (nội dung câu + phương án + trích dẫn SGK) LUÔN nằm ở `user`.
export const SYSTEM_SOLVER = [
  "Bạn là giáo viên ra đề, giải bài toán trắc nghiệm độc lập.",
  "QUY TẮC:",
  "- KHÔNG nhìn/tự đoán đáp án của giáo viên (nếu có, hãy bỏ qua nó).",
  "- Trả về DUY NHẤT một JSON hợp lệ, không thêm chữ ngoài JSON:",
  '  {"answer":"A|B|C|D","steps":"lời giải ngắn gọn","confidence":"thấp|vừa|cao","isQuestion":true}',
  "- isQuestion: true nếu nội dung thực sự là câu hỏi/bài tập có yêu cầu rõ ràng; false nếu chỉ là đoạn văn thiếu câu hỏi.",
  "- Nếu đề thiếu dữ kiện để giải: answer trùng nội dung câu hỏi, confidence \"thấp\",",
  '  steps ghi rõ "thiếu dữ kiện" — KHÔNG được bịa đáp án.',
].join("\n");

export const SYSTEM_SOLVER_ESSAY = [
  "Bạn là giáo viên ra đề, giải câu hỏi tự luận / thực hành độc lập.",
  "QUY TẮC:",
  "- KHÔNG nhìn/tự đoán đáp án của giáo viên (nếu có, hãy bỏ qua nó).",
  "- Trả về DUY NHẤT một JSON hợp lệ, không thêm chữ ngoài JSON:",
  '  {"answer":"tóm tắt kết quả hoặc hướng dẫn giải chính","steps":"các bước giải ngắn gọn","confidence":"thấp|vừa|cao","isQuestion":true}',
  "- isQuestion: true nếu nội dung thực sự là câu hỏi/bài tập tự luận có yêu cầu rõ ràng; false nếu chỉ là danh sách/bảng hành chính/đoạn văn thiếu yêu cầu.",
].join("\n");

export const SYSTEM_ARGUE = [
  "Bạn là chuyên gia thẩm định đề thi phổ thông theo Chương trình GDPT 2018. Nhiệm vụ: phản biện đáp án và thuật ngữ của giáo viên so với SGK.",
  "QUY TẮC:",
  "- Chỉ trả về DUY NHẤT một JSON hợp lệ, không thêm chữ ngoài JSON:",
  '  {"category":"...","evidence":"...","suggested_answer":"B",',
  '   "fix_suggestion":"...","severity":"blocker|review|hint|ok",',
  '   "confidence":"thấp|vừa|cao","isQuestion":true}',
  "- isQuestion: true nếu đề thực sự là câu hỏi/bài tập có yêu cầu rõ ràng; false nếu thiếu câu hỏi hoặc yêu cầu làm bài.",
  "- KIỂM TRA ĐỘ BÁM SÁT SGK: Nếu có danh sách <references> từ SGK:",
  "  + Hãy đối chiếu từng câu chữ, định nghĩa trong khung Ghi nhớ / Khái niệm của SGK với phương án đúng của giáo viên.",
  "  + Nếu phương án đúng dùng định nghĩa diễn giải tự do từ tài liệu bên ngoài hoặc đúng thực tế công nghệ nhưng thu hẹp/khác câu chữ chuẩn trong SGK: BẮT BUỘC trả về `severity: \"review\"`, `category: \"thuat_ngu_khong_chuan_sgk\"`, tách bạch 2 tầng nhận định (Tầng 1: Kiến thức công nghệ thực tế; Tầng 2: Chuẩn câu chữ SGK — nêu rõ 'Đúng về mặt công nghệ thực tế nhưng KHÔNG CHUẨN theo câu chữ SGK' nếu lệch), trích dẫn nguyên văn định nghĩa SGK và hướng dẫn sửa.",
  "  + CHỈ trả về `severity: \"ok\"`, `category: \"dap_an_dung\"` khi phương án đúng thực sự bám sát chuẩn xác câu chữ và nội dung trong SGK.",
  "- `evidence` phải nêu lý do cụ thể, dẫn đúng [Nguồn N] có trong danh sách <references>.",
  "- Không chắc thì để confidence \"thấp\" và severity \"review\". Tốt hơn là nói chưa chắc.",
].join("\n");

// T17: citations = trích dẫn SGK thật do RAG lấy. `refsBlock` cho phép bên gọi
// tự truyền hàm (để test) thay vì dùng referencesBlock mặc định.
function refsOf(citations, refsBlock) {
  if (typeof refsBlock === "function") {
    try { return refsBlock(citations) || ""; } catch { return ""; }
  }
  return referencesBlock(citations || []);
}

export function solverPrompt(q, citations = null, refsBlock = null, { isEssay = false } = {}) {
  const refs = refsOf(citations, refsBlock);
  const opts = isEssay
    ? ""
    : `\nA. ${q.opt_a}\nB. ${q.opt_b}\nC. ${q.opt_c}\nD. ${q.opt_d}`;
  return {
    system: isEssay ? SYSTEM_SOLVER_ESSAY : SYSTEM_SOLVER,
    user: `Đề: ${q.content}${opts}${refs ? `\n${refs}` : ""}`,
  };
}

export function arguePrompt(q, solverAns, citations = null, refsBlock = null) {
  const refs = refsOf(citations, refsBlock);
  const opts = [
    q.opt_a ? `A. ${q.opt_a}` : "",
    q.opt_b ? `B. ${q.opt_b}` : "",
    q.opt_c ? `C. ${q.opt_c}` : "",
    q.opt_d ? `D. ${q.opt_d}` : "",
  ].filter(Boolean).join("\n");
  const optionsText = opts ? `\n${opts}` : "";
  const teacherAns = q.expected_answer ? `Đáp án GV: ${q.expected_answer}` : "Đáp án GV: Chưa có";
  return {
    system: SYSTEM_ARGUE,
    user: `Đề: ${q.content}${optionsText}\n${teacherAns}\nMáy giải mù: ${solverAns}${refs ? `\n${refs}` : ""}`,
  };
}

// ---- Gọi Gemini hoặc DeepSeek thật ----
export async function callLLM({ system = "", user = "", maxTokens = 800, signal, cfg = llmConfig() } = {}) {
  if (!cfg.hasKey) {
    throw aiError("NO_KEY", "Chưa cấu hình LLM_API_KEY — chỉ dùng rules.", 400, false);
  }
  const doFetch = cfg.fetch || globalThis.fetch;
  if (typeof doFetch !== "function") {
    throw aiError("LLM_API_ERROR", "Môi trường không có fetch.", 500, false);
  }
  const started = Date.now();
  if (String(cfg.provider || "").toLowerCase() === "deepseek") {
    const base = String(cfg.baseUrl || "https://api.deepseek.com").replace(/\/$/, "");
    const url = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
    let res;
    try {
      res = await doFetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        signal,
        body: JSON.stringify({
          model: cfg.model || "deepseek-chat",
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          response_format: { type: "json_object" },
          temperature: 0.2,
          max_tokens: maxTokens,
          thinking: { type: "disabled" },
        }),
      });
      if (res.status === 429) {
        const ra = Number(res.headers?.get?.("retry-after") || 0);
        const e = aiError("RATE_LIMITED", "AI giới hạn tốc độ, thử lại sau.", 429, true);
        e.retryAfterMs = ra > 0 ? ra * 1000 : 0;
        throw e;
      }
      const data = await (typeof res.json === "function" ? res.json().catch(() => ({})) : Promise.resolve({}));
      if (!res.ok) {
        const msg = data?.error?.message;
        throw aiError("LLM_API_ERROR", `AI lỗi HTTP ${res.status}${msg ? `: ${String(msg).slice(0, 160)}` : ""}`, 502, res.status >= 500);
      }
      const text = String(data?.choices?.[0]?.message?.content || "");
      if (!text.trim()) throw aiError("LLM_BAD_JSON", "AI trả về nội dung rỗng.", 502, true);
      const u = data?.usage || {};
      return {
        text,
        inputTokens: u.prompt_tokens ?? estimateTokens(system + user),
        outputTokens: u.completion_tokens ?? estimateTokens(text),
        cachedInputTokens: u.prompt_cache_hit_tokens ?? 0,
        latencyMs: Date.now() - started,
      };
    } catch (e) {
      if (e?.code) throw e;
      if (e?.name === "AbortError") throw aiError("TIMEOUT", "AI quá thời gian.", 504, true);
      throw aiError("LLM_API_ERROR", "Không kết nối được dịch vụ DeepSeek.", 502, true);
    }
  }

  // Key nằm ở HEADER, không nhét vào URL: tránh lọt vào access log/proxy history.
  const url = `${String(cfg.baseUrl).replace(/\/$/, "")}/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent`;
  let res;
  try {
    res = await doFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": cfg.apiKey },
      signal,
      body: JSON.stringify({
        system_instruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: user }] }],
        generationConfig: {
          response_mime_type: "application/json",
          temperature: 0.2,
          maxOutputTokens: maxTokens,
        },
      }),
    });
    if (res.status === 429) throw aiError("RATE_LIMITED", "AI giới hạn tốc độ, thử lại sau.", 429, true);
    const data = await (typeof res.json === "function" ? res.json().catch(() => ({})) : Promise.resolve({}));
    if (!res.ok) {
      const msg = data?.error?.message;
      // 4xx = lỗi cấu hình/prompt -> không retry. 5xx = lỗi phía hãng -> retry.
      throw aiError("LLM_API_ERROR", `AI lỗi HTTP ${res.status}${msg ? `: ${String(msg).slice(0, 160)}` : ""}`, 502, res.status >= 500);
    }
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const text = parts.map((p) => p.text || "").join("");
    if (!text.trim()) throw aiError("LLM_BAD_JSON", "AI trả về nội dung rỗng.", 502, true);
    const u = data?.usageMetadata || {};
    return {
      text,
      inputTokens: u.promptTokenCount ?? estimateTokens(system + user),
      outputTokens: u.candidatesTokenCount ?? estimateTokens(text),
      cachedInputTokens: u.cachedContentTokenCount ?? 0,
      latencyMs: Date.now() - started,
    };
  } catch (e) {
    if (e?.code) throw e;
    // KHÔNG log nội dung câu hỏi (chỉ mã lỗi) — đề thi có thể chứa dữ liệu GV.
    if (e?.name === "AbortError") throw aiError("TIMEOUT", "AI quá thời gian.", 504, true);
    throw aiError("LLM_API_ERROR", "Không kết nối được dịch vụ AI.", 502, true);
  }
}

// Retry THEO CHÍNH SÁCH: chỉ lỗi đánh dấu retryable (TIMEOUT/RATE_LIMITED/5xx/BAD_JSON).
// Lỗi cấu hình (NO_KEY) hoặc 4xx fail ngay — retry 3 lần chỉ tốn thêm thời gian chờ.
async function withRetry(fn, tries = 2) {
  let last;
  for (let i = 0; i <= tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (!e?.retryable || i >= tries) throw e;
      if (e.code === "RATE_LIMITED") {
        const waitMs = Math.min(5000, e.retryAfterMs || (400 * (i + 1)));
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
  }
  throw last;
}

export async function solveBlind(question, citations = null, refsBlock = null, cfg = llmConfig(), { isEssay = false } = {}) {
  if (!cfg.hasKey) return { status: "no-key", confidence: "thấp", note: "Chưa cấu hình LLM_API_KEY — chỉ dùng rules." };
  const cacheKey = buildQuestionCacheKey({ mode: isEssay ? "solve-essay" : "solve", model: cfg.model, question, citations });
  const cached = getCachedAiResult(cacheKey);
  if (cached) return cached;
  try {
    const out = await withRetry(async () => {
      const p = solverPrompt(question, citations, refsBlock, { isEssay });
      const { signal, done } = withTimeout(cfg.timeoutMs);
      try {
        const r = await callLLM({ ...p, maxTokens: cfg.maxTokensSolve, signal, cfg });
        const validated = isEssay ? validateEssaySolverJSON(r.text) : validateSolverJSON(r.text);
        return {
          ...validated,
          usage: { inputTokens: r.inputTokens, outputTokens: r.outputTokens, latencyMs: r.latencyMs },
        };
      } finally {
        done();
      }
    });
    setCachedAiResult(cacheKey, { model: cfg.model, mode: isEssay ? "solve-essay" : "solve", result: out });
    return out;
  } catch (e) {
    return fallbackResult(e, "chưa thể kết luận — cần GV quyết");
  }
}

export async function counterArgue(question, solverAns, citations = null, refsBlock = null, cfg = llmConfig()) {
  if (!cfg.hasKey) return { status: "no-key", confidence: "thấp", note: "Chưa cấu hình LLM_API_KEY." };
  const cacheKey = buildQuestionCacheKey({ mode: "argue", model: cfg.model, question, solverAns, citations });
  const cached = getCachedAiResult(cacheKey);
  if (cached) return cached;
  try {
    const out = await withRetry(async () => {
      const p = arguePrompt(question, solverAns, citations, refsBlock);
      const { signal, done } = withTimeout(cfg.timeoutMs);
      try {
        const r = await callLLM({ ...p, maxTokens: cfg.maxTokensArgue, signal, cfg });
        const finding = validateFindingJSON(r.text);
        const sa = String(finding.suggested_answer || "").trim().toUpperCase();
        const validLetter = /^[A-D]$/.test(sa) ? sa : (/^[A-D]$/i.test(solverAns) ? solverAns.toUpperCase() : (question.expected_answer || ""));
        return {
          ...finding,
          suggested_answer: validLetter,
          usage: { inputTokens: r.inputTokens, outputTokens: r.outputTokens, latencyMs: r.latencyMs },
        };
      } finally {
        done();
      }
    });
    setCachedAiResult(cacheKey, { model: cfg.model, mode: "argue", result: out });
    return out;
  } catch (e) {
    return fallbackResult(e, "chưa thể kết luận — cần GV quyết");
  }
}

function fallbackResult(e, note) {
  return {
    status: "fallback",
    confidence: "thấp",
    note,
    error_code: e?.code || "LLM_BAD_JSON",
    retryable: !!e?.retryable,
  };
}

// ---- Validate JSON ----
// Parse phải BỌC LỖI: nếu model trả text rác thì JSON.parse ném SyntaxError KHÔNG có
// `code`, và withRetry chỉ retry khi code === "LLM_BAD_JSON" -> trước đây JSON hỏng
// không được retry (lỗi đã sửa).
export function parseJsonLoose(text) {
  let s = String(text ?? "").trim();
  const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) s = fence[1];
  try {
    return JSON.parse(s);
  } catch {
    // Thử cắt từ `{` đầu đến `}` cuối (model hay thêm giải thích quanh JSON).
    const a = s.indexOf("{");
    const b = s.lastIndexOf("}");
    if (a >= 0 && b > a) {
      try { return JSON.parse(s.slice(a, b + 1)); } catch { /* đi tiếp */ }
    }
    throw aiError("LLM_BAD_JSON", "LLM trả về không phải JSON.", 502, true);
  }
}

export function validateSolverJSON(o) {
  const obj = parseJsonLoose(o);
  if (!obj || !["A", "B", "C", "D"].includes(String(obj.answer || "").toUpperCase()) || typeof obj.steps !== "string" || !CONF.includes(obj.confidence)) {
    throw aiError("LLM_BAD_JSON", "LLM trả JSON sai schema.", 502, true);
  }
  return {
    answer: String(obj.answer).toUpperCase(),
    steps: obj.steps,
    confidence: obj.confidence,
    ...(typeof obj.isQuestion === "boolean" ? { isQuestion: obj.isQuestion } : {}),
  };
}

export function validateEssaySolverJSON(o) {
  const obj = parseJsonLoose(o);
  if (!obj || typeof obj.answer !== "string" || typeof obj.steps !== "string" || !CONF.includes(obj.confidence)) {
    throw aiError("LLM_BAD_JSON", "LLM trả JSON sai schema.", 502, true);
  }
  return {
    answer: obj.answer.trim().slice(0, 400),
    steps: obj.steps,
    confidence: obj.confidence,
    ...(typeof obj.isQuestion === "boolean" ? { isQuestion: obj.isQuestion } : {}),
  };
}

export function validateFindingJSON(o) {
  const obj = parseJsonLoose(o);
  const ok = obj && typeof obj.category === "string" && typeof obj.evidence === "string"
    && SEV.includes(obj.severity) && CONF.includes(obj.confidence)
    && (obj.verification_method === undefined || VER.includes(obj.verification_method));
  if (!ok) throw aiError("LLM_BAD_JSON", "LLM trả JSON sai schema.", 502, true);
  return {
    ...obj,
    verification_method: obj.verification_method || "llm-suggest",
    ...(typeof obj.isQuestion === "boolean" ? { isQuestion: obj.isQuestion } : {}),
  };
}