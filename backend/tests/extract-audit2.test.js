// Regression tests for Audit #2 fixes across Backend Extraction subsystem.
import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import JSZip from "jszip";

import { inspectZip, guardZipBomb } from "../src/modules/extract/zipGuard.js";
import { extractOleStream, parseMtefToText, extractMathTypeFromOle } from "../src/modules/extract/mathtypeMtef.js";
import { docxHtmlToText, extractDocx } from "../src/modules/extract/docxExtractor.js";
import { ommlToText, extractDocxWithOmml } from "../src/modules/extract/docxOmml.js";
import { extractFromBuffer } from "../src/modules/extract/extract.js";
import { countReadable, readableRatio, garbledSample, probeTextQuality } from "../src/modules/extract/textQuality.js";
import { quickPageCount } from "../src/modules/extract/pdfExtractor.js";
import { ocrAvailable, ocrStatus, ocrPdf } from "../src/modules/extract/ocrExtractor.js";
import { parseExamText } from "../src/modules/parser/parser.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OCR_CACHE_DIR = path.join(__dirname, "..", ".cache", "ocr");

// ---------- Helpers ----------

function crc32(buf) {
  let table = crc32._t;
  if (!table) {
    table = crc32._t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Build a custom ZIP buffer with fine-grained control over headers for security testing.
 */
function buildCustomZip(entries, { comment = Buffer.alloc(0), patchEocd = null } = {}) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const ent of entries) {
    const fname = Buffer.from(ent.name, "utf8");
    const method = ent.method ?? 0;
    const rawData = ent.data ?? Buffer.alloc(0);
    const compData = ent.compData ?? (method === 8 ? zlib.deflateRawSync(rawData) : rawData);
    const lfhCompSize = ent.lfhCompSize ?? compData.length;
    const lfhUncompSize = ent.lfhUncompSize ?? rawData.length;
    const cenCompSize = ent.cenCompSize ?? compData.length;
    const cenUncompSize = ent.cenUncompSize ?? rawData.length;
    const crc = crc32(rawData);

    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0, 6);
    head.writeUInt16LE(method, 8);
    head.writeUInt32LE(0, 10);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(lfhCompSize, 18);
    head.writeUInt32LE(lfhUncompSize, 22);
    head.writeUInt16LE(fname.length, 26);
    head.writeUInt16LE(0, 28);
    chunks.push(head, fname, compData);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt32LE(0, 12);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(cenCompSize, 20);
    cen.writeUInt32LE(cenUncompSize, 24);
    cen.writeUInt16LE(fname.length, 28);
    cen.writeUInt32LE(ent.localHeaderOffset ?? offset, 42);
    central.push(cen, fname);

    offset += head.length + fname.length + compData.length;
  }
  const cenStart = offset;
  const cenBuf = Buffer.concat(central);
  chunks.push(cenBuf);

  const eocd = Buffer.alloc(22 + comment.length);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cenBuf.length, 12);
  eocd.writeUInt32LE(cenStart, 16);
  eocd.writeUInt16LE(comment.length, 20);
  if (comment.length) comment.copy(eocd, 22);
  if (patchEocd) patchEocd(eocd, { cenStart, cenSize: cenBuf.length });
  chunks.push(eocd);
  return Buffer.concat(chunks);
}

/**
 * Build a minimal multi-page blank PDF (valid PDF structure, 0 text ops).
 */
