import React, { useEffect } from "react";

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
    <div className="toast no-print">
      <span>✨</span>
      <span>{toastText}</span>
      <button
        type="button"
        onClick={onClose}
        style={{
          background: "transparent",
          border: "none",
          color: "rgba(255,255,255,0.7)",
          cursor: "pointer",
          fontSize: 14,
          marginLeft: 8,
        }}
      >
        ✕
      </button>
    </div>
  );
}
