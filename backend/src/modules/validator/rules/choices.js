// Lựa chọn trắc nghiệm: thiếu / nhãn lỗi / rỗng — theo questionType, không mặc
// định mọi câu đều A/B/C/D. Nhãn trùng + rỗng chỉ thấy được trên text thô
// (parser đã gộp), nên rule này chạy trên exam_text khi có.
import { normalizeLabel } from "../normalize.js";

function issue(ruleId, severity, questionNumber, message, evidence, suggestion) {
  return { ruleId, severity, questionNumber, message, evidence, suggestion };
}

// Nhãn kỳ vọng theo loại câu; caller có thể ghi đè qua expectedLabels.
export function expectedLabelsFor(questionType = "single", expectedLabels) {
  if (Array.isArray(expectedLabels) && expectedLabels.length) return expectedLabels.map((l) => String(l).toUpperCase());
  if (questionType === "single" || questionType === "multi") return ["A", "B", "C", "D"];
  return []; // true_false: chỉ đếm số lượng; essay: không yêu cầu lựa chọn
}

const OPT_KEYS = { A: "opt_a", B: "opt_b", C: "opt_c", D: "opt_d", E: "opt_e", F: "opt_f" };

function presentLabels(q) {
  const out = [];
  for (const [label, key] of Object.entries(OPT_KEYS)) {
    if (q[key] != null && String(q[key]).trim() !== "") out.push(label);
  }
  // câu chỉ có opt_a..d (pipeline cũ): vẫn suy ra nhãn A-D
  return out;
}

// CHOICE_MISSING (error): thiếu nhãn kỳ vọng.
export function checkMissingChoices(questions = [], { questionType = "single", expectedLabels } = {}) {
  const issues = [];
  if (questionType === "essay") return issues;
  const expected = expectedLabelsFor(questionType, expectedLabels);
  questions.forEach((q, i) => {
    const num = q._num ?? i + 1;
    if (questionType === "mixed") {
      const present = presentLabels(q);
      if (!present.length) return; // câu tự luận / trả lời ngắn trong đề hỗn hợp không đòi A/B/C/D
      if (present.length === 2
        && /^(?:đúng|sai|true|false)\b/i.test(String(q.opt_a ?? "").trim())
        && /^(?:đúng|sai|true|false)\b/i.test(String(q.opt_b ?? "").trim())) {
        return;
      }
      const mixedExpected = expectedLabelsFor("single", expectedLabels);
      for (const label of mixedExpected) {
        const key = OPT_KEYS[label];
        const val = key ? q[key] : undefined;
        if (val == null || String(val).trim() === "") {
          issues.push(issue("CHOICE_MISSING", "error", num,
            `Thiếu lựa chọn ${label}.`,
            `Không tìm thấy nội dung cho nhãn ${label} (loại câu: mixed).`,
            `Bổ sung lựa chọn ${label} hoặc sửa nhãn bị đánh sai.`));
        }
      }
      return;
    }
    if (questionType === "true_false") {
      const n = presentLabels(q).length;
      if (n < 2) {
        issues.push(issue("CHOICE_MISSING", "error", num,
          "Câu đúng/sai có chưa tới 2 lựa chọn.",
          `Mới thấy ${n} lựa chọn có nội dung.`,
          "Bổ sung đủ 2 lựa chọn (ví dụ Đúng/Sai hoặc A/B)."));
      }
      return;
    }
    for (const label of expected) {
      const key = OPT_KEYS[label];
      const val = key ? q[key] : undefined;
      if (val == null || String(val).trim() === "") {
        issues.push(issue("CHOICE_MISSING", "error", num,
          `Thiếu lựa chọn ${label}.`,
          `Không tìm thấy nội dung cho nhãn ${label} (loại câu: ${questionType}).`,
          `Bổ sung lựa chọn ${label} hoặc sửa nhãn bị đánh sai.`));
      }
    }
  });
  return issues;
}

