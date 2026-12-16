import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import FindingsList from "../components/FindingsList.jsx";
import { api } from "../lib/api.js";
import { IconCopy } from "../components/Icons.jsx";
import { CitationBox } from "../components/CitationBox.jsx";
import { MOCK_SAMPLE_REPORT } from "../lib/sampleReport.js";
import {
  getSeverityRank,
  isAffirmativeFinding,
  getCitationKey,
  getCheckStatusMeta,
  getVerificationMethodLabel,
  isLlmVerificationMethod,
  formatQuestionLabel,
  summarizeAiSkipReasonsMap,
  copyToClipboard,
} from "../lib/reportFindings.js";

const exportMenuItemStyle = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  width: "100%",
  padding: "10px 14px",
  background: "#fff",
  border: "none",
  borderBottom: "1px solid #f1f5f9",
  fontSize: 13.5,
  fontWeight: 600,
  color: "#1e293b",
  cursor: "pointer",
  textAlign: "left",
};

function modalSeverityColors(severity) {
  if (severity === "blocker" || severity === "error") return { bg: "#fee2e2", color: "#dc2626" };
  if (severity === "review" || severity === "warning") return { bg: "#ffedd5", color: "#ea580c" };
  if (severity === "hint" || severity === "info") return { bg: "#eff6ff", color: "#2563eb" };
  return { bg: "#ecfdf5", color: "#16a34a" };
}

