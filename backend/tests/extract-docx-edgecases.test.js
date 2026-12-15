import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { docxHtmlToText, extractDocx } from "../src/modules/extract/docxExtractor.js";
import { ommlToText, extractDocxWithOmml } from "../src/modules/extract/docxOmml.js";
import { extractMathTypeFromOle } from "../src/modules/extract/mathtypeMtef.js";

test("docxHtmlToText: duplicate option A ('A. Đúng') on Q2 does not inherit Q1's underlined answer", () => {
  const html = [
    "<p>Câu 1: 1+1=2?</p>",
    "<p>A. Đúng</p>",
    "<p><u>B. Sai</u></p>",
    "<p>C. Tùy</p>",
    "<p>D. Không rõ</p>",
    "<p>Câu 2: 2+2=5?</p>",
    "<p>A. Đúng</p>",
    "<p>B. Sai</p>",
    "<p>C. Tùy</p>",
    "<p>D. Không rõ</p>",
  ].join("");
  const txt = docxHtmlToText(html);
  const parts = txt.split("Câu 2:");
  assert.equal(parts.length, 2);
  assert.match(parts[0], /Đáp án:\s*B/);
  assert.ok(!/Đáp án:\s*B/.test(parts[1]), `Q2 wrongly inherited Q1's answer:\n${txt}`);
});

test("ommlToText: handles self-closing <m:chr m:val='∑'/> inside <m:nary> without breaking findClosingTag", () => {
  const xml = '<m:oMath><m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr><m:sub><m:r><m:t>i=1</m:t></m:r></m:sub><m:sup><m:r><m:t>n</m:t></m:r></m:sup><m:e><m:r><m:t>x_i</m:t></m:r></m:e></m:nary><m:r><m:t>=10</m:t></m:r></m:oMath>';
  const txt = ommlToText(xml);
  assert.ok(txt.includes("=10"), `ommlToText dropped trailing text after <m:nary>: ${txt}`);
});

test("extractDocx: decorative <w:drawing> logo does not discard <ol> A/B/C/D options and underlined answer", async () => {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>');
  zip.file("_rels/.rels", '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file("word/_rels/document.xml.rels", '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo.png"/><Relationship Id="rNum1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>');
  zip.file("word/media/logo.png", Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  zip.file("word/numbering.xml", '<?xml version="1.0" encoding="UTF-8"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="upperLetter"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>');
  zip.file("word/document.xml", [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">',
    "<w:body>",
    "<w:p><w:r><w:drawing><a:blip r:embed=\"rImg1\"/></w:drawing></w:r><w:r><w:t>Câu 1: Thủ đô Việt Nam?</w:t></w:r></w:p>",
    '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t>Hà Nội</w:t></w:r></w:p>',
    '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Huế</w:t></w:r></w:p>',
    '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Đà Nẵng</w:t></w:r></w:p>',
    '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>TP.HCM</w:t></w:r></w:p>',
    "</w:body></w:document>",
  ].join(""));
  const buf = await zip.generateAsync({ type: "nodebuffer" });
  const out = await extractDocx(buf, { allowOcr: false });
  assert.match(out.text, /A\.\s+Hà Nội/);
  assert.match(out.text, /Đáp án:\s*A/);
});

test("extractMathTypeFromOle: cyclic DIFAT chain terminates safely without OOM/hang", () => {
  // Minimal 1024-byte OLE2 buffer (2 sectors of 512 bytes) with DIFAT cycle pointing to sector 0
  const buf = Buffer.alloc(1024, 0xff);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(buf, 0);
  buf.writeUInt16LE(9, 30); // sectorSize = 512 (2^9)
  buf.writeUInt32LE(5000000, 44); // huge numFatSectors
  buf.writeUInt32LE(0, 68); // firstDifatSector = 0
  buf.writeUInt32LE(5000000, 72); // huge numDifatSectors
  // Sector 0 at offset 512: next DIFAT points back to sector 0!
  buf.writeUInt32LE(0, 512 + 508);
  const res = extractMathTypeFromOle(buf);
  assert.equal(res, "");
});

test("extractDocxWithOmml: strips <mc:Fallback> inside <mc:AlternateContent> to avoid duplicate shapes", async () => {
  const zip = new JSZip();
  zip.file("word/document.xml", [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">',
    "<w:body><w:p>",
    "<mc:AlternateContent><mc:Choice><w:r><m:oMath><m:r><m:t>x+1</m:t></m:r></m:oMath></w:r></mc:Choice><mc:Fallback><w:r><w:pict><w:t>x+1</w:t></w:pict></w:r></mc:Fallback></mc:AlternateContent>",
    "</w:p></w:body></w:document>",
  ].join(""));
  const buf = await zip.generateAsync({ type: "nodebuffer" });
  const out = await extractDocxWithOmml(buf);
  assert.equal(out.stats.unresolvedObjects, 0);
});
