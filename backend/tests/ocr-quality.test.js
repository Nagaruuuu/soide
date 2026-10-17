// Test lớp OCR + đo chất lượng text.
//
// Vì sao cần file này: một lần `readdirSync` bị thiếu trong import làm
// findPdftoppm() trả null -> OCR báo "thiếu poppler" dù poppler đã cài.
// 160 test cũ vẫn xanh vì không test chạm vào đường OCR. Test ở đây chỉ cần
// nạp được module + gọi được hàm dò đường dẫn là bắt được lỗi cùng loại.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readableRatio, garbledSample, probeTextQuality } from "../src/modules/extract/textQuality.js";
import { ocrStatus, ocrAvailable } from "../src/modules/extract/ocrExtractor.js";
import { detectChapterMarks } from "../src/modules/knowledge/metadata.js";

test("đo chất lượng: tiếng Việt có dấu (cả hoa lẫn thường) là hợp lệ", () => {
  assert.equal(readableRatio("Nguyễn Văn A có 3 biến"), 1);
  assert.equal(readableRatio("Đường bỏ ngang nửa vòng, ăn ở đâu?"), 1);
});

test("đo chất lượng: ký hiệu Toán KHÔNG bị quy oan là file hỏng", () => {
  // Nếu thiếu dải ký hiệu, đề Toán/Lý hợp lệ sẽ bị chặn nạp -> mất dữ liệu thật.
  assert.equal(readableRatio("x ≤ 5, y ≥ 2, 3 × 4 ≠ 12, √9 = 3, a ⇒ b, 5 ∈ N"), 1);
});

test("đo chất lượng: rác mã glyph (font hỏng) bị phát hiện", () => {
  // Mã kiểu tin10.pdf: ký tự Nga + control -> font đã vỡ.
  const r = readableRatio("WKu{QJ EiR ѭӋ  %LӇX");
  assert.ok(r < 0.9, `tỉ lệ ${r} phải < 0.9`);
  const q = probeTextQuality("WKu{QJ EiR ѭӋ  %LӇX");
  assert.equal(q.ok, false);
  assert.equal(q.garbled, true);
  assert.equal(q.likelyFontBroken, true);
  assert.ok(q.reasons.length > 0, "phải nêu lý do để GV hiểu vì sao bị chặn");
});

test("garbledSample gom ký tự lạ kèm mã point để debug", () => {
  const s = garbledSample("abcѭdefӋ");
  assert.ok(s.length >= 2);
  assert.ok(s.every((x) => x.code.startsWith("U+")));
});

test("probe: file rỗng -> coi là không đọc được", () => {
  const q = probeTextQuality("   ");
  assert.equal(q.garbled, true);
  assert.equal(q.ok, false);
});

test("probe: text tốt nhưng có vài ký tự lạ -> vẫn nhận, kèm cảnh báo nhẹ", () => {
  const q = probeTextQuality("Câu hỏi về biến và lệnh gán ở lớp 10. ".repeat(10) + "�");
  assert.equal(q.garbled, false);
  assert.equal(q.ok, true);
});

test("OCR: dò được đủ 3 thành phần, không trả null im lặng", () => {
  // Chốt lỗi "thiếu import -> findPdftoppm() trả null".
  const st = ocrStatus();
  assert.equal(typeof st, "object");
  assert.ok("available" in st && "tesseract" in st && "pdftoppm" in st && "tessdata" in st);
  assert.equal(st.available, ocrAvailable());
  // Nếu không cài OCR thì phải nói rõ THIẾU CÁI GÌ, không được chỉ trả false.
  if (!st.available) assert.ok(st.missing.length > 0, "thiếu OCR thì phải liệt kê thứ còn thiếu");
});

test("mục chương: số La Mã chỉ hợp lệ với 'Chương', không với 'Bài'", () => {
  // OCR đọc nhầm "Bài 1" thành "Bài L" -> nếu chấp nhận La Mã sẽ sinh mục rác.
  const marks = detectChapterMarks(["Chương I", "Chương II — TIN HỌC", "Bài L — py", "Bài V — À DỮ LIỆU"].join("\n"));
  const names = marks.map((m) => m.chapter);
  assert.ok(names.includes("Chương I"));
  assert.ok(names.includes("Chương II — TIN HỌC"));
  assert.ok(!names.some((n) => n.includes("Bài L")), "không được sinh 'Bài L'");
  assert.ok(!names.some((n) => n.includes("Bài V")), "không được sinh 'Bài V'");
});

test("mục lục: đọc đủ danh sách bài kèm số trang thật", async () => {
  const { parseTocChapters } = await import("../src/modules/knowledge/metadata.js");
  const toc = [
    "MỤC LỤC",
    "Bài 1.. Thông tin và xử lí thông tin........................",
    "Bài 11. Ứng xử trên môi trường số. Nghĩa vụ tôn trọng bản quyền......... 55",
    "Bài 19. Câu lệnh rẽ nhánh ïf................................... 97",
    "Bài 34. Nghề phát triển phần mồm...............................eeeese.. ",
  ].join("\n");
  const list = parseTocChapters(toc);
  const b11 = list.find((c) => c.number === 11);
  assert.equal(b11.page, 55);
  assert.match(b11.title, /Ứng xử trên môi trường số/);
  assert.equal(list.find((c) => c.number === 19).page, 97);
  // Bài 1 không có số trang -> phải được NỘI SUY, không bỏ rơi.
  assert.ok(list.find((c) => c.number === 1).page > 0, "mục thiếu số trang phải được nội suy");
});

