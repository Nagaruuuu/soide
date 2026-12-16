// Trọng tài CHỈ chạy khi 2 solver mù bất đồng hoặc cùng lệch đáp án GV (hoặc kiểm tra khớp câu chữ SGK khi có citations).
// Đây không phải solver mù: trọng tài được thấy đáp án GV để giải thích xung đột.
// Đổi lại, nó chỉ được trả 1 trong 3 kết luận và bắt buộc dẫn nguồn nếu có.
import { estimateTokens, withTimeout } from "../aiReview/provider.js";
import { referencesBlock } from "../knowledge/attach.js";
import { buildQuestionCacheKey, getCachedAiResult, setCachedAiResult, hashPromptTemplate, withInflightDedup, inflightKeyFor } from "../llm/cache.js";
import { SCHEMA_ADJUDICATOR } from "../llm/schemas.js";

export const ADJUDICATOR_SYSTEM = [
  "Bạn là trọng tài thẩm định đề thi phổ thông. Bạn nhận 2 lời giải độc lập, đáp án GV và trích dẫn SGK (nếu có).",
  "NHIỆM VỤ: xác định bên nào đáng tin hơn theo quy trình 3 bước, TUYỆT ĐỐI không bịa.",
  "QUY TẮC:",
  "- Chỉ trả DUY NHẤT JSON hợp lệ, không thêm chữ ngoài JSON:",
  '  {"verdict":"teacher_correct|alternative_correct|inconclusive","suggested_answer":"A|B|C|D|Đ, S, Đ, S|giá trị ngắn|","evidence_vi":"lý do cụ thể, trích nguyên văn SGK và dẫn [Nguồn N] nếu có","citation":"[Nguồn N] hoặc rỗng"}',
  "- QUY TRÌNH 3 BƯỚC KHI CÓ <references> TỪ SGK:",
  "  1. Ground Truth First: Trích nguyên văn định nghĩa/nội dung từ <references> (kèm tên bài, số trang, [Nguồn N]) trước khi phân tích; không phán đoán theo trí nhớ đại thể.",
  "  2. Soi vi mô từng từ khóa: So sánh từ hạn định ('qua mạng' vs 'qua Internet', 'tất cả' vs 'một số', 'tự động' vs 'thủ công'), vế điều kiện bản chất có bị cắt xén không, và bẫy kiến thức / câu hỏi thảo luận trong SGK.",
  "  3. Tách bạch 2 tầng nhận định: Nêu rõ Tầng 1 (Kiến thức công nghệ / thực tế quốc tế) và Tầng 2 (Chuẩn thi cử & câu chữ SGK hiện hành). Nếu đáp án GV đúng công nghệ thực tế nhưng thu hẹp/cắt xén/lệch câu chữ SGK, bắt buộc ghi rõ 'Đúng về mặt công nghệ thực tế nhưng KHÔNG CHUẨN theo câu chữ SGK', chọn verdict='alternative_correct' và dẫn nguồn [Nguồn N].",
  "- Nếu không đủ căn cứ hoặc 2 bên đều có lý: verdict=inconclusive, suggested_answer rỗng.",
  "- Không tạo điểm confidence, không kết luận thay GV.",
].join("\n");

function parseJsonLoose(text) {
  let s = String(text ?? "").trim();
  const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) s = fence[1];
  let obj = null;
  try {
    obj = JSON.parse(s);
  } catch {
    const a = s.indexOf("{");
    const b = s.lastIndexOf("}");
    if (a >= 0 && b > a) {
      try { obj = JSON.parse(s.slice(a, b + 1)); } catch { obj = null; }
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj) || typeof obj.verdict !== "string") {
    throw new Error("ADJUDICATOR_BAD_JSON");
  }
  return obj;
}

function normSuggested(v, { isEssay = false } = {}) {
  const raw = String(v ?? "").trim();
  if (!raw) return "";
  if (isEssay) return raw.slice(0, 300);
  const m = raw.match(/^([A-F])(?![\p{L}\d])(?:\s*[).:\-–]|$)/iu);
  return m ? m[1].toUpperCase() : raw.slice(0, 300);
}

export function adjudicatorPrompt({ question, primary, secondary, expectedAnswer, citations = [] }) {
  const opts = [
    question?.opt_a ? `A. ${question.opt_a}` : "",
    question?.opt_b ? `B. ${question.opt_b}` : "",
    question?.opt_c ? `C. ${question.opt_c}` : "",
    question?.opt_d ? `D. ${question.opt_d}` : "",
    question?.opt_e ? `E. ${question.opt_e}` : "",
    question?.opt_f ? `F. ${question.opt_f}` : "",
  ].filter(Boolean).join("\n");
  const fmt = (s, name) => {
    if (!s) return `${name}: không có kết quả`;
    if (s.status === "solved" && s.answer != null) {
      return `${name}: chọn ${s.answer}. Lập luận: ${String(s.reasoningSummary || "").slice(0, 500)}`;
    }
    return `${name}: không kết luận (${s.status || "không rõ"}). Lập luận: ${String(s.reasoningSummary || "").slice(0, 300)}`;
  };
  const refs = referencesBlock(citations);
  return {
    system: ADJUDICATOR_SYSTEM,
    user: [
      `Đề: ${question?.content || ""}`,
      opts,
      `Đáp án GV: ${expectedAnswer || "Chưa có"}`,
      fmt(primary, "Model 1"),
      fmt(secondary, "Model 2"),
      refs,
    ].filter(Boolean).join("\n"),
  };
}

