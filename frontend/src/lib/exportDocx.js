// Xuất biên bản thẩm định ra .docx THẬT (Office Open XML) bằng thư viện `docx`.
// Trước đây file .doc chỉ là HTML đổi đuôi: Word mở được nhưng bị cảnh báo định
// dạng, không sửa được bảng/biểu mẫu chuẩn. Module này chỉ được nạp động khi
// người dùng bấm xuất nên không làm phình bundle chính.
import {
  AlignmentType, BorderStyle, Document, Packer, Paragraph, ShadingType,
  Table, TableCell, TableRow, TextRun, VerticalAlign, WidthType,
} from "docx";
import { isAffirmativeFinding } from "./reportFindings.js";

const FONT = "Times New Roman";
const HALF_POINT = (pt) => Math.round(pt * 2);

// Strip characters disallowed by XML 1.0 so Word never reports a corrupted .docx
function stripXmlCtrl(value) {
  return String(value ?? "").replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, "");
}

function run(text, { bold = false, italics = false, size = 13, color = "000000" } = {}) {
  return new TextRun({ text: stripXmlCtrl(text), bold, italics, size: HALF_POINT(size), font: FONT, color });
}

function p(content, { align = AlignmentType.LEFT, bold = false, italics = false, size = 13, after = 120, color = "000000", children = null } = {}) {
  const resolvedChildren = children || (Array.isArray(content) ? content : [run(content, { bold, italics, size, color })]);
  return new Paragraph({
    alignment: align,
    spacing: { after, line: 276 },
    children: resolvedChildren,
  });
}

const noBorder = {
  top: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
  bottom: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
  left: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
  right: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
};

const thinBorder = {
  top: { style: BorderStyle.SINGLE, size: 4, color: "000000" },
  bottom: { style: BorderStyle.SINGLE, size: 4, color: "000000" },
  left: { style: BorderStyle.SINGLE, size: 4, color: "000000" },
  right: { style: BorderStyle.SINGLE, size: 4, color: "000000" },
  insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: "000000" },
  insideVertical: { style: BorderStyle.SINGLE, size: 4, color: "000000" },
};

function cell(content, { widthPct = 100, bold = false, align = AlignmentType.LEFT, shade = null, borders = thinBorder, columnSpan = null } = {}) {
  return new TableCell({
    width: { size: widthPct, type: WidthType.PERCENTAGE },
    ...(columnSpan ? { columnSpan } : {}),
    borders,
    verticalAlign: VerticalAlign.TOP,
    shading: shade ? { type: ShadingType.CLEAR, fill: shade, color: "auto" } : undefined,
    margins: { top: 60, bottom: 60, left: 100, right: 100 },
    children: Array.isArray(content)
      ? content
      : [new Paragraph({
        alignment: align,
        spacing: { after: 0, line: 264 },
        children: [new TextRun({ text: stripXmlCtrl(content), bold, size: HALF_POINT(12), font: FONT })],
      })],
  });
}

function table(rows, { widthPct = 100 } = {}) {
  return new Table({
    width: { size: widthPct, type: WidthType.PERCENTAGE },
    rows,
  });
}

function cognitiveLabel(level) {
  const key = String(level ?? "").trim().toLowerCase();
  if (!key) return "-";
  if (key === "van_dung_cao" || key === "vận dụng cao") return "Vận dụng cao";
  if (key === "van_dung" || key === "vận dụng") return "Vận dụng";
  if (key === "hieu" || key === "hiểu" || key === "thông hiểu") return "Thông hiểu";
  if (key === "nhan_biet" || key === "biết" || key === "nhận biết") return "Nhận biết";
  return String(level);
}

function severityTitle(f) {
  if (f.title) return f.title;
  if (!f.severity) return "Ghi nhận";
  if (["blocker", "error"].includes(f.severity)) return "Đáp án có thể sai";
  return "Câu hỏi mở hơn";
}

