// AIProvider: 1 LLM, 2 vai (Solver mù + Phản biện có điều kiện), validate JSON + retry.
//
// Ba nguyên tắc đã chốt trong plan (§15.1, §15.2, §18.1):
// 1. SYSTEM prompt TĨNH (không nhét câu hỏi vào system) để provider cache input —
//    cached input rẻ hơn ~90%, đây là khoản tiết kiệm lớn nhất.
// 2. Trả usage THẬT từ provider (không ước lượng theo độ dài chuỗi) để cost_usd
//    trong ai_cost_log là con số thật — T21 dùng nó để chốt giá.
// 3. Fail-soft: lỗi AI không được làm sập cả đợt, chỉ trả `status:"fallback"`
//    kèm mã lỗi để GV biết là "chưa thể kết luận" chứ không phải "đã kiểm".
import { aiError, withTimeout } from "../aiReview/provider.js";
import { referencesBlock } from "../knowledge/attach.js";
import { buildQuestionCacheKey, getCachedAiResult, setCachedAiResult, hashPromptTemplate, withInflightDedup, inflightKeyFor } from "./cache.js";
import { normLetter, normalizeTrueFalseAnswer } from "../util/answerMatch.js";
import { requestProviderJSON, fullJitterBackoff, getProviderPacer } from "./transport.js";
import { assertBlind } from "../independentSolver/prompt.js";
import {
  SCHEMA_SOLVER_MCQ,
  SCHEMA_SOLVER_TRUE_FALSE,
  SCHEMA_SOLVER_ESSAY,
  SCHEMA_ARGUE,
  SCHEMA_BATCH_SOLVER_MCQ,
  SCHEMA_BATCH_SOLVER_TRUE_FALSE,
  SCHEMA_BATCH_SOLVER_ESSAY,
} from "./schemas.js";
import { getAiBatchSize, partitionIntoBatches, parseBatchItems, splitUsageProportionally, computeBatchMaxTokens } from "./batchSolver.js";
import { mapLimit } from "../util/mapLimit.js";

const SEV = ["blocker", "review", "hint", "ok"];
const CONF = ["thấp", "vừa", "cao"];
const VER = ["rule", "computed", "llm-suggest"];

