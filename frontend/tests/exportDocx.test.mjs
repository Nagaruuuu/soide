import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { buildReportDocx } from "../src/lib/exportDocx.js";

// Parse OOXML ZIP via central directory using built-in node:zlib (no external deps needed in frontend CI)
async function extractDocumentXml(blob) {
  const buf = Buffer.from(await blob.arrayBuffer());
  // Locate End of Central Directory (PK\x05\x06)
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert.ok(eocdOffset >= 0, "ZIP EOCD must exist");
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);

  let pos = cdOffset;
  for (let idx = 0; idx < totalEntries; idx++) {
    assert.equal(buf.readUInt32LE(pos), 0x02014b50, "Valid central directory header");
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const fileName = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    pos += 46 + nameLen + extraLen + commentLen;

    if (fileName === "word/document.xml") {
      assert.equal(buf.readUInt32LE(localOffset), 0x04034b50, "Valid local file header");
      const lNameLen = buf.readUInt16LE(localOffset + 26);
      const lExtraLen = buf.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + lNameLen + lExtraLen;
      const compressed = buf.subarray(dataStart, dataStart + compSize);
      const raw = method === 0 ? compressed : zlib.inflateRawSync(compressed);
      return raw.toString("utf8");
    }
  }
  assert.fail("word/document.xml must exist in generated docx");
}

test("buildReportDocx renders Section I without [object Object], strips XML control chars, filters affirmative findings, maps cognitive_level, and uses question_stats KPIs", async () => {
  const sampleReport = {
    check: {
      title: "Đề kiểm tra Tin học 10\x00\x0B\x0C\x1F",
      subject: "Tin học",
      grade: "10",
    },
    summary: {
      total_questions: 3,
      ok_questions: 1,
      severity_counts: { ok: 2, info: 1, review: 2, blocker: 1 },
      question_stats: { total: 3, ok: 1, warnings: 1, errors: 1 },
    },
    rag: {
      questions_with_source: 2,
      questions_without_source: 1,
    },
    citations: [
      {
        title: "Tin học 10 KNTT",
        chapter: "Bài 1",
        page: 12,
        page_source: "real",
        text_source: "digital",
        content: "Thông tin\x07 và dữ liệu\x1F.",
      },
    ],
    findings: [
      {
        ord: 1,
        cognitive_level: "biết",
        severity: "ok",
        code: "ok",
        title: "Câu hỏi rõ ràng",
        evidence: "Đạt chuẩn",
      },
      {
        ord: 2,
        cognitive_level: "hiểu",
        severity: "review",
        code: "tu_ngu_mo_ho",
        title: "Từ ngữ cần làm rõ",
        evidence: "Có cụm từ chưa rõ\x0B.",
        fix_suggestion: "Sửa lại diễn đạt.",
      },
      {
        ord: 2,
        cognitive_level: "hiểu",
        severity: "info",
        code: "rag_citation",
        title: "Đã đối chiếu SGK",
        evidence: "Trang 12",
      },
      {
        ord: 3,
        cognitive_level: "vận dụng",
        severity: "blocker",
        code: "sai_dap_an",
        title: "Sai đáp án",
        expected_answer: "A",
        suggested_answer: "B",
        evidence: "Tính ra B.",
        fix_suggestion: "Đổi đáp án sang B.",
      },
    ],
  };

  const blob = await buildReportDocx(sampleReport);
  const xml = await extractDocumentXml(blob);

  assert.doesNotMatch(xml, /\[object Object\]/, "Section I metadata must not stringify TextRun objects");
  assert.match(xml, /Đề kiểm tra Tin học 10/);
  assert.match(xml, /Tin học \(Khối 10\)/);
  assert.match(xml, /Tin học 10 KNTT/);
  assert.match(xml, /3 câu/);

  // XML 1.0 illegal control characters must be stripped from output XML
  assert.equal(/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(xml), false, "XML control chars must be stripped");

  // Affirmative (ok / info) findings must be excluded from the adjustment table
  assert.doesNotMatch(xml, /Câu hỏi rõ ràng/);
  assert.doesNotMatch(xml, /Đã đối chiếu SGK/);

  // Vietnamese cognitive levels from backend must map properly
  assert.match(xml, /Thông hiểu/);
  assert.match(xml, /Vận dụng/);

  // Conclusion must refer to mục II (where findings/adjustments live), not mục III
  assert.match(xml, /mục II\./);
  assert.doesNotMatch(xml, /mục III\./);

  // Section III KPI table must reflect unique question_stats (1 blocker, 1 review, 1 ok) rather than finding row counts (2 review)
  assert.match(xml, /Cảnh báo mức Nên xem[\s\S]*?<w:t[^>]*>1<\/w:t>/);
  assert.match(xml, /w:w="65%"|w:w="3250"/);
  assert.match(xml, /w:w="35%"|w:w="1750"/);
});