// Quét text thô: LABEL_DUP (error), CHOICE_EMPTY (error), OPT_EXTRA/OPT_BAD_FORMAT (info/warning).
// Dùng splitQuestionBlocks dùng chung với parser để block khớp câu đã parse.
import { contentBlocks, blockNumber } from "../blocks.js";
export function checkRawOptionProblems(examText = "", { questionType = "single" } = {}) {
  const issues = [];
  const text = String(examText ?? "");
  if (!text.trim()) return issues;
  const blocks = contentBlocks(text); // block có nội dung, khớp câu đã parse
  blocks.forEach((block, bi) => {
    const num = blockNumber(block, bi + 1);
    const seen = new Map();
    const blockLines = block.split("\n");
    const hasUpperChoices = /(?:^|[\s.(])[A-D][\.\)](?:\s+\S|[0-9\\$([{+\-−]|d:|[a-z](?=[=<>≤≥≠∈·+\-−*\/^(:])|[A-ZÀ-ỸĐ])/u.test(block);
    const lowerLabelCount = ["a", "b", "c", "d"].filter((ch) =>
      new RegExp(`(?:^|\\n)\\s*(?:[(（]?${ch}[)）.\\-:)]\\s+)`, "m").test(block)
    ).length;
    const useLower = !hasUpperChoices && lowerLabelCount >= 2;
    const labelRegex = useLower
      ? /^(?:[(（]([A-Za-z])[)）]|\[([A-Za-z])\]|([A-Za-z])[.)\-:])(?:\s+(.*)|$)$/
      : /^(?:[(（]([A-Z])[)）]|\[([A-Z])\]|([A-Z])[.)\-:])(?:\s+(.*)|$)$/;
    const badFmtRegex = useLower
      ? /^(?:[(（][A-Fa-f][)）]|\[[A-Fa-f]\]|[A-Fa-f][.):](?!\\))\S/
      : /^(?:[(（][A-F][)）]|\[[A-F]\]|[A-F][.):](?!\\))\S/;
    for (let li = 0; li < blockLines.length; li++) {
      const t = blockLines[li].trim();
      if (!t) continue;
      // Gặp tiêu đề Chương/Phần kế tiếp sau khi đã đọc phương án -> dừng để không quét nhầm "A. YÊU CẦU CẦN ĐẠT" hay "B. READING"
      if (seen.size > 0 && /^(?:phần\s+[IVX0-9]+|chương\s+[IVX0-9]+|hướng\s*dẫn\s*chấm|đáp\s*án\b|[A-D]\.\s*(?:trắc\s*nghiệm|tự\s*luận|language\s+focus|reading|writing|listening|speaking|phonetics|vocabulary|grammar|use\s+of\s+english)\b)/i.test(t)) break;
      // dòng đáp án/lời giải: bỏ qua, do answer.js xử lý
      if (/^(đáp án|dap an|answer|lời giải|loi giai)/i.test(t)) continue;
      // Nhiệt độ bị vỡ dòng PDF: "113\no\nC." -> chữ "C." là độ C, không phải nhãn phương án C
      let prevNonEmpty = "";
      for (let p = li - 1; p >= 0; p--) {
        if (blockLines[p].trim()) { prevNonEmpty = blockLines[p].trim(); break; }
      }
      if (/^C(?:[.)]|\s|$)/i.test(t) && /(?:^|\d\s*)(?:0|o|°)$/.test(prevNonEmpty)) continue;
      const m = t.match(labelRegex);
      if (!m) {
        // dòng bắt đầu giống nhãn A-F nhưng dính liền nội dung, vd "A.xyz" không cách (không bắt nhầm "(g)" trạng thái khí)
        if (badFmtRegex.test(t)) {
          issues.push(issue("OPT_BAD_FORMAT", "warning", num,
            "Dòng lựa chọn sai định dạng (thiếu khoảng trắng sau nhãn).",
            `Dòng: "${t.slice(0, 60)}"`,
            "Viết dạng “A. nội dung” để máy tách chắc chắn; vẫn đọc được bằng mắt nên chỉ cảnh báo."));
        }
        continue;
      }
      const label = (m[1] || m[2] || m[3]).toUpperCase();
      if (!/^[A-F]$/.test(label)) continue; // nhãn ngoài A-F: không kết luận
      const body = (m[4] || "").trim();
      // nhãn E/F ở loại single: có thể là đề 5-6 lựa chọn hợp lệ -> info, không kết luận sai
      if ((label === "E" || label === "F") && questionType === "single" && body) {
        issues.push(issue("OPT_EXTRA", "info", num,
          `Câu có thêm lựa chọn ${label} ngoài A-D.`,
          `Dòng: "${t.slice(0, 60)}"`,
          "Nếu đề cố ý 5-6 lựa chọn thì bỏ qua; nếu gõ nhầm nhãn thì sửa."));
        continue;
      }
      if (seen.has(label)) {
        issues.push(issue("LABEL_DUP", "error", num,
          `Nhãn lựa chọn ${label} bị lặp trong cùng câu.`,
          `Nhãn ${label} xuất hiện ${seen.get(label) + 1} lần.`,
          "Đánh lại nhãn liên tục (A, B, C, D...) — máy chỉ giữ lại lựa chọn đầu tiên."));
        seen.set(label, seen.get(label) + 1);
      } else {
        seen.set(label, 1);
        if (!body) {
          // Trong PDF công thức, nhãn 'A.' có thể đứng riêng 1 dòng rồi nội dung công thức nằm ở các dòng ngay dưới trước 'B.'
          let hasCont = false;
          for (let k = li + 1; k < blockLines.length; k++) {
            const nt = blockLines[k].trim();
            if (!nt) continue;
            if (labelRegex.test(nt) || /^(đáp án|dap an|answer|lời giải|loi giai)/i.test(nt)) break;
            hasCont = true;
            break;
          }
          if (!hasCont) {
            issues.push(issue("CHOICE_EMPTY", "error", num,
              `Lựa chọn ${label} không có nội dung.`,
              `Dòng "${t}" chỉ có nhãn.`,
              "Bổ sung nội dung cho lựa chọn hoặc xóa nhãn thừa."));
          }
        }
      }
    }
  });
  return issues;
}
