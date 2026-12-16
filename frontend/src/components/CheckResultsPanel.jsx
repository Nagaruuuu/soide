import React, { useState, useEffect, useMemo } from "react";
import { QuestionCitations, CitationBox } from "./CitationBox.jsx";
import FindingsList from "./FindingsList.jsx";
import MathText from "./MathText.jsx";
import {
  IconDownload,
  IconFileText,
  IconPrinter,
  IconCopy,
  IconPlus,
  IconChevronDown,
  IconChevronRight,
  IconAlertTriangle,
  IconCheck,
  IconX,
  IconBarChart,
  IconArrowLeft,
  IconRefresh,
  IconSearch,
} from "./Icons.jsx";
import {
  getQuestionBucket,
  matchesSeverityFilter,
  formatCompactAnswerBadge,
  matchesQuestionSearch,
  getFindingLabel,
  getSeverityLabel,
  getSeverityRank,
  isAffirmativeFinding,
  isOkFindingDisplay,
  summarizeAiSkipReasons,
  getCheckStatusMeta,
  getVerificationMethodLabel,
  getCitationKey,
  formatQuestionLabel,
  copyToClipboard,
  buildReportMarkdown,
  getScanModeMeta,
} from "../lib/reportFindings.js";

const FORMAT_LABELS = {
  choice: "Trắc nghiệm",
  essay: "Tự luận",
  mixed: "Hỗn hợp",
};

function parseQuestionLabelAndContent(q) {
  const secMatch = String(q.content || "").match(/^\[(Phần\s+[IVX0-9]+\s*-\s*Câu\s*\d+)\]\s*([\s\S]*)$/);
  return {
    qLabel: secMatch ? secMatch[1] : `Câu ${q.ord}`,
    qContent: secMatch ? secMatch[2] : q.content,
  };
}

function buildFallbackReportData(resultsData, counts) {
  const check = resultsData?.check || {};
  const questions = resultsData?.questions || [];
  const findings = [];
  const citations = [];
  for (const q of questions) {
    for (const f of q.findings || []) {
      findings.push({
        ...f,
        ord: q.ord,
        cognitive_level: f.cognitive_level || q.cognitive_level,
        expected_answer: f.expected_answer ?? q.expected_answer,
      });
    }
    for (const c of q.citations || []) {
      citations.push(c);
    }
  }
  return {
    check,
    summary: {
      total_questions: questions.length,
      question_stats: resultsData?.question_stats || {
        total: questions.length,
        errors: counts.blocker,
        warnings: counts.review,
        infos: counts.hint,
        ok: counts.ok,
      },
    },
    findings,
    citations,
  };
}

