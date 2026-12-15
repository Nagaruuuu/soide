// T17: chỉ dán nguồn SGK cho cảnh báo về KIẾN THỨC/ĐÁP ÁN.
// Lỗi hình thức (thiếu A-D, thiếu đáp án, trùng câu...) không dán — nguồn SGK
// không liên quan và sẽ làm GV mất niềm tin vào trích dẫn.
const KNOWLEDGE_CATEGORIES = new Set([
  "dap_an_sai",          // solver tính lại lệch đáp án GV
  "goi_y_dap_an",        // solver gợi ý đáp án cho đề không kèm đáp án
  "solver_khong_khop",   // kết quả tính không khớp phương án nào
]);

// Gộp findings rules + solver sandbox + LLM, xếp severity, gắn nhãn trung thực.
const ORDER = { blocker: 0, error: 0, review: 1, warning: 1, hint: 2, info: 2, ok: 3 };

// T17: rút 1 dòng trích dẫn SGK từ citations để dán vào finding.
// Ghi rõ trang là "thật" hay "ước lượng" để không hứa sai với GV (xem plan §16.2).
export function citationLabel(citations = []) {
  const c = citations?.[0];
  if (!c) return "";
  const parts = [c.title || "SGK"];
  if (c.chapter) parts.push(c.chapter);
  if (c.page != null) parts.push(`tr.${c.page}${c.page_source === "real" ? "" : " (ước lượng)"}`);
  return parts.join(" — ");
}

