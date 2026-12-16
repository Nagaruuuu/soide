import test from "node:test";
import assert from "node:assert/strict";
import katex from "katex";
import {
  segmentMathText,
  normalizeToLatex,
  KATEX_MACROS,
} from "../src/lib/mathFormat.js";

function mathValues(text) {
  return segmentMathText(text)
    .filter((s) => s.type === "math")
    .map((s) => s.value);
}

function assertAllText(text, msg) {
  const segs = segmentMathText(text);
  assert.equal(segs.length, 1, msg || `Expected single text segment for: ${text}`);
  assert.equal(segs[0].type, "text", msg || `Expected plain text for: ${text}`);
  assert.equal(segs[0].value, text);
}

test("segmentMathText handles empty, null, undefined, and pure Vietnamese prose", () => {
  assert.deepEqual(segmentMathText(""), []);
  assert.deepEqual(segmentMathText(null), []);
  assert.deepEqual(segmentMathText(undefined), []);

  assertAllText("Câu 1: Thủ đô Việt Nam là gì?");
  assertAllText("Học sinh cần đọc kỹ đề bài trước khi chọn phương án đúng.");
});

test("segmentMathText parses explicit delimiters $$...$$, \\[...\\], $...$, \\(...\\)", () => {
  const s1 = segmentMathText("Công thức:\n$$x = \\frac{-b \\pm \\sqrt{\\Delta}}{2a}$$\nvới $a \\neq 0$.");
  assert.deepEqual(s1, [
    { type: "text", value: "Công thức:\n" },
    { type: "math", value: "x = \\frac{-b \\pm \\sqrt{\\Delta}}{2a}", display: true },
    { type: "text", value: "\nvới " },
    { type: "math", value: "a \\neq 0", display: false },
    { type: "text", value: "." },
  ]);

  const s2 = segmentMathText("Tích phân \\[ \\int_0^{\\pi} \\sin x \\, dx = 2 \\] và \\( v = \\sqrt{2gh} \\).");
  assert.deepEqual(s2, [
    { type: "text", value: "Tích phân " },
    { type: "math", value: "\\int_0^{\\pi} \\sin x \\, dx = 2", display: true },
    { type: "text", value: " và " },
    { type: "math", value: "v = \\sqrt{2gh}", display: false },
    { type: "text", value: "." },
  ]);
});

test("segmentMathText protects escaped dollars and bare currency from $...$ false positives", () => {
  assertAllText("Giá $100 cho khóa học.");
  assertAllText("Giá $100 và $200 là mức phổ biến.");
  assertAllText("Chi phí khoảng $50-$100 USD.");
  assertAllText("Tổng $5 + $10 = $15.");
  assertAllText("Giá bán 49.000đ cho bộ đề.");

  const escaped = segmentMathText("Giá \\$100 và biểu thức $x^2 + 1$.");
  assert.deepEqual(escaped, [
    { type: "text", value: "Giá \\$100 và biểu thức " },
    { type: "math", value: "x^2 + 1", display: false },
    { type: "text", value: "." },
  ]);

  // Bare currency earlier on same line must not swallow valid $...$ later on same line
  const mixedCurrency = segmentMathText("Giá $100 và công thức $x^2 + 1$.");
  assert.deepEqual(mixedCurrency, [
    { type: "text", value: "Giá $100 và công thức " },
    { type: "math", value: "x^2 + 1", display: false },
    { type: "text", value: "." },
  ]);
});

