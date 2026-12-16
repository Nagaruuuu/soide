import test from "node:test";
import assert from "node:assert/strict";
import { initDb } from "../src/db/db.js";
import { parseExamText, stripExamRubricFooter, detectQuestionKind } from "../src/modules/parser/parser.js";
import { parseExamWithAI } from "../src/modules/parser/aiParser.js";
import { validateExam } from "../src/modules/validator/validate.js";
import { contentBlocks, blockNumber } from "../src/modules/validator/blocks.js";
import { questionFingerprint, normalizeText } from "../src/modules/validator/normalize.js";
import { checkRawAnswers } from "../src/modules/validator/rules/answer.js";
import { checkArithmetic } from "../src/modules/validator/rules/arithmetic.js";
import { checkRawOptionProblems } from "../src/modules/validator/rules/choices.js";
import { checkExactDuplicates, checkNearDuplicates } from "../src/modules/validator/rules/duplicate.js";
import { checkNumbering, parseAnswerTable } from "../src/modules/validator/rules/format.js";
import { classifyCognitiveLevel, matchQuestionChapter, analyzeExamMatrix } from "../src/modules/matrix/cv7991.js";
import { runRules, CATEGORY_TITLES, dupSimilarity } from "../src/modules/rules/rules.js";

initDb();

// ==================== 1. PARSER.JS ====================

test("1a. parser: unnumbered blank-line-separated MCQs split properly even with admin headers", () => {
  const txt = [
    "TRƯỜNG THPT NGUYỄN DU",
    "ĐỀ KIỂM TRA GIỮA KÌ I",
    "MÔN: TIN HỌC",
    "",
    "Thủ đô của Việt Nam là thành phố nào?",
    "A. Hà Nội",
    "B. Huế",
    "C. Đà Nẵng",
    "D. Cần Thơ",
    "",
    "",
    "",
    "Thiết bị nào là thiết bị xuất?",
    "A. Bàn phím",
    "B. Chuột",
    "C. Màn hình",
    "D. Máy quét",
    "",
    "Một byte bằng bao nhiêu bit?",
    "A. 4",
    "B. 8",
    "C. 16",
    "D. 32",
  ].join("\n");
  const qs = parseExamText(txt);
  assert.equal(qs.length, 3, `Expected 3 questions, got ${qs.length}: ${JSON.stringify(qs)}`);
  assert.match(qs[0].content, /Thủ đô/);
  assert.equal(qs[0].opt_d, "Cần Thơ");
  assert.match(qs[1].content, /Thiết bị xuất|thiết bị xuất/i);
  assert.equal(qs[1].opt_c, "Màn hình");
  assert.match(qs[2].content, /Một byte/);
  assert.equal(qs[2].opt_b, "8");
});

test("1b. parser: decimals followed by SI/IT/currency units or single uppercase letters do not split questions", () => {
  const txt = [
    "Câu 1: Một mạch điện có hiệu điện thế 12.5 V, dòng điện 2.5 A và công suất 2.5 W. Lực tác dụng 2.5 N sinh công 4.2 J. Dung lượng ổ cứng 16.5 GB, giá 99.5 USD (hoặc 2500.5 VND), quãng đường 3.5 Km, tần số 50.5 Hz, điện trở 12.5 Ω?",
    "A. 12.5 V",
    "B. 2.5 W",
    "C. 4.2 J",
    "D. 16.5 GB",
    "Câu 2: Theo chuẩn IEEE 802.11 Wi-Fi hoạt động ở băng tần 2.4 GHz. Cho đường tròn bán kính 2.5 R và điện áp",
    "12.5 V trên tải có dòng điện 2.5 A. Tính công suất?",
    "A. 10 W",
    "B. 20 W",
    "C. 31.25 W",
    "D. 40 W",
  ].join("\n");
  const qs = parseExamText(txt);
  assert.equal(qs.length, 2, `Expected 2 questions, got ${qs.length}: ${JSON.stringify(qs)}`);
  assert.ok(qs[0].content.includes("12.5 V"));
  assert.ok(qs[0].content.includes("2.5 W"));
  assert.ok(qs[0].content.includes("4.2 J"));
  assert.ok(qs[0].content.includes("2.5 N"));
  assert.ok(qs[0].content.includes("16.5 GB"));
  assert.ok(qs[1].content.includes("802.11 Wi-Fi"));
  assert.ok(qs[1].content.includes("2.5 R"));
  assert.ok(qs[1].content.includes("12.5 V"));
  assert.ok(qs[1].content.includes("2.5 A."));
});

