import React, { useEffect } from "react";
import { IconCheckCircle, IconX } from "./Icons.jsx";

export default function Toast({ toast, message, onClose }) {
  const isObj = toast && typeof toast === "object";
  const toastId = isObj ? toast.id : (toast ?? message);
  const toastText = isObj ? toast.text : (toast ?? message);

  useEffect(() => {
    if (!toastText) return;
    const timer = setTimeout(() => {
      onClose?.();
    }, 3200);
    return () => clearTimeout(timer);
  }, [toastId, toastText, onClose]);

  if (!toastText) return null;

  return (
    <div className="toast no-print" role="status" aria-live="polite">
      <IconCheckCircle size={16} />
      <span style={{ flex: 1 }}>{toastText}</span>
      <button
        type="button"
        onClick={onClose}
        aria-label="Đóng thông báo"
        style={{
          background: "transparent",
          border: "none",
          color: "rgba(255,255,255,0.7)",
          cursor: "pointer",
          display: "inline-flex",
          padding: 2,
        }}
      >
        <IconX size={14} />
      </button>
    </div>
  );
}
