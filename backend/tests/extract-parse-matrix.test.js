// Ma trận kiểm thử thực tế cho PDF & DOCX:
// extractFromBuffer -> parseExamText -> runRules -> aggregate.
import test from "node:test";
import assert from "node:assert";
import { extractFromBuffer } from "../src/modules/extract/extract.js";
import { docxHtmlToText } from "../src/modules/extract/docxExtractor.js";
import { parseExamText } from "../src/modules/parser/parser.js";
import { runRules } from "../src/modules/rules/rules.js";
import { aggregate } from "../src/modules/aggregator/aggregator.js";

// ---------- Fixture builders ----------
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

function zipEntries(files) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of files) {
    const fname = Buffer.from(name, "utf8");
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(10, 4);
    head.writeUInt16LE(0, 6);
    head.writeUInt16LE(0, 8);
    head.writeUInt32LE(0, 10);
    head.writeUInt32LE(crc32(data), 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(fname.length, 26);
    head.writeUInt16LE(0, 28);
    chunks.push(head, fname, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(10, 4); cen.writeUInt16LE(10, 6);
    cen.writeUInt16LE(0, 8); cen.writeUInt16LE(0, 10);
    cen.writeUInt32LE(0, 12);
    cen.writeUInt32LE(crc32(data), 16);
    cen.writeUInt32LE(data.length, 20); cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(fname.length, 28);
    for (let i = 30; i < 42; i++) cen[i] = 0;
    cen.writeUInt32LE(offset, 42);
    central.push(cen, fname);
    offset += head.length + fname.length + data.length;
  }
  const cenStart = offset;
  const cenBuf = Buffer.concat(central);
  chunks.push(cenBuf);
  offset += cenBuf.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cenBuf.length, 12);
  end.writeUInt32LE(cenStart, 16);
  end.writeUInt16LE(0, 20);
  chunks.push(end);
  return Buffer.concat(chunks);
}

const escXml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function buildDocxRawXml(bodyInnerXml) {
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyInnerXml}</w:body></w:document>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
  return zipEntries([
    ["[Content_Types].xml", Buffer.from(contentTypes, "utf8")],
    ["word/document.xml", Buffer.from(docXml, "utf8")],
  ]);
}

function buildDocx(paragraphs) {
  const ps = paragraphs.map((p) => `<w:p><w:r><w:t xml:space="preserve">${escXml(p)}</w:t></w:r></w:p>`).join("");
  return buildDocxRawXml(ps);
}

