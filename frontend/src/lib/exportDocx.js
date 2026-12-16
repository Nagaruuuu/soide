// Xuất biên bản thẩm định ra .docx THẬT (Office Open XML) bằng thư viện `docx`.
// Trước đây file .doc chỉ là HTML đổi đuôi: Word mở được nhưng bị cảnh báo định
// dạng, không sửa được bảng/biểu mẫu chuẩn. Module này chỉ được nạp động khi
// người dùng bấm xuất nên không làm phình bundle chính.
import {
  AlignmentType, BorderStyle, Document, Packer, Paragraph, ShadingType,
  Table, TableCell, TableRow, TextRun, VerticalAlign, WidthType,
} from "docx";
import {
  isAffirmativeFinding,
  getFindingLabel,
  getSeverityLabel,
  getCheckStatusMeta,
  formatQuestionLabel,
  summarizeAiSkipReasonsMap,
} from "./reportFindings.js";

const FONT = "Times New Roman";
const HALF_POINT = (pt) => Math.round(pt * 2);

// Strip characters disallowed by XML 1.0 (control chars + unpaired UTF-16 surrogates)
// so Word never reports a corrupted .docx
export function stripXmlCtrl(value) {
  const s = String(value ?? "");
  let wellFormed = "";
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (next >= 0xDC00 && next <= 0xDFFF) {
        wellFormed += s[i] + s[i + 1];
        i++;
      }
    } else if (code >= 0xDC00 && code <= 0xDFFF) {
      // Drop unpaired low surrogate
    } else {
      wellFormed += s[i];
    }
  }
  return wellFormed.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, "");
}

function splitLines(text) {
  return stripXmlCtrl(text).split(/\r?\n/);
}

function run(text, { bold = false, italics = false, size = 13, color = "000000", breakBefore = false } = {}) {
  return new TextRun({
    text: stripXmlCtrl(text),
    bold,
    italics,
    size: HALF_POINT(size),
    font: FONT,
    color,
    ...(breakBefore ? { break: 1 } : {}),
  });
}

function multilineRuns(text, style = {}) {
  const lines = splitLines(text);
  return lines.map((line, i) => run(line, { ...style, breakBefore: i > 0 }));
}

function p(content, { align = AlignmentType.LEFT, bold = false, italics = false, size = 13, after = 120, color = "000000", children = null } = {}) {
  const resolvedChildren = children
    || (Array.isArray(content) ? content : multilineRuns(content, { bold, italics, size, color }));
  return new Paragraph({
    alignment: align,
    spacing: { after, line: 276 },
    children: resolvedChildren,
  });
}

function multilineParagraphs(text, { align = AlignmentType.LEFT, bold = false, italics = false, size = 12, color = "000000", after = 0, between = 40, line = 264 } = {}) {
  const lines = splitLines(text);
  return lines.map((lineText, idx) => new Paragraph({
    alignment: align,
    spacing: { after: idx < lines.length - 1 ? between : after, line },
    children: [new TextRun({ text: lineText, bold, italics, size: HALF_POINT(size), font: FONT, color })],
  }));
}

const NO_TABLE_BORDERS = {
  top: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
  bottom: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
  left: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
  right: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
  insideHorizontal: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
  insideVertical: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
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
      : multilineParagraphs(content, { align, bold, size: 12, after: 0, between: 40, line: 264 }),
  });
}

