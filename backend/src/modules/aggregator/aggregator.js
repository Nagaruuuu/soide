import { normLetter as normAnsLetter, shortAnswerMatches } from "../util/answerMatch.js";
import { optNumber } from "../solver/solver.js";

// T17: chỉ dán nguồn SGK cho cảnh báo về KIẾN THỨC/ĐÁP ÁN.
// Lỗi hình thức (thiếu A-D, thiếu đáp án, trùng câu...) không dán — nguồn SGK
// không liên quan và sẽ làm GV mất niềm tin vào trích dẫn.
const KNOWLEDGE_CATEGORIES = new Set([
  "dap_an_sai",               // solver tính lại lệch đáp án GV
  "goi_y_dap_an",             // solver gợi ý đáp án cho đề không kèm đáp án
  "solver_khong_khop",        // kết quả tính không khớp phương án nào
  "thuat_ngu_khong_chuan_sgk",// thuật ngữ/định nghĩa lệch câu chữ SGK
  "dap_an_khong_chuan_sgk",   // đáp án không khớp định nghĩa SGK
  "sai_kien_thuc",            // sai kiến thức so với SGK
  "ngoai_pham_vi_sgk",        // vượt phạm vi bài/chủ đề SGK
]);

// Gộp findings rules + solver sandbox + LLM, xếp severity, gắn nhãn trung thực.
const ORDER = { blocker: 0, error: 0, review: 1, warning: 1, hint: 2, info: 2, ok: 3 };
const ANSWER_SUGGEST_CATS = new Set(["dap_an_sai", "dap_an_khong_chuan_sgk", "goi_y_dap_an", "thieu_dap_an", "khong_kem_dap_an", "ai_solution_mismatch"]);

