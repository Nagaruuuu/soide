// Regression tests for Math & Physics formula extraction (OMML & MathType MTEF).
import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { ommlToText, extractDocxWithOmml } from "../src/modules/extract/docxOmml.js";
import { parseMtefToText, extractMathTypeFromOle } from "../src/modules/extract/mathtypeMtef.js";

// ---------- MTEF v5 & OLE2 fixture builders ----------

function buildMtefV5(bodyBytes) {
  const hdr = Buffer.alloc(28);
  hdr.writeUInt16LE(28, 0);
  const mtefHeader = Buffer.from([5, 1, 1, 7, 0]);
  const appKey = Buffer.from("DSMT7\0", "ascii");
  const eqnOpts = Buffer.from([0]);
  return Buffer.concat([hdr, mtefHeader, appKey, eqnOpts, Buffer.from(bodyBytes)]);
}

function mtefChar(code, { opts = 0, typeface = 1, enc8 = null, embells = [] } = {}) {
  const bytes = [2];
  let finalOpts = opts;
  if (enc8 !== null) finalOpts |= 0x04;
  if (embells.length > 0) finalOpts |= 0x01;
  bytes.push(finalOpts, typeface);
  if (!(finalOpts & 0x20)) {
    bytes.push(code & 0xff, (code >> 8) & 0xff);
  }
  if (enc8 !== null) bytes.push(enc8 & 0xff);
  if (embells.length > 0) {
    for (const e of embells) {
      if (typeof e === "number") {
        bytes.push(6, 0x00, e);
      } else {
        // { type, nudge: [dx, dy] }
        bytes.push(6, 0x08, e.nudge[0] & 0xff, e.nudge[1] & 0xff, e.type);
      }
    }
    bytes.push(0); // END embell list
  }
  return bytes;
}

function mtefText(str) {
  const bytes = [];
  for (const ch of str) {
    bytes.push(...mtefChar(ch.codePointAt(0)));
  }
  return bytes;
}

function mtefLine(innerBytes) {
  return [1, 0, ...innerBytes, 0];
}

function mtefTmpl(selector, slotByteArrays, { variation = 0, tmplOpts = 0 } = {}) {
  const bytes = [3, 0, selector, variation & 0x7f, tmplOpts];
  for (const s of slotByteArrays) {
    bytes.push(...s);
  }
  bytes.push(0); // END TMPL
  return bytes;
}

function buildMinimalOle2(streamName, payload) {
  const sectorSize = 512;
  const buf = Buffer.alloc(512 + 3 * sectorSize, 0);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(buf, 0);
  buf.writeUInt16LE(9, 30);
  buf.writeUInt16LE(6, 32);
  buf.writeUInt32LE(1, 44);
  buf.writeUInt32LE(1, 48);
  buf.writeUInt32LE(4096, 56);
  buf.writeUInt32LE(0xfffffffe, 60);
  buf.writeUInt32LE(0xfffffffe, 68);
  buf.writeUInt32LE(0, 72);
  buf.writeUInt32LE(0, 76);
  for (let i = 1; i < 109; i++) buf.writeUInt32LE(0xffffffff, 76 + i * 4);

  const fatOff = 512;
  for (let i = 0; i < 128; i++) buf.writeUInt32LE(0xffffffff, fatOff + i * 4);
  buf.writeUInt32LE(0xfffffffd, fatOff + 0 * 4);
  buf.writeUInt32LE(0xfffffffe, fatOff + 1 * 4);
  buf.writeUInt32LE(0xfffffffe, fatOff + 2 * 4);

  const dirOff = 512 + sectorSize;
  const rootName = Buffer.from("Root Entry\0", "utf16le");
  rootName.copy(buf, dirOff);
  buf.writeUInt16LE(rootName.length, dirOff + 64);
  buf[dirOff + 66] = 5;
  buf.writeUInt32LE(0xfffffffe, dirOff + 116);
  buf.writeUInt32LE(0, dirOff + 120);

  const entOff = dirOff + 128;
  const sName = Buffer.from(`${streamName}\0`, "utf16le");
  sName.copy(buf, entOff);
  buf.writeUInt16LE(sName.length, entOff + 64);
  buf[entOff + 66] = 2;
  buf.writeUInt32LE(2, entOff + 116);
  buf.writeUInt32LE(payload.length, entOff + 120);

  payload.copy(buf, 512 + 2 * sectorSize);
  return buf;
}

