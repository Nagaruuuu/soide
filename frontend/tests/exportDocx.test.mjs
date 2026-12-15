import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { buildReportDocx } from "../src/lib/exportDocx.js";

const require = createRequire(import.meta.url);
const JSZip = require("../../backend/node_modules/jszip");

async function extractDocumentXml(blob) {
  const buf = Buffer.from(await blob.arrayBuffer());
  const zip = await JSZip.loadAsync(buf);
  const xmlFile = zip.file("word/document.xml");
  assert.ok(xmlFile, "word/document.xml must exist in generated docx");
  return xmlFile.async("string");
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
