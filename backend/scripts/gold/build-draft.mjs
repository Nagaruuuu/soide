// Sinh BẢN NHÁP gold-set từ chính sách đã nạp, để GV duyệt lại.
//
// VÌ SAO CẦN GOLD-SET:
// Hiện mọi con số về RAG đều là "hệ thống trả về gì", chưa có gì chứng minh
// "hệ thống trả về ĐÚNG không". Không có gold-set thì không calibrate được ngưỡng
// minScore/minTopScore — chỉ có đoán.
//
// HAI LOẠI CÂU HỎI, và loại thứ hai quan trọng hơn nhiều:
//   kind:"in_domain"  — câu hỏi CÓ câu trả lời trong sách. Đo recall: tìm được đoạn đúng.
//   kind:"out_domain" — câu hỏi KHÔNG có trong sách (vd: hỏi Toán/Lịch sử cho sách
//     Tin học). Đo FALSE POSITIVE: hệ thống có dám bịa trích dẫn không?
//     Đây là lời hứa cốt lõi của sản phẩm: thà không có trích dẫn còn hơn bịa.
//   Việc này NÓI THẲNG trong prompt để không sinh câu hỏi dễ quá (hỏi y nguyên đoạn).
//
// Bản nháp do MÁY sinh -> phải được GV duyệt (đổi `reviewed: true`) trước khi
// dùng làm chuẩn đo. Không giả vờ đây là gold-set chuẩn.
//
// Chạy: node scripts/gold/build-draft.mjs [số câu mỗi loại]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "dotenv/config";
import { initDb, db } from "../../src/db/db.js";
import { createProvider } from "../../src/modules/aiReview/provider.js";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const N_IN = Number(process.argv[2] || 40);
const N_OUT = Number(process.argv[3] || 20);

initDb();
const provider = createProvider();

// ---- 1. Chọn chunk trải đều qua các bài ----
const chapters = db
  .prepare("SELECT DISTINCT chapter FROM chunks WHERE chapter IS NOT NULL AND chapter <> '' ORDER BY chapter")
  .all();
if (!chapters.length) {
  console.error("Chưa nạp sách nào có chương. Hãy nạp tài liệu trước.");
  process.exit(1);
}
const picked = [];
const perChapter = Math.max(1, Math.floor(N_IN / chapters.length));
for (const c of chapters) {
  const rows = db
    .prepare("SELECT id, chapter, page, content FROM chunks WHERE chapter=? ORDER BY ord")
    .all(c.chapter);
  // lấy đều các khoảng trong bài, tránh chỉ dính mỗi chunk đầu
  const step = Math.max(1, Math.floor(rows.length / (perChapter + 1)));
  for (let i = step; i < rows.length && picked.filter((p) => p.chapter === c.chapter).length < perChapter; i += step) {
    picked.push(rows[i]);
  }
}
console.log(`Chọn ${picked.length} đoạn từ ${chapters.length} bài.`);

// ---- 2. Hỏi AI sinh câu hỏi ----
const SYSTEM = [
  "Bạn là chuyên gia ra đề kiểm tra môn Tin học lớp 10 Việt Nam.",
  "Nhiệm vụ: dựng 1 câu hỏi trắc nghiệm CHỈ dựa trên đoạn văn bản được đưa.",
  "Câu hỏi phải tự đủ nghĩa: KHÔNG được nhắc 'theo đoạn trên', 'trong bài học này'.",
  "Sai lầm thường gặp phải tránh: hỏi lại nguyên văn một câu trong đoạn, hoặc hỏi thứ không có trong đoạn.",
  "Trả về DUY NHẤT JSON, không thêm chữ nào khác.",
].join("\n");