// =========================================================================
// 1. OMML (docxOmml.js) — Math & Physics upgrades
// =========================================================================

test("ommlToText: m:acc vectors (u20D7, u2192, u20D1) and XML numeric entity", () => {
  const xml = [
    "<m:oMath>",
    '<m:acc><m:accPr><m:chr m:val="&#x20D7;"/></m:accPr><m:e><m:r><m:t>F</m:t></m:r></m:e></m:acc>',
    "<m:r><m:t>=m</m:t></m:r>",
    '<m:acc><m:accPr><m:chr m:val="→"/></m:accPr><m:e><m:r><m:t>a</m:t></m:r></m:e></m:acc>',
    "<m:r><m:t>+</m:t></m:r>",
    '<m:acc><m:accPr><m:chr m:val="\u20D1"/></m:accPr><m:e><m:r><m:t>AB</m:t></m:r></m:e></m:acc>',
    "</m:oMath>",
  ].join("");
  assert.equal(ommlToText(xml), "\\vec{F}=m\\vec{a}+\\vec{AB}");
});

test("ommlToText: m:acc hats (single & multi-char, including default when m:chr omitted), bars, tildes, dots, ddots, arcs", () => {
  // Default accent when m:chr is absent is circumflex (\u0302)
  assert.equal(
    ommlToText("<m:oMath><m:acc><m:accPr/><m:e><m:r><m:t>i</m:t></m:r></m:e></m:acc></m:oMath>"),
    "\\hat{i}",
  );
  assert.equal(
    ommlToText("<m:oMath><m:acc><m:e><m:r><m:t>ABC</m:t></m:r></m:e></m:acc></m:oMath>"),
    "\\widehat{ABC}",
  );
  assert.equal(
    ommlToText('<m:oMath><m:acc><m:accPr><m:chr m:val="^"/></m:accPr><m:e><m:r><m:t>xOy</m:t></m:r></m:e></m:acc></m:oMath>'),
    "\\widehat{xOy}",
  );
  // Overbar / complex conjugate / mean
  assert.equal(
    ommlToText('<m:oMath><m:acc><m:accPr><m:chr m:val="\u0304"/></m:accPr><m:e><m:r><m:t>z</m:t></m:r></m:e></m:acc></m:oMath>'),
    "\\overline{z}",
  );
  assert.equal(
    ommlToText('<m:oMath><m:acc><m:accPr><m:chr m:val="¯"/></m:accPr><m:e><m:r><m:t>x</m:t></m:r></m:e></m:acc></m:oMath>'),
    "\\overline{x}",
  );
  assert.equal(
    ommlToText('<m:oMath><m:acc><m:accPr><m:chr m:val="_"/></m:accPr><m:e><m:r><m:t>v</m:t></m:r></m:e></m:acc></m:oMath>'),
    "\\overline{v}",
  );
  // Tilde
  assert.equal(
    ommlToText('<m:oMath><m:acc><m:accPr><m:chr m:val="~"/></m:accPr><m:e><m:r><m:t>x</m:t></m:r></m:e></m:acc></m:oMath>'),
    "\\tilde{x}",
  );
  // Dot & double dot (Physics kinematics x-dot, x-ddot)
  assert.equal(
    ommlToText('<m:oMath><m:acc><m:accPr><m:chr m:val="\u0307"/></m:accPr><m:e><m:r><m:t>x</m:t></m:r></m:e></m:acc></m:oMath>'),
    "\\dot{x}",
  );
  assert.equal(
    ommlToText('<m:oMath><m:acc><m:accPr><m:chr m:val="\u0308"/></m:accPr><m:e><m:r><m:t>x</m:t></m:r></m:e></m:acc></m:oMath>'),
    "\\ddot{x}",
  );
  // Arc (\u2322 and \u23DC)
  assert.equal(
    ommlToText('<m:oMath><m:acc><m:accPr><m:chr m:val="\u2322"/></m:accPr><m:e><m:r><m:t>AB</m:t></m:r></m:e></m:acc></m:oMath>'),
    "\\overparen{AB}",
  );
  assert.equal(
    ommlToText('<m:oMath><m:acc><m:accPr><m:chr m:val="\u23DC"/></m:accPr><m:e><m:r><m:t>MN</m:t></m:r></m:e></m:acc></m:oMath>'),
    "\\overparen{MN}",
  );
});

