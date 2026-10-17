// Chương trình môn học (mục lục SGK) — dùng để KIỂM TRA ĐỘ PHỦ đề thi, KHÔNG phải RAG.
//
// VÌ SAO có module này:
// - RAG cần TOÀN VĂN sách, mà SGK là tài liệu có bản quyền (không nạp để bán).
// - Nhưng MỤC LỤC (tên chủ đề + tên bài) là thông tin danh mục, không phải nội dung tác phẩm,
//   dùng để đối chiếu chương trình thì không vướng bản quyền.
// - Nó bắt được một lỗi GV hay mắc: soạn câu hỏi về nội dung CHƯA DẠY hoặc ngoài chương trình.
//
// GIỚI HẠN ĐÃ BIẾT (không được hứa quá):
// - CHỈ phát hiện khi câu hỏi nhắc tường minh "Bài 35" / "Chủ đề 7" vượt quá chương trình.
// - KHÔNG tự phân loại câu vào bài nào (khóa từ với 34 bài là bằng chứng rất yếu, dễ báo oàn).
//   Muốn có phân bổ theo chủ đề thì phải đo độ tin cậy trên gold-set trước, không đoán.
import { db } from "../../db/db.js";

// Mục lục SGK Tin học 10 (bộ dùng thực tế năm 2026, 6 chủ đề / 34 bài).
// Nguồn: mục lục công khai. Nếu trường bạn dùng bộ khác, sửa ở đây hoặc nạp lại qua API.
const TIN_HOC_10 = [
  [1, "Máy tính và xã hội tri thức", [
    [1, "Thông tin và xử lí thông tin"],
    [2, "Vai trò của thiết bị thông minh và tin học đối với xã hội"],
    [3, "Một số kiểu dữ liệu và dữ liệu văn bản"],
    [4, "Hệ nhị phân và dữ liệu số nguyên"],
    [5, "Dữ liệu lôgic"],
    [6, "Dữ liệu âm thanh và hình ảnh"],
    [7, "Thực hành sử dụng thiết bị số thông dụng"],
  ]],
  [2, "Mạng máy tính và Internet", [
    [8, "Mạng máy tính trong cuộc sống hiện đại"],
    [9, "An toàn trên không gian mạng"],
    [10, "Thực hành khai thác tài nguyên trên Internet"],
  ]],
  [3, "Đạo đức, pháp luật và văn hóa trong môi trường số", [
    [11, "Ứng xử trên môi trường số"],
  ]],
  [4, "Ứng dụng tin học", [
    [12, "Phần mềm thiết kế đồ họa"],
    [13, "Bổ sung các đối tượng đồ họa"],
    [14, "Làm việc với đối tượng đường và văn bản"],
    [15, "Hoàn thiện hình ảnh đồ họa"],
  ]],
  [5, "Giải quyết vấn đề với sự trợ giúp của máy tính", [
    [16, "Ngôn ngữ lập trình bậc cao và Python"],
    [17, "Biến và lệnh gán"],
    [18, "Các lệnh vào ra đơn giản"],
    [19, "Câu lệnh rẽ nhánh IF"],
    [20, "Câu lệnh lặp FOR"],
    [21, "Câu lệnh lặp WHILE"],
    [22, "Kiểu dữ liệu danh sách"],
    [23, "Một số lệnh làm việc với dữ liệu danh sách"],
    [24, "Xâu kí tự"],
    [25, "Một số lệnh làm việc với xâu kí tự"],
    [26, "Hàm trong Python"],
    [27, "Tham số của hàm"],
    [28, "Phạm vi của biến"],
    [29, "Nhận biết lỗi chương trình"],
    [30, "Kiểm thử và gỡ lỗi chương trình"],
    [31, "Thực hành viết chương trình đơn giản"],
    [32, "Ôn tập lập trình Python"],
  ]],
  [6, "Hướng nghiệp với Tin học", [
    [33, "Nghề thiết kế đồ họa máy tính"],
    [34, "Nghề phát triển phần mềm"],
  ]],
];

const SEEDS = [{
  subject: "Tin học", grade: "10", book_series: null, chapters: TIN_HOC_10,
}];

// Nhập mục lục 1 lần; chạy lại không nhân bản.
export function seedSyllabus() {
  const now = new Date().toISOString();
  const exists = db.prepare("SELECT 1 FROM syllabus WHERE subject=? AND grade=? LIMIT 1").get("Tin học", "10");
  if (exists) return { seeded: 0, skipped: true };
  const ins = db.prepare(
    "INSERT INTO syllabus(id,subject,grade,book_series,chapter_no,chapter_title,lesson_no,lesson_title,created_at) VALUES(?,?,?,?,?,?,?,?,?)"
  );
  let n = 0;
  db.exec("BEGIN");
  try {
    for (const s of SEEDS) {
      for (const [cno, ctitle] of s.chapters) {
        for (const [lno, ltitle] of s.chapters.find(([n]) => n === cno)[2]) {
          ins.run(`${s.subject}-${s.grade}-${cno}-${lno}`, s.subject, s.grade, s.book_series, cno, ctitle, lno, ltitle, now);
          n++;
        }
      }
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return { seeded: n, skipped: false };
}

const cache = new Map();
let seeded = false;

// Tự nạp 1 lần lần đầu dùng. Lazy để tránh phụ thuộc vòng giữa db.js và syllabus.js
// (db.js không import file này; đổi chiều lại để không vòng).
function ensureSeeded() {
  if (seeded) return;
  seeded = true;
  try {
    seedSyllabus();
  } catch (e) {
    console.error("[syllabus] nạp mục lục lỗi (không chặn kiểm tra đề):", e?.message || e);
  }
}

function key(subject, grade) { return `${String(subject || "").trim()}|${String(grade || "").trim()}`; }

// Đọc 1 lần rồi cache trong bộ nhớ (rules chạy cho từng câu, không query DB mỗi câu).
export function syllabusFor(subject, grade) {
  if (!subject || !grade) return null;
  ensureSeeded();
  const k = key(subject, grade);
  if (cache.has(k)) return cache.get(k);
  const rows = db.prepare(
    "SELECT chapter_no, chapter_title, lesson_no, lesson_title FROM syllabus WHERE subject=? AND grade=? ORDER BY chapter_no, lesson_no"
  ).all(String(subject).trim(), String(grade).trim());
  const info = rows.length
    ? {
        subjects: rows,
        maxChapter: Math.max(...rows.map((r) => r.chapter_no)),
        maxLesson: Math.max(...rows.map((r) => r.lesson_no)),
      }
    : null;
  cache.set(k, info);
  return info;
}

export function clearSyllabusCache() { cache.clear(); }