async function genQuestion(chunk) {
  const user = [
    `Đoạn văn bản (${chunk.chapter}, tr.${chunk.page}):`,
    '"""',
    String(chunk.content).slice(0, 1400),
    '"""',
    "",
    "Viết 1 câu trắc nghiệm có 4 lựa chọn A/B/C/D, đúng đúng 1 đáp án, về nội dung CÓ trong đoạn.",
    'JSON: {"question":"...","A":"...","B":"...","C":"...","D":"...","answer":"A","explanation":"..."}',
    'Câu hỏi phải ở mức THÔNG HIỂU/VẬN DỤNG, không hỏi điều in thẳng trong đoạn.',
  ].join("\n");

  const out = await provider.completeJSON({ system: SYSTEM, user, maxTokens: 700 });
  let obj;
  try {
    obj = JSON.parse(out.text);
  } catch {
    return null;
  }
  if (!obj?.question || !obj?.A || !obj?.B || !obj?.C || !obj?.D) return null;
  const answer = String(obj.answer || "").trim().toUpperCase();
  if (!["A", "B", "C", "D"].includes(answer)) return null;
  // câu hỏi và đáp án phải khác nhau, không được trùng lặp 3 lần
  const opts = [obj.A, obj.B, obj.C, obj.D].map((s) => String(s).trim());
  if (new Set(opts).size !== 4) return null;
  return {
    kind: "in_domain",
    question: String(obj.question).trim(),
    opt_a: String(obj.A).trim(),
    opt_b: String(obj.B).trim(),
    opt_c: String(obj.C).trim(),
    opt_d: String(obj.D).trim(),
    expected_answer: answer,
    explanation: String(obj.explanation || "").trim(),
    // ĐÁNH TRÁNG = đoạn văn bản mà câu hỏi này được sinh ra từ.
    // Đây là "đáp án" của bài toán truy vấn, không phải đáp án của câu hỏi.
    gold: { chunk_id: chunk.id, chapter: chunk.chapter, page: chunk.page },
    reviewed: false,
    source: "machine_draft",
  };
}

// Câu ngoài miền: viết TAY, không sinh từ sách. Hỏi về Tin học nhưng nội dung
// nằm ngoài SGK (toán, lịch sử, đời sống) -> hệ thống PHẢI trả lời "không có nguồn".
const OUT_DOMAIN = [
  ["Tính 12 x 12 + 5 chia hết cho bao nhiêu?", "A. 149", "B. 153", "C. 150", "D. 144"],
  ["Năm Việt Nam thành lập năm nào?", "A. 1945", "B. 1975", "C. 1946", "D. 1900"],
  ["Đơn vị đo diện trở trong hệ SI là gì?", "A. Joule", "B. Watt", "C. Ampere", "D. Kelvin"],
  ["Công thức nguyên tử của nước là gì?", "A. H2O", "B. CO2", "C. O2", "D. NaCl"],
  ["Ai là người sáng tác bản chữ Hán đầu tiên?", "A. Ngô Sĩ Liên", "B. Chu Văn An", "C. Lê Văn Hưu", "D. Trần Hưng Đạo"],
  ["Quy mô dân số Việt Nam năm 2023 xấp xỉ bao nhiêu?", "A. 49 triệu", "B. 98 triệu", "C. 120 triệu", "D. 86 triệu"],
  ["GDP là viết tắt của chỉ số nào?", "A. Tổng sản phẩm nội địa", "B. Tổng thu nhập quốc gia", "C. Giá trị thị trường", "D. Tỷ giá hối đổi"],
  ["Trong âm nhạc, nốt D là nốt gì?", "A. Rê", "B. Mi", "C. Sol", "D. La"],
  ["Thủ tướng đầu tiên của Việt Nam là ai?", "A. Hồ Chí Minh", "B. Phạm Văn Đồng", "C. Võ Nguyên Giáp", "D. Lê Duẩn"],
  ["Một năm có bao nhiêu ngày?", "A. 364", "B. 365", "C. 366", "D. 360"],
];

const items = [];
let failed = 0;
for (const c of picked) {
  try {
    const q = await genQuestion(c);
    if (q) items.push(q);
    else failed++;
  } catch (e) {
    console.error(`  lỗi sinh câu (${c.chapter}): ${e.message}`);
    failed++;
  }
  if (items.length % 10 === 0) process.stdout.write(`  ...${items.length}/${N_IN}\r`);
}
console.log(`\nSinh ${items.length} câu in-domain (lỗi ${failed}).`);

for (const [question, a, b, c, d] of OUT_DOMAIN) {
  items.push({
    kind: "out_domain",
    question,
    opt_a: a, opt_b: b, opt_c: c, opt_d: d,
    expected_answer: "", explanation: "",
    gold: null,
    reviewed: false,
    source: "handwritten_out_of_domain",
  });
}
console.log(`Thêm ${OUT_DOMAIN.length} câu ngoài miền (viết tay, KHÔNG có trong sách).`);

const out = path.join(DIR, "gold-draft.json");
fs.writeFileSync(
  out,
  JSON.stringify(
    {
      note: "BẢN NHÁP do máy sinh. GV phải duyệt (đổi reviewed:true) trước khi dùng làm chuẩn đo.",
      book: db.prepare("SELECT title, subject, grade, book_series FROM textbooks LIMIT 1").get(),
      created_at: new Date().toISOString(),
      items,
    },
    null,
    1,
  ),
  "utf8",
);
console.log(`\nĐã ghi ${out}`);
console.log("BƯỚC TIẾP: mở file, đọc lại câu hỏi, sửa câu sai, đổi reviewed:true.");