export async function buildReportDocx(data) {
  const c = data?.check || {};
  const s = data?.summary || {};
  const qs = s.question_stats || {};
  const findings = (data?.findings || []).filter((f) => !isAffirmativeFinding(f));
  const citations = data?.citations || [];
  const totalQuestions = qs.total ?? s.total_questions ?? 0;
  const reviewCount = qs.warnings ?? s.severity_counts?.review ?? s.review_count ?? s.pending ?? 0;
  const blockerCount = qs.errors ?? s.severity_counts?.blocker ?? s.blocker_count ?? s.confirmed ?? 0;
  // Align with E_Report.jsx: hint-only questions count in "Chưa phát hiện lỗi" so KPI rows sum to totalQuestions
  const okCount = s.question_stats
    ? Math.max(0, totalQuestions - blockerCount - reviewCount)
    : (s.ok_questions ?? Math.max(0, totalQuestions - blockerCount - reviewCount));
  const now = new Date();
  const bookTitles = [...new Set(citations.map((x) => x.title).filter(Boolean))].join(" / ") || "Chưa nạp tài liệu đối chiếu";

  const header = table([
    new TableRow({
      children: [
        cell(
          [
            p("SỞ GIÁO DỤC VÀ ĐÀO TẠO", { align: AlignmentType.CENTER, size: 11.5, after: 40 }),
            p("TRƯỜNG THPT ....................", { align: AlignmentType.CENTER, size: 11.5, bold: true, after: 40 }),
            p("TỔ CHUYÊN MÔN: ....................", { align: AlignmentType.CENTER, size: 11.5, after: 0 }),
          ],
          { widthPct: 45, borders: noBorder }
        ),
        cell(
          [
            p("CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM", { align: AlignmentType.CENTER, size: 11.5, bold: true, after: 40 }),
            p("Độc lập - Tự do - Hạnh phúc", { align: AlignmentType.CENTER, size: 11.5, bold: true, after: 40 }),
            p(`Ngày ${now.getDate()} tháng ${now.getMonth() + 1} năm ${now.getFullYear()}`, { align: AlignmentType.CENTER, size: 11.5, italics: true, after: 0 }),
          ],
          { widthPct: 55, borders: noBorder }
        ),
      ],
    }),
  ]);

  const children = [
    header,
    p("BIÊN BẢN HỌP THẨM ĐỊNH & PHẢN BIỆN ĐỀ THI", { align: AlignmentType.CENTER, bold: true, size: 16, after: 60 }),
    p("(Định hướng Chương trình Giáo dục phổ thông 2018 - Chuẩn đánh giá mới)", { align: AlignmentType.CENTER, italics: true, size: 12, after: 200 }),
  ];

  if (data?.is_sample) {
    children.push(p(
      "BÁO CÁO MẪU - DỮ LIỆU GIẢ. Dùng để xem giao diện. Không phải kết quả kiểm tra thật, các trích dẫn trong báo cáo này không lấy từ sách nào.",
      { bold: true, color: "B91C1C", size: 12, after: 160 }
    ));
  }
  if (citations.some((x) => x.text_source === "ocr")) {
    children.push(p(
      "Nguồn lấy từ bản OCR. Trích dẫn có thể sai chính tả; khi trích vào biên bản chính thức, hãy đối chiếu lại với bản gốc.",
      { bold: true, color: "B45309", size: 12, after: 160 }
    ));
  }

  children.push(
    p("I. THÔNG TIN CHUNG VỀ BÀI KIỂM TRA", { bold: true, size: 13, after: 100 }),
    p([run("Tên bài kiểm tra: ", { bold: true }), run(c.title || "Đề kiểm tra định kỳ")], { after: 60 }),
    p([run("Môn học: ", { bold: true }), run(`${c.subject || "Tin học"}${c.grade ? ` (Khối ${c.grade})` : ""}`)], { after: 60 }),
    p([run("Bộ sách tham chiếu: ", { bold: true }), run(bookTitles)], { after: 60 }),
    p([run("Tổng số câu hỏi: ", { bold: true }), run(`${totalQuestions} câu`)], { after: 60 }),
    p([run("Phương thức thẩm định: ", { bold: true }), run("Hệ thống Phản biện AI Soi Đề (Rules Engine + Solver Sandbox)")], { after: 160 }),

    p("II. TỔNG HỢP KẾT QUẢ ĐỐI SOÁT & DANH MỤC CÂU CẦN ĐIỀU CHỈNH", { bold: true, size: 13, after: 100 }),
    p(`- Số câu đạt chuẩn hoàn toàn: ${okCount} câu`, { after: 60 }),
    p(`- Số câu có cảnh báo cần xem lại: ${reviewCount} câu`, { after: 60 }),
    p(`- Số câu có dấu hiệu sai đáp án / dữ liệu: ${blockerCount} câu`, { after: 60 }),
    p(`- Đã đối chiếu với SGK: ${data?.rag?.questions_with_source ?? 0} câu có nguồn, ${data?.rag?.questions_without_source ?? 0} câu chưa có nguồn`, { after: 160 }),
  );

  if (citations.length) {
    children.push(p(`Danh mục trích dẫn SGK (${citations.length})`, { bold: true, size: 12.5, after: 80 }));
    for (const x of citations) {
      const head = `${x.title || "Tài liệu"}${x.chapter ? ` - ${x.chapter}` : ""}${x.page != null ? ` - tr.${x.page}${x.page_source === "real" ? "" : " (ước lượng)"}` : ""}`;
      children.push(p(head, { bold: true, size: 12, after: 30 }));
      if (x.text_source === "ocr") children.push(p("Nội dung lấy từ bản OCR - có thể sai chính tả.", { italics: true, size: 11, color: "B45309", after: 30 }));
      if (x.content) children.push(p(x.content, { size: 12, after: 110 }));
    }
  } else {
    children.push(p("Chưa có trích dẫn SGK. Nạp tài liệu ở môn này để câu hỏi được đối chiếu với sách.", { italics: true, size: 12, after: 160 }));
  }

  const findingRows = [
    new TableRow({
      tableHeader: true,
      children: [
        cell("Câu", { widthPct: 9, bold: true, align: AlignmentType.CENTER, shade: "F2F2F2" }),
        cell("Mức độ", { widthPct: 15, bold: true, align: AlignmentType.CENTER, shade: "F2F2F2" }),
        cell("Vấn đề ghi nhận", { widthPct: 21, bold: true, align: AlignmentType.CENTER, shade: "F2F2F2" }),
        cell("Dẫn chứng & chi tiết", { widthPct: 30, bold: true, align: AlignmentType.CENTER, shade: "F2F2F2" }),
        cell("Khuyến nghị điều chỉnh", { widthPct: 25, bold: true, align: AlignmentType.CENTER, shade: "F2F2F2" }),
      ],
    }),
  ];
  for (const f of findings) {
    const evidence = `${f.expected_answer ? `Đáp án dự kiến: ${f.expected_answer}. Giải độc lập: ${f.suggested_answer || "Chưa có"}. ` : ""}${f.evidence || ""}`;
    findingRows.push(new TableRow({
      children: [
        cell(`Câu ${f.ord}`, { widthPct: 9, align: AlignmentType.CENTER }),
        cell(cognitiveLabel(f.cognitive_level), { widthPct: 15, align: AlignmentType.CENTER }),
        cell(severityTitle(f), { widthPct: 21, bold: true }),
        cell(evidence || "-", { widthPct: 30 }),
        cell(f.fix_suggestion || "Kiểm tra lại câu hỏi", { widthPct: 25 }),
      ],
    }));
  }
  if (!findings.length) {
    findingRows.push(new TableRow({
      children: [cell("Không phát hiện vấn đề cần điều chỉnh.", { widthPct: 100, align: AlignmentType.CENTER, columnSpan: 5 })],
    }));
  }
  children.push(p("Danh mục câu cần điều chỉnh", { bold: true, size: 12.5, after: 80 }), table(findingRows));

  children.push(
    p("III. KẾT QUẢ ĐỐI SOÁT ĐỀ NÀY (SỐ LIỆU THỰC TẾ)", { bold: true, size: 13, after: 100 }),
    table([
      new TableRow({
        tableHeader: true,
        children: [
          cell("Chỉ số", { widthPct: 65, bold: true, align: AlignmentType.CENTER, shade: "F2F2F2" }),
          cell("Số liệu đề này", { widthPct: 35, bold: true, align: AlignmentType.CENTER, shade: "F2F2F2" }),
        ],
      }),
      new TableRow({ children: [cell("Tổng số câu hỏi", { widthPct: 65, bold: true }), cell(String(totalQuestions), { widthPct: 35, align: AlignmentType.CENTER, bold: true })] }),
      new TableRow({ children: [cell("Cảnh báo mức Chặn lại", { widthPct: 65, bold: true }), cell(String(blockerCount), { widthPct: 35, align: AlignmentType.CENTER, bold: true })] }),
      new TableRow({ children: [cell("Cảnh báo mức Nên xem", { widthPct: 65, bold: true }), cell(String(reviewCount), { widthPct: 35, align: AlignmentType.CENTER, bold: true })] }),
      new TableRow({ children: [cell("Câu không phát hiện vấn đề", { widthPct: 65, bold: true }), cell(String(okCount), { widthPct: 35, align: AlignmentType.CENTER, bold: true })] }),
    ]),
    p(
      "Ghi chú: Bảng trên chỉ phản ánh kết quả thẩm định của đúng đề thi này. Hệ thống không cam kết tỉ lệ phát hiện lỗi hay độ chính xác tổng quát.",
      { italics: true, size: 11.5, after: 160 }
    ),
    p("IV. KẾT LUẬN VÀ KIẾN NGHỊ CỦA TỔ CHUYÊN MÔN", { bold: true, size: 13, after: 100 }),
    p("1. Đề thi đáp ứng yêu cầu về mục tiêu, chuẩn kiến thức kỹ năng theo Chương trình GDPT 2018 sau khi điều chỉnh các câu hỏi đã ghi nhận ở mục II.", { after: 80 }),
    p("2. Thống nhất phê duyệt đưa vào sử dụng làm đề kiểm tra chính thức.", { after: 220 }),
  );

  const signatureCell = (title, note) => cell(
    [
      p(title, { align: AlignmentType.CENTER, bold: true, size: 12, after: 30 }),
      p(note, { align: AlignmentType.CENTER, italics: true, size: 11, after: 300 }),
      p("...................................", { align: AlignmentType.CENTER, size: 12, after: 0 }),
    ],
    { widthPct: 33.33, borders: noBorder }
  );

  children.push(table([
    new TableRow({
      children: [
        signatureCell("GIÁO VIÊN RA ĐỀ", "(Ký và ghi rõ họ tên)"),
        signatureCell("NGƯỜI PHẢN BIỆN", "(Ký và ghi rõ họ tên)"),
        signatureCell("TỔ TRƯỞNG CHUYÊN MÔN", "(Ký và ghi rõ họ tên)"),
      ],
    }),
  ]));

  const doc = new Document({
    creator: "Soi Đề AI",
    title: "Biên bản thẩm định & phản biện đề thi",
    sections: [{
      properties: {
        page: {
          size: { width: 11906, height: 16838 }, // A4 (twips)
          margin: { top: 1134, right: 1134, bottom: 1134, left: 1701 },
        },
      },
      children,
    }],
  });

  return Packer.toBlob(doc);
}

export async function downloadReportDocx(data, filename) {
  const blob = await buildReportDocx(data);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