// T17: rút 1 dòng trích dẫn SGK từ citations để dán vào finding.
// Ghi rõ trang là "thật" hay "ước lượng" và cảnh báo nếu nguồn là OCR.
export function citationLabel(citations = [], evidence = "") {
  if (!Array.isArray(citations) || !citations.length) return "";
  const refM = String(evidence || "").match(/\[Nguồn\s+(\d+)\b/i);
  const idx = refM ? Number(refM[1]) - 1 : 0;
  const c = citations[idx >= 0 && idx < citations.length ? idx : 0];
  if (!c) return "";
  const parts = [c.title || "SGK"];
  if (c.chapter) parts.push(c.chapter);
  if (c.page != null) parts.push(`tr.${c.page}${c.page_source === "real" ? "" : " (ước lượng)"}`);
  if (c.text_source === "ocr") parts.push("Nguồn OCR (cần đối chiếu bản gốc)");
  return parts.join(" — ");
}

export function aggregate(q, check = {}, ruleFindings = [], extra = {}) {
  // Nếu không phải câu hỏi đề thi hoặc nội dung chưa đủ: CHỈ trả duy nhất 1 warning này
  const nonQuestionFinding = ruleFindings.find((f) => f.category === "khong_phai_cau_hoi");
  if (nonQuestionFinding) {
    return [{ ...nonQuestionFinding }];
  }
  const insufficientFinding = ruleFindings.find((f) => f.category === "noi_dung_chua_du");
  if (insufficientFinding) {
    return [{ ...insufficientFinding }];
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

  const removedCauChu = aiQuestionValid === true && ruleFindings.some((f) => f.category === "cau_chu");
  // Clone từng ruleFinding để tuyệt đối không mutate mảng/object của caller.
  const out = ruleFindings
    .filter((f) => !(aiQuestionValid === true && f.category === "cau_chu"))
    .map((f) => ({ ...f }));
  const group = check.group_kind || "H";

  // AI Reviewer: high/medium/low -> review/hint/hint. AI KHÔNG bao giờ blocker.
  // Giữ cả `evidence` lẫn `explanation` (chứa trích dẫn nguyên văn SGK + nhận định 2 tầng)
  // để không bị rơi khi `suggestion` có mặt.
  const AI_SEV = { high: "review", medium: "hint", low: "hint" };
  for (const f of extra.aiReview || []) {
    if (!f || typeof f !== "object") continue;
    const evPart = String(f.evidence || "").trim();
    const explPart = String(f.explanation || "").trim();
    const combinedEv = evPart && explPart && !evPart.includes(explPart)
      ? `${evPart} — ${explPart}`
      : (evPart || explPart);
    out.push({
      severity: AI_SEV[f.severity] || "hint",
      category: `ai_${String(f.issueType || "AMBIGUOUS").toLowerCase()}`,
      evidence: `${combinedEv}${f.reference ? ` (Nguồn theo AI: ${f.reference} — cần GV kiểm chứng)` : ""}`,
      fix_suggestion: f.suggestion || f.explanation || "AI gợi ý xem lại — GV quyết định.",
      verification_method: "llm-suggest", confidence: "thấp",
      expected_answer: q.expected_answer, suggested_answer: "",
    });
  }

  // Nhóm T: đáp án số không khớp solver -> blocker computed kèm phép tính
  if (group === "T" && extra.solver && typeof extra.solver.value === "number" && !extra.solver.unavailable) {
    const hasChoices = [q.opt_a, q.opt_b, q.opt_c, q.opt_d].some((o) => String(o ?? "").trim() !== "");
    const m = extra.solver.matchLetter;
    const expNorm = normAnsLetter(q.expected_answer);
    if (hasChoices || m) {
      if (m && q.expected_answer && expNorm && m !== expNorm) {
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
    } else if (q.question_kind === "short_answer") {
      // Trả lời ngắn (không có A/B/C/D): đối chiếu trực tiếp giá trị số với đáp án GV
      const valStr = String(extra.solver.value);
      if (q.expected_answer) {
        const expNum = optNumber(q.expected_answer);
        if (expNum != null && !shortAnswerMatches(valStr, q.expected_answer)) {
          out.push({
            severity: "blocker", category: "dap_an_sai",
            evidence: `Máy tính lại: ${extra.solver.steps} → ${valStr}, khác đáp án GV (${q.expected_answer}).`,
            fix_suggestion: `Đổi đáp án sang ${valStr} hoặc kiểm tra lại phép tính.`,
            verification_method: "computed", confidence: "cao",
            expected_answer: q.expected_answer, suggested_answer: valStr,
          });
        }
      } else {
        out.push({
          severity: "hint", category: "goi_y_dap_an",
          evidence: `Máy tính ra ${extra.solver.steps} → gợi ý đáp án ${valStr}.`,
          fix_suggestion: `Cân nhắc chọn ${valStr} làm đáp án — kiểm tra lại trước khi chốt.`,
          verification_method: "computed", confidence: "vừa",
          expected_answer: "", suggested_answer: valStr,
        });
      }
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
      const sev = (group === "H" || group === "N") && extra.llm.severity === "blocker" ? "review" : extra.llm.severity;
      out.push({
        severity: sev, category: extra.llm.category, evidence: extra.llm.evidence,
        fix_suggestion: extra.llm.fix_suggestion || "chưa thể kết luận — cần GV quyết",
        verification_method: "llm-suggest", confidence: extra.llm.confidence || "thấp",
        expected_answer: q.expected_answer, suggested_answer: extra.llm.suggested_answer || "",
      });
    }
    if (!isAffirmative && extra.llm.suggested_answer) {
      for (const f of out) {
        if (!f.suggested_answer && ANSWER_SUGGEST_CATS.has(f.category)) {
          f.suggested_answer = extra.llm.suggested_answer;
        }
      }
    }
  } else if (extra.llm && !extra.llm.status && extra.llm.answer && !q.expected_answer) {
    // solveBlind trên đề không kèm đáp án -> lưu làm gợi ý đáp án
    out.push({
      severity: "hint",
      category: "goi_y_dap_an",
      evidence: `AI giải độc lập đề xuất ${extra.llm.answer}${extra.llm.steps ? `: ${String(extra.llm.steps).slice(0, 300)}` : ""}`,
      fix_suggestion: "Đề xuất từ giải mù — GV kiểm tra lại rồi chốt đáp án.",
      verification_method: "llm-suggest",
      confidence: extra.llm.confidence || "thấp",
      expected_answer: "",
      suggested_answer: extra.llm.answer,
    });
  }
  if (extra.llm?.status === "fallback" || extra.llm?.status === "no-key") {
    // không thêm finding giả; rules đã đủ. UI hiển thị banner "chưa cấu hình key" riêng.
  }

  // Nhóm H / N: cấm blocker đáp án (trung thực)
  const fixed = out.map((f) => {
    if ((group === "H" || group === "N") && f.severity === "blocker" && f.category !== "thieu_thanh_phan")
      return { ...f, severity: "review", verification_method: f.verification_method || "rule", confidence: f.confidence || "vừa" };
    return f;
  });

  // Gộp các cảnh báo trùng nguyên nhân (giữ riêng các ai_* khác evidence để không mất góp ý đa chiều)
  const byCategory = new Map();
  for (const f of fixed) {
    const key = String(f.category || "").startsWith("ai_")
      ? `${f.category}:${String(f.evidence || "").slice(0, 40)}`
      : f.category;
    const existing = byCategory.get(key);
    if (!existing) {
      byCategory.set(key, f);
    } else if ((ORDER[f.severity] ?? 9) < (ORDER[existing.severity] ?? 9)) {
      byCategory.set(key, f);
    }
  }
  // T17: dán nguồn SGK lên các cảnh báo có căn cứ kiến thức (không phải lỗi hình thức).
  // Không bịa: chỉ ghi khi RAG thật sự trả về trích dẫn cho câu này.
  let merged = [...byCategory.values()].map((f) => {
    const canRef = KNOWLEDGE_CATEGORIES.has(f.category) || String(f.category || "").startsWith("ai_");
    if (!canRef) return f;
    const ref = citationLabel(extra.citations, f.evidence);
    if (!ref) return f;
    return { ...f, source_reference: ref, verification_method: f.verification_method || "rule" };
  });

  // Nếu có bất kỳ cảnh báo thực sự nào (severity !== "ok"), bỏ entry ok/on để không mâu thuẫn.
  if (merged.some((f) => f.severity !== "ok")) {
    merged = merged.filter((f) => !(f.severity === "ok" && f.category === "on"));
  }

  // Nếu aiQuestionValid=true đã gỡ finding cau_chu duy nhất khiến mảng rỗng -> ghi ok/on
  // để doneIds / progress.done không coi câu này là chưa xử lý.
  if (removedCauChu && merged.length === 0) {
    merged = [{
      severity: "ok",
      category: "on",
      evidence: "Đã kiểm tra — chưa phát hiện bất thường.",
      fix_suggestion: "",
      verification_method: "rule",
      confidence: "cao",
      expected_answer: q.expected_answer || "",
      suggested_answer: "",
    }];
  }

  return merged.sort((a, b) => (ORDER[a.severity] ?? 9) - (ORDER[b.severity] ?? 9));
}