export function llmConfig() {
  const provider = process.env.LLM_PROVIDER || "gemini";
  const isDeepSeek = String(provider).toLowerCase() === "deepseek";
  return {
    provider,
    model: process.env.LLM_MODEL || (isDeepSeek ? "deepseek-flash" : "gemini-2.5-flash-lite"),
    apiKey: process.env.LLM_API_KEY || "",
    hasKey: !!process.env.LLM_API_KEY,
    baseUrl: process.env.LLM_BASE_URL || (isDeepSeek ? "https://api.deepseek.com" : "https://generativelanguage.googleapis.com"),
    timeoutMs: Number(process.env.LLM_TIMEOUT_MS || 20000),
    maxTokensSolve: Number(process.env.LLM_SOLVE_MAX_OUTPUT_TOKENS || 800),
    maxTokensArgue: Number(process.env.LLM_MAX_OUTPUT_TOKENS || 800),
    // Chỉ điền giá thật thì costUSD mới khác 0 (xem .env.example + plan §15.2).
    priceIn: Number(process.env.LLM_PRICE_IN || 0), // USD / 1M input tokens
    priceOut: Number(process.env.LLM_PRICE_OUT || 0), // USD / 1M output tokens
    cacheHitPriceIn: process.env.LLM_CACHE_HIT_PRICE_IN != null && String(process.env.LLM_CACHE_HIT_PRICE_IN).trim() !== ""
      ? Number(process.env.LLM_CACHE_HIT_PRICE_IN)
      : null,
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
  "- Nếu có trích dẫn SGK đính kèm: ưu tiên tuyệt đối nguyên văn định nghĩa, từ hạn định và vế điều kiện trong SGK hơn kiến thức bên ngoài.",
  "- Trả về DUY NHẤT một JSON hợp lệ, không thêm chữ ngoài JSON:",
  '  {"answer":"A|B|C|D","steps":"lời giải ngắn gọn","confidence":"thấp|vừa|cao","isQuestion":true}',
  "- isQuestion: true nếu nội dung thực sự là câu hỏi/bài tập có yêu cầu rõ ràng; false nếu chỉ là đoạn văn thiếu câu hỏi.",
  '- Nếu đề thiếu dữ kiện để giải: đặt answer là "" (chuỗi rỗng), confidence "thấp",',
  '  steps ghi rõ "thiếu dữ kiện" — KHÔNG được bịa đáp án.',
].join("\n");

export const SYSTEM_SOLVER_ESSAY = [
  "Bạn là giáo viên ra đề, giải câu hỏi tự luận / trả lời ngắn độc lập.",
  "QUY TẮC:",
  "- KHÔNG nhìn/tự đoán đáp án của giáo viên (nếu có, hãy bỏ qua nó).",
  "- Nếu có trích dẫn SGK đính kèm: ưu tiên tuyệt đối nguyên văn định nghĩa và từ khóa trong SGK.",
  "- Trả về DUY NHẤT một JSON hợp lệ, không thêm chữ ngoài JSON:",
  '  {"answer":"kết quả cuối cùng ngắn gọn (với trả lời ngắn chỉ ghi giá trị/số) hoặc tóm tắt hướng dẫn giải chính","steps":"các bước giải ngắn gọn","confidence":"thấp|vừa|cao","isQuestion":true}',
  "- isQuestion: true nếu nội dung thực sự là câu hỏi/bài tập có yêu cầu rõ ràng; false nếu chỉ là danh sách/bảng hành chính/đoạn văn thiếu yêu cầu.",
].join("\n");

export const SYSTEM_SOLVER_TRUE_FALSE = [
  "Bạn là giáo viên ra đề, giải câu hỏi trắc nghiệm Đúng/Sai gồm 4 ý (a, b, c, d) độc lập.",
  "QUY TẮC:",
  "- KHÔNG nhìn/tự đoán đáp án của giáo viên (nếu có, hãy bỏ qua nó).",
  "- Nếu có trích dẫn SGK đính kèm: ưu tiên tuyệt đối nguyên văn định nghĩa, từ hạn định và vế điều kiện trong SGK.",
  "- Đánh giá Đúng (Đ) hoặc Sai (S) cho từng ý a, b, c, d theo đúng thứ tự.",
  "- Trả về DUY NHẤT một JSON hợp lệ, không thêm chữ ngoài JSON:",
  '  {"answer":"Đ, S, Đ, S","steps":"giải thích ngắn gọn cho từng ý a, b, c, d","confidence":"thấp|vừa|cao","isQuestion":true}',
  "- isQuestion: true nếu nội dung thực sự là câu hỏi/bài tập có yêu cầu rõ ràng; false nếu chỉ là đoạn văn thiếu câu hỏi.",
  '- Nếu đề thiếu dữ kiện để giải: đặt answer là "" (chuỗi rỗng), confidence "thấp", steps ghi rõ "thiếu dữ kiện" — KHÔNG được bịa đáp án.',
].join("\n");

export const SYSTEM_ARGUE = [
  "Bạn là chuyên gia thẩm định đề thi phổ thông theo Chương trình GDPT 2018. Nhiệm vụ: phản biện đáp án và thuật ngữ của giáo viên so với SGK.",
  "QUY TẮC:",
  "- Chỉ trả về DUY NHẤT một JSON hợp lệ, không thêm chữ ngoài JSON:",
  '  {"category":"...","evidence":"...","suggested_answer":"B",',
  '   "fix_suggestion":"...","severity":"blocker|review|hint|ok",',
  '   "confidence":"thấp|vừa|cao","isQuestion":true}',
  "- isQuestion: true nếu đề thực sự là câu hỏi/bài tập có yêu cầu rõ ràng; false nếu thiếu câu hỏi hoặc yêu cầu làm bài.",
  "- QUY TRÌNH 3 BƯỚC BẮT BUỘC KHI CÓ <references> TỪ SGK:",
  "  1. Ground Truth First (Trích nguyên văn trước, phân tích sau): Trích nguyên văn định nghĩa/nội dung trong <references> (kèm Tên tài liệu/bài, Số trang và [Nguồn N]). Tuyệt đối không phán đoán theo trí nhớ đại thể.",
  "  2. Soi vi mô từng từ khóa (Granular Keyword Diff — đủ 3 điểm): Đặt câu hỏi/đáp án cạnh nguyên văn SGK để đối chiếu: (a) từ hạn định ('qua mạng' vs 'qua Internet', 'tất cả' vs 'một số', 'tự động' vs 'thủ công'), (b) vế điều kiện then chốt có bị cắt xén không (vd 'không nhất thiết có sự tương tác trực tiếp của con người'), (c) bẫy kiến thức / câu hỏi thảo luận hay lưu ý đặc biệt trong SGK.",
  "  3. Tách bạch 2 tầng nhận định (Dual-Layer Verdict): Trong `evidence` bắt buộc tách rõ Tầng 1 (Kiến thức công nghệ / thực tế quốc tế) và Tầng 2 (Chuẩn thi cử & câu chữ SGK hiện hành).",
  "  + Nếu đúng thực tế công nghệ nhưng thu hẹp, cắt xén hoặc lệch câu chữ SGK: BẮT BUỘC trả `severity: \"review\"`, `category: \"thuat_ngu_khong_chuan_sgk\"`, nêu rõ 'Đúng về mặt công nghệ thực tế nhưng KHÔNG CHUẨN theo câu chữ SGK', trích nguyên văn SGK và hướng dẫn sửa.",
  "  + Nếu đáp án sai kiến thức so với SGK: trả `severity: \"review\"`, `category: \"sai_kien_thuc\"` (hoặc `dap_an_khong_chuan_sgk`).",
  "  + CHỈ trả `severity: \"ok\"`, `category: \"dap_an_dung\"` khi phương án đúng khớp chính xác cả từ khóa lẫn ngữ cảnh sư phạm SGK.",
  "- `evidence` phải nêu lý do cụ thể, dẫn đúng [Nguồn N] có trong danh sách <references>.",
  "- Không chắc thì để confidence \"thấp\" và severity \"review\". Tốt hơn là nói chưa chắc.",
].join("\n");

const SOLVER_HASH = hashPromptTemplate(SYSTEM_SOLVER);
const SOLVER_ESSAY_HASH = hashPromptTemplate(SYSTEM_SOLVER_ESSAY);
const SOLVER_TF_HASH = hashPromptTemplate(SYSTEM_SOLVER_TRUE_FALSE);
const ARGUE_HASH = hashPromptTemplate(SYSTEM_ARGUE);

// T17: citations = trích dẫn SGK thật do RAG lấy. `refsBlock` cho phép bên gọi
// tự truyền hàm (để test) thay vì dùng referencesBlock mặc định.
function refsOf(citations, refsBlock) {
  if (typeof refsBlock === "function") {
    try { return refsBlock(citations) || ""; } catch { return ""; }
  }
  return referencesBlock(citations || []);
}

export function solverPrompt(q, citations = null, refsBlock = null, { isEssay = false, questionKind = "" } = {}) {
  const refs = refsOf(citations, refsBlock);
  const kind = questionKind || (isEssay ? "essay" : "mcq");
  if (kind === "true_false") {
    const opts = `\na) ${q.opt_a || ""}\nb) ${q.opt_b || ""}\nc) ${q.opt_c || ""}\nd) ${q.opt_d || ""}`;
    return {
      system: SYSTEM_SOLVER_TRUE_FALSE,
      user: `Đề (Trắc nghiệm Đúng/Sai 4 ý): ${q.content}${opts}${refs ? `\n${refs}` : ""}`,
    };
  }
  const freeForm = isEssay || kind === "essay" || kind === "short_answer";
  const opts = freeForm
    ? ""
    : `\nA. ${q.opt_a}\nB. ${q.opt_b}\nC. ${q.opt_c}\nD. ${q.opt_d}${q.opt_e ? `\nE. ${q.opt_e}` : ""}${q.opt_f ? `\nF. ${q.opt_f}` : ""}`;
  return {
    system: freeForm ? SYSTEM_SOLVER_ESSAY : SYSTEM_SOLVER,
    user: `Đề${kind === "short_answer" ? " (Trả lời ngắn)" : ""}: ${q.content}${opts}${refs ? `\n${refs}` : ""}`,
  };
}

export function arguePrompt(q, solverAns, citations = null, refsBlock = null) {
  const refs = refsOf(citations, refsBlock);
  const opts = [
    q.opt_a ? `A. ${q.opt_a}` : "",
    q.opt_b ? `B. ${q.opt_b}` : "",
    q.opt_c ? `C. ${q.opt_c}` : "",
    q.opt_d ? `D. ${q.opt_d}` : "",
    q.opt_e ? `E. ${q.opt_e}` : "",
    q.opt_f ? `F. ${q.opt_f}` : "",
  ].filter(Boolean).join("\n");
  const optionsText = opts ? `\n${opts}` : "";
  const teacherAns = q.expected_answer ? `Đáp án GV: ${q.expected_answer}` : "Đáp án GV: Chưa có";
  return {
    system: SYSTEM_ARGUE,
    user: `Đề: ${q.content}${optionsText}\n${teacherAns}\nMáy giải mù: ${solverAns}${refs ? `\n${refs}` : ""}`,
  };
}

// ---- Gọi Gemini hoặc DeepSeek thật qua lớp transport thống nhất ----
export async function callLLM({ system = "", user = "", maxTokens = 800, signal, cfg = llmConfig(), responseSchema = null, thinkingBudget = undefined, thinkingLevel = undefined } = {}) {
  if (!cfg.hasKey) {
    throw aiError("NO_KEY", "Chưa cấu hình LLM_API_KEY — chỉ dùng rules.", 400, false);
  }
  const envThink = process.env.GEMINI_SOLVE_THINKING_BUDGET;
  const effThinkingBudget = thinkingBudget !== undefined
    ? thinkingBudget
    : (envThink != null && envThink !== "" ? envThink : undefined);
  return requestProviderJSON({
    provider: cfg.provider,
    model: cfg.model,
    apiKey: cfg.apiKey,
    baseUrl: cfg.baseUrl,
    system,
    user,
    maxTokens,
    temperature: 0.2,
    timeoutMs: cfg.timeoutMs,
    signal,
    fetch: cfg.fetch,
    responseSchema,
    thinkingBudget: effThinkingBudget,
    thinkingLevel,
    deepseekThinking: String(process.env.DEEPSEEK_THINKING || "disabled").toLowerCase(),
    maxRetries: Number(cfg.maxRetries ?? 0),
  });
}

function emptyUsage() {
  return { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, latencyMs: 0, calls: 0, retries: 0, rateLimited: 0 };
}

function addUsage(acc, r = {}) {
  acc.inputTokens += r.inputTokens || 0;
  acc.outputTokens += r.outputTokens || 0;
  acc.cachedInputTokens += r.cachedInputTokens || 0;
  acc.latencyMs += r.latencyMs || 0;
  acc.calls += r.calls ?? 1;
  acc.retries = (acc.retries || 0) + (r.retries || 0);
  acc.rateLimited = (acc.rateLimited || 0) + (r.rateLimited || 0);
}

function mergeUsage(base = {}, extra = null) {
  if (!extra) return base;
  return {
    inputTokens: (base.inputTokens || 0) + (extra.inputTokens || 0),
    outputTokens: (base.outputTokens || 0) + (extra.outputTokens || 0),
    cachedInputTokens: (base.cachedInputTokens || 0) + (extra.cachedInputTokens || 0),
    latencyMs: (base.latencyMs || 0) + (extra.latencyMs || 0),
    calls: (base.calls || 0) + (extra.calls || 0),
    batchCalls: (base.batchCalls || 0) + (extra.batchCalls || 0),
    retries: (base.retries || 0) + (extra.retries || 0),
    rateLimited: (base.rateLimited || 0) + (extra.rateLimited || 0),
    ...(base.cacheHit && !(extra.calls > 0) ? { cacheHit: true } : {}),
  };
}

// Retry THEO CHÍNH SÁCH: chỉ lỗi đánh dấu retryable (TIMEOUT/RATE_LIMITED/5xx/BAD_JSON).
// Lỗi cấu hình (NO_KEY) hoặc 4xx fail ngay — retry 3 lần chỉ tốn thêm thời gian chờ.
// Cộng dồn usage xuyên suốt các lần retry để không bị mất dấu chi phí đã tiêu.
async function withRetry(fn, tries = 2, usageAcc = emptyUsage(), provider = "gemini") {
  let last;
  for (let i = 0; i <= tries; i++) {
    try {
      return await fn(usageAcc);
    } catch (e) {
      last = e;
      if (e?.calls) usageAcc.calls += e.calls;
      if (e?.retries) usageAcc.retries = (usageAcc.retries || 0) + e.retries;
      if (e?.rateLimited) {
        usageAcc.rateLimited = (usageAcc.rateLimited || 0) + e.rateLimited;
      } else if (e?.code === "RATE_LIMITED") {
        usageAcc.rateLimited = (usageAcc.rateLimited || 0) + 1;
      }
      if (!e?.retryable || i >= tries) {
        if (usageAcc.calls > 0 || usageAcc.retries > 0 || usageAcc.rateLimited > 0) {
          e._spentUsage = { ...usageAcc };
        }
        throw e;
      }
      usageAcc.retries = (usageAcc.retries || 0) + 1;
      if (e.code === "RATE_LIMITED") {
        const waitMs = Math.min(8000, e.retryAfterMs || fullJitterBackoff(i, 400, 5000));
        getProviderPacer(provider).cooldown(waitMs);
        await new Promise((r) => setTimeout(r, waitMs));
      } else if (e.code === "LLM_API_ERROR") {
        await new Promise((r) => setTimeout(r, fullJitterBackoff(i, 200, 2000)));
      }
    }
  }
  if (last && (usageAcc.calls > 0 || usageAcc.retries > 0 || usageAcc.rateLimited > 0)) {
    last._spentUsage = { ...usageAcc };
  }
  throw last;
}

export async function solveBlind(question, citations = null, refsBlock = null, cfg = llmConfig(), { isEssay = false, questionKind = "" } = {}) {
  if (!cfg.hasKey) return { status: "no-key", confidence: "thấp", note: "Chưa cấu hình LLM_API_KEY — chỉ dùng rules." };
  const kind = questionKind || (isEssay ? "essay" : (question?.question_kind || "mcq"));
  const isTrueFalse = kind === "true_false";
  const isFreeForm = isEssay || kind === "essay" || kind === "short_answer";
  const promptHash = isTrueFalse ? SOLVER_TF_HASH : (isFreeForm ? SOLVER_ESSAY_HASH : SOLVER_HASH);
  const cacheMode = isTrueFalse ? "solve-tf" : (isFreeForm ? (kind === "short_answer" ? "solve-short" : "solve-essay") : "solve");
  const cacheKey = buildQuestionCacheKey({
    mode: cacheMode,
    provider: cfg.provider,
    model: cfg.model,
    promptHash,
    question,
    citations,
  });
  const cached = getCachedAiResult(cacheKey);
  if (cached) return cached;
  return withInflightDedup(inflightKeyFor(cacheKey, { fetchFn: cfg.fetch, baseUrl: cfg.baseUrl }), async () => {
    const cachedAgain = getCachedAiResult(cacheKey);
    if (cachedAgain) return cachedAgain;
    const usageAcc = emptyUsage();
    try {
      const out = await withRetry(async (acc) => {
        const p = solverPrompt(question, citations, refsBlock, { isEssay: isFreeForm, questionKind: kind });
        const { signal, done } = withTimeout(cfg.timeoutMs);
        try {
          const responseSchema = isTrueFalse
            ? SCHEMA_SOLVER_TRUE_FALSE
            : (isFreeForm ? SCHEMA_SOLVER_ESSAY : SCHEMA_SOLVER_MCQ);
          const thinkEnv = process.env.GEMINI_SOLVE_THINKING_BUDGET;
          const thinkingBudget = thinkEnv != null && thinkEnv !== "" ? thinkEnv : 0;
          const r = await callLLM({ ...p, maxTokens: cfg.maxTokensSolve, signal, cfg, responseSchema, thinkingBudget });
          addUsage(acc, r);
          const validated = isTrueFalse
            ? validateTrueFalseSolverJSON(r.text)
            : (isFreeForm ? validateEssaySolverJSON(r.text) : validateSolverJSON(r.text));
          return {
            ...validated,
            usage: { ...acc },
          };
        } finally {
          done();
        }
      }, 2, usageAcc, cfg.provider);
    setCachedAiResult(cacheKey, { model: cfg.model, mode: cacheMode, result: out });
    return out;
  } catch (e) {
    return fallbackResult(e, "chưa thể kết luận — cần GV quyết");
  }
  });
}

function buildBatchSolverSystem(kind) {
  const base = kind === "true_false"
    ? SYSTEM_SOLVER_TRUE_FALSE
    : (kind === "essay" || kind === "short_answer" ? SYSTEM_SOLVER_ESSAY : SYSTEM_SOLVER);
  return [
    base,
    'CHẾ ĐỘ NHIỀU CÂU: Bạn nhận nhiều câu hỏi có trường `id` riêng. Giải ĐỘC LẬP từng câu và trả về DUY NHẤT JSON dạng {"items":[{"id":"<đúng id đầu vào>","answer":"...","steps":"...","confidence":"thấp|vừa|cao","isQuestion":true}, ...]} đủ mọi id.',
  ].join("\n");
}

// Giải mù theo batch (5-8 câu cùng loại / 1 HTTP call):
// - Chạy rào chắn mù `assertBlind` riêng từng câu + toàn payload batch (chặn riêng câu rò, không hỏng batch).
// - Tra cứu ai_question_cache từng câu trước (dùng chung cache key với solveBlind lẻ).
// - Câu nào bị thiếu/lỗi schema trong batch tự động fallback sang solveBlind lẻ; dừng fan-out khi 429 RATE_LIMITED.
export async function solveBlindBatch(items = [], cfg = llmConfig(), { concurrency = Number(process.env.LLM_CONCURRENCY || 4) } = {}) {
  const outMap = new Map();
  if (!items.length) return outMap;
  if (!cfg.hasKey) {
    for (let idx = 0; idx < items.length; idx++) {
      const it = items[idx];
      const id = String(it?.q?.id ?? it?.q?._num ?? it?.q?.ord ?? `q_${idx}`);
      outMap.set(id, { status: "no-key", confidence: "thấp", note: "Chưa cấu hình LLM_API_KEY — chỉ dùng rules." });
    }
    return outMap;
  }

  const misses = [];
  for (let idx = 0; idx < items.length; idx++) {
    const it = items[idx];
    const q = it.q;
    const id = String(q?.id ?? q?._num ?? q?.ord ?? `q_${idx}`);
    const kind = it.questionKind || (q?.question_kind || "mcq");
    const isTrueFalse = kind === "true_false";
    const isFreeForm = kind === "essay" || kind === "short_answer";
    const promptHash = isTrueFalse ? SOLVER_TF_HASH : (isFreeForm ? SOLVER_ESSAY_HASH : SOLVER_HASH);
    const cacheMode = isTrueFalse ? "solve-tf" : (isFreeForm ? (kind === "short_answer" ? "solve-short" : "solve-essay") : "solve");

    // Rào chắn mù từng câu trước khi gom batch: loại riêng câu rò rỉ đáp án/lời giải mà không làm hỏng câu anh em.
    const itemPrompt = solverPrompt(q, it.citations || null, it.refsBlock || null, { isEssay: isFreeForm, questionKind: kind });
    const qVisibleText = [
      q?.content, q?.opt_a, q?.opt_b, q?.opt_c, q?.opt_d, q?.opt_e, q?.opt_f,
      ...(Array.isArray(it.citations) ? it.citations.map((c) => c?.content) : []),
    ].filter(Boolean).join("\n");
    const secretsToGuard = [q?.expected_answer, q?.explanation]
      .filter((s) => s && !qVisibleText.includes(String(s).trim()));
    const cleanPayload = JSON.stringify({
      content: String(q?.content ?? ""),
      opt_a: String(q?.opt_a ?? ""),
      opt_b: String(q?.opt_b ?? ""),
      opt_c: String(q?.opt_c ?? ""),
      opt_d: String(q?.opt_d ?? ""),
    });
    const leaks = assertBlind(cleanPayload, secretsToGuard, itemPrompt.user);
    if (leaks.length) {
      outMap.set(id, {
        status: "fallback",
        confidence: "thấp",
        note: "Chặn giải để chống lộ đáp án.",
        error_code: "BLIND_LEAK",
        retryable: false,
        usage: emptyUsage(),
      });
      continue;
    }

    const cacheKey = buildQuestionCacheKey({
      mode: cacheMode,
      provider: cfg.provider,
      model: cfg.model,
      promptHash,
      question: q,
      citations: it.citations || null,
    });
    const cached = getCachedAiResult(cacheKey);
    if (cached) {
      outMap.set(id, cached);
    } else {
      misses.push({
        ...it,
        id,
        questionKind: kind,
        isTrueFalse,
        isFreeForm,
        cacheMode,
        cacheKey,
        promptUser: itemPrompt.user,
        visibleText: qVisibleText,
        secretsToGuard,
      });
    }
  }
  if (!misses.length) return outMap;

  const batchSize = getAiBatchSize(cfg);
  if (batchSize <= 1) {
    await mapLimit(misses, concurrency, async (it) => {
      const r = await solveBlind(it.q, it.citations || null, it.refsBlock || null, cfg, {
        isEssay: it.isFreeForm,
        questionKind: it.questionKind,
      });
      outMap.set(it.id, r);
    });
    return outMap;
  }

  const batches = partitionIntoBatches(misses, { batchSize, maxPromptChars: 10000 });
  const fallbackList = [];

  await mapLimit(batches, concurrency, async (batch) => {
    if (batch.length === 1) {
      const it = batch[0];
      const r = await solveBlind(it.q, it.citations || null, it.refsBlock || null, cfg, {
        isEssay: it.isFreeForm,
        questionKind: it.questionKind,
      });
      outMap.set(it.id, r);
      return;
    }

    const kind = batch[0].questionKind;
    const isTrueFalse = kind === "true_false";
    const isFreeForm = kind === "essay" || kind === "short_answer";
    const system = buildBatchSolverSystem(kind);
    const userBlocks = batch.map((it) => `=== [id: ${it.id}] ===\n${it.promptUser}`);
    const user = `DANH SÁCH CÂU HỎI (${batch.length} câu, trả đủ từng id):\n\n${userBlocks.join("\n\n")}`;

    // Rào chắn mù mức batch: kiểm tra payload tổng hợp trước khi gửi mạng.
    const combinedVisible = batch.map((it) => it.visibleText).join("\n");
    const batchSecrets = batch
      .flatMap((it) => it.secretsToGuard || [])
      .filter((s) => s && !combinedVisible.includes(String(s).trim()));
    if (batchSecrets.length && assertBlind("", batchSecrets, user).length > 0) {
      for (const it of batch) fallbackList.push(it);
      return;
    }

    const responseSchema = isTrueFalse
      ? SCHEMA_BATCH_SOLVER_TRUE_FALSE
      : (isFreeForm ? SCHEMA_BATCH_SOLVER_ESSAY : SCHEMA_BATCH_SOLVER_MCQ);
    const thinkEnv = process.env.GEMINI_SOLVE_THINKING_BUDGET;
    const thinkingBudget = thinkEnv != null && thinkEnv !== "" ? thinkEnv : 0;
    const maxTokens = computeBatchMaxTokens({
      baseMaxTokens: cfg.maxTokensSolve || 800,
      count: batch.length,
      kind,
      thinkingBudget,
    });

    const usageAcc = emptyUsage();
    try {
      const rawMap = await withRetry(async (acc) => {
        const { signal, done } = withTimeout(Math.max(cfg.timeoutMs || 20000, 30000));
        try {
          const r = await callLLM({ system, user, maxTokens, signal, cfg, responseSchema, thinkingBudget });
          addUsage(acc, r);
          const parsedMap = parseBatchItems(r.text, batch.map((it) => it.id));
          if (parsedMap.size === 0) {
            throw aiError("LLM_BAD_JSON", "Batch trả về 0 câu hợp lệ.", 502, true);
          }
          return parsedMap;
        } finally {
          done();
        }
      }, 1, usageAcc, cfg.provider);

      const resolved = [];
      const batchMissed = [];
      for (const it of batch) {
        const raw = rawMap.get(it.id);
        if (!raw) {
          batchMissed.push(it);
          continue;
        }
        try {
          const validated = it.isTrueFalse
            ? validateTrueFalseSolverJSON(raw)
            : (it.isFreeForm ? validateEssaySolverJSON(raw) : validateSolverJSON(raw));
          resolved.push({ it, validated });
        } catch {
          batchMissed.push(it);
        }
      }
      if (resolved.length > 0) {
        const shares = splitUsageProportionally(usageAcc, resolved.length);
        resolved.forEach(({ it, validated }, idx) => {
          const full = { ...validated, usage: shares[idx] };
          setCachedAiResult(it.cacheKey, { model: cfg.model, mode: it.cacheMode, result: full });
          outMap.set(it.id, full);
        });
        for (const it of batchMissed) fallbackList.push(it);
      } else if (batchMissed.length > 0) {
        // Không bỏ rơi token/calls đã tiêu của batch khi mọi item đều lệch schema
        batchMissed.forEach((it, idx) => {
          fallbackList.push(idx === 0 ? { ...it, priorUsage: { ...usageAcc } } : it);
        });
      }
    } catch (e) {
      const spent = e?._spentUsage ? { ...e._spentUsage } : { ...usageAcc };
      if (e?.code === "RATE_LIMITED") {
        // Dừng ngay khi 429: tuyệt đối không fan-out ra N lệnh solveBlind lẻ gây bão 429
        const shares = splitUsageProportionally(spent, batch.length);
        batch.forEach((it, idx) => {
          outMap.set(it.id, fallbackResult(e, "chưa thể kết luận — cần GV quyết", shares[idx]));
        });
      } else {
        batch.forEach((it, idx) => {
          fallbackList.push(idx === 0 ? { ...it, priorUsage: spent } : it);
        });
      }
    }
  });

  if (fallbackList.length > 0) {
    await mapLimit(fallbackList, concurrency, async (it) => {
      const r = await solveBlind(it.q, it.citations || null, it.refsBlock || null, cfg, {
        isEssay: it.isFreeForm,
        questionKind: it.questionKind,
      });
      if (it.priorUsage && (it.priorUsage.calls > 0 || it.priorUsage.inputTokens > 0 || it.priorUsage.retries > 0 || it.priorUsage.rateLimited > 0)) {
        outMap.set(it.id, { ...r, usage: mergeUsage(r?.usage || emptyUsage(), it.priorUsage) });
      } else {
        outMap.set(it.id, r);
      }
    });
  }

  return outMap;
}

export async function counterArgue(question, solverAns, citations = null, refsBlock = null, cfg = llmConfig()) {
  if (!cfg.hasKey) return { status: "no-key", confidence: "thấp", note: "Chưa cấu hình LLM_API_KEY." };
  const cacheKey = buildQuestionCacheKey({
    mode: "argue",
    provider: cfg.provider,
    model: cfg.model,
    promptHash: ARGUE_HASH,
    question,
    solverAns,
    citations,
  });
  const cached = getCachedAiResult(cacheKey);
  if (cached) return cached;
  return withInflightDedup(inflightKeyFor(cacheKey, { fetchFn: cfg.fetch, baseUrl: cfg.baseUrl }), async () => {
    const cachedAgain = getCachedAiResult(cacheKey);
    if (cachedAgain) return cachedAgain;
    const usageAcc = emptyUsage();
    const hasOpts = [question?.opt_a, question?.opt_b, question?.opt_c, question?.opt_d, question?.opt_e, question?.opt_f]
      .some((o) => String(o ?? "").trim() !== "");
    try {
      const out = await withRetry(async (acc) => {
        const p = arguePrompt(question, solverAns, citations, refsBlock);
        const { signal, done } = withTimeout(cfg.timeoutMs);
        try {
          const thinkEnv = process.env.GEMINI_ARGUE_THINKING_BUDGET;
          const thinkingBudget = thinkEnv != null && thinkEnv !== "" ? thinkEnv : 0;
          const r = await callLLM({ ...p, maxTokens: cfg.maxTokensArgue, signal, cfg, responseSchema: SCHEMA_ARGUE, thinkingBudget });
          addUsage(acc, r);
          const finding = validateFindingJSON(r.text);
          const rawSa = finding.suggested_answer == null ? "" : String(finding.suggested_answer).trim();
          let suggestedAnswer = "";
          if (rawSa !== "") {
            if (question?.question_kind === "true_false") {
              suggestedAnswer = normalizeTrueFalseAnswer(rawSa) || rawSa.slice(0, 400);
            } else if (hasOpts) {
              suggestedAnswer = normLetter(rawSa) || "";
            } else {
              suggestedAnswer = rawSa.slice(0, 400);
            }
          }
          return {
            ...finding,
            suggested_answer: suggestedAnswer,
            usage: { ...acc },
          };
        } finally {
          done();
        }
      }, 2, usageAcc, cfg.provider);
      setCachedAiResult(cacheKey, { model: cfg.model, mode: "argue", result: out });
      return out;
    } catch (e) {
      return fallbackResult(e, "chưa thể kết luận — cần GV quyết");
    }
  });
}

function fallbackResult(e, note, usageOverride = null) {
  const usage = usageOverride ?? e?._spentUsage ?? null;
  return {
    status: "fallback",
    confidence: "thấp",
    note,
    error_code: e?.code || "LLM_BAD_JSON",
    retryable: !!e?.retryable,
    ...(usage ? { usage } : {}),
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
  const obj = (o && typeof o === "object" && !Array.isArray(o)) ? o : parseJsonLoose(o);
  if (!obj || typeof obj !== "object" || Array.isArray(obj) || typeof obj.steps !== "string" || !CONF.includes(obj.confidence)) {
    throw aiError("LLM_BAD_JSON", "LLM trả JSON sai schema.", 502, true);
  }
  const rawAns = obj.answer === null || obj.answer === undefined ? "" : String(obj.answer).trim();
  const upper = rawAns.toUpperCase();
  const isEmptyOrNone = rawAns === "" || upper === "NONE";
  if (isEmptyOrNone) {
    if (obj.confidence !== "thấp") {
      throw aiError("LLM_BAD_JSON", "LLM trả JSON sai schema.", 502, true);
    }
    return {
      answer: "",
      steps: obj.steps,
      confidence: obj.confidence,
      ...(typeof obj.isQuestion === "boolean" ? { isQuestion: obj.isQuestion } : {}),
    };
  }
  if (!["A", "B", "C", "D"].includes(upper)) {
    throw aiError("LLM_BAD_JSON", "LLM trả JSON sai schema.", 502, true);
  }
  return {
    answer: upper,
    steps: obj.steps,
    confidence: obj.confidence,
    ...(typeof obj.isQuestion === "boolean" ? { isQuestion: obj.isQuestion } : {}),
  };
}

export function validateTrueFalseSolverJSON(o) {
  const obj = (o && typeof o === "object" && !Array.isArray(o)) ? o : parseJsonLoose(o);
  if (!obj || typeof obj !== "object" || Array.isArray(obj) || typeof obj.steps !== "string" || !CONF.includes(obj.confidence)) {
    throw aiError("LLM_BAD_JSON", "LLM trả JSON sai schema.", 502, true);
  }
  const rawAns = obj.answer === null || obj.answer === undefined ? "" : String(obj.answer).trim();
  const isEmptyOrNone = rawAns === "" || rawAns.toUpperCase() === "NONE";
  if (isEmptyOrNone) {
    if (obj.confidence !== "thấp") {
      throw aiError("LLM_BAD_JSON", "LLM trả JSON sai schema.", 502, true);
    }
    return {
      answer: "",
      steps: obj.steps,
      confidence: obj.confidence,
      ...(typeof obj.isQuestion === "boolean" ? { isQuestion: obj.isQuestion } : {}),
    };
  }
  const normTf = normalizeTrueFalseAnswer(rawAns);
  if (!normTf) {
    throw aiError("LLM_BAD_JSON", "LLM trả JSON sai schema Đúng/Sai.", 502, true);
  }
  return {
    answer: normTf,
    steps: obj.steps,
    confidence: obj.confidence,
    ...(typeof obj.isQuestion === "boolean" ? { isQuestion: obj.isQuestion } : {}),
  };
}

export function validateEssaySolverJSON(o) {
  const obj = (o && typeof o === "object" && !Array.isArray(o)) ? o : parseJsonLoose(o);
  if (!obj || typeof obj !== "object" || Array.isArray(obj) || typeof obj.answer !== "string" || typeof obj.steps !== "string" || !CONF.includes(obj.confidence)) {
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
  const obj = (o && typeof o === "object" && !Array.isArray(o)) ? o : parseJsonLoose(o);
  const ok = obj && typeof obj === "object" && !Array.isArray(obj)
    && typeof obj.category === "string" && typeof obj.evidence === "string"
    && SEV.includes(obj.severity) && CONF.includes(obj.confidence)
    && (obj.verification_method === undefined || VER.includes(obj.verification_method));
  if (!ok) throw aiError("LLM_BAD_JSON", "LLM trả JSON sai schema.", 502, true);
  return {
    ...obj,
    verification_method: obj.verification_method || "llm-suggest",
    ...(typeof obj.isQuestion === "boolean" ? { isQuestion: obj.isQuestion } : {}),
  };
}
