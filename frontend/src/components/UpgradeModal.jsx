import React, { useEffect } from "react";
import { copyToClipboard } from "../lib/reportFindings.js";

const BANK_ID = import.meta.env.VITE_VIETQR_BANK || "";
const ACCOUNT_NO = import.meta.env.VITE_VIETQR_ACCOUNT || "";
const ACCOUNT_NAME = import.meta.env.VITE_VIETQR_NAME || "SOI DE AI";
const PRICE_VND = Number(import.meta.env.VITE_PREMIUM_PRICE_VND || 49000);
const SUPPORT_CONTACT = import.meta.env.VITE_SUPPORT_CONTACT || "Zalo / Email hỗ trợ của ban quản trị";

export default function UpgradeModal({ open, user, reason = "", onClose, onToast }) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const shortId = user?.id ? String(user.id).slice(0, 8) : "demo";
  const transferNote = `SOIDE ${shortId}`;
  const qrUrl = BANK_ID && ACCOUNT_NO
    ? `https://img.vietqr.io/image/${encodeURIComponent(BANK_ID)}-${encodeURIComponent(ACCOUNT_NO)}-compact2.png?amount=${PRICE_VND}&addInfo=${encodeURIComponent(transferNote)}&accountName=${encodeURIComponent(ACCOUNT_NAME)}`
    : "";

  async function handleCopyNote() {
    const res = await copyToClipboard(transferNote);
    if (res.ok) {
      onToast?.("Đã sao chép nội dung chuyển khoản!");
    } else {
      onToast?.(res.error || "Không thể sao chép nội dung chuyển khoản.");
    }
  }

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(15, 23, 42, 0.45)",
        backdropFilter: "blur(4px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 1150,
        padding: 16,
      }}
      onClick={onClose}
    >
      <div
        className="spec-card"
        style={{
          maxWidth: 500,
          width: "100%",
          maxHeight: "90vh",
          overflowY: "auto",
          padding: 26,
          margin: 0,
          boxShadow: "0 25px 50px -12px rgba(0,0,0,0.25)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
          <h3 style={{ fontSize: 18, fontWeight: 800, color: "#0f172a" }}>
            Nâng cấp gói Premium Giáo viên THPT
          </h3>
          <button
            type="button"
            onClick={onClose}
            style={{ background: "none", border: "none", fontSize: 18, color: "#64748b", cursor: "pointer" }}
          >
            ✕
          </button>
        </div>

        {reason && (
          <div style={{ fontSize: 12.5, color: "#b45309", background: "#fffbeb", border: "1px solid #fde68a", padding: "8px 10px", borderRadius: 8, marginBottom: 12, fontWeight: 600 }}>
            {reason}
          </div>
        )}

        <div style={{ background: "#f0f9ff", border: "1px solid #bae6fd", borderRadius: 12, padding: 14, marginBottom: 14 }}>
          <div style={{ fontWeight: 800, fontSize: 15, color: "#0369a1", marginBottom: 6 }}>
            Gói Premium — {PRICE_VND.toLocaleString("vi-VN")}đ / tháng
          </div>
          <ul style={{ fontSize: 12.5, color: "#1e293b", paddingLeft: 18, lineHeight: 1.65 }}>
            <li>Không giới hạn số câu thẩm định trong tháng.</li>
            <li>Mở khóa chế độ <strong>Chuyên sâu (2 AI đối chiếu chéo + Trọng tài)</strong>.</li>
            <li>Đính kèm tối đa <strong>10 tài liệu đối chiếu riêng</strong> (đề cương, chuyên đề).</li>
          </ul>
        </div>

        {qrUrl ? (
          <div style={{ textAlign: "center", marginBottom: 14 }}>
            <img
              src={qrUrl}
              alt="Mã VietQR nâng cấp Premium"
              style={{ maxWidth: 220, borderRadius: 10, border: "1px solid #e2e8f0" }}
            />
          </div>
        ) : (
          <div style={{ fontSize: 12.5, color: "#475569", background: "#f8fafc", border: "1px dashed #cbd5e1", borderRadius: 10, padding: 12, marginBottom: 12 }}>
            Chuyển khoản VietQR theo thông tin tài khoản của quản trị viên với nội dung bên dưới để kích hoạt gói Premium.
          </div>
        )}

        <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 10, padding: 12, fontSize: 12.5 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <span>
              Nội dung chuyển khoản: <strong style={{ color: "#0284c7" }}>{transferNote}</strong>
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ padding: "3px 8px", fontSize: 11.5 }}
              onClick={handleCopyNote}
            >
              Sao chép
            </button>
          </div>
          {user?.email && (
            <div style={{ marginTop: 6, color: "#64748b" }}>
              Tài khoản kích hoạt: <strong>{user.email}</strong>
            </div>
          )}
          <div style={{ marginTop: 6, color: "#64748b" }}>
            Sau khi chuyển khoản, gửi ảnh biên lai qua <strong>{SUPPORT_CONTACT}</strong> để mở khóa ngay.
          </div>
        </div>
      </div>
    </div>
  );
}