function buildBlankPdf(numPages = 1, { uniqueTag = "" } = {}) {
  const objs = [];
  const kidRefs = [];
  for (let i = 0; i < numPages; i++) {
    kidRefs.push(`${3 + i * 2} 0 R`);
  }
  objs[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
  objs[2] = `<< /Type /Pages /Kids [${kidRefs.join(" ")}] /Count ${numPages} >>`;
  for (let i = 0; i < numPages; i++) {
    const pageObj = 3 + i * 2;
    const contentObj = 4 + i * 2;
    const stream = `% blank page ${i + 1} ${uniqueTag}`;
    objs[pageObj] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents ${contentObj} 0 R >>`;
    objs[contentObj] = `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`;
  }
  const totalObjs = 2 + numPages * 2;
  let out = `%PDF-1.4\n`;
  const offsets = [0];
  for (let i = 1; i <= totalObjs; i++) {
    offsets[i] = Buffer.byteLength(out);
    out += `${i} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xrefAt = Buffer.byteLength(out);
  out += `xref\n0 ${totalObjs + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= totalObjs; i++) {
    out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

/**
 * Wrap MTEF v5 body bytes with 28-byte EQNOLEFILEHDR + 5-byte MTEF v5 header + "DSMT7\0" + inline=0.
 */
function buildMtefV5(bodyBytes) {
  const hdr = Buffer.alloc(28);
  hdr.writeUInt16LE(28, 0);
  const mtefHeader = Buffer.from([5, 1, 1, 7, 0]); // ver=5, platform=1, product=1, pver=7, psubver=0
  const appKey = Buffer.from("DSMT7\0", "ascii");
  const eqnOpts = Buffer.from([0]);
  return Buffer.concat([hdr, mtefHeader, appKey, eqnOpts, Buffer.from(bodyBytes)]);
}

/**
 * Build a minimal valid OLE2 file with 1 FAT sector, 1 Directory sector, and 1 Stream sector.
 */
function buildMinimalOle2(streamName, payload, { sectorShift = 9, miniSectorShift = 6 } = {}) {
  const sectorSize = 512; // layout uses 512-byte sectors for test fixture
  const buf = Buffer.alloc(512 + 3 * sectorSize, 0);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(buf, 0);
  buf.writeUInt16LE(sectorShift, 30);
  buf.writeUInt16LE(miniSectorShift, 32);
  buf.writeUInt32LE(1, 44); // numFatSectors = 1
  buf.writeUInt32LE(1, 48); // firstDirSector = 1
  buf.writeUInt32LE(4096, 56); // miniStreamCutoff
  buf.writeUInt32LE(0xfffffffe, 60); // firstMiniFatSector = ENDOFCHAIN
  buf.writeUInt32LE(0xfffffffe, 68); // firstDifatSector = ENDOFCHAIN
  buf.writeUInt32LE(0, 72); // numDifatSectors = 0
  // DIFAT[0] = sector 0 (FAT)
  buf.writeUInt32LE(0, 76);
  for (let i = 1; i < 109; i++) buf.writeUInt32LE(0xffffffff, 76 + i * 4);

  // Sector 0: FAT
  const fatOff = 512;
  for (let i = 0; i < 128; i++) buf.writeUInt32LE(0xffffffff, fatOff + i * 4);
  buf.writeUInt32LE(0xfffffffd, fatOff + 0 * 4); // FATSECT
  buf.writeUInt32LE(0xfffffffe, fatOff + 1 * 4); // Dir ENDOFCHAIN
  buf.writeUInt32LE(0xfffffffe, fatOff + 2 * 4); // Stream ENDOFCHAIN

  // Sector 1: Directory (Root Entry + Stream Entry)
  const dirOff = 512 + sectorSize;
  const rootName = Buffer.from("Root Entry\0", "utf16le");
  rootName.copy(buf, dirOff);
  buf.writeUInt16LE(rootName.length, dirOff + 64);
  buf[dirOff + 66] = 5; // Root
  buf.writeUInt32LE(0xfffffffe, dirOff + 116);
  buf.writeUInt32LE(0, dirOff + 120);

  const entOff = dirOff + 128;
  const sName = Buffer.from(`${streamName}\0`, "utf16le");
  sName.copy(buf, entOff);
  buf.writeUInt16LE(sName.length, entOff + 64);
  buf[entOff + 66] = 2; // Stream
  buf.writeUInt32LE(2, entOff + 116); // start sector 2
  buf.writeUInt32LE(payload.length, entOff + 120);

  // Sector 2: Stream data
  payload.copy(buf, 512 + 2 * sectorSize);
  return buf;
}

// =========================================================================
// 1. zipGuard.js (Zip-bomb bypasses)
// =========================================================================

test("1a zipGuard: fake EOCD inside ZIP comment cannot fool findEocd", () => {
  // Real entry is 200KB (exceeds limit 50KB)
  const bigData = Buffer.alloc(200_000, 0x41);
  // Put a forged EOCD inside the ZIP comment with commentLen=0 + 4 trailing bytes (invalid length)
  const fakeComment = Buffer.alloc(30, 0x20);
  fakeComment.writeUInt32LE(0x06054b50, 2); // EOCD_SIG inside comment
  fakeComment.writeUInt16LE(1, 2 + 10); // 1 entry
  fakeComment.writeUInt32LE(0, 2 + 16); // cenOffset = 0
  fakeComment.writeUInt16LE(0, 2 + 20); // commentLen = 0 (does NOT reach buffer end!)

  const zipBuf = buildCustomZip([{ name: "bomb.xml", method: 8, data: bigData }], { comment: fakeComment });
  assert.throws(
    () => guardZipBomb(zipBuf, { maxUncompressedBytes: 50_000, maxZipEntries: 100 }),
    (e) => ["ZIP_BOMB", "FILE_TOO_COMPLEX", "ZIP_INVALID"].includes(e.code),
  );
});

test("1b zipGuard: rejects ZIP64 markers (0xFFFF / 0xFFFFFFFF)", () => {
  const z1 = buildCustomZip([{ name: "a.txt", data: Buffer.from("hello") }], {
    patchEocd: (eocd) => {
      eocd.writeUInt16LE(0xffff, 10); // totalEntries = 0xFFFF
    },
  });
  assert.throws(() => inspectZip(z1), (e) => e.code === "ZIP_INVALID");

  const z2 = buildCustomZip([{ name: "a.txt", data: Buffer.from("hello") }], {
    patchEocd: (eocd) => {
      eocd.writeUInt32LE(0xffffffff, 12); // cenSize = 0xFFFFFFFF
    },
  });
  assert.throws(() => inspectZip(z2), (e) => e.code === "ZIP_INVALID");

  const z3 = buildCustomZip([{ name: "a.txt", data: Buffer.from("hello") }], {
    patchEocd: (eocd) => {
      eocd.writeUInt32LE(0xffffffff, 16); // cenOffset = 0xFFFFFFFF
    },
  });
  assert.throws(() => inspectZip(z3), (e) => e.code === "ZIP_INVALID");
});

test("1c zipGuard: rejects shifted cenOffset/cenSize and bad CEN_SIG instead of returning 0 entries", () => {
  const shifted = buildCustomZip([{ name: "a.txt", data: Buffer.from("hello world") }], {
    patchEocd: (eocd, { cenStart }) => {
      eocd.writeUInt32LE(cenStart - 5, 16); // shifted offset, does not point to CEN_SIG
    },
  });
  assert.throws(() => inspectZip(shifted), (e) => e.code === "ZIP_INVALID");

  const oversizedCen = buildCustomZip([{ name: "a.txt", data: Buffer.from("hello world") }], {
    patchEocd: (eocd, { cenSize }) => {
      eocd.writeUInt32LE(cenSize + 10, 12); // cenOffset + cenSize > eocd
    },
  });
  assert.throws(() => inspectZip(oversizedCen), (e) => e.code === "ZIP_INVALID");
});

test("1d zipGuard: fails closed when entries === 0 or entries !== totalEntries", () => {
  const zeroDeclared = buildCustomZip([{ name: "a.txt", data: Buffer.from("hi") }], {
    patchEocd: (eocd) => {
      eocd.writeUInt16LE(0, 8);
      eocd.writeUInt16LE(0, 10);
    },
  });
  assert.throws(() => inspectZip(zeroDeclared), (e) => e.code === "ZIP_INVALID");

  const mismatchCount = buildCustomZip(
    [
      { name: "a.txt", data: Buffer.from("hi") },
      { name: "b.txt", data: Buffer.from("there") },
    ],
    {
      patchEocd: (eocd) => {
        eocd.writeUInt16LE(1, 8);
        eocd.writeUInt16LE(1, 10); // claims 1 entry when CD actually has 2
      },
    },
  );
  assert.throws(() => inspectZip(mismatchCount), (e) => e.code === "ZIP_INVALID");
});

test("1e zipGuard: rejects suspicious entry with compSize > 0 && uncompSize === 0", () => {
  const payload = Buffer.alloc(10_000, 0x42);
  const sneaky = buildCustomZip([{ name: "sneaky.xml", method: 8, data: payload, cenUncompSize: 0 }]);
  assert.throws(
    () => guardZipBomb(sneaky, { maxUncompressedBytes: 1024 * 1024, maxZipEntries: 100 }),
    (e) => ["ZIP_BOMB", "ZIP_INVALID"].includes(e.code),
  );
});

test("1f zipGuard: bounded inflate catches spoofed uncompSize=10 on deflate zip-bomb", () => {
  const bigPayload = Buffer.alloc(250_000, 0x00); // compresses to ~260 bytes
  const spoofedBomb = buildCustomZip([
    { name: "word/document.xml", method: 8, data: bigPayload, cenUncompSize: 10, lfhUncompSize: 10 },
  ]);
  assert.throws(
    () => guardZipBomb(spoofedBomb, { maxUncompressedBytes: 50_000, maxZipEntries: 100 }),
    (e) => ["ZIP_BOMB", "FILE_TOO_COMPLEX"].includes(e.code),
  );
});

test("1g zipGuard: valid deflated JSZip archive passes cleanly with accurate uncompressedBytes", async () => {
  const zip = new JSZip();
  zip.file("a.txt", "Hello world ".repeat(100));
  zip.file("b.txt", "Tiếng Việt ".repeat(50));
  const buf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  const info = guardZipBomb(buf, { maxUncompressedBytes: 1024 * 1024, maxZipEntries: 100 });
  assert.equal(info.entries, 2);
  assert.equal(info.uncompressedBytes, Buffer.byteLength("Hello world ".repeat(100)) + Buffer.byteLength("Tiếng Việt ".repeat(50)));
});

// =========================================================================
// 2. mathtypeMtef.js (OLE2 DIFAT bounds + MTEF v5 CHAR/MATRIX fixes)
// =========================================================================

test("2a mathtypeMtef: rejects out-of-range sectorShift (41 wraps to 1<<9=512 in JS) and miniSectorShift", () => {
  const validPayload = Buffer.from("Equation payload test");
  const badShift = buildMinimalOle2("Equation Native", validPayload, { sectorShift: 41, miniSectorShift: 6 });
  assert.equal(extractOleStream(badShift, "Equation Native"), null);

  const badMiniShift = buildMinimalOle2("Equation Native", validPayload, { sectorShift: 9, miniSectorShift: 12 });
  assert.equal(extractOleStream(badMiniShift, "Equation Native"), null);

  const badMiniShiftLow = buildMinimalOle2("Equation Native", validPayload, { sectorShift: 9, miniSectorShift: 3 });
  assert.equal(extractOleStream(badMiniShiftLow, "Equation Native"), null);
});

test("2b mathtypeMtef: rejects out-of-range DIFAT sector IDs and caps FAT allocation safely", () => {
  // Valid minimal OLE2 except DIFAT[1] has an out-of-range sector ID 999999
  const payload = Buffer.from("Equation payload");
  const badDifat = buildMinimalOle2("Equation Native", payload);
  badDifat.writeUInt32LE(2, 44); // numFatSectors = 2
  badDifat.writeUInt32LE(999999, 76 + 4); // out-of-range sector ID
  assert.equal(extractOleStream(badDifat, "Equation Native"), null);

  // Crafted DIFAT chain with huge numFatSectors & sectorShift=16 (64KB sectors) must NOT OOM
  const buf = Buffer.alloc(512 + 65536 * 2, 0);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(buf, 0);
  buf.writeUInt16LE(16, 30); // sectorSize = 65536
  buf.writeUInt16LE(6, 32); // miniSectorSize = 64
  buf.writeUInt32LE(500000, 44); // huge numFatSectors
  buf.writeUInt32LE(0, 48);
  buf.writeUInt32LE(0xfffffffe, 60);
  buf.writeUInt32LE(0, 68); // firstDifatSector = 0
  buf.writeUInt32LE(10000, 72); // huge numDifatSectors
  for (let i = 0; i < 109; i++) buf.writeUInt32LE(0, 76 + i * 4);
  // Sector 0 (DIFAT): fill with sector ID 0 and next = 1; Sector 1: next = ENDOFCHAIN
  buf.writeUInt32LE(1, 512 + 65536 - 4);
  buf.writeUInt32LE(0xfffffffe, 512 + 65536 * 2 - 4);
  const res = extractOleStream(buf, "Equation Native");
  assert.equal(res, null);
});

test("2c mathtypeMtef: MTEF v5 CHAR with CHAR_ENC_NO_MTCODE (0x20) + CHAR_ENC_CHAR_8 (0x04) does not desync", () => {
  // LINE(opts=0): CHAR(opts=0x24 NO_MTCODE|ENC8, tf=1, enc8='x'), CHAR(opts=0, tf=1, ch='+'), CHAR(opts=0, tf=1, ch='1'), END, END
  const body = [
    1, 0, // LINE
    2, 0x24, 1, 0x78, // CHAR: no 2-byte MTCode, enc8 = 'x'
    2, 0x00, 1, 0x2b, 0x00, // CHAR: '+'
    2, 0x00, 1, 0x31, 0x00, // CHAR: '1'
    0, // END LINE
    0, // END root
  ];
  const txt = parseMtefToText(buildMtefV5(body));
  assert.equal(txt, "x+1");
});

test("2d mathtypeMtef: MTEF v5 CHAR reads enc8/enc16 BEFORE CHAR_EMBELL (0x01) object list", () => {
  // LINE(opts=0): CHAR(opts=0x05 EMBELL|ENC8, tf=1, ch='x', enc8=0x78, EMBELL(tag=6, opts=0, emb=2), END), CHAR('='), CHAR('5'), END, END
  const body = [
    1, 0,
    2, 0x05, 1, 0x78, 0x00, 0x78, // CHAR: mtcode='x', enc8='x' BEFORE embell
    6, 0x00, 0x02, // EMBELL record
    0, // END embell list
    2, 0x00, 1, 0x3d, 0x00, // '='
    2, 0x00, 1, 0x35, 0x00, // '5'
    0, // END LINE
    0, // END root
  ];
  const txt = parseMtefToText(buildMtefV5(body));
  assert.equal(txt, "\\dot{x}=5");
});

test("2e mathtypeMtef: MTEF v5 MATRIX parses 5-byte header (valign, h_just, v_just, rows, cols) + partition bytes", () => {
  // 2x2 matrix: valign=0, h_just=1, v_just=1, rows=2, cols=2
  // partition bytes: ceil((2+1)/4) + ceil((2+1)/4) = 1 + 1 = 2 bytes
  const body = [
    1, 0, // outer LINE
    5, 0, // MATRIX, opts=0
    0, 1, 1, 2, 2, // 5-byte header: valign, h_just, v_just, rows=2, cols=2
    0x00, 0x00, // row_parts (1 byte), col_parts (1 byte)
    1, 0, 2, 0, 1, 0x31, 0x00, 0, // cell 1: "1"
    1, 0, 2, 0, 1, 0x32, 0x00, 0, // cell 2: "2"
    1, 0, 2, 0, 1, 0x33, 0x00, 0, // cell 3: "3"
    1, 0, 2, 0, 1, 0x34, 0x00, 0, // cell 4: "4"
    0, // END MATRIX
    0, // END outer LINE
    0, // END root
  ];
  const txt = parseMtefToText(buildMtefV5(body));
  assert.equal(txt, "[1; 2; 3; 4]");
});

// =========================================================================
// 3. docxExtractor.js & docxOmml.js (Single-pass entity decoding + RangeError)
// =========================================================================

test("3a docxHtmlToText: single-pass entity decoding & safe out-of-range codepoints (no RangeError)", () => {
  const html = "<p>&amp;lt;p&amp;gt; &amp;#99999999; &#99999999; &#x110000; &#x03C0;</p>";
  const txt = docxHtmlToText(html);
  assert.equal(txt, "&lt;p&gt; &#99999999; &#99999999; &#x110000; π");
});

test("3b ommlToText: single-pass XML entity decoding & safe out-of-range codepoints (no RangeError)", () => {
  const xml = "<m:oMath><m:r><m:t>&amp;lt;x&amp;gt; &amp;#99999999; &#99999999; &#x110000; &#x03C0;</m:t></m:r></m:oMath>";
  const txt = ommlToText(xml);
  assert.equal(txt, "&lt;x&gt; &#99999999; &#99999999; &#x110000; π");
});

// =========================================================================
// 4. docxExtractor.js (<br/>, nested <ol>, hasMarkerEmph, isWhollyEmphasized, OMML warning)
// =========================================================================

test("4a docxHtmlToText: preserves <br/> as newline inside <p> and <li>", () => {
  const html = "<p>Câu 1: 1+1=?<br/>A. 1<br />B. 2<br>C. 3<br/>D. 4</p>";
  const txt = docxHtmlToText(html);
  assert.equal(txt, "Câu 1: 1+1=?\nA. 1\nB. 2\nC. 3\nD. 4");
});

test("4b docxHtmlToText: nested <ol> (questions + A/B/C/D options) resolves innermost-first cleanly", () => {
  const html = `
    <ol>
      <li>Thủ đô của Việt Nam là gì?
        <ol>
          <li><strong>Hà Nội</strong></li>
          <li>Huế</li>
          <li>Đà Nẵng</li>
          <li>TP.HCM</li>
        </ol>
      </li>
      <li>Số nguyên tố chẵn duy nhất là số nào?
        <ol>
          <li>1</li>
          <li><strong>2</strong></li>
          <li>3</li>
          <li>4</li>
        </ol>
      </li>
    </ol>
  `;
  const txt = docxHtmlToText(html);
  assert.ok(!/BLK_\d+|\uE000|\uE001/.test(txt), `Leaked placeholder in:\n${txt}`);
  const qs = parseExamText(txt);
  assert.equal(qs.length, 2, `Expected 2 questions, got ${qs.length}:\n${txt}`);
  assert.match(qs[0].content, /Thủ đô của Việt Nam/);
  assert.equal(qs[0].opt_a, "Hà Nội");
  assert.equal(qs[0].expected_answer, "A");
  assert.match(qs[1].content, /Số nguyên tố chẵn/);
  assert.equal(qs[1].opt_b, "2");
  assert.equal(qs[1].expected_answer, "B");
});

test("4c docxHtmlToText: hasMarkerEmph does NOT falsely detect bold letter mid-option", () => {
  const html = [
    "<p>Câu 1: Chọn chất đúng?</p>",
    "<p>A. Vitamin <strong>B</strong> tan trong nước</p>",
    "<p>B. Vitamin K tan trong dầu</p>",
    "<p>C. Vitamin C</p>",
    "<p>D. Vitamin D</p>",
  ].join("");
  const txt = docxHtmlToText(html);
  assert.ok(!/Đáp án:/i.test(txt), `False answer detected from mid-option bold B:\n${txt}`);

  // Properly anchored marker on option's own letter MUST still work
  const htmlReal = [
    "<p>Câu 1: Chọn chất đúng?</p>",
    "<p>A. Vitamin B</p>",
    "<p><strong>B.</strong> Vitamin K</p>",
    "<p>C. Vitamin C</p>",
    "<p>D. Vitamin D</p>",
  ].join("");
  const txtReal = docxHtmlToText(htmlReal);
  assert.match(txtReal, /Đáp án:\s*B/);
});

test("4d docxHtmlToText: isWhollyEmphasized rejects partially bold '<strong>X</strong> và <strong>Y</strong>'", () => {
  const html = `
    <p>Câu 1: Chọn phương án:</p>
    <ol>
      <li><strong>X</strong> và <strong>Y</strong></li>
      <li>Z</li>
      <li>W</li>
      <li>T</li>
    </ol>
  `;
  const txt = docxHtmlToText(html);
  assert.ok(!/Đáp án:/i.test(txt), `False answer detected from partially emphasized option:\n${txt}`);

  // Wholly bold split into two adjacent strong runs with only space between IS wholly emphasized
  const htmlSplit = `
    <p>Câu 1: Chọn phương án:</p>
    <ol>
      <li>A</li>
      <li><strong>Đáp</strong> <strong>án đúng</strong></li>
      <li>C</li>
      <li>D</li>
    </ol>
  `;
  const txtSplit = docxHtmlToText(htmlSplit);
  assert.match(txtSplit, /Đáp án:\s*B/);
});

test("4e extractDocx: non-formula DOCX with empty <w:drawing> keeps htmlText and does NOT emit OMML warning", async () => {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>',
  );
  zip.file(
    "_rels/.rels",
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    "word/numbering.xml",
    '<?xml version="1.0" encoding="UTF-8"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>',
  );
  zip.file(
    "word/_rels/document.xml.rels",
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rNum1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
  );
  // Decorative shape <w:drawing> with NO blip and NO formula, plus bullet list (essay doc, no A/B/C/D)
  zip.file(
    "word/document.xml",
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
      "<w:body>",
      "<w:p><w:r><w:drawing><wp:inline/></w:drawing></w:r><w:r><w:t>Bài 1: Trình bày khái niệm mạng máy tính.</w:t></w:r></w:p>",
      '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Ý thứ nhất</w:t></w:r></w:p>',
      '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Ý thứ hai</w:t></w:r></w:p>',
      "</w:body></w:document>",
    ].join(""),
  );
  const buf = await zip.generateAsync({ type: "nodebuffer" });
  const out = await extractDocx(buf, { allowOcr: false });
  assert.ok(
    !out.warnings.some((w) => /Word Equation \/ OMML|công thức Toán/i.test(w)),
    `Misleading OMML warning emitted for non-formula doc: ${JSON.stringify(out.warnings)}`,
  );
  // Bullet list formatting from htmlText ("- Ý thứ nhất") should NOT have been discarded
  assert.match(out.text, /- Ý thứ nhất/);
});

// =========================================================================
// 5. docxOmml.js (Dead <w:tab/> branch & dropped TextBoxes + self-closing tags)
// =========================================================================

test("5a docxOmml: <w:tab/> separates runs instead of being swallowed by <w:t prefix", async () => {
  const zip = new JSZip();
  zip.file(
    "word/document.xml",
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">',
      "<w:body><w:p>",
      "<w:r><w:t>A. x</w:t><w:tab/><w:t>B. y</w:t></w:r>",
      "<m:oMath><m:r><m:t>=2</m:t></m:r></m:oMath>",
      "</w:p></w:body></w:document>",
    ].join(""),
  );
  const buf = await zip.generateAsync({ type: "nodebuffer" });
  const out = await extractDocxWithOmml(buf);
  assert.ok(out, "expected non-null OMML extraction");
  assert.match(out.text, /A\. x\s+B\. y/, `Tab was dropped and runs fused: ${out.text}`);
});

test("5b docxOmml: extracts <w:txbxContent> inside <w:drawing> and <w:pict>, handles self-closing container tags", async () => {
  const zip = new JSZip();
  zip.file(
    "word/document.xml",
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">',
      "<w:body>",
      "<w:p><w:r><w:drawing><wps:txbx><w:txbxContent><w:p><w:r><w:t>Nội dung hộp văn bản Drawing</w:t></w:r></w:p></w:txbxContent></wps:txbx></w:drawing></w:r></w:p>",
      "<w:p><w:r><w:pict><v:shape><v:textbox><w:txbxContent><w:p><w:r><w:t>Nội dung hộp văn bản Pict</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>",
      "<w:p><w:r><w:drawing/><w:object/><w:pict/><w:t>Văn bản sau thẻ tự đóng</w:t></w:r><w:r><w:drawing><wps:txbx><w:txbxContent><w:p><w:r><w:t>Hộp thứ hai</w:t></w:r></w:p></w:txbxContent></wps:txbx></w:drawing></w:r></w:p>",
      "</w:body></w:document>",
    ].join(""),
  );
  const buf = await zip.generateAsync({ type: "nodebuffer" });
  const out = await extractDocxWithOmml(buf);
  assert.ok(out);
  assert.ok(out.text.includes("Nội dung hộp văn bản Drawing"), `Missing drawing textbox: ${out.text}`);
  assert.ok(out.text.includes("Nội dung hộp văn bản Pict"), `Missing pict textbox: ${out.text}`);
  assert.ok(out.text.includes("Văn bản sau thẻ tự đóng"), `Self-closing tag ate trailing text: ${out.text}`);
  assert.ok(out.text.includes("Hộp thứ hai"), `Second textbox lost after self-closing drawing: ${out.text}`);
});

// =========================================================================
// 6. extract.js & textQuality.js (NFD Vietnamese, Chemistry subscripts, empty scan warning)
// =========================================================================

test("6a textQuality: NFD Vietnamese text normalizes to NFC and passes with ratio 1", () => {
  const nfd = "Tiếng Việt chuẩn Unicode NFD: Đường lối đổi mới, câu hỏi trắc nghiệm lập trình.".normalize("NFD");
  assert.equal(countReadable(nfd).bad, 0);
  assert.equal(readableRatio(nfd), 1);
  assert.deepEqual(garbledSample(nfd), []);
  const q = probeTextQuality(nfd);
  assert.equal(q.ok, true);
  assert.equal(q.garbled, false);
});

test("6b textQuality: Chemistry subscripts and superscripts [0x2070..0x209f] are readable", () => {
  const chem = "Phương trình: H₂SO₄ + 2NaOH → Na₂SO₄ + 2H₂O; ion Fe³⁺, SO₄²⁻, x⁰ + x⁴ + x⁹";
  assert.equal(countReadable(chem).bad, 0);
  assert.equal(readableRatio(chem), 1);
  const q = probeTextQuality(chem);
  assert.equal(q.ok, true);
  assert.equal(q.garbled, false);
});

test("6c extractFromBuffer: empty scanned PDF emits clear scan message (not '100% ký tự hợp lệ')", async () => {
  const blankPdf = buildBlankPdf(1, { uniqueTag: "scan-warn-test" });
  // When allowOcr=false: throws OCR_DISABLED_FOR_BYOD without contradictory ratio message
  await assert.rejects(
    () => extractFromBuffer(blankPdf, { originalName: "scan.pdf", allowOcr: false }),
    (e) => e.code === "OCR_DISABLED_FOR_BYOD" && !e.message.includes("100%"),
  );

  // When allowOcr=true and OCR is available, the pre-OCR warning must say scan, NOT "(100% ký tự hợp lệ)".
  // Use a cached OCR hit with readable text so extractFromBuffer returns warnings cleanly without waiting on Tesseract.
  if (ocrAvailable()) {
    const hash = crypto.createHash("sha256").update(blankPdf).digest("hex");
    const cacheFile = path.join(OCR_CACHE_DIR, `${hash}.json`);
    await mkdir(OCR_CACHE_DIR, { recursive: true });
    await writeFile(
      cacheFile,
      JSON.stringify({
        v: 2,
        text: "Câu 1: Nội dung đã nhận dạng từ bản scan.",
        pageCount: 1,
        spans: [{ page: 1, start: 0 }],
        warnings: ["Nội dung được nhận dạng bằng OCR (Tesseract)."],
        ocr: { dpi: 300, pages: 1, emptyPages: [] },
      }),
      "utf8",
    );
    try {
      const res = await extractFromBuffer(blankPdf, { originalName: "scan.pdf", allowOcr: true });
      assert.ok(
        res.warnings.some((w) => w.includes("PDF không có lớp chữ (bản scan)")),
        `Expected scan warning, got: ${JSON.stringify(res.warnings)}`,
      );
      assert.ok(
        !res.warnings.some((w) => w.includes("100% ký tự hợp lệ")),
        `Contradictory '100% ký tự hợp lệ' warning emitted: ${JSON.stringify(res.warnings)}`,
      );
    } finally {
      await rm(cacheFile, { force: true }).catch(() => {});
    }
  }
});

// =========================================================================
// 7. pdfExtractor.js (quickPageCount)
// =========================================================================

test("7a pdfExtractor: quickPageCount does NOT miscount /Type /PageLabel or /Type /Pages", () => {
  const raw = Buffer.from(
    [
      "%PDF-1.4",
      "1 0 obj << /Type /Catalog /Pages 2 0 R /PageLabels << /Nums [0 << /Type /PageLabel /S /D >>] >> >> endobj",
      "2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >> endobj",
      "3 0 obj << /Type /Page /Parent 2 0 R >> endobj",
      "4 0 obj << /Type /Page/Parent 2 0 R >> endobj",
      "5 0 obj << /Type /PageMode /UseNone >> endobj",
    ].join("\n"),
    "latin1",
  );
  assert.equal(quickPageCount(raw), 2);
});

// =========================================================================
// 8. ocrExtractor.js (vie.traineddata check, cache consistency, pdftoppm -f/-l cap)
// =========================================================================

test("8a ocrExtractor: ocrAvailable & ocrMissingError require vie.traineddata (not just empty dir)", async () => {
  const emptyTessDir = await mkdtemp(path.join(os.tmpdir(), "soide-empty-tess-"));
  const prev = process.env.OCR_TESSDATA_DIR;
  process.env.OCR_TESSDATA_DIR = emptyTessDir;
  try {
    assert.equal(ocrAvailable(), false, "empty tessdata dir without vie.traineddata must NOT be available");
    assert.equal(ocrStatus().available, false);
    await assert.rejects(
      () => ocrPdf(Buffer.from("%PDF-1.4\n%%EOF")),
      (e) => e.code === "OCR_UNAVAILABLE" && /vie\.traineddata/i.test(e.message),
    );
  } finally {
    if (prev === undefined) delete process.env.OCR_TESSDATA_DIR;
    else process.env.OCR_TESSDATA_DIR = prev;
    await rm(emptyTessDir, { recursive: true, force: true }).catch(() => {});
  }
});

test("8b ocrExtractor: OCR cache hit preserves warnings and uses consistent minRatio (default 0.9)", async (t) => {
  if (!ocrAvailable()) return t.skip("OCR tools not installed");
  const fakePdf = Buffer.from(`%PDF-1.4\n% unique-cache-consistency-${crypto.randomUUID()}\n%%EOF`);
  const hash = crypto.createHash("sha256").update(fakePdf).digest("hex");
  const cacheFile = path.join(OCR_CACHE_DIR, `${hash}.json`);
  // 92 readable chars + 8 replacement chars => ratio = 0.92 (passes minRatio 0.9, fails default 0.95!)
  const ratio92Text = "a".repeat(92) + "\uFFFD".repeat(8);
  const customWarning = "OCR không đọc được 1/2 trang (2). Nội dung các trang này KHÔNG có trong kho tri thức.";

  await mkdir(OCR_CACHE_DIR, { recursive: true });
  await writeFile(
    cacheFile,
    JSON.stringify({
      v: 2,
      text: ratio92Text,
      pageCount: 2,
      spans: [{ page: 1, start: 0 }],
      warnings: [
        "Nội dung được nhận dạng bằng OCR (Tesseract) vì PDF không có lớp chữ đọc được. OCR tiếng Việt có dấu có thể sai chính tả ở một số từ — hãy đối chiếu với bản gốc khi trích dẫn.",
        customWarning,
      ],
      ocr: { dpi: 300, pages: 2, emptyPages: [2], readableRatio: 0.92, garbled: false },
    }),
    "utf8",
  );
  try {
    const res = await ocrPdf(fakePdf, { maxPages: 10 });
    assert.equal(res.ocr.cached, true);
    assert.equal(res.ocr.garbled, false, "Cache hit must use minRatio=0.9 (not 0.95), so ratio 0.92 is not garbled");
    assert.ok(
      res.warnings.some((w) => w.includes("OCR không đọc được 1/2 trang")),
      `Cache hit dropped persisted warning: ${JSON.stringify(res.warnings)}`,
    );
  } finally {
    await rm(cacheFile, { force: true }).catch(() => {});
  }
});

test("8c ocrExtractor: empty OCR result (blank PDF) is NOT persisted to cache", async (t) => {
  if (!ocrAvailable()) return t.skip("OCR tools not installed");
  const blankPdf = buildBlankPdf(1, { uniqueTag: `no-cache-empty-${crypto.randomUUID()}` });
  const hash = crypto.createHash("sha256").update(blankPdf).digest("hex");
  const cacheFile = path.join(OCR_CACHE_DIR, `${hash}.json`);
  try {
    const res = await ocrPdf(blankPdf, { maxPages: 5, dpi: 72 });
    assert.equal(res.text, "");
    assert.equal(existsSync(cacheFile), false, "Empty/partial OCR run must NOT be written to cache");
  } finally {
    await rm(cacheFile, { force: true }).catch(() => {});
  }
});

test("8d ocrExtractor: pdftoppm caps rendered pages with -f 1 -l (maxP + 1)", async (t) => {
  if (!ocrAvailable()) return t.skip("OCR tools not installed");
  const pdf6 = buildBlankPdf(6, { uniqueTag: `pdftoppm-cap-${crypto.randomUUID()}` });
  await assert.rejects(
    () => ocrPdf(pdf6, { maxPages: 2, dpi: 72 }),
    (e) => {
      assert.equal(e.code, "TOO_MANY_PAGES");
      // Before fix, pdftoppm renders all 6 pages and message reports "6 trang";
      // With -f 1 -l 3, pdftoppm stops after 3 pages (never renders pages 4..6).
      assert.ok(!e.message.includes("6 trang"), `pdftoppm rendered all 6 pages instead of capping at maxP+1: ${e.message}`);
      return true;
    },
  );
});