test("ommlToText: m:bar overbar (default & top) and underbar (bot)", () => {
  assert.equal(
    ommlToText("<m:oMath><m:bar><m:e><m:r><m:t>z+1</m:t></m:r></m:e></m:bar></m:oMath>"),
    "\\overline{z+1}",
  );
  assert.equal(
    ommlToText('<m:oMath><m:bar><m:barPr><m:pos m:val="top"/></m:barPr><m:e><m:r><m:t>x</m:t></m:r></m:e></m:bar></m:oMath>'),
    "\\overline{x}",
  );
  assert.equal(
    ommlToText('<m:oMath><m:bar><m:barPr><m:pos m:val="bot"/></m:barPr><m:e><m:r><m:t>AB</m:t></m:r></m:e></m:bar></m:oMath>'),
    "\\underline{AB}",
  );
});

test("ommlToText: m:sPre Physics 12 nuclear notation (U-235, He-4, neutron)", () => {
  const xml = [
    "<m:oMath>",
    "<m:sPre><m:sPrePr/><m:sub><m:r><m:t>92</m:t></m:r></m:sub><m:sup><m:r><m:t>235</m:t></m:r></m:sup><m:e><m:r><m:t>U</m:t></m:r></m:e></m:sPre>",
    "<m:r><m:t>+</m:t></m:r>",
    "<m:sPre><m:sub><m:r><m:t>0</m:t></m:r></m:sub><m:sup><m:r><m:t>1</m:t></m:r></m:sup><m:e><m:r><m:t>n</m:t></m:r></m:e></m:sPre>",
    "<m:r><m:t>→</m:t></m:r>",
    "<m:sPre><m:sub><m:r><m:t>2</m:t></m:r></m:sub><m:sup><m:r><m:t>4</m:t></m:r></m:sup><m:e><m:r><m:t>He</m:t></m:r></m:e></m:sPre>",
    "</m:oMath>",
  ].join("");
  assert.equal(ommlToText(xml), "^{235}_{92}U+^{1}_{0}n→^{4}_{2}He");
});

