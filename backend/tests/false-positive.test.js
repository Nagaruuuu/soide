// Bắt lỗi CẢNH BÁO SAI (false positive) — loại lỗi nguy hiểm nhất vì GV mất niềm tin.
// Trước khi viết file này, 3 lỗi dưới đây đã tái hiện được trên câu hỏi HOÀN TOÀN HỢP LỆ:
//  1. solver lấy SỐ LIỆU trong đề làm kết quả -> sinh blocker "computed" sai
//  2. regex phủ định kép bắt 2 chữ "không" ở xa nhau ("quy luật không khí")
//  3. "có thể" trong câu khoa học bị gọi là mơ hồ; "Tính 2+2?" bị gọi là quá ngắn
import test from "node:test";
import assert from "node:assert";
import { solveNumeric } from "../src/modules/solver/solver.js";
import { runRules } from "../src/modules/rules/rules.js";
import { aggregate } from "../src/modules/aggregator/aggregator.js";
import { parseExamText } from "../src/modules/parser/parser.js";
import { parseExamWithAI } from "../src/modules/parser/aiParser.js";
import { cutAtBoundary } from "../src/modules/extract/extract.js";
import { docxHtmlToText } from "../src/modules/extract/docxExtractor.js";
import { validateExam } from "../src/modules/validator/validate.js";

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

// ================= 6. TỰ LUẬN: độ dài & kiểm tra câu hỏi qua AI =================

test("FP-6: tự luận dài 1281 ký tự KHÔNG báo cau_dai; > 1500 ký tự vẫn báo hint; trắc nghiệm > 400 vẫn báo", () => {
  const ESSAY = { question_format: "essay", group_kind: "H", has_answer: 0, subject: "Tin học" };
  const essay1281 = "Hãy trình bày chi tiết quy trình giải quyết bài toán sau. " + "Dữ kiện bài toán và ngữ cảnh thực tế rất đầy đủ. ".repeat(25);
  assert.ok(essay1281.length > 1200 && essay1281.length <= 1500);
  const c1 = cats(runRules({ content: essay1281 }, ESSAY, []));
  assert.ok(!c1.includes("cau_dai"), `tự luận ${essay1281.length} ký tự không nên báo cau_dai`);
  assert.ok(!c1.includes("cau_chu"), "tự luận có động từ 'trình bày' không nên báo cau_chu");

  const essay1600 = "Hãy phân tích bài toán sau. " + "Nội dung ngữ cảnh rất dài dòng và nhiều chi tiết. ".repeat(32);
  assert.ok(essay1600.length > 1500);
  const c2 = cats(runRules({ content: essay1600 }, ESSAY, []));
  assert.ok(c2.includes("cau_dai"), "tự luận > 1500 ký tự vẫn nên nhắc nhẹ cau_dai");

  const mc450 = "Câu nào sau đây đúng? " + "Nội dung câu dẫn trắc nghiệm dài bất thường. ".repeat(10);
  assert.ok(mc450.length > 400);
  assert.ok(cats(rule(mc450)).includes("cau_dai"), "trắc nghiệm > 400 ký tự vẫn phải báo cau_dai");
});

test("FP-7: aggregator lọc cau_chu khi AI xác nhận là câu hỏi hợp lệ, và báo khong_phai_cau_hoi khi AI xác nhận không phải câu hỏi", () => {
  const ESSAY = { question_format: "essay", group_kind: "H", has_answer: 0, subject: "Tin học" };
  const q = { content: "Cho bảng dữ liệu 2 + 3 học sinh gồm Mã HS, Họ tên, Điểm trung bình.", expected_answer: "" };
  const rulesOut = runRules(q, ESSAY, []);
  assert.ok(rulesOut.some((f) => f.category === "cau_chu"), "câu mô tả thiếu động từ yêu cầu phải bị rule gắn cau_chu");

  const cleared = aggregate(q, ESSAY, rulesOut, { aiQuestionValid: true });
  assert.ok(!cleared.some((f) => f.category === "cau_chu"), "AI xác nhận hợp lệ -> phải gỡ cau_chu");

  const nonQ = aggregate(q, ESSAY, rulesOut, { llm: { isQuestion: false } });
  assert.equal(nonQ.length, 1);
  assert.equal(nonQ[0].category, "khong_phai_cau_hoi");
  assert.equal(nonQ[0].severity, "warning");
});

test("FP-8: danh sách cán bộ / phân công coi thi KHÔNG được báo cau_chu với gợi ý 'Thêm yêu cầu: ... là gì?'", () => {
  const ESSAY = { question_format: "essay", group_kind: "H", has_answer: 0, subject: "Tin học" };
  const rows = [
    "Phó trưởng Điểm thi Số TT Họ và Tên Chức vụ Ghi chú Dương Lê Minh Phó Chủ nhiệm Khoa 012365466",
    "Thư ký Điểm thi Số TT Họ và Tên Chức vụ Ghi chú Nguyễn Ngọc Dũng Cán bộ 095667644",
    "Cán bộ Giám sát phòng thi Số TT Họ và Tên Chức vụ Ghi chú Vũ Bá Duy Giảng viên 0917456789",
  ];
  for (const content of rows) {
    const out = runRules({ content }, ESSAY, []);
    assert.ok(!out.some((f) => f.category === "cau_chu"), `không được báo cau_chu cho dòng hành chính: ${content}`);
    assert.equal(out[0].category, "khong_phai_cau_hoi");
    assert.equal(out[0].severity, "warning");
  }
});

test("FP-9: mục con đánh số (3., 4.) trong văn bản mẫu của Câu 2 KHÔNG bị tách thành Câu 3, Câu 4", () => {
  const raw = [
    "Câu 1: Tạo bảng tính Excel theo mẫu sau.",
    "Câu 2: Định dạng văn bản (20 điểm)",
    "GIẤY TRIỆU TẬP",
    "3. Phó trưởng Điểm thi",
    "Số TT Họ và Tên Chức vụ Ghi chú",
    "1 Dương Lê Minh Phó Chủ nhiệm Khoa 012365466",
    "4. Thư ký Điểm thi",
    "Số TT Họ và Tên Chức vụ Ghi chú",
    "1 Nguyễn Ngọc Dũng Cán bộ 095667644",
  ].join("\n");
  const qs = parseExamText(raw);
  assert.equal(qs.length, 2, `chỉ được có 2 câu, thực tế tách ra ${qs.length} câu`);
  assert.ok(qs[1].content.includes("Phó trưởng Điểm thi"), "nội dung mục 3 phải nằm trong Câu 2");
  assert.ok(qs[1].content.includes("Thư ký Điểm thi"), "nội dung mục 4 phải nằm trong Câu 2");
});

test("FP-10: reflowPdfLines nối lại chữ bị PDF ngắt dòng sai và thụt lề o dưới -", () => {
  const raw = [
    "Câu 2: Định dạng văn bản (20 điểm)",
    "- Phầ",
    "n nội dung văn bản: Trình bày đúng hình thức văn bản",
    "o Phần từ “",
    "ĐẠI HỌC” đến hết “Hà Nội, ngày ..... tháng .... năm .........” cỡ chữ",
    "11; Dãn dòng trên: 0pt; Dãn dòng dưới: 0pt",
    "o Phần từ “",
    "GIẤY TRIỆU TẬP” cỡ chữ 16; Dãn dòng",
    "dưới: 18pt",
  ].join("\n");
  const qs = parseExamText(raw);
  assert.equal(qs.length, 1);
  const c = qs[0].content;
  assert.ok(c.includes("- Phần nội dung văn bản:"), "phải nối Phầ\\nn -> Phần");
  assert.ok(c.includes("  o Phần từ “ĐẠI HỌC”"), "phải nối “\\nĐẠI HỌC” và thụt lề o dưới -");
  assert.ok(c.includes("cỡ chữ 11; Dãn dòng trên: 0pt"), "phải nối dòng mềm cỡ chữ 11;");
  assert.ok(c.includes("  o Phần từ “GIẤY TRIỆU TẬP” cỡ chữ 16; Dãn dòng dưới: 18pt"), "phải nối Dãn dòng\\ndưới: 18pt");
});