test("segmentMathText detects implicit LaTeX commands outside $ delimiters", () => {
  assert.deepEqual(mathValues("Định luật II Newton: \\vec{F} = m\\vec{a}."), ["\\vec{F} = m\\vec{a}"]);
  assert.deepEqual(mathValues("Ta có \\overline{AB} + \\overline{BC} = \\overline{AC}."), [
    "\\overline{AB} + \\overline{BC} = \\overline{AC}",
  ]);
  assert.deepEqual(mathValues("Góc \\widehat{ABC} = 60^\\circ và cung \\overparen{AB}."), [
    "\\widehat{ABC} = 60^\\circ",
    "\\overparen{AB}",
  ]);
  assert.deepEqual(
    mathValues("Các ký hiệu \\underline{AB}, \\bar{x}, \\hat{A}, \\tilde{x}, \\dot{x}, \\ddot{x}, \\overleftarrow{AB}, \\overleftrightarrow{AB}."),
    ["\\underline{AB}", "\\bar{x}", "\\hat{A}", "\\tilde{x}", "\\dot{x}", "\\ddot{x}", "\\overleftarrow{AB}", "\\overleftrightarrow{AB}"]
  );
  assert.deepEqual(mathValues("Tính \\frac{\\sqrt{x^2+1}}{x-1} và \\sqrt[3]{x+1}."), [
    "\\frac{\\sqrt{x^2+1}}{x-1}",
    "\\sqrt[3]{x+1}",
  ]);
  assert.deepEqual(mathValues("Diện tích S = \\pi R^2 và chu kỳ T = 2\\pi \\sqrt{\\frac{l}{g}}."), [
    "S = \\pi R^2",
    "T = 2\\pi \\sqrt{\\frac{l}{g}}",
  ]);
  assert.deepEqual(mathValues("Giới hạn \\lim_{x \\to 0} \\frac{\\sin x}{x} = 1."), [
    "\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1",
  ]);
  assert.deepEqual(mathValues("Tích phân \\int_0^1 x^2 dx và tổng \\sum_{i=1}^n i^2."), [
    "\\int_0^1 x^2 dx",
    "\\sum_{i=1}^n i^2",
  ]);
  assert.deepEqual(mathValues("Hằng số \\Delta, \\Omega, \\Phi, \\mu, \\alpha, \\omega."), [
    "\\Delta",
    "\\Omega",
    "\\Phi",
    "\\mu",
    "\\alpha",
    "\\omega",
  ]);
});

test("segmentMathText detects nuclear physics pre-scripts and reactions", () => {
  assert.deepEqual(mathValues("Hạt nhân ^{235}_{92}U và hạt alpha ^{4}_{2}He (hay ^4_2He)."), [
    "^{235}_{92}U",
    "^{4}_{2}He",
    "^4_2He",
  ]);
  assert.deepEqual(
    mathValues("Phản ứng: ^{235}_{92}U + ^1_0n → ^{141}_{56}Ba + ^{92}_{36}Kr + 3^1_0n."),
    ["^{235}_{92}U + ^1_0n → ^{141}_{56}Ba + ^{92}_{36}Kr + 3^1_0n"]
  );
});

test("segmentMathText detects scientific notation without eating Vietnamese units", () => {
  const segs = segmentMathText(
    "Điện tích q = -1,6.10^{-19} C, tốc độ c = 3.10^8 m/s, hằng số h = 6,625×10^{-34} J.s, điện dung 10^{-6} F."
  );
  assert.deepEqual(
    segs.filter((s) => s.type === "math").map((s) => s.value),
    ["q = -1,6.10^{-19}", "c = 3.10^8", "h = 6,625×10^{-34}", "10^{-6}"]
  );
  assert.ok(segs.some((s) => s.type === "text" && s.value.includes(" C,")));
  assert.ok(segs.some((s) => s.type === "text" && s.value.includes(" m/s,")));
});

test("segmentMathText detects OMML/MathType radicals and n-ary expressions", () => {
  assert.deepEqual(mathValues("Tính vận tốc v = sqrt(2gh) tại mặt đất."), ["v = sqrt(2gh)"]);
  assert.deepEqual(mathValues("Tần số góc ω_0 = 1/sqrt(LC)."), ["ω_0 = 1/sqrt(LC)"]);
  assert.deepEqual(mathValues("Rút gọn root(3)(x+1) + sqrt(x^2 + 1)."), ["root(3)(x+1) + sqrt(x^2 + 1)"]);
  assert.deepEqual(mathValues("Tính ∫_{0}^{1}(x^2 + 1)dx = 4/3."), ["∫_{0}^{1}(x^2 + 1)dx = 4/3"]);
  assert.deepEqual(mathValues("Tổng ∑_{i=1}^{n}(2i - 1) = n^2."), ["∑_{i=1}^{n}(2i - 1) = n^2"]);
  assert.deepEqual(mathValues("Tìm lim_{x→0} (sin x)/x = 1."), ["lim_{x→0} (sin x)/x = 1"]);
});