test("ommlToText: m:limLow, m:limUpp, and m:func (including nested lim_{x→0}(sin(x)/x))", () => {
  const limLowXml =
    "<m:oMath><m:limLow><m:limLowPr/><m:e><m:r><m:t>lim</m:t></m:r></m:e><m:lim><m:r><m:t>x→0</m:t></m:r></m:lim></m:limLow></m:oMath>";
  assert.equal(ommlToText(limLowXml), "lim_{x→0}");

  const limUppXml =
    "<m:oMath><m:limUpp><m:limUppPr/><m:e><m:r><m:t>max</m:t></m:r></m:e><m:lim><m:r><m:t>n</m:t></m:r></m:lim></m:limUpp></m:oMath>";
  assert.equal(ommlToText(limUppXml), "max^{n}");

  // sin(x) without existing parens
  const sinXml =
    "<m:oMath><m:func><m:funcPr/><m:fName><m:r><m:t>sin</m:t></m:r></m:fName><m:e><m:r><m:t>x</m:t></m:r></m:e></m:func></m:oMath>";
  assert.equal(ommlToText(sinXml), "sin(x)");

  // cos(ωt+φ) when arg already has parens via m:d -> no double parens
  const cosXml =
    "<m:oMath><m:func><m:fName><m:r><m:t>cos</m:t></m:r></m:fName><m:e><m:d><m:e><m:r><m:t>ωt+φ</m:t></m:r></m:e></m:d></m:e></m:func></m:oMath>";
  assert.equal(ommlToText(cosXml), "cos(ωt+φ)");

  // arg starting with '[' -> no extra parens
  const bracketFuncXml =
    '<m:oMath><m:func><m:fName><m:r><m:t>log</m:t></m:r></m:fName><m:e><m:d><m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/></m:dPr><m:e><m:r><m:t>x</m:t></m:r></m:e></m:d></m:e></m:func></m:oMath>';
  assert.equal(ommlToText(bracketFuncXml), "log[x]");

  // Nested accent over subscript (\vec{F_1})
  const nestedAccXml =
    '<m:oMath><m:acc><m:accPr><m:chr m:val="→"/></m:accPr><m:e><m:sSub><m:e><m:r><m:t>F</m:t></m:r></m:e><m:sub><m:r><m:t>1</m:t></m:r></m:sub></m:sSub></m:e></m:acc></m:oMath>';
  assert.equal(ommlToText(nestedAccXml), "\\vec{F_1}");

  // Nested func with limLow inside fName (tests direct child extraction of m:e)
  const nestedLim = [
    "<m:oMath><m:func>",
    "<m:fName><m:limLow><m:e><m:r><m:t>lim</m:t></m:r></m:e><m:lim><m:r><m:t>x→0</m:t></m:r></m:lim></m:limLow></m:fName>",
    "<m:e><m:f><m:num><m:func><m:fName><m:r><m:t>sin</m:t></m:r></m:fName><m:e><m:r><m:t>x</m:t></m:r></m:e></m:func></m:num><m:den><m:r><m:t>x</m:t></m:r></m:den></m:f></m:e>",
    "</m:func></m:oMath>",
  ].join("");
  assert.equal(ommlToText(nestedLim), "lim_{x→0}(sin(x)/x)");
});

test("ommlToText: m:eqArr and m:d open systems & multi-element delimiters", () => {
  // System of equations with open brace { and explicit empty endChr=""
  const sysXml = [
    "<m:oMath><m:d>",
    '<m:dPr><m:begChr m:val="{"/><m:endChr m:val=""/></m:dPr>',
    "<m:e><m:eqArr><m:eqArrPr/>",
    "<m:e><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup><m:r><m:t>+y=3</m:t></m:r></m:e>",
    "<m:e><m:r><m:t>x-y=1</m:t></m:r></m:e>",
    "</m:eqArr></m:e></m:d></m:oMath>",
  ].join("");
  assert.equal(ommlToText(sysXml), "{x^2+y=3; x-y=1");

  // Multi-element m:d with custom sepChr="," (vector coordinates)
  const vecCoordXml = [
    "<m:oMath><m:d>",
    '<m:dPr><m:begChr m:val="("/><m:sepChr m:val=","/><m:endChr m:val=")"/></m:dPr>',
    "<m:e><m:r><m:t>1</m:t></m:r></m:e>",
    "<m:e><m:r><m:t>-2</m:t></m:r></m:e>",
    "<m:e><m:r><m:t>3</m:t></m:r></m:e>",
    "</m:d></m:oMath>",
  ].join("");
  assert.equal(ommlToText(vecCoordXml), "(1,-2,3)");

  // Multi-element m:d with default sepChr="|" (conditional probability)
  const condProbXml =
    "<m:oMath><m:r><m:t>P</m:t></m:r><m:d><m:e><m:r><m:t>A</m:t></m:r></m:e><m:e><m:r><m:t>B</m:t></m:r></m:e></m:d></m:oMath>";
  assert.equal(ommlToText(condProbXml), "P(A|B)");
});