function buildPdf(lines) {
  const esc = (s) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const ops = lines.map((ln, i) => `BT /F1 12 Tf 72 ${720 - i * 20} Td (${esc(ln)}) Tj ET`).join("\n");
  const objs = [];
  objs[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
  objs[2] = `<< /Type /Pages /Kids [3 0 R] /Count 1 >>`;
  objs[3] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`;
  objs[4] = `<< /Length ${Buffer.byteLength(ops)} >>\nstream\n${ops}\nendstream`;
  objs[5] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`;
  let out = `%PDF-1.4\n`;
  const offsets = [0];
  for (let i = 1; i <= 5; i++) {
    offsets[i] = Buffer.byteLength(out);
    out += `${i} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xrefAt = Buffer.byteLength(out);
  out += `xref\n0 6\n0000000000 65535 f \n`;
  for (let i = 1; i <= 5; i++) out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

// ---------- Nhóm A: Bố cục trắc nghiệm Word & PDF ----------

test("MATRIX-A1 (DOCX): phương án 2 cột (A. ... B. ... / C. ... D. ...)", async () => {
  const buf = buildDocx([
    "Câu 1: Thủ đô của Việt Nam là thành phố nào?",
    "A. TP. Hồ Chí Minh    B. Hà Nội",
    "C. Đà Nẵng            D. Hải Phòng",
    "Đáp án: B",
  ]);
  const ex = await extractFromBuffer(buf, { originalName: "de2cot.docx" });
  const qs = parseExamText(ex.text);
  assert.equal(qs.length, 1);
  assert.equal(qs[0].opt_a, "TP. Hồ Chí Minh");
  assert.equal(qs[0].opt_b, "Hà Nội");
  assert.equal(qs[0].opt_c, "Đà Nẵng");
  assert.equal(qs[0].opt_d, "Hải Phòng");
  assert.equal(qs[0].expected_answer, "B");
});

test("MATRIX-A2 (DOCX): bảng đáp án tổng hợp ở cuối đề (không ghép vào opt_d câu cuối)", async () => {
  const buf = buildDocx([
    "Câu 1: 1 + 1 bằng mấy?",
    "A. 1", "B. 2", "C. 3", "D. 4",
    "Câu 2: 2 + 3 bằng mấy?",
    "A. 4", "B. 5", "C. 6", "D. 7",
    "--- HẾT ---",
    "ĐÁP ÁN:",
    "1. B   2. B",
  ]);
  const ex = await extractFromBuffer(buf, { originalName: "bangda.docx" });
  const qs = parseExamText(ex.text);
  assert.equal(qs.length, 2);
  assert.equal(qs[1].opt_d, "7", `opt_d câu 2 bị dính bảng đáp án: ${qs[1].opt_d}`);
});

test("MATRIX-A3 (DOCX): bảng Word (<w:tbl>) chứa danh sách câu hỏi/đáp án", async () => {
  const tbl = `
    <w:p><w:r><w:t>Câu 1: Đơn vị đo dung lượng nhỏ nhất là gì?</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>A. Bit</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>B. Byte</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>C. Kilobyte</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>D. Megabyte</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:p><w:r><w:t>Đáp án: A</w:t></w:r></w:p>
  `;
  const buf = buildDocxRawXml(tbl);
  const ex = await extractFromBuffer(buf, { originalName: "table.docx" });
  const qs = parseExamText(ex.text);
  assert.equal(qs.length, 1);
  assert.equal(qs[0].opt_a, "Bit");
  assert.equal(qs[0].opt_b, "Byte");
  assert.equal(qs[0].opt_c, "Kilobyte");
  assert.equal(qs[0].opt_d, "Megabyte");
  assert.equal(qs[0].expected_answer, "A");
});

// ---------- Nhóm B: Tự luận & Thực hành ----------

test("MATRIX-B1 (DOCX): đề thực hành Word có mẫu văn bản + danh sách đánh số 1..4 bên trong", async () => {
  const buf = buildDocx([
    "PHẦN I: SOẠN THẢO VĂN BẢN MS WORD (30 điểm)",
    "CÂU 1. Soạn thảo đúng nội dung văn bản ở trang 2 (10 điểm)",
    "CÂU 2. Định dạng văn bản (20 điểm)",
    "- Phần bố cục trang văn bản:",
    "o Khổ giấy A4",
    "o Lề trái: 2,5 cm",
    "GIẤY TRIỆU TẬP",
    "1. Trưởng Điểm thi Nguyễn Văn A 0912345678",
    "2. Phó trưởng Điểm thi Trần Văn B 0987654321",
  ]);
  const ex = await extractFromBuffer(buf, { originalName: "word-thuchanh.docx" });
  const qs = parseExamText(ex.text);
  assert.equal(qs.length, 2, `phải tách đúng 2 câu thực hành, ra ${qs.length}`);
  assert.ok(qs[1].content.includes("  o Khổ giấy A4"));
  assert.ok(qs[1].content.includes("Trưởng Điểm thi"));
  const check = { question_format: "essay", group_kind: "H", has_answer: 0, subject: "Tin học" };
  const f1 = aggregate(qs[0], check, runRules(qs[0], check, qs));
  const f2 = aggregate(qs[1], check, runRules(qs[1], check, qs));
  assert.ok(!f1.some((f) => f.category === "cau_chu"), "Câu 1 tự luận có 'Soạn thảo' không nên báo cau_chu");
  assert.ok(!f2.some((f) => f.category === "cau_dai"), "Câu 2 tự luận thực hành ngắn hơn 1500 ký tự không báo cau_dai");
});

// ---------- Nhóm C: Đề hỗn hợp GDPT 2018 (Trắc nghiệm + Đúng/Sai + Tự luận) ----------

test("MATRIX-C1 (DOCX): đề hỗn hợp có Phần I (A/B/C/D) và Phần II (Đúng/Sai a) b) c) d))", async () => {
  const buf = buildDocx([
    "PHẦN I. Câu trắc nghiệm nhiều phương án lựa chọn.",
    "Câu 1: Thiết bị nào là thiết bị xuất?",
    "A. Bàn phím", "B. Chuột", "C. Màn hình", "D. Máy quét",
    "PHẦN II. Câu trắc nghiệm đúng sai.",
    "Câu 2: Xét các phát biểu về mạng máy tính:",
    "a) Mạng LAN kết nối các máy tính trong phạm vi nhỏ.",
    "b) Giao thức HTTP dùng để truyền tải siêu văn bản.",
    "c) Địa chỉ IPv4 gồm 64 bit.",
    "d) Router dùng để định tuyến gói tin.",
    "--- HẾT ---",
  ]);
  const ex = await extractFromBuffer(buf, { originalName: "honhop.docx" });
  const qs = parseExamText(ex.text);
  assert.equal(qs.length, 2, `phải có đúng 2 câu, không tách a) b) c) d) thành câu riêng`);
  assert.ok(!qs[0].opt_d.includes("PHẦN II"), `opt_d câu 1 không được nuốt tiêu đề PHẦN II: ${qs[0].opt_d}`);
  assert.ok(qs[1].opt_a.includes("Mạng LAN"), `ý a) phải được tách vào opt_a: ${qs[1].opt_a}`);
  assert.ok(!qs[1].opt_d.includes("--- HẾT ---"), `footer --- HẾT --- không được dính vào opt_d: ${qs[1].opt_d}`);
});

// ---------- Nhóm D: PDF đặc thù ----------

test("MATRIX-D1 (PDF): PDF đánh số 1.1, 1.2 + tiêu đề + đáp án dính", async () => {
  const pdf = buildPdf([
    "CAU HOI TRAC NGHIEM",
    "1.1 Information is?",
    "A. Data   B. News   C. Signal   D. Knowledge",
    "1.2 One bit is?",
    "A. 0 or 1   B. 8 bytes   C. 10 digits",
  ]);
  const ex = await extractFromBuffer(pdf, { originalName: "test.pdf" });
  const qs = parseExamText(ex.text);
  assert.equal(qs.length, 2);
  assert.equal(qs[0].opt_d, "Knowledge");
  assert.equal(qs[1].opt_a, "0 or 1");
  assert.equal(qs[1].opt_c, "10 digits");
});

test("MATRIX-D2 (PDF): PDF có header/footer lặp lại (Trang 1/2) không được dính vào opt_d", async () => {
  const pdf = buildPdf([
    "Cau 1: 2 + 2 = ?",
    "A. 3", "B. 4", "C. 5", "D. 6",
    "Trang 1/2",
  ]);
  const ex = await extractFromBuffer(pdf, { originalName: "footer.pdf" });
  const qs = parseExamText(ex.text);
  assert.equal(qs.length, 1);
  assert.equal(qs[0].opt_d, "6", `opt_d bị dính footer: ${qs[0].opt_d}`);
});

test("MATRIX-D3 (PDF): file hành chính thuần túy (danh sách cán bộ) -> khong_phai_cau_hoi", async () => {
  const pdf = buildPdf([
    "DANH SACH CAN BO COI THI",
    "1. Truong Diem thi Ho va Ten Chuc vu Ghi chu Nguyen Van A 0912345678",
    "2. Pho truong Diem thi So TT Ho va Ten Chuc vu Ghi chu Duong Le Minh 012365466",
  ]);
  const ex = await extractFromBuffer(pdf, { originalName: "danhsach.pdf" });
  const qs = parseExamText(ex.text);
  const check = { question_format: "essay", group_kind: "H", has_answer: 0, subject: "Tin học" };
  for (const q of qs) {
    const f = aggregate(q, check, runRules(q, check, qs));
    assert.ok(!f.some((x) => x.category === "cau_chu"), `không được báo cau_chu: ${JSON.stringify(f)}`);
  }
});

test("MATRIX-A4 (DOCX): trích xuất Word AutoNumbering (<ol><li>) thành A/B/C/D và nhận diện đáp án tô đậm (<strong>)", () => {
  const html = `
    <p><strong>Câu 1:</strong> Đâu là hệ điều hành mã nguồn mở?</p>
    <ol>
      <li>Windows 11</li>
      <li>macOS</li>
      <li><strong>Linux</strong></li>
      <li>MS-DOS</li>
    </ol>
  `;
  const text = docxHtmlToText(html);
  const qs = parseExamText(text);
  assert.equal(qs.length, 1);
  assert.equal(qs[0].opt_a, "Windows 11");
  assert.equal(qs[0].opt_c, "Linux");
  assert.equal(qs[0].expected_answer, "C");
});