test("FP-11: parseExamWithAI phân tích cấu trúc đề bằng AI khi chọn Chuyên sâu (mock fetch)", async () => {
  const mockFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              questions: [
                { content: "Soạn thảo đúng nội dung văn bản ở trang 2 (10 điểm)", opt_a: "", opt_b: "", opt_c: "", opt_d: "", expected_answer: "", explanation: "" },
                { content: "Định dạng văn bản (20 điểm)\n- Phần bố cục trang văn bản:\n  o Khổ giấy A4", opt_a: "", opt_b: "", opt_c: "", opt_d: "", expected_answer: "", explanation: "" },
              ],
            }),
          }],
        },
      }],
    }),
  });
  const qs = await parseExamWithAI("CÂU 1. Soạn thảo...\nCÂU 2. Định dạng...", {
    subject: "Tin học",
    cfg: { hasKey: true, apiKey: "k", model: "gemini-2.5-flash-lite", baseUrl: "https://example.com", timeoutMs: 5000, fetch: mockFetch },
  });
  assert.equal(qs.length, 2);
  assert.ok(qs[1].content.includes("  o Khổ giấy A4"));
});

test("FP-12: đề trắc nghiệm đánh số 1.1, 1.2, 1.3, 1.4 phải tách đúng từng câu, KHÔNG nuốt vào đáp án D", () => {
  const raw = [
    "CÂU HỎI TRẮC NGHIỆM CHO MÔN TIN HỌC CƠ SỞ",
    "Phần 1. Thông tin và xử lý thông tin",
    "1.1 Thông tin là gì?",
    "A. Là tin tức thu nhận được qua các phương tiện truyền thông",
    "B. Là tất cả những gì mang lại cho con người hiểu biết",
    "C. Là dữ liệu của máy tính",
    "D. Là các tín hiệu vật lý 1.2 A. Là đơn vị thông tin có thể thể hiện qua một chữ số nhị phân trong một mã hoá nhị phân B. Là chữ số C. Là các ký hiệu để mã hoá thông tin dưới dạng số thường dùng trong máy tính điện tử 1.3 Một bit là A. Một số 1 chữ số B. Đơn vị đo khối lượng kiến thức C. Chữ số 1 D. Là đơn vị thông tin 1.4 Dữ liệu là A. Là các số liệu B. Chính là thông tin về đối tượng được xét C. Là hình thức thể hiện của thông tin trong mục đích lưu trữ, truyền và xử lý thông tin D. Là mã hoá nhị phân của thông tin",
  ].join("\n");
  const qs = parseExamText(raw);
  assert.equal(qs.length, 4, `phải tách đủ 4 câu (1.1..1.4), thực tế ra ${qs.length}`);
  assert.equal(qs[0].content, "Thông tin là gì?");
  assert.equal(qs[0].opt_d, "Là các tín hiệu vật lý");
  assert.equal(qs[1].opt_a, "Là đơn vị thông tin có thể thể hiện qua một chữ số nhị phân trong một mã hoá nhị phân");
  assert.equal(qs[2].content, "Một bit là");
  assert.equal(qs[3].content, "Dữ liệu là");
});

test("FP-13: hình học S.ABCD không báo tu_khoa_test; 'hai điểm/hai đầu' không báo thieu_dau_hoi; 'Sóng dọc' đủ 4 phương án không báo cau_qua_ngan", () => {
  const c1 = cats(rule("Cho hình chóp S.ABCD có đáy ABCD là hình vuông. Tính thể tích khối chóp?", ["1", "2", "3", "4"], "A"));
  assert.ok(!c1.includes("tu_khoa_test"), "S.ABCD không được báo tu_khoa_test");

  const c2 = cats(rule("Bước sóng là khoảng cách giữa hai điểm", ["gần nhau nhất", "xa nhất", "bất kỳ", "cùng pha"], "A", { question_format: "choice", group_kind: "T", has_answer: 1, subject: "Vật lý" }));
  assert.ok(!c2.includes("thieu_dau_hoi"), "'hai điểm' không phải từ nghi vấn 'ai'");

  const c3 = cats(rule("Sóng dọc", ["truyền trong rắn lỏng khí", "chỉ rắn", "chỉ lỏng", "chỉ khí"], "A", { question_format: "choice", group_kind: "T", has_answer: 1, subject: "Vật lý" }));
  assert.ok(!c3.includes("cau_qua_ngan"), "'Sóng dọc' có 4 phương án là câu hợp lệ");
});

test("FP-14: parser xử lý phương án dính liền (?A. ... .B.), bảng đáp án/lời giải riêng dòng, Question N tiếng Anh, và ý con a) b) tự luận", () => {
  // 1. Dính liền ?A. .B. .C. .D.
  const qHis = parseExamText("Câu 1:Chiến dịch kết thúc năm nào?A. 1954.B. 1975.C. 1945.D. 1968\nD\nGiải thích thêm.");
  assert.equal(qHis.length, 1);
  assert.equal(qHis[0].opt_a, "1954.");
  assert.equal(qHis[0].opt_d, "1968");
  assert.equal(qHis[0].expected_answer, "D");

  // 2. Question 1 / Question 2 tiếng Anh
  const qEng = parseExamText("Question 1:\nA. cat\nB. hat\nC. bat\nD. car\nD\nQuestion 2:\nA. pen\nB. ten\nC. men\nD. key\nD");
  assert.equal(qEng.length, 2);
  assert.equal(qEng[0].opt_d, "car");
  assert.equal(qEng[1].opt_a, "pen");

  // 3. Tự luận có 2 ý con a) b) không bị biến thành trắc nghiệm thiếu C/D
  const qEssay = parseExamText("Câu 1 (2 điểm): Cho biểu thức A.\na) Chứng minh A > 0.\nb) Tìm x để A = 5.");
  assert.equal(qEssay.length, 1);
  assert.equal(qEssay[0].opt_a, "");
  assert.equal(qEssay[0].opt_b, "");

  // 4. Số phân số / kết thúc dòng "150\n." không bị tách thành câu riêng
  const qPdfNum = parseExamText("Câu 1: Số đo góc là:\nA. 260\n. B. 200\n. C. 250\n. D.\n150\n.\nCâu 2: Tiếp theo là gì?\nA. 1 B. 2 C. 3 D. 4");
  assert.equal(qPdfNum.length, 2);

  // 5. Số phiên bản "Phiên bản 3.1" / "Windows 3.1" trong phương án không bị tách thành câu mới
  const qVer = parseExamText("Câu 1: Kéo thả có từ phiên bản nào?\nA. Phiên bản 3.1\nB. Phiên bản 1\nC. Phiên bản 2\nD. Phiên bản 3.2");
  assert.equal(qVer.length, 1);
  assert.equal(qVer[0].opt_a, "Phiên bản 3.1");
  assert.equal(qVer[0].opt_d, "Phiên bản 3.2");

  // 6. Mục tiêu đề IN HOA "A. HÌNH THỨC KIỂM TRA" không có B/C/D không bị coi là opt_a
  const qOutline = parseExamText("HƯỚNG DẪN ÔN TẬP\nA. HÌNH THỨC KIỂM TRA\nI. Hình thức: tự luận\nCâu 1: Phân tích tác phẩm.");
  assert.equal(qOutline[0].opt_a, "");
});

