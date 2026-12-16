// Tách context giải mù khỏi dữ liệu đáp án. MỌI thứ gửi cho solver (prompt,
// log) đều đi qua sanitizeForSolving — expected_answer, explanation và mọi
// kết luận của Reviewer/validator bị loại bỏ triệt để.
const BANNED_KEYS = new Set([
  "expected_answer", "expectedAnswer", "answer_key", "answerKey",
  "explanation", "loi_giai", "solution", "reviewer", "review",
  "validatorIssues", "validator", "findings", "conclusion",
]);
const BANNED_KEYS_LOWER = new Set([...BANNED_KEYS].map((k) => k.toLowerCase()));

export function sanitizeForSolving(q = {}, scope = {}) {
  const clean = {
    content: String(q.content ?? ""),
    opt_a: String(q.opt_a ?? ""),
    opt_b: String(q.opt_b ?? ""),
    opt_c: String(q.opt_c ?? ""),
    opt_d: String(q.opt_d ?? ""),
    ...(q.opt_e ? { opt_e: String(q.opt_e) } : {}),
    ...(q.opt_f ? { opt_f: String(q.opt_f) } : {}),
  };
  if (q._num != null) clean._num = q._num;
  if (q.ord != null) clean.ord = q.ord;
  const ctx = {};
  for (const k of ["subject", "grade", "bookSeries", "scope", "questionType"]) {
    if (scope[k] != null && String(scope[k]).trim() !== "") ctx[k] = String(scope[k]).slice(0, 100);
  }
  // KHÔNG kèm danh sách key cấm vào payload (tên key cũng gợi ý sự tồn tại đáp án).
  return { question: clean, scope: ctx };
}

function scanBannedJsonKeys(val, leaks) {
  if (!val || typeof val !== "object") return;
  if (Array.isArray(val)) {
    for (const item of val) scanBannedJsonKeys(item, leaks);
    return;
  }
  for (const k of Object.keys(val)) {
    if (BANNED_KEYS_LOWER.has(k.toLowerCase())) {
      leaks.push(`key:${k}`);
    }
    scanBannedJsonKeys(val[k], leaks);
  }
}

// Kiểm tra truy vết: serialize những gì sắp gửi, báo động nếu lọt đáp án/lời giải.
// Regex / kiểm tra key cấm CHỈ chạy trên JSON payload (KHÔNG chạy trên raw user prompt text)
// để các câu Tin học/Tiếng Anh chứa chuỗi `"solution":` hay `"review":` không bị báo BLIND_LEAK giả.
export function assertBlind(serialized, secrets = [], rawText = "") {
  const s = String(serialized ?? "");
  const combinedForSecrets = rawText ? `${s}\n${String(rawText)}` : s;
  const leaks = [];
  for (const secret of secrets) {
    const v = String(secret ?? "").trim();
    if (v.length >= 4 && combinedForSecrets.includes(v)) leaks.push(v.slice(0, 40));
  }
  // Chỉ quét key cấm nếu `serialized` là JSON hợp lệ (payload cấu trúc).
  const trimmed = s.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      scanBannedJsonKeys(parsed, leaks);
    } catch {
      // Không phải JSON hợp lệ -> không áp regex key trên văn bản tự do
    }
  }
  return leaks;
}

