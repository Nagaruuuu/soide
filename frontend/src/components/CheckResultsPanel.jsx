import React from "react";
import { IconBarChart } from "./Icons.jsx";
import { QuestionCitations } from "./CitationBox.jsx";

// Khung xem kết quả ngay sau khi thẩm định. Tách khỏi B_Input để trang nhập đề
// không còn gánh 500 dòng JSX và chỉ cần truyền state/handler xuống.
export default function CheckResultsPanel({
  resultsData,
  severityFilter,
  onSeverityFilter,
  onReview,
  onReset,
  onGoToReport,
}) {
  if (!resultsData?.questions) return null;
    const CATEGORY_LABELS = {
      ok: "Đánh giá sơ bộ",
      on: "Đánh giá sơ bộ",
      noi_dung_chua_du: "Nội dung chưa đủ để đánh giá",
      khong_phai_cau_hoi: "Không phải câu hỏi đề thi",
      dap_an_sai: "Sai lệch đáp án",
      goi_y_dap_an: "Gợi ý đáp án",
      solver_khong_khop: "Không khớp lời giải mù",
      thieu_thanh_phan: "Thiếu phương án lựa chọn",
      phu_dinh_kep: "Phủ định kép / Dễ gây nhiễu",
      thieu_dap_an: "Thiếu đáp án",
      dau_hoi_sai_vi_tri: "Dấu hỏi sai vị trí",
      thieu_dau_hoi: "Thiếu dấu hỏi chấm",
      cau_chu: "Chưa có dấu hỏi hoặc yêu cầu rõ ràng",
      cau_qua_ngan: "Câu hỏi quá ngắn",
      cau_dai: "Câu hỏi dài bất thường",
      leech_do_dai: "Lệch độ dài phương án",
      lech_do_dai: "Lệch độ dài phương án",
      mo_ho: "Phương án dễ đoán mẹo",
      mo_ho_soft: "Diễn đạt chưa cụ thể",
      thieu_du_kien: "Thiếu hình / dữ kiện đính kèm",
      thieu_don_vi: "Thiếu đơn vị đo",
      trung_lap: "Câu hỏi có nguy cơ trùng lặp",
      ngoai_pham_vi_sgk: "Ngoài phạm vi chương trình SGK",
      thuat_ngu_khong_chuan_sgk: "Thuật ngữ chưa chuẩn SGK",
      tu_khoa_test: "Chứa từ khóa nháp / thử nghiệm",
      entropy_thap: "Chuỗi ký tự lặp / nghi spam",
      phuong_an_dummy: "Phương án nháp / chưa hoàn thiện",
      phuong_an_qua_ngan: "Các phương án quá ngắn",
      ambiguous: "Câu hỏi đa nghĩa / Mơ hồ",
      ai_ambiguous: "Câu hỏi đa nghĩa",
      ai_cross_mismatch: "Hai AI cùng lệch đáp án GV",
      ai_cross_disagree: "Hai AI không thống nhất",
      ai_cross_partial: "Một AI lệch / chưa kết luận",
      ai_cross_suggest: "Gợi ý đáp án từ 2 AI",
      ai_cross_model_error: "AI lệch nhưng solver code khớp GV",
      ai_cross_needs_review: "AI chưa đủ căn cứ kết luận",
    };
    const FORMAT_LABELS = {
      choice: "Trắc nghiệm",
      essay: "Tự luận",
      mixed: "Hỗn hợp (Trắc nghiệm + Tự luận)",
    };

    const qs = resultsData.question_stats || null;
    const counts = {
      blocker: qs ? qs.errors : (resultsData.questions || []).filter((q) =>
        (q.findings || []).some((f) => f.severity === "blocker" || f.severity === "error")
      ).length,
      review: qs ? qs.warnings : (resultsData.questions || []).filter((q) =>
        (q.findings || []).some((f) => f.severity === "review" || f.severity === "warning")
      ).length,
      hint: qs ? qs.infos : (resultsData.questions || []).filter((q) =>
        (q.findings || []).some((f) => f.severity === "hint" || f.severity === "info")
      ).length,
      ok: qs ? qs.ok : (resultsData.questions || []).filter(
        (q) => !q.findings || q.findings.length === 0 || q.findings.every((f) => f.severity === "ok")
      ).length,
    };

    const crossChecked = (resultsData.questions || []).filter((q) => q.ai_cross_check).length;

    const filteredQuestions = (resultsData.questions || []).filter((q) => {
      if (severityFilter === "all") return true;
      if (severityFilter === "blocker") {
        return (q.findings || []).some((f) => f.severity === "blocker" || f.severity === "error");
      }
      if (severityFilter === "review") {
        return (q.findings || []).some((f) => f.severity === "review" || f.severity === "warning");
      }
      if (severityFilter === "hint") {
        return (q.findings || []).some((f) => f.severity === "hint" || f.severity === "info");
      }
      if (severityFilter === "ok") {
        return !q.findings || q.findings.length === 0 || q.findings.every((f) => f.severity === "ok");
      }
      return true;
    });

    return (
      <div className="spec-container" style={{ maxWidth: 860 }}>
        {/* Top Action Card */}
        <div className="card" style={{ padding: "16px 20px", marginBottom: 16, borderRadius: 16 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: 14,
              flexWrap: "wrap",
              gap: 12,
            }}
          >
            <div>
              <h2 style={{ fontSize: 20, fontWeight: 800, color: "#111827", margin: 0 }}>
                {resultsData.check?.title || "Kết quả kiểm tra đề"}
              </h2>
              <div style={{ fontSize: 13, color: "#6b7280", marginTop: 2 }}>
                Môn: <strong>{resultsData.check?.subject}</strong> {resultsData.check?.grade ? `(Lớp ${resultsData.check.grade})` : ""} •{" "}
                <strong>{resultsData.questions.length}</strong> câu hỏi
                {resultsData.check?.question_format && FORMAT_LABELS[resultsData.check.question_format] && (
                  <span> • Dạng: <strong>{FORMAT_LABELS[resultsData.check.question_format]}</strong></span>
                )}
                {crossChecked > 0 && (
                  <span style={{ color: "#0f766e", fontWeight: 700 }}>
                    {" "}• Đã đối chiếu chéo {crossChecked}/{resultsData.questions.length} câu
                  </span>
                )}
              </div>
            </div>

            <div style={{ display: "flex", gap: 10 }}>
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  onReset();
                }}
              >
                <span>+ Kiểm tra đề khác</span>
              </button>
              <button
                className="btn btn-primary btn-sm"
                onClick={() => onGoToReport(resultsData.check?.id)}
              >
                <IconBarChart size={15} />
                <span>Xem báo cáo chi tiết →</span>
              </button>
            </div>
          </div>

          {/* Thanh thống kê: Bộ lọc 4 trạng thái có thể bấm được */}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: "#6b7280", marginRight: 2 }}>
              Lọc hiển thị:
            </span>

            <button
              type="button"
              onClick={() => onSeverityFilter("all")}
              style={{
                padding: "5px 12px",
                background: severityFilter === "all" ? "#111827" : "#f3f4f6",
                color: severityFilter === "all" ? "#ffffff" : "#374151",
                border: "1.5px solid",
                borderColor: severityFilter === "all" ? "#111827" : "#e5e7eb",
                borderRadius: 9999,
                fontSize: 12.5,
                fontWeight: 700,
                cursor: "pointer",
                transition: "all 0.15s ease",
              }}
            >
              Tất cả ({resultsData.questions.length})
            </button>

            <button
              type="button"
              onClick={() => onSeverityFilter(severityFilter === "blocker" ? "all" : "blocker")}
              style={{
                padding: "5px 12px",
                background: severityFilter === "blocker" ? "#ff4d4f" : "#fff1f0",
                color: severityFilter === "blocker" ? "#ffffff" : "#cf1322",
                border: "1.5px solid",
                borderColor: severityFilter === "blocker" ? "#cf1322" : "#ffa39e",
                borderRadius: 9999,
                fontSize: 12.5,
                fontWeight: 700,
                cursor: "pointer",
                transition: "all 0.15s ease",
                boxShadow: severityFilter === "blocker" ? "0 2px 6px rgba(255,77,79,0.3)" : "none",
              }}
              title="Nhấp để lọc các câu cần sửa ngay"
            >
              🔴 Cần sửa ngay: {counts.blocker}
            </button>

            <button
              type="button"
              onClick={() => onSeverityFilter(severityFilter === "review" ? "all" : "review")}
              style={{
                padding: "5px 12px",
                background: severityFilter === "review" ? "#fa8c16" : "#fff7e6",
                color: severityFilter === "review" ? "#ffffff" : "#d46b08",
                border: "1.5px solid",
                borderColor: severityFilter === "review" ? "#d46b08" : "#ffd591",
                borderRadius: 9999,
                fontSize: 12.5,
                fontWeight: 700,
                cursor: "pointer",
                transition: "all 0.15s ease",
                boxShadow: severityFilter === "review" ? "0 2px 6px rgba(250,140,22,0.3)" : "none",
              }}
              title="Nhấp để lọc các câu nên kiểm tra lại"
            >
              🟡 Nên kiểm tra lại: {counts.review}
            </button>

            <button
              type="button"
              onClick={() => onSeverityFilter(severityFilter === "hint" ? "all" : "hint")}
              style={{
                padding: "5px 12px",
                background: severityFilter === "hint" ? "#1677ff" : "#e6f4ff",
                color: severityFilter === "hint" ? "#ffffff" : "#0958d9",
                border: "1.5px solid",
                borderColor: severityFilter === "hint" ? "#0958d9" : "#91caff",
                borderRadius: 9999,
                fontSize: 12.5,
                fontWeight: 700,
                cursor: "pointer",
                transition: "all 0.15s ease",
                boxShadow: severityFilter === "hint" ? "0 2px 6px rgba(22,119,255,0.3)" : "none",
              }}
              title="Nhấp để lọc các câu có lưu ý nhỏ"
            >
              🔵 Lưu ý nhỏ: {counts.hint}
            </button>

            <button
              type="button"
              onClick={() => onSeverityFilter(severityFilter === "ok" ? "all" : "ok")}
              style={{
                padding: "5px 12px",
                background: severityFilter === "ok" ? "#10b981" : "#f6ffed",
                color: severityFilter === "ok" ? "#ffffff" : "#389e0d",
                border: "1.5px solid",
                borderColor: severityFilter === "ok" ? "#059669" : "#b7eb8f",
                borderRadius: 9999,
                fontSize: 12.5,
                fontWeight: 700,
                cursor: "pointer",
                transition: "all 0.15s ease",
                boxShadow: severityFilter === "ok" ? "0 2px 6px rgba(16,185,129,0.3)" : "none",
              }}
              title="Nhấp để xem các câu đạt chuẩn"
            >
              ✓ Đạt chuẩn: {counts.ok} câu
            </button>
          </div>
        </div>

        {/* Cảnh báo nếu AI chưa chạy do thiếu API key */}
        {(resultsData.questions || []).some((q) => q.ai_skip_reason === "chua_cau_hinh_key") && (
          <div
            style={{
              marginBottom: 14,
              padding: "11px 14px",
              borderRadius: 10,
              background: "#fffbeb",
              border: "1px solid #fde68a",
              color: "#92400e",
              fontSize: 13,
              lineHeight: 1.5,
            }}
          >
            <strong>⚠️ AI chưa chạy:</strong> Máy chủ chưa được điền <code>LLM_API_KEY</code> trong file{" "}
            <code>backend/.env</code> nên hệ thống mới kiểm tra theo quy tắc cấu trúc &amp; công thức cục bộ.
            Hãy điền <code>LLM_API_KEY</code> vào <code>backend/.env</code> và khởi động lại backend để bật AI.
          </div>
        )}

        {/* Question Cards Feed */}
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {filteredQuestions.length === 0 ? (
            <div
              className="card"
              style={{
                textAlign: "center",
                padding: "36px 20px",
                borderRadius: 14,
                color: "#6b7280",
              }}
            >
              <div style={{ fontSize: 24, marginBottom: 8 }}>🔍</div>
              <div style={{ fontSize: 15, fontWeight: 600, color: "#374151" }}>
                Không có câu hỏi nào thuộc phân loại này
              </div>
              <button
                className="btn btn-secondary btn-sm"
                style={{ marginTop: 12 }}
                onClick={() => onSeverityFilter("all")}
              >
                Xem tất cả ({resultsData.questions.length} câu)
              </button>
            </div>
          ) : (
            filteredQuestions.map((q) => {
              const visibleFindings = (q.findings || []).filter(
                (f) => f.category !== "khong_kem_dap_an"
              );
              const secMatch = String(q.content || "").match(/^\[(Phần\s+[IVX0-9]+\s*-\s*Câu\s*\d+)\]\s*([\s\S]*)$/);
              const qLabel = secMatch ? secMatch[1] : `Câu ${q.ord}`;
              const qContent = secMatch ? secMatch[2] : q.content;
              return (
                <div key={q.id} className="question-card">
                <div style={{ display: "flex", alignItems: "flex-start", gap: 8, marginBottom: 6 }}>
                  <span
                    style={{
                      background: "#111827",
                      color: "white",
                      fontSize: 11.5,
                      fontWeight: 700,
                      padding: "2px 7px",
                      borderRadius: 4,
                      flexShrink: 0,
                      marginTop: 2,
                    }}
                  >
                    {qLabel}
                  </span>
                  <span style={{ fontSize: 14.5, fontWeight: 400, color: qContent ? "#111827" : "#6b7280", fontStyle: qContent ? "normal" : "italic", lineHeight: 1.5, whiteSpace: "pre-wrap" }}>
                    {qContent || "(Câu hỏi chỉ gồm các phương án lựa chọn)"}
                  </span>
                </div>

                {/* Choices (Chỉ hiển thị khi có ít nhất 1 phương án có nội dung) */}
                {[q.opt_a, q.opt_b, q.opt_c, q.opt_d].some((o) => Boolean(o && String(o).trim())) && (
                  <div className="choices-grid">
                    {[
                      ["A", q.opt_a],
                      ["B", q.opt_b],
                      ["C", q.opt_c],
                      ["D", q.opt_d],
                    ].map(([letter, text]) => {
                      const isExpected = (q.expected_answer || "").toUpperCase() === letter;
                      return (
                        <div key={letter} className={`choice-box ${isExpected ? "is-expected" : ""}`}>
                          <span
                            style={{
                              width: 20,
                              height: 20,
                              borderRadius: "50%",
                              background: isExpected ? "#52c41a" : "#e5e7eb",
                              color: isExpected ? "white" : "#374151",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              fontSize: 11,
                              fontWeight: 700,
                              flexShrink: 0,
                            }}
                          >
                            {letter}
                          </span>
                          <span style={{ flex: 1 }}>{text || <em>(trống)</em>}</span>
                          {isExpected && (
                            <span style={{ fontSize: 10.5, fontWeight: 700, color: "#22c55e", flexShrink: 0 }}>
                              Đáp án GV
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Đối chiếu chéo: hiện đúng dữ liệu 2 solver, không suy diễn */}
                {q.ai_cross_check && (() => {
                  const hasChoices = [q.opt_a, q.opt_b, q.opt_c, q.opt_d].some((o) => Boolean(o && String(o).trim()));
                  const verb = hasChoices ? "chọn" : "gợi ý";
                  return (
                    <div
                      style={{
                        marginTop: 8,
                        marginBottom: 8,
                        padding: "9px 12px",
                        background: "#f8fafc",
                        border: "1px solid #e2e8f0",
                        borderRadius: 8,
                        fontSize: 12.5,
                        color: "#334155",
                        lineHeight: 1.55,
                      }}
                    >
                      <div style={{ fontWeight: 800, color: "#0f766e", marginBottom: 4 }}>
                        Đối chiếu chéo 2 AI
                      </div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                        <div>
                          • <strong>{q.ai_cross_check.primary_model}:</strong>{" "}
                          {q.ai_cross_check.primary_answer
                            ? `${verb} ${q.ai_cross_check.primary_answer}`
                            : `không kết luận (${q.ai_cross_check.primary_status || "lỗi"})`}
                        </div>
                        <div>
                          • <strong>{q.ai_cross_check.secondary_model}:</strong>{" "}
                          {q.ai_cross_check.secondary_answer
                            ? `${verb} ${q.ai_cross_check.secondary_answer}`
                            : `không kết luận (${q.ai_cross_check.secondary_status || "lỗi"})`}
                          {q.ai_cross_check.expected_answer ? ` · Đáp án GV: ${q.ai_cross_check.expected_answer}` : ""}
                        </div>
                      </div>
                      {q.ai_cross_check.adjudicator_verdict && (
                        <div style={{ marginTop: 4, fontWeight: 600 }}>
                          Trọng tài: {q.ai_cross_check.adjudicator_verdict === "inconclusive"
                            ? "chưa kết luận"
                            : q.ai_cross_check.adjudicator_verdict === "teacher_correct"
                            ? "nghiêng về đáp án GV"
                            : "nghiêng về đáp án khác"}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Hướng dẫn giáo viên khi nội dung chưa đủ để đánh giá */}
                {q.findings?.some((f) => f.category === "noi_dung_chua_du") && (
                  <div
                    style={{
                      marginTop: 8,
                      marginBottom: 8,
                      padding: "12px 14px",
                      background: "#fffbeb",
                      border: "1px solid #fde68a",
                      borderRadius: 8,
                      fontSize: 13,
                      color: "#92400e",
                      lineHeight: 1.5,
                    }}
                  >
                    <div style={{ fontWeight: 700, marginBottom: 4, display: "flex", alignItems: "center", gap: 6 }}>
                      <span>💡 Hướng dẫn bổ sung nội dung</span>
                    </div>
                    <div>
                      Câu hỏi hiện chưa đủ thông tin để SOI ĐỀ AI tiến hành thẩm định. Thầy/cô vui lòng:
                      <ul style={{ margin: "4px 0 0 16px", padding: 0 }}>
                        <li>Bổ sung đầy đủ câu dẫn và yêu cầu câu hỏi.</li>
                        <li>Thêm các phương án lựa chọn A/B/C/D (nếu là câu hỏi trắc nghiệm).</li>
                        <li>Nhập đáp án dự kiến (nếu có) để đối chiếu kết quả.</li>
                      </ul>
                    </div>
                  </div>
                )}

                {/* Findings or Clean Evaluation */}
                {visibleFindings.length === 0 ? (
                  <div className="finding-box sev-ok">
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 3 }}>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 700,
                          padding: "2px 8px",
                          borderRadius: 4,
                          background: "#10b981",
                          color: "white",
                        }}
                      >
                        Đạt chuẩn
                      </span>
                      <span style={{ fontSize: 11.5, color: "#059669", fontWeight: 600 }}>
                        ✓ Đạt chuẩn CT GDPT 2018
                      </span>
                    </div>
                    <div style={{ fontSize: 13, color: "#065f46" }}>
                      <strong>Đánh giá sơ bộ:</strong> Chưa phát hiện bất thường. Câu hỏi tường minh, phương án hợp lệ.
                    </div>
                  </div>
                ) : (
                  visibleFindings.map((f) => {
                    const isOk = f.severity === "ok" || f.category === "ok" || f.category === "on" || f.evidence === "on" || !f.evidence;
                    const isBlocker = f.severity === "blocker" || f.severity === "error";
                    const isReview = f.severity === "review" || f.severity === "warning";
                    const isHint = f.severity === "hint" || f.severity === "info";
                    return (
                      <div key={f.id} className={`finding-box sev-${f.severity}`}>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            flexWrap: "wrap",
                            gap: 6,
                            marginBottom: 6,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <span
                              style={{
                                fontSize: 11,
                                fontWeight: 700,
                                padding: "2px 8px",
                                borderRadius: 4,
                                background:
                                  isBlocker
                                    ? "#ff4d4f"
                                    : isReview
                                    ? "#fa8c16"
                                    : isHint
                                    ? "#1677ff"
                                    : "#10b981",
                                color: "white",
                              }}
                            >
                              {isBlocker
                                ? "Cần sửa ngay"
                                : isReview
                                ? "Nên kiểm tra lại"
                                : isHint
                                ? "Lưu ý nhỏ"
                                : "Đạt chuẩn"}
                            </span>
                            <span style={{ fontSize: 11.5, color: "#6b7280" }}>
                              Trạng thái:{" "}
                              <strong
                                style={{
                                  color:
                                    f.status === "confirmed"
                                      ? "#16a34a"
                                      : f.status === "rejected"
                                      ? "#dc2626"
                                      : f.status === "needs_expert"
                                      ? "#d97706"
                                      : "#4b5563",
                                }}
                              >
                                {f.status === "confirmed"
                                  ? "✓ Đã xác nhận"
                                  : f.status === "rejected"
                                  ? "✕ Bác bỏ"
                                  : f.status === "needs_expert"
                                  ? "⚠ Cần chuyên gia"
                                  : "Chờ duyệt"}
                              </strong>
                            </span>
                          </div>

                          {/* 3 nút duyệt câu: Đưa lên góc phải cùng hàng với nhãn Trạng thái */}
                          {f.severity !== "ok" && f.severity !== "info" && (
                            <div style={{ display: "flex", gap: 5, alignItems: "center" }}>
                              <button
                                className="btn btn-secondary btn-sm"
                                style={{
                                  padding: "2px 8px",
                                  fontSize: 11,
                                  color: f.status === "confirmed" ? "#ffffff" : "#16a34a",
                                  backgroundColor: f.status === "confirmed" ? "#16a34a" : "#f0fdf4",
                                  borderColor: "#bbf7d0",
                                  fontWeight: 600,
                                }}
                                title="Xác nhận lỗi này"
                                onClick={() => onReview(q.id, f.id, "confirmed")}
                              >
                                ✓ Xác nhận lỗi
                              </button>
                              <button
                                className="btn btn-secondary btn-sm"
                                style={{
                                  padding: "2px 8px",
                                  fontSize: 11,
                                  color: f.status === "rejected" ? "#ffffff" : "#dc2626",
                                  backgroundColor: f.status === "rejected" ? "#dc2626" : "#fef2f2",
                                  borderColor: "#fecaca",
                                  fontWeight: 600,
                                }}
                                title="Bác bỏ cảnh báo (không có lỗi)"
                                onClick={() => onReview(q.id, f.id, "rejected")}
                              >
                                ✕ Bác bỏ
                              </button>
                              <button
                                className="btn btn-secondary btn-sm"
                                style={{
                                  padding: "2px 8px",
                                  fontSize: 11,
                                  color: f.status === "needs_expert" ? "#ffffff" : "#d97706",
                                  backgroundColor: f.status === "needs_expert" ? "#d97706" : "#fffbeb",
                                  borderColor: "#fde68a",
                                  fontWeight: 600,
                                }}
                                title="Cần tổ chuyên môn thẩm định"
                                onClick={() => onReview(q.id, f.id, "needs_expert")}
                              >
                                ? Cần chuyên gia
                              </button>
                            </div>
                          )}
                        </div>

                        {/* Nội dung đánh giá */}
                        <div style={{ fontSize: 13, color: "#111827", marginBottom: 4 }}>
                          {isOk ? (
                            <>
                              <strong>Đánh giá sơ bộ:</strong>{" "}
                              {f.evidence && f.evidence !== "on" ? f.evidence : "Chưa phát hiện bất thường. Câu hỏi rõ ràng, đáp án hợp lệ."}
                            </>
                          ) : (
                            <>
                              <strong>Phát hiện ({CATEGORY_LABELS[f.category] || f.category}):</strong> {f.evidence}
                            </>
                          )}
                        </div>

                        {f.fix_suggestion && (
                          <div
                            style={{
                              fontSize: 12.5,
                              background: "white",
                              padding: "6px 10px",
                              borderRadius: 6,
                              marginTop: 6,
                              border: "1px solid #f1f5f9",
                            }}
                          >
                            <strong>Gợi ý sửa:</strong> {f.fix_suggestion}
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
      </div>
    );
  
}