test("buildReportDocx aligns okCount with E_Report.jsx when hint-only questions exist in question_stats", async () => {
  const blob = await buildReportDocx({
    check: { title: "Đề có hint", subject: "Tin học", grade: "10" },
    summary: {
      total_questions: 3,
      ok_questions: 0,
      question_stats: { total: 3, ok: 0, infos: 1, warnings: 1, errors: 1 },
    },
    findings: [
      { ord: 1, cognitive_level: "biết", severity: "hint", code: "cau_dai", title: "Câu hơi dài", evidence: "Gợi ý nhẹ" },
      { ord: 2, cognitive_level: "hiểu", severity: "review", code: "mo_ho", title: "Mơ hồ", evidence: "Xem lại" },
      { ord: 3, cognitive_level: "vận dụng", severity: "blocker", code: "dap_an_sai", title: "Sai đáp án", evidence: "Sai" },
    ],
    citations: [],
  });
  const xml = await extractDocumentXml(blob);
  // okCount = total(3) - blocker(1) - review(1) = 1 (not 0 from qs.ok)
  assert.match(xml, /Câu không phát hiện vấn đề[\s\S]*?<w:t[^>]*>1<\/w:t>/);
});

test("buildReportDocx renders empty findings row with columnSpan=5 when only affirmative findings exist", async () => {
  const blob = await buildReportDocx({
    check: { title: "Đề chuẩn", subject: "Toán", grade: "10" },
    summary: { total_questions: 1, ok_questions: 1, question_stats: { total: 1, ok: 1, warnings: 0, errors: 0 } },
    findings: [
      { ord: 1, cognitive_level: "biết", severity: "ok", code: "ok", title: "Câu hỏi ổn" },
    ],
    citations: [],
  });
  const xml = await extractDocumentXml(blob);

  assert.doesNotMatch(xml, /Câu hỏi ổn/);
  assert.match(xml, /Không phát hiện vấn đề cần điều chỉnh\./);
  assert.match(xml, /<w:gridSpan w:val="5"\/>/);
});

test("buildReportDocx strips unpaired UTF-16 surrogates, preserves multi-line breaks, and sets NO_TABLE_BORDERS on borderless tables", async () => {
  const blob = await buildReportDocx({
    check: {
      title: "Đề có surrogate \uD800 và \uDFFF và emoji \uD83D\uDCDD",
      subject: "Tin học",
      grade: "10",
      status: "done",
    },
    summary: { total_questions: 1, question_stats: { total: 1, ok: 0, warnings: 1, errors: 0 } },
    citations: [
      {
        title: "SGK Tin học 10",
        chapter: "Bài 2",
        page: 15,
        page_source: "real",
        text_source: "digital",
        content: "Dòng trích dẫn 1\nDòng trích dẫn 2",
      },
    ],
    findings: [
      {
        ord: 1,
        cognitive_level: "hiểu",
        severity: "review",
        title: "Lệch SGK",
        evidence: "Tầng 1 (Công nghệ): Đúng ngoài đời.\nTầng 2 (SGK): Không khớp nguyên văn.",
        fix_suggestion: "Sửa theo SGK",
      },
    ],
  });
  const xml = await extractDocumentXml(blob);

  // Unpaired surrogates stripped, valid surrogate pair preserved
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(xml), false);
  assert.match(xml, /\uD83D\uDCDD/);

  // Multi-line evidence & citation split across distinct XML runs/paragraphs (not flattened into a single <w:t>)
  assert.doesNotMatch(xml, /Dòng trích dẫn 1\nDòng trích dẫn 2/);
  assert.match(xml, /Dòng trích dẫn 1[\s\S]*?Dòng trích dẫn 2/);
  assert.doesNotMatch(xml, /Tầng 1 \(Công nghệ\): Đúng ngoài đời\.\nTầng 2/);
  assert.match(xml, /Tầng 1 \(Công nghệ\): Đúng ngoài đời\.[\s\S]*?Tầng 2 \(SGK\): Không khớp nguyên văn\./);

  // Header & signature tables must explicitly define tblBorders with none including insideH/insideV
  const noBorderTables = xml.match(/<w:tblBorders>[\s\S]*?<w:insideH w:val="none"[\s\S]*?<w:insideV w:val="none"[\s\S]*?<\/w:tblBorders>/g) || [];
  assert.ok(noBorderTables.length >= 2, `Expected at least 2 borderless tables (header + signature), got ${noBorderTables.length}`);
});

test("buildReportDocx warns and refuses official approval conclusion when check.status is not done", async () => {
  const blob = await buildReportDocx({
    check: { title: "Đề bị gián đoạn", subject: "Toán", grade: "12", status: "failed" },
    summary: { total_questions: 2, question_stats: { total: 2, ok: 2, warnings: 0, errors: 0 } },
    findings: [],
    citations: [],
  });
  const xml = await extractDocumentXml(blob);

  assert.match(xml, /chưa hoàn tất|bị lỗi/i);
  assert.doesNotMatch(xml, /Thống nhất phê duyệt đưa vào sử dụng làm đề kiểm tra chính thức/);
});