test("1c. parser: stripExamRubricFooter does not truncate at '--- HẾT PHẦN I ---' when PHẦN II follows", () => {
  const txt = [
    "PHẦN I. TRẮC NGHIỆM",
    "Câu 1: Đơn vị cơ bản nhất để đo lượng thông tin trong máy tính là gì?",
    "A. Bit",
    "B. Byte",
    "C. Kilobyte",
    "D. Megabyte",
    "Câu 2: Hệ nhị phân sử dụng những chữ số nào sau đây để biểu diễn dữ liệu?",
    "A. 0 và 1",
    "B. 1 và 2",
    "C. 0 đến 9",
    "D. A đến F",
    "--- HẾT PHẦN I ---",
    "PHẦN II. TỰ LUẬN",
    "Câu 1: Trình bày vai trò của hệ điều hành trong máy tính.",
    "--- HẾT ---",
    "ĐÁP ÁN:",
    "1A 2A",
  ].join("\n");
  const stripped = stripExamRubricFooter(txt);
  assert.ok(stripped.includes("PHẦN II. TỰ LUẬN"), "PHẦN II was truncated!");
  assert.ok(stripped.includes("vai trò của hệ điều hành"), "Part II question was truncated!");
  assert.ok(!stripped.includes("1A 2A"), "Trailing answer key after final HẾT should still be stripped");
  const qs = parseExamText(txt);
  assert.equal(qs.length, 3);
  assert.match(qs[2].content, /vai trò của hệ điều hành/);
});

test("1d. parser: explanation regex does not swallow C/D options or essay continuation on mid-sentence 'hướng dẫn.' / 'giải thích.'", () => {
  const qOpt = parseExamText([
    "Câu 1: Vai trò của tài liệu kỹ thuật là gì?",
    "A. Chỉ dùng để trang trí",
    "B. Cung cấp hướng dẫn.",
    "C. Không có tác dụng",
    "D. Làm tăng chi phí",
  ].join("\n"));
  assert.equal(qOpt.length, 1);
  assert.equal(qOpt[0].opt_b, "Cung cấp hướng dẫn.");
  assert.equal(qOpt[0].opt_c, "Không có tác dụng");
  assert.equal(qOpt[0].opt_d, "Làm tăng chi phí");
  assert.equal(qOpt[0].explanation, "");

  const qEssay = parseExamText([
    "Câu 1: Hãy giải thích.",
    "Vì sao băng nổi trên mặt nước?",
  ].join("\n"));
  assert.equal(qEssay.length, 1);
  assert.ok(qEssay[0].content.includes("Vì sao băng nổi trên mặt nước?"), `Got: ${JSON.stringify(qEssay[0])}`);
  assert.equal(qEssay[0].explanation, "");

  const qInlineAfterExp = parseExamText([
    "Câu 1: Hãy chọn đáp án đúng.",
    "Giải thích:",
    "A. Phương án 1  B. Phương án 2  C. Phương án 3  D. Phương án 4",
  ].join("\n"));
  assert.equal(qInlineAfterExp.length, 1);
  assert.equal(qInlineAfterExp[0].opt_a, "Phương án 1");
  assert.equal(qInlineAfterExp[0].opt_d, "Phương án 4");
  assert.equal(qInlineAfterExp[0].explanation, "");

  const qRealExp = parseExamText([
    "Câu 1: 1 + 1 = ?",
    "A. 1",
    "B. 2",
    "C. 3",
    "D. 4",
    "Đáp án: B",
    "Lời giải: Vì 1 + 1 = 2.",
  ].join("\n"));
  assert.equal(qRealExp[0].explanation, "Vì 1 + 1 = 2.");
});

test("1e. parser: cleanLines does not break before options on 'Choose the best answer' / 'Read the following'", () => {
  const qs = parseExamText([
    "Câu 1.",
    "Choose the best answer: She ___ to school every day.",
    "A. go",
    "B. goes",
    "C. going",
    "D. gone",
  ].join("\n"));
  assert.equal(qs.length, 1);
  assert.match(qs[0].content, /Choose the best answer: She ___ to school every day\./);
  assert.equal(qs[0].opt_a, "go");
  assert.equal(qs[0].opt_b, "goes");
  assert.equal(qs[0].opt_d, "gone");
});

test("1f. parser & blocks: bare leading numbers without delimiter ('2 + 2 = ?', '1945 là năm nào?') stay intact", () => {
  const q1 = parseExamText("2 + 2 = ?\nA. 3\nB. 4\nC. 5\nD. 6");
  assert.equal(q1.length, 1);
  assert.equal(q1[0].content, "2 + 2 = ?");
  assert.equal(q1[0].ord, undefined);
  assert.equal(blockNumber("2 + 2 = ?\nA. 3", 99), 99);

  const q2 = parseExamText("1945 là năm nào?\nA. Năm kết thúc CTTG II\nB. 1954\nC. 1975\nD. 1930");
  assert.equal(q2.length, 1);
  assert.equal(q2[0].content, "1945 là năm nào?");
  assert.equal(q2[0].ord, undefined);
  assert.equal(blockNumber("1945 là năm nào?", 77), 77);

  const qEssay = parseExamText("PHẦN II. TỰ LUẬN\n1945 là năm diễn ra sự kiện lịch sử nào?");
  assert.equal(qEssay.length, 1);
  assert.equal(qEssay[0].content, "1945 là năm diễn ra sự kiện lịch sử nào?");
});

