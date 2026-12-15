// Trọng tài CHỈ chạy khi 2 solver mù bất đồng hoặc cùng lệch đáp án GV.
// Đây không phải solver mù: trọng tài được thấy đáp án GV để giải thích xung đột.
// Đổi lại, nó chỉ được trả 1 trong 3 kết luận và bắt buộc dẫn nguồn nếu có.
import { estimateTokens, withTimeout } from "../aiReview/provider.js";
import { referencesBlock } from "../knowledge/attach.js";

export const ADJUDICATOR_SYSTEM = [
  "Bạn là trọng tài thẩm định đề thi phổ thông. Bạn nhận 2 lời giải độc lập, đáp án GV và trích dẫn SGK (nếu có).",
  "NHIỆM VỤ: xác định bên nào đáng tin hơn, nhưng TUYỆT ĐỐI không bịa.",
  "QUY TẮC:",
  "- Chỉ trả DUY NHẤT JSON hợp lệ, không thêm chữ ngoài JSON:",
  '  {"verdict":"teacher_correct|alternative_correct|inconclusive","suggested_answer":"A|B|C|D|","evidence_vi":"lý do ngắn, dẫn [Nguồn N] nếu có","citation":"[Nguồn N] hoặc rỗng"}',
  "- Nếu trích dẫn SGK mâu thuẫn với đáp án GV (hoặc đúng công nghệ thực tế nhưng lệch câu chữ SGK): giải thích rõ 2 tầng (Tầng 1: Kiến thức thực tế; Tầng 2: Chuẩn câu chữ SGK — nêu 'Đúng về mặt công nghệ thực tế nhưng KHÔNG CHUẨN theo câu chữ SGK' nếu lệch), verdict tối đa là alternative_correct và evidence phải dẫn nguồn.",
  "- Nếu không đủ căn cứ hoặc 2 bên đều có lý: verdict=inconclusive, suggested_answer rỗng.",
  "- Không tạo điểm confidence, không kết luận thay GV.",
].join("\n");

function parseJsonLoose(text) {
  let s = String(text ?? "").trim();
  const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) s = fence[1];
  try {
    return JSON.parse(s);
  } catch {
    const a = s.indexOf("{");
    const b = s.lastIndexOf("}");
    if (a >= 0 && b > a) return JSON.parse(s.slice(a, b + 1));
    throw new Error("ADJUDICATOR_BAD_JSON");
  }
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

export async function adjudicate({ question, primary, secondary, expectedAnswer, citations = [], provider, cfg, isEssay = false } = {}) {
  if (!provider) return { verdict: "inconclusive", evidence_vi: "Chưa cấu hình model trọng tài.", usage: null, error_code: "NO_KEY" };
  const prompt = adjudicatorPrompt({ question, primary, secondary, expectedAnswer, citations });
  const { signal, done } = withTimeout(cfg?.timeoutMs || 30000);
  const callUsage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, latencyMs: 0, calls: 0 };
  const addU = (r) => {
    callUsage.inputTokens += r?.inputTokens || estimateTokens(prompt.system + prompt.user);
    callUsage.outputTokens += r?.outputTokens || 0;
    callUsage.cachedInputTokens += r?.cachedInputTokens || 0;
    callUsage.latencyMs += r?.latencyMs || 0;
    callUsage.calls += 1;
  };
  try {
    let r = await provider.completeJSON({
      system: prompt.system,
      user: prompt.user,
      maxTokens: cfg?.maxOutputTokens || 500,
      signal,
    });
    addU(r);
    let obj;
    try {
      obj = parseJsonLoose(r.text);
    } catch {
      r = await provider.completeJSON({
        system: prompt.system,
        user: prompt.user + "\nCHỈ trả JSON hợp lệ, không thêm chữ ngoài JSON.",
        maxTokens: cfg?.maxOutputTokens || 500,
        signal,
      });
      addU(r);
      obj = parseJsonLoose(r.text);
    }
    const verdict = ["teacher_correct", "alternative_correct", "inconclusive"].includes(obj?.verdict)
      ? obj.verdict
      : "inconclusive";
    return {
      verdict,
      evidence_vi: String(obj?.evidence_vi || "").slice(0, 900),
      citation: String(obj?.citation || "").slice(0, 120),
      suggested_answer: verdict === "alternative_correct" ? normSuggested(obj?.suggested_answer, { isEssay }) : "",
      usage: callUsage,
    };
  } catch (e) {
    return {
      verdict: "inconclusive",
      evidence_vi: "Trọng tài không đưa ra được kết luận.",
      suggested_answer: "",
      usage: callUsage.calls > 0 ? callUsage : null,
      error_code: e?.code || (e?.message === "ADJUDICATOR_BAD_JSON" ? "ADJUDICATOR_BAD_JSON" : "ADJUDICATOR_ERROR"),
    };
  } finally {
    done();
  }
}
