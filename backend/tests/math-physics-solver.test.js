import test from "node:test";
import assert from "node:assert/strict";
import { solveNumeric, optNumber } from "../src/modules/solver/solver.js";

function approx(actual, expected, rel = 1e-6, msg = "") {
  assert.equal(typeof actual, "number", `${msg}: expected number, got ${actual}`);
  const tol = Math.abs(expected) > 0 && Math.abs(expected) < 1e-6
    ? Math.abs(expected) * rel
    : Math.max(1e-6, Math.abs(expected) * rel);
  assert.ok(Math.abs(actual - expected) <= tol, `${msg}: expected ${expected} ± ${tol}, got ${actual}`);
}

test("Math solver: radicals & roots (sqrt, cbrt, root, LaTeX, OMML, domain checks)", async () => {
  const r1 = await solveNumeric({ content: "Tính sqrt(144)", opt_a: "12", opt_b: "14", opt_c: "16", opt_d: "11" });
  approx(r1.value, 12);
  assert.equal(r1.matchLetter, "A");

  const r2 = await solveNumeric({ content: "Tính \\sqrt{144} + \\sqrt{25} bằng bao nhiêu?", opt_a: "15", opt_b: "17", opt_c: "19", opt_d: "13" });
  approx(r2.value, 17);
  assert.equal(r2.matchLetter, "B");

  const r3 = await solveNumeric({ content: "Tính \\sqrt[3]{-8}", opt_a: "-2", opt_b: "2", opt_c: "-4", opt_d: "4" });
  approx(r3.value, -2);
  assert.equal(r3.matchLetter, "A");

  const r4 = await solveNumeric({ content: "Tính root(3)(-27) + sqrt(16)", opt_a: "1", opt_b: "7", opt_c: "-1", opt_d: "-7" });
  approx(r4.value, 1);
  assert.equal(r4.matchLetter, "A");

  const r5 = await solveNumeric({ content: "Tính \\sqrt[3]{27} + \\sqrt{16}", opt_a: "5", opt_b: "6", opt_c: "7", opt_d: "8" });
  approx(r5.value, 7);
  assert.equal(r5.matchLetter, "C");

  // Domain rejections
  const negSqrt = await solveNumeric({ content: "Tính \\sqrt{-4}", opt_a: "2", opt_b: "-2", opt_c: "4", opt_d: "0" });
  assert.equal(negSqrt.value, null);
  const evenNeg = await solveNumeric({ content: "Tính \\sqrt[2]{-4}", opt_a: "2", opt_b: "-2", opt_c: "4", opt_d: "0" });
  assert.equal(evenNeg.value, null);
  const zeroRoot = await solveNumeric({ content: "Tính root(0)(8)", opt_a: "1", opt_b: "2", opt_c: "8", opt_d: "0" });
  assert.equal(zeroRoot.value, null);
});

