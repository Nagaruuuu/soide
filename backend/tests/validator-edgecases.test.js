import test from "node:test";
import assert from "node:assert/strict";
import { validateExam } from "../src/modules/validator/validate.js";
import { safeArithEval, checkArithmetic } from "../src/modules/validator/rules/arithmetic.js";
import { runRules, CATEGORY_TITLES, dupSimilarity } from "../src/modules/rules/rules.js";

test("validateExam: decimal numbering 1.1..1.10 emits 0 NUM_GAP warnings", () => {
  const lines = [];
  for (let i = 1; i <= 10; i++) {
    lines.push(`1.${i} Câu hỏi số 1.${i}?`, "A. 1", "B. 2", "C. 3", "D. 4");
  }
  const out = validateExam({ exam_text: lines.join("\n"), questionType: "single", hasAnswerKey: false });
  assert.equal(out.validatedQuestions, 10);
  const gaps = out.issues.filter((i) => i.ruleId === "NUM_GAP");
  assert.equal(gaps.length, 0, JSON.stringify(gaps));
});

test("validateExam: Vietnamese answer strings ('A và B', 'Đúng', 'Sai') do not invent bogus letters V/U/N/G/S/I", () => {
  const out = validateExam({
    questionType: "multi",
    hasAnswerKey: true,
    questions: [
      { _num: 1, content: "Chọn?", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4", expected_answer: "A và B" },
    ],
  });
  assert.equal(out.issues.filter((i) => i.ruleId === "ANS_INVALID" && i.severity === "error").length, 0, JSON.stringify(out.issues));

  const rawOut = validateExam({
    exam_text: "Câu 1: Đúng hay sai?\na) Ý 1\nb) Ý 2\nc) Ý 3\nd) Ý 4\nĐáp án: Đúng",
    questionType: "true_false",
    hasAnswerKey: true,
  });
  assert.equal(rawOut.issues.filter((i) => i.ruleId === "ANS_INVALID" && i.severity === "error").length, 0, JSON.stringify(rawOut.issues));
});

test("validateExam: mixed Section I key 1:A does not apply onto Section II true_false Câu 1", () => {
  const txt = [
    "PHẦN I. Trắc nghiệm.",
    "Câu 1: 1+1=?",
    "A. 1", "B. 2", "C. 3", "D. 4",
    "PHẦN II. Câu trắc nghiệm đúng sai.",
    "Câu 1: Khẳng định sau:",
    "a) 1+1=2", "b) 2+2=4", "c) 3+3=6", "d) 4+4=8",
    "Đáp án",
    "1B",
  ].join("\n");
  const out = validateExam({ exam_text: txt, questionType: "mixed", hasAnswerKey: true });
  const tfAnsInvalid = out.issues.filter((i) => i.ruleId === "ANS_INVALID");
  assert.equal(tfAnsInvalid.length, 0, JSON.stringify(tfAnsInvalid));
});

test("arithmetic: optNumber parses fractions '1/2' as 0.5 and safeArithEval avoids modulo on '100% - 20'", () => {
  assert.equal(safeArithEval("100% - 20"), null);
  const res = checkArithmetic([
    { _num: 1, content: "Tính 1/2?", opt_a: "1/2", opt_b: "1/4", opt_c: "2/3", opt_d: "1", expected_answer: "A" },
  ]);
  assert.equal(res.issues.length, 0, JSON.stringify(res.issues));
});

test("rules: cosineTokens handles 'constructor'/'toString' without NaN and CATEGORY_TITLES has mo_ho_soft/lech_do_dai", () => {
  const sim = dupSimilarity("constructor toString valueOf", "constructor toString valueOf");
  assert.ok(Number.isFinite(sim) && sim > 0.99, `Expected ~1, got ${sim}`);
  assert.ok(CATEGORY_TITLES.mo_ho_soft, "Missing CATEGORY_TITLES.mo_ho_soft");
  assert.ok(CATEGORY_TITLES.lech_do_dai, "Missing CATEGORY_TITLES.lech_do_dai");

  const f = runRules(
    { content: "Có thể chọn phương án nào?", opt_a: "A", opt_b: "B", opt_c: "C", opt_d: "Mô tả rất dài để kiểm tra độ lệch độ dài giữa các phương án trắc nghiệm" },
    { subject: "Tin học", grade: "10", has_answer: 0 }
  );
  assert.ok(!f.some((x) => x.category === "leech_do_dai"), "Old typo leech_do_dai still emitted");
});

test("validateExam: decimal numbering 1.1..1.10 with trailing answer table emits 0 ANS_REF_MISSING errors", () => {
  const txt = [
    "1.1 Thủ đô của Pháp là?",
    "A. Paris", "B. Lyon", "C. Nice", "D. Marseille",
    "1.10 Thủ đô của Nhật Bản là?",
    "A. Osaka", "B. Tokyo", "C. Kyoto", "D. Kobe",
    "Đáp án:",
    "1.1: A",
    "1.10: B",
  ].join("\n");
  const out = validateExam({ exam_text: txt, questionType: "single" });
  const refMissing = out.issues.filter((i) => i.ruleId === "ANS_REF_MISSING");
  assert.equal(refMissing.length, 0, JSON.stringify(refMissing));
});