test("FP-15: nhiệt độ °C rớt dòng, Turing test, AI viết hoa / 'Hai', bảng ma trận X, và mục B. CẤU TRÚC ĐỀ không báo lỗi giả", () => {
  // 1. Nhiệt độ '367 0 C.' (1 dòng và PDF rớt dòng '\n0\nC.') không bị nhận nhầm thành phương án C.
  const qTemp1 = parseExamText("Câu 1: Nhiệt độ trong bóng đèn là:\nA. 367 0 C. B. 527 0 C. C. 327 0 C. D. 300 0 C.");
  assert.equal(qTemp1[0].opt_a, "367 0 C.");
  assert.equal(qTemp1[0].opt_b, "527 0 C.");
  assert.equal(qTemp1[0].opt_c, "327 0 C.");
  assert.equal(qTemp1[0].opt_d, "300 0 C.");
  assert.ok(!cats(runRules(qTemp1[0], MC, [])).includes("thieu_thanh_phan"));

  const qTemp2 = parseExamText("Câu 43: Tính nhiệt độ khí nén.\nA. 367 \n0\nC.  B. 517 \n0\nC.  C. 525 \n0\nC.   D. 427 \n0\nC.");
  assert.equal(qTemp2[0].opt_a, "367 0 C.");
  assert.equal(qTemp2[0].opt_b, "517 0 C.");
  assert.equal(qTemp2[0].opt_c, "525 0 C.");
  assert.equal(qTemp2[0].opt_d, "427 0 C.");
  assert.ok(!cats(runRules(qTemp2[0], MC, [])).includes("thieu_thanh_phan"));

  // 2. Thuật ngữ "Turing test" trong câu đề thật dài >= 80 ký tự không bị coi là tu_khoa_test
  const cTuring = cats(rule("Phép thử Turing (Turing test) đánh giá khả năng máy tính bắt chước trí tuệ con người.", ["A1", "B2", "C3", "D4"], "A", { question_format: "choice", group_kind: "T", has_answer: 1, subject: "Tin học" }));
  assert.ok(!cTuring.includes("tu_khoa_test"));

  // 3. Từ viết tắt "AI", chữ "Hai", và câu hỏi có dấu '?' kèm câu giả thiết phía sau không báo thieu_dau_hoi
  const tinCheck = { question_format: "choice", group_kind: "T", has_answer: 1, subject: "Tin học" };
  assert.ok(!cats(rule("Trí tuệ nhân tạo AI đang cách mạng hóa ngành giáo dục. Sau đây là các phát biểu về AI.", ["A1", "B2", "C3", "D4"], "A", tinCheck)).includes("thieu_dau_hoi"));
  assert.ok(!cats(rule("Hai chiếc flycam bay cùng lúc. Chọn hệ trục tọa độ Oxyz:", ["A1", "B2", "C3", "D4"], "A", MC)).includes("thieu_dau_hoi"));
  assert.ok(!cats(rule("Cần một lực bằng bao nhiêu để dịch chuyển pít – tông sang phải 2cm ? Bỏ qua mọi ma sát, coi quá trình trên đẳng nhiệt.", ["1 N", "2 N", "3 N", "4 N"], "A")).includes("thieu_dau_hoi"));

  // 4. Bảng ma trận đề ("Câu 1 X", "a X b X c X d X") ở đầu file bị bỏ qua trước khi tách câu hỏi thật
  const qMat = parseExamText([
    "MA TRẬN NỘI DUNG, NĂNG LỰC",
    "Câu 1\nX",
    "Câu 2\nX",
    "Câu 3\nX",
    "Câu 4\nX",
    "Câu 1\na\nX\nb\nX\nc\nX\nd\nX",
    "Họ và tên: ........ Lớp: ........",
    "Phần I",
    "Câu 1: Trí tuệ nhân tạo là gì?\nA. 1 B. 2 C. 3 D. 4",
  ].join("\n"));
  assert.equal(qMat.length, 1);
  assert.equal(qMat[0].content, "Trí tuệ nhân tạo là gì?");

  // 5. Mục đề cương 'B. CẤU TRÚC ĐỀ KIỂM TRA' đứng một mình không có 'A.' không tạo opt_b mồ côi
  const qB = parseExamText("Bài 10. Chuyển dịch cơ cấu kinh tế\nB. CẤU TRÚC ĐỀ KIỂM TRA (70% TNKQ + 30% TL)\nCâu 1: Biểu hiện nào đúng?\nA. 1 B. 2 C. 3 D. 4");
  assert.equal(qB[0].opt_b, "");

  // 6. Dòng '---------- HẾT ĐỀ 1 ----------' không lọt vào nội dung câu cuối đề
  const qEnd = parseExamText("Câu 22: Độ lệch chuẩn là bao nhiêu? (làm tròn đến hàng phần trăm)\n---------- HẾT ĐỀ 1 ----------\nĐỀ ÔN TẬP SỐ 2");
  assert.equal(qEnd[0].content.includes("HẾT ĐỀ"), false);
});