export default function CheckResultsPanel({
  resultsData,
  reportData,
  severityFilter,
  onSeverityFilter,
  onReview,
  onRerun,
  rerunning = false,
  rerunStatus = "",
  fromHistory = false,
  onBackToHistory,
  onReset,
  onToast,
}) {
  const [subView, setSubView] = useState("questions"); // "questions" | "report"
  const [exportOpen, setExportOpen] = useState(false);
  const [expandedOkIds, setExpandedOkIds] = useState({});
  const [showReportCitations, setShowReportCitations] = useState(false);
  const [questionQuery, setQuestionQuery] = useState("");

  useEffect(() => {
    setSubView("questions");
    setExportOpen(false);
    setExpandedOkIds({});
    setShowReportCitations(false);
    setQuestionQuery("");
  }, [resultsData?.check?.id]);

  useEffect(() => {
    if (!exportOpen) return;
    const onKeyDown = (e) => {
      if (e.key === "Escape") setExportOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [exportOpen]);

  const questions = resultsData?.questions || [];

  const bucketCounts = useMemo(() => {
    const c = { blocker: 0, review: 0, hint: 0, ok: 0 };
    for (const q of questions) c[getQuestionBucket(q)]++;
    return c;
  }, [questions]);

  const qs = resultsData?.question_stats || null;
  const counts = {
    blocker: qs ? qs.errors : bucketCounts.blocker,
    review: qs ? qs.warnings : bucketCounts.review,
    hint: qs ? qs.infos : bucketCounts.hint,
    ok: qs ? qs.ok : bucketCounts.ok,
  };
  const issueCount = counts.blocker + counts.review + counts.hint;

  const activeReport = useMemo(
    () => reportData || buildFallbackReportData(resultsData, counts),
    [reportData, resultsData, counts.blocker, counts.review, counts.hint, counts.ok]
  );

  const groupedReportFindings = useMemo(() => {
    const findings = activeReport?.findings || [];
    const groups = [];
    const map = new Map();
    for (const f of findings) {
      const key = f.ord !== undefined && f.ord !== null ? String(f.ord) : "Khác";
      const isAff = isAffirmativeFinding(f);
      if (!map.has(key)) {
        const group = {
          key,
          ord: f.ord,
          items: [],
          highestSeverity: isAff ? "ok" : (f.severity || "review"),
          cognitiveLevel: f.cognitive_level || null,
          expectedAnswer: f.expected_answer || null,
          suggestedAnswer: f.suggested_answer || null,
          mainTitle: isAff ? "" : (f.title || ""),
        };
        map.set(key, group);
        groups.push(group);
      }
      const g = map.get(key);
      g.items.push(f);
      if (!isAff) {
        if (getSeverityRank(f.severity) > getSeverityRank(g.highestSeverity)) {
          g.highestSeverity = f.severity;
          if (f.title) g.mainTitle = f.title;
        }
        if (!g.mainTitle && f.title) g.mainTitle = f.title;
      }
      if (!g.cognitiveLevel && f.cognitive_level) g.cognitiveLevel = f.cognitive_level;
      if (!g.expectedAnswer && f.expected_answer) g.expectedAnswer = f.expected_answer;
      if (!g.suggestedAnswer && f.suggested_answer) g.suggestedAnswer = f.suggested_answer;
    }
    return groups;
  }, [activeReport]);

  if (!resultsData?.questions) return null;

  const check = resultsData.check || {};
  const isIncompleteCheck = Boolean(check.status && check.status !== "done");
  const statusMeta = getCheckStatusMeta(check.status);
  const scanMeta = getScanModeMeta(resultsData, activeReport);
  const skipBanners = summarizeAiSkipReasons(questions);
  const filteredQuestions = questions.filter(
    (q) => matchesSeverityFilter(q, severityFilter) && matchesQuestionSearch(q, questionQuery)
  );
  const hasRealWarnings = counts.blocker + counts.review > 0;

  async function handleExportWord() {
    if (isIncompleteCheck) {
      onToast?.("Phiên thẩm định chưa hoàn tất nên không thể xuất biên bản chính thức.");
      return;
    }
    try {
      const { downloadReportDocx } = await import("../lib/exportDocx.js");
      const subject = String(check.subject || "DeThi").replace(/\s+/g, "_");
      const fileName = `Bien_ban_tham_dinh_${subject}_${new Date().toISOString().slice(0, 10)}.docx`;
      await downloadReportDocx(activeReport, fileName);
      onToast?.("Đã tải biên bản Word (.docx).");
    } catch (e) {
      onToast?.("Không xuất được file Word: " + (e?.message || e));
    }
  }

  function handleExportPDF() {
    if (isIncompleteCheck) {
      onToast?.("Phiên thẩm định chưa hoàn tất nên không thể in biên bản chính thức.");
      return;
    }
    setTimeout(() => window.print(), 120);
  }

  async function handleCopyMarkdown() {
    const md = buildReportMarkdown(activeReport);
    const res = await copyToClipboard(md);
    onToast?.(res.ok ? "Đã sao chép báo cáo Markdown." : (res.error || "Không thể sao chép."));
  }

  async function handleCopyText(text, successMsg = "Đã sao chép gợi ý sửa.") {
    const res = await copyToClipboard(text);
    onToast?.(res.ok ? successMsg : (res.error || "Không thể sao chép."));
  }

  function toggleOkExpand(id) {
    setExpandedOkIds((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  const printableFindings = (activeReport?.findings || []).filter((f) => !isAffirmativeFinding(f));
  const matrix = activeReport?.matrix_summary || null;

  return (
    <div className="page-shell-wide">
      {fromHistory && onBackToHistory && (
        <div className="no-print" style={{ marginBottom: 10 }}>
          <button type="button" className="btn btn-ghost btn-xs" onClick={onBackToHistory}>
            <IconArrowLeft size={14} />
            <span>Quay lại Lịch sử</span>
          </button>
        </div>
      )}

      {/* Header bar */}
      <div className="workspace-header no-print">
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <h1 className="workspace-title">{check.title || "Kết quả kiểm tra đề"}</h1>
            {isIncompleteCheck ? (
              <span className="badge badge-blocker">{statusMeta.label}</span>
            ) : hasRealWarnings ? (
              <span className="badge badge-review">
                {counts.blocker + counts.review} câu cần xem
              </span>
            ) : (
              <span className="badge badge-ok">Đạt chuẩn</span>
            )}
          </div>
          <div className="workspace-meta">
            <span>{check.subject || "Đề thi"}{check.grade ? ` · Lớp ${check.grade}` : ""}</span>
            <span>·</span>
            <span className="tabular-nums">{questions.length} câu</span>
            {check.question_format && FORMAT_LABELS[check.question_format] && (
              <>
                <span>·</span>
                <span>{FORMAT_LABELS[check.question_format]}</span>
              </>
            )}
            <span>·</span>
            <span>{scanMeta.label}</span>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <div className="dropdown-wrap">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setExportOpen((v) => !v)}
              aria-expanded={exportOpen}
            >
              <IconDownload size={14} />
              <span>Xuất biên bản</span>
              <IconChevronDown size={14} />
            </button>

            {exportOpen && (
              <>
                <div style={{ position: "fixed", inset: 0, zIndex: 55 }} onClick={() => setExportOpen(false)} />
                <div className="dropdown-menu">
                  <button
                    type="button"
                    className="dropdown-item"
                    disabled={isIncompleteCheck}
                    onClick={() => { setExportOpen(false); handleExportWord(); }}
                  >
                    <IconFileText size={15} />
                    <span>Tải Word (.docx)</span>
                  </button>
                  <button
                    type="button"
                    className="dropdown-item"
                    disabled={isIncompleteCheck}
                    onClick={() => { setExportOpen(false); handleExportPDF(); }}
                  >
                    <IconPrinter size={15} />
                    <span>In / Xuất PDF</span>
                  </button>
                  <button
                    type="button"
                    className="dropdown-item"
                    onClick={() => { setExportOpen(false); handleCopyMarkdown(); }}
                  >
                    <IconCopy size={15} />
                    <span>Sao chép Markdown</span>
                  </button>
                </div>
              </>
            )}
          </div>

          <button type="button" className="btn btn-primary btn-sm" onClick={onReset}>
            <IconPlus size={14} />
            <span>Kiểm tra đề mới</span>
          </button>
        </div>
      </div>

      {/* Incomplete / AI coverage notices */}
      {isIncompleteCheck && (
        <div className="notice-banner notice-danger no-print" style={{ alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "flex-start", gap: 10, flex: 1, minWidth: 220 }}>
            <IconAlertTriangle size={16} />
            <div>
              Phiên kiểm tra chưa hoàn tất ({statusMeta.label}) — kết quả chưa đầy đủ và không dùng để phê duyệt đề thi.
            </div>
          </div>
          {onRerun && check.id && (
            <button
              type="button"
              className="btn btn-primary btn-xs"
              disabled={rerunning}
              onClick={() => onRerun(check.id)}
            >
              <IconRefresh size={13} />
              <span>{rerunning ? (rerunStatus || "Đang chạy lại...") : "Chạy lại thẩm định"}</span>
            </button>
          )}
        </div>
      )}

      {(skipBanners.length > 0 || scanMeta.deepDowngraded) && (
        <div className="notice-banner notice-warning no-print">
          <IconAlertTriangle size={16} />
          <div>
            <div style={{ fontWeight: 700, marginBottom: 2 }}>Lưu ý phạm vi phân tích AI</div>
            {scanMeta.deepDowngraded && (
              <div>
                Chế độ Chuyên sâu đã tự động hạ về 1 AI do hệ thống chưa cấu hình model đối chiếu thứ hai; kết quả hiện tại là phân tích từ 1 mô hình AI độc lập.
              </div>
            )}
            {skipBanners.map((item) => (
              <div key={item.code}>
                <strong>{item.count} câu:</strong> {item.message}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Clickable KPI Strip */}
      <div className="kpi-strip no-print">
        {issueCount > 0 && counts.ok > 0 && (
          <button
            type="button"
            className={`kpi-tile ${subView === "questions" && severityFilter === "issues" ? "active" : ""}`}
            onClick={() => { setSubView("questions"); onSeverityFilter("issues"); }}
          >
            <span className="kpi-tile-num">{issueCount}</span>
            <span className="kpi-tile-label">Cần chú ý</span>
          </button>
        )}

        <button
          type="button"
          className={`kpi-tile sev-blocker ${subView === "questions" && severityFilter === "blocker" ? "active" : ""}`}
          onClick={() => {
            setSubView("questions");
            onSeverityFilter(severityFilter === "blocker" ? "all" : "blocker");
          }}
        >
          <span className="kpi-tile-num" style={{ color: counts.blocker > 0 ? "var(--sev-blocker-solid)" : undefined }}>
            {counts.blocker}
          </span>
          <span className="kpi-tile-label">Cần sửa ngay</span>
        </button>

        <button
          type="button"
          className={`kpi-tile sev-review ${subView === "questions" && severityFilter === "review" ? "active" : ""}`}
          onClick={() => {
            setSubView("questions");
            onSeverityFilter(severityFilter === "review" ? "all" : "review");
          }}
        >
          <span className="kpi-tile-num" style={{ color: counts.review > 0 ? "var(--sev-review-solid)" : undefined }}>
            {counts.review}
          </span>
          <span className="kpi-tile-label">Nên xem lại</span>
        </button>

        {counts.hint > 0 && (
          <button
            type="button"
            className={`kpi-tile sev-hint ${subView === "questions" && severityFilter === "hint" ? "active" : ""}`}
            onClick={() => {
              setSubView("questions");
              onSeverityFilter(severityFilter === "hint" ? "all" : "hint");
            }}
          >
            <span className="kpi-tile-num" style={{ color: "var(--sev-hint-solid)" }}>
              {counts.hint}
            </span>
            <span className="kpi-tile-label">Lưu ý nhỏ</span>
          </button>
        )}

        <button
          type="button"
          className={`kpi-tile sev-ok ${subView === "questions" && severityFilter === "ok" ? "active" : ""}`}
          onClick={() => {
            setSubView("questions");
            onSeverityFilter(severityFilter === "ok" ? "all" : "ok");
          }}
        >
          <span className="kpi-tile-num" style={{ color: "var(--sev-ok-solid)" }}>
            {counts.ok}
          </span>
          <span className="kpi-tile-label">Đạt chuẩn</span>
        </button>

        <button
          type="button"
          className={`kpi-tile ${subView === "questions" && severityFilter === "all" ? "active" : ""}`}
          onClick={() => { setSubView("questions"); onSeverityFilter("all"); }}
        >
          <span className="kpi-tile-num">{questions.length}</span>
          <span className="kpi-tile-label">Tất cả câu</span>
        </button>
      </div>

      {/* Sub-view Switch: Chi tiết từng câu | Ma trận & Biên bản */}
      <div
        className="no-print"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
          marginBottom: 14,
        }}
      >
        <div className="segmented">
          <button
            type="button"
            className={`segmented-btn ${subView === "questions" ? "active" : ""}`}
            onClick={() => setSubView("questions")}
          >
            <IconFileText size={14} />
            <span>Chi tiết từng câu</span>
          </button>
          <button
            type="button"
            className={`segmented-btn ${subView === "report" ? "active" : ""}`}
            onClick={() => setSubView("report")}
          >
            <IconBarChart size={14} />
            <span>Ma trận &amp; Biên bản</span>
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {subView === "questions" && questions.length > 10 && (
            <div style={{ position: "relative", width: 210 }}>
              <span
                style={{
                  position: "absolute",
                  left: 10,
                  top: "50%",
                  transform: "translateY(-50%)",
                  color: "var(--ink-muted)",
                  display: "inline-flex",
                  pointerEvents: "none",
                }}
              >
                <IconSearch size={13} />
              </span>
              <input
                type="search"
                className="field-input"
                style={{ height: 32, paddingLeft: 30, fontSize: 12.5 }}
                value={questionQuery}
                onChange={(e) => setQuestionQuery(e.target.value)}
                placeholder="Tìm câu (vd: 12, vectơ)..."
                aria-label="Tìm câu hỏi"
              />
            </div>
          )}

          {subView === "questions" && (severityFilter !== "all" || questionQuery.trim()) && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "var(--ink-secondary)" }}>
              <span>
                Hiển thị <strong>{filteredQuestions.length}</strong>/{questions.length} câu
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => {
                  onSeverityFilter("all");
                  setQuestionQuery("");
                }}
              >
                Xem tất cả
              </button>
            </div>
          )}
        </div>
      </div>

      {/* SUB-VIEW 1: CHI TIẾT TỪNG CÂU */}
      {subView === "questions" && (
        <div className="question-list no-print">
          {filteredQuestions.length === 0 ? (
            <div className="surface-card surface-card-pad" style={{ textAlign: "center", padding: "36px 20px" }}>
              <div style={{ fontSize: 15, fontWeight: 700, color: "var(--ink-primary)", marginBottom: 6 }}>
                Không có câu hỏi nào trong mục này
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  onSeverityFilter("all");
                  setQuestionQuery("");
                }}
              >
                Xem tất cả ({questions.length} câu)
              </button>
            </div>
          ) : (
            filteredQuestions.map((q) => {
              const bucket = getQuestionBucket(q);
              const keepOpenForNoAnsCross = Number(check.has_answer) === 0 && Boolean(q.ai_cross_check);
              const isCleanOk = bucket === "ok" && !isIncompleteCheck && !keepOpenForNoAnsCross;
              const { qLabel, qContent } = parseQuestionLabelAndContent(q);
              const isExpanded = !isCleanOk || Boolean(expandedOkIds[q.id]);

              if (isCleanOk && !isExpanded) {
                const preview = String(qContent || "").replace(/\s+/g, " ").trim();
                const compactAns = formatCompactAnswerBadge(q.expected_answer);
                return (
                  <button
                    key={q.id}
                    type="button"
                    className="question-compact-row"
                    onClick={() => toggleOkExpand(q.id)}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1 }}>
                      <span className="question-num">{qLabel}</span>
                      <span
                        style={{
                          fontSize: 13.5,
                          color: "var(--ink-secondary)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {preview ? <MathText text={preview} inlineOnly /> : "(Câu hỏi chỉ gồm các phương án)"}
                      </span>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                      {compactAns && (
                        <span className="badge badge-neutral compact-ans-badge" style={{ fontSize: 11.5 }}>
                          ĐA: <MathText text={compactAns} inlineOnly />
                        </span>
                      )}
                      <span className="badge badge-ok" style={{ fontSize: 11.5 }}>
                        <IconCheck size={12} />
                        <span>Đạt chuẩn</span>
                      </span>
                      <IconChevronRight size={15} />
                    </div>
                  </button>
                );
              }

              const visibleFindings = (q.findings || []).filter(
                (f) => f && f.category !== "khong_kem_dap_an" && f.severity !== "info" && !isOkFindingDisplay(f)
              );
              const hasChoices = [q.opt_a, q.opt_b, q.opt_c, q.opt_d].some((o) => Boolean(o && String(o).trim()));
              const cardBucketClass = bucket === "blocker" ? "is-blocker" : bucket === "review" ? "is-review" : bucket === "hint" ? "is-hint" : "";

              return (
                <div key={q.id} className={`question-card ${cardBucketClass}`}>
                  <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10 }}>
                    <div style={{ display: "flex", alignItems: "flex-start", gap: 10, minWidth: 0, flex: 1 }}>
                      <span className="question-num" style={{ marginTop: 2 }}>{qLabel}</span>
                      <div
                        style={{
                          fontSize: 14.5,
                          color: qContent ? "var(--ink-primary)" : "var(--ink-muted)",
                          fontStyle: qContent ? "normal" : "italic",
                          lineHeight: 1.55,
                          whiteSpace: "pre-wrap",
                        }}
                      >
                        {qContent ? <MathText text={qContent} /> : "(Câu hỏi chỉ gồm các phương án lựa chọn)"}
                      </div>
                    </div>

                    {isCleanOk && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        onClick={() => toggleOkExpand(q.id)}
                        style={{ flexShrink: 0 }}
                      >
                        Thu gọn
                      </button>
                    )}
                  </div>

                  {/* Choices grid */}
                  {hasChoices && (
                    <div className="choices-grid">
                      {[
                        ["A", q.opt_a],
                        ["B", q.opt_b],
                        ["C", q.opt_c],
                        ["D", q.opt_d],
                      ].map(([letter, text]) => {
                        const isExpected = (q.expected_answer || "").toUpperCase() === letter;
                        return (
                          <div key={letter} className={`choice-item ${isExpected ? "is-expected" : ""}`}>
                            <span className="choice-letter">{letter}</span>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              {text ? <MathText text={text} /> : <em>(trống)</em>}
                            </div>
                            {isExpected && (
                              <span style={{ fontSize: 11, fontWeight: 700, color: "var(--sev-ok-text)", flexShrink: 0 }}>
                                Đáp án GV
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Expected answer for non-MCQ */}
                  {!hasChoices && q.expected_answer && String(q.expected_answer).trim() && (
                    <div
                      style={{
                        marginTop: 8,
                        padding: "7px 10px",
                        borderRadius: 8,
                        background: "var(--sev-ok-bg)",
                        border: "1px solid var(--sev-ok-border)",
                        color: "var(--sev-ok-text)",
                        fontSize: 13,
                        whiteSpace: "pre-wrap",
                      }}
                    >
                      <strong>Đáp án dự kiến:</strong> <MathText text={q.expected_answer} />
                    </div>
                  )}

                  {/* Cross-check summary (human-readable AI 1 / AI 2, raw model in tooltip) */}
                  {q.ai_cross_check && (() => {
                    const verb = hasChoices ? "chọn" : "gợi ý";
                    const cc = q.ai_cross_check;
                    return (
                      <div className="crosscheck-box">
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6, marginBottom: 4 }}>
                          <strong style={{ color: "var(--ink-primary)", fontSize: 12.5 }}>Đối chiếu độc lập 2 AI</strong>
                          {cc.expected_answer && (
                            <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                              Đáp án GV: <strong style={{ color: "var(--ink-primary)" }}><MathText text={cc.expected_answer} inlineOnly /></strong>
                            </span>
                          )}
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 16px" }}>
                          <span title={cc.primary_model}>
                            AI 1:{" "}
                            <strong style={{ color: "var(--ink-primary)" }}>
                              {cc.primary_answer ? (
                                <>{verb} <MathText text={cc.primary_answer} inlineOnly /></>
                              ) : "chưa kết luận"}
                            </strong>
                          </span>
                          <span title={cc.secondary_model}>
                            AI 2:{" "}
                            <strong style={{ color: "var(--ink-primary)" }}>
                              {cc.secondary_answer ? (
                                <>{verb} <MathText text={cc.secondary_answer} inlineOnly /></>
                              ) : "chưa kết luận"}
                            </strong>
                          </span>
                          {cc.adjudicator_verdict && (
                            <span>
                              Trọng tài:{" "}
                              <strong style={{ color: "var(--ink-primary)" }}>
                                {cc.adjudicator_verdict === "inconclusive"
                                  ? "chưa kết luận"
                                  : cc.adjudicator_verdict === "teacher_correct"
                                  ? "nghiêng về đáp án GV"
                                  : "nghiêng về đáp án khác"}
                              </strong>
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Findings */}
                  {visibleFindings.length === 0 ? (
                    isIncompleteCheck ? (
                      <div className="finding-item sev-review" style={{ fontSize: 13, color: "#92400e" }}>
                        Phiên thẩm định chưa hoàn tất nên câu hỏi này chưa có đánh giá đầy đủ.
                      </div>
                    ) : (
                      <div style={{ marginTop: 8, fontSize: 13, color: "var(--sev-ok-text)", display: "flex", alignItems: "center", gap: 6 }}>
                        <IconCheck size={14} />
                        <span>Chưa phát hiện bất thường.</span>
                      </div>
                    )
                  ) : (
                    visibleFindings.map((f) => {
                      const isBlocker = f.severity === "blocker" || f.severity === "error";
                      const isReview = f.severity === "review" || f.severity === "warning";
                      const badgeCls = isBlocker ? "badge-blocker" : isReview ? "badge-review" : "badge-hint";
                      const sevCls = isBlocker ? "sev-blocker" : isReview ? "sev-review" : "sev-hint";

                      return (
                        <div key={f.id} className={`finding-item ${sevCls}`}>
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 6 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                              <span className={`badge ${badgeCls}`}>{getSeverityLabel(f.severity)}</span>
                              <strong style={{ fontSize: 13.5, color: "var(--ink-primary)" }}>
                                {getFindingLabel(f)}
                              </strong>
                              <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                                · {getVerificationMethodLabel(f.verification_method)}
                              </span>
                            </div>

                            {/* Compact optional teacher decision buttons */}
                            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                              <button
                                type="button"
                                className={`btn btn-xs ${f.status === "confirmed" ? "btn-primary" : "btn-ghost"}`}
                                onClick={() => onReview(q.id, f.id, "confirmed")}
                                title="Đánh dấu đã xác nhận lỗi"
                              >
                                <IconCheck size={12} />
                                <span>{f.status === "confirmed" ? "Đã xác nhận" : "Xác nhận"}</span>
                              </button>
                              <button
                                type="button"
                                className={`btn btn-xs ${f.status === "rejected" ? "btn-secondary" : "btn-ghost"}`}
                                onClick={() => onReview(q.id, f.id, "rejected")}
                                title="Bác bỏ cảnh báo này"
                              >
                                <IconX size={12} />
                                <span>{f.status === "rejected" ? "Đã bác bỏ" : "Bác bỏ"}</span>
                              </button>
                            </div>
                          </div>

                          <div style={{ fontSize: 13.5, color: "var(--ink-primary)", lineHeight: 1.55, whiteSpace: "pre-wrap" }}>
                            <MathText text={f.evidence || f.title || "Cần giáo viên kiểm tra lại chi tiết câu hỏi."} />
                          </div>

                          {f.source_reference && (
                            <div style={{ fontSize: 12.5, color: "var(--ink-secondary)", marginTop: 6, whiteSpace: "pre-wrap" }}>
                              <strong>Nguồn đối chiếu:</strong> <MathText text={f.source_reference} inlineOnly />
                            </div>
                          )}

                          {f.fix_suggestion && (
                            <div className="finding-suggestion">
                              <div style={{ flex: 1, minWidth: 200, whiteSpace: "pre-wrap" }}>
                                <strong style={{ color: "var(--ink-secondary)" }}>Gợi ý sửa:</strong>{" "}
                                <MathText text={f.fix_suggestion} />
                              </div>
                              <button
                                type="button"
                                className="btn btn-ghost btn-xs"
                                onClick={() => handleCopyText(f.fix_suggestion)}
                                title="Sao chép gợi ý sửa"
                              >
                                <IconCopy size={13} />
                                <span>Sao chép</span>
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}

                  <QuestionCitations
                    citations={q.citations}
                    status={q.rag_status}
                    reason={q.rag_reason}
                  />
                </div>
              );
            })
          )}
        </div>
      )}

      {/* SUB-VIEW 2: MA TRẬN & BIÊN BẢN */}
      {subView === "report" && (
        <div className="no-print">
          {matrix && (() => {
            const cog = matrix.cognitive || {};
            const kinds = matrix.question_kinds || {};
            const kindLabels = [
              ["mcq", "Nhiều lựa chọn"],
              ["true_false", "Đúng - Sai"],
              ["short_answer", "Trả lời ngắn"],
              ["essay", "Tự luận"],
            ].filter(([k]) => (kinds[k] || 0) > 0);

            return (
              <div className="surface-card matrix-card">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                  <div style={{ fontSize: 15, fontWeight: 700, color: "var(--ink-primary)" }}>
                    Ma trận phân bố đề thi ({matrix.standard || "CV 7991/BGDĐT-GDTrH"})
                  </div>
                  <span className={`badge ${matrix.status === "balanced" ? "badge-ok" : "badge-review"}`}>
                    {matrix.status === "balanced" ? "Cân đối" : `${matrix.warnings?.length || 0} lưu ý cấu trúc`}
                  </span>
                </div>

                <div className="matrix-bars">
                  {[
                    ["biết", "Nhận biết", "40%", "#2563eb"],
                    ["hiểu", "Thông hiểu", "30%", "#7c3aed"],
                    ["vận dụng", "Vận dụng", "30%", "#059669"],
                  ].map(([key, label, target, color]) => {
                    const item = cog[key] || { count: 0, pct: 0 };
                    return (
                      <div key={key} className="matrix-bar-item">
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, color: "var(--ink-secondary)" }}>
                          <span>{label}</span>
                          <span>Chuẩn ~{target}</span>
                        </div>
                        <div className="tabular-nums" style={{ fontSize: 16, fontWeight: 800, color: "var(--ink-primary)", marginTop: 3 }}>
                          {item.pct}%{" "}
                          <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-muted)" }}>
                            ({item.count} câu)
                          </span>
                        </div>
                        <div className="matrix-bar-track">
                          <div className="matrix-bar-fill" style={{ width: `${Math.min(100, item.pct || 0)}%`, background: color }} />
                        </div>
                      </div>
                    );
                  })}
                </div>

                {(kindLabels.length > 0 || matrix.chapters?.length > 0) && (
                  <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 4, fontSize: 13, color: "var(--ink-secondary)" }}>
                    {kindLabels.length > 0 && (
                      <div>
                        <strong>Dạng thức:</strong>{" "}
                        {kindLabels.map(([k, lbl]) => `${lbl}: ${kinds[k]} câu`).join(" · ")}
                      </div>
                    )}
                    {matrix.chapters?.length > 0 && (
                      <div>
                        <strong>Độ phủ chương:</strong>{" "}
                        {matrix.chapters.map((c) => `Chương ${c.chapter_no} (${c.count} câu · ${c.pct}%)`).join(" · ")}
                      </div>
                    )}
                  </div>
                )}

                {matrix.warnings?.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 10 }}>
                    {matrix.warnings.map((w, idx) => (
                      <div key={w.code || idx} className="notice-banner notice-warning" style={{ marginBottom: 0, padding: "8px 12px", fontSize: 12.5 }}>
                        <div>
                          <strong>{w.title}:</strong> {w.detail}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}

          {/* Compact scope note if present */}
          {activeReport?.scope_note && (
            <div className="notice-banner notice-info" style={{ fontSize: 12.5 }}>
              <div>
                <strong>Phạm vi thẩm định:</strong> {activeReport.scope_note}
                {activeReport.ai_coverage && (
                  <span>
                    {" "}· AI đã kiểm {activeReport.ai_coverage.ai_checked ?? 0}/{activeReport.ai_coverage.total_questions ?? questions.length} câu.
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Collapsible aggregated SGK citations */}
          {Array.isArray(activeReport?.citations) && activeReport.citations.length > 0 && (
            <div className="drawer-box" style={{ marginBottom: 16 }}>
              <button
                type="button"
                className="drawer-trigger"
                onClick={() => setShowReportCitations((v) => !v)}
                aria-expanded={showReportCitations}
              >
                <span>Trích dẫn SGK đối chiếu toàn đề ({activeReport.citations.length})</span>
                {showReportCitations ? <IconChevronDown size={15} /> : <IconChevronRight size={15} />}
              </button>
              {showReportCitations && (
                <div className="drawer-body" style={{ gap: 8 }}>
                  {activeReport.citations.map((cit, idx) => (
                    <CitationBox key={getCitationKey(cit, idx)} c={cit} />
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Clean findings summary list */}
          <div className="surface-card surface-card-pad">
            <div style={{ fontSize: 15, fontWeight: 700, color: "var(--ink-primary)", marginBottom: 12 }}>
              Tổng hợp nhận xét theo từng câu
            </div>
            <FindingsList
              groupedFindings={groupedReportFindings}
              onCopyFix={(text) => handleCopyText(text)}
            />
          </div>
        </div>
      )}

      {/* OFFICIAL PRINT / PDF MINUTES (Always ready for window.print from either sub-view) */}
      <div className="print-only">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 16, textAlign: "center" }}>
          <div style={{ width: "45%" }}>
            <div style={{ fontSize: 12.5 }}>SỞ GIÁO DỤC VÀ ĐÀO TẠO</div>
            <div style={{ fontSize: 12.5, fontWeight: 700 }}>TRƯỜNG THPT ....................</div>
            <div style={{ fontSize: 12 }}>TỔ CHUYÊN MÔN: {(check.subject || "TIN HỌC").toUpperCase()}</div>
          </div>
          <div style={{ width: "55%" }}>
            <div style={{ fontSize: 12.5, fontWeight: 700 }}>CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</div>
            <div style={{ fontSize: 12.5, fontWeight: 700, textDecoration: "underline" }}>Độc lập - Tự do - Hạnh phúc</div>
            <div style={{ fontSize: 11.5, fontStyle: "italic", marginTop: 4 }}>
              Ngày {new Date().getDate()} tháng {new Date().getMonth() + 1} năm {new Date().getFullYear()}
            </div>
          </div>
        </div>

        <h2 style={{ fontSize: 16, fontWeight: 800, textAlign: "center", textTransform: "uppercase", margin: "12px 0 4px" }}>
          BIÊN BẢN THẨM ĐỊNH ĐỀ KIỂM TRA
        </h2>
        <div style={{ textAlign: "center", fontSize: 12.5, marginBottom: 14 }}>
          {check.title || `Đề kiểm tra ${check.subject || ""}`}
          {check.grade ? ` · Khối ${check.grade}` : ""} · Tổng số: {questions.length} câu
          {" "}· Đạt chuẩn: {counts.ok} · Nên xem lại: {counts.review} · Cần sửa ngay: {counts.blocker}
        </div>

        {printableFindings.length === 0 ? (
          <p style={{ fontSize: 12.5, marginBottom: 20 }}>
            Không phát hiện lỗi cần điều chỉnh. Đề kiểm tra đạt yêu cầu chuyên môn.
          </p>
        ) : (
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11.5, marginBottom: 20 }}>
            <thead>
              <tr>
                <th style={{ border: "1px solid #94a3b8", padding: 6, textAlign: "left", width: "10%" }}>Câu</th>
                <th style={{ border: "1px solid #94a3b8", padding: 6, textAlign: "left", width: "20%" }}>Mức độ &amp; Loại</th>
                <th style={{ border: "1px solid #94a3b8", padding: 6, textAlign: "left", width: "40%" }}>Nội dung phát hiện</th>
                <th style={{ border: "1px solid #94a3b8", padding: 6, textAlign: "left", width: "30%" }}>Gợi ý điều chỉnh</th>
              </tr>
            </thead>
            <tbody>
              {printableFindings.map((f, idx) => (
                <tr key={f.id || idx}>
                  <td style={{ border: "1px solid #94a3b8", padding: 6, verticalAlign: "top" }}>{formatQuestionLabel(f.ord)}</td>
                  <td style={{ border: "1px solid #94a3b8", padding: 6, verticalAlign: "top" }}>
                    <strong>{getSeverityLabel(f.severity)}</strong>
                    <div>{getFindingLabel(f)}</div>
                  </td>
                  <td style={{ border: "1px solid #94a3b8", padding: 6, verticalAlign: "top", whiteSpace: "pre-wrap" }}>
                    <MathText text={f.evidence || ""} />
                    {f.source_reference ? `\nNguồn: ${f.source_reference}` : ""}
                  </td>
                  <td style={{ border: "1px solid #94a3b8", padding: 6, verticalAlign: "top", whiteSpace: "pre-wrap" }}>
                    <MathText text={f.fix_suggestion || ""} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div style={{ display: "flex", justifyContent: "space-between", textAlign: "center", fontSize: 12, marginTop: 32 }}>
          <div style={{ width: "33%" }}>
            <strong>GIÁO VIÊN RA ĐỀ</strong>
            <div style={{ fontStyle: "italic", fontSize: 11 }}>(Ký và ghi rõ họ tên)</div>
            <div style={{ height: 60 }} />
            <div>.......................................</div>
          </div>
          <div style={{ width: "33%" }}>
            <strong>NGƯỜI PHẢN BIỆN</strong>
            <div style={{ fontStyle: "italic", fontSize: 11 }}>(Ký và ghi rõ họ tên)</div>
            <div style={{ height: 60 }} />
            <div>.......................................</div>
          </div>
          <div style={{ width: "33%" }}>
            <strong>TỔ TRƯỞNG CHUYÊN MÔN</strong>
            <div style={{ fontStyle: "italic", fontSize: 11 }}>(Ký và ghi rõ họ tên)</div>
            <div style={{ height: 60 }} />
            <div>.......................................</div>
          </div>
        </div>
      </div>
    </div>
  );
}
