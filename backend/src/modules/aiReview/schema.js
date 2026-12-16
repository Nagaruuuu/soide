// Schema phát hiện của AI Reviewer. confidence KHÔNG có trong schema v1:
// chưa hiệu chỉnh thì không bịa điểm số (ghi rõ ở meta response).
export const ISSUE_TYPES = [
  "AMBIGUOUS", // mơ hồ / nhiều cách hiểu
  "MISSING_DATA", // thiếu dữ kiện, không trả lời duy nhất được
  "MULTI_VALID", // nhiều đáp án hợp lý tùy cách hiểu (kèm điều kiện)
  "MISMATCH_OPTIONS", // câu hỏi lệch với các lựa chọn
  "WRONG_KEY", // đáp án/lời giải có dấu hiệu sai kiến thức (nghi vấn, không khẳng định tuyệt đối)
  "OUT_OF_SCOPE", // có thể vượt phạm vi kiến thức đã cung cấp
  "CONTRADICTION", // dữ kiện mâu thuẫn / lỗi logic
];

export const SEVERITIES = ["high", "medium", "low"];

function coerceQuestionNumber(v) {
  if (Number.isInteger(v) && v > 0) return v;
  if (typeof v === "string" && /^\s*\d+\s*$/.test(v)) {
    const n = Number(v.trim());
    return Number.isInteger(n) && n > 0 ? n : null;
  }
  return null;
}

export function validateAiFinding(o) {
  const ok = o && typeof o === "object"
    && ISSUE_TYPES.includes(o.issueType)
    && SEVERITIES.includes(o.severity)
    && typeof o.evidence === "string" && o.evidence.trim().length > 0
    && typeof o.explanation === "string" && o.explanation.trim().length > 0
    && typeof o.suggestion === "string"
    && (o.reference === undefined || typeof o.reference === "string");
  if (!ok) {
    const e = new Error("AI trả JSON sai schema review.");
    e.code = "LLM_BAD_JSON"; e.retryable = true;
    throw e;
  }
  if ("confidence" in o) delete o.confidence; // cấm điểm số chưa hiệu chỉnh
  const qn = coerceQuestionNumber(o.questionNumber);
  return {
    ...(qn ? { questionNumber: qn } : {}),
    issueType: o.issueType,
    severity: o.severity,
    evidence: o.evidence.trim().slice(0, 500),
    explanation: o.explanation.trim().slice(0, 1000),
    suggestion: String(o.suggestion ?? "").trim().slice(0, 500),
    ...(o.reference && String(o.reference).trim() ? { reference: String(o.reference).trim().slice(0, 200) } : {}),
  };
}

// Parse envelope: { "findings": [...] } hoặc [...] trần. Không có cảnh báo là hợp lệ.
export function parseAiResponse(text) {
  const cleaned = String(text ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  let obj;
  let parsedOk = false;
  try {
    obj = JSON.parse(cleaned);
    parsedOk = true;
  } catch {
    const a = cleaned.indexOf("{");
    const b = cleaned.lastIndexOf("}");
    if (a >= 0 && b > a) {
      try {
        obj = JSON.parse(cleaned.slice(a, b + 1));
        parsedOk = true;
      } catch { /* thử fallback mảng */ }
    }
    if (!parsedOk) {
      const la = cleaned.indexOf("[");
      const lb = cleaned.lastIndexOf("]");
      if (la >= 0 && lb > la) {
        try {
          obj = JSON.parse(cleaned.slice(la, lb + 1));
          parsedOk = true;
        } catch { /* rơi xuống báo lỗi */ }
      }
    }
  }
  if (!parsedOk) {
    const e = new Error("AI trả JSON sai định dạng.");
    e.code = "LLM_BAD_JSON"; e.retryable = true;
    throw e;
  }
  const arr = Array.isArray(obj) ? obj : (obj && typeof obj === "object" ? obj.findings : null);
  if (!Array.isArray(arr)) {
    const e = new Error("AI trả JSON thiếu mảng findings.");
    e.code = "LLM_BAD_JSON"; e.retryable = true;
    throw e;
  }
  return arr.slice(0, 5).map(validateAiFinding);
}