test("Math solver: trigonometry (degree & radian, inverse, poles & domain checks)", async () => {
  const s30 = await solveNumeric({ content: "Tính sin(30°)", opt_a: "\\frac{\\sqrt{3}}{2}", opt_b: "\\frac{1}{2}", opt_c: "1", opt_d: "0" });
  approx(s30.value, 0.5);
  assert.equal(s30.matchLetter, "B");

  const sc = await solveNumeric({ content: "Tính \\sin(30°) + \\cos(60°)", opt_a: "0", opt_b: "0,5", opt_c: "1", opt_d: "2" });
  approx(sc.value, 1);
  assert.equal(sc.matchLetter, "C");

  const scLatex = await solveNumeric({ content: "Tính \\sin 30^\\circ + \\cos 60^\\circ", opt_a: "1", opt_b: "2", opt_c: "0", opt_d: "0,5" });
  approx(scLatex.value, 1);
  assert.equal(scLatex.matchLetter, "A");

  const tc = await solveNumeric({ content: "Tính tan(45°) + cot(45°)", opt_a: "1", opt_b: "2", opt_c: "0", opt_d: "3" });
  approx(tc.value, 2);
  assert.equal(tc.matchLetter, "B");

  const s60 = await solveNumeric({ content: "Tính \\sin(60°)", opt_a: "\\frac{1}{2}", opt_b: "\\frac{\\sqrt{2}}{2}", opt_c: "\\frac{\\sqrt{3}}{2}", opt_d: "1" });
  approx(s60.value, Math.sqrt(3) / 2);
  assert.equal(s60.matchLetter, "C");

  const rad = await solveNumeric({ content: "Tính \\sin(\\frac{\\pi}{6}) + \\cos(\\frac{\\pi}{3})", opt_a: "1", opt_b: "0", opt_c: "0,5", opt_d: "2" });
  approx(rad.value, 1);
  assert.equal(rad.matchLetter, "A");

  const radNoParen = await solveNumeric({ content: "Tính \\sin\\frac{\\pi}{6}", opt_a: "0,5", opt_b: "1", opt_c: "0", opt_d: "2" });
  approx(radNoParen.value, 0.5);
  assert.equal(radNoParen.matchLetter, "A");

  const inv = await solveNumeric({ content: "Tính asin(0,5)", opt_a: "\\pi/6", opt_b: "\\pi/3", opt_c: "\\pi/4", opt_d: "\\pi/2" });
  approx(inv.value, Math.PI / 6);
  assert.equal(inv.matchLetter, "A");

  // Poles and domain errors
  assert.equal((await solveNumeric({ content: "Tính tan(90°)" })).value, null);
  assert.equal((await solveNumeric({ content: "Tính \\tan(\\frac{\\pi}{2})" })).value, null);
  assert.equal((await solveNumeric({ content: "Tính cot(0°)" })).value, null);
  assert.equal((await solveNumeric({ content: "Tính \\cot(\\pi)" })).value, null);
  assert.equal((await solveNumeric({ content: "Tính asin(2)" })).value, null);
});

test("Math solver: logarithms, exponentials, combinatorics, factorial, abs", async () => {
  const l1 = await solveNumeric({ content: "Tính log_2(8)", opt_a: "2", opt_b: "3", opt_c: "4", opt_d: "8" });
  approx(l1.value, 3);
  assert.equal(l1.matchLetter, "B");

  const l2 = await solveNumeric({ content: "Tính \\log_{2}(16) + \\log_2 8", opt_a: "5", opt_b: "6", opt_c: "7", opt_d: "8" });
  approx(l2.value, 7);
  assert.equal(l2.matchLetter, "C");

  const l3 = await solveNumeric({ content: "Tính \\log_{0,5}(8)", opt_a: "3", opt_b: "-3", opt_c: "4", opt_d: "-4" });
  approx(l3.value, -3);
  assert.equal(l3.matchLetter, "B");

  const l4 = await solveNumeric({ content: "Tính \\log_2(\\frac{1}{8})", opt_a: "-3", opt_b: "3", opt_c: "-2", opt_d: "2" });
  approx(l4.value, -3);
  assert.equal(l4.matchLetter, "A");

  const l10 = await solveNumeric({ content: "Tính log(1000) + \\lg(100)", opt_a: "4", opt_b: "5", opt_c: "6", opt_d: "7" });
  approx(l10.value, 5);
  assert.equal(l10.matchLetter, "B");

  const lnE = await solveNumeric({ content: "Tính \\ln(e^3) + exp(0)", opt_a: "3", opt_b: "4", opt_c: "2", opt_d: "5" });
  approx(lnE.value, 4);
  assert.equal(lnE.matchLetter, "B");

  // Domain errors
  assert.equal((await solveNumeric({ content: "Tính log(-5)" })).value, null);
  assert.equal((await solveNumeric({ content: "Tính log_1(5)" })).value, null);
  assert.equal((await solveNumeric({ content: "Tính exp(36)" })).value, null);

  // Factorial & combinatorics
  const f5 = await solveNumeric({ content: "Tính 5!", opt_a: "60", opt_b: "120", opt_c: "24", opt_d: "720" });
  approx(f5.value, 120);
  assert.equal(f5.matchLetter, "B");

  const c52 = await solveNumeric({ content: "Tính C_5^2 + A_5^2", opt_a: "20", opt_b: "30", opt_c: "25", opt_d: "15" });
  approx(c52.value, 30);
  assert.equal(c52.matchLetter, "B");

  const cBrace = await solveNumeric({ content: "Tính C_{10}^{3}", opt_a: "120", opt_b: "720", opt_c: "60", opt_d: "240" });
  approx(cBrace.value, 120);
  assert.equal(cBrace.matchLetter, "A");

  const cSwap = await solveNumeric({ content: "Tính C^2_5", opt_a: "5", opt_b: "10", opt_c: "15", opt_d: "20" });
  approx(cSwap.value, 10);
  assert.equal(cSwap.matchLetter, "B");

  // Absolute value
  const abs1 = await solveNumeric({ content: "Tính |-5 + 2|", opt_a: "-3", opt_b: "3", opt_c: "7", opt_d: "-7" });
  approx(abs1.value, 3);
  assert.equal(abs1.matchLetter, "B");

  const abs2 = await solveNumeric({ content: "Tính \\left|-3\\right| + \\left|-4\\right|", opt_a: "1", opt_b: "-7", opt_c: "7", opt_d: "12" });
  approx(abs2.value, 7);
  assert.equal(abs2.matchLetter, "C");

  // Bounds errors
  assert.equal((await solveNumeric({ content: "Tính 21!" })).value, null);
  assert.equal((await solveNumeric({ content: "Tính C_5^6" })).value, null);
});

