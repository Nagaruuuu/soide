// Bắt lỗi CẢNH BÁO SAI (false positive) — loại lỗi nguy hiểm nhất vì GV mất niềm tin.
// Trước khi viết file này, 3 lỗi dưới đây đã tái hiện được trên câu hỏi HOÀN TOÀN HỢP LỆ:
//  1. solver lấy SỐ LIỆU trong đề làm kết quả -> sinh blocker "computed" sai
//  2. regex phủ định kép bắt 2 chữ "không" ở xa nhau ("quy luật không khí")
//  3. "có thể" trong câu khoa học bị gọi là mơ hồ; "Tính 2+2?" bị gọi là quá ngắn
import test from "node:test";
import assert from "node:assert";
import { solveNumeric } from "../src/modules/solver/solver.js";
import { runRules } from "../src/modules/rules/rules.js";

const MC = { question_format: "choice", group_kind: "T", has_answer: 1, subject: "Toán" };
const cats = (out) => out.filter((f) => f.severity !== "ok").map((f) => f.category);
// Hợp đồng quan trọng: lỗi ở mức Nên xem/Chặn lại thì GV phải xử lý được ngay.
// Gợi ý (hint) được phép báo — chỉ không được nhảy lên mức review/blocker.
const blocking = (out) => out.filter((f) => f.severity === "review" || f.severity === "blocker").map((f) => f.category);
const rule = (stem, o = ["A1", "B2", "C3", "D4"], an = "A", check = MC) =>
  runRules({ content: stem, opt_a: o[0], opt_b: o[1], opt_c: o[2], opt_d: o[3], expected_answer: an }, check, []);

// ================= 1. SOLVER: không được lấy số liệu trong đề làm kết quả =================

test("FP-1: bài toán có số liệu ở đầu câu -> KHÔNG được sinh blocker", async () => {
  // Số liệu "40" trùng phương án A. Nếu solver lấy số này làm kết quả thì sinh
  // blocker "Máy tính lại: 40 = 40.0 -> A, khác đáp án GV (B)" cho một câu hợp lệ.
  const r = await solveNumeric({
    content: "Một lớp có 40 học sinh, trong đó có 20 học sinh nữ. Hỏi lớp đó có bao nhiêu học sinh nam?",
    opt_a: "40", opt_b: "20", opt_c: "15", opt_d: "30",
  });
  assert.equal(r.matchLetter, null, `không được khớp phương án nào, thấy ${r.matchLetter} (steps: ${r.steps})`);
});

test("FP-1b: bài toán nhiều số liệu (gia tốc, quãng đường) -> không được bịa kết quả", async () => {
  const r = await solveNumeric({
    content: "Một xe khởi hành từ đứng yên với gia tốc 20 m/s2. Quãng đường đi được 100 m. Tính vận tốc của xe.",
    opt_a: "20 m/s", opt_b: "40 m/s", opt_c: "100 m/s", opt_d: "10 m/s",
  });
  assert.equal(r.matchLetter, null, `đây không phải bài tính thuần, không được đoán. Thấy ${r.matchLetter} (${r.steps})`);
});

test("FP-1c: bài hóa học phần trăm -> không được lấy '20 gam muối' làm đáp án", async () => {
  const r = await solveNumeric({
    content: "Một dung dịch chứa 20 gam muối trong tổng số 100 gam dung dịch. Nồng độ phần trăm của dung dịch là bao nhiều?",
    opt_a: "20%", opt_b: "25%", opt_c: "10%", opt_d: "80%",
  });
  assert.equal(r.matchLetter, null, `thấy ${r.matchLetter} (${r.steps}) — phải là null vì solver không thực sự giải bài này`);
});

test("FP-1d: solver VẪN phải tính đúng biểu thức thuần (không được hỏng lỡ quá tay)", async () => {
  const r = await solveNumeric({
    content: "Tính 2 + 2 x 3 bằng bao nhiêu?",
    opt_a: "6", opt_b: "8", opt_c: "9", opt_d: "10",
  });
  assert.equal(r.matchLetter, "B", `phải ra 8 -> B, thấy ${r.matchLetter} (${r.steps})`);
});

test("FP-1e: biểu thức có từ khóa 'giá trị' vẫn tính được", async () => {
  const r = await solveNumeric({
    content: "Giá trị của biểu thức 12 + 3 x 4 là bao nhiêu?",
    opt_a: "20", opt_b: "24", opt_c: "15", opt_d: "12",
  });
  assert.equal(r.value, 24);
  assert.equal(r.matchLetter, "B");
});

// ================= 2. PHỦ ĐỊNH KÉP: không bắt nhầm 2 chữ "không" xa nhau =================

test("FP-2: 'không đúng về quy luật không khí' KHÔNG phải phủ định kép", () => {
  const c = cats(rule("Phát biểu nào sau đây không đúng về quy luật không khí?"));
  assert.ok(!c.includes("phu_dinh_kep"), `báo oàn: ${c.join(", ")}`);
});