async function callAttempt(provider, system, user, cfg) {
  const thinkEnv = process.env.GEMINI_ARGUE_THINKING_BUDGET;
  const thinkingBudget = thinkEnv != null && thinkEnv !== "" ? thinkEnv : 0;
  const maxRetries = Number(cfg?.maxRetries ?? process.env.AI_HTTP_MAX_RETRIES ?? 2);
  const timeoutMs = cfg?.timeoutMs || 30000;
  if (provider?.managesPerAttemptTimeout) {
    return provider.completeJSON({
      system,
      user,
      maxTokens: cfg?.maxOutputTokens || 500,
      timeoutMs,
      responseSchema: SCHEMA_ADJUDICATOR,
      thinkingBudget,
      maxRetries,
    });
  }
  const { signal, done } = withTimeout(timeoutMs);
  try {
    return await provider.completeJSON({
      system,
      user,
      maxTokens: cfg?.maxOutputTokens || 500,
      signal,
      responseSchema: SCHEMA_ADJUDICATOR,
      thinkingBudget,
      maxRetries,
    });
  } finally {
    done();
  }
}

export async function adjudicate({ question, primary, secondary, expectedAnswer, citations = [], provider, cfg, isEssay = false } = {}) {
  if (!provider) return { verdict: "inconclusive", evidence_vi: "Chưa cấu hình model trọng tài.", usage: null, error_code: "NO_KEY" };
  const cacheModel = cfg?.model || provider?.name || "";
  const cacheKey = buildQuestionCacheKey({
    mode: "argue",
    provider: `adj:${cfg?.provider || provider?.name || ""}`,
    model: cacheModel,
    promptHash: hashPromptTemplate(ADJUDICATOR_SYSTEM),
    question: { ...(question || {}), expected_answer: expectedAnswer ?? question?.expected_answer ?? "" },
    solverAns: `${primary?.answer ?? ""}|${secondary?.answer ?? ""}`,
    citations,
  });
  const cached = getCachedAiResult(cacheKey);
  if (cached) return cached;
  return withInflightDedup(inflightKeyFor(cacheKey, { provider, baseUrl: cfg?.baseUrl }), async () => {
    const cachedAgain = getCachedAiResult(cacheKey);
    if (cachedAgain) return cachedAgain;
    const prompt = adjudicatorPrompt({ question, primary, secondary, expectedAnswer, citations });
    const callUsage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, latencyMs: 0, calls: 0, retries: 0, rateLimited: 0 };
    const addU = (r) => {
      callUsage.inputTokens += r?.inputTokens || estimateTokens(prompt.system + prompt.user);
      callUsage.outputTokens += r?.outputTokens || 0;
      callUsage.cachedInputTokens += r?.cachedInputTokens || 0;
      callUsage.latencyMs += r?.latencyMs || 0;
      callUsage.calls += r?.calls ?? 1;
      callUsage.retries += r?.retries || 0;
      callUsage.rateLimited += r?.rateLimited || 0;
    };
    try {
      let r = await callAttempt(provider, prompt.system, prompt.user, cfg);
      addU(r);
      let obj;
      try {
        obj = parseJsonLoose(r.text);
      } catch {
        // Fresh timeout cho lượt retry
        r = await callAttempt(
          provider,
          prompt.system,
          prompt.user + "\nCHỈ trả JSON hợp lệ, không thêm chữ ngoài JSON.",
          cfg
        );
        addU(r);
        obj = parseJsonLoose(r.text);
      }
      const verdict = ["teacher_correct", "alternative_correct", "inconclusive"].includes(obj?.verdict)
        ? obj.verdict
        : "inconclusive";
      const resultObj = {
        verdict,
        evidence_vi: String(obj?.evidence_vi || "").slice(0, 1800),
        citation: String(obj?.citation || "").slice(0, 120),
        suggested_answer: verdict === "alternative_correct" ? normSuggested(obj?.suggested_answer, { isEssay }) : "",
        usage: callUsage,
      };
      setCachedAiResult(cacheKey, { model: cacheModel, mode: "adjudicate", result: resultObj });
      return resultObj;
    } catch (e) {
      if (e?.calls) callUsage.calls += e.calls;
      if (e?.retries) callUsage.retries += e.retries;
      if (e?.rateLimited) callUsage.rateLimited += e.rateLimited;
      else if (e?.code === "RATE_LIMITED") callUsage.rateLimited += 1;
      return {
        verdict: "inconclusive",
        evidence_vi: "Trọng tài không đưa ra được kết luận.",
        suggested_answer: "",
        usage: (callUsage.calls > 0 || callUsage.retries > 0 || callUsage.rateLimited > 0) ? callUsage : null,
        error_code: e?.code || (e?.message === "ADJUDICATOR_BAD_JSON" ? "ADJUDICATOR_BAD_JSON" : "ADJUDICATOR_ERROR"),
      };
    }
  });
}