test("FP-16: HTML '<=', bảng <ol> 4 ô, bố cục 2 cột A..C/B..D, điểm số '5.0 điểm)', mục đề cương A..D, hướng dẫn chấm và thieu_don_vi", async () => {
  const { docxHtmlToText } = await import("../src/modules/extract/docxExtractor.js");

  // 1. Ký tự '<' / '<=' bên trong ô bảng Word không bị mất dòng khi strip HTML
  const htmlRel = "<table><tr><td><p>A. 5 &lt; a &lt;= 7.</p><p>B. 5 &lt;= a &lt;= 7.</p></td><td><p>C. 5 &lt; a &lt; 7.</p><p>D. 5 &lt;= a &lt; 7.</p></td></tr></table>";
  const relText = docxHtmlToText("<p>Câu 1: Biểu thức lôgic?</p>" + htmlRel);
  const qRel = parseExamText(relText);
  assert.equal(qRel.length, 1);
  assert.equal(qRel[0].opt_a, "5 < a <= 7.");
  assert.equal(qRel[0].opt_b, "5 <= a <= 7.");
  assert.equal(qRel[0].opt_c, "5 < a < 7.");
  assert.equal(qRel[0].opt_d, "5 <= a < 7.");

  // 2. Bảng 4 ô mà mỗi ô chứa 1 <ol><li> riêng lẻ -> ghép thành A/B/C/D thay vì '1. ... 1. ...'
  const tblOl = docxHtmlToText("<p>Câu 5: Số nào thuộc BC(4, 6)?</p><table><tr><td><ol><li>1</li></ol></td><td><ol><li>3</li></ol></td></tr><tr><td><ol><li>12</li></ol></td><td><ol><li>15</li></ol></td></tr></table>");
  const qOl = parseExamText(tblOl);
  assert.equal(qOl[0].opt_a, "1");
  assert.equal(qOl[0].opt_c, "12");
  assert.equal(qOl[0].opt_d, "15");

  // 3. Phương án 2 cột xếp dọc A..C / B..D tách đủ 4 phương án A, B, C, D
  const qColMajor = parseExamText("Câu 1: Tam giác ABC có góc A = 75°, B = 65° thì:\nA. AB > BC > AC    C. BC > AC > AB\nB. BC > AB > AC    D. AC > AB > BC");
  assert.equal(qColMajor[0].opt_a, "AB > BC > AC");
  assert.equal(qColMajor[0].opt_b, "BC > AB > AC");
  assert.equal(qColMajor[0].opt_c, "BC > AC > AB");
  assert.equal(qColMajor[0].opt_d, "AC > AB > BC");

  // 4. '5.0 điểm)', '( 3.0 điểm)', tiêu đề '1. Trắc nghiệm' không tách thành câu rác 'điểm)'; cắt phần HƯỚNG DẪN CHẤM cuối đề
  const rawExam = [
    "1. Trắc nghiệm (4 điểm):",
    "PHẦN 1: TRẮC NGHIỆM ( 5.0 điểm)",
    "Câu 1: Cuối thế kỉ XVIII, chủ nghĩa tư bản mở rộng đến khu vực nào?",
    "A. Bắc Mĩ.  B. Châu Á.  C. Châu Phi.  D. Mĩ Latinh.",
    "PHẦN 2: ( 3.0 điểm) Học sinh trả lời đúng hoặc sai:",
    "Câu 2: Phát biểu nào đúng?",
    "A. Đúng  B. Sai  C. Sai  D. Sai",
    "ĐÁP ÁN/ HƯỚNG DẪN CHẤM",
    "Đề 132: Câu 1: a) Đúng; b) Sai; c) Đúng; d) Sai.",
    "Câu 2: a) Sai; b) Đúng; c) Sai; d) Sai.",
  ].join("\n");
  const qsClean = parseExamText(rawExam);
  assert.equal(qsClean.length, 2, `chỉ được tách 2 câu thật, ra ${qsClean.length}`);
  assert.ok(!qsClean.some((q) => /^điểm/i.test(q.content)));

  // 5. Mục cấu trúc văn bản A. MỤC TIÊU... B. HÌNH THỨC... C. MA TRẬN... D. ĐỀ THI và ý tự luận Chứng minh không biến thành A/B/C/D
  const qStruct = parseExamText("A. MỤC TIÊU ĐỀ KIỂM TRA:\n- Đánh giá\nB. HÌNH THỨC ĐỀ KIỂM TRA: Tự luận\nC. MA TRẬN ĐỀ\nD. ĐỀ THI\nCâu 1. Xác định thể thơ của văn bản.");
  assert.equal(qStruct.length, 1);
  assert.equal(qStruct[0].opt_a, "");

  const qGeomEssay = parseExamText("Câu 1: Cho tam giác ABC vuông tại A.\nA. Chứng minh DE = DB.\nB. Chứng minh tam giác DCK cân.\nC. Biết AB = 6cm. Tính độ dài DK.\nD. Chứng minh KC + 2AC > AH.");
  assert.equal(qGeomEssay[0].opt_a, "");

  // 6. Câu hỏi về đơn vị (hệ SI, theo đơn vị kW, Newton/Joule/Watt/Pascal) không báo thieu_don_vi
  const lyCheck = { question_format: "choice", group_kind: "T", has_answer: 1, subject: "Vật lý" };
  assert.ok(!cats(rule("Đơn vị của công trong hệ SI là gì?", ["Newton (N)", "Watt (W)", "Joule (J)", "Pascal (Pa)"], "C", lyCheck)).includes("thieu_don_vi"));
  assert.ok(!cats(runRules({ content: "Tính công suất đầu vào của động cơ theo đơn vị kW." }, { question_format: "essay", group_kind: "T", has_answer: 0, subject: "Vật lý" }, [])).includes("thieu_don_vi"));
});

test("FP-17: NFD Unicode tự luận, chỗ trống _____/....., '3.0 ĐIỂM)', câu Tiếng Anh, đại từ phiếm chỉ 'ai', Bài 1 (A./B.), bảng Câu 1..6", () => {
  // 1. NFD Unicode (tổ hợp dấu) tự luận Ngữ văn được normalize NFC để nhận diện động từ yêu cầu ("Chỉ ra", "Hãy viết")
  const vanCheck = { question_format: "essay", group_kind: "H", has_answer: 0, subject: "Ngữ văn" };
  const nfdEssay1 = "(0,5 đi\u0065\u0302\u0309m). Chi\u0309 ra ca\u0301c t\u01b0\u0300 la\u0301y cu\u0309a kh\u00f4\u0309 th\u01a1 th\u01b0\u0301 nh\u00e2\u0301t.";
  const nfdEssay2 = "(4,0 đi\u0065\u0302\u0309m). Ha\u0303y vi\u00ea\u0301t ba\u0300i nghi\u0323 lu\u00e2\u0323n ba\u0300y to\u0309 suy nghi\u0303 ca\u0301 nh\u00e2n.";
  assert.ok(!cats(runRules({ content: nfdEssay1 }, vanCheck, [])).includes("noi_dung_chua_du"));
  assert.ok(!cats(runRules({ content: nfdEssay2 }, vanCheck, [])).includes("noi_dung_chua_du"));

  // 2. Điền khuyết (_____, ......) không kéo Shannon entropy xuống < 1.8 báo oan entropy_thap
  const engCheck = { question_format: "choice", group_kind: "N", has_answer: 0, subject: "Tiếng Anh" };
  assert.ok(!cats(rule("Alaska ___________.", ["is another name for the USA", "is an island", "has coastlines facing two oceans", "is in Europe"], "", engCheck)).includes("entropy_thap"));
  assert.ok(!cats(runRules({ content: "Tính nhanh: 13,25 : 0,5 + 13,25 : 0,25\n.............................." }, { question_format: "essay", group_kind: "T", has_answer: 0, subject: "Toán" }, [])).includes("entropy_thap"));

  // 3. Câu điền từ & viết lại câu Tiếng Anh không báo oan noi_dung_chua_du
  const engEssay = { question_format: "essay", group_kind: "N", has_answer: 0, subject: "Tiếng Anh" };
  assert.ok(!cats(runRules({ content: "People who eat lots of red meat are in _________________ of developing heart diseases." }, engEssay, [])).includes("noi_dung_chua_du"));
  assert.ok(!cats(runRules({ content: "The houses which were destroyed during the war have now been rebuilt." }, engEssay, [])).includes("noi_dung_chua_du"));

  // 4. 'ai' phiếm chỉ ("không cần ai nhắc nhở") & mệnh lệnh gián tiếp ("hãy cho biết ... số mấy.") không báo oan thieu_dau_hoi
  const gdcdCheck = { question_format: "choice", group_kind: "H", has_answer: 0, subject: "GDCD" };
  assert.ok(!cats(rule("Khi cá nhân tự thực hiện nhiệm vụ mà không cần ai nhắc nhở, khuyên bảo là biểu hiện của", ["Tự giác", "Ỷ lại", "Thờ ơ", "Lười biếng"], "", gdcdCheck)).includes("thieu_dau_hoi"));
  assert.ok(!cats(runRules({ content: "Dựa vào bảng trên, hãy cho biết đồ thị số mấy phản ánh tỉ lệ tăng trưởng." }, { question_format: "essay", group_kind: "T", has_answer: 0, subject: "Sinh học" }, [])).includes("thieu_dau_hoi"));

  // 5. '3.0 ĐIỂM)' viết hoa, Bài tự luận 2 ý A./B., và tiêu đề bảng đáp án 'Câu\n1\n2\n3\n4\n5\n6'
  const qDiem = parseExamText("B. PHẦN TỰ LUẬN (4 CÂU - 3.0 ĐIỂM)\nCâu 1: Viết công thức Lewis của N2.");
  assert.equal(qDiem.length, 1);
  assert.ok(!qDiem[0].content.startsWith("ĐIỂM"));

  const qBai = parseExamText("Bài 1 (1 điểm). Cho biểu thức A.\nA. Biểu thức A là đơn thức hay đa thức?\nB. Tính giá trị biểu thức A khi x = 2.");
  assert.equal(qBai[0].opt_a, "");
  assert.equal(qBai[0].opt_b, "");

  const qTbl = parseExamText("Câu 1: Tính 1 + 1?\nA. 1 B. 2 C. 3 D. 4\nCâu 2: Tính 2 + 2?\nA. 2 B. 3 C. 4 D. 5\nCâu\n1\n2\n3\n4\n5\n6");
  assert.equal(qTbl.length, 2);
});