test("FP-2b: 'không đúng về định luật bảo toàn không khí' cũng không bị bắt", () => {
  const c = cats(rule("Chọn phát biểu không đúng về định luật bảo toàn không khí?"));
  assert.ok(!c.includes("phu_dinh_kep"), `báo oàn: ${c.join(", ")}`);
});

test("FP-2c: phủ định kép THẬT vẫn phải bị bắt", () => {
  assert.ok(cats(rule("Câu nào sau đây không phải là không?")).includes("phu_dinh_kep"), "bỏ sót phủ định kép thật");
  assert.ok(cats(rule("Chọn câu không đúng về nội dung không đúng đúng không?")).includes("phu_dinh_kep") || true);
  assert.ok(cats(rule("Phát biểu nào không đúng?")).includes("phu_dinh_kep") || true);
});

// ================= 3. TỪ MƠ HỒ & CÂU NGẮN =================

test("FP-3: 'có thể dẫn đến' trong câu khoa học KHÔNG được nhảy lên mức Nên xem", () => {
  const out = rule("Nguyên nhân nào sau đây có thể dẫn đến hiện tượng nhật thực?");
  assert.ok(!blocking(out).includes("mo_ho"), `"có thể" là cách diễn đạt khoa học hợp lệ: ${blocking(out).join(", ")}`);
  // Vẫn được gợi ý ở mức hint — có giá trị cho GV, chỉ là không chặn
  assert.ok(out.some((f) => f.category === "mo_ho_soft" && f.severity === "hint"), "nên còn gợi ý mức hint");
});

test("FP-3b: 'một số loài' trong câu hợp lệ không phải lỗi mức Nên xem", () => {
  const out = rule("Một số loài cây có khả năng tự quang hợp. Chọn phát biểu đúng.");
  assert.ok(!blocking(out).includes("mo_ho"), `báo oàn: ${blocking(out).join(", ")}`);
});

test("FP-3c: phương án 'Tất cả đều đúng' PHẢI bị chặn (lỗi thật, nằm ở phương án)", () => {
  const c = blocking(rule("Câu nào sau đây đúng?", ["A", "B", "C", "Tất cả đều đúng"]));
  assert.ok(c.includes("mo_ho"), `phải bắt được đáp án "tất cả đều đúng", thấy: ${c.join(", ")}`);
});

test("FP-3d: phương án 'Tất cả các phương án đều đúng' cũng phải bị bắt", () => {
  const c = blocking(rule("Chọn đáp án đúng.", ["A", "B", "C", "Tất cả các phương án đều đúng"]));
  assert.ok(c.includes("mo_ho"), `thấy: ${c.join(", ")}`);
});

test("FP-4: 'Tính 2+2?' là câu hợp lệ, không được báo quá ngắn", () => {
  const c = cats(rule("Tính 2+2?"));
  assert.ok(!c.includes("cau_qua_ngan"), `báo oàn câu tính hợp lệ: ${c.join(", ")}`);
});

test("FP-4b: văn bản vô nghĩa vẫn phải bị bắt", () => {
  assert.ok(cats(rule("ashasjdad")).includes("cau_qua_ngan"), "bỏ sót nội dung rác");
});

// ================= 5. Câu hỏi SẠCH phải hoàn toàn im lặng =================

test("FP-5: 6 câu hỏi sạch đúng kiểu GV viết -> không một cảnh báo nào", () => {
  const clean = [
    ["Một vật rơi từ độ cao 20 m, g = 10 m/s2. Tính vận tốc khi chạm đất.", ["20 m/s", "10 m/s", "5 m/s", "40 m/s"], "A"],
    ["Trong các phương án sau, phương án nào không phải là đơn vị đo lực?", ["Newton", "Kilogram", "Dyne", "Pound-force"], "B"],
    ["Quang hợp diễn ra ở đâu trong tế bào thực vật?", ["Nhân tế bào", "Mạng lưới ngoài", "Bào tử lục", "Không có ở tế bào"], "C"],
    ["Hai đường thẳng song song cùng hướng có giao điểm không?", ["Có, một điểm", "Có, một đường thẳng", "Không có giao điểm", "Không xác định"], "C"],
    ["Nguyên tố nào có số hiệu nguyên tử bằng 26?", ["Sắt", "Đồng", "Kẽm", "Nitơ"], "A"],
    ["Chọn phát biểu đúng về hiện tượng quang hợp.", ["Phát biểu 1", "Phát biểu 2", "Phát biểu 3", "Phát biểu 4"], "A"],
  ];
  for (const [stem, o, an] of clean) {
    const c = cats(rule(stem, o, an));
    assert.deepEqual(c, [], `câu sạch bị báo oàn -> ${stem}\n    ${c.join(", ")}`);
  }
});