// Gemini Structured Outputs (`generationConfig.responseSchema`) chuẩn cho mọi vai trò AI.
// Giảm tỷ lệ lỗi schema/JSON (retry) về ~0% và chuẩn hóa trường bắt buộc ngay từ lượt gọi đầu tiên.

const CONF_ENUM = ["thấp", "vừa", "cao"];
const SEV_ENUM = ["blocker", "review", "hint", "ok"];

export const SCHEMA_SOLVER_MCQ = {
  type: "OBJECT",
  properties: {
    answer: { type: "STRING", enum: ["A", "B", "C", "D", ""] },
    steps: { type: "STRING" },
    confidence: { type: "STRING", enum: CONF_ENUM },
    isQuestion: { type: "BOOLEAN" },
  },
  required: ["answer", "steps", "confidence", "isQuestion"],
};

export const SCHEMA_SOLVER_TRUE_FALSE = {
  type: "OBJECT",
  properties: {
    answer: { type: "STRING" },
    steps: { type: "STRING" },
    confidence: { type: "STRING", enum: CONF_ENUM },
    isQuestion: { type: "BOOLEAN" },
  },
  required: ["answer", "steps", "confidence", "isQuestion"],
};

export const SCHEMA_SOLVER_ESSAY = {
  type: "OBJECT",
  properties: {
    answer: { type: "STRING" },
    steps: { type: "STRING" },
    confidence: { type: "STRING", enum: CONF_ENUM },
    isQuestion: { type: "BOOLEAN" },
  },
  required: ["answer", "steps", "confidence", "isQuestion"],
};

export const SCHEMA_ARGUE = {
  type: "OBJECT",
  properties: {
    category: { type: "STRING" },
    evidence: { type: "STRING" },
    suggested_answer: { type: "STRING" },
    fix_suggestion: { type: "STRING" },
    severity: { type: "STRING", enum: SEV_ENUM },
    confidence: { type: "STRING", enum: CONF_ENUM },
    isQuestion: { type: "BOOLEAN" },
  },
  required: ["category", "evidence", "suggested_answer", "fix_suggestion", "severity", "confidence", "isQuestion"],
};

export const SCHEMA_INDEPENDENT_SOLVER = {
  type: "OBJECT",
  properties: {
    questionNumber: { type: "INTEGER" },
    isQuestion: { type: "BOOLEAN" },
    status: {
      type: "STRING",
      enum: ["solved", "ambiguous", "insufficient_information", "unsupported", "failed"],
    },
    answer: { type: "STRING", nullable: true },
    reasoningSummary: { type: "STRING" },
    assumptions: { type: "ARRAY", items: { type: "STRING" } },
    alternativeAnswers: { type: "ARRAY", items: { type: "STRING" } },
    verificationMethod: { type: "STRING", enum: ["computed", "reference", "model-reasoning"] },
    warnings: { type: "ARRAY", items: { type: "STRING" } },
  },
  required: ["isQuestion", "status", "answer", "reasoningSummary", "verificationMethod"],
};

export const SCHEMA_ADJUDICATOR = {
  type: "OBJECT",
  properties: {
    verdict: { type: "STRING", enum: ["teacher_correct", "alternative_correct", "inconclusive"] },
    suggested_answer: { type: "STRING" },
    evidence_vi: { type: "STRING" },
    citation: { type: "STRING" },
  },
  required: ["verdict", "suggested_answer", "evidence_vi", "citation"],
};

function batchWrapper(itemSchema) {
  return {
    type: "OBJECT",
    properties: {
      items: {
        type: "ARRAY",
        items: {
          type: "OBJECT",
          properties: {
            id: { type: "STRING" },
            ...itemSchema.properties,
          },
          required: ["id", ...itemSchema.required],
        },
      },
    },
    required: ["items"],
  };
}

export const SCHEMA_BATCH_SOLVER_MCQ = batchWrapper(SCHEMA_SOLVER_MCQ);
export const SCHEMA_BATCH_SOLVER_TRUE_FALSE = batchWrapper(SCHEMA_SOLVER_TRUE_FALSE);
export const SCHEMA_BATCH_SOLVER_ESSAY = batchWrapper(SCHEMA_SOLVER_ESSAY);
export const SCHEMA_BATCH_INDEPENDENT_SOLVER = batchWrapper(SCHEMA_INDEPENDENT_SOLVER);
