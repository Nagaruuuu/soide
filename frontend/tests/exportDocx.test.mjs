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
