export const SEVERITY_RANK = { blocker: 3, error: 3, review: 2, warning: 2, hint: 1, info: 0, ok: -1 };
export const getSeverityRank = (sev) => SEVERITY_RANK[sev] ?? 0;

export function isAffirmativeFinding(f) {
  if (!f) return false;
  if (f.category === "khong_kem_dap_an" || f.severity === "info") return true;
  if (f.severity === "review" || f.severity === "warning" || f.severity === "blocker" || f.severity === "error") return false;
  if (f.category === "thuat_ngu_khong_chuan_sgk") return false;
  if (f.severity === "ok") return true;
  if (f.category === "dap_an_dung") return true;
  return false;
}

// Khớp 100% logic buildQuestionStats ở backend:
// bỏ qua category === "khong_kem_dap_an" và severity === "info",
// phân nhóm loại trừ nhau theo ưu tiên: blocker/error > review/warning > hint > ok.
export function getQuestionBucket(q) {
  const sevs = (q?.findings || [])
    .filter((f) => f && f.category !== "khong_kem_dap_an" && f.severity !== "info")
    .map((f) => f.severity);
  if (!sevs.length || sevs.every((s) => s === "ok")) return "ok";
  if (sevs.includes("blocker") || sevs.includes("error")) return "blocker";
  if (sevs.includes("review") || sevs.includes("warning")) return "review";
  return "hint";
}

export const CATEGORY_LABELS = {
  ok: "Đánh giá sơ bộ",
  on: "Đánh giá sơ bộ",
  dap_an_dung: "Đáp án hợp lệ",
  khong_kem_dap_an: "Đề không kèm đáp án",
  noi_dung_chua_du: "Nội dung chưa đủ để đánh giá",
  khong_phai_cau_hoi: "Không phải câu hỏi đề thi",
  dap_an_sai: "Sai lệch đáp án",
  goi_y_dap_an: "Gợi ý đáp án",
  solver_khong_khop: "Không khớp lời giải mù",
  thieu_thanh_phan: "Thiếu phương án lựa chọn",
  phu_dinh_kep: "Phủ định kép / Dễ gây nhiễu",
  thieu_dap_an: "Thiếu đáp án",
  dau_hoi_sai_vi_tri: "Dấu hỏi sai vị trí",
  thieu_dau_hoi: "Thiếu dấu hỏi chấm",
  cau_chu: "Chưa có dấu hỏi hoặc yêu cầu rõ ràng",
  cau_qua_ngan: "Câu hỏi quá ngắn",
  cau_dai: "Câu hỏi dài bất thường",
  leech_do_dai: "Lệch độ dài phương án",
  lech_do_dai: "Lệch độ dài phương án",
  mo_ho: "Phương án dễ đoán mẹo",
  mo_ho_soft: "Diễn đạt chưa cụ thể",
  thieu_du_kien: "Thiếu hình / dữ kiện đính kèm",
  thieu_don_vi: "Thiếu đơn vị đo",
  trung_lap: "Câu hỏi có nguy cơ trùng lặp",
  ngoai_pham_vi_sgk: "Ngoài phạm vi chương trình SGK",
  thuat_ngu_khong_chuan_sgk: "Thuật ngữ chưa chuẩn SGK",
  dap_an_khong_chuan_sgk: "Đáp án không khớp định nghĩa SGK",
  tu_khoa_test: "Chứa từ khóa nháp / thử nghiệm",
  entropy_thap: "Chuỗi ký tự lặp / nghi spam",
  phuong_an_dummy: "Phương án nháp / chưa hoàn thiện",
  phuong_an_qua_ngan: "Các phương án quá ngắn",
  en_article: "Lặp mạo từ tiếng Anh",
  en_agreement: "Nghi vấn hòa hợp chủ-vị tiếng Anh",
  thieu_ngu_canh: "Gợi ý bổ sung ngữ cảnh thời gian / địa điểm",
  mat_cong_thuc_hoac_anh: "Công thức hoặc hình ảnh bị khuyết khi đọc tệp",
  ambiguous: "Câu hỏi đa nghĩa / Mơ hồ",
  ai_ambiguous: "Câu hỏi có thể mơ hồ (AI góp ý)",
  ai_multiple_true: "Nghi vấn nhiều đáp án đúng (AI góp ý)",
  ai_no_true: "Nghi vấn không có đáp án đúng (AI góp ý)",
  ai_typo: "Nghi ngờ lỗi chính tả / thuật ngữ (AI góp ý)",
  ai_factual: "Nghi vấn kiến thức thực tế (AI góp ý)",
  ai_missing_data: "Thiếu dữ kiện để kết luận (AI góp ý)",
  ai_multi_valid: "Có thể có nhiều đáp án hợp lệ (AI góp ý)",
  ai_mismatch_options: "Nội dung chưa khớp các phương án (AI góp ý)",
  ai_wrong_key: "Nghi vấn sai đáp án dự kiến (AI góp ý)",
  ai_out_of_scope: "Nghi vấn ngoài phạm vi kiến thức (AI góp ý)",
  ai_contradiction: "Mâu thuẫn nội tại trong câu hỏi (AI góp ý)",
  ai_solution_mismatch: "Lời giải AI khác đáp án GV",
  ai_solution_needs_review: "AI chưa đủ căn cứ đối chiếu lời giải",
  ai_solution_suggest: "Đề xuất đáp án từ giải mù AI",
  ai_cross_mismatch: "Hai AI cùng lệch đáp án GV",
  ai_cross_disagree: "Hai AI không thống nhất",
  ai_cross_partial: "Một AI lệch / chưa kết luận",
  ai_cross_suggest: "Gợi ý đáp án từ 2 AI",
  ai_cross_model_error: "AI lệch nhưng solver code khớp GV",
  ai_cross_needs_review: "AI chưa đủ căn cứ kết luận",
  ai_cross_match: "Hai AI thống nhất với đáp án GV",
  ai_cross_essay_ok: "Hai AI đã đối chiếu câu tự luận",
};