test("segmentMathText detects inline algebraic tokens, subscripts, superscripts, and equations", () => {
  assert.deepEqual(mathValues("Giá trị x^2, x^{n+1}, v_0, ω_0, R_{tđ}, U_{AB}, C_5^2, A_n^k, (a+b)^2."), [
    "x^2",
    "x^{n+1}",
    "v_0",
    "ω_0",
    "R_{tđ}",
    "U_{AB}",
    "C_5^2",
    "A_n^k",
    "(a+b)^2",
  ]);
  assert.deepEqual(mathValues("Tam giác ABC vuông tại A có AB^2 + AC^2 = BC^2."), ["AB^2 + AC^2 = BC^2"]);
  assert.deepEqual(mathValues("Giải phương trình x^2 - 5x + 6 = 0 trong tập số thực."), ["x^2 - 5x + 6 = 0"]);
  assert.deepEqual(mathValues("Cho hàm số y = x^3 - 3x + 2 có cực đại tại x = -1."), ["y = x^3 - 3x + 2"]);
  assert.deepEqual(mathValues("Cho f(x) = x^2 + 3/4 trong đề thi."), ["f(x) = x^2 + 3/4"]);
  assert.deepEqual(mathValues("Đạo hàm f'(x) = 3x^2 - 6x và y' = 4x^3 - 4x."), [
    "f'(x) = 3x^2 - 6x",
    "y' = 4x^3 - 4x",
  ]);
  assert.deepEqual(mathValues("Công thức độc lập thời gian: v^2 - v_0^2 = 2as và s = v_0t + (1/2)at^2."), [
    "v^2 - v_0^2 = 2as",
    "s = v_0t + (1/2)at^2",
  ]);
  assert.deepEqual(mathValues("Giải phương trình log_2(x) = 3 và sin^2(x) + cos^2(x) = 1."), [
    "log_2(x) = 3",
    "sin^2(x) + cos^2(x) = 1",
  ]);
  assert.deepEqual(mathValues("Bất đẳng thức Cô-si: \\frac{a+b}{2} \\ge \\sqrt{ab} và a^2 + b^2 \\ge 2ab."), [
    "\\frac{a+b}{2} \\ge \\sqrt{ab}",
    "a^2 + b^2 \\ge 2ab",
  ]);
  assert.deepEqual(segmentMathText("A. x^2 + 1"), [
    { type: "text", value: "A. " },
    { type: "math", value: "x^2 + 1", display: false },
  ]);
  assert.deepEqual(segmentMathText("Câu 1 - x^2 + 1"), [
    { type: "text", value: "Câu 1 - " },
    { type: "math", value: "x^2 + 1", display: false },
  ]);

  // Unmatched outer parentheses in prose stay outside math
  const parenSegs = segmentMathText("Ta tính được vận tốc (biết v = sqrt(2gh)) ở chân dốc.");
  assert.deepEqual(parenSegs, [
    { type: "text", value: "Ta tính được vận tốc (biết " },
    { type: "math", value: "v = sqrt(2gh)", display: false },
    { type: "text", value: ") ở chân dốc." },
  ]);
});

test("segmentMathText strict false-positive guards leave dates, currency, URLs, filenames, choices, snake_case untouched", () => {
  assertAllText("Ngày thi 16/12/2026 và ngày lịch sử 2/9/1945.");
  assertAllText("Kiểm tra ngày 3/4 vào năm học 2024-2025.");
  assertAllText("Có 3/40 câu cần xem lại, tức 3/4 số câu đạt yêu cầu.");
  assertAllText("Giá ưu đãi chỉ 49.000đ/tháng.");
  assertAllText("A. Hà Nội\nB. Huế\nC. Đà Nẵng\nD. Cần Thơ");
  assertAllText("Tham khảo https://example.com/a_b/c?x=1&y=2 và www.moet.gov.vn/de_thi.");
  assertAllText("Tải file de_thi_10.docx và huong_dan_cham.pdf.");
  assertAllText("Đường dẫn C:\\Users\\alpha\\de_thi.docx.");
  assertAllText("Mã lỗi dap_an_sai, question_id, ai_wrong_key, max_value, log_file.");
  assertAllText("Sơ đồ: Input → Xử lý → Output.");
});