test("ommlToText: m:m matrix formats rows with '; ' and cells with ', '", () => {
  const matXml = [
    "<m:oMath><m:d>",
    '<m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/></m:dPr>',
    "<m:e><m:m><m:mPr/>",
    "<m:mr><m:e><m:r><m:t>1</m:t></m:r></m:e><m:e><m:r><m:t>2</m:t></m:r></m:e></m:mr>",
    "<m:mr><m:e><m:r><m:t>3</m:t></m:r></m:e><m:e><m:r><m:t>4</m:t></m:r></m:e></m:mr>",
    "</m:m></m:e></m:d></m:oMath>",
  ].join("");
  assert.equal(ommlToText(matXml), "[1, 2; 3, 4]");
});

test("ommlToText: m:groupChr (arrow vector, overbar, underbar, overbrace/underbrace)", () => {
  assert.equal(
    ommlToText('<m:oMath><m:groupChr><m:groupChrPr><m:chr m:val="→"/><m:pos m:val="top"/></m:groupChrPr><m:e><m:r><m:t>AB</m:t></m:r></m:e></m:groupChr></m:oMath>'),
    "\\vec{AB}",
  );
  assert.equal(
    ommlToText('<m:oMath><m:groupChr><m:groupChrPr><m:chr m:val="¯"/><m:pos m:val="top"/></m:groupChrPr><m:e><m:r><m:t>x+y</m:t></m:r></m:e></m:groupChr></m:oMath>'),
    "\\overline{x+y}",
  );
  assert.equal(
    ommlToText('<m:oMath><m:groupChr><m:groupChrPr><m:chr m:val="¯"/></m:groupChrPr><m:e><m:r><m:t>z</m:t></m:r></m:e></m:groupChr></m:oMath>'),
    "\\overline{z}",
  );
  assert.equal(
    ommlToText('<m:oMath><m:groupChr><m:groupChrPr><m:chr m:val="_"/><m:pos m:val="bot"/></m:groupChrPr><m:e><m:r><m:t>a+b</m:t></m:r></m:e></m:groupChr></m:oMath>'),
    "\\underline{a+b}",
  );
  assert.equal(
    ommlToText('<m:oMath><m:groupChr><m:groupChrPr><m:chr m:val="⏟"/><m:pos m:val="bot"/></m:groupChrPr><m:e><m:r><m:t>a+b+c</m:t></m:r></m:e></m:groupChr></m:oMath>'),
    "a+b+c",
  );
});

test("ommlToText: m:nary defaults to integral '∫' when m:chr is omitted and skips *Pr metadata", () => {
  const intXml = [
    "<m:oMath><m:nary>",
    "<m:naryPr><m:limLoc m:val=\"subSup\"/><m:ctrlPr><w:rPr/></m:ctrlPr></m:naryPr>",
    "<m:sub><m:r><m:t>0</m:t></m:r></m:sub>",
    "<m:sup><m:r><m:t>π</m:t></m:r></m:sup>",
    "<m:e><m:func><m:fName><m:r><m:t>sin</m:t></m:r></m:fName><m:e><m:r><m:t>x</m:t></m:r></m:e></m:func><m:r><m:t>dx</m:t></m:r></m:e>",
    "</m:nary></m:oMath>",
  ].join("");
  assert.equal(ommlToText(intXml), "∫_{0}^{π}(sin(x)dx)");

  // Skip metadata *Pr tags inside m:box, m:borderBox, m:phant, m:sSubSup
  const prXml = [
    "<m:oMath>",
    '<m:box><m:boxPr><m:opEmu m:val="1"/><m:ctrlPr><m:rPr/></m:ctrlPr></m:boxPr><m:e><m:r><m:t>E</m:t></m:r></m:e></m:box>',
    "<m:r><m:t>=</m:t></m:r>",
    '<m:borderBox><m:borderBoxPr><m:hideTop m:val="1"/></m:borderBoxPr><m:e><m:sSubSup><m:sSubSupPr/><m:e><m:r><m:t>m</m:t></m:r></m:e><m:sub><m:r><m:t>0</m:t></m:r></m:sub><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSubSup></m:e></m:borderBox>',
    "</m:oMath>",
  ].join("");
  assert.equal(ommlToText(prXml), "E=m_{0}^{2}");
});

