import React, { useEffect } from "react";
import { copyToClipboard } from "../lib/reportFindings.js";
import { IconX, IconCopy, IconCheck } from "./Icons.jsx";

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
      onToast?.("Đã sao chép nội dung chuyển khoản.");
    } else {
      onToast?.(res.error || "Không thể sao chép nội dung chuyển khoản.");
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 style={{ fontSize: 18, fontWeight: 800, color: "var(--ink-primary)" }}>
            Nâng cấp Premium
          </h3>
          <button type="button" className="modal-close" onClick={onClose} aria-label="Đóng">
            <IconX size={16} />
          </button>
        </div>

        {reason && (
          <div className="notice-banner notice-warning" style={{ padding: "9px 12px", fontSize: 12.5 }}>
            {reason}
          </div>
        )}

        <div
          style={{
            background: "var(--accent-soft)",
            border: "1px solid var(--accent-border)",
            borderRadius: "var(--radius-md)",
            padding: 14,
            marginBottom: 14,
          }}
        >
          <div style={{ fontWeight: 800, fontSize: 15, color: "var(--accent-hover)", marginBottom: 8 }}>
            {PRICE_VND.toLocaleString("vi-VN")}đ / tháng
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, color: "var(--ink-primary)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
              <IconCheck size={14} />
              <span>Không giới hạn số câu thẩm định mỗi tháng</span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
              <IconCheck size={14} />
              <span>Mở khóa chế độ Chuyên sâu (đối chiếu chéo 2 AI)</span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
              <IconCheck size={14} />
              <span>Đính kèm tối đa 10 tài liệu đối chiếu riêng</span>
            </div>
          </div>
        </div>

        {qrUrl ? (
          <div style={{ textAlign: "center", marginBottom: 14 }}>
            <img
              src={qrUrl}
              alt="Mã VietQR nâng cấp Premium"
              style={{ maxWidth: 210, borderRadius: 10, border: "1px solid var(--border)" }}
            />
          </div>
        ) : (
          <div style={{ fontSize: 12.5, color: "var(--ink-secondary)", background: "var(--bg-canvas)", border: "1px dashed var(--border-strong)", borderRadius: 10, padding: 12, marginBottom: 12 }}>
            Chuyển khoản theo thông tin của quản trị viên kèm nội dung bên dưới để kích hoạt.
          </div>
        )}

        <div style={{ background: "var(--bg-canvas)", border: "1px solid var(--border)", borderRadius: 10, padding: 12, fontSize: 12.5 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <span>
              Nội dung CK: <strong style={{ color: "var(--accent)" }}>{transferNote}</strong>
            </span>
            <button type="button" className="btn btn-secondary btn-xs" onClick={handleCopyNote}>
              <IconCopy size={13} />
              <span>Sao chép</span>
            </button>
          </div>
          {user?.email && (
            <div style={{ marginTop: 6, color: "var(--ink-secondary)" }}>
              Tài khoản: <strong>{user.email}</strong>
            </div>
          )}
          <div style={{ marginTop: 6, color: "var(--ink-muted)" }}>
            Gửi biên lai qua <strong>{SUPPORT_CONTACT}</strong> để mở khóa ngay.
          </div>
        </div>
      </div>
    </div>
  );
}