test("normalizeToLatex converts OMML, scientific notation, operators, Greek letters, and preserves valid LaTeX", () => {
  assert.equal(normalizeToLatex("root(3)(x+1)"), "\\sqrt[3]{x+1}");
  assert.equal(normalizeToLatex("sqrt(2gh)"), "\\sqrt{2gh}");
  assert.equal(normalizeToLatex("sqrt(1 + sqrt(x^2 + 1))"), "\\sqrt{1 + \\sqrt{x^2 + 1}}");
  assert.equal(normalizeToLatex("root(n)(sqrt(a+b))"), "\\sqrt[n]{\\sqrt{a+b}}");

  assert.equal(normalizeToLatex("1,6.10^{-19}"), "1{,}6 \\cdot 10^{-19}");
  assert.equal(normalizeToLatex("3.10^8"), "3 \\cdot 10^8");
  assert.equal(normalizeToLatex("6,625×10^{-34}"), "6{,}625 \\times 10^{-34}");
  assert.equal(normalizeToLatex("10^-6"), "10^{-6}");

  assert.equal(normalizeToLatex("a × b ÷ c · d"), "a \\times b \\div c \\cdot d");
  assert.equal(normalizeToLatex("x ≤ y ≥ z ≠ 0 ≈ ±∞"), "x \\le y \\ge z \\ne 0 \\approx \\pm \\infty");
  assert.equal(normalizeToLatex("x → 0 ⇒ y ⇔ z"), "x \\to 0 \\Rightarrow y \\Leftrightarrow z");
  assert.equal(normalizeToLatex("∀x ∈ A, ∃y ∉ B, A ∪ B ∩ C = ∅"), "\\forall x \\in A, \\exists y \\notin B, A \\cup B \\cap C = \\emptyset");
  assert.equal(normalizeToLatex("AB ⊥ CD, EF ∥ GH, ∠A = 60°"), "AB \\perp CD, EF \\parallel GH, \\angle A = 60^\\circ");

  assert.equal(normalizeToLatex("ω_0"), "\\omega_0");
  assert.equal(normalizeToLatex("2πR"), "2\\pi R");
  assert.equal(normalizeToLatex("Δt"), "\\Delta t");
  assert.equal(normalizeToLatex("α + β + γ + δ + ε + η + θ + λ + μ + ρ + σ + τ + φ + Φ + Ω"), "\\alpha + \\beta + \\gamma + \\delta + \\varepsilon + \\eta + \\theta + \\lambda + \\mu + \\rho + \\sigma + \\tau + \\varphi + \\Phi + \\Omega");

  assert.equal(normalizeToLatex("∫_{0}^{1}(x^2 + 1)dx"), "\\int_{0}^{1}(x^2 + 1)dx");
  assert.equal(normalizeToLatex("∑_{i=1}^{n}(2i - 1)"), "\\sum_{i=1}^{n}(2i - 1)");
  assert.equal(normalizeToLatex("∏_{k=1}^{n} k"), "\\prod_{k=1}^{n} k");
  assert.equal(normalizeToLatex("lim_{x→0} (sin x)/x"), "\\lim_{x \\to 0} (sin x)/x");

  // Already-valid LaTeX preserved untouched
  assert.equal(normalizeToLatex("\\vec{F} = m\\vec{a}"), "\\vec{F} = m\\vec{a}");
  assert.equal(normalizeToLatex("\\frac{a}{b}"), "\\frac{a}{b}");
  assert.equal(normalizeToLatex("\\overline{AB}"), "\\overline{AB}");
  assert.equal(normalizeToLatex("\\widehat{ABC}"), "\\widehat{ABC}");
  assert.equal(normalizeToLatex("\\overparen{AB}"), "\\overparen{AB}");
  assert.equal(normalizeToLatex("\\sqrt[3]{x+1}"), "\\sqrt[3]{x+1}");
});

test("KaTeX renders all normalized real Vietnamese Math & Physics expressions cleanly with throwOnError", () => {
  const samples = [
    "Định luật II Newton: \\vec{F} = m\\vec{a}.",
    "Tam giác ABC có AB^2 + AC^2 = BC^2 và \\widehat{ABC} = 60^\\circ, cung \\overparen{AB}.",
    "Vận tốc v = sqrt(2gh), tần số góc ω_0 = 1/sqrt(LC), điện trở R_{tđ} = R_1 + R_2.",
    "Hạt nhân ^{235}_{92}U + ^1_0n → ^{141}_{56}Ba + ^{92}_{36}Kr + 3^1_0n.",
    "Điện tích q = -1,6.10^{-19} C, c = 3.10^8 m/s, h = 6,625×10^{-34} J.s.",
    "Tính ∫_{0}^{1}(x^2 + 1)dx = 4/3, ∑_{i=1}^{n}(2i - 1) = n^2, lim_{x→0} (sin x)/x = 1.",
    "Tổ hợp C_5^2 + A_n^k và căn bậc ba root(3)(x^2 + 1).",
    "Công thức $$\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$$ với $a \\neq 0$.",
  ];

  for (const sample of samples) {
    const segs = segmentMathText(sample);
    const mathSegs = segs.filter((s) => s.type === "math");
    assert.ok(mathSegs.length > 0, `Expected math segments in: ${sample}`);
    for (const seg of mathSegs) {
      const latex = normalizeToLatex(seg.value);
      const html = katex.renderToString(latex, {
        displayMode: Boolean(seg.display),
        throwOnError: true,
        strict: false,
        trust: false,
        macros: KATEX_MACROS,
      });
      assert.ok(html.includes("katex"), `Expected rendered KaTeX HTML for: ${latex}`);
      assert.ok(!html.includes("katex-error"), `Unexpected katex-error for: ${latex}`);
    }
  }
});
