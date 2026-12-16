import React from "react";
import { IconCopy, IconCheck } from "./Icons.jsx";
import MathText from "./MathText.jsx";
import {
  isAffirmativeFinding,
  getFindingLabel,
  getSeverityLabel,
  getVerificationMethodLabel,
  formatQuestionLabel,
} from "../lib/reportFindings.js";

function cognitiveLabel(level) {
  if (!level) return null;
  const lvl = String(level).trim().toLowerCase();
  if (lvl === "van_dung_cao" || lvl === "vận dụng cao") return "Vận dụng cao";
  if (lvl === "van_dung" || lvl === "vận dụng") return "Vận dụng";
  if (lvl === "hieu" || lvl === "hiểu" || lvl === "thông hiểu") return "Thông hiểu";
  return "Nhận biết";
}

// Danh sách tổng hợp gọn gàng — không lặp mũi tên trang trí, không trùng badge,
// sao chép gợi ý sửa 1 chạm trực tiếp ngay trên dòng lỗi.
export default function FindingsList({ groupedFindings = [], onCopyFix }) {
  const issueGroups = groupedFindings.filter((g) =>
    (g.items || []).some((item) => !isAffirmativeFinding(item))
  );

  if (issueGroups.length === 0) {
    return (
      <div style={{ padding: "20px 0", textAlign: "center", color: "var(--sev-ok-text)", fontSize: 14, fontWeight: 600, display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}>
        <IconCheck size={16} />
        <span>Tất cả câu hỏi đều đạt chuẩn, chưa phát hiện vấn đề cần điều chỉnh.</span>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      {issueGroups.map((g, groupIdx) => {
        const issueItems = (g.items || []).filter((item) => !isAffirmativeFinding(item));
        const cog = cognitiveLabel(g.cognitiveLevel);
        const isAnswerIssue = issueItems.some((item) =>
          /dap_an|solver|ai_cross|ai_solution|ai_wrong_key|ai_multiple_true|ai_no_true/.test(String(item.category || ""))
        );
        const showIndependent = Boolean(g.suggestedAnswer) || isAnswerIssue;

        return (
          <div
            key={g.key || groupIdx}
            style={{
              padding: groupIdx === 0 ? "0 0 16px" : "16px 0",
              borderBottom: groupIdx < issueGroups.length - 1 ? "1px solid var(--border)" : "none",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
              <span className="question-num">{formatQuestionLabel(g.ord)}</span>
              {cog && <span className="badge badge-neutral" style={{ fontSize: 11.5 }}>{cog}</span>}
              {(g.expectedAnswer || g.suggestedAnswer) && (
                <span style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
                  Đáp án GV:{" "}
                  <strong style={{ color: "var(--ink-primary)" }}>
                    {g.expectedAnswer ? <MathText text={g.expectedAnswer} inlineOnly /> : "Chưa có"}
                  </strong>
                  {showIndependent && (
                    <>
                      {" "}· Giải độc lập:{" "}
                      <strong style={{ color: "var(--ink-primary)" }}>
                        {g.suggestedAnswer ? <MathText text={g.suggestedAnswer} inlineOnly /> : "Chưa có"}
                      </strong>
                    </>
                  )}
                </span>
              )}
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {issueItems.map((item, itemIdx) => {
                const isBlocker = item.severity === "blocker" || item.severity === "error";
                const isReview = item.severity === "review" || item.severity === "warning";
                const badgeCls = isBlocker ? "badge-blocker" : isReview ? "badge-review" : "badge-hint";
                const sevCls = isBlocker ? "sev-blocker" : isReview ? "sev-review" : "sev-hint";

                return (
                  <div key={item.id || itemIdx} className={`finding-item ${sevCls}`} style={{ marginTop: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
                      <span className={`badge ${badgeCls}`}>{getSeverityLabel(item.severity)}</span>
                      <strong style={{ fontSize: 13.5, color: "var(--ink-primary)" }}>
                        {getFindingLabel(item)}
                      </strong>
                      <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                        · {getVerificationMethodLabel(item.verification_method)}
                      </span>
                    </div>

                    {item.evidence && (
                      <div style={{ fontSize: 13.5, color: "var(--ink-primary)", lineHeight: 1.55, whiteSpace: "pre-wrap" }}>
                        <MathText text={item.evidence} />
                      </div>
                    )}

                    {item.source_reference && (
                      <div style={{ fontSize: 12.5, color: "var(--ink-secondary)", marginTop: 5, whiteSpace: "pre-wrap" }}>
                        <strong>Nguồn đối chiếu:</strong> <MathText text={item.source_reference} inlineOnly />
                      </div>
                    )}

                    {item.fix_suggestion && (
                      <div className="finding-suggestion">
                        <div style={{ flex: 1, minWidth: 200, whiteSpace: "pre-wrap" }}>
                          <strong style={{ color: "var(--ink-secondary)" }}>Gợi ý sửa:</strong>{" "}
                          <MathText text={item.fix_suggestion} />
                        </div>
                        {onCopyFix && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            onClick={() => onCopyFix(item.fix_suggestion)}
                          >
                            <IconCopy size={13} />
                            <span>Sao chép</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
