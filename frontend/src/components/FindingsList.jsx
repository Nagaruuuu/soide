import React from "react";
import { isAffirmativeFinding } from "../lib/reportFindings.js";

// Danh sách câu hỏi + finding trong báo cáo. Tách khỏi trang để E_Report chỉ
// còn phần khung/KPI/xuất file; component này nhận dữ liệu đã gom nhóm.
export default function FindingsList({ groupedFindings, onVerify, onEdit }) {
  return (
  <div style={{ display: "flex", flexDirection: "column" }}>
            {groupedFindings.map((g, groupIdx) => {
              const issueItems = (g.items || []).filter((item) => !isAffirmativeFinding(item));
              const hasRealIssues = issueItems.length > 0;
              const isBlocker = hasRealIssues && (g.highestSeverity === "blocker" || g.highestSeverity === "error");
              const isReview = hasRealIssues && (g.highestSeverity === "review" || g.highestSeverity === "warning");
              const isHint = hasRealIssues && !isBlocker && !isReview;
              const pillBg = isBlocker ? "#fee2e2" : isReview ? "#ffedd5" : isHint ? "#eff6ff" : "#ecfdf5";
              const pillColor = isBlocker ? "#dc2626" : isReview ? "#ea580c" : isHint ? "#2563eb" : "#16a34a";
              const groupHeaderTitle = !hasRealIssues
                ? "Đạt chuẩn — Chưa phát hiện vấn đề"
                : (g.mainTitle || (isBlocker ? "Cần sửa ngay" : isReview ? "Nên kiểm tra lại" : "Lưu ý nhỏ"));
  
              return (
                <React.Fragment key={g.key || groupIdx}>
                  <div style={{ padding: "4px 0" }}>
                    {/* Header 1 lần duy nhất: Pill Câu N + Pill mức nặng nhất + Cognitive level + Tiêu đề */}
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        marginBottom: 8,
                        flexWrap: "wrap",
                      }}
                    >
                      <span
                        style={{
                          padding: "3px 10px",
                          borderRadius: 9999,
                          background: pillBg,
                          color: pillColor,
                          fontSize: "12.5px",
                          fontWeight: 700,
                        }}
                      >
                        {g.ord !== undefined && g.ord !== null ? `Câu ${g.ord}` : "Khác"}
                      </span>
  
                      <span
                        style={{
                          padding: "2.5px 8px",
                          borderRadius: 6,
                          background: pillBg,
                          color: pillColor,
                          fontSize: "11.5px",
                          fontWeight: 700,
                        }}
                      >
                        {isBlocker ? "Cần sửa ngay" : isReview ? "Nên kiểm tra lại" : isHint ? "Lưu ý nhỏ" : "Đạt chuẩn"}
                      </span>
  
                      {g.cognitiveLevel && (() => {
                        const lvl = String(g.cognitiveLevel).trim().toLowerCase();
                        const style =
                          lvl === "van_dung_cao" || lvl === "vận dụng cao"
                            ? { bg: "#f3e8ff", color: "#7e22ce", label: "Vận dụng cao" }
                            : lvl === "van_dung" || lvl === "vận dụng"
                            ? { bg: "#fef3c7", color: "#b45309", label: "Vận dụng" }
                            : lvl === "hieu" || lvl === "hiểu" || lvl === "thông hiểu"
                            ? { bg: "#ecfdf5", color: "#047857", label: "Thông hiểu" }
                            : { bg: "#e0f2fe", color: "#0369a1", label: "Nhận biết" };
                        return (
                          <span
                            style={{
                              padding: "2.5px 10px",
                              borderRadius: 9999,
                              background: style.bg,
                              color: style.color,
                              fontSize: "11.5px",
                              fontWeight: 700,
                            }}
                          >
                            {style.label}
                          </span>
                        );
                      })()}
  
                      <span
                        style={{
                          fontSize: "16px",
                          fontWeight: 700,
                          color: "#111827",
                        }}
                      >
                        {groupHeaderTitle}
                      </span>
                    </div>
  
                    {/* Hướng dẫn giáo viên khi nội dung chưa đủ để đánh giá */}
                    {g.items.some((item) => item.category === "noi_dung_chua_du") && (
                      <div
                        style={{
                          margin: "8px 0 10px 0",
                          padding: "10px 14px",
                          background: "#fffbeb",
                          border: "1px solid #fde68a",
                          borderRadius: 8,
                          fontSize: "13px",
                          color: "#92400e",
                          lineHeight: 1.5,
                        }}
                      >
                        <strong style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                          <span>💡 Hướng dẫn bổ sung nội dung:</span>
                        </strong>
                        <div>
                          Nội dung câu hỏi hiện chưa đủ để SOI ĐỀ AI tiến hành thẩm định. Thầy/cô vui lòng bổ sung đầy đủ nội dung câu hỏi, các phương án lựa chọn A/B/C/D (nếu là trắc nghiệm) và đáp án dự kiến (nếu có).
                        </div>
                      </div>
                    )}
  
                    {/* 1 dòng đáp án dự kiến & Giải độc lập (nếu có) */}
                    {(g.expectedAnswer || g.suggestedAnswer) && (() => {
                      const isAnswerIssue = issueItems.some((item) =>
                        /dap_an|solver|ai_cross|ai_solution|ai_wrong_key|ai_multiple_true|ai_no_true/.test(String(item.category || ""))
                      );
                      const showIndependent = Boolean(g.suggestedAnswer) || (hasRealIssues && isAnswerIssue);
                      return (
                        <div
                          style={{
                            fontSize: "14px",
                            color: "#1f2937",
                            marginBottom: 10,
                            lineHeight: 1.55,
                          }}
                        >
                          Đáp án dự kiến: <strong>{g.expectedAnswer || "Chưa có"}</strong>.
                          {showIndependent && (
                            <>
                              {" "}Kết quả giải độc lập:{" "}
                              <strong>{g.suggestedAnswer || "Chưa có"}</strong>.
                            </>
                          )}
                        </div>
                      );
                    })()}
  
                    {/* Danh sách gạch đầu dòng — mỗi issue 1 dòng (bỏ qua finding ok) */}
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 4 }}>
                      {issueItems.length === 0 ? (
                        <div style={{ color: "#16a34a", fontSize: "13.5px", padding: "6px 0" }}>
                          ✓ Câu hỏi đạt chuẩn, chưa phát hiện vấn đề cần điều chỉnh.
                        </div>
                      ) : (
                        issueItems.map((item, itemIdx) => {
                          const itemIsBlocker = item.severity === "blocker" || item.severity === "error";
                          const itemIsReview = item.severity === "review" || item.severity === "warning";
                          const itemPillBg = itemIsBlocker ? "#fee2e2" : itemIsReview ? "#ffedd5" : "#eff6ff";
                          const itemPillColor = itemIsBlocker ? "#dc2626" : itemIsReview ? "#ea580c" : "#2563eb";
                          const itemPillLabel = itemIsBlocker ? "Cần sửa ngay" : itemIsReview ? "Nên kiểm tra lại" : "Lưu ý nhỏ";
                          const itemTitle =
                            item.title ||
                            (itemIsBlocker
                              ? "Cần sửa ngay"
                              : itemIsReview
                              ? "Nên kiểm tra lại"
                              : "Lưu ý nhỏ");
  
                        return (
                          <div
                            key={item.id || itemIdx}
                            style={{
                              display: "flex",
                              alignItems: "flex-start",
                              justifyContent: "space-between",
                              gap: 12,
                              padding: "8px 12px",
                              background: "#f8fafc",
                              borderRadius: 8,
                              border: "1px solid #e2e8f0",
                              flexWrap: "wrap",
                            }}
                          >
                            <div style={{ flex: 1, minWidth: 260, fontSize: "13.5px", lineHeight: 1.5, color: "#374151" }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 3 }}>
                                <span
                                  style={{
                                    padding: "1.5px 7px",
                                    borderRadius: 4,
                                    background: itemPillBg,
                                    color: itemPillColor,
                                    fontSize: "11px",
                                    fontWeight: 700,
                                  }}
                                >
                                  {itemPillLabel}
                                </span>
                                <strong style={{ color: "#0f172a" }}>{itemTitle}</strong>
                              </div>
                              <div style={{ whiteSpace: "pre-wrap" }}>
                                <span style={{ color: "#475569" }}>Lý do: </span>
                                {item.evidence}
                              </div>
                              {item.source_reference ? (
                                <div style={{ fontSize: "12.5px", color: "#64748b", marginTop: 2 }}>
                                  Nguồn đối chiếu: {item.source_reference}
                                </div>
                              ) : null}
                            </div>
  
                            {/* Nút hành động cho từng dòng */}
                            <div style={{ display: "flex", gap: 6, alignItems: "center", flexShrink: 0, marginTop: 2 }}>
                              <button
                                className="report-action-pill"
                                style={{ padding: "3px 10px", fontSize: "12px" }}
                                onClick={() => onVerify(item)}
                                title="Xem cách kiểm chứng"
                              >
                                <span>Chi tiết</span>
                              </button>
                              <button
                                className="report-action-pill"
                                style={{ padding: "3px 10px", fontSize: "12px" }}
                                onClick={() => onEdit(item)}
                                title="Sửa đề"
                              >
                                <span>Sửa</span>
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                    </div>
                  </div>
  
                  {/* Separator with centered down arrow chỉ giữa các câu khác nhau */}
                  {groupIdx < groupedFindings.length - 1 && (
                    <div
                      style={{
                        position: "relative",
                        margin: "24px 0",
                        textAlign: "center",
                      }}
                    >
                      <hr style={{ border: "none", borderTop: "1px solid #f1f5f9" }} />
                      <div
                        style={{
                          position: "absolute",
                          top: "50%",
                          left: "50%",
                          transform: "translate(-50%, -50%)",
                          width: 28,
                          height: 28,
                          borderRadius: "50%",
                          background: "#ffffff",
                          border: "1px solid #e2e8f0",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          color: "#6b7280",
                          fontSize: 14,
                          boxShadow: "0 1px 3px rgba(0,0,0,0.04)",
                          cursor: "default",
                        }}
                      >
                        ↓
                      </div>
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </div>
  );
}