// =========================================================================
// 2. MathType MTEF (mathtypeMtef.js) — Symbols, EMBELL, TMPL upgrades
// =========================================================================

test("parseMtefToText: expanded Physics & Math THPT CHAR_MAP symbols", () => {
  const cases = [
    [0x03a9, "Ω"],
    [0x2126, "Ω"],
    [0x03bc, "μ"],
    [0x00b5, "μ"],
    [0x03b5, "ε"],
    [0x03f5, "ε"],
    [0x03c1, "ρ"],
    [0x03b7, "η"],
    [0x03c4, "τ"],
    [0x03a6, "Φ"],
    [0x03a8, "Ψ"],
    [0x03c8, "ψ"],
    [0x03bd, "ν"],
    [0x03ba, "κ"],
    [0x03c7, "χ"],
    [0x03b6, "ζ"],
    [0x03be, "ξ"],
    [0x03a3, "Σ"],
    [0x03a0, "Π"],
    [0x039b, "Λ"],
    [0x0393, "Γ"],
    [0x0398, "Θ"],
    [0x00b0, "°"],
    [0x2032, "′"],
    [0x2033, "″"],
    [0x2220, "∠"],
    [0x22a5, "⊥"],
    [0x2225, "∥"],
    [0x25b3, "△"],
    [0x2206, "△"],
    [0x2261, "≡"],
    [0x221d, "∝"],
    [0x223c, "∼"],
    [0x2245, "≅"],
    [0x2202, "∂"],
    [0x2207, "∇"],
    [0x2190, "←"],
    [0x2194, "↔"],
    [0x21cc, "⇌"],
    [0x2191, "↑"],
    [0x2193, "↓"],
    [0x20d7, "\u20d7"],
  ];
  for (const [code, expected] of cases) {
    const body = [...mtefLine(mtefChar(code)), 0];
    assert.equal(parseMtefToText(buildMtefV5(body)), expected, `code 0x${code.toString(16)}`);
  }
});

test("parseMtefToText: EMBELL decoding applied to CHAR (dot, ddot, prime, dprime, tilde, hat, vec, arrows, bar, underbar, tprime, arc)", () => {
  const embellCases = [
    [2, "x", "\\dot{x}"],
    [3, "x", "\\ddot{x}"],
    [5, "f", "f'"],
    [6, "f", "f''"],
    [8, "x", "\\tilde{x}"],
    [9, "i", "\\hat{i}"],
    [11, "F", "\\vec{F}"],
    [12, "a", "\\overleftarrow{a}"],
    [13, "a", "\\overleftrightarrow{a}"],
    [17, "z", "\\bar{z}"],
    [18, "x", "\\underline{x}"],
    [20, "f", "f'''"],
    [21, "A", "\\widehat{A}"],
  ];
  for (const [emb, ch, expected] of embellCases) {
    const body = [...mtefLine(mtefChar(ch.charCodeAt(0), { embells: [emb] })), 0];
    assert.equal(parseMtefToText(buildMtefV5(body)), expected, `embell ${emb} on ${ch}`);
  }

  // EMBELL with nudge flag (opts=0x08) in Physics vector equation F_vec = m * a_vec
  const newtonBody = [
    ...mtefLine([
      ...mtefChar("F".charCodeAt(0), { embells: [{ type: 11, nudge: [1, -2] }] }),
      ...mtefText("=m"),
      ...mtefChar("a".charCodeAt(0), { embells: [11] }),
    ]),
    0,
  ];
  assert.equal(parseMtefToText(buildMtefV5(newtonBody)), "\\vec{F}=m\\vec{a}");
});

