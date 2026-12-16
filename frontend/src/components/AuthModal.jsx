import React, { useState, useEffect } from "react";
import { authLogin, authRegister } from "../lib/api.js";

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
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(15, 23, 42, 0.45)",
        backdropFilter: "blur(4px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 1100,
        padding: 16,
      }}
      onClick={() => !mandatory && onClose?.()}
    >
      <div
        className="spec-card"
        style={{
          maxWidth: 420,
          width: "100%",
          maxHeight: "90vh",
          overflowY: "auto",
          padding: 26,
          margin: 0,
          boxShadow: "0 25px 50px -12px rgba(0,0,0,0.25)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <h3 style={{ fontSize: 18, fontWeight: 800, color: "#0f172a" }}>
            {mode === "login" ? "Đăng nhập Soi Đề AI" : "Tạo tài khoản Giáo viên"}
          </h3>
          {!mandatory && (
            <button
              type="button"
              onClick={onClose}
              style={{ background: "none", border: "none", fontSize: 18, color: "#64748b", cursor: "pointer" }}
            >
              ✕
            </button>
          )}
        </div>

        <p style={{ fontSize: 12.5, color: "#475569", marginBottom: 14 }}>
          {mode === "login"
            ? "Đăng nhập để lưu lịch sử thẩm định, tài liệu đối chiếu riêng và theo dõi hạn mức câu hỏi."
            : "Miễn phí 30 câu/tháng. Không cần thẻ, dùng được ngay cho các môn THPT."}
        </p>

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 11 }}>
          {mode === "register" && (
            <div>
              <label style={{ display: "block", fontSize: 12.5, fontWeight: 700, color: "#334155", marginBottom: 4 }}>
                Họ và tên hiển thị
              </label>
              <input
                type="text"
                required
                autoComplete="name"
                placeholder="VD: Cô Lan — Toán THPT"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                style={{ width: "100%", padding: "9px 12px", borderRadius: 10, border: "1px solid #cbd5e1", fontSize: 13.5 }}
              />
            </div>
          )}

          <div>
            <label style={{ display: "block", fontSize: 12.5, fontWeight: 700, color: "#334155", marginBottom: 4 }}>
              Email
            </label>
            <input
              type="email"
              required
              autoComplete="email"
              placeholder="giaovien@truong.edu.vn"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              style={{ width: "100%", padding: "9px 12px", borderRadius: 10, border: "1px solid #cbd5e1", fontSize: 13.5 }}
            />
          </div>

          <div>
            <label style={{ display: "block", fontSize: 12.5, fontWeight: 700, color: "#334155", marginBottom: 4 }}>
              Mật khẩu (tối thiểu 6 ký tự)
            </label>
            <input
              type="password"
              required
              minLength={6}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              placeholder="••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              style={{ width: "100%", padding: "9px 12px", borderRadius: 10, border: "1px solid #cbd5e1", fontSize: 13.5 }}
            />
          </div>

          {error && (
            <div style={{ fontSize: 12.5, color: "#dc2626", background: "#fef2f2", border: "1px solid #fecaca", padding: "8px 10px", borderRadius: 8, fontWeight: 600 }}>
              {error}
            </div>
          )}

          <button type="submit" className="btn btn-primary" disabled={loading} style={{ width: "100%", marginTop: 4 }}>
            {loading ? "Đang xử lý..." : mode === "login" ? "Đăng nhập" : "Đăng ký miễn phí"}
          </button>
        </form>

        <div style={{ marginTop: 14, textAlign: "center", fontSize: 12.5, color: "#475569" }}>
          {mode === "login" ? (
            <>
              Chưa có tài khoản?{" "}
              <button
                type="button"
                onClick={() => { setMode("register"); setError(""); }}
                style={{ background: "none", border: "none", color: "#0284c7", fontWeight: 700, cursor: "pointer" }}
              >
                Đăng ký miễn phí
              </button>
            </>
          ) : (
            <>
              Đã có tài khoản?{" "}
              <button
                type="button"
                onClick={() => { setMode("login"); setError(""); }}
                style={{ background: "none", border: "none", color: "#0284c7", fontWeight: 700, cursor: "pointer" }}
              >
                Đăng nhập ngay
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
