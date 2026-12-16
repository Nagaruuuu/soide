import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import FindingsList from "../components/FindingsList.jsx";
import { api } from "../lib/api.js";
import { CitationBox } from "../components/CitationBox.jsx";
import { MOCK_SAMPLE_REPORT } from "../lib/sampleReport.js";
import {
  IconDownload,
  IconFileText,
  IconPrinter,
  IconCopy,
  IconChevronDown,
  IconAlertTriangle,
} from "../components/Icons.jsx";
import {
  getSeverityRank,
  isAffirmativeFinding,
  getCitationKey,
  getCheckStatusMeta,
  copyToClipboard,
  buildReportMarkdown,
} from "../lib/reportFindings.js";

// Standalone Report view (kept clean & modular for direct/sample usage).
export default function ReportPage({ checkId, onToast }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [currentId, setCurrentId] = useState(checkId);
  const [exportOpen, setExportOpen] = useState(false);
  const abortCtrlRef = useRef(null);

  useEffect(() => {
    setCurrentId(checkId);
  }, [checkId]);

  const loadReportData = useCallback(async () => {
    abortCtrlRef.current?.abort();
    const ctrl = new AbortController();
    abortCtrlRef.current = ctrl;

    setLoading(true);
    setLoadError("");
    try {
      if (currentId === "sample-demo") {
        setData(MOCK_SAMPLE_REPORT);
        return;
      }

      let activeId = currentId;
      if (!activeId) {
        const listRes = await api("/api/checks", { signal: ctrl.signal }).catch((err) => {
          if (err?.name === "AbortError") throw err;
          return { checks: [] };
        });
        if (ctrl.signal.aborted) return;
        activeId = (listRes.checks || [])[0]?.id;
      }
      if (activeId) {
        const res = await api(`/api/checks/${activeId}/report`, { signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        setData(res);
      } else {
        setData(null);
        setLoadError("Chưa có đề thi nào để lập báo cáo.");
      }
    } catch (e) {
      if (e?.name === "AbortError" || ctrl.signal.aborted) return;
      setData(null);
      setLoadError(e?.message || "Không tải được báo cáo.");
    } finally {
      if (!ctrl.signal.aborted) setLoading(false);
    }
  }, [currentId]);

  useEffect(() => {
    setExportOpen(false);
    loadReportData();
    return () => abortCtrlRef.current?.abort();
  }, [loadReportData]);

  useEffect(() => {
    if (!exportOpen) return;
    const onKeyDown = (e) => {
      if (e.key === "Escape") setExportOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [exportOpen]);

  const groupedFindings = useMemo(() => {
    const findings = data?.findings || [];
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
  }, [data]);

  async function handleCopyMarkdown() {
    const res = await copyToClipboard(buildReportMarkdown(data));
    onToast?.(res.ok ? "Đã sao chép báo cáo Markdown." : (res.error || "Không thể sao chép."));
  }

  async function handleExportWord() {
    if (!data) return;
    if (data.check?.status && data.check.status !== "done") {
      onToast?.("Phiên thẩm định chưa hoàn tất nên không thể xuất biên bản chính thức.");
      return;
    }
    try {
      const { downloadReportDocx } = await import("../lib/exportDocx.js");
      const subject = String(data.check?.subject || "DeThi").replace(/\s+/g, "_");
      const fileName = `Bien_ban_tham_dinh_${subject}_${new Date().toISOString().slice(0, 10)}.docx`;
      await downloadReportDocx(data, fileName);
      onToast?.("Đã tải biên bản Word (.docx).");
    } catch (e) {
      onToast?.("Không xuất được file Word: " + (e?.message || e));
    }
  }

  function handleExportPDF() {
    if (data?.check?.status && data.check.status !== "done") {
      onToast?.("Phiên thẩm định chưa hoàn tất nên không thể in biên bản chính thức.");
      return;
    }
    setTimeout(() => window.print(), 120);
  }

  if (loading) {
    return (
      <div className="page-shell-wide">
        <div className="skeleton" style={{ height: 320 }} />
      </div>
    );
  }

  if (loadError || !data) {
    return (
      <div className="page-shell-wide" style={{ textAlign: "center", paddingTop: 48 }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: "var(--ink-primary)", marginBottom: 12 }}>
          {loadError || "Chưa có dữ liệu báo cáo."}
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={loadReportData}>Thử lại</button>
      </div>
    );
  }

  const check = data.check || {};
  const summary = data.summary || {};
  const isIncompleteCheck = Boolean(check.status && check.status !== "done");
  const statusMeta = getCheckStatusMeta(check.status);
  const qs = summary.question_stats || null;
  const blockerCount = qs ? qs.errors : (summary.severity_counts?.blocker ?? summary.blocker_count ?? summary.confirmed ?? 0);
  const reviewCount = qs ? qs.warnings : (summary.severity_counts?.review ?? summary.review_count ?? summary.pending ?? 0);
  const totalQuestions = qs?.total ?? (summary.total_questions ?? (check.question_count || groupedFindings.length || 0));
  const okCount = Math.max(0, totalQuestions - blockerCount - reviewCount);

  return (
    <div className="page-shell-wide">
      <div className="workspace-header no-print">
        <div>
          <h1 className="workspace-title">{check.title || "Báo cáo thẩm định đề"}</h1>
          <div className="workspace-meta">
            <span>{check.subject || "Đề thi"}{check.grade ? ` · Lớp ${check.grade}` : ""}</span>
            <span>·</span>
            <span>{totalQuestions} câu</span>
          </div>
        </div>

        <div className="dropdown-wrap">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setExportOpen((v) => !v)}>
            <IconDownload size={14} />
            <span>Xuất biên bản</span>
            <IconChevronDown size={14} />
          </button>
          {exportOpen && (
            <>
              <div style={{ position: "fixed", inset: 0, zIndex: 55 }} onClick={() => setExportOpen(false)} />
              <div className="dropdown-menu">
                <button type="button" className="dropdown-item" disabled={isIncompleteCheck} onClick={() => { setExportOpen(false); handleExportWord(); }}>
                  <IconFileText size={15} />
                  <span>Tải Word (.docx)</span>
                </button>
                <button type="button" className="dropdown-item" disabled={isIncompleteCheck} onClick={() => { setExportOpen(false); handleExportPDF(); }}>
                  <IconPrinter size={15} />
                  <span>In / Xuất PDF</span>
                </button>
                <button type="button" className="dropdown-item" onClick={() => { setExportOpen(false); handleCopyMarkdown(); }}>
                  <IconCopy size={15} />
                  <span>Sao chép Markdown</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {data.is_sample && (
        <div className="sample-warning">
          <strong>BÁO CÁO MẪU.</strong> Dữ liệu minh họa giao diện, không phải kết quả thẩm định thật.
        </div>
      )}

      {isIncompleteCheck && (
        <div className="notice-banner notice-danger">
          <IconAlertTriangle size={16} />
          <div>Phiên thẩm định chưa hoàn tất ({statusMeta.label}) — không dùng để phê duyệt đề thi.</div>
        </div>
      )}

      <div className="kpi-strip">
        <div className="kpi-tile"><span className="kpi-tile-num" style={{ color: "var(--sev-ok-solid)" }}>{okCount}</span><span className="kpi-tile-label">Đạt chuẩn</span></div>
        <div className="kpi-tile"><span className="kpi-tile-num" style={{ color: "var(--sev-review-solid)" }}>{reviewCount}</span><span className="kpi-tile-label">Nên xem lại</span></div>
        <div className="kpi-tile"><span className="kpi-tile-num" style={{ color: "var(--sev-blocker-solid)" }}>{blockerCount}</span><span className="kpi-tile-label">Cần sửa ngay</span></div>
      </div>

      {Array.isArray(data.citations) && data.citations.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          {data.citations.map((cit, idx) => (
            <CitationBox key={getCitationKey(cit, idx)} c={cit} />
          ))}
        </div>
      )}

      <div className="surface-card surface-card-pad">
        <FindingsList
          groupedFindings={groupedFindings}
          onCopyFix={async (text) => {
            const res = await copyToClipboard(text);
            onToast?.(res.ok ? "Đã sao chép gợi ý sửa." : (res.error || "Không thể sao chép."));
          }}
        />
      </div>
    </div>
  );
}
