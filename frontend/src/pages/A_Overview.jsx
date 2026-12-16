import React, { useEffect, useState, useRef, useCallback } from "react";
import { api } from "../lib/api.js";
import { getCheckStatusMeta } from "../lib/reportFindings.js";
import {
  IconFileText,
  IconArrowRight,
  IconTrash,
  IconBarChart,
  IconPlus,
} from "../components/Icons.jsx";

const SUBJECT_COLORS = {
  "Toán": { bg: "#e0f2fe", fg: "#0284c7" },
  "Tin học": { bg: "#f3e8ff", fg: "#7e22ce" },
  "Ngữ văn": { bg: "#fef3c7", fg: "#b45309" },
  "Tiếng Anh": { bg: "#dcfce7", fg: "#15803d" },
  "Vật lý": { bg: "#e0e7ff", fg: "#4338ca" },
  "Vật lí": { bg: "#e0e7ff", fg: "#4338ca" },
  "Hóa học": { bg: "#fce7f3", fg: "#be185d" },
  "Sinh học": { bg: "#d1fae5", fg: "#047857" },
  "Lịch sử": { bg: "#ffedd5", fg: "#c2410c" },
  "Địa lý": { bg: "#cffafe", fg: "#0e7490" },
  "Địa lí": { bg: "#cffafe", fg: "#0e7490" },
  "GDCD": { bg: "#f1f5f9", fg: "#334155" },
};
function subjectStyle(sub) {
  return SUBJECT_COLORS[sub] || { bg: "#f1f5f9", fg: "#475569" };
}

