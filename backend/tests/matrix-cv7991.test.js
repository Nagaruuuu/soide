import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, initDb } from "../src/db/db.js";
import { classifyCognitiveLevel, analyzeExamMatrix, matchQuestionChapter } from "../src/modules/matrix/cv7991.js";
import { detectQuestionKind } from "../src/modules/parser/parser.js";
import { syllabusFor } from "../src/modules/knowledge/syllabus.js";
import { runCheckPipeline, getReport } from "../src/routes/checks.js";

test("CV 7991: phân loại mức độ nhận thức Biết / Hiểu / Vận dụng", () => {
  assert.equal(classifyCognitiveLevel({ content: "Thiết bị nào sau đây là thiết bị vào?" }), "biết");
  assert.equal(classifyCognitiveLevel({ content: "Giải thích vì sao cần kiểm soát AI?" }), "hiểu");
  assert.equal(classifyCognitiveLevel({ content: "Tính giá trị lớn nhất của biểu thức F = 2x + y?" }), "vận dụng");
});

test("CV 7991: nhận diện dạng thức câu hỏi mcq / true_false / short_answer / essay", () => {
  assert.equal(detectQuestionKind({ content: "Chọn đáp án đúng", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4" }), "mcq");
  assert.equal(detectQuestionKind({ content: "Xác định tính đúng - sai của các mệnh đề sau:" }), "true_false");
  assert.equal(detectQuestionKind({ content: "Câu trả lời ngắn: Kết quả là bao nhiêu?" }), "short_answer");
  assert.equal(detectQuestionKind({ content: "Trình bày quan điểm của em về vấn đề trên." }), "essay");
});

test("CV 7991: đề cân đối 40/30/30 phủ nhiều chương -> status balanced", () => {
  const syll = syllabusFor("Toán", "10", "Kết nối tri thức");
  const qs = [
    { content: "Bài 1: Mệnh đề là gì?", opt_a: "A", opt_b: "B" },
    { content: "Bài 1: Kí hiệu phủ định là gì?", opt_a: "A", opt_b: "B" },
    { content: "Bài 2: Định nghĩa tập hợp con là gì?", opt_a: "A", opt_b: "B" },
    { content: "Bài 3: Khái niệm bất phương trình bậc nhất hai ẩn là gì?", opt_a: "A", opt_b: "B" },
    { content: "Bài 1: Phân biệt điều kiện cần và điều kiện đủ?", opt_a: "A", opt_b: "B" },
    { content: "Bài 2: Giải thích ý nghĩa biểu đồ Ven?", opt_a: "A", opt_b: "B" },
    { content: "Bài 4: So sánh hai miền nghiệm sau?", opt_a: "A", opt_b: "B" },
    { content: "Bài 4: Vận dụng hệ bất phương trình tính giá trị tối ưu?", opt_a: "A", opt_b: "B" },
    { content: "Bài 6: Tính diện tích tam giác bằng định lý sin?", opt_a: "A", opt_b: "B" },
    { content: "Bài 6: Giải bài toán đo chiều cao tháp?", opt_a: "A", opt_b: "B" },
  ];
  const m = analyzeExamMatrix(qs, { subject: "Toán", grade: "10" }, syll);
  assert.equal(m.status, "balanced");
  assert.equal(m.cognitive["biết"].pct, 40);
  assert.equal(m.cognitive["hiểu"].pct, 30);
  assert.equal(m.cognitive["vận dụng"].pct, 30);
  assert.equal(m.warnings.length, 0);
});

test("CV 7991: đề lệch 100% Biết và dồn 1 chương -> cảnh báo cấu trúc", () => {
  const syll = syllabusFor("Toán", "10", "Kết nối tri thức");
  const qs = [
    { content: "Bài 1: Mệnh đề là gì?", opt_a: "A", opt_b: "B" },
    { content: "Bài 1: Mệnh đề đảo là gì?", opt_a: "A", opt_b: "B" },
    { content: "Bài 1: Mệnh đề phủ định là gì?", opt_a: "A", opt_b: "B" },
    { content: "Bài 2: Tập hợp rỗng là gì?", opt_a: "A", opt_b: "B" },
  ];
  const m = analyzeExamMatrix(qs, { subject: "Toán", grade: "10" }, syll);
  assert.equal(m.status, "needs_review");
  const codes = m.warnings.map((w) => w.code);
  assert.ok(codes.includes("THIEU_VAN_DUNG"));
  assert.ok(codes.includes("LECH_NHAN_BIET"));
  assert.ok(codes.includes("DON_CHUONG"));
});

test("CV 7991 E2E: runCheckPipeline ghi cognitive_level và getReport trả matrix_summary", async (t) => {
  initDb();
  const cid = randomUUID();
  const now = new Date().toISOString();
  db.prepare("INSERT INTO checks(id,user_id,title,subject,grade,book_series,status,created_at) VALUES(?,?,?,?,?,?,?,?)")
    .run(cid, "demo-teacher", "Test CV 7991", "Toán", "10", "Kết nối tri thức", "created", now);
  const qins = db.prepare("INSERT INTO questions(id,check_id,ord,content,opt_a,opt_b,opt_c,opt_d,expected_answer) VALUES(?,?,?,?,?,?,?,?,?)");
  qins.run(randomUUID(), cid, 1, "Bài 1: Mệnh đề là gì?", "A", "B", "C", "D", "A");
  qins.run(randomUUID(), cid, 2, "Bài 3: Giải thích vì sao miền nghiệm là nửa mặt phẳng?", "A", "B", "C", "D", "B");
  qins.run(randomUUID(), cid, 3, "Bài 4: Tính giá trị lớn nhất của biểu thức F = x + 2y?", "A", "B", "C", "D", "C");
  qins.run(randomUUID(), cid, 4, "Bài 6: Tính diện tích tam giác ABC?", "A", "B", "C", "D", "D");

  t.after(() => {
    db.prepare("DELETE FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(cid);
    db.prepare("DELETE FROM questions WHERE check_id=?").run(cid);
    db.prepare("DELETE FROM checks WHERE id=?").run(cid);
  });

  const out = await runCheckPipeline({ id: cid, userId: "demo-teacher", force: true });
  assert.equal(out.status, "done");
  assert.ok(out.matrix_summary);
  assert.equal(out.matrix_summary.total_questions, 4);

  const qRows = db.prepare("SELECT cognitive_level, question_kind, chapter_no FROM questions WHERE check_id=? ORDER BY ord").all(cid);
  assert.deepEqual(qRows.map((r) => r.cognitive_level), ["biết", "hiểu", "vận dụng", "vận dụng"]);
  assert.ok(qRows.every((r) => r.question_kind === "mcq"));

  let repBody = null;
  await getReport(
    { params: { id: cid }, user: { id: "demo-teacher" } },
    { json: (b) => { repBody = b; } },
    (e) => { throw e; },
  );
  assert.ok(repBody?.matrix_summary);
  assert.equal(repBody.matrix_summary.standard, "CV 7991/BGDĐT-GDTrH");
});

test("CV 7991 edge cases: 'tìm một/xem' không bị nhầm Vận dụng, Unit/Chương La Mã khớp chapter, unknown question_kind không ra NaN", () => {
  assert.equal(classifyCognitiveLevel({ content: "Hãy tìm một ví dụ về thiết bị vào?" }), "biết");
  assert.equal(classifyCognitiveLevel({ content: "Tìm xem đâu là tên miền đúng?" }), "biết");

  const enSyll = syllabusFor("Tiếng Anh", "10", "Global Success");
  const chEn = matchQuestionChapter({ content: "According to Unit 2, what is the human footprint?" }, enSyll);
  assert.equal(chEn?.chapter_no, 2);

  const toanSyll = syllabusFor("Toán", "10", "Kết nối tri thức");
  const chRom = matchQuestionChapter({ content: "Nội dung Chương II nói về bất phương trình?" }, toanSyll);
  assert.equal(chRom?.chapter_no, 2);

  const mat = analyzeExamMatrix([{ content: "Câu hỏi?", question_kind: "choice", opt_a: "1", opt_b: "2" }], {}, toanSyll);
  assert.equal(mat.question_kinds.mcq, 1);
  assert.ok(!Object.values(mat.question_kinds).some(Number.isNaN));
});