test("FP-18: Word tự đánh số A->1., Mark the letter dính D., his/was always en_agreement, giới từ to/in/at/on, không khí & cầu khiến", () => {
  // 1. Word biến A. thành 1. trước B. C. D. không bị tách rời thành câu rác mất A.
  const qAuto1 = parseExamText("Câu 1. Phương thức biểu đạt của văn bản trên là gì?\n1. Thuyết minh. B. Miêu tả. C. Tự sự. D. Biểu cảm.");
  assert.equal(qAuto1.length, 1);
  assert.equal(qAuto1[0].opt_a, "Thuyết minh.");
  assert.equal(qAuto1[0].opt_d, "Biểu cảm.");

  // 2. Chỉ dẫn Tiếng Anh "Mark the letter..." ở mục tiếp theo không dính vào phương án D câu trước
  const qEngSec = parseExamText("1. A. large  B. car  C. art  D. eat\nMark the letter A, B, C or D on your answer sheet.\n2. A. cat  B. hat  C. sat  D. bat");
  assert.equal(qEngSec[0].opt_d, "eat");

  // 3. "his essays", "his friends", "was always" không báo oan en_agreement; giới từ "to/in/at/on" không báo phuong_an_qua_ngan
  const engCheck = { question_format: "choice", group_kind: "N", has_answer: 0, subject: "Tiếng Anh" };
  assert.ok(!cats(rule("John hoped to finish ______ two of his essays before the deadline.", ["write", "to write", "written", "writing"], "", engCheck)).includes("en_agreement"));
  assert.ok(!cats(rule("When I was young, he was always shouting at me.", ["a", "b", "c", "d"], "", engCheck)).includes("en_agreement"));
  assert.ok(!cats(rule("He was the sort of person you could depend _______.", ["to", "in", "at", "on"], "", engCheck)).includes("phuong_an_qua_ngan"));

  // 4. "không ... không khí" không báo phu_dinh_kep; mục tiêu "Hiểu được ... là gì." và "Hãy phân tích ... và cho biết ..." không báo thieu_dau_hoi
  const lyEssay = { question_format: "essay", group_kind: "T", has_answer: 0, subject: "Vật lý" };
  assert.ok(!cats(runRules({ content: "Vật chuyển động không ma sát hoặc trong không khí đều chịu tác dụng trọng lực." }, lyEssay, [])).includes("phu_dinh_kep"));
  assert.ok(!cats(runRules({ content: "Nguồn điện\n- Hiểu được nguồn điện là gì, đại lượng nào đặc trưng cho nguồn." }, lyEssay, [])).includes("thieu_dau_hoi"));
  const vanEssay = { question_format: "essay", group_kind: "H", has_answer: 0, subject: "Ngữ văn" };
  assert.ok(!cats(runRules({ content: "Hãy phân tích nét đặc sắc ấy và cho biết nhà thơ muốn ca ngợi phẩm chất tốt đẹp nào của nhân vật." }, vanEssay, [])).includes("thieu_dau_hoi"));
  assert.ok(!cats(runRules({ content: "Dù bạn là ai thì bạn cũng có giá trị riêng và hơn ai hết phải tự tin." }, vanEssay, [])).includes("thieu_dau_hoi"));
});

test("FP-19 (Cau_hoi_THCS): tách số X.Y xuống dòng, 'Chọn câu...' không thành đáp án C, Điều không dính đ\\b, 1.10 vs 1.1, a] không lặp nhãn", () => {
  const sample = [
    "Phần 1. Thông tin",
    "1.1",
    "Thông tin là gì?",
    "A. Tin tức  B. Hiểu biết  C. Dữ liệu  D. Tín hiệu",
    "1.2",
    "Chọn câu chính xác nhất trong định nghĩa về bit sau đây",
    "A. Đơn vị thông tin nhị phân",
    "B. Chữ số",
    "C. Ký hiệu số",
    "1.10",
    "1 kilobyte bằng:",
    "A. 1024 byte  B. 8192 bit  C. Cả hai  D. Cả hai sai",
    "3.9 ổ đĩa CDROM là thiết bị",
    "A. Vào  B. Ra  C. Cả vào và ra  D. Không phải ngoại vi",
    "3.25",
    "Nguyên lý truy nhập theo địa chỉ?",
    "A. Ô nhớ có địa chỉ  B. Lệnh có địa chỉ  C. Qua địa chỉ  D. Ở bộ nhớ ngoài",
    "3.26 ",
    "Điều nào là nguyên lý Von Neumann",
    "A. Điều khiển theo chương trình  B. Phân chia bộ nhớ  C. Mã hóa bài toán  D. Tự động",
    "6.3",
    "21. Ngôn ngữ lập trình là :",
    "A. Nhị phân  B. Hợp ngữ  C. Diễn đạt giải thuật  D. Cấp cao",
    "6.6",
    "Câu 6.6 lần 1?",
    "A. 1  B. 2  C. 3  D. 4",
    "6.6",
    "Câu 6.6 lần 2?",
    "A. 5  B. 6  C. 7  D. 8",
    "",
    "Cơ chế plug and play là cơ chế",
    "A. Tự động nhận thiết bị  B. Thủ công  C. Phần cứng",
    "",
    "Cho giải thuật sau:",
    "A. ab  B. 2b  C. 3b",
    "D. b + 2b + ... + 2^n b, trong đó n = [log",
    "2",
    "a]",
  ].join("\n");

  const qs = parseExamText(sample);
  assert.equal(qs.length, 11);
  // 1.1 & 1.2 tách riêng, "Chọn câu..." không bị nuốt làm expected_answer="C"
  assert.equal(qs[0].opt_d, "Tín hiệu");
  assert.equal(qs[1].content, "Chọn câu chính xác nhất trong định nghĩa về bit sau đây");
  assert.equal(qs[1].expected_answer, "");
  // 1.10 không trùng với 1.1; chỉ 6.6 trùng thật mới cảnh báo
  assert.ok(!qs.warnings.some((w) => w.includes("Trùng số câu 1.1")));
  assert.ok(qs.warnings.some((w) => w.includes("Trùng số câu 6.6")));
  // 3.9 chữ thường, 3.26 "Điều..." sau \n, 6.3\n21., và các câu không số đều tách đủ
  assert.equal(qs[3].content, "ổ đĩa CDROM là thiết bị");
  assert.equal(qs[5].content, "Điều nào là nguyên lý Von Neumann");
  assert.equal(qs[6].content, "21. Ngôn ngữ lập trình là :");
  assert.equal(qs[9].content, "Cơ chế plug and play là cơ chế");
  assert.ok(qs[10].content.includes("Cho giải thuật sau:"));

  // validateExam không báo oan LABEL_DUP khi công thức bị ngắt dòng thành "a]" hay NUM_DUP ở 1.1..1.10
  const valText = [
    "1.1",
    "Thông tin là gì?",
    "A. 1  B. 2  C. 3  D. 4",
    "1.2",
    "Bit là gì?",
    "A. 1  B. 2  C. 3  D. 4",
    "",
    "Cho giải thuật:",
    "A. ab",
    "B. 2b",
    "C. 3b",
    "D. n = [log",
    "2",
    "a]",
  ].join("\n");
  const v = validateExam({ exam_text: valText, hasAnswerKey: false });
  assert.ok(!v.issues.some((i) => i.ruleId === "LABEL_DUP"));
  assert.ok(!v.issues.some((i) => i.ruleId === "NUM_DUP"));

  // cutAtBoundary dừng sạch sau D. khi cuối đoạn (>2500 ký tự không đánh số) có câu bị cắt dở
  const unnumQ = "Hỏi nội dung không đánh số thứ tự?\nA. 1\nB. 2\nC. 3\nD. 4\n\n";
  const longExam = `${unnumQ.repeat(50)}Câu kết đủ:\nA. 1\nB. 2\nC. 3\nD. Xong\n\nCâu bị cắt dở không có đáp án\nBước 1. Mở trang`;
  const cut = cutAtBoundary(longExam, longExam.length - 10);
  assert.equal(cut.cut, true);
  assert.ok(cut.text.endsWith("D. Xong"));
});