test("Physics & LaTeX solver: fractions, scientific notation, tiny/large tolerance, implicit mult", async () => {
  const frac = await solveNumeric({
    content: "Tính \\frac{1}{2} + \\frac{1}{3}",
    opt_a: "\\frac{2}{5}", opt_b: "\\frac{1}{6}", opt_c: "\\frac{3}{5}", opt_d: "\\frac{5}{6}",
  });
  approx(frac.value, 5 / 6);
  assert.equal(frac.matchLetter, "D");

  const freq1 = await solveNumeric({
    content: "Tính (3.10^8) / (600.10^{-9})",
    opt_a: "2.10^{14} Hz", opt_b: "4.10^{14} Hz", opt_c: "5.10^{14} Hz", opt_d: "6.10^{14} Hz",
  });
  approx(freq1.value, 5e14, 1e-4);
  assert.equal(freq1.matchLetter, "C");

  const freq2 = await solveNumeric({
    content: "Tính \\frac{3\\cdot 10^8}{600\\cdot 10^{-9}} bằng bao nhiêu?",
    opt_a: "5.10^{14} Hz", opt_b: "5.10^{13} Hz", opt_c: "3.10^8 m/s", opt_d: "6.10^{14} Hz",
  });
  approx(freq2.value, 5e14, 1e-4);
  assert.equal(freq2.matchLetter, "A");

  // Very tiny physics numbers: must match exact option and NOT falsely match 0 or 1.6e-19
  const charge = await solveNumeric({
    content: "Tính 1,6.10^{-19} \\cdot 2",
    opt_a: "3,2.10^{-19} C", opt_b: "0 C", opt_c: "1,6.10^{-19} C", opt_d: "6,4.10^{-19} C",
  });
  approx(charge.value, 3.2e-19, 1e-4);
  assert.equal(charge.matchLetter, "A");

  // Photon energy hc / lambda (three powers in one expression)
  const photon = await solveNumeric({
    content: "Tính \\frac{6,625.10^{-34} \\cdot 3.10^8}{0,6.10^{-6}}",
    opt_a: "1,6.10^{-19} J", opt_b: "3,3125.10^{-19} J", opt_c: "6,625.10^{-19} J", opt_d: "0 J",
  });
  approx(photon.value, 3.3125e-19, 1e-4);
  assert.equal(photon.matchLetter, "B");

  // Implicit multiplication & pi
  const pi2 = await solveNumeric({
    content: "Tính 2\\pi \\cdot 2",
    opt_a: "2π", opt_b: "4\\pi", opt_c: "\\pi/3", opt_d: "6π",
  });
  approx(pi2.value, 4 * Math.PI);
  assert.equal(pi2.matchLetter, "B");

  const imp = await solveNumeric({
    content: "Tính 2sqrt(3) \\cdot sqrt(3)",
    opt_a: "3", opt_b: "6", opt_c: "9", opt_d: "12",
  });
  approx(imp.value, 6);
  assert.equal(imp.matchLetter, "B");

  const impParen = await solveNumeric({
    content: "Tính (2 + 3)(4 + 5)",
    opt_a: "45", opt_b: "40", opt_c: "50", opt_d: "35",
  });
  approx(impParen.value, 45);
  assert.equal(impParen.matchLetter, "A");

  // LaTeX $...$, \left(\right), braced frac power, paren factorial, \ln e^2, 1,6e-19
  const dollarP = await solveNumeric({
    content: "Giá trị của biểu thức $P = \\log_2(8) + \\sqrt{16}$ bằng bao nhiêu?",
    opt_a: "7", opt_b: "6", opt_c: "8", opt_d: "5",
  });
  approx(dollarP.value, 7);
  assert.equal(dollarP.matchLetter, "A");

  const leftRight = await solveNumeric({
    content: "Tính \\left(\\frac{1}{2} + \\frac{1}{3}\\right) \\cdot 6",
    opt_a: "4", opt_b: "5", opt_c: "6", opt_d: "3",
  });
  approx(leftRight.value, 5);
  assert.equal(leftRight.matchLetter, "B");

  const fracPow = await solveNumeric({
    content: "Tính 4^{\\frac{1}{2}} + (2+3)! + \\ln e^2",
    opt_a: "124", opt_b: "122", opt_c: "120", opt_d: "126",
  });
  approx(fracPow.value, 124);
  assert.equal(fracPow.matchLetter, "A");

  const sciE = await solveNumeric({
    content: "Tính 1,6e-19 * 2",
    opt_a: "3,2.10^{-19} C", opt_b: "1,6.10^{-19} C", opt_c: "0", opt_d: "6,4.10^{-19} C",
  });
  approx(sciE.value, 3.2e-19, 1e-4);
  assert.equal(sciE.matchLetter, "A");

  // Decimal 3.10 WITHOUT ^ must NOT become 3*10!
  const dec310 = await solveNumeric({
    content: "Tính 3.10 + 1",
    opt_a: "4,1", opt_b: "31", opt_c: "4", opt_d: "30",
  });
  approx(dec310.value, 4.1);
  assert.equal(dec310.matchLetter, "A");

  // At start of question without cue word
  const atStart = await solveNumeric({
    content: "\\frac{1}{2} + \\frac{1}{4} = ?",
    opt_a: "3/4", opt_b: "1/2", opt_c: "1", opt_d: "1/4",
  });
  approx(atStart.value, 0.75);
  assert.equal(atStart.matchLetter, "A");

  // Multi-match with different physics units must stay null
  const ambigUnit = await solveNumeric({
    content: "Tính 3.10^8 * 1",
    opt_a: "3.10^8 m/s", opt_b: "3.10^8 km/s", opt_c: "6.10^8 m/s", opt_d: "1.10^8 m/s",
  });
  approx(ambigUnit.value, 3e8, 1e-4);
  assert.equal(ambigUnit.matchLetter, null);
});

