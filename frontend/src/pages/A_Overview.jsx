import React, { useEffect, useState, useRef, useCallback, useMemo } from "react";
import { api } from "../lib/api.js";
import { getCheckStatusMeta } from "../lib/reportFindings.js";
import {
  IconTrash,
  IconPlus,
  IconChevronRight,
  IconSearch,
  IconAlertTriangle,
  IconFileText,
} from "../components/Icons.jsx";

const SUBJECT_COLORS = {
  "Toán": { bg: "#eff6ff", fg: "#1d4ed8" },
  "Tin học": { bg: "#f5f3ff", fg: "#6d28d9" },
  "Ngữ văn": { bg: "#fffbeb", fg: "#b45309" },
  "Tiếng Anh": { bg: "#ecfdf5", fg: "#047857" },
  "Vật lý": { bg: "#eef2ff", fg: "#4338ca" },
  "Vật lí": { bg: "#eef2ff", fg: "#4338ca" },
  "Hóa học": { bg: "#fdf2f8", fg: "#be185d" },
  "Sinh học": { bg: "#ecfdf5", fg: "#047857" },
  "Lịch sử": { bg: "#fff7ed", fg: "#c2410c" },
  "Địa lý": { bg: "#ecfeff", fg: "#0e7490" },
  "Địa lí": { bg: "#ecfeff", fg: "#0e7490" },
  "GDCD": { bg: "#f1f5f9", fg: "#334155" },
};

function subjectStyle(sub) {
  return SUBJECT_COLORS[sub] || { bg: "#f1f5f9", fg: "#475569" };
}

function statusBadgeClass(status) {
  if (status === "done") return "badge-ok";
  if (status === "failed") return "badge-blocker";
  if (status === "created") return "badge-neutral";
  return "badge-review";
}