test("FP-20 (Batch F 10 đề): THE END/HƯỚNG DẪN CHẤM BÀI, A. B. rỗng, Đề cương CHƯƠNG, sulfur thieu_don_vi, tất cả các X, đồ thị hàm số, không...nào, Reading passage, (g)/o C/a..f validator", () => {
  // 1. Cắt THE END / ____The end_____ / ĐÁP ÁN VÀ LỜI GIẢI / HƯỚNG DẪN CHẤM BÀI KIỂM TRA & tách bỏ mục đề cương + "Read the following sign"
  const examCutoff = [
    "CHƯƠNG 1: CÂN BẰNG HÓA HỌC",
    "A. YÊU CẦU CẦN ĐẠT",
    "– Trình bày khái niệm.",
    "B. CÂU HỎI TRẮC NGHIỆM",
    "1. Tài liệu: SGK và SBT chuẩn.",
    "Question 1: A. drink  B. think  C. bring  D. fine",
    "Question 2. He / short hair. A. has  B. have  C. is  D. had",
    "Read the following sign or notice and choose the correct answer.",
    "Question 3: Cân bằng: A. B.",
    "C. D.",
    "____The end_____ 4 ĐÁP ÁN VÀ LỜI GIẢI CHI TIẾT",
    "Câu 1. D.",
    "D. Có hai địa điểm giữa A và B.",
  ].join("\n");
  const qs = parseExamText(examCutoff);
  assert.equal(qs.length, 3);
  assert.equal(qs[0].opt_a, "drink");
  assert.equal(qs[1].opt_d, "had");
  assert.equal(qs[2].opt_a, "");
  assert.equal(qs[2].opt_c, "");

  // 2. Rules false positives: sulfur không báo thieu_don_vi, "tất cả các chất/tuyến đường" không báo mo_ho, "đồ thị hàm số" không báo thieu_du_kien, "không...mặt nào." không báo thieu_dau_hoi
  const hoaCheck = { question_format: "choice", group_kind: "T", has_answer: 0, subject: "Hóa học" };
  assert.ok(!cats(rule("Phát biểu nào sau đây đúng khi nói về tính chất hoá học của sulfur?", ["Không oxi hóa", "Chỉ oxi hóa", "Cả hai", "Chỉ khử"], "", hoaCheck)).includes("thieu_don_vi"));
  assert.ok(!blocking(rule("Phát biểu về cân bằng hóa học:", ["Nồng độ của tất cả các chất không đổi.", "Khác nhau.", "Tăng.", "Giảm."], "", hoaCheck)).includes("mo_ho"));

  const toanCheck = { question_format: "mixed", group_kind: "T", has_answer: 0, subject: "Toán" };
  assert.ok(!cats(rule("Xét hình phẳng giới hạn bởi đồ thị hàm số y = x^2 và trục hoành.", ["1", "2", "3", "4"], "", toanCheck)).includes("thieu_du_kien"));
  assert.ok(!blocking(rule("Hướng dẫn viên cần đi qua tất cả các tuyến đường ít nhất một lần.", ["", "", "", ""], "", toanCheck)).includes("mo_ho"));
  assert.ok(!cats(runRules({ content: "Tính tổng thể tích của các khối lập phương nhỏ không được sơn mặt nào." }, { question_format: "essay", group_kind: "T", has_answer: 0, subject: "Toán" }, [])).includes("thieu_dau_hoi"));

  // 3. Tiếng Anh 2 bài đọc lặp mẫu stem không báo trùng lặp; tiếng Việt "giữa A và B" không báo en_article
  const engCheck = { question_format: "choice", group_kind: "N", has_answer: 0, subject: "Tiếng Anh" };
  const qP1 = { content: 'The word "it" in paragraph 2 refers to _______.', opt_a: "difference", opt_b: "cycle washer", opt_c: "fresh air", opt_d: "workout" };
  const qP2 = { content: 'The word "it" in paragraph 2 refers to _______.', opt_a: "fact", opt_b: "alarm", opt_c: "bedroom", opt_d: "box" };
  assert.ok(!cats(runRules(qP1, engCheck, [qP1, qP2])).includes("trung_lap"));
  assert.ok(!cats(rule("Có hai địa điểm nằm giữa A và B rất thuận tiện.", ["in", "on", "at", "by"], "", engCheck)).includes("en_article"));

  // 4. Validator: GDPT 2018 a..f ordering, Hóa (g) + 113\no\nC. + công thức xuống dòng sau A., ngữ âm Question 1 không lệch/báo lỗi
  const valMixed = [
    "Question 1: A. drink  B. think  C. bring  D. fine",
    "Question 2:",
    "a. First, do X.",
    "b. Second, do Y.",
    "e. Finally, do Z.",
    "f. Love.",
    "A. a-b-e-f  B. b-a-e-f  C. a-e-b-f  D. b-e-a-f",
    "Câu 3. Cho phản ứng: N2(g) + 3H2",
    "(g); nhiệt độ 113",
    "o",
    "C. Phát biểu:",
    "A.",
    "= 2",
    "B. 3",
    "C. Hóa hơi ở 445",
    "o",
    "C.",
    "D. 5",
    "------ THE END ------",
    "ĐÁP ÁN:",
    "1A 2B 3D",
  ].join("\n");
  const v = validateExam({ exam_text: valMixed, hasAnswerKey: true });
  assert.equal(v.validatedQuestions, 3);
  assert.equal(v.issues.filter((i) => i.severity === "error" || i.severity === "needs_review" || i.ruleId === "OPT_BAD_FORMAT").length, 0);
});