test("1g. parser: splitInlineOptions ignores 'A-B'/'B-C'/'C-D' in stem and prefers last valid A..D group", () => {
  const qHyphen = parseExamText([
    "Câu 1: Đoạn thẳng A-B, B-C, C-D tạo thành đường gấp khúc khép kín khi nào?",
    "A. Khi D trùng A  B. Khi A trùng B  C. Khi B trùng C  D. Luôn khép kín",
  ].join("\n"));
  assert.equal(qHyphen.length, 1);
  assert.ok(qHyphen[0].content.includes("A-B, B-C, C-D"), `Got content: ${qHyphen[0].content}`);
  assert.equal(qHyphen[0].opt_a, "Khi D trùng A");
  assert.equal(qHyphen[0].opt_d, "Luôn khép kín");

  const qFalseA = parseExamText([
    "Câu 1: Cho tam giác ABC vuông tại A. Biết AB = 3 cm, AC = 4 cm. Độ dài BC bằng?",
    "A. 3 cm  B. 4 cm  C. 5 cm  D. 6 cm",
  ].join("\n"));
  assert.equal(qFalseA.length, 1);
  assert.ok(qFalseA[0].content.includes("vuông tại A."), `Got content: ${qFalseA[0].content}`);
  assert.equal(qFalseA[0].opt_a, "3 cm");
  assert.equal(qFalseA[0].opt_b, "4 cm");
  assert.equal(qFalseA[0].opt_c, "5 cm");
  assert.equal(qFalseA[0].opt_d, "6 cm");
});

test("1h. parser: curSection timing does not mislabel last question of Phần I when Phần II trails inside same chunk", () => {
  // Trailing non-standard section line without newline break before it or attached in chunk:
  // "A. PHẦN TỰ LUẬN" does not match splitRe only if it's e.g. "I. TRẮC NGHIỆM" -> "II. PHẦN ĐÚNG SAI"
  // Actually test "Phần trắc nghiệm:" / "A. PHẦN TỰ LUẬN" which detectSectionMeta matches while splitRe may keep in chunk
  const txt = [
    "PHẦN I. TRẮC NGHIỆM",
    "Câu 1: 1+1=?",
    "A. 1 B. 2 C. 3 D. 4",
    "Câu 2: 2+2=?",
    "A. 2 B. 3 C. 4 D. 5",
    "A. PHẦN TỰ LUẬN",
    "Câu 2: Trình bày khái niệm mạng máy tính.",
  ].join("\n");
  const qs = parseExamText(txt);
  assert.equal(qs.length, 3);
  assert.ok(!qs[1].content.includes("[Tự luận"), `Last Q of Phần I mislabeled: ${qs[1].content}`);
  assert.ok(!qs.warnings.some((w) => w.includes("Trùng số câu 2")), `False dup warning: ${JSON.stringify(qs.warnings)}`);
});

test("1i. parser: hasExplicitCauBai from Part I does not merge bare '1.'/'2.' essay questions in Part II", () => {
  const txt = [
    "PHẦN I. TRẮC NGHIỆM",
    "Câu 1: 1 + 1 bằng mấy?",
    "A. 1  B. 2  C. 3  D. 4",
    "PHẦN II. TỰ LUẬN",
    "1. Trình bày khái niệm hệ điều hành.",
    "2. Nêu ưu điểm của mạng không dây.",
  ].join("\n");
  const qs = parseExamText(txt);
  assert.equal(qs.length, 3, `Expected 3 questions, got ${qs.length}: ${JSON.stringify(qs)}`);
  assert.match(qs[1].content, /hệ điều hành/);
  assert.match(qs[2].content, /mạng không dây/);
});

test("1j. parser: reflowPdfLines does not glue geometric point/variable at EOL ('vuông tại A\\nbiết')", () => {
  const qs = parseExamText([
    "Câu 1: Cho tam giác ABC vuông tại A",
    "biết AB = 3cm và cạnh B",
    "cắt đường thẳng d.",
    "A. 1",
    "B. 2",
    "C. 3",
    "D. 4",
  ].join("\n"));
  assert.equal(qs.length, 1);
  assert.ok(qs[0].content.includes("vuông tại A biết"), `Glued wrongly: ${qs[0].content}`);
  assert.ok(!qs[0].content.includes("Abiết"), `Glued Abiết: ${qs[0].content}`);
  assert.ok(qs[0].content.includes("cạnh B cắt"), `Glued wrongly: ${qs[0].content}`);
});

test("1k. parser: detectQuestionKind Unicode boundary for 'đáp án' and GDPT 2018 true_false detection", () => {
  assert.equal(
    detectQuestionKind({
      content: "Đáp án nào phù hợp cho nhận định đúng - sai sau?",
      opt_a: "A1", opt_b: "B2", opt_c: "C3", opt_d: "D4",
    }),
    "mcq",
  );
  assert.equal(
    detectQuestionKind({
      content: "Trong mỗi ý a), b), c), d) ở mỗi câu, thí sinh chọn đúng hoặc sai.",
      opt_a: "Mệnh đề 1", opt_b: "Mệnh đề 2", opt_c: "Mệnh đề 3", opt_d: "Mệnh đề 4",
    }),
    "true_false",
  );
  assert.equal(
    detectQuestionKind({
      content: "Xét các phát biểu sau, cho biết mỗi ý đúng hoặc sai:",
      opt_a: "Ý 1", opt_b: "Ý 2", opt_c: "Ý 3", opt_d: "Ý 4",
    }),
    "true_false",
  );
});

// ==================== 2. AIPARSER.JS ====================

