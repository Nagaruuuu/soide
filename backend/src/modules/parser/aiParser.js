// Phân tích cấu trúc đề bằng AI cho Chế độ Chuyên sâu:
// - Tách đúng các câu hỏi thực sự (không tách nhầm mục con / bảng biểu / văn bản mẫu bên trong đề).
// - Nối lại các từ/dòng bị pdf-parse ngắt sai, đồng thời giữ nguyên cấu trúc xuống dòng & thụt lề (- / o).
import { llmConfig, callLLM, parseJsonLoose } from "../llm/provider.js";
import { detectQuestionKind } from "./parser.js";

const VALID_QUESTION_KINDS = new Set(["mcq", "true_false", "short_answer", "essay"]);

const SYSTEM_PARSE = [
  "Bạn là chuyên gia phân tích cấu trúc đề thi tiếng Việt.",
  "NHIỆM VỤ: Từ văn bản đề thi thô (có thể trích xuất từ PDF/Word bị ngắt dòng lỗi), hãy tách ĐÚNG danh sách các câu hỏi/bài tập.",
  "QUY TẮC BẮT BUỘC:",
  "- Chỉ tách các câu hỏi/bài tập chính thức (vd: Câu 1, Câu 2, Bài 1, Bài 2, hoặc 1.1, 1.2, 1.3...).",
  "- Nếu đề có các câu hỏi đánh số dạng 1.1, 1.2, 1.3... kèm phương án A/B/C/D thì MỖI mục 1.1, 1.2, 1.3... là MỘT câu hỏi riêng biệt, phải tách đầy đủ từng câu!",
  "- KHÔNG tách nhầm các mục con (1., 2., 3., a., b.) hoặc văn bản mẫu/bảng danh sách nằm BÊN TRONG đề bài (vd: GIẤY TRIỆU TẬP, danh sách cán bộ, bảng điểm...) thành câu hỏi riêng — phải giữ nguyên chúng trong trường `content` của câu hỏi chứa nó.",
  "- Bỏ phần tiêu đề chung của đề/phần thi ở đầu nếu không thuộc câu hỏi (vd: 'PHẦN I: SOẠN THẢO VĂN BẢN MS WORD (30 điểm)'), nhưng giữ lại tên/yêu cầu câu hỏi.",
  "- Nối lại các từ/câu bị PDF ngắt dòng sai (vd: 'Phầ\\nn' -> 'Phần', 'N\\nguyễn' -> 'Nguyễn', '“\\nĐẠI HỌC”' -> '“ĐẠI HỌC”', 'Dãn dòng\\ndưới' -> 'Dãn dòng dưới').",
  "- GIỮ NGUYÊN xuống dòng giữa các ý khác nhau và giữ thụt lề cấu trúc (vd: dòng ý chính bắt đầu bằng '- ...', ý con thụt 2 khoảng trắng '  o ...').",
  "- GIỮ NGUYÊN toàn bộ ký hiệu toán học/vật lý/hóa học trong đề (vd: \\frac{...}{...}, \\vec{...}, ^{...}, _{...}, sqrt(...), °, Ω, π, ≤, ≥), tuyệt đối không làm mất hay sửa công thức.",
  "- Nếu cuối đề có bảng đáp án (vd: 'ĐÁP ÁN: 1A 2B...'), hãy gắn đáp án tương ứng vào trường `expected_answer` của từng câu và KHÔNG tách bảng đáp án thành câu hỏi mới.",
  "- Nếu câu là trắc nghiệm có A/B/C/D: tách vào opt_a, opt_b, opt_c, opt_d và expected_answer (nếu có). Nếu là tự luận/thực hành/trả lời ngắn: để opt_a..d rỗng.",
  '- Trả về DUY NHẤT JSON hợp lệ: {"questions":[{"content":"...","opt_a":"","opt_b":"","opt_c":"","opt_d":"","expected_answer":"","explanation":"","question_kind":"mcq|true_false|short_answer|essay"}]}',
].join("\n");