export function getFindingLabel(f) {
  if (!f) return "Vấn đề cần kiểm tra";
  return CATEGORY_LABELS[f.category] || f.title || f.category || "Vấn đề cần kiểm tra";
}

export function getSeverityLabel(severity) {
  if (severity === "blocker" || severity === "error") return "Cần sửa ngay";
  if (severity === "review" || severity === "warning") return "Nên kiểm tra lại";
  if (severity === "hint" || severity === "info") return "Lưu ý nhỏ";
  return "Đạt chuẩn";
}

// Không đánh dấu cảnh báo thật (blocker/review/warning/hint) là "Đạt chuẩn" chỉ vì thiếu evidence
export function isOkFindingDisplay(f) {
  if (!f) return false;
  if (["blocker", "error", "review", "warning", "hint"].includes(f.severity)) return false;
  return f.severity === "ok" || f.category === "ok" || f.category === "on" || f.evidence === "on";
}

export const AI_SKIP_REASON_MESSAGES = {
  chua_cau_hinh_key: "Tính năng phân tích AI hiện chưa được kích hoạt trên hệ thống; kết quả hiện tại dựa trên bộ quy tắc cấu trúc và kiểm toán cục bộ.",
  thieu_model_doi_chieu: "Chế độ đối chiếu chéo 2 AI hiện chưa đủ mô hình thứ hai; hệ thống đã tự động chuyển sang kiểm tra tiêu chuẩn.",
  het_ngan_sach_ai: "Một số câu hỏi vượt quá hạn mức phân tích AI cho mỗi phiên thẩm định nên chỉ được kiểm tra bằng quy tắc tự động.",
  dung_do_luong: "Quá trình phân tích AI đã tạm dừng giữa chừng do giới hạn lưu lượng; một số câu hỏi chưa được AI đối chiếu.",
  loi_ai: "Một số câu hỏi gặp sự cố kết nối khi gọi AI nên chưa có nhận xét AI đầy đủ.",
  gioi_han_toc_do: "Hệ thống AI đang bị giới hạn tốc độ truy vấn tạm thời; một số câu hỏi chưa được AI kiểm tra — Thầy/Cô có thể thử thẩm định lại sau ít phút.",
};

export function summarizeAiSkipReasons(questions = []) {
  const counts = {};
  for (const q of questions || []) {
    const r = q?.ai_skip_reason;
    if (r && AI_SKIP_REASON_MESSAGES[r]) {
      counts[r] = (counts[r] || 0) + 1;
    }
  }
  return Object.entries(counts).map(([code, count]) => ({
    code,
    count,
    message: AI_SKIP_REASON_MESSAGES[code],
  }));
}

export function summarizeAiSkipReasonsMap(skipReasons = {}) {
  const out = [];
  for (const [code, count] of Object.entries(skipReasons || {})) {
    if (count > 0 && AI_SKIP_REASON_MESSAGES[code]) {
      out.push({ code, count, message: AI_SKIP_REASON_MESSAGES[code] });
    }
  }
  return out;
}

export function getCitationKey(c, index = 0) {
  if (c?.id) return String(c.id);
  return `${c?.question_id || ""}-${c?.textbook_id || ""}-${c?.ord ?? ""}-${index}`;
}

export function getCheckStatusMeta(status) {
  if (status === "done") {
    return {
      label: "Hoàn tất",
      bg: "#f0fdf4",
      color: "#15803d",
      border: "#bbf7d0",
    };
  }
  if (status === "failed") {
    return {
      label: "Thất bại",
      bg: "#fef2f2",
      color: "#dc2626",
      border: "#fecaca",
    };
  }
  if (status === "created") {
    return {
      label: "Chưa chạy",
      bg: "#f1f5f9",
      color: "#475569",
      border: "#cbd5e1",
    };
  }
  return {
    label: "Đang xử lý",
    bg: "#fefce8",
    color: "#a16207",
    border: "#fef08a",
  };
}

export const VERIFICATION_METHOD_LABELS = {
  rule: "Kiểm tra quy tắc tự động",
  computed: "Tính toán đối chiếu bằng mã",
  "llm-suggest": "Phân tích AI (gợi ý cho GV)",
};

export function getVerificationMethodLabel(method) {
  if (!method) return "Kiểm tra quy tắc & đối chiếu tự động";
  return VERIFICATION_METHOD_LABELS[method] || String(method);
}

export function isLlmVerificationMethod(method) {
  return method === "llm-suggest";
}

export function formatQuestionLabel(ord) {
  return ord !== undefined && ord !== null ? `Câu ${ord}` : "Chung";
}

export async function copyToClipboard(text) {
  try {
    if (typeof navigator === "undefined" || !navigator?.clipboard?.writeText) {
      return { ok: false, error: "Trình duyệt không hỗ trợ sao chép tự động." };
    }
    await navigator.clipboard.writeText(String(text ?? ""));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || "Không thể sao chép vào clipboard." };
  }
}