test("buildReportDocx achieves full data parity: suggested_answer without expected_answer, source_reference, severity label, ord guard, subject header, book_series, scope_note, matrix_summary, ai_coverage, optional rag", async () => {
  const blob = await buildReportDocx({
    check: {
      title: "Đề kiểm tra giữa kì",
      subject: "Vật lý",
      grade: "11",
      book_series: "Kết nối tri thức",
      status: "done",
    },
    scope_note: "Phạm vi kiểm tra: quy tắc cấu trúc + đối chiếu chéo 2 AI cho môn Vật lý.",
    summary: { total_questions: 10, question_stats: { total: 10, ok: 8, warnings: 1, errors: 1 } },
    matrix_summary: {
      standard: "CV 7991/BGDĐT-GDTrH",
      status: "needs_attention",
      cognitive: {
        "biết": { count: 4, pct: 40 },
        "hiểu": { count: 3, pct: 30 },
        "vận dụng": { count: 3, pct: 30 },
      },
      warnings: [{ code: "short_exam", severity: "hint", title: "Đề ngắn", detail: "Đề chỉ có 10 câu." }],
    },
    ai_coverage: {
      total_questions: 10,
      ai_checked: 8,
      ai_skipped: 2,
      skip_reasons: { het_ngan_sach_ai: 2 },
      cross_check: { checked: 8, mismatches: 1, disagreements: 0, partial: 0, model_errors: 0, adjudicated: 1 },
    },
    // rag intentionally omitted!
    citations: [],
    findings: [
      {
        ord: null,
        cognitive_level: "hieu",
        severity: "blocker",
        category: "ai_cross_suggest",
        title: "Gợi ý đáp án từ 2 AI",
        expected_answer: "",
        suggested_answer: "D",
        source_reference: "SGK Vật lý 11 KNTT - tr.42",
        evidence: "Cả 2 AI chọn D.",
        fix_suggestion: "Bổ sung đáp án D.",
      },
      {
        ord: 5,
        cognitive_level: "van_dung",
        severity: "review",
        category: "mo_ho",
        title: "Diễn đạt mơ hồ",
        evidence: "Thiếu giả thiết.",
        fix_suggestion: "Bổ sung điều kiện.",
      },
    ],
  });
  const xml = await extractDocumentXml(blob);

  // Subject in header & book_series fallback
  assert.match(xml, /TỔ CHUYÊN MÔN: VẬT LÝ/);
  assert.match(xml, /Kết nối tri thức/);

  // scope_note replaces hardcoded Rules Engine + Solver Sandbox
  assert.match(xml, /Phạm vi kiểm tra: quy tắc cấu trúc \+ đối chiếu chéo 2 AI/);
  assert.doesNotMatch(xml, /Rules Engine \+ Solver Sandbox/);

  // suggested_answer shown even without expected_answer
  assert.match(xml, /D/);
  assert.match(xml, /Giải độc lập|Đề xuất giải độc lập/);

  // source_reference & severity labels
  assert.match(xml, /SGK Vật lý 11 KNTT - tr\.42/);
  assert.match(xml, /Cần sửa ngay/);
  assert.match(xml, /Nên kiểm tra lại/);

  // ord == null guarded as "Chung", never "Câu undefined" or "Câu null"
  assert.doesNotMatch(xml, /Câu undefined|Câu null/);
  assert.match(xml, /Chung/);

  // matrix_summary & ai_coverage present
  assert.match(xml, /CV 7991/);
  assert.match(xml, /Đề chỉ có 10 câu\./);
  assert.match(xml, /8\/10/);

  // When data.rag is absent, do NOT fabricate "0 câu có nguồn, 0 câu chưa có nguồn"
  assert.doesNotMatch(xml, /0 câu có nguồn, 0 câu chưa có nguồn/);
});

test("buildReportDocx renders deep_downgraded warning and counts sgk_mismatches in cross-check flagged total", async () => {
  const blob = await buildReportDocx({
    check: { title: "Đề Deep", subject: "Tin học", grade: "10", level_expect: "deep", status: "done" },
    summary: { total_questions: 4, question_stats: { total: 4, ok: 3, warnings: 1, errors: 0 } },
    ai_coverage: {
      total_questions: 4,
      ai_checked: 4,
      deep_downgraded: true,
      cross_check: { checked: 4, mismatches: 0, disagreements: 0, partial: 0, model_errors: 0, sgk_mismatches: 1, adjudicated: 1 },
    },
    findings: [],
    citations: [],
  });
  const xml = await extractDocumentXml(blob);
  assert.match(xml, /1 câu có tín hiệu lệch/);
  assert.match(xml, /Lưu ý hạ cấp: Chế độ Chuyên sâu đã tự động hạ về 1 AI/);
});