// Đánh giá xem đề thô có thực sự cần gọi AI phân tích lại cấu trúc hay không.
// Tránh tốn 5-12s + 2k-6k token ở chế độ Deep khi regex parser đã tách sạch đẹp.
export function needsAiStructureParse(examText, roughParsed, { mode = process.env.AI_PARSER_MODE || "auto" } = {}) {
  const m = String(mode || "auto").trim().toLowerCase();
  if (m === "off" || m === "0" || m === "false") return { needed: false, reason: "disabled" };
  if (m === "always" || m === "1" || m === "true") return { needed: true, reason: "forced" };

  const text = String(examText || "").replace(/\r\n?/g, "\n").normalize("NFC");
  if (!Array.isArray(roughParsed) || roughParsed.length === 0) {
    return { needed: true, reason: "empty_parse" };
  }
  if (Array.isArray(roughParsed.warnings) && roughParsed.warnings.length > 0) {
    return { needed: true, reason: "parser_warnings" };
  }

  // 1. Dấu hiệu PDF ngắt dòng giữa từ tiếng Việt (vd "Phầ\nn", "thiế\nt", "Chuộ\nt")
  const midWordBreaks = (text.match(/[a-zà-ỹđ]\n[a-zà-ỹđ]/gu) || []).length;
  if (midWordBreaks >= 2) {
    return { needed: true, reason: "broken_pdf_wraps" };
  }

  // 2. Câu trắc nghiệm bị thiếu phương án (1..3 phương án), phương án bị dính vào content, hoặc khối gộp quá dài (>2200 ký tự)
  let tinyContentCount = 0;
  for (const q of roughParsed) {
    const content = String(q?.content || "").trim();
    const optCount = [q?.opt_a, q?.opt_b, q?.opt_c, q?.opt_d].filter((o) => String(o ?? "").trim() !== "").length;
    if (optCount > 0 && optCount < 4) {
      return { needed: true, reason: "partial_options" };
    }
    if (optCount === 0 && /(?:^|[\s\n])A[.)]\s+\S[\s\S]{1,300}(?:^|[\s\n])B[.)]\s+\S/.test(content)) {
      return { needed: true, reason: "embedded_options" };
    }
    if (content.length > 2200) {
      return { needed: true, reason: "oversized_block" };
    }
    if (content.length < 12) tinyContentCount++;
    if (/(?:số\s*tt|stt)\s+họ\s*(?:và\s*)?tên/i.test(content)) {
      return { needed: true, reason: "admin_roster_detected" };
    }
  }
  if (tinyContentCount / roughParsed.length > 0.3) {
    return { needed: true, reason: "tiny_questions" };
  }

  return { needed: false, reason: "clean_structure" };
}

export async function parseExamWithAI(examText, { subject = "", questionFormat = "auto", cfg = llmConfig(), onUsage = null } = {}) {
  const text = String(examText || "").trim();
  if (!text || !cfg?.hasKey) return null;

  const parseCfg = {
    ...cfg,
    timeoutMs: Math.max(cfg.timeoutMs || 20000, 45000),
    maxRetries: Number(cfg.maxRetries ?? process.env.AI_HTTP_MAX_RETRIES ?? 2),
  };
  try {
    const user = [
      subject ? `Môn: ${subject}` : "",
      questionFormat && questionFormat !== "auto" ? `Định dạng dự kiến: ${questionFormat}` : "",
      "Văn bản đề thi:",
      text,
    ].filter(Boolean).join("\n");

    const res = await callLLM({
      system: SYSTEM_PARSE,
      user,
      maxTokens: Math.max(cfg.maxTokensArgue || 800, 8192),
      cfg: parseCfg,
    });
    onUsage?.(res.usage || {
      inputTokens: res.inputTokens,
      outputTokens: res.outputTokens,
      cachedInputTokens: res.cachedInputTokens,
      latencyMs: res.latencyMs,
      retries: res.retries || 0,
      rateLimited: res.rateLimited || 0,
    }, cfg);
    const parsed = parseJsonLoose(res.text);
    const list = Array.isArray(parsed?.questions) ? parsed.questions : (Array.isArray(parsed) ? parsed : null);
    if (!list || list.length === 0) return null;

    const clean = list
      .map((q) => {
        const base = {
          content: String(q?.content ?? "").trim(),
          opt_a: String(q?.opt_a ?? "").trim(),
          opt_b: String(q?.opt_b ?? "").trim(),
          opt_c: String(q?.opt_c ?? "").trim(),
          opt_d: String(q?.opt_d ?? "").trim(),
        };
        const rawKind = q?.question_kind ? String(q.question_kind).trim().toLowerCase() : "";
        const question_kind = VALID_QUESTION_KINDS.has(rawKind)
          ? rawKind
          : (rawKind ? detectQuestionKind(base) : "");
        const rawAns = String(q?.expected_answer ?? "").trim();
        const isMcqAns = question_kind === "mcq" || (/^[a-f]$/i.test(rawAns) && question_kind !== "short_answer" && question_kind !== "essay");
        const expected_answer = isMcqAns ? rawAns.toUpperCase() : rawAns;
        return {
          ...base,
          expected_answer,
          explanation: String(q?.explanation ?? "").trim(),
          ...(question_kind ? { question_kind } : {}),
        };
      })
      .filter((q) => q.content.length > 0);

    return clean.length > 0 ? clean : null;
  } catch (e) {
    console.error("[aiParser] lỗi phân tích cấu trúc đề, fallback về parser thường:", e?.code || e?.message || e);
    return null;
  }
}