export default function HistoryPage({ onNewCheck, onSelectCheck, onCheckDeleted, onToast }) {
  const [checks, setChecks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [query, setQuery] = useState("");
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
      setLoadError(err?.message || "Không tải được lịch sử kiểm tra.");
    } finally {
      if (!ctrl.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadChecks();
    return () => abortCtrlRef.current?.abort();
  }, [loadChecks]);

  async function handleDelete(id, e) {
    e.stopPropagation();
    if (!window.confirm("Xóa bài kiểm tra này khỏi lịch sử?")) return;
    try {
      await api(`/api/checks/${id}`, { method: "DELETE" });
      onCheckDeleted?.(id);
      onToast?.("Đã xóa khỏi lịch sử.");
      loadChecks();
    } catch (err) {
      onToast?.("Lỗi khi xóa: " + err.message);
    }
  }

  const filteredChecks = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return checks;
    return checks.filter((c) =>
      `${c.title || ""} ${c.subject || ""} ${c.grade || ""}`.toLowerCase().includes(q)
    );
  }, [checks, query]);

  return (
    <div className="page-shell-wide">
      <div className="workspace-header">
        <div>
          <h1 className="hero-title" style={{ fontSize: 22 }}>Lịch sử kiểm tra</h1>
          <p className="hero-subtitle" style={{ marginTop: 3 }}>
            {checks.length} đề thi đã lưu · Nhấn vào bất kỳ đề nào để xem kết quả và xuất biên bản.
          </p>
        </div>

        <button type="button" className="btn btn-primary btn-sm" onClick={onNewCheck}>
          <IconPlus size={15} />
          <span>Kiểm tra đề mới</span>
        </button>
      </div>

      {checks.length > 5 && (
        <div style={{ position: "relative", marginBottom: 14, maxWidth: 340 }}>
          <span
            style={{
              position: "absolute",
              left: 11,
              top: "50%",
              transform: "translateY(-50%)",
              color: "var(--ink-muted)",
              display: "inline-flex",
              pointerEvents: "none",
            }}
          >
            <IconSearch size={15} />
          </span>
          <input
            type="search"
            className="field-input"
            style={{ paddingLeft: 34 }}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Tìm theo tên đề hoặc môn học..."
          />
        </div>
      )}

      <div className="surface-card" style={{ overflow: "hidden" }}>
        {loading ? (
          <div style={{ padding: 18, display: "flex", flexDirection: "column", gap: 10 }}>
            <div className="skeleton" style={{ height: 52 }} />
            <div className="skeleton" style={{ height: 52 }} />
            <div className="skeleton" style={{ height: 52 }} />
          </div>
        ) : loadError ? (
          <div style={{ textAlign: "center", padding: "40px 20px" }}>
            <div style={{ color: "var(--sev-blocker-solid)", marginBottom: 8, display: "inline-flex" }}>
              <IconAlertTriangle size={24} />
            </div>
            <div style={{ fontSize: 14.5, fontWeight: 700, color: "var(--ink-primary)", marginBottom: 12 }}>
              {loadError}
            </div>
            <button type="button" className="btn btn-primary btn-sm" onClick={loadChecks}>
              Thử lại
            </button>
          </div>
        ) : checks.length === 0 ? (
          <div style={{ textAlign: "center", padding: "44px 20px" }}>
            <div style={{ color: "var(--ink-muted)", marginBottom: 10, display: "inline-flex" }}>
              <IconFileText size={28} />
            </div>
            <div style={{ fontSize: 15.5, fontWeight: 700, color: "var(--ink-primary)", marginBottom: 6 }}>
              Chưa có lịch sử kiểm tra
            </div>
            <p style={{ fontSize: 13.5, color: "var(--ink-secondary)", marginBottom: 16 }}>
              Tải tệp hoặc dán nội dung đề thi để bắt đầu.
            </p>
            <button type="button" className="btn btn-primary btn-sm" onClick={onNewCheck}>
              Kiểm tra đề đầu tiên
            </button>
          </div>
        ) : filteredChecks.length === 0 ? (
          <div style={{ textAlign: "center", padding: "32px 20px", color: "var(--ink-secondary)", fontSize: 14 }}>
            Không tìm thấy đề phù hợp với "{query}".
          </div>
        ) : (
          <div>
            {filteredChecks.map((c) => {
              const statusMeta = getCheckStatusMeta(c.status);
              const subColor = subjectStyle(c.subject);
              return (
                <div
                  key={c.id}
                  className="history-row"
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectCheck(c.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectCheck(c.id);
                    }
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0, flex: 1 }}>
                    <div
                      className="history-avatar"
                      style={{ background: subColor.bg, color: subColor.fg }}
                    >
                      {c.subject ? c.subject.slice(0, 1) : "Đ"}
                    </div>

                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 14.5,
                          fontWeight: 700,
                          color: "var(--ink-primary)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {c.title || "Đề kiểm tra"}
                      </div>
                      <div style={{ fontSize: 12.5, color: "var(--ink-secondary)", marginTop: 2 }}>
                        {c.subject || "Đề thi"}{c.grade ? ` · Lớp ${c.grade}` : ""} ·{" "}
                        <span className="tabular-nums">{c.question_count ?? "?"} câu</span> ·{" "}
                        <span>{c.level_expect === "deep" ? "Chuyên sâu" : "Tiêu chuẩn"}</span> ·{" "}
                        {new Date(c.created_at).toLocaleString("vi-VN", {
                          hour: "2-digit",
                          minute: "2-digit",
                          day: "2-digit",
                          month: "2-digit",
                        })}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                    <span className={`badge ${statusBadgeClass(c.status)}`}>
                      {statusMeta.label}
                    </span>

                    <button
                      type="button"
                      className="btn btn-danger-ghost btn-xs"
                      title="Xóa đề này"
                      aria-label={`Xóa ${c.title || "đề"}`}
                      onClick={(e) => handleDelete(c.id, e)}
                    >
                      <IconTrash size={15} />
                    </button>

                    <span style={{ color: "var(--ink-muted)", display: "inline-flex" }}>
                      <IconChevronRight size={16} />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