export default function HistoryPage({ onNewCheck, onSelectCheck, onGoToReport, onCheckDeleted, onToast }) {
  const [checks, setChecks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const abortCtrlRef = useRef(null);

  const loadChecks = useCallback(async () => {
    abortCtrlRef.current?.abort();
    const ctrl = new AbortController();
    abortCtrlRef.current = ctrl;
    setLoading(true);
    setLoadError("");
    try {
      const res = await api("/api/checks", { signal: ctrl.signal });
      if (ctrl.signal.aborted) return;
      setChecks(res.checks || []);
    } catch (err) {
      if (err?.name === "AbortError" || ctrl.signal.aborted) return;
      setChecks([]);
      setLoadError(err?.message || "Không tải được lịch sử kiểm tra. Vui lòng thử lại.");
    } finally {
      if (!ctrl.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadChecks();
    return () => {
      abortCtrlRef.current?.abort();
    };
  }, [loadChecks]);

  async function handleDelete(id, e) {
    e.stopPropagation();
    if (!window.confirm("Thầy/Cô có chắc chắn muốn xóa bài kiểm tra này khỏi lịch sử?")) return;
    try {
      await api(`/api/checks/${id}`, { method: "DELETE" });
      onCheckDeleted?.(id);
      onToast?.("Đã xóa đề thi khỏi lịch sử.");
      loadChecks();
    } catch (err) {
      onToast?.("Lỗi khi xóa: " + err.message);
    }
  }

  return (
    <div className="spec-container" style={{ maxWidth: 860 }}>
      {/* Header */}
      <div
        className="card"
        style={{
          padding: "20px 24px",
          marginBottom: 20,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 14,
        }}
      >
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 800, color: "#111827" }}>
            Lịch sử Phản biện Chéo Đề thi
          </h1>
          <p style={{ fontSize: 13, color: "#6b7280", marginTop: 2 }}>
            Hồ sơ các bài kiểm tra đã được thẩm định độc lập · AI đồng hành hỗ trợ, giáo viên phê duyệt.
          </p>
        </div>

        <button className="btn btn-primary btn-sm" onClick={onNewCheck}>
          <IconPlus size={15} />
          <span>Kiểm tra đề mới</span>
        </button>
      </div>

      {/* History List */}
      <div className="card">
        <div className="card-header">
          <span className="card-title">
            <IconFileText size={17} />
            <span>Tất cả các lần kiểm tra ({checks.length})</span>
          </span>
        </div>

        <div className="card-body" style={{ padding: checks.length && !loadError ? 0 : 32 }}>
          {loading ? (
            <div style={{ padding: 20, display: "flex", flexDirection: "column", gap: 10 }}>
              <div className="skeleton" style={{ height: 48 }} />
              <div className="skeleton" style={{ height: 48 }} />
              <div className="skeleton" style={{ height: 48 }} />
            </div>
          ) : loadError ? (
            <div style={{ textAlign: "center", padding: "36px 20px" }}>
              <div style={{ fontSize: 32, marginBottom: 10 }}>⚠️</div>
              <div style={{ fontSize: 15.5, fontWeight: 700, color: "#dc2626", marginBottom: 8 }}>
                {loadError}
              </div>
              <button type="button" className="btn btn-primary btn-sm" onClick={loadChecks}>
                Thử lại
              </button>
            </div>
          ) : checks.length === 0 ? (
            <div style={{ textAlign: "center", padding: "40px 20px" }}>
              <div style={{ fontSize: 36, marginBottom: 10 }}>📂</div>
              <div style={{ fontSize: 16, fontWeight: 700, color: "#111827", marginBottom: 6 }}>
                Chưa có lịch sử kiểm tra đề
              </div>
              <p style={{ fontSize: 13.5, color: "#6b7280", marginBottom: 18 }}>
                Hãy chuyển sang trang "Kiểm tra đề" để bắt đầu soi lỗi đề thi đầu tiên.
              </p>
              <button className="btn btn-primary" onClick={onNewCheck}>
                <span>Bắt đầu kiểm tra đề</span>
              </button>
            </div>
          ) : (
            <div>
              {checks.map((c) => {
                const statusMeta = getCheckStatusMeta(c.status);
                const isDone = c.status === "done";
                return (
                  <div
                    key={c.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "16px 20px",
                      borderBottom: "1px solid #f3f4f6",
                      transition: "var(--transition)",
                      flexWrap: "wrap",
                      gap: 12,
                    }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = "#f9fafb")}
                    onMouseLeave={(e) => (e.currentTarget.style.background = "#ffffff")}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                      <div
                        style={{
                          width: 42,
                          height: 42,
                          borderRadius: 8,
                          background: subjectStyle(c.subject).bg,
                          color: subjectStyle(c.subject).fg,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          fontWeight: 800,
                          fontSize: 14,
                        }}
                      >
                        {c.subject ? c.subject.slice(0, 1) : "Đ"}
                      </div>

                      <div>
                        <div style={{ fontSize: 15, fontWeight: 700, color: "#111827" }}>
                          {c.title || "Bài kiểm tra"}
                        </div>
                        <div style={{ fontSize: 12.5, color: "#6b7280", marginTop: 2 }}>
                          Môn: <strong>{c.subject || "Toán"}</strong> {c.grade ? `(Lớp ${c.grade})` : ""} •{" "}
                          <strong>{c.question_count ?? "?"}</strong> câu •{" "}
                          {new Date(c.created_at).toLocaleString("vi-VN", {
                            hour: "2-digit",
                            minute: "2-digit",
                            day: "2-digit",
                            month: "2-digit",
                          })}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <span
                        style={{
                          fontSize: 11.5,
                          fontWeight: 700,
                          padding: "3px 8px",
                          borderRadius: 4,
                          background: statusMeta.bg,
                          color: statusMeta.color,
                          border: `1px solid ${statusMeta.border}`,
                        }}
                      >
                        {isDone ? "✓ " : c.status === "failed" ? "✕ " : ""}
                        {statusMeta.label}
                      </span>

                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={!isDone}
                        title={isDone ? "Xem báo cáo thẩm định" : `Chưa thể xem báo cáo (${statusMeta.label})`}
                        onClick={() => isDone && onGoToReport(c.id)}
                      >
                        <IconBarChart size={14} />
                        <span>Xem báo cáo</span>
                      </button>

                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => onSelectCheck(c.id)}
                      >
                        <span>Soi lại câu</span>
                        <IconArrowRight size={13} />
                      </button>

                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ color: "#ef4444" }}
                        title="Xóa đề này"
                        onClick={(e) => handleDelete(c.id, e)}
                      >
                        <IconTrash size={15} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
