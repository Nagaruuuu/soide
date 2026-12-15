import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, initDb } from "../src/db/db.js";
import { parseExamText, detectQuestionKind } from "../src/modules/parser/parser.js";
import { createCheck } from "../src/routes/checks.js";

initDb();

function fakeRes() {
  const r = { code: 200, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}

test("parseExamText: preserves stems starting with 'Phần ' (Phần mềm, Phần cứng, Phần tử)", () => {
  const txt = [
    "Câu 1: Phần mềm nguồn mở là gì?",
    "A. Phần mềm cho phép xem và sửa mã nguồn",
    "B. Phần mềm chỉ dùng để chơi game",
    "C. Phần mềm bắt buộc trả phí",
    "D. Phần cứng máy tính",
    "Câu 2:",
    "Phần cứng máy tính gồm những thành phần nào?",
    "A. CPU, RAM",
    "B. Word, Excel",
    "C. Chrome",
    "D. Windows",
  ].join("\n");
  const qs = parseExamText(txt);
  assert.equal(qs.length, 2);
  assert.match(qs[0].content, /Phần mềm nguồn mở/);
  assert.match(qs[1].content, /Phần cứng máy tính gồm/);
});

test("parseExamText: preserves negative numbers after 'Câu 1:' and strips '.1' in 'Câu 1.1:'", () => {
  const txt = [
    "Câu 1: -5 + 3 = ?",
    "A. -2",
    "B. 2",
    "C. 8",
    "D. -8",
    "Câu 1.1: Bit là gì?",
    "A. 0 hoặc 1",
    "B. 8 byte",
    "C. 1024",
    "D. 1 KB",
  ].join("\n");
  const qs = parseExamText(txt);
  assert.equal(qs.length, 2);
  assert.equal(qs[0].content, "-5 + 3 = ?");
  assert.equal(qs[1].content, "Bit là gì?");
});

test("parseExamText: 'giải thích:' in stem does not swallow A/B/C/D options into explanation", () => {
  const txt = [
    "Câu 1: Em hãy giải thích:",
    "A. Hiện tượng 1",
    "B. Hiện tượng 2",
    "C. Hiện tượng 3",
    "D. Hiện tượng 4",
  ].join("\n");
  const qs = parseExamText(txt);
  assert.equal(qs.length, 1);
  assert.equal(qs[0].opt_a, "Hiện tượng 1");
  assert.equal(qs[0].opt_d, "Hiện tượng 4");
  assert.equal(qs[0].explanation, "");
});

test("parseExamText: math continuation 'b-a = 5' inside A. is not parsed as option B", () => {
  const txt = [
    "Câu 1: Cho hệ điều kiện",
    "A. a + b = 1",
    "b-a = 5",
    "B. c = 2",
    "C. d = 3",
    "D. e = 4",
  ].join("\n");
  const qs = parseExamText(txt);
  assert.equal(qs.length, 1);
  assert.match(qs[0].opt_a, /b-a = 5/);
  assert.equal(qs[0].opt_b, "c = 2");
});

test("parseExamText: reflowPdfLines does not glue 'của\\nx', 'là\\nbit', or 'điểm A\\nnằm trên'", () => {
  const txt = [
    "Câu 1: Tìm giá trị của",
    "x và đơn vị là",
    "bit với điểm A",
    "nằm trên đường thẳng d?",
    "A. 1",
    "B. 2",
    "C. 3",
    "D. 4",
  ].join("\n");
  const qs = parseExamText(txt);
  assert.equal(qs.length, 1);
  assert.ok(qs[0].content.includes("của x"), `Got: ${qs[0].content}`);
  assert.ok(qs[0].content.includes("là bit"), `Got: ${qs[0].content}`);
  assert.ok(qs[0].content.includes("điểm A nằm trên"), `Got: ${qs[0].content}`);
});

test("detectQuestionKind: 4-option MCQ containing 'đúng hay sai' stays mcq", () => {
  const kind = detectQuestionKind({
    content: "Khẳng định sau đúng hay sai: 1 byte = 8 bit?",
    opt_a: "Đúng",
    opt_b: "Sai",
    opt_c: "Tùy hệ điều hành",
    opt_d: "Không xác định",
  });
  assert.equal(kind, "mcq");
});

test("createCheck: preserves answers from trailing Đáp án table before footer stripping", (t) => {
  const uid = "ans-tbl-" + randomUUID();
  db.prepare("INSERT INTO users(id, display_name, plan, monthly_quota, used_this_month) VALUES(?,?,?,?,?)")
    .run(uid, "U", "free", 30, 0);
  let cid = null;
  t.after(() => {
    if (cid) {
      db.prepare("DELETE FROM questions WHERE check_id=?").run(cid);
      db.prepare("DELETE FROM checks WHERE id=?").run(cid);
    }
    db.prepare("DELETE FROM users WHERE id=?").run(uid);
  });

  const exam_text = [
    "Câu 1: 1+1=?",
    "A. 1",
    "B. 2",
    "C. 3",
    "D. 4",
    "Câu 2: 2+2=?",
    "A. 2",
    "B. 3",
    "C. 4",
    "D. 5",
    "--- HẾT ---",
    "Đáp án",
    "1B 2C",
  ].join("\n");

  const res = fakeRes();
  createCheck({
    user: { id: uid, authenticated: true, role: "teacher" },
    body: { title: "Trailing Ans", subject: "Toán", exam_text },
  }, res, (e) => { throw e; });

  cid = res.body.check_id;
  assert.equal(res.body.has_answer, true);
  const qs = db.prepare("SELECT ord, expected_answer FROM questions WHERE check_id=? ORDER BY ord").all(cid);
  assert.equal(qs[0].expected_answer, "B");
  assert.equal(qs[1].expected_answer, "C");
});