test("2. aiParser: forwards flat usage to onUsage, preserves short_answer case, whitelists question_kind", async () => {
  let receivedUsage = null;
  const mockFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              questions: [
                { content: "1+1=?", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4", expected_answer: "b", question_kind: "mcq" },
                { content: "Công thức muối ăn?", opt_a: "", opt_b: "", opt_c: "", opt_d: "", expected_answer: "NaCl", question_kind: "short_answer" },
                { content: "Giải phương trình 2x = 4", opt_a: "", opt_b: "", opt_c: "", opt_d: "", expected_answer: "x = 2", question_kind: "invalid_kind_xyz" },
              ],
            }),
          }],
        },
      }],
      usageMetadata: { promptTokenCount: 123, candidatesTokenCount: 45, cachedContentTokenCount: 10 },
    }),
  });
  const qs = await parseExamWithAI("dummy exam text", {
    subject: "Hóa học",
    cfg: { hasKey: true, apiKey: "k", model: "gemini-2.5-flash-lite", baseUrl: "https://example.com", timeoutMs: 5000, fetch: mockFetch },
    onUsage: (u) => { receivedUsage = u; },
  });
  assert.ok(receivedUsage, "onUsage was not called with usage object");
  assert.equal(receivedUsage.inputTokens, 123);
  assert.equal(receivedUsage.outputTokens, 45);
  assert.equal(receivedUsage.cachedInputTokens, 10);
  assert.equal(typeof receivedUsage.latencyMs, "number");

  assert.equal(qs.length, 3);
  assert.equal(qs[0].expected_answer, "B");
  assert.equal(qs[0].question_kind, "mcq");
  assert.equal(qs[1].expected_answer, "NaCl");
  assert.equal(qs[1].question_kind, "short_answer");
  assert.equal(qs[2].expected_answer, "x = 2");
  assert.ok(new Set(["mcq", "true_false", "short_answer", "essay"]).has(qs[2].question_kind), `Invalid kind leaked: ${qs[2].question_kind}`);
});

// ==================== 3. BLOCKS.JS & FORMAT.JS ====================

test("3a. blocks & format: multi-line section instruction blocks / outline blocks do not cause contentBlocks mismatch or false NUM_DUP", () => {
  const txt = [
    "MA TRẬN ĐỀ KIỂM TRA",
    "1. Chủ đề 1",
    "15%",
    "(1,5 điểm)",
    "PHẦN I. TRẮC NGHIỆM",
    "Thí sinh trả lời từ câu 1 đến câu 2.",
    "Câu 1: 1+1=?",
    "A. 1  B. 2  C. 3  D. 4",
    "Câu 2: 2+2=?",
    "A. 2  B. 3  C. 4  D. 5",
    "PHẦN II. ĐÚNG SAI",
    "Thí sinh trả lời từ câu 1 đến câu 2.",
    "Câu 1: Cho hàm số f(x) = x^2.",
    "a) f(0) = 0.",
    "b) f(1) = 1.",
    "c) f(-1) = -1.",
    "d) f(2) = 4.",
    "Câu 2: Cho hàm số g(x) = 2x.",
    "a) g(0) = 0.",
    "b) g(1) = 2.",
    "c) g(2) = 4.",
    "d) g(3) = 6.",
  ].join("\n");
  const qs = parseExamText(txt);
  const blks = contentBlocks(txt);
  assert.equal(blks.length, qs.length, `blocks (${blks.length}) !== questions (${qs.length})`);
  const v = validateExam({ exam_text: txt, questionType: "mixed" });
  const numDups = v.issues.filter((i) => i.ruleId === "NUM_DUP");
  assert.equal(numDups.length, 0, `False NUM_DUP: ${JSON.stringify(numDups)}`);
});

test("3b. format: Q_EMPTY detects empty decimal questions ('Câu 1.2:', '1.2.')", () => {
  const txt1 = "Câu 1.1: Bit là gì?\nA. 0 hoặc 1\nB. 2\nC. 3\nD. 4\nCâu 1.2:\nCâu 1.3: Byte là gì?\nA. 8 bit\nB. 4 bit\nC. 2 bit\nD. 1 bit";
  const issues1 = checkNumbering(parseExamText(txt1), txt1);
  const empty1 = issues1.filter((i) => i.ruleId === "Q_EMPTY");
  assert.equal(empty1.length, 1, JSON.stringify(issues1));
  assert.equal(empty1[0].questionNumber, "1.2");

  const txt2 = "1.1 Bit là gì?\nA. 0 hoặc 1\nB. 2\nC. 3\nD. 4\n1.2.\n1.3 Byte là gì?\nA. 8 bit\nB. 4 bit\nC. 2 bit\nD. 1 bit";
  const issues2 = checkNumbering(parseExamText(txt2), txt2);
  const empty2 = issues2.filter((i) => i.ruleId === "Q_EMPTY");
  assert.equal(empty2.length, 1, JSON.stringify(issues2));
  assert.equal(empty2[0].questionNumber, "1.2");
});

