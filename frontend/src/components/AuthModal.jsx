import React, { useState, useEffect } from "react";
import { authLogin, authRegister } from "../lib/api.js";
import { IconX } from "./Icons.jsx";

export default function AuthModal({ open, mandatory = false, onClose, onSuccess }) {
  const [mode, setMode] = useState("login"); // "login" | "register"
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) {
      setEmail("");
      setPassword("");
      setDisplayName("");
      setError("");
      setLoading(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open || mandatory) return;
    const handleKeyDown = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, mandatory, onClose]);

  if (!open) return null;

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = mode === "login"
        ? await authLogin({ email, password })
        : await authRegister({ email, password, display_name: displayName });
      setEmail("");
      setPassword("");
      setDisplayName("");
      setError("");
      onSuccess?.(res.user);
    } catch (err) {
      setError(err.message || "Không thể xác thực tài khoản.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      onClick={() => !mandatory && onClose?.()}
    >
      <div
        className="modal-card"
        style={{ maxWidth: 420 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3 style={{ fontSize: 18, fontWeight: 800, color: "var(--ink-primary)" }}>
            {mode === "login" ? "Đăng nhập" : "Tạo tài khoản"}
          </h3>
          {!mandatory && (
            <button type="button" className="modal-close" onClick={onClose} aria-label="Đóng">
              <IconX size={16} />
            </button>
          )}
        </div>

        <p style={{ fontSize: 13, color: "var(--ink-secondary)", marginBottom: 16 }}>
          {mode === "login"
            ? "Đăng nhập để lưu lịch sử và tài liệu đối chiếu riêng."
            : "Tài khoản miễn phí gồm 30 câu thẩm định mỗi tháng."}
        </p>

        <div className="segmented segmented-full" style={{ marginBottom: 16 }}>
          <button
            type="button"
            className={`segmented-btn ${mode === "login" ? "active" : ""}`}
            onClick={() => { setMode("login"); setError(""); }}
          >
            Đăng nhập
          </button>
          <button
            type="button"
            className={`segmented-btn ${mode === "register" ? "active" : ""}`}
            onClick={() => { setMode("register"); setError(""); }}
          >
            Đăng ký
          </button>
        </div>

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {mode === "register" && (
            <div>
              <label className="field-label">Tên hiển thị</label>
              <input
                type="text"
                className="field-input"
                autoComplete="name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="VD: Cô Nguyễn Lan"
              />
            </div>
          )}

          <div>
            <label className="field-label">Email</label>
            <input
              type="email"
              required
              className="field-input"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="giaovien@truong.edu.vn"
            />
          </div>

          <div>
            <label className="field-label">Mật khẩu</label>
            <input
              type="password"
              required
              minLength={6}
              className="field-input"
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Ít nhất 6 ký tự"
            />
          </div>

          {error && (
            <div className="notice-banner notice-danger" style={{ marginBottom: 0, padding: "8px 10px", fontSize: 12.5 }}>
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="btn btn-primary btn-lg"
            style={{ marginTop: 4 }}
          >
            {loading ? "Đang xử lý..." : mode === "login" ? "Đăng nhập" : "Tạo tài khoản"}
          </button>
        </form>
      </div>
    </div>
  );
}
