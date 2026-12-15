// Mục lục chương trình + rule độ phủ (ngoai_pham_vi_sgk).
// Không phải RAG: chỉ dùng TÊN chủ đề/tên bài để bắt câu hỏi nằm ngoài chương trình.
import test from "node:test";
import assert from "node:assert";
import { initDb, db } from "../src/db/db.js";
import { seedSyllabus, syllabusFor, clearSyllabusCache, listAvailableSyllabi } from "../src/modules/knowledge/syllabus.js";
import { runRules } from "../src/modules/rules/rules.js";

initDb();
clearSyllabusCache();

const CHECK_TH = { question_format: "choice", group_kind: "N", has_answer: 1, subject: "Tin học", grade: "10" };
const CHECK_TOAN = { question_format: "choice", group_kind: "T", has_answer: 1, subject: "Toán", grade: "10" };
const rule = (stem, check = CHECK_TH) =>
  runRules({ content: stem, opt_a: "A1", opt_b: "B2", opt_c: "C3", opt_d: "D4", expected_answer: "A" }, check, []);
const cats = (out) => out.filter((f) => f.severity !== "ok").map((f) => f.category);

test("Syllabus: mục lục Tin học 10 nạp đủ 34 bài / 6 chủ đề, chạy lại không nhân bản", () => {
  const first = seedSyllabus();
  const second = seedSyllabus();
  const third = seedSyllabus();
  assert.ok(first.skipped || first.seeded, "lần đầu phải nạp hoặc đã có sẵn");
  assert.equal(second.skipped, true, "chạy lại phải bỏ qua");
  assert.equal(third.skipped, true, "chạy lại phải bỏ qua");
  const n = db.prepare("SELECT COUNT(*) c FROM syllabus WHERE subject='Tin học' AND grade='10'").get().c;
  assert.equal(n, 34, `phải có đúng 34 bài, thấy ${n}`);
  const chapters = db.prepare("SELECT COUNT(DISTINCT chapter_no) c FROM syllabus WHERE subject='Tin học'").get().c;
  assert.equal(chapters, 6, "phải có 6 chủ đề");
});

test("Syllabus: đọc đúng maxChapter/maxLesson + tên bài tiếng Việt có dấu", () => {
  const s = syllabusFor("Tin học", "10");
  assert.ok(s, "phải có mục lục cho Tin học 10");
  assert.equal(s.maxChapter, 6);
  assert.equal(s.maxLesson, 34);
  const bai19 = s.subjects.find((r) => r.lesson_no === 19);
  assert.match(bai19.lesson_title, /rẽ nhánh IF/, JSON.stringify(bai19));
  const bai16 = s.subjects.find((r) => r.lesson_no === 16);
  assert.match(bai16.lesson_title, /Python/);
});

test("Syllabus: môn chưa có mục lục -> null, KHÔNG báo nhầm", () => {
  assert.equal(syllabusFor("Hóa học", "11"), null);
  assert.equal(syllabusFor("", ""), null);
});

// ---- rule độ phủ ----

test("Độ phủ: câu nhắc 'Bài 35' (ngoài 34 bài) -> cảnh báo", () => {
  const c = cats(rule("Theo Bài 35 của sách, cách này cho kết quả đúng nhất?"));
  assert.ok(c.includes("ngoai_pham_vi_sgk"), `phải bắt được, thấy: ${c.join(", ")}`);
});

test("Độ phủ: câu nhắc 'Chủ đề 7' (ngoài 6 chủ đề) -> cảnh báo", () => {
  const c = cats(rule("Nội dung Chủ đề 7 nói về trí tuệ nhân tạo là gì?"));
  assert.ok(c.includes("ngoai_pham_vi_sgk"), `phải bắt được, thấy: ${c.join(", ")}`);
});

test("Độ phủ: nhắc bài TRONG chương trình -> KHÔNG cảnh báo", () => {
  for (const stem of [
    "Theo Bài 19, câu lệnh rẽ nhánh IF dùng để làm gì?",
    "Nội dung Chủ đề 5 nói về giải quyết vấn đề với máy tính như thế nào?",
    "Bài 1 đề cập thông tin và xử lí thông tin ra sao?",
  ]) {
    const c = cats(rule(stem));
    assert.ok(!c.includes("ngoai_pham_vi_sgk"), `báo oàn câu trong chương trình: "${stem}" -> ${c.join(", ")}`);
  }
});

test("Độ phủ: câu KHÔNG nhắc số bài/chủ đề -> không suy diễn (đừng đoán bài nào)", () => {
  for (const stem of [
    "Trong Python, câu lệnh rẽ nhánh dùng để làm gì?",
    "Một byte tương đương với bao nhiêu bit?",
    "Dữ liệu lôgic biểu diễn bằng những ký hiệu nào?",
  ]) {
    const c = cats(rule(stem));
    assert.ok(!c.includes("ngoai_pham_vi_sgk"), `không được đoán bài: "${stem}" -> ${c.join(", ")}`);
  }
});

test("Độ phủ: môn KHÔNG có mục lục thì không áp rule (không báo oàn)", () => {
  const c = cats(rule("Theo Bài 99 của sách Âm nhạc, kết quả là bao nhiêu?", { subject: "Âm nhạc", grade: "10" }));
  assert.ok(!c.includes("ngoai_pham_vi_sgk"), "Môn chưa có mục lục thì không được báo ngoài phạm vi");
});

test("Độ phủ: rule có nhãn confidence cao + verification_method rule", () => {
  const out = rule("Theo Bài 35 của sách, đáp án nào đúng?");
  const f = out.find((x) => x.category === "ngoai_pham_vi_sgk");
  assert.ok(f, "phải có finding");
  assert.equal(f.severity, "review");
  assert.equal(f.confidence, "cao");
  assert.equal(f.verification_method, "rule");
  assert.match(f.evidence, /Chỉ có 6 chủ đề|34 bài/, f.evidence);
});

test("Syllabus: listAvailableSyllabi không nhân đôi JSON và syllabusFor hỗ trợ lowercase/không dấu", () => {
  const list = listAvailableSyllabi();
  const keys = list.map((s) => `${s.subject}|${s.grade}|${s.book_series || ""}`);
  assert.equal(keys.length, new Set(keys).size, `Danh sách syllabus bị trùng: ${JSON.stringify(keys)}`);

  const sLower = syllabusFor("tin học", "10");
  assert.ok(sLower && sLower.maxLesson === 34, "syllabusFor('tin học', '10') phải tìm được DB Tin học 10");
});