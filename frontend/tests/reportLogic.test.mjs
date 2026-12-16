import test from "node:test";
import assert from "node:assert/strict";
import {
  getQuestionBucket,
  getDefaultSeverityFilter,
  matchesSeverityFilter,
  formatCompactAnswerBadge,
  matchesQuestionSearch,
  buildReportMarkdown,
  CATEGORY_LABELS,
  getFindingLabel,
  isOkFindingDisplay,
  summarizeAiSkipReasons,
  getCitationKey,
  getCheckStatusMeta,
  getVerificationMethodLabel,
  isLlmVerificationMethod,
  formatQuestionLabel,
  copyToClipboard,
  getScanModeMeta,
} from "../src/lib/reportFindings.js";
import { MOCK_SAMPLE_REPORT } from "../src/lib/sampleReport.js";

test("getQuestionBucket matches backend buildQuestionStats priority and mutually exclusive buckets", () => {
  assert.equal(getQuestionBucket({ findings: [] }), "ok");
  assert.equal(getQuestionBucket({ findings: [{ severity: "ok" }] }), "ok");
  assert.equal(getQuestionBucket({ findings: [{ severity: "info", category: "rag_citation" }] }), "ok");
  assert.equal(getQuestionBucket({ findings: [{ severity: "review", category: "khong_kem_dap_an" }] }), "ok");

  // Mutually exclusive highest severity wins
  assert.equal(getQuestionBucket({ findings: [{ severity: "blocker" }, { severity: "review" }, { severity: "hint" }] }), "blocker");
  assert.equal(getQuestionBucket({ findings: [{ severity: "error" }, { severity: "warning" }] }), "blocker");
  assert.equal(getQuestionBucket({ findings: [{ severity: "review" }, { severity: "hint" }] }), "review");
  assert.equal(getQuestionBucket({ findings: [{ severity: "warning" }] }), "review");
  assert.equal(getQuestionBucket({ findings: [{ severity: "hint" }] }), "hint");

  // Counts across questions always sum to total and match filter lengths
  const questions = [
    { id: "q1", findings: [{ severity: "blocker" }, { severity: "review" }] },
    { id: "q2", findings: [{ severity: "review" }, { severity: "hint" }] },
    { id: "q3", findings: [{ severity: "hint" }, { severity: "info" }] },
    { id: "q4", findings: [{ severity: "info" }, { severity: "ok" }] },
    { id: "q5", findings: [{ severity: "review", category: "khong_kem_dap_an" }] },
  ];
  const counts = { blocker: 0, review: 0, hint: 0, ok: 0 };
  for (const q of questions) counts[getQuestionBucket(q)]++;
  assert.deepEqual(counts, { blocker: 1, review: 1, hint: 1, ok: 2 });
  assert.equal(counts.blocker + counts.review + counts.hint + counts.ok, questions.length);
});

test("CATEGORY_LABELS covers all synced backend categories and getFindingLabel prefers mapped label then title then category", () => {
  const requiredCategories = [
    "en_article", "en_agreement", "thieu_ngu_canh", "mat_cong_thuc_hoac_anh",
    "dap_an_khong_chuan_sgk", "ai_multiple_true", "ai_no_true", "ai_typo",
    "ai_factual", "ai_missing_data", "ai_multi_valid", "ai_mismatch_options",
    "ai_wrong_key", "ai_out_of_scope", "ai_contradiction", "ai_ambiguous",
    "ai_solution_mismatch", "ai_solution_needs_review", "ai_solution_suggest",
    "ai_cross_mismatch", "ai_cross_disagree", "ai_cross_partial",
    "ai_cross_suggest", "ai_cross_model_error", "ai_cross_needs_review",
    "ai_cross_match", "ai_cross_essay_ok",
  ];
  for (const cat of requiredCategories) {
    assert.ok(CATEGORY_LABELS[cat], `Missing CATEGORY_LABELS entry for ${cat}`);
  }
  assert.equal(getFindingLabel({ category: "en_article", title: "Custom" }), CATEGORY_LABELS.en_article);
  assert.equal(getFindingLabel({ category: "unknown_cat", title: "Tiêu đề riêng" }), "Tiêu đề riêng");
  assert.equal(getFindingLabel({ category: "unknown_cat" }), "unknown_cat");
});

test("isOkFindingDisplay does NOT mark real warnings/blockers with empty evidence as ok", () => {
  assert.equal(isOkFindingDisplay({ severity: "blocker", category: "dap_an_sai", evidence: "" }), false);
  assert.equal(isOkFindingDisplay({ severity: "review", category: "mo_ho", evidence: "" }), false);
  assert.equal(isOkFindingDisplay({ severity: "warning", category: "cau_chu", evidence: null }), false);
  assert.equal(isOkFindingDisplay({ severity: "hint", category: "cau_dai", evidence: "" }), false);
  assert.equal(isOkFindingDisplay({ severity: "ok", category: "ok", evidence: "" }), true);
});

test("summarizeAiSkipReasons covers all 6 skip reasons without exposing server internals", () => {
  const reasons = [
    "chua_cau_hinh_key",
    "thieu_model_doi_chieu",
    "het_ngan_sach_ai",
    "dung_do_luong",
    "loi_ai",
    "gioi_han_toc_do",
  ];
  const qs = reasons.map((r, i) => ({ id: `q${i}`, ai_skip_reason: r }));
  const items = summarizeAiSkipReasons(qs);
  assert.equal(items.length, 6);
  for (const item of items) {
    assert.equal(item.count, 1);
    assert.ok(item.message.length > 10);
    assert.doesNotMatch(item.message, /LLM_API_KEY|backend\/\.env|\.env/i);
  }
});

test("getCitationKey never collides for multi-citation rows on same question/textbook", () => {
  const c1 = { question_id: "q1", textbook_id: "tb1", ord: 1 };
  const c2 = { question_id: "q1", textbook_id: "tb1", ord: 1 };
  assert.notEqual(getCitationKey(c1, 0), getCitationKey(c2, 1));
  assert.equal(getCitationKey({ id: "cit-99", question_id: "q1", textbook_id: "tb1", ord: 1 }, 0), "cit-99");
});

test("getCheckStatusMeta, verification method helpers, and formatQuestionLabel work accurately", () => {
  assert.equal(getCheckStatusMeta("created").label, "Chưa chạy");
  assert.equal(getCheckStatusMeta("processing").label, "Đang xử lý");
  assert.equal(getCheckStatusMeta("failed").label, "Thất bại");
  assert.equal(getCheckStatusMeta("done").label, "Hoàn tất");

  assert.equal(getVerificationMethodLabel("rule"), "Kiểm tra quy tắc tự động");
  assert.equal(getVerificationMethodLabel("computed"), "Tính toán đối chiếu bằng mã");
  assert.equal(getVerificationMethodLabel("llm-suggest"), "Phân tích AI (gợi ý cho GV)");
  assert.equal(isLlmVerificationMethod("llm-suggest"), true);
  assert.equal(isLlmVerificationMethod("rule"), false);
  assert.equal(isLlmVerificationMethod("computed"), false);

  assert.equal(formatQuestionLabel(5), "Câu 5");
  assert.equal(formatQuestionLabel(0), "Câu 0");
  assert.equal(formatQuestionLabel(null), "Chung");
  assert.equal(formatQuestionLabel(undefined), "Chung");
});

test("copyToClipboard awaits clipboard write and reports accurate success/failure", async () => {
  const origDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  try {
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { clipboard: { writeText: async () => {} } },
    });
    const okRes = await copyToClipboard("hello");
    assert.equal(okRes.ok, true);

    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { clipboard: { writeText: async () => { throw new Error("denied"); } } },
    });
    const failRes = await copyToClipboard("hello");
    assert.equal(failRes.ok, false);

    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {},
    });
    const missingRes = await copyToClipboard("hello");
    assert.equal(missingRes.ok, false);
  } finally {
    if (origDescriptor) {
      Object.defineProperty(globalThis, "navigator", origDescriptor);
    } else {
      delete globalThis.navigator;
    }
  }
});

test("MOCK_SAMPLE_REPORT uses modern matrix_summary, rag, and check.status === 'done'", () => {
  assert.equal(MOCK_SAMPLE_REPORT.is_sample, true);
  assert.equal(MOCK_SAMPLE_REPORT.check.status, "done");
  assert.ok(MOCK_SAMPLE_REPORT.matrix_summary);
  assert.ok(MOCK_SAMPLE_REPORT.matrix_summary.cognitive["biết"]);
  assert.ok(MOCK_SAMPLE_REPORT.matrix_summary.cognitive["hiểu"]);
  assert.ok(MOCK_SAMPLE_REPORT.matrix_summary.cognitive["vận dụng"]);
  assert.ok(MOCK_SAMPLE_REPORT.rag);
  assert.ok(MOCK_SAMPLE_REPORT.summary.question_stats);
});

test("getDefaultSeverityFilter & matchesSeverityFilter focus teachers on issues when mixed with ok questions", () => {
  assert.equal(getDefaultSeverityFilter({ blocker: 2, review: 1, hint: 0, ok: 10 }), "issues");
  assert.equal(getDefaultSeverityFilter({ blocker: 0, review: 0, hint: 0, ok: 10 }), "all");
  assert.equal(getDefaultSeverityFilter({ blocker: 3, review: 0, hint: 0, ok: 0 }), "all");

  const qErr = { findings: [{ severity: "blocker" }] };
  const qOk = { findings: [{ severity: "ok" }] };
  assert.equal(matchesSeverityFilter(qErr, "issues"), true);
  assert.equal(matchesSeverityFilter(qOk, "issues"), false);
  assert.equal(matchesSeverityFilter(qOk, "all"), true);
  assert.equal(matchesSeverityFilter(qOk, "ok"), true);
  assert.equal(matchesSeverityFilter(qErr, "blocker"), true);
});