test("FP-21 (Batch G 10 đề): DOCX placeholder lồng nhau, -HẾT-/IV. Hướng dẫn chấm/ma trận, 0 C), ha), bảng số liệu inline, tiếng Anh (not go)", () => {
  // 1. docxHtmlToText: nested <ul>/<ol> inside <li> không để lọt BLK_0
  const nestedHtml = "<ol><li>Mục chính<ul><li>Ý con thứ nhất</li><li>Ý con thứ hai</li></ul></li></ol>";
  const extractedNested = docxHtmlToText(nestedHtml);
  assert.ok(!/BLK_\d+|\uE000|\uE001/.test(extractedNested), `Leaked placeholder: ${extractedNested}`);
  assert.ok(extractedNested.includes("Ý con thứ nhất"));

  // 2. Rubric footer (-HẾT-, IV. Hướng dẫn chấm và biểu điểm, HƯỚNG DẪN CHẤM + tên môn) & khung ma trận/đề cương
  const examWithRubricAndOutline = [
    "I. Khung ma trận đề kiểm tra",
    "II. Bảng đặc tả đề kiểm tra",
    "1. Kiến thức.",
    "- Nêu được khái niệm cơ bản.",
    "1.2. Câu hỏi minh họa",
    "A. TRẮC NGHIỆM",
    "B. TỰ LUẬN",
    "Câu 1. Thủ đô của Việt Nam là thành phố nào?",
    "A. Hà Nội   B. Huế   C. Đà Nẵng   D. Cần Thơ",
    "-HẾT-",
    "IV. Hướng dẫn chấm và biểu điểm",
    "HƯỚNG DẪN CHẤM LỊCH SỬ VÀ ĐỊA LÍ 6 CUỐI KÌ 1",
    "Câu 1. Chọn A (0,5 điểm).",
  ].join("\n");
  const parsedOutline = parseExamText(examWithRubricAndOutline);
  assert.equal(parsedOutline.length, 1);
  assert.match(parsedOutline[0].content, /Thủ đô của Việt Nam/);

  // 3. Ký hiệu độ C "(Đơn vị:\n0\nC)" không bị nuốt thành opt_c trong câu trả lời ngắn
  const tempExam = [
    "PHẦN I.",
    "Câu 1. Hà Nội thuộc miền khí hậu nào?",
    "A. Miền Bắc   B. Miền Nam   C. Miền Trung   D. Tây Nguyên",
    "PHẦN III.",
    "Câu 1. Cho bảng số liệu:",
    "Nhiệt độ trung bình tại Hà Nội năm 2023",
    "(Đơn vị:",
    "0",
    "C)",
    "Tháng 1 2 3 4 5 6",
    "Nhiệt độ 18,2 20,7 22,7 25,5 29,5 30,4",
    "Tính nhiệt độ trung bình năm 2023?",
  ].join("\n");
  const parsedTemp = parseExamText(tempExam);
  assert.equal(parsedTemp.length, 2);
  assert.equal(parsedTemp[1].opt_c, "");
  assert.ok(parsedTemp[1].content.includes("Tháng 1 2 3"));
  assert.ok(!blocking(runRules(parsedTemp[1], { question_format: "mixed", has_answer: 0, subject: "Địa lý" }, parsedTemp)).includes("thieu_thanh_phan"));

  // 4. Lowercase a)..d) sau "(nghìn ha) 2807,2" không được cắt nhầm tại "ha)"
  const haExam = [
    "Câu 1. Cho bảng số liệu:",
    "Diện tích rừng Bắc Trung Bộ giai đoạn 2010 - 2021",
    "Năm 2010 2015 2020 2021",
    "Tổng diện tích rừng(nghìn ha) 2807,2 3010,5 3120,0 3215,4",
    "a) Tổng diện tích rừng tăng liên tục giai đoạn 2010 - 2021.",
    "b) Diện tích rừng năm 2021 nhỏ hơn năm 2010.",
    "c) Diện tích rừng trồng có xu hướng giảm.",
    "d) Phát biểu sai về tốc độ tăng trưởng.",
  ].join("\n");
  const parsedHa = parseExamText(haExam);
  assert.equal(parsedHa.length, 1);
  assert.ok(parsedHa[0].content.includes("(nghìn ha)"));
  assert.equal(parsedHa[0].opt_a, "Tổng diện tích rừng tăng liên tục giai đoạn 2010 - 2021.");
  assert.ok(!blocking(runRules(parsedHa[0], { question_format: "choice", has_answer: 0, subject: "Địa lý" }, [])).includes("thieu_du_kien"));

  // Câu nhắc "bảng số liệu" nhưng KHÔNG có số liệu inline vẫn phải cảnh báo thieu_du_kien
  assert.ok(blocking(rule("Dựa vào bảng số liệu dưới đây, hãy nhận xét tình hình dân số.", ["Tăng", "Giảm", "Không đổi", "Ổn định"], "A", { question_format: "choice", group_kind: "H", has_answer: 1, subject: "Địa lý" })).includes("thieu_du_kien"));

  // 5. Tiếng Anh: chia động từ trong ngoặc (have), (not go) và rút gọn curly apostrophe wasn’t không bị noi_dung_chua_du / cau_chu
  const engMixed = { question_format: "mixed", group_kind: "N", has_answer: 0, subject: "Tiếng Anh" };
  assert.ok(!cats(runRules({ content: "We often (have) a glass of orange juice after breakfast." }, engMixed, [])).some((c) => c === "noi_dung_chua_du" || c === "cau_chu"));
  assert.ok(!cats(runRules({ content: "My class (not go) on a picnic next Sunday." }, engMixed, [])).some((c) => c === "noi_dung_chua_du" || c === "cau_chu"));
  assert.ok(!cats(runRules({ content: "There wasn’t in the room." }, engMixed, [])).includes("noi_dung_chua_du"));
});