test("optNumber: parses Math/Physics options and rejects algebraic/invalid ones", () => {
  approx(optNumber("1,5"), 1.5);
  approx(optNumber("3/4"), 0.75);
  approx(optNumber("-1/2"), -0.5);
  approx(optNumber("3.10^8 m/s"), 3e8, 1e-9);
  approx(optNumber("3×10^8"), 3e8, 1e-9);
  approx(optNumber("1,6.10^{-19} C"), 1.6e-19, 1e-9);
  approx(optNumber("6,625.10^-34 J.s"), 6.625e-34, 1e-9);
  approx(optNumber("5.10^{14} Hz"), 5e14, 1e-9);
  approx(optNumber("10^{-6} F"), 1e-6, 1e-9);
  approx(optNumber("\\frac{1}{2}"), 0.5);
  approx(optNumber("\\frac{\\sqrt{3}}{2}"), Math.sqrt(3) / 2);
  approx(optNumber("sqrt(2)"), Math.SQRT2);
  approx(optNumber("2\\sqrt{3}"), 2 * Math.sqrt(3));
  approx(optNumber("sqrt(3)/2"), Math.sqrt(3) / 2);
  approx(optNumber("2π"), 2 * Math.PI);
  approx(optNumber("\\pi/3"), Math.PI / 3);
  approx(optNumber("4\\pi"), 4 * Math.PI);
  approx(optNumber("2 pi"), 2 * Math.PI);
  approx(optNumber("root(3)(-8)"), -2);
  approx(optNumber("-\\frac{\\sqrt{3}}{2}"), -Math.sqrt(3) / 2);
  approx(optNumber("\\frac{1 + \\sqrt{5}}{2}"), (1 + Math.sqrt(5)) / 2);
  approx(optNumber("$3.10^8$ m/s"), 3e8, 1e-9);

  // Must reject
  assert.equal(optNumber("2x + 4"), null);
  assert.equal(optNumber("x^2 + 1"), null);
  assert.equal(optNumber("2 a"), null);
  assert.equal(optNumber("1,000"), null);
  assert.equal(optNumber("2πr"), null);
  assert.equal(optNumber("5 - 10 cm"), null);
  assert.equal(optNumber("2024-2025"), null);
  assert.equal(optNumber("\\frac{1}{0}"), null);
  assert.equal(optNumber("\\sqrt{-1}"), null);
});