test("3c. format: assignQuestionSections fallback compares decimal/numeric ordinals numerically ('1.10' > '1.9')", () => {
  const qs = [];
  for (let i = 1; i <= 10; i++) {
    qs.push({ _num: `1.${i}`, content: `Câu 1.${i}?`, opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4" });
  }
  // Section II resets to 1
  qs.push({ _num: 1, content: "Phần II câu 1." });
  const issues = checkNumbering(qs, "", { questionType: "mixed" });
  assert.equal(issues.filter((i) => i.ruleId === "NUM_DUP").length, 0, JSON.stringify(issues));

  // String ordinals "2", "10", then Section II "1"
  const qs2 = [
    { _num: "1", content: "Q1", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4" },
    { _num: "2", content: "Q2", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4" },
    { _num: "10", content: "Q10", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4" },
    { _num: "1", content: "Part II Q1" },
  ];
  const issues2 = checkNumbering(qs2, "", { questionType: "mixed" });
  assert.equal(issues2.filter((i) => i.ruleId === "NUM_DUP").length, 0, JSON.stringify(issues2));
});

test("3d. format: parseAnswerTable parses '1. A  2. B' and falls back to earlier trailing 'Đáp án' header when last yields 0", () => {
  const tbl1 = parseAnswerTable("Câu 1: ...\nA. 1 B. 2 C. 3 D. 4\nĐáp án:\n1. A  2. B  3) C  4: D");
  assert.deepEqual(tbl1, { 1: "A", 2: "B", 3: "C", 4: "D" });

  const examTwoKeys = [
    "Câu 1: 1+1=?",
    "A. 1  B. 2  C. 3  D. 4",
    "Câu 2: 2+2=?",
    "A. 2  B. 3  C. 4  D. 5",
    "Đáp án Phần I",
    "1. B   2. C",
    "Đáp án Phần II (Tự luận)",
    "Học sinh trình bày đầy đủ các bước lập luận thì đạt điểm tối đa.",
  ].join("\n");
  const tbl2 = parseAnswerTable(examTwoKeys);
  assert.deepEqual(tbl2, { 1: "B", 2: "C" });
});

// ==================== 4. ANSWER.JS ====================

test("4. answer: checkRawAnswers handles inline/2-per-line options and ignores stem lines like 'Đáp án nào không chứa E?'", () => {
  const inlineExam = [
    "Câu 1: 1+1=?",
    "A. 1  B. 2  C. 3  D. 4",
    "Đáp án: B",
    "Câu 2: 2+2=?",
    "A. 1  B. 2",
    "C. 3  D. 4",
    "Đáp án: D",
  ].join("\n");
  assert.equal(checkRawAnswers(inlineExam, { questionType: "single", hasAnswerKey: true }).length, 0);

  const stemWithDapAn = [
    "Câu 1: Trong các lựa chọn sau,",
    "Đáp án nào không chứa E?",
    "A. Apple",
    "B. Banana",
    "C. Orange",
    "D. Grape",
  ].join("\n");
  const issuesStem = checkRawAnswers(stemWithDapAn, { questionType: "single", hasAnswerKey: false });
  assert.equal(issuesStem.length, 0, JSON.stringify(issuesStem));

  // Real invalid answer E on inline options still caught
  const badInline = "Câu 1: 1+1=?\nA. 1  B. 2  C. 3  D. 4\nĐáp án: E";
  const issuesBad = checkRawAnswers(badInline, { questionType: "single", hasAnswerKey: true });
  assert.ok(issuesBad.some((i) => i.ruleId === "ANS_INVALID" && i.severity === "error"));
});

// ==================== 5. ARITHMETIC.JS ====================

test("5. arithmetic: strict optNumber, leading -/( in findPureExpr, reject word problems & hyphen ranges", () => {
  // Non-numeric options ("2x + 1", "2^3", "25 cm²") must skip, not coerce to bare numbers
  const rNonNum = checkArithmetic([
    { _num: 1, content: "Tính 1 + 1 bằng bao nhiêu?", opt_a: "2x + 1", opt_b: "2^3", opt_c: "25 cm²", opt_d: "3x", expected_answer: "B" },
  ]);
  assert.equal(rNonNum.issues.length, 0, JSON.stringify(rNonNum.issues));
  assert.ok(rNonNum.skipped.length >= 1);

  // Leading negative & parens
  const rNeg = checkArithmetic([
    { _num: 1, content: "-5 + 3 = ?", opt_a: "-2", opt_b: "2", opt_c: "8", opt_d: "-8", expected_answer: "B" },
  ]);
  assert.equal(rNeg.issues.length, 1);
  assert.equal(rNeg.issues[0].ruleId, "EXPR_CHECK");
  assert.match(rNeg.issues[0].evidence, /-2/);

  const rParen = checkArithmetic([
    { _num: 2, content: "(2 + 3) * 4 bằng bao nhiêu?", opt_a: "14", opt_b: "20", opt_c: "24", opt_d: "10", expected_answer: "A" },
  ]);
  assert.equal(rParen.issues.length, 1);
  assert.equal(rParen.issues[0].ruleId, "EXPR_CHECK");
  assert.match(rParen.issues[0].evidence, /20/);

  // Multi-sentence word problem sub-expression rejected
  const rWord = checkArithmetic([
    { _num: 3, content: "Một hình vuông có cạnh bằng 3 + 2 cm. Diện tích hình vuông đó là bao nhiêu?", opt_a: "5", opt_b: "10", opt_c: "20", opt_d: "25", expected_answer: "D" },
  ]);
  assert.equal(rWord.issues.length, 0, JSON.stringify(rWord.issues));

  // Hyphen ranges rejected
  const rRanges = checkArithmetic([
    { _num: 4, content: "Giai đoạn 1945-1954 kết quả bằng bao nhiêu năm?", opt_a: "9", opt_b: "-9", opt_c: "10", opt_d: "8", expected_answer: "A" },
    { _num: 5, content: "Nhóm 8-10 có giá trị trung bình bằng?", opt_a: "-2", opt_b: "9", opt_c: "8", opt_d: "10", expected_answer: "B" },
  ]);
  assert.equal(rRanges.issues.length, 0, JSON.stringify(rRanges.issues));
});

// ==================== 6. CHOICES.JS ====================

test("6. choices: OPT_BAD_FORMAT fires on 'A.xyz', while 'A-xít'/'E-mail'/'B-cell'/'C:\\' are ignored", () => {
  const badFmt = [
    "Câu 1: Chọn đáp án đúng?",
    "A.xyz",
    "B. 2",
    "C. 3",
    "D. 4",
  ].join("\n");
  const issuesBad = checkRawOptionProblems(badFmt);
  assert.ok(issuesBad.some((i) => i.ruleId === "OPT_BAD_FORMAT" && i.severity === "warning"), JSON.stringify(issuesBad));

  const hyphenAndPath = [
    "Câu 1: Chọn nhận định đúng về các khái niệm sau:",
    "A-xít là hợp chất hóa học.",
    "E-mail dùng để gửi thư điện tử.",
    "B-cell là tế bào miễn dịch.",
    "C:\\Users\\Student\\file.txt là đường dẫn tệp.",
    "A. Đúng 1",
    "B. Đúng 2",
    "C. Đúng 3",
    "D. Đúng 4",
  ].join("\n");
  const issuesClean = checkRawOptionProblems(hyphenAndPath);
  assert.equal(issuesClean.length, 0, JSON.stringify(issuesClean));
});

// ==================== 7. DUPLICATE.JS & NORMALIZE.JS ====================

test("7. duplicate & normalize: 3rd near-duplicate not skipped; math operators preserved in questionFingerprint", () => {
  // Q1 is >= 0.88 similar to Q2 AND >= 0.88 similar to Q3, while Q2 & Q3 differ enough (< 0.88) from each other
  const base = "trong mang may tinh giao thuc truyen tai sieu van ban dung de tai trang web tren trinh duyet";
  const q1 = { _num: 1, content: base, opt_a: "http", opt_b: "ftp", opt_c: "smtp", opt_d: "ssh" };
  const q2 = { _num: 2, content: base + " nhanh hon", opt_a: "http", opt_b: "ftp", opt_c: "smtp", opt_d: "ssh" };
  const q3 = { _num: 3, content: base + " an toan", opt_a: "http", opt_b: "ftp", opt_c: "smtp", opt_d: "ssh" };
  const near = checkNearDuplicates([q1, q2, q3]);
  const nums = near.map((x) => x.questionNumber).sort();
  assert.deepEqual(nums, [2, 3], `Expected both Q2 and Q3 flagged, got: ${JSON.stringify(near)}`);

  // Math operators preserved in questionFingerprint, normalizeText still strips punctuation
  assert.equal(normalizeText("  Hà  NỘI!!! "), "ha noi");
  const m1 = { _num: 1, content: "Giải phương trình x + 2 = 5", opt_a: "3", opt_b: "7", opt_c: "2", opt_d: "1" };
  const m2 = { _num: 2, content: "Giải phương trình x - 2 = 5", opt_a: "3", opt_b: "7", opt_c: "2", opt_d: "1" };
  assert.notEqual(questionFingerprint(m1), questionFingerprint(m2));
  assert.equal(checkExactDuplicates([m1, m2]).length, 0);
});

// ==================== 8. MATRIX/CV7991.JS ====================

test("8. cv7991: dates/year ranges not vận dụng, ở đâu/khi nào/ai là -> biết, chapter matching & prototype/empty guards", () => {
  assert.equal(classifyCognitiveLevel({ content: "Ngày 2/9/1945 diễn ra sự kiện lịch sử quan trọng." }), "biết");
  assert.equal(classifyCognitiveLevel({ content: "Cuộc kháng chiến 1945-1954 kết thúc thắng lợi." }), "biết");
  assert.equal(classifyCognitiveLevel({ content: "Cách mạng tháng Tám diễn ra khi nào?" }), "biết");
  assert.equal(classifyCognitiveLevel({ content: "Chiến thắng Điện Biên Phủ diễn ra ở đâu?" }), "biết");
  assert.equal(classifyCognitiveLevel({ content: "Ai là tác giả Truyện Kiều?" }), "biết");

  const mockSyll = {
    subjects: [
      { chapter_no: 1, chapter_title: "Thông tin", lesson_no: 1, lesson_title: "Dữ liệu" },
      { chapter_no: 2, chapter_title: "Mạng máy tính", lesson_no: 5, lesson_title: "Internet" },
      { chapter_no: 5, chapter_title: "Lập trình Python", lesson_no: 16, lesson_title: "Ngôn ngữ" },
    ],
  };
  assert.equal(matchQuestionChapter({ content: "This unit is used to measure power." }, mockSyll), null);
  assert.equal(matchQuestionChapter({ content: "Nội dung chương vừa học rất quan trọng." }, mockSyll), null);
  assert.equal(matchQuestionChapter({ content: "Theo Chủ đề 2, mạng LAN là gì?" }, mockSyll)?.chapter_no, 2);

  const mat = analyzeExamMatrix(
    [
      { content: "Câu 1?", chapter_no: "", question_kind: "toString", opt_a: "1", opt_b: "2" },
      { content: "Câu 2?", chapter_no: "not-a-num", question_kind: "constructor", opt_a: "1", opt_b: "2" },
    ],
    {},
    mockSyll,
  );
  assert.equal(mat.chapters.length, 0, `Unexpected chapters: ${JSON.stringify(mat.chapters)}`);
  assert.equal(mat.unmapped_count, 2);
  assert.equal(typeof mat.question_kinds.toString, "function");
  assert.equal(mat.question_kinds.essay, 2);
});

// ==================== 9. RULES.JS ====================

test("9a. rules: CATEGORY_TITLES contains all required AI categories", () => {
  const required = [
    "ai_cross_mismatch", "ai_cross_disagree", "ai_cross_partial", "ai_cross_suggest",
    "ai_cross_model_error", "ai_cross_needs_review", "ai_cross_essay_ok",
    "ai_solution_mismatch", "ai_solution_needs_review", "ai_solution_suggest",
    "ai_missing_data", "ai_multi_valid", "ai_mismatch_options", "ai_wrong_key",
    "ai_out_of_scope", "ai_contradiction", "ai_ambiguous", "ai_factual",
    "ai_typo", "ai_multiple_true", "ai_no_true",
  ];
  for (const k of required) {
    assert.ok(typeof CATEGORY_TITLES[k] === "string" && CATEGORY_TITLES[k].length > 0, `Missing CATEGORY_TITLES.${k}`);
  }
});

test("9b. rules: thieu_don_vi does not fire on '5m' (has unit), fires on unitless physical calculation", () => {
  const check = { question_format: "choice", group_kind: "T", has_answer: 1, subject: "Vật lý" };
  const hasUnit = runRules(
    { content: "Tính quãng đường biết vật đi 5m trong 2s.", opt_a: "5", opt_b: "10", opt_c: "15", opt_d: "20", expected_answer: "A" },
    check,
    [],
  );
  assert.ok(!hasUnit.some((f) => f.category === "thieu_don_vi"), `Fired on 5m: ${JSON.stringify(hasUnit)}`);

  const noUnit = runRules(
    { content: "Một vật đi quãng đường 100 trong thời gian 5. Tính vận tốc của vật?", opt_a: "10", opt_b: "20", opt_c: "25", opt_d: "50", expected_answer: "B" },
    check,
    [],
  );
  assert.ok(noUnit.some((f) => f.category === "thieu_don_vi"), `Did not fire on unitless calculation: ${JSON.stringify(noUnit)}`);
});

test("9c. rules: DOUBLE_NEG ignores leading 'không khí' / 'không gian'", () => {
  const check = { question_format: "choice", group_kind: "T", has_answer: 1, subject: "Vật lý" };
  const f1 = runRules(
    { content: "Không khí không có màu sắc là đúng hay sai?", opt_a: "Đúng", opt_b: "Sai", opt_c: "Chưa rõ", opt_d: "Khác", expected_answer: "A" },
    check,
    [],
  );
  assert.ok(!f1.some((f) => f.category === "phu_dinh_kep"), JSON.stringify(f1));

  const f2 = runRules(
    { content: "Trong không gian chưa xuất hiện lực ma sát?", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4", expected_answer: "A" },
    check,
    [],
  );
  assert.ok(!f2.some((f) => f.category === "phu_dinh_kep"), JSON.stringify(f2));
});

test("9d. rules: hasQuestionSignal rejects bare '-' and '/' gibberish -> noi_dung_chua_du", () => {
  const check = { question_format: "choice", group_kind: "T", has_answer: 0 };
  const f1 = runRules({ content: "foo-bar-baz" }, check, []);
  assert.equal(f1[0].category, "noi_dung_chua_du");

  const f2 = runRules({ content: "abc/def/ghi" }, check, []);
  assert.equal(f2[0].category, "noi_dung_chua_du");
});

test("9e. rules: thieu_dap_an does not fire for pure essay or true_false questions", () => {
  const fEssay = runRules(
    { content: "Hãy trình bày vai trò của hệ điều hành.", question_kind: "essay", expected_answer: "" },
    { question_format: "essay", group_kind: "H", has_answer: 1, subject: "Tin học" },
    [],
  );
  assert.ok(!fEssay.some((f) => f.category === "thieu_dap_an"), JSON.stringify(fEssay));

  const fTf = runRules(
    {
      content: "Trong mỗi ý a), b), c), d), chọn đúng hoặc sai.",
      opt_a: "Ý 1", opt_b: "Ý 2", opt_c: "Ý 3", opt_d: "Ý 4",
      question_kind: "true_false",
      expected_answer: "",
    },
    { question_format: "choice", group_kind: "T", has_answer: 1, subject: "Toán" },
    [],
  );
  assert.ok(!fTf.some((f) => f.category === "thieu_dap_an"), JSON.stringify(fTf));
});

test("9f. rules: en_agreement ignores 'has', possessives, and -ous/-ss/-is/-us/-ics endings", () => {
  const eng = { question_format: "choice", group_kind: "N", has_answer: 1, subject: "Tiếng Anh" };
  const validSentences = [
    "She has books on the desk.",
    "It is John's notebook.",
    "This chemical is dangerous.",
    "He was careless during the test.",
    "This is analysis of the data.",
    "That was campus life.",
    "It is physics that he loves.",
  ];
  for (const s of validSentences) {
    const f = runRules({ content: s, opt_a: "a", opt_b: "b", opt_c: "c", opt_d: "d", expected_answer: "A" }, eng, []);
    assert.ok(!f.some((x) => x.category === "en_agreement"), `False en_agreement on "${s}": ${JSON.stringify(f)}`);
  }
});

test("9g. rules: thieu_ngu_canh uses Unicode boundaries on ai/năm/trận and exempts explicit years & centuries", () => {
  const hist = { question_format: "choice", group_kind: "H", has_answer: 1, subject: "Lịch sử" };
  const clean = [
    "Hai phương án nào sau đây sai về bài học này?",
    "Năm 1945, sự kiện lịch sử quan trọng nào diễn ra?",
    "Vào thế kỉ XVIII, cuộc cách mạng công nghiệp bùng nổ.",
  ];
  for (const s of clean) {
    const f = runRules({ content: s, opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4", expected_answer: "A" }, hist, []);
    assert.ok(!f.some((x) => x.category === "thieu_ngu_canh"), `False thieu_ngu_canh on "${s}": ${JSON.stringify(f)}`);
  }
});

test("9h. rules: ngoai_pham_vi_sgk ignores 'bài 45 phút'/'bài 40 câu'/'bài 50 điểm'", () => {
  const tin = { question_format: "choice", group_kind: "N", has_answer: 1, subject: "Tin học", grade: "10" };
  for (const s of [
    "Học sinh làm bài 45 phút trong phòng máy tính?",
    "Đề kiểm tra gồm bài 40 câu trắc nghiệm?",
    "Tổng điểm của bài 50 điểm được tính như thế nào?",
  ]) {
    const f = runRules({ content: s, opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4", expected_answer: "A" }, tin, []);
    assert.ok(!f.some((x) => x.category === "ngoai_pham_vi_sgk"), `False ngoai_pham_vi_sgk on "${s}": ${JSON.stringify(f)}`);
  }
});

test("9i. rules: norm() maps đ -> d for dupSimilarity", () => {
  const sim = dupSimilarity("Đà Nẵng là thành phố đáng sống", "Da Nang la thanh pho dang song");
  assert.ok(sim > 0.99, `Expected > 0.99, got ${sim}`);
});

test("9j. rules: lech_do_dai does not fire on short numeric or preposition options", () => {
  const check = { question_format: "choice", group_kind: "T", has_answer: 1, subject: "Toán" };
  const fNum = runRules(
    { content: "Giá trị nào lớn nhất?", opt_a: "1", opt_b: "10", opt_c: "100", opt_d: "1000", expected_answer: "D" },
    check,
    [],
  );
  assert.ok(!fNum.some((x) => x.category === "lech_do_dai"), JSON.stringify(fNum));

  const eng = { question_format: "choice", group_kind: "N", has_answer: 1, subject: "Tiếng Anh" };
  const fPrep = runRules(
    { content: "Choose the correct preposition: The ball is ___ the two boxes.", opt_a: "in", opt_b: "on", opt_c: "at", opt_d: "between", expected_answer: "D" },
    eng,
    [],
  );
  assert.ok(!fPrep.some((x) => x.category === "lech_do_dai"), JSON.stringify(fPrep));
});

test("9k. rules: thieu_dau_hoi exempts indirect commands with giải thích/phân tích/trình bày/chứng minh/nhận xét/so sánh/mô tả", () => {
  const essay = { question_format: "essay", group_kind: "H", has_answer: 0, subject: "Ngữ văn" };
  const prompts = [
    "Hãy giải thích vì sao nước sôi ở 100 độ C.",
    "Em hãy phân tích nhân vật nào nổi bật nhất.",
    "Hãy trình bày sự kiện diễn ra như thế nào.",
    "Hãy chứng minh tại sao hai tam giác bằng nhau.",
    "Hãy nhận xét xem phương án nào tối ưu hơn.",
    "Hãy so sánh xem cách làm nào hiệu quả hơn.",
    "Hãy mô tả hiện tượng xảy ra như thế nào.",
  ];
  for (const p of prompts) {
    const f = runRules({ content: p }, essay, []);
    assert.ok(!f.some((x) => x.category === "thieu_dau_hoi"), `False thieu_dau_hoi on "${p}": ${JSON.stringify(f)}`);
  }
});