test("parseMtefToText: TMPL selectors 12, 13, 17, 18, 19, 20, 30, 31, 32, 34, 35, 36, 38", () => {
  // 12: underbar
  assert.equal(
    parseMtefToText(buildMtefV5([...mtefLine(mtefTmpl(12, [mtefLine(mtefText("AB"))])), 0])),
    "\\underline{AB}",
  );
  // 13: overbar
  assert.equal(
    parseMtefToText(buildMtefV5([...mtefLine(mtefTmpl(13, [mtefLine(mtefText("z+1"))])), 0])),
    "\\overline{z+1}",
  );
  // 17: over/under arrow -> vector when base present, or → when empty
  assert.equal(
    parseMtefToText(buildMtefV5([...mtefLine(mtefTmpl(17, [mtefLine(mtefText("AB"))])), 0])),
    "\\vec{AB}",
  );
  assert.equal(
    parseMtefToText(buildMtefV5([...mtefLine(mtefTmpl(17, [mtefLine([])])), 0])),
    "→",
  );
  // 18: integral with lower & upper limits
  assert.equal(
    parseMtefToText(
      buildMtefV5([
        ...mtefLine(mtefTmpl(18, [mtefLine(mtefText("f(x)dx")), mtefLine(mtefText("0")), mtefLine(mtefText("1"))])),
        0,
      ]),
    ),
    "∫_{0}^{1}(f(x)dx)",
  );
  // 18: indefinite integral (no limits) and with trailing template symbol CHAR "∫"
  assert.equal(
    parseMtefToText(buildMtefV5([...mtefLine(mtefTmpl(18, [mtefLine(mtefText("xdx"))])), 0])),
    "∫(xdx)",
  );
  assert.equal(
    parseMtefToText(buildMtefV5([...mtefLine(mtefTmpl(18, [mtefLine(mtefText("xdx")), mtefChar(0x222b)])), 0])),
    "∫(xdx)",
  );
  // 19: sum with limits
  assert.equal(
    parseMtefToText(
      buildMtefV5([
        ...mtefLine(mtefTmpl(19, [mtefLine(mtefText("x_i")), mtefLine(mtefText("i=1")), mtefLine(mtefText("n"))])),
        0,
      ]),
    ),
    "∑_{i=1}^{n}(x_i)",
  );
  // 20: prod with limits
  assert.equal(
    parseMtefToText(
      buildMtefV5([
        ...mtefLine(mtefTmpl(20, [mtefLine(mtefText("a_k")), mtefLine(mtefText("k=1")), mtefLine(mtefText("n"))])),
        0,
      ]),
    ),
    "∏_{k=1}^{n}(a_k)",
  );
  // 21..27 backward compatibility
  assert.equal(
    parseMtefToText(buildMtefV5([...mtefLine(mtefTmpl(21, [mtefLine(mtefText("k")), mtefLine(mtefText("n"))])), 0])),
    "∑(k, n)",
  );
  // 30: pre-sub, 31: pre-sup, 32: pre-sub+sup (nuclear notation)
  assert.equal(
    parseMtefToText(buildMtefV5([...mtefLine([...mtefTmpl(30, [mtefLine(mtefText("92"))]), ...mtefText("U")]), 0])),
    "_{92}U",
  );
  assert.equal(
    parseMtefToText(buildMtefV5([...mtefLine([...mtefTmpl(31, [mtefLine(mtefText("235"))]), ...mtefText("U")]), 0])),
    "^{235}U",
  );
  assert.equal(
    parseMtefToText(
      buildMtefV5([
        ...mtefLine([
          ...mtefTmpl(32, [mtefLine(mtefText("92")), mtefLine(mtefText("235"))]),
          ...mtefText("U"),
        ]),
        0,
      ]),
    ),
    "^{235}_{92}U",
  );
  // 34: vector template
  assert.equal(
    parseMtefToText(buildMtefV5([...mtefLine(mtefTmpl(34, [mtefLine(mtefText("AB"))])), 0])),
    "\\vec{AB}",
  );
  // 35: hat / angle template (single vs multi-char)
  assert.equal(
    parseMtefToText(buildMtefV5([...mtefLine(mtefTmpl(35, [mtefLine(mtefText("x"))])), 0])),
    "\\hat{x}",
  );
  assert.equal(
    parseMtefToText(buildMtefV5([...mtefLine(mtefTmpl(35, [mtefLine(mtefText("ABC"))])), 0])),
    "\\widehat{ABC}",
  );
  // 36: arc template
  assert.equal(
    parseMtefToText(buildMtefV5([...mtefLine(mtefTmpl(36, [mtefLine(mtefText("AB"))])), 0])),
    "\\overparen{AB}",
  );
  // 38: strikethrough/cancel (keep body)
  assert.equal(
    parseMtefToText(buildMtefV5([...mtefLine(mtefTmpl(38, [mtefLine(mtefText("x+1"))])), 0])),
    "x+1",
  );
});