export function aggregate(q, check = {}, ruleFindings = [], extra = {}) {
  // Nếu không phải câu hỏi đề thi hoặc nội dung chưa đủ: CHỈ trả duy nhất 1 warning này
  const nonQuestionFinding = ruleFindings.find((f) => f.category === "khong_phai_cau_hoi");
  if (nonQuestionFinding) {
    return [nonQuestionFinding];
  }
  const insufficientFinding = ruleFindings.find((f) => f.category === "noi_dung_chua_du");
  if (insufficientFinding) {
    return [insufficientFinding];
  }

  const aiQuestionValid = typeof extra.aiQuestionValid === "boolean"
    ? extra.aiQuestionValid
    : (typeof extra.llm?.isQuestion === "boolean" ? extra.llm.isQuestion : undefined);
  if (aiQuestionValid === false) {
    return [{
      severity: "warning",
      category: "khong_phai_cau_hoi",
      title: "Không phải câu hỏi đề thi",
      evidence: "AI xác nhận nội dung này không phải câu hỏi hay bài tập (có thể là danh sách, bảng biểu, tiêu đề hoặc văn bản hành chính bị tách nhầm).",
      fix_suggestion: "Bỏ qua mục này hoặc loại khỏi danh sách kiểm tra.",
      verification_method: "llm-suggest",
      confidence: "cao",
      expected_answer: q.expected_answer || "",
      suggested_answer: "",
    }];
  }

  const out = ruleFindings.filter((f) => !(aiQuestionValid === true && f.category === "cau_chu"));
  const group = check.group_kind || "H";

  // AI Reviewer: high/medium/low -> review/hint/hint. AI KHÔNG bao giờ blocker.
  const AI_SEV = { high: "review", medium: "hint", low: "hint" };
  for (const f of extra.aiReview || []) {
    if (!f || typeof f !== "object") continue;
    out.push({
      severity: AI_SEV[f.severity] || "hint",
      category: `ai_${String(f.issueType || "AMBIGUOUS").toLowerCase()}`,
      evidence: `${f.evidence || ""}${f.reference ? ` (Nguồn theo AI: ${f.reference} — cần GV kiểm chứng)` : ""}`,
      fix_suggestion: f.suggestion || f.explanation || "AI gợi ý xem lại — GV quyết định.",
      verification_method: "llm-suggest", confidence: "thấp",
      expected_answer: q.expected_answer, suggested_answer: "",
    });
  }

  // Nhóm T: đáp án số không khớp solver -> blocker computed kèm phép tính
  if (group === "T" && extra.solver && typeof extra.solver.value === "number" && !extra.solver.unavailable) {
    const m = extra.solver.matchLetter;
    if (m && q.expected_answer && m !== q.expected_answer) {
      out.push({
        severity: "blocker", category: "dap_an_sai",
        evidence: `Máy tính lại: ${extra.solver.steps} → ${m}, khác đáp án GV (${q.expected_answer}).`,
        fix_suggestion: `Đổi đáp án sang ${m} hoặc kiểm tra lại phép tính.`,
        verification_method: "computed", confidence: "cao",
        expected_answer: q.expected_answer, suggested_answer: m,
      });
    } else if (m && !q.expected_answer) {
      // Đề không kèm đáp án: gợi ý đáp án từ solver (hint, GV chốt)
      out.push({
        severity: "hint", category: "goi_y_dap_an",
        evidence: `Máy tính ra ${extra.solver.steps} → gợi ý đáp án ${m}.`,
        fix_suggestion: `Cân nhắc chọn ${m} làm đáp án — kiểm tra lại trước khi chốt.`,
        verification_method: "computed", confidence: "vừa",
        expected_answer: "", suggested_answer: m,
      });
    } else if (!m && q.expected_answer) {
      out.push({
        severity: "review", category: "solver_khong_khop",
        evidence: `Máy tính ra ${extra.solver.value} (${extra.solver.steps}) nhưng không khớp A/B/C/D.`,
        fix_suggestion: "Kiểm tra lại số liệu và các phương án.",
        verification_method: "computed", confidence: "vừa",
        expected_answer: q.expected_answer, suggested_answer: "",
      });
    }
  }

  // Đối chiếu chéo 2 model mù. Chỉ nhận khi có severity; evidence đã nêu rõ
  // từng model và không khẳng định thay GV.
  if (extra.cross && extra.cross.category && extra.cross.severity) {
    out.push({
      severity: extra.cross.severity,
      category: extra.cross.category,
      evidence: extra.cross.evidence,
      expected_answer: q.expected_answer,
      suggested_answer: extra.cross.suggested_answer || "",
      fix_suggestion: extra.cross.fix_suggestion || "GV xem xét — hệ thống không kết luận thay GV.",
      verification_method: "llm-suggest",
      confidence: extra.cross.confidence || "thấp",
    });
  }

  // LLM: chỉ nhận khi phát hiện vấn đề (blocker/review/hint). Nếu AI xác nhận đáp án đúng (severity ok)
  // hoặc khẳng định đáp án chính xác thì không tạo finding cảnh báo để tránh bắt GV sửa.
  if (extra.llm && extra.llm.category && !extra.llm.status) {
    const isAffirmative =
      extra.llm.severity === "ok" ||
      extra.llm.category === "dap_an_dung";
    if (!isAffirmative && extra.llm.severity && extra.llm.severity !== "ok") {
      const sev = group === "H" && extra.llm.severity === "blocker" ? "review" : extra.llm.severity;
      out.push({
        severity: sev, category: extra.llm.category, evidence: extra.llm.evidence,
        fix_suggestion: extra.llm.fix_suggestion || "chưa thể kết luận — cần GV quyết",
        verification_method: "llm-suggest", confidence: extra.llm.confidence || "thấp",
        expected_answer: q.expected_answer, suggested_answer: extra.llm.suggested_answer || "",
      });
    }
    if (extra.llm.suggested_answer) {
      for (const f of out) {
        if (!f.suggested_answer) f.suggested_answer = extra.llm.suggested_answer;
      }
    }
  }
  if (extra.llm?.status === "fallback" || extra.llm?.status === "no-key") {
    // không thêm finding giả; rules đã đủ. UI hiển thị banner "chưa cấu hình key" riêng.
  }

  // Nhóm H: cấm blocker đáp án (trung thực)
  const fixed = out.map((f) => {
    if (group === "H" && f.severity === "blocker" && f.category !== "thieu_thanh_phan")
      return { ...f, severity: "review", verification_method: f.verification_method || "rule", confidence: f.confidence || "vừa" };
    return f;
  });

  // Gộp các cảnh báo trùng nguyên nhân (dedup theo category, mỗi category chỉ giữ 1 finding có severity cao nhất)
  const byCategory = new Map();
  for (const f of fixed) {
    const existing = byCategory.get(f.category);
    if (!existing) {
      byCategory.set(f.category, f);
    } else {
      if ((ORDER[f.severity] ?? 9) < (ORDER[existing.severity] ?? 9)) {
        byCategory.set(f.category, f);
      }
    }
  }
  // T17: dán nguồn SGK lên các cảnh báo có căn cứ kiến thức (không phải lỗi hình thức).
  // Không bịa: chỉ ghi khi RAG thật sự trả về trích dẫn cho câu này.
  const ref = citationLabel(extra.citations);
  const merged = [...byCategory.values()].map((f) => {
    // Nguồn SGK hợp lý cho lỗi kiến thức/đáp án VÀ cho cảnh báo AI (tiền tố ai_),
    // vì AI cũng có thể bám vào kiến thức SGK.
    const canRef = KNOWLEDGE_CATEGORIES.has(f.category) || String(f.category || "").startsWith("ai_");
    if (!ref || !canRef) return f;
    return { ...f, source_reference: ref, verification_method: f.verification_method || "rule" };
  });
  return merged.sort((a, b) => (ORDER[a.severity] ?? 9) - (ORDER[b.severity] ?? 9));
}