export default function ReportPage({ checkId, onToast }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [currentId, setCurrentId] = useState(checkId);
  const [verifyingFinding, setVerifyingFinding] = useState(null);
  const [editingFinding, setEditingFinding] = useState(null);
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
        // Không có đề nào: báo rỗng trung thực, KHÔNG dùng số liệu mẫu
        setData(null);
        setLoadError("Chưa có đề thi nào để lập báo cáo. Hãy tạo đề mới ở trang Kiểm tra đề.");
      }
    } catch (e) {
      if (e?.name === "AbortError" || ctrl.signal.aborted) return;
      // Lỗi API: hiện lỗi + nút thử lại, KHÔNG fallback báo cáo mẫu
      setData(null);
      setLoadError(e?.message || "Không tải được báo cáo. Kiểm tra mạng/server rồi thử lại.");
    } finally {
      if (!ctrl.signal.aborted) setLoading(false);
    }
  }, [currentId]);

  useEffect(() => {
    setVerifyingFinding(null);
    setEditingFinding(null);
    setExportOpen(false);
    loadReportData();
    return () => {
      abortCtrlRef.current?.abort();
    };
  }, [loadReportData]);

  useEffect(() => {
    if (!exportOpen && !verifyingFinding && !editingFinding) return;
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        setExportOpen(false);
        setVerifyingFinding(null);
        setEditingFinding(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [exportOpen, verifyingFinding, editingFinding]);

  // Gom findings theo câu (f.ord) — giữ đúng thứ tự xuất hiện, câu không số gom nhóm "Khác"
  // Khai báo HOOK ở đầu component TRƯỚC mọi return có điều kiện để tuân thủ React Rules of Hooks
  const groupedFindings = useMemo(() => {
    const findings = data?.findings || [];
    const groups = [];
    const map = new Map();

    findings.forEach((f) => {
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

      // Cập nhật mức độ nặng nhất & tiêu đề chính từ finding nặng nhất (bỏ qua finding khẳng định đúng)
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
    });

    return groups;
  }, [data]);

  async function handleCopyMarkdown() {
    if (!data) return;
    const c = data.check || {};
    const s = data.summary || {};
    const qs = s.question_stats || {};
    const findingsList = (data.findings || []).filter((f) => !isAffirmativeFinding(f));
    const totalQuestions = qs.total ?? (s.total_questions ?? 0);
    const reviewCount = qs.warnings ?? s.severity_counts?.review ?? s.review_count ?? s.pending ?? 0;
    const blockerCount = qs.errors ?? s.severity_counts?.blocker ?? s.blocker_count ?? s.confirmed ?? 0;
    const okCount = s.question_stats
      ? Math.max(0, totalQuestions - blockerCount - reviewCount)
      : (s.ok_questions ?? Math.max(0, totalQuestions - blockerCount - reviewCount));

    let md = `# BÁO CÁO KIỂM TRA ĐỀ — SOI ĐỀ AI\n\n`;
    if (c.status && c.status !== "done") {
      md += `> **CẢNH BÁO:** Phiên thẩm định chưa hoàn tất hoặc bị lỗi (trạng thái: ${getCheckStatusMeta(c.status).label}) — kết quả chưa đầy đủ.\n\n`;
    }
    md += `- **Đề thi:** ${c.title || "Đề kiểm tra"}\n`;
    md += `- **Môn học:** ${c.subject || "Tin học"} ${c.grade ? `· Lớp ${c.grade}` : ""}\n`;
    if (data.scope_note) md += `- **Phạm vi thẩm định:** ${data.scope_note}\n`;
    md += `- **Thời gian xuất:** ${new Date().toLocaleString("vi-VN")}\n\n`;
    md += `## THỐNG KÊ TỔNG QUAN\n`;
    md += `- Tổng số câu hỏi: ${totalQuestions} câu\n`;
    md += `- Chưa phát hiện lỗi: ${okCount} câu\n`;
    md += `- Cần xem lại (mức Nên xem): ${reviewCount} câu\n`;
    md += `- Có dấu hiệu sai (mức Chặn lại): ${blockerCount} câu\n`;
    if (data.ai_coverage) {
      md += `- Độ phủ phân tích AI: ${data.ai_coverage.ai_checked ?? 0}/${data.ai_coverage.total_questions ?? totalQuestions} câu\n`;
      if (data.ai_coverage.cross_check?.checked) {
        const cc = data.ai_coverage.cross_check;
        md += `- Đối chiếu chéo 2 AI: ${cc.checked}/${data.ai_coverage.total_questions} câu; ${(cc.disagreements || 0) + (cc.mismatches || 0) + (cc.partial || 0) + (cc.model_errors || 0)} câu có tín hiệu lệch; ${cc.adjudicated || 0} câu được trọng tài xem.\n`;
      }
    }
    md += "\n";

    if (data.matrix_summary) {
      const m = data.matrix_summary;
      const cog = m.cognitive || {};
      md += `## MA TRẬN & PHÂN BỐ ĐỀ THI (${m.standard || "CV 7991/BGDĐT-GDTrH"})\n`;
      md += `- Trạng thái: ${m.status === "balanced" ? "Cân đối" : `${m.warnings?.length || 0} lưu ý cấu trúc`}\n`;
      md += `- Nhận biết: ${cog["biết"]?.pct ?? 0}% (${cog["biết"]?.count ?? 0} câu) · Thông hiểu: ${cog["hiểu"]?.pct ?? 0}% (${cog["hiểu"]?.count ?? 0} câu) · Vận dụng: ${cog["vận dụng"]?.pct ?? 0}% (${cog["vận dụng"]?.count ?? 0} câu)\n`;
      if (m.warnings?.length) {
        m.warnings.forEach((w) => {
          md += `- Lưu ý: **${w.title}** — ${w.detail}\n`;
        });
      }
      md += "\n";
    }

    md += `## DANH SÁCH CHI TIẾT CẢNH BÁO\n\n`;
    if (!findingsList.length) {
      md += `_Không phát hiện vấn đề cần điều chỉnh._\n\n`;
    } else {
      findingsList.forEach((f) => {
        md += `### ${formatQuestionLabel(f.ord)}: ${f.title || (f.severity === "blocker" ? "Đáp án có thể sai" : "Cần xem lại")}\n`;
        if (f.expected_answer || f.suggested_answer) {
          md += `- **Đáp án dự kiến:** ${f.expected_answer || "Chưa có"}. **Giải độc lập:** ${f.suggested_answer || "Chưa có"}\n`;
        }
        if (f.evidence) md += `- **Lý do:** ${f.evidence}\n`;
        if (f.source_reference) md += `- **Nguồn đối chiếu:** ${f.source_reference}\n`;
        if (f.fix_suggestion) md += `- **Gợi ý sửa:** ${f.fix_suggestion}\n`;
        md += `\n`;
      });
    }

    if (Array.isArray(data.citations) && data.citations.length > 0) {
      md += `## TRÍCH DẪN SGK ĐỐI CHIẾU (${data.citations.length})\n\n`;
      data.citations.forEach((cit) => {
        const pageStr = cit.page != null ? ` · tr.${cit.page}${cit.page_source === "real" ? "" : " (ước lượng)"}` : "";
        md += `- **${cit.title || "Tài liệu"}**${cit.chapter ? ` — ${cit.chapter}` : ""}${pageStr}\n`;
        if (cit.text_source === "ocr") {
          md += `  - _Lưu ý: Nội dung lấy từ bản OCR, có thể sai chính tả._\n`;
        }
        if (cit.content) {
          md += `  > ${String(cit.content).replace(/\r?\n/g, "\n  > ")}\n`;
        }
      });
      md += "\n";
    }

    const res = await copyToClipboard(md);
    if (res.ok) {
      onToast?.("Đã sao chép Báo cáo (Markdown) vào Clipboard!");
    } else {
      onToast?.(res.error || "Không thể sao chép Báo cáo vào Clipboard.");
    }
  }

  async function handleExportWord() {
    if (!data) return;
    if (data.check?.status && data.check.status !== "done") {
      onToast?.("Phiên thẩm định chưa hoàn tất nên không thể xuất biên bản phê duyệt chính thức.");
      return;
    }
    try {
      // Nạp động: thư viện DOCX chỉ tải khi người dùng thực sự bấm xuất.
      const { downloadReportDocx } = await import("../lib/exportDocx.js");
      const c = data.check || {};
      const subject = String(c.subject || "TinHoc").replace(/\s+/g, "_");
      const fileName = `Bien_ban_duyet_de_${subject}_${new Date().toISOString().slice(0, 10)}.docx`;
      await downloadReportDocx(data, fileName);
      onToast?.("Đã xuất file Word (.docx) Biên bản phản biện thành công!");
    } catch (e) {
      onToast?.("Không xuất được file Word: " + (e?.message || e));
    }
  }

  function handleExportPDF() {
    if (data?.check?.status && data.check.status !== "done") {
      onToast?.("Phiên thẩm định chưa hoàn tất nên không thể in biên bản phê duyệt chính thức.");
      return;
    }
    onToast?.("Đang chuẩn bị trang in / xuất PDF...");
    setTimeout(() => {
      window.print();
    }, 200);
  }

  if (loading) {
    return (
      <div className="spec-container" style={{ maxWidth: 860 }}>
        <div className="skeleton" style={{ height: 420, borderRadius: 20 }} />
      </div>
    );
  }

  if (loadError || !data) {
    return (
      <div className="spec-container" style={{ maxWidth: 860, textAlign: "center", padding: "48px 24px" }}>
        <div style={{ fontSize: 16, fontWeight: 700, color: "#ff4d4f", marginBottom: 8 }}>
          {loadError || "Chưa có dữ liệu báo cáo."}
        </div>
        <button className="btn btn-primary" onClick={loadReportData}>Thử lại</button>
      </div>
    );
  }

  const activeData = data;
  const check = activeData.check || {};
  const summary = activeData.summary || {};
  const isIncompleteCheck = Boolean(check.status && check.status !== "done");
  const statusMeta = getCheckStatusMeta(check.status);

  // Compute stat counts — ưu tiên lấy từ question_stats (đồng bộ cùng nguồn)
  const qs = summary.question_stats || null;
  const blockerCount = qs
    ? qs.errors
    : (summary.severity_counts?.blocker
      ?? (summary.blocker_count !== undefined
        ? summary.blocker_count
        : (summary.confirmed !== undefined ? summary.confirmed : 0)));
  const reviewCount = qs
    ? qs.warnings
    : (summary.severity_counts?.review
      ?? (summary.review_count !== undefined
        ? summary.review_count
        : (summary.pending !== undefined ? summary.pending : 0)));
  // Câu chưa phát hiện lỗi: là câu không có lỗi nghiêm trọng (blocker) và không cần xem lại (review).
  // Các câu chỉ có gợi ý nhẹ (hint) không tính là lỗi, vẫn thuộc nhóm Đạt chuẩn.
  const totalQuestions = qs?.total ?? (summary.total_questions ?? (check.question_count || groupedFindings.length || 0));
  const okCount = Math.max(0, totalQuestions - blockerCount - reviewCount);

  const hasWarnings = (reviewCount + blockerCount) > 0;
  const aiSkipItems = summarizeAiSkipReasonsMap(activeData.ai_coverage?.skip_reasons);

  return (
    <div className="spec-container" style={{ maxWidth: 880 }}>
      {/* Top Action Bar: dropdown Xuất báo cáo (gọn, không choán chỗ) */}
      <div
        className="no-print"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: 12,
          marginBottom: 16,
          flexWrap: "wrap",
        }}
      >
        <div style={{ position: "relative" }}>
          <button
            className="btn btn-secondary btn-sm"
            onClick={() => setExportOpen((v) => !v)}
            title="Xuất báo cáo"
            style={{ fontWeight: 700 }}
          >
            <span>📥 Xuất báo cáo ▾</span>
          </button>
          {exportOpen && (
            <>
              <div
                style={{ position: "fixed", inset: 0, zIndex: 998 }}
                onClick={() => setExportOpen(false)}
              />
              <div
                style={{
                  position: "absolute", right: 0, top: "calc(100% + 6px)", zIndex: 999,
                  background: "#fff", border: "1px solid #e2e8f0", borderRadius: 10,
                  boxShadow: "0 10px 30px rgba(0,0,0,0.12)", minWidth: 240, overflow: "hidden",
                }}
              >
                <button
                  disabled={isIncompleteCheck}
                  onClick={() => { setExportOpen(false); handleExportWord(); }}
                  title={isIncompleteCheck ? "Không thể xuất biên bản phê duyệt khi phiên thẩm định chưa hoàn tất" : "Xuất file Word (.docx) cho tổ chuyên môn"}
                  style={{
                    ...exportMenuItemStyle,
                    opacity: isIncompleteCheck ? 0.5 : 1,
                    cursor: isIncompleteCheck ? "not-allowed" : "pointer",
                  }}
                >
                  <span>📄 Xuất Word (.docx){isIncompleteCheck ? " (Chưa hoàn tất)" : ""}</span>
                </button>
                <button
                  disabled={isIncompleteCheck}
                  onClick={() => { setExportOpen(false); handleExportPDF(); }}
                  title={isIncompleteCheck ? "Không thể in biên bản phê duyệt khi phiên thẩm định chưa hoàn tất" : "Xuất PDF hoặc In biên bản duyệt đề"}
                  style={{
                    ...exportMenuItemStyle,
                    opacity: isIncompleteCheck ? 0.5 : 1,
                    cursor: isIncompleteCheck ? "not-allowed" : "pointer",
                  }}
                >
                  <span>🖨️ In / Xuất PDF{isIncompleteCheck ? " (Chưa hoàn tất)" : ""}</span>
                </button>
                <button
                  onClick={() => { setExportOpen(false); handleCopyMarkdown(); }}
                  title="Sao chép Markdown"
                  style={{ ...exportMenuItemStyle, borderBottom: "none" }}
                >
                  <span>📋 Sao chép Markdown</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Main Elevated Report Card */}
      <div className="spec-card report-spec-card">
        {/* Official Header for Print / PDF Export */}
        <div className="print-only" style={{ marginBottom: 24, textAlign: "center" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 16 }}>
            <div style={{ textAlign: "center", width: "45%" }}>
              <div style={{ fontSize: 13 }}>SỞ GIÁO DỤC VÀ ĐÀO TẠO</div>
              <div style={{ fontSize: 13, fontWeight: "bold" }}>TRƯỜNG THPT ....................</div>
              <div style={{ fontSize: 12 }}>TỔ CHUYÊN MÔN: {check.subject?.toUpperCase() || "TIN HỌC"}</div>
            </div>
            <div style={{ textAlign: "center", width: "55%" }}>
              <div style={{ fontSize: 13, fontWeight: "bold" }}>CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</div>
              <div style={{ fontSize: 13, fontWeight: "bold", textDecoration: "underline" }}>Độc lập - Tự do - Hạnh phúc</div>
              <div style={{ fontSize: 12, fontStyle: "italic", marginTop: 4 }}>
                Ngày {new Date().getDate()} tháng {new Date().getMonth() + 1} năm {new Date().getFullYear()}
              </div>
            </div>
          </div>
          <h2 style={{ fontSize: 18, fontWeight: "bold", textTransform: "uppercase", margin: "14px 0 4px 0" }}>
            BIÊN BẢN HỌP THẨM ĐỊNH VÀ PHẢN BIỆN ĐỀ THI
          </h2>
          <div style={{ fontSize: 12, fontStyle: "italic", color: "#444" }}>
            (Theo Chương trình GDPT 2018 - Định dạng cấu trúc trắc nghiệm mới)
          </div>
          <div style={{ fontSize: 13, fontWeight: 600, marginTop: 8, color: "#111" }}>
            {check.title || `Đề kiểm tra ${check.subject || "Tin học"}`}
            {check.grade ? ` · Khối ${check.grade}` : ""} · Tổng số: {totalQuestions} câu
          </div>
        </div>

        {/* Top Header Row */}
        <div
          className="no-print"
          style={{
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            marginBottom: 20,
            gap: 16,
          }}
        >
          {/* Left Title & Subtitle */}
          <div>
            <h1
              style={{
                fontSize: "24px",
                fontWeight: 800,
                color: "#111827",
                marginBottom: "4px",
                letterSpacing: "-0.02em",
              }}
            >
              Báo cáo Phản biện Chéo Đề thi
            </h1>
            <div style={{ fontSize: "14.5px", color: "#6b7280", fontWeight: 500 }}>
              {check.title ? `${check.title} · ${totalQuestions} câu` : `Đề kiểm tra ${check.subject || "Tin học"} ${check.grade || ""} · ${totalQuestions} câu`} · Trợ lý phản biện chéo hỗ trợ giáo viên
              {activeData.ai_coverage?.cross_check?.checked
                ? ` · Đã đối chiếu chéo ${activeData.ai_coverage.cross_check.checked}/${activeData.ai_coverage.total_questions} câu`
                : ""}
            </div>
          </div>

          {/* Right Action Badge */}
          <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 8 }}>
            {isIncompleteCheck ? (
              <div
                style={{
                  padding: "4px 14px",
                  borderRadius: 9999,
                  background: statusMeta.bg,
                  color: statusMeta.color,
                  border: `1px solid ${statusMeta.border}`,
                  fontSize: "12.5px",
                  fontWeight: 700,
                }}
              >
                ⚠ {statusMeta.label}
              </div>
            ) : hasWarnings ? (
              <div
                style={{
                  padding: "4px 14px",
                  borderRadius: 9999,
                  background: "#fff1eb",
                  color: "#ea580c",
                  fontSize: "12.5px",
                  fontWeight: 700,
                  letterSpacing: "-0.01em",
                }}
              >
                Có cảnh báo
              </div>
            ) : (
              <div
                style={{
                  padding: "4px 14px",
                  borderRadius: 9999,
                  background: "#ecfdf5",
                  color: "#16a34a",
                  fontSize: "12.5px",
                  fontWeight: 700,
                }}
              >
                ✓ Đạt chuẩn
              </div>
            )}
          </div>
        </div>

        {/* Cảnh báo báo cáo mẫu */}
        {activeData.is_sample && (
          <div className="sample-warning">
            <strong>BÁO CÁO MẪU — DỮ LIỆU GIẢ.</strong> Dùng để xem giao diện. Không phải kết quả kiểm tra thật, các trích dẫn trong báo cáo này không lấy từ sách nào.
          </div>
        )}

        {/* Cảnh báo phiên thẩm định chưa hoàn tất / thất bại */}
        {isIncompleteCheck && (
          <div
            style={{
              marginBottom: 16,
              padding: "12px 14px",
              borderRadius: 10,
              background: "#fef2f2",
              border: "1px solid #fecaca",
              color: "#991b1b",
              fontSize: 13,
              lineHeight: 1.55,
              fontWeight: 600,
            }}
          >
            ⚠️ Phiên thẩm định chưa hoàn tất hoặc bị lỗi (trạng thái: {statusMeta.label}) — kết quả chưa đầy đủ và KHÔNG dùng để phê duyệt đề thi chính thức. Thầy/Cô vui lòng chạy lại thẩm định.
          </div>
        )}

        {/* Phạm vi thẩm định & Độ phủ AI */}
        {(activeData.scope_note || activeData.ai_coverage) && (
          <div
            style={{
              marginBottom: 16,
              padding: "12px 14px",
              borderRadius: 10,
              border: "1px solid #e2e8f0",
              background: "#f8fafc",
              fontSize: 12.5,
              color: "#334155",
              lineHeight: 1.55,
            }}
          >
            {activeData.scope_note && (
              <div style={{ marginBottom: activeData.ai_coverage ? 6 : 0 }}>
                <strong>Phạm vi thẩm định:</strong> {activeData.scope_note}
              </div>
            )}
            {activeData.ai_coverage && (
              <div>
                <strong>Độ phủ phân tích AI:</strong>{" "}
                {activeData.ai_coverage.ai_checked ?? 0}/{activeData.ai_coverage.total_questions ?? totalQuestions} câu đã kiểm tra AI
                {activeData.ai_coverage.ai_skipped > 0 ? ` (${activeData.ai_coverage.ai_skipped} câu chưa dùng AI)` : ""}
                {activeData.ai_coverage.cross_check?.checked > 0 && (
                  <>
                    {" · "}
                    <strong>Đối chiếu chéo 2 AI:</strong> {activeData.ai_coverage.cross_check.checked}/{activeData.ai_coverage.total_questions} câu
                    {activeData.ai_coverage.cross_check.adjudicated > 0
                      ? ` (${activeData.ai_coverage.cross_check.adjudicated} câu có trọng tài xem)`
                      : ""}
                  </>
                )}
              </div>
            )}
            {aiSkipItems.length > 0 && (
              <ul style={{ margin: "6px 0 0 18px", padding: 0, color: "#92400e" }}>
                {aiSkipItems.map((item) => (
                  <li key={item.code}>
                    <strong>{item.count} câu:</strong> {item.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Ma trận & Cấu trúc toàn đề (CV 7991/BGDĐT-GDTrH) */}
        {activeData?.matrix_summary && (() => {
          const m = activeData.matrix_summary;
          const cog = m.cognitive || {};
          const kinds = m.question_kinds || {};
          const kindLabels = [
            ["mcq", "Nhiều lựa chọn"],
            ["true_false", "Đúng - Sai"],
            ["short_answer", "Trả lời ngắn"],
            ["essay", "Tự luận"],
          ].filter(([k]) => (kinds[k] || 0) > 0);
          return (
            <div
              style={{
                marginTop: 4,
                marginBottom: 18,
                padding: "14px 16px",
                borderRadius: 10,
                border: "1px solid #e5e7eb",
                background: "#f8fafc",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
                <div style={{ fontSize: 14, fontWeight: 700, color: "#0f172a" }}>
                  Ma trận &amp; Phân bố đề thi ({m.standard || "CV 7991/BGDĐT-GDTrH"})
                </div>
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    padding: "2px 8px",
                    borderRadius: 999,
                    background: m.status === "balanced" ? "#dcfce7" : "#ffedd5",
                    color: m.status === "balanced" ? "#166534" : "#9a3412",
                  }}
                >
                  {m.status === "balanced" ? "Cân đối" : `${m.warnings?.length || 0} lưu ý cấu trúc`}
                </span>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, marginBottom: 10 }}>
                {[
                  ["biết", "Nhận biết", "40%", "#2563eb"],
                  ["hiểu", "Thông hiểu", "30%", "#7c3aed"],
                  ["vận dụng", "Vận dụng", "30%", "#059669"],
                ].map(([key, label, target, color]) => {
                  const item = cog[key] || { count: 0, pct: 0 };
                  return (
                    <div key={key} style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 8, padding: "8px 10px" }}>
                      <div style={{ fontSize: 12, color: "#64748b", display: "flex", justifyContent: "space-between" }}>
                        <span>{label}</span>
                        <span>Chuẩn ~{target}</span>
                      </div>
                      <div style={{ fontSize: 16, fontWeight: 700, color, marginTop: 2 }}>
                        {item.pct}% <span style={{ fontSize: 12, fontWeight: 500, color: "#475569" }}>({item.count} câu)</span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {kindLabels.length > 0 && (
                <div style={{ fontSize: 12.5, color: "#475569", marginBottom: m.chapters?.length || m.warnings?.length ? 8 : 0 }}>
                  <strong>Dạng thức:</strong>{" "}
                  {kindLabels.map(([k, lbl]) => `${lbl}: ${kinds[k]} câu`).join(" · ")}
                </div>
              )}

              {m.chapters?.length > 0 && (
                <div style={{ fontSize: 12.5, color: "#475569", marginBottom: m.warnings?.length ? 8 : 0 }}>
                  <strong>Độ phủ chương:</strong>{" "}
                  {m.chapters.map((c) => `Chương ${c.chapter_no} (${c.count} câu - ${c.pct}%)`).join(" · ")}
                </div>
              )}

              {m.warnings?.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6 }}>
                  {m.warnings.map((w, idx) => (
                    <div
                      key={w.code || idx}
                      style={{
                        fontSize: 12.5,
                        padding: "6px 10px",
                        borderRadius: 6,
                        background: w.severity === "review" ? "#fff7ed" : "#fefce8",
                        border: `1px solid ${w.severity === "review" ? "#fed7aa" : "#fef08a"}`,
                        color: "#7c2d12",
                      }}
                    >
                      <strong>{w.title}:</strong> {w.detail}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })()}

        {/* 3 KPI Metrics Row */}
        <div className="report-kpi-grid" style={{ marginBottom: 18 }}>
          {/* Column 1: Chưa phát hiện lỗi */}
          <div>
            <div
              className="kpi-num"
              style={{
                fontSize: "32px",
                fontWeight: 800,
                color: "#16a34a",
                lineHeight: 1.1,
                fontFamily: "var(--font-sans)",
              }}
            >
              {okCount}
            </div>
            <div className="kpi-label" style={{ fontSize: "13.5px", color: "#4b5563", marginTop: 6, fontWeight: 500 }}>
              Chưa phát hiện lỗi
            </div>
          </div>

          {/* Column 2: Cần xem lại */}
          <div>
            <div
              className="kpi-num"
              style={{
                fontSize: "32px",
                fontWeight: 800,
                color: "#ea580c",
                lineHeight: 1.1,
                fontFamily: "var(--font-sans)",
              }}
            >
              {reviewCount}
            </div>
            <div className="kpi-label" style={{ fontSize: "13.5px", color: "#4b5563", marginTop: 6, fontWeight: 500 }}>
              Nên kiểm tra lại
            </div>
          </div>

          {/* Column 3: Có dấu hiệu sai */}
          <div>
            <div
              className="kpi-num"
              style={{
                fontSize: "32px",
                fontWeight: 800,
                color: "#dc2626",
                lineHeight: 1.1,
                fontFamily: "var(--font-sans)",
              }}
            >
              {blockerCount}
            </div>
            <div className="kpi-label" style={{ fontSize: "13.5px", color: "#4b5563", marginTop: 6, fontWeight: 500 }}>
              Cần sửa ngay
            </div>
          </div>
        </div>

        {/* Citations from SGK / BYOD */}
        {Array.isArray(data?.citations) && data.citations.length > 0 && (
          <div style={{ marginBottom: 18 }}>
            <div className="citations-title" style={{ marginBottom: 8 }}>
              Trích dẫn SGK đối chiếu ({data.citations.length})
            </div>
            {data.citations.map((cit, idx) => (
              <CitationBox key={getCitationKey(cit, idx)} c={cit} />
            ))}
          </div>
        )}

        {/* Findings List (Gom theo từng câu) */}
        <FindingsList groupedFindings={groupedFindings} onVerify={setVerifyingFinding} onEdit={setEditingFinding} />

        {/* Signatures for Print / PDF Export */}
        <div className="print-only" style={{ marginTop: 40, paddingTop: 20, borderTop: "1px solid #ccc" }}>
          <div style={{ display: "flex", justifyContent: "space-between", textAlign: "center", fontSize: 12 }}>
            <div style={{ width: "33%" }}>
              <strong>GIÁO VIÊN RA ĐỀ</strong>
              <div style={{ fontStyle: "italic", fontSize: 11 }}>(Ký và ghi rõ họ tên)</div>
              <div style={{ height: 65 }} />
              <div>.......................................</div>
            </div>
            <div style={{ width: "33%" }}>
              <strong>NGƯỜI PHẢN BIỆN</strong>
              <div style={{ fontStyle: "italic", fontSize: 11 }}>(Ký và ghi rõ họ tên)</div>
              <div style={{ height: 65 }} />
              <div>.......................................</div>
            </div>
            <div style={{ width: "33%" }}>
              <strong>TỔ TRƯỞNG CHUYÊN MÔN</strong>
              <div style={{ fontStyle: "italic", fontSize: 11 }}>(Ký và ghi rõ họ tên)</div>
              <div style={{ height: 65 }} />
              <div>.......................................</div>
            </div>
          </div>
        </div>
      </div>

      {/* Modal 1: Xem cách kiểm chứng */}
      {verifyingFinding && (() => {
        const badgeStyle = modalSeverityColors(verifyingFinding.severity);
        const showAiBanner = isLlmVerificationMethod(verifyingFinding.verification_method);
        return (
          <div
            style={{
              position: "fixed",
              inset: 0,
              background: "rgba(15, 23, 42, 0.4)",
              backdropFilter: "blur(4px)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              zIndex: 1000,
              padding: 20,
            }}
            onClick={() => setVerifyingFinding(null)}
          >
            <div
              className="spec-card"
              style={{
                maxWidth: 580,
                width: "100%",
                maxHeight: "90vh",
                overflowY: "auto",
                padding: 28,
                margin: 0,
                boxShadow: "0 25px 50px -12px rgba(0,0,0,0.25)",
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span
                    style={{
                      padding: "3px 10px",
                      borderRadius: 9999,
                      background: badgeStyle.bg,
                      color: badgeStyle.color,
                      fontSize: 12.5,
                      fontWeight: 700,
                    }}
                  >
                    {formatQuestionLabel(verifyingFinding.ord)}
                  </span>
                  <h3 style={{ fontSize: 17, fontWeight: 800, color: "#111827" }}>
                    Phương pháp kiểm chứng
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setVerifyingFinding(null)}
                  style={{ background: "none", border: "none", fontSize: 18, color: "#6b7280", cursor: "pointer" }}
                >
                  ✕
                </button>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 12, fontSize: 14, color: "#374151" }}>
                {/* Box giải thích cơ chế giải mù độc lập — chỉ hiện khi phát hiện đến từ AI (llm-suggest) */}
                {showAiBanner && (
                  <div
                    style={{
                      background: "#f0fdf4",
                      border: "1px solid #bbf7d0",
                      borderRadius: 10,
                      padding: "12px 14px",
                      fontSize: "12.5px",
                      color: "#166534",
                      lineHeight: 1.55,
                    }}
                  >
                    <div style={{ fontWeight: 800, marginBottom: 4, display: "flex", alignItems: "center", gap: 6 }}>
                      <span>🛡️ Cơ chế Giải Mù Độc Lập &amp; Hạn Chế Tối Đa Ảo Giác AI:</span>
                    </div>
                    AI tự động giải bài độc lập mà <strong>không đọc trước đáp án</strong> của giáo viên, loại trừ thiên kiến xác nhận và hạn chế tối đa ảo giác AI. Thầy/Cô giữ toàn quyền phán quyết chuyên môn.
                  </div>
                )}

                <div style={{ padding: 12, background: "#f8fafc", borderRadius: 10, border: "1px solid #e2e8f0" }}>
                  <strong>Phương thức đối chiếu:</strong>
                  <p style={{ marginTop: 4, color: "#0284c7", fontWeight: 600 }}>
                    {getVerificationMethodLabel(verifyingFinding.verification_method)}
                  </p>
                </div>

                <div>
                  <strong>Dẫn chứng đối chiếu:</strong>
                  <p style={{ marginTop: 4, color: "#4b5563", lineHeight: 1.6, whiteSpace: "pre-wrap" }}>
                    {verifyingFinding.evidence || "Không có dẫn chứng bổ sung."}
                  </p>
                </div>

                {verifyingFinding.source_reference && (
                  <div style={{ padding: 10, background: "#f8fafc", borderRadius: 8, border: "1px solid #e2e8f0", fontSize: 13 }}>
                    <strong>Nguồn đối chiếu:</strong>{" "}
                    <span style={{ color: "#334155", whiteSpace: "pre-wrap" }}>{verifyingFinding.source_reference}</span>
                  </div>
                )}

                {verifyingFinding.fix_suggestion && (
                  <div style={{ padding: 12, background: "#ecfdf5", borderRadius: 10, border: "1px solid #a7f3d0" }}>
                    <strong style={{ color: "#065f46" }}>Khuyến nghị sư phạm:</strong>
                    <p style={{ marginTop: 4, color: "#047857", lineHeight: 1.6, whiteSpace: "pre-wrap" }}>
                      {verifyingFinding.fix_suggestion}
                    </p>
                  </div>
                )}
              </div>

              <div style={{ marginTop: 20, textAlign: "right" }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => setVerifyingFinding(null)}
                >
                  Đã hiểu
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Modal 2: Sửa đề */}
      {editingFinding && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(15, 23, 42, 0.4)",
            backdropFilter: "blur(4px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 1000,
            padding: 20,
          }}
          onClick={() => setEditingFinding(null)}
        >
          <div
            className="spec-card"
            style={{
              maxWidth: 580,
              width: "100%",
              maxHeight: "90vh",
              overflowY: "auto",
              padding: 28,
              margin: 0,
              boxShadow: "0 25px 50px -12px rgba(0,0,0,0.25)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span
                  style={{
                    padding: "3px 10px",
                    borderRadius: 9999,
                    background: "#eff6ff",
                    color: "#2563eb",
                    fontSize: 12.5,
                    fontWeight: 700,
                  }}
                >
                  {formatQuestionLabel(editingFinding.ord)}
                </span>
                <h3 style={{ fontSize: 17, fontWeight: 800, color: "#111827" }}>
                  Trợ lý sửa đề thi
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setEditingFinding(null)}
                style={{ background: "none", border: "none", fontSize: 18, color: "#6b7280", cursor: "pointer" }}
              >
                ✕
              </button>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div>
                <label style={{ fontSize: 13, fontWeight: 700, color: "#374151" }}>Gợi ý điều chỉnh:</label>
                <div
                  style={{
                    marginTop: 6,
                    padding: "12px 14px",
                    background: "#f8fafc",
                    border: "1px solid #cbd5e1",
                    borderRadius: 10,
                    fontSize: 14,
                    color: "#1e293b",
                    lineHeight: 1.6,
                    whiteSpace: "pre-wrap",
                  }}
                >
                  {editingFinding.fix_suggestion || "Đổi đáp án đúng hoặc bổ sung ngữ cảnh chuẩn cho câu hỏi."}
                </div>
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 10 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setEditingFinding(null)}
                >
                  Đóng
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={async () => {
                    const fallbackFix = editingFinding.fix_suggestion || "Đổi đáp án đúng hoặc bổ sung ngữ cảnh chuẩn cho câu hỏi.";
                    const res = await copyToClipboard(fallbackFix);
                    if (res.ok) {
                      onToast?.("Đã sao chép gợi ý sửa!");
                      setEditingFinding(null);
                    } else {
                      onToast?.(res.error || "Không thể sao chép gợi ý sửa.");
                    }
                  }}
                >
                  <IconCopy size={14} />
                  <span>Sao chép gợi ý sửa</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