test("Security & anti-false-positive guards: bare constants, chained powers, word problems, injection", async () => {
  // Bare constants/numbers without computation
  assert.equal((await solveNumeric({ content: "Tính pi" })).value, null);
  assert.equal((await solveNumeric({ content: "Tính e" })).value, null);
  assert.equal((await solveNumeric({ content: "Tính 5" })).value, null);

  // Chained / nested power bombs
  assert.equal((await solveNumeric({ content: "Tính 9^9^9^9?" })).value, null);
  assert.equal((await solveNumeric({ content: "Tính (2^3)^50" })).value, null);
  assert.equal((await solveNumeric({ content: "Tính 2^(3^4)" })).value, null);
  assert.equal((await solveNumeric({ content: "Tính 2^(11*10)" })).value, null);

  // Algebra equations & variables
  assert.equal((await solveNumeric({ content: "Giải phương trình 3x - 5 = 1" })).value, null);
  assert.equal((await solveNumeric({ content: "Tính sin(x) + 1" })).value, null);

  // Physics word problem with given parameter must NOT return parameter value
  const wordProb = await solveNumeric({
    content: "Tính điện tích của tụ khi C = 10^{-6} F và U = 100 V",
    opt_a: "10^{-6} C", opt_b: "10^{-4} C", opt_c: "10^{-2} C", opt_d: "100 C",
  });
  assert.equal(wordProb.value, null);

  // Code injection attempts
  assert.equal((await solveNumeric({ content: "Tính __import__('os').system('echo hi') + sqrt(4)" })).value, null);
  assert.equal((await solveNumeric({ content: "Tính eval('1+1')" })).value, null);
});