export const SOLVER_SYSTEM = `Bạn là giáo viên giải đề thi. NHIỆM VỤ DUY NHẤT: tự giải câu hỏi dưới đây.
NGUYÊN TẮC BẮT BUỘC:
- Bạn KHÔNG được biết đáp án: không đoán đáp án theo trí nhớ đề, chỉ suy từ nội dung đã cho.
- Khi có trích dẫn SGK (<references>): ƯU TIÊN TUYỆT ĐỐI chuẩn câu chữ và định nghĩa trong SGK hơn là kiến thức công nghệ chung bên ngoài. Nếu đề thi kiểm tra định nghĩa SGK mà đáp án dùng từ thu hẹp khác SGK, hãy giải thích rõ trong reasoningSummary.
- Trắc nghiệm 4 lựa chọn: chọn 1 lựa chọn (A/B/C/D). Đúng/Sai 4 ý (true_false): kết luận cả 4 ý theo đúng định dạng "Đ, S, Đ, S". Trả lời ngắn (short_answer): ghi duy nhất giá trị/kết quả cuối cùng ngắn gọn. Tự luận (essay): đưa kết quả + lời giải tóm tắt.
- Thiếu dữ kiện / mơ hồ / ngoài khả năng: trả đúng status (insufficient_information / ambiguous / unsupported), answer=null. TUYỆT ĐỐI không đoán mò.
- reasoningSummary ngắn gọn, đủ để giáo viên hiểu cách giải (tối đa ~5 dòng).
- alternativeAnswers: chỉ ghi đáp án khác KHI có căn cứ cụ thể (kèm điều kiện trong assumptions).
- verificationMethod: "computed" nếu tự nhẩm số học chắc chắn; "reference" khi đối chiếu nguồn trong đề hoặc trích dẫn SGK <references>; còn lại "model-reasoning".
- isQuestion: true nếu nội dung thực sự là câu hỏi hoặc bài tập có yêu cầu rõ ràng (kể cả khi thiếu dấu '?'); false nếu KHÔNG PHẢI câu hỏi đề thi (vd: danh sách cán bộ, bảng phân công, số điện thoại, tiêu đề, thông báo, văn bản hành chính). Khi isQuestion=false, đặt status="unsupported", answer=null và ghi rõ đây là văn bản gì trong reasoningSummary.
- KHÔNG trả trường confidence dưới mọi hình thức.
CHỈ trả JSON: {"questionNumber": <số câu>, "isQuestion": true, "status": "solved|ambiguous|insufficient_information|unsupported|failed", "answer": "<A/B/C/D hoặc kết quả tự luận, null nếu không kết luận>", "reasoningSummary": "<cách giải>", "assumptions": [], "alternativeAnswers": [], "verificationMethod": "computed|reference|model-reasoning", "warnings": []}`;

export function buildSolverUser(sanitized) {
  const { question, scope } = sanitized;
  const hasOpts = [question.opt_a, question.opt_b, question.opt_c, question.opt_d, question.opt_e, question.opt_f].some((o) => String(o || "").trim() !== "");
  const qType = scope?.questionType || "";
  const lines = [
    `Câu ${question._num ?? question.ord ?? "?"}: ${question.content || ""}`,
  ];
  if (qType === "true_false") {
    if (hasOpts) {
      lines.push(
        `a) ${question.opt_a || ""}`,
        `b) ${question.opt_b || ""}`,
        `c) ${question.opt_c || ""}`,
        `d) ${question.opt_d || ""}`
      );
    }
    lines.push("(Dạng trắc nghiệm Đúng/Sai gồm 4 ý a, b, c, d — hãy kết luận Đ hoặc S cho từng ý theo đúng thứ tự và ghi 4 chữ cái Đ hoặc S cách nhau bằng dấu phẩy vào trường answer)");
  } else if (hasOpts) {
    lines.push(
      `A. ${question.opt_a || ""}`,
      `B. ${question.opt_b || ""}`,
      `C. ${question.opt_c || ""}`,
      `D. ${question.opt_d || ""}`
    );
    if (question.opt_e) lines.push(`E. ${question.opt_e}`);
    if (question.opt_f) lines.push(`F. ${question.opt_f}`);
  } else if (qType === "short_answer") {
    lines.push("(Dạng trả lời ngắn — không có phương án A/B/C/D; hãy tính/giải đầy đủ và ghi duy nhất giá trị kết quả cuối cùng ngắn gọn vào trường answer)");
  } else {
    lines.push("(Dạng tự luận / trả lời ngắn — không có phương án A/B/C/D; hãy giải đầy đủ và ghi kết quả cuối cùng ngắn gọn vào trường answer)");
  }
  const ctx = Object.entries(scope || {}).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join(" | ");
  if (ctx) lines.push(`(Phạm vi: ${ctx})`);
  return lines.join("\n");
}