function table(rows, { widthPct = 100, borders = thinBorder } = {}) {
  return new Table({
    width: { size: widthPct, type: WidthType.PERCENTAGE },
    borders,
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
  if (f?.title) return f.title;
  if (f?.category) return getFindingLabel(f);
  if (!f?.severity) return "Ghi nhận";
  if (["blocker", "error"].includes(f.severity)) return "Đáp án có thể sai";
  return "Câu hỏi cần xem lại";
}

function severityColor(sev) {
  if (sev === "blocker" || sev === "error") return "B91C1C";
  if (sev === "review" || sev === "warning") return "B45309";
  if (sev === "hint" || sev === "info") return "1D4ED8";
  return "047857";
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
  const bookTitles = [...new Set(citations.map((x) => x.title).filter(Boolean))].join(" / ")
    || (c.book_series && c.book_series !== "chung" ? c.book_series : "Chưa nạp tài liệu đối chiếu");
  const subjectHeader = c.subject ? String(c.subject).toUpperCase() : "....................";
  const isIncomplete = Boolean(c.status && c.status !== "done");
  const statusMeta = getCheckStatusMeta(c.status);

  const header = table([
    new TableRow({
      children: [
        cell(
          [
            p("SỞ GIÁO DỤC VÀ ĐÀO TẠO", { align: AlignmentType.CENTER, size: 11.5, after: 40 }),
            p("TRƯỜNG THPT ....................", { align: AlignmentType.CENTER, size: 11.5, bold: true, after: 40 }),
            p(`TỔ CHUYÊN MÔN: ${subjectHeader}`, { align: AlignmentType.CENTER, size: 11.5, after: 0 }),
          ],
          { widthPct: 45, borders: NO_TABLE_BORDERS }
        ),
        cell(
          [
            p("CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM", { align: AlignmentType.CENTER, size: 11.5, bold: true, after: 40 }),
            p("Độc lập - Tự do - Hạnh phúc", { align: AlignmentType.CENTER, size: 11.5, bold: true, after: 40 }),
            p(`Ngày ${now.getDate()} tháng ${now.getMonth() + 1} năm ${now.getFullYear()}`, { align: AlignmentType.CENTER, size: 11.5, italics: true, after: 0 }),
          ],
          { widthPct: 55, borders: NO_TABLE_BORDERS }
        ),
      ],
    }),
  ], { borders: NO_TABLE_BORDERS });

  const children = [
    header,
    p("BIÊN BẢN HỌP THẨM ĐỊNH & PHẢN BIỆN ĐỀ THI", { align: AlignmentType.CENTER, bold: true, size: 16, after: 60 }),
    p("(Định hướng Chương trình Giáo dục phổ thông 2018 - Chuẩn đánh giá mới)", { align: AlignmentType.CENTER, italics: true, size: 12, after: 200 }),
  ];

  if (isIncomplete) {
    children.push(p(
      `CẢNH BÁO: Phiên thẩm định chưa hoàn tất hoặc bị lỗi (trạng thái: ${statusMeta.label}) — kết quả chưa đầy đủ, KHÔNG sử dụng biên bản này để phê duyệt đề thi chính thức.`,
      { bold: true, color: "B91C1C", size: 12, after: 160 }
    ));
  }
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

  const scopeText = data?.scope_note || "Hệ thống Phản biện AI Soi Đề";

  children.push(
    p("I. THÔNG TIN CHUNG VỀ BÀI KIỂM TRA", { bold: true, size: 13, after: 100 }),
    p([run("Tên bài kiểm tra: ", { bold: true }), run(c.title || "Đề kiểm tra định kỳ")], { after: 60 }),
    p([run("Môn học: ", { bold: true }), run(`${c.subject || "Tin học"}${c.grade ? ` (Khối ${c.grade})` : ""}`)], { after: 60 }),
    p([run("Bộ sách tham chiếu: ", { bold: true }), run(bookTitles)], { after: 60 }),
    p([run("Tổng số câu hỏi: ", { bold: true }), run(`${totalQuestions} câu`)], { after: 60 }),
    p([run("Phương thức & phạm vi thẩm định: ", { bold: true }), run(scopeText)], { after: 160 }),

    p("II. TỔNG HỢP KẾT QUẢ ĐỐI SOÁT & DANH MỤC CÂU CẦN ĐIỀU CHỈNH", { bold: true, size: 13, after: 100 }),
    p(`- Số câu đạt chuẩn hoàn toàn: ${okCount} câu`, { after: 60 }),
    p(`- Số câu có cảnh báo cần xem lại: ${reviewCount} câu`, { after: 60 }),
    p(`- Số câu có dấu hiệu sai đáp án / dữ liệu: ${blockerCount} câu`, { after: 60 }),
  );

  if (data?.rag) {
    if (data.rag.enabled === false && !(data.rag.questions_with_source > 0)) {
      children.push(p("- Đối chiếu SGK: Chưa bật hoặc chưa nạp tài liệu đối chiếu.", { after: 60 }));
    } else {
      children.push(p(
        `- Đã đối chiếu với SGK: ${data.rag.questions_with_source ?? 0} câu có nguồn, ${data.rag.questions_without_source ?? 0} câu chưa có nguồn`,
        { after: 60 }
      ));
    }
  }

  if (data?.ai_coverage) {
    const cov = data.ai_coverage;
    const covTotal = cov.total_questions ?? totalQuestions;
    children.push(p(
      `- Độ phủ phân tích AI: ${cov.ai_checked ?? 0}/${covTotal} câu đã kiểm tra AI${cov.ai_skipped ? ` (${cov.ai_skipped} câu bỏ qua)` : ""}.`,
      { after: 60 }
    ));
    if (cov.cross_check?.checked > 0) {
      const cc = cov.cross_check;
      const flagged = (cc.disagreements || 0) + (cc.mismatches || 0) + (cc.partial || 0) + (cc.model_errors || 0) + (cc.sgk_mismatches || 0);
      children.push(p(
        `- Đối chiếu chéo 2 AI: ${cc.checked}/${covTotal} câu; ${flagged} câu có tín hiệu lệch; ${cc.adjudicated ?? 0} câu được trọng tài xem.`,
        { after: 60 }
      ));
    }
    if (cov.deep_downgraded) {
      children.push(p(
        "  • Lưu ý hạ cấp: Chế độ Chuyên sâu đã tự động hạ về 1 AI do hệ thống chưa cấu hình model đối chiếu thứ hai.",
        { italics: true, color: "B45309", size: 11.5, after: 40 }
      ));
    }
    const skipItems = summarizeAiSkipReasonsMap(cov.skip_reasons);
    for (const item of skipItems) {
      children.push(p(`  • Lý do bỏ qua AI (${item.count} câu): ${item.message}`, { italics: true, size: 11.5, after: 40 }));
    }
  }

  if (data?.matrix_summary) {
    const m = data.matrix_summary;
    const cog = m.cognitive || {};
    const kinds = m.question_kinds || {};
    const kindLabels = [
      ["mcq", "Nhiều lựa chọn"],
      ["true_false", "Đúng - Sai"],
      ["short_answer", "Trả lời ngắn"],
      ["essay", "Tự luận"],
    ].filter(([k]) => (kinds[k] || 0) > 0);
    children.push(
      p(`Ma trận & Phân bố đề thi (${m.standard || "CV 7991/BGDĐT-GDTrH"})`, { bold: true, size: 12.5, after: 60 }),
      p(
        `- Trạng thái cấu trúc: ${m.status === "balanced" ? "Cân đối" : `${m.warnings?.length || 0} lưu ý cấu trúc`}. `
        + `Nhận biết: ${cog["biết"]?.pct ?? 0}% (${cog["biết"]?.count ?? 0} câu); `
        + `Thông hiểu: ${cog["hiểu"]?.pct ?? 0}% (${cog["hiểu"]?.count ?? 0} câu); `
        + `Vận dụng: ${cog["vận dụng"]?.pct ?? 0}% (${cog["vận dụng"]?.count ?? 0} câu).`,
        { size: 12, after: 50 }
      ),
    );
    if (kindLabels.length) {
      children.push(p(`- Dạng thức: ${kindLabels.map(([k, lbl]) => `${lbl}: ${kinds[k]} câu`).join(" · ")}`, { size: 12, after: 50 }));
    }
    if (m.chapters?.length) {
      children.push(p(`- Độ phủ chương: ${m.chapters.map((ch) => `Chương ${ch.chapter_no} (${ch.count} câu - ${ch.pct}%)`).join(" · ")}`, { size: 12, after: 50 }));
    }
    if (m.warnings?.length) {
      for (const w of m.warnings) {
        children.push(p(`  • ${w.title}: ${w.detail}`, { size: 11.5, italics: true, color: "B45309", after: 40 }));
      }
    }
  }

  if (citations.length) {
    children.push(p(`Danh mục trích dẫn SGK (${citations.length})`, { bold: true, size: 12.5, after: 80 }));
    for (const x of citations) {
      const head = `${x.title || "Tài liệu"}${x.chapter ? ` - ${x.chapter}` : ""}${x.page != null ? ` - tr.${x.page}${x.page_source === "real" ? "" : " (ước lượng)"}` : ""}`;
      children.push(p(head, { bold: true, size: 12, after: 30 }));
      if (x.text_source === "ocr") children.push(p("Nội dung lấy từ bản OCR - có thể sai chính tả.", { italics: true, size: 11, color: "B45309", after: 30 }));
      if (x.content) children.push(...multilineParagraphs(x.content, { size: 12, after: 110, between: 40, line: 276 }));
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
    const issueCellParagraphs = [
      new Paragraph({
        spacing: { after: 30, line: 264 },
        children: [run(`[${getSeverityLabel(f.severity)}]`, { bold: true, size: 11, color: severityColor(f.severity) })],
      }),
      ...multilineParagraphs(severityTitle(f), { bold: true, size: 12, after: 0, between: 30, line: 264 }),
    ];

    const evidenceParagraphs = [];
    if (f.expected_answer || f.suggested_answer) {
      const answerLine = f.expected_answer
        ? `Đáp án dự kiến: ${f.expected_answer}. Giải độc lập: ${f.suggested_answer || "Chưa có"}.`
        : `Đề xuất giải độc lập: ${f.suggested_answer}.`;
      evidenceParagraphs.push(...multilineParagraphs(answerLine, { bold: true, size: 11.5, after: 40, between: 30, line: 264 }));
    }
    if (f.evidence) {
      evidenceParagraphs.push(...multilineParagraphs(f.evidence, { size: 12, after: f.source_reference ? 40 : 0, between: 40, line: 264 }));
    }
    if (f.source_reference) {
      evidenceParagraphs.push(...multilineParagraphs(`Nguồn đối chiếu: ${f.source_reference}`, { italics: true, size: 11.5, color: "475569", after: 0, between: 30, line: 264 }));
    }
    if (!evidenceParagraphs.length) {
      evidenceParagraphs.push(...multilineParagraphs("-", { size: 12, after: 0, line: 264 }));
    }

    findingRows.push(new TableRow({
      children: [
        cell(formatQuestionLabel(f.ord), { widthPct: 9, align: AlignmentType.CENTER }),
        cell(cognitiveLabel(f.cognitive_level), { widthPct: 15, align: AlignmentType.CENTER }),
        cell(issueCellParagraphs, { widthPct: 21 }),
        cell(evidenceParagraphs, { widthPct: 30 }),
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
    ...(isIncomplete
      ? [
          p("1. Phiên thẩm định chưa hoàn tất hoặc gặp lỗi trong quá trình xử lý nên kết quả chưa đầy đủ, chưa đủ cơ sở phê duyệt đề thi.", { bold: true, color: "B91C1C", after: 80 }),
          p("2. Đề nghị chạy lại quá trình thẩm định đề thi trước khi trình Tổ chuyên môn phê duyệt chính thức.", { after: 220 }),
        ]
      : [
          p("1. Đề thi đáp ứng yêu cầu về mục tiêu, chuẩn kiến thức kỹ năng theo Chương trình GDPT 2018 sau khi điều chỉnh các câu hỏi đã ghi nhận ở mục II.", { after: 80 }),
          p("2. Thống nhất phê duyệt đưa vào sử dụng làm đề kiểm tra chính thức.", { after: 220 }),
        ]),
  );

  const signatureCell = (title, note) => cell(
    [
      p(title, { align: AlignmentType.CENTER, bold: true, size: 12, after: 30 }),
      p(note, { align: AlignmentType.CENTER, italics: true, size: 11, after: 300 }),
      p("...................................", { align: AlignmentType.CENTER, size: 12, after: 0 }),
    ],
    { widthPct: 33.33, borders: NO_TABLE_BORDERS }
  );

  children.push(table([
    new TableRow({
      children: [
        signatureCell("GIÁO VIÊN RA ĐỀ", "(Ký và ghi rõ họ tên)"),
        signatureCell("NGƯỜI PHẢN BIỆN", "(Ký và ghi rõ họ tên)"),
        signatureCell("TỔ TRƯỞNG CHUYÊN MÔN", "(Ký và ghi rõ họ tên)"),
      ],
    }),
  ], { borders: NO_TABLE_BORDERS }));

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
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