test("buildReportMarkdown produces clean structured report including warnings and citations", () => {
  const md = buildReportMarkdown({
    ...MOCK_SAMPLE_REPORT,
    citations: [
      {
        id: "c1",
        title: "SGK Tin học 10 KNTT",
        chapter: "Bài 9: An toàn trên không gian mạng",
        page: 44,
        page_source: "real",
        text_source: "ocr",
        content: "IoT kết nối các thiết bị thông minh qua mạng.",
      },
    ],
  });
  assert.match(md, /# BÁO CÁO KIỂM TRA ĐỀ/);
  assert.match(md, /## THỐNG KÊ TỔNG QUAN/);
  assert.match(md, /## MA TRẬN & PHÂN BỐ ĐỀ THI/);
  assert.match(md, /## DANH SÁCH CHI TIẾT CẢNH BÁO/);
  assert.match(md, /## TRÍCH DẪN SGK ĐỐI CHIẾU \(1\)/);
  assert.match(md, /SGK Tin học 10 KNTT/);
  assert.match(md, /bản OCR/);
});

test("formatCompactAnswerBadge shows short MCQ/numeric keys and omits long essay answers", () => {
  assert.equal(formatCompactAnswerBadge("A"), "A");
  assert.equal(formatCompactAnswerBadge("  3.10^8 m/s "), "3.10^8 m/s");
  assert.equal(formatCompactAnswerBadge(""), null);
  assert.equal(formatCompactAnswerBadge(null), null);
  assert.equal(formatCompactAnswerBadge("Hồ Chí Minh đọc Tuyên ngôn Độc lập tại Quảng trường Ba Đình"), null);
});

test("matchesQuestionSearch matches by question number, 'câu N', content, options, or findings", () => {
  const q12 = {
    ord: 12,
    content: "Tính vận tốc của vật rơi tự do khi h = 20 m?",
    opt_a: "10 m/s",
    opt_b: "20 m/s",
    findings: [{ evidence: "Thiếu gia tốc trọng trường g", category: "thieu_du_kien" }],
  };
  const q3 = { ord: 3, content: "Thủ đô của Việt Nam là gì?", opt_a: "Hà Nội", findings: [] };

  assert.equal(matchesQuestionSearch(q12, ""), true);
  assert.equal(matchesQuestionSearch(q12, "12"), true);
  assert.equal(matchesQuestionSearch(q3, "12"), false);
  assert.equal(matchesQuestionSearch(q12, "Câu 12"), true);
  assert.equal(matchesQuestionSearch(q12, "cau 12"), true);
  assert.equal(matchesQuestionSearch(q12, "rơi tự do"), true);
  assert.equal(matchesQuestionSearch(q12, "gia tốc"), true);
  assert.equal(matchesQuestionSearch(q3, "gia tốc"), false);
});

test("getScanModeMeta distinguishes standard, deep 2-AI, deep same-provider, and deep downgraded", () => {
  const std = getScanModeMeta({
    check: { level_expect: "standard", status: "done" },
    questions: [{ id: "1", ai_checked: 1 }, { id: "2", ai_checked: 1 }],
    progress: { ai_done: 2, total: 2 },
  });
  assert.equal(std.level, "standard");
  assert.equal(std.deepDowngraded, false);
  assert.match(std.label, /Tiêu chuẩn.*2\/2/);

  const deepCross = getScanModeMeta({
    check: { level_expect: "deep", status: "done" },
    questions: [{ id: "1", ai_cross_check: { verdict: "match" } }],
    ai_same_provider: false,
    deep_downgraded: false,
  });
  assert.match(deepCross.label, /Đối chiếu 2 AI \(1\/1\)/);

  const deepSame = getScanModeMeta({
    check: { level_expect: "deep", status: "done" },
    questions: [{ id: "1", ai_cross_check: { verdict: "match" } }],
    ai_same_provider: true,
    deep_downgraded: false,
  });
  assert.match(deepSame.label, /2 AI cùng hãng \(1\/1\)/);

  const deepDown = getScanModeMeta({
    check: { level_expect: "deep", status: "done" },
    questions: [{ id: "1", ai_checked: 1 }],
    progress: { ai_done: 1, total: 1 },
    deep_downgraded: true,
  });
  assert.equal(deepDown.deepDowngraded, true);
  assert.match(deepDown.label, /hạ cấp 1 AI/);

  const md = buildReportMarkdown({
    ...MOCK_SAMPLE_REPORT,
    ai_coverage: {
      total_questions: 5,
      ai_checked: 5,
      deep_downgraded: true,
      cross_check: { checked: 5, mismatches: 0, disagreements: 0, partial: 0, model_errors: 0, sgk_mismatches: 2, adjudicated: 2 },
    },
  });
  assert.match(md, /2 câu có tín hiệu lệch/);
  assert.match(md, /hạ về 1 AI/);
});