test("extractDocxWithOmml: end-to-end DOCX with OMML + MathType OLE2 Math & Physics formulas", async () => {
  // MathType OLE2 containing: ^{4}_{2}He + R=10Ω + \vec{v}
  const mtPayload = buildMtefV5([
    ...mtefLine([
      ...mtefTmpl(32, [mtefLine(mtefText("2")), mtefLine(mtefText("4"))]),
      ...mtefText("He, R=10"),
      ...mtefChar(0x2126), // OHM SIGN -> Ω
      ...mtefText(", "),
      ...mtefChar("v".charCodeAt(0), { embells: [11] }),
    ]),
    0,
  ]);
  const oleBuf = buildMinimalOle2("Equation Native", mtPayload);
  assert.equal(extractMathTypeFromOle(oleBuf), "^{4}_{2}He, R=10Ω, \\vec{v}");

  const zip = new JSZip();
  zip.file(
    "word/_rels/document.xml.rels",
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdEq1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="embeddings/oleObject1.bin"/></Relationships>',
  );
  zip.file("word/embeddings/oleObject1.bin", oleBuf);
  zip.file(
    "word/document.xml",
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
      "<w:body>",
      '<w:p><w:r><w:t>Câu 1: Định luật II Newton:</w:t></w:r><m:oMath><m:acc><m:accPr><m:chr m:val="&#x20D7;"/></m:accPr><m:e><m:r><m:t>F</m:t></m:r></m:e></m:acc><m:r><m:t>=m</m:t></m:r><m:acc><m:accPr><m:chr m:val="&#x20D7;"/></m:accPr><m:e><m:r><m:t>a</m:t></m:r></m:e></m:acc></m:oMath></w:p>',
      '<w:p><w:r><w:t>Câu 2: Hạt nhân</w:t></w:r><w:r><w:object><o:OLEObject r:id="rIdEq1"/></w:object></w:r></w:p>',
      "</w:body></w:document>",
    ].join(""),
  );

  const docxBuf = await zip.generateAsync({ type: "nodebuffer" });
  const res = await extractDocxWithOmml(docxBuf);
  assert.ok(res);
  assert.equal(res.stats.ommlCount, 1);
  assert.equal(res.stats.mathtypeDecoded, 1);
  assert.ok(res.text.includes("\\vec{F}=m\\vec{a}"), `Missing OMML vector: ${res.text}`);
  assert.ok(res.text.includes("^{4}_{2}He, R=10Ω, \\vec{v}"), `Missing MathType formula: ${res.text}`);
});