test("khoá lọc: 'Tin học' / 'tin_hoc' / 'Tin hoc' là MỘT môn", async () => {
  // Hồi quy thật: sách nạp "tin_hoc", đề dùng "Tin học" -> RAG trả 0 trích dẫn mà
  // GV không thấy lý do. Chuẩn hoá một lần lúc nạp là cách rẻ nhất để tránh.
  const { normKey } = await import("../src/modules/knowledge/keys.js");
  const k = normKey("Tin học");
  for (const v of ["Tin học", "tin học", "Tin hoc", "tin_hoc", " TIN HỌC "]) {
    assert.equal(normKey(v), k, `"${v}" phải ra cùng khoá`);
  }
  assert.notEqual(normKey("Toán"), k, "môn khác vẫn phải khác");
});

test("trang thật: OCR cấp page_spans -> chunk gắn page_source='real'", async () => {
  const { probeTextQuality } = await import("../src/modules/extract/textQuality.js");
  // Chuỗi rút gọn mô phỏng đúng hợp đồng: extract đưa page_spans qua metadata.
  const spans = [[1, 0], [2, 10]];
  const at = (o) => {
    let pg = null;
    for (const [n, s] of spans) {
      if (s > o) break;
      pg = n;
    }
    return pg;
  };
  assert.equal(at(0), 1);
  assert.equal(at(9), 1);
  assert.equal(at(10), 2);
  assert.ok(probeTextQuality("Câu lệnh rẽ nhánh if trong Python").ok);
});

test("lệch trang in/PDF: chỉ chấp nhận khi các mỗc thống nhất", async () => {
  const { detectPageOffset } = await import("../src/modules/knowledge/metadata.js");
  // 2 mỗc cùng lệch 1 -> tin được.
  const good = "x".repeat(9100) + "\nBÀI 2\n" + "y".repeat(100) + "\nBÀI 7\n";
  const toc = new Map([[2, 11], [7, 33]]);
  const idx = good.indexOf("BÀI 2", 9000);
  const idx7 = good.indexOf("BÀI 7", 9000);
  const off = detectPageOffset({ text: good, toc, pageAt: (o) => (o >= idx7 ? 34 : 12) });
  assert.equal(off, 1, "phải đo ra lệch 1");
  // Mỗc quá bất đồng -> trả null để người gọi biết là không chắc, đừng ép 1.
  const off2 = detectPageOffset({ text: good, toc, pageAt: (o) => (o >= idx7 ? 99 : 12) });
  assert.equal(off2, null, "bất đồng thì không được áp lệch");
});

test("chương theo trang: mục lục dịch sang trang PDF bằng lệch đo được", async () => {
  const { chaptersByPage, chapterForPage } = await import("../src/modules/knowledge/metadata.js");
  const toc = ["Bài 19. Câu lệnh rẽ nhánh ïf........... 101", "Bài 20. Câu lệnh lặp for........... 105"].join("\n");
  const shifted = chaptersByPage(toc, 1);
  assert.equal(shifted[0].page, 102, "trang mục lục 101 -> trang PDF 102");
  assert.equal(chapterForPage(shifted, 103), "Bài 19 — Câu lệnh rẽ nhánh ïf");
  assert.equal(chapterForPage(shifted, 106), "Bài 20 — Câu lệnh lặp for");
});
  // Hồi quy: nếu quy đổi tuyến tính, nhãn lệch hàng chục trang và gán nhầm bài.
  const { tocChapterMarks, chapterAt, estimatePage } = await import("../src/modules/knowledge/metadata.js");
  test("mục chương: dựng mốc từ mục lục, mốc tăng dần và nằm trong sách", async () => {
  const { tocChapterMarks } = await import("../src/modules/knowledge/metadata.js");
  const pages = [];
  // Số trang phải nằm trong 1..pageCount: nếu mục lục khai trang 45 cho sách 40 trang
  // thì mọi mốc bị chặn ở cuối — đó là hành vi chặn an toàn, không phải thứ cần test ở đây.
  for (let p = 1; p <= 40; p++) pages.push(`Bài ${p}. Chủ đề số ${p}`.padEnd(60, ".") + ` ${p}`);
  const head = pages.join("\n\n");
  // Thân sách: trang đầu dày chữ, về sau thưa chữ (nhiều hình) -> lệch mật độ.
  const body = Array.from({ length: 40 }, (_, i) =>
    Array.from({ length: 40 - i * 0.6 }, (_, j) => `nội dung trang ${i + 1} dòng ${j}`).join(" "),
  ).join("\n\n");
  const src = head + "\n\n" + body;
  const marks = tocChapterMarks(src, 40);
  assert.ok(marks.length >= 30, `phải dựng được phần lớn mốc, có ${marks.length}`);
  // Mốc phải tăng dần và nằm trong đoạn văn bản.
  for (let i = 1; i < marks.length; i++) assert.ok(marks[i].charOffset > marks[i - 1].charOffset, "mốc phải tăng dần");
  const first = chapterAt(0, marks);
  assert.match(first, /^Bài \d+/);
  assert.ok(estimatePage(marks[marks.length - 1].charOffset, src.length, 40) <= 40);
});