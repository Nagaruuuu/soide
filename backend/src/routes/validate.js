// POST /api/validate — Rule-based Question Validator (không AI).
// Body: { exam_text? | questions[]?, questionType?, hasAnswerKey?, expectedLabels?,
//         expectedCount?, expectedTotal?, scores?, answerKey? }
import { Router } from "express";
import { validateExam } from "../modules/validator/validate.js";
import { parseExamText } from "../modules/parser/parser.js";

const r = Router();

r.post("/validate", (req, res, next) => {
  try {
    const b = req.body ?? {};
    if (b.exam_text != null && typeof b.exam_text !== "string") {
      return res.status(400).json({ error_code: "BAD_REQUEST", message_vi: "exam_text phải là chuỗi văn bản.", retryable: false });
    }
    if (b.questions != null && !Array.isArray(b.questions)) {
      return res.status(400).json({ error_code: "BAD_REQUEST", message_vi: "questions phải là mảng câu hỏi.", retryable: false });
    }
    const text = typeof b.exam_text === "string" ? b.exam_text : "";
    if (text.length > 20_000) {
      return res.status(413).json({ error_code: "INPUT_TOO_LONG", message_vi: "Nội dung quá dài (tối đa ~20.000 ký tự).", retryable: false });
    }
    if (Array.isArray(b.questions)) {
      if (b.questions.length > 50) {
        return res.status(413).json({ error_code: "INPUT_TOO_LONG", message_vi: "Tối đa 50 câu/lần.", retryable: false });
      }
      if (b.questions.some((q) => !q || typeof q !== "object" || Array.isArray(q))) {
        return res.status(400).json({ error_code: "BAD_REQUEST", message_vi: "Mỗi phần tử trong questions phải là đối tượng hợp lệ.", retryable: false });
      }
      if (JSON.stringify(b.questions).length > 20_000) {
        return res.status(413).json({ error_code: "INPUT_TOO_LONG", message_vi: "Nội dung questions quá dài (tối đa ~20.000 ký tự).", retryable: false });
      }
    }
    if (!text.trim() && !(Array.isArray(b.questions) && b.questions.length)) {
      return res.status(400).json({ error_code: "INPUT_EMPTY", message_vi: "Cần exam_text hoặc questions[].", retryable: false });
    }
    let resolvedQuestions = Array.isArray(b.questions) ? b.questions.slice(0, 50) : [];
    if (!resolvedQuestions.length && text.trim()) {
      const parsed = parseExamText(text);
      if (parsed.length > 50) {
        resolvedQuestions = parsed.slice(0, 50);
      }
    }
    const out = validateExam({
      exam_text: text,
      questions: resolvedQuestions,
      questionType: b.questionType || "single",
      hasAnswerKey: b.hasAnswerKey === true,
      expectedLabels: b.expectedLabels,
      expectedCount: b.expectedCount ?? null,
      expectedTotal: b.expectedTotal ?? null,
      scores: b.scores ?? null,
      answerKey: b.answerKey ?? null,
    });
    res.json(out);
  } catch (e) { next(e); }
});

export default r;