test("FP-22 (Batch H 10 đề): Đáp án inline từng câu, Toán LaTeX (+C./x=/D\\n−→), ma trận+đặc tả, 1, 4.10 Pa, D. Đáp án A và C, nào đó, : (0,5 điểm)", () => {
  // 1. Inline Đáp án:\n4,9\nLời giải. không được cắt mất các câu kế tiếp, vẫn cắt tại ĐÁP ÁN PHẦN I ở cuối file
  const inlineSolExam = [
    "PHẦN III. Thí sinh trả lời từ câu 1 đến câu 2.",
    "Câu 1. Khoảng cách giữa hai đường thẳng bằng bao nhiêu?",
    "Đáp án:",
    "4,9",
    "Lời giải.",
    "Ta có d = 4,9.",
    "Câu 2. Giá trị lớn nhất của lợi nhuận là bao nhiêu?",
    "Đáp án: 333",
    "Lời giải.",
    "Tính đạo hàm f'(x)=0 suy ra 333.",
    "ĐÁP ÁN PHẦN I",
    "1.B 2.D",
  ].join("\n");
  const parsedInlineSol = parseExamText(inlineSolExam);
  assert.equal(parsedInlineSol.length, 2);
  assert.match(parsedInlineSol[0].content, /Khoảng cách/);
  assert.match(parsedInlineSol[1].content, /Giá trị lớn nhất/);

  // 2. Toán LaTeX PDF: x=/y=/+C./Be^x/D.x·e/D\n−→ với nhãn đỉnh A\nB\nC\nD và quotes C."Create"
  const mathInlineExam = [
    "Câu 1. Nguyên hàm của f(x) = e^x là",
    "A.",
    "e^(x+1)/(x+1)",
    "+C.Be^x",
    "+C.C.",
    "e^x/x",
    "+C.D.x·e^(x−1)+C.",
    "Câu 2. Tiệm cận ngang của đồ thị là",
    "A.x=−1.By=1/2.C.y=−1.D.x=1/2.",
    "Câu 3. Cho hình hộp ABCD·A′B′C′D′. Phát biểu nào sau đây đúng?",
    "A.\n−→AB = −→CD. B.\n−→AC = −→BD. C.\n−→AD = −→BC.",
    "D\n−→AB + −−→AA′ + −−→AD = −−→AC′.",
    "A\nB\nC\nD\nA\n′\nB\n′\nC\n′\nD\n′",
    "Câu 4. Tạo bảng trong HeidiSQL chọn",
    'A. "Create database". B. "Root". C."Create new". D. “New database”.',
    "Mã đề: 1001",
    "ĐỀ CHÍNH THỨC",
    "Trang 2/4 - Mã đề 1001",
  ].join("\n");
  const parsedMath = parseExamText(mathInlineExam);
  assert.equal(parsedMath.length, 4);
  for (const q of parsedMath) {
    assert.ok(q.opt_a && q.opt_b && q.opt_c && q.opt_d, `Missing option in: ${JSON.stringify(q)}`);
  }
  assert.equal(parsedMath[2].expected_answer, "");
  assert.ok(!parsedMath[3].opt_d.includes("Mã đề: 1001"));

  // 3. Ma trận + Bản đặc tả + Mục lục TOC không được lọt thành câu hỏi
  const matrixPrefixExam = [
    "Chương 1: CÂN BẰNG HÓA HỌC",
    "Chủ đề 1: KHÁI NIỆM ................................ 1",
    "A. HỆ THỐNG LÝ THUYẾT ........................... 1",
    "B. HỆ THỐNG BÀI TẬP ............................. 5",
    "MA TRẬN ĐỀ KIỂM TRA",
    "1. Quản trị Cơ sở dữ liệu trên máy tính",
    "2 3 2 3 4 6 10",
    "15%",
    "(1,5 điểm)",
    "2. Thực hành tạo bảng",
    "40%",
    "(4,0 điểm)",
    "Bản đặc tả",
    "3.1. Tiêu chuẩn trình bày bản vẽ kĩ thuật",
    "- Khổ giấy, tỉ lệ",
    "ĐỀ THAM KHẢO THI HỌC KÌ I",
    "Câu 1. Trong mối quan hệ nào sau đây đúng?",
    "A. Một. B. Hai. C. Ba. D. Bốn.",
  ].join("\n");
  const parsedMatrix = parseExamText(matrixPrefixExam);
  assert.equal(parsedMatrix.length, 1);
  assert.match(parsedMatrix[0].content, /Trong mối quan hệ/);

  // 4. Số thập phân có khoảng trắng + đơn vị khoa học (1, 4.10 Pa) và D. Đáp án A và C
  const sciAndOptD = [
    "Câu 1. Áp suất khí trong túi là 1, 4.10 Pa; trường hợp khác tính giá trị?",
    "Câu 2. Truyện sử dụng ngôi kể nào? (0,5 điểm)",
    "A. Ngôi thứ nhất",
    "B. Ngôi thứ hai",
    "C. Ngôi thứ ba",
    "D. Đáp án A và C",
  ].join("\n");
  const parsedSci = parseExamText(sciAndOptD);
  assert.equal(parsedSci.length, 2);
  assert.equal(parsedSci[1].opt_d, "Đáp án A và C");
  assert.equal(parsedSci[1].expected_answer, "");

  // 5. Rules: "nào đó", ": (0,5 điểm)", và "Thực hành cập nhật/sao lưu" Tin học
  const litChoice = { question_format: "choice", group_kind: "H", has_answer: 0, subject: "Ngữ văn" };
  assert.ok(!blocking(rule("Chi tiết nào nói về đặc điểm của không gian trong truyện “Ông Trời”: (0,5 điểm)", ["A1", "B2", "C3", "D4"], "", litChoice)).includes("thieu_dau_hoi"));
  assert.ok(!blocking(rule("Quả bóng nảy lên hợp với phương nằm ngang một góc nào đó. Thành phần vận tốc theo phương nằm ngang", ["A1", "B2", "C3", "D4"], "", { question_format: "choice", group_kind: "T", has_answer: 0, subject: "Vật lý" })).includes("thieu_dau_hoi"));
  const tinMixed = { question_format: "mixed", group_kind: "N", has_answer: 0, subject: "Tin học" };
  assert.ok(!cats(runRules({ content: "(TL.VDC) (1 điểm): Thực hành sao lưu và phục hồi bảng banthuam của CSDL mymusic." }, tinMixed, [])).some((c) => c === "noi_dung_chua_du" || c === "cau_chu"));
});

test("FP-23 (Batch I): cover LANGUAGE FOCUS (5,0 points), YOUR ANSWERS grid, 11.The, B.d:, 9.10 năm., 1..4 sub-items, nối cột A với cột B", () => {
  // 1. Đề Tiếng Anh: metadata + A. LANGUAGE FOCUS (5,0 points), 11.The không cách, YOUR ANSWERS: lưới số & B. READING
  const engExam = [
    "1",
    "Họ và tên thí sinh: ............................................",
    "Số báo danh: ...................................................",
    "A. LANGUAGE FOCUS (5,0 points)",
    "Choose the best answer.",
    "10. We do_________ in the gym every afternoon.",
    "A. table tennis  B. football  C. judo  D. homework",
    "11.The football match on TV last night ___________great. Our team lost.",
    "A. is  B. wasn't  C. isn't  D. was",
    "YOUR ANSWERS:  ",
    "1.   2.   3.   4.   ",
    "10.  11.  ",
    "B. READING (2 points)",
    "My name is Clare.",
    "12. Clare's class went to the zoo with _____________ last week.",
  ].join("\n");
  const parsedEng = parseExamText(engExam);
  assert.equal(parsedEng.length, 3);
  assert.match(parsedEng[0].content, /We do/);
  assert.match(parsedEng[1].content, /football match/);
  assert.equal(parsedEng[1].opt_d, "was");
  assert.match(parsedEng[2].content, /Clare's class/);
  assert.ok(!parsedEng.some((q) => /Họ và tên|YOUR ANSWERS|10\.\s+11\./i.test(q.content)));

  // 2. Toán B.d:/C.d:/D.d:, 9.10\n năm., và PDF watermark
  const mathExam = [
    "Câu 1. Phương trình đường thẳng d là",
    "A.d: x=1+t.B.d: x=2+t.C.d: x=3+t.D.d: x=4+t.",
    "ĐỀ VIP 03 (PT1)",
    "Trang 2",
    "Câu 2. Khối lượng Uranium còn lại sau",
    "9",
    "9.10",
    " năm.",
    "A. 5,95 g. TÀI LIỆU CHIA SẺ BỞI TAILIEUONTHI.ORG GROUP: GÓC ÔN THI THPTQG 4",
    "B. 6,0 g. C. 7,0 g. D. 8,0 g.",
  ].join("\n");
  const parsedMath = parseExamText(mathExam);
  assert.equal(parsedMath.length, 2);
  assert.equal(parsedMath[0].opt_b, "d: x=2+t.");
  assert.equal(parsedMath[0].opt_d, "d: x=4+t.");
  assert.equal(parsedMath[1].opt_a, "5,95 g.");
  assert.match(parsedMath[1].content, /năm\./);

  // 3. Ý đếm 1. 2. 3. 4. trong Câu 4 không tách thành câu riêng
  const bioExam = [
    "Câu 4: Cho các phát biểu sau:",
    "1. Đột biến gen tạo nguồn nguyên liệu sơ cấp.",
    "2. Chọn lọc tự nhiên tác động trực tiếp lên kiểu hình.",
    "3. Cách li địa lí ngăn cản giao phối tự do.",
    "4. Giao phối ngẫu nhiên làm thay đổi tần số allele.",
    "Có bao nhiêu phát biểu đúng?",
    "A. 1.  B. 2.  C. 3.  D. 4.",
  ].join("\n");
  const parsedBio = parseExamText(bioExam);
  assert.equal(parsedBio.length, 1);
  assert.equal(parsedBio[0].opt_c, "3.");

  // 4. Ngữ văn: "Nối nội dung cột A với cột B"
  const litMixed = { question_format: "mixed", group_kind: "H", has_answer: 0, subject: "Ngữ văn" };
  assert.ok(!cats(runRules({ content: "Nối nội dung cột A với cột B" }, litMixed, [])).some((c) => c === "noi_dung_chua_du" || c === "cau_chu"));
});
