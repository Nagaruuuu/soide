import React, { useState, useEffect, useCallback, useRef } from "react";
import CheckExamPage from "./pages/B_Input.jsx";
import ReportPage from "./pages/E_Report.jsx";
import HistoryPage from "./pages/A_Overview.jsx";
import Toast from "./components/Toast.jsx";
import AuthModal from "./components/AuthModal.jsx";
import UpgradeModal from "./components/UpgradeModal.jsx";
import {
  IconFileText,
  IconBarChart,
  IconHome,
} from "./components/Icons.jsx";
import { api, authLogout } from "./lib/api.js";

export default function App() {
  // Exactly 3 pages: "check", "report", "history"
  const [tab, setTab] = useState("check");
  const [selectedCheckId, setSelectedCheckId] = useState(null);
  const [toast, setToast] = useState(null);
  const toastSeqRef = useRef(0);
  const [user, setUser] = useState(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [authLoaded, setAuthLoaded] = useState(false);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [upgradeState, setUpgradeState] = useState({ open: false, reason: "" });

  const handleToast = useCallback((msg) => {
    if (!msg) {
      setToast(null);
      return;
    }
    toastSeqRef.current += 1;
    setToast({ id: toastSeqRef.current, text: msg });
  }, []);

  const handleCloseToast = useCallback(() => {
    setToast(null);
  }, []);

  useEffect(() => {
    loadQuota();
  }, []);

  useEffect(() => {
    const onAuthRequired = () => {
      setAuthRequired(true);
      setAuthenticated(false);
      setUser(null);
      setSelectedCheckId(null);
      setShowAuthModal(true);
    };
    window.addEventListener("soide:auth-required", onAuthRequired);
    return () => window.removeEventListener("soide:auth-required", onAuthRequired);
  }, []);

  async function loadQuota() {
    try {
      const res = await api("/api/me");
      setAuthRequired(Boolean(res.auth_required));
      setAuthenticated(Boolean(res.authenticated));
      setUser(res.user || null);
      if (res.auth_required && !res.authenticated) {
        setShowAuthModal(true);
      }
    } catch {
      // ignore
    } finally {
      setAuthLoaded(true);
    }
  }

  async function handleLogout() {
    try {
      await authLogout();
    } catch { /* ignore */ }
    setUser(null);
    setSelectedCheckId(null);
    setAuthenticated(false);
    await loadQuota();
    handleToast("Đã đăng xuất.");
  }

  function handleAuthSuccess(loggedUser) {
    setUser(loggedUser);
    setAuthenticated(true);
    setShowAuthModal(false);
    setSelectedCheckId(null);
    loadQuota();
    handleToast(`Xin chào, ${loggedUser?.display_name || "Thầy/Cô"}!`);
  }

  function openUpgrade(reason = "") {
    setUpgradeState({ open: true, reason });
  }

  function handleCheckDone(id) {
    setSelectedCheckId(id);
    handleToast("Đã phân tích đề thi thành công!");
    loadQuota();
  }

  function handleGoToReport(id) {
    if (id) setSelectedCheckId(id);
    setTab("report");
  }

  function handleSelectCheck(id) {
    setSelectedCheckId(id);
    setTab("check");
  }

  const sessionKey = `${user?.id || "anon"}-${authenticated ? 1 : 0}`;

  return (
    <div className="app-layout">
      {/* 3-Page Header */}
      <header className="spec-header">
        <div className="app-container spec-header-inner">
          <div className="spec-brand" onClick={() => setTab("check")}>
            <img
              src="/logo.png"
              alt="Soi Đề AI Logo"
              style={{
                width: 38,
                height: 38,
                borderRadius: 10,
                objectFit: "cover",
                boxShadow: "0 4px 12px rgba(2, 132, 199, 0.3)",
                flexShrink: 0,
              }}
            />
            <div style={{ display: "flex", flexDirection: "column" }}>
              <div className="spec-brand-title">Soi Đề AI</div>
              <span style={{ fontSize: 9.5, fontWeight: 700, color: "#0284c7", letterSpacing: "0.04em", marginTop: -2 }}>
                TRỢ LÝ PHẢN BIỆN CHÉO
              </span>
            </div>
          </div>

          {/* Exactly 3 Navigation Tabs */}
          <div className="spec-nav-tabs">
            <button
              className={`spec-nav-tab ${tab === "check" ? "active" : ""}`}
              onClick={() => setTab("check")}
            >
              <IconFileText size={15} />
              <span>Kiểm tra đề</span>
            </button>

            <button
              className={`spec-nav-tab ${tab === "report" ? "active" : ""}`}
              onClick={() => setTab("report")}
            >
              <IconBarChart size={15} />
              <span>Báo cáo</span>
            </button>

            <button
              className={`spec-nav-tab ${tab === "history" ? "active" : ""}`}
              onClick={() => setTab("history")}
            >
              <IconHome size={15} />
              <span>Lịch sử</span>
            </button>
          </div>

          {/* Right Action */}
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {user && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => !user.unlimited && openUpgrade("")}
                title={user.unlimited ? "Tài khoản Premium không giới hạn" : "Nhấn để nâng cấp gói Premium"}
                style={{
                  fontSize: 12,
                  padding: "5px 10px",
                  borderRadius: 9999,
                  background: user.unlimited ? "#ecfdf5" : "#f0f9ff",
                  borderColor: user.unlimited ? "#a7f3d0" : "#bae6fd",
                  color: user.unlimited ? "#047857" : "#0369a1",
                  fontWeight: 700,
                }}
              >
                {user.unlimited
                  ? "★ Premium ∞"
                  : `Còn ${user.quota_left ?? Math.max(0, (user.monthly_quota || 30) - (user.used_this_month || 0))}/${user.monthly_quota || 30} câu`}
              </button>
            )}

            {authenticated ? (
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: "#334155", maxWidth: 120, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {user?.display_name || "Giáo viên"}
                </span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ fontSize: 11.5, padding: "4px 9px" }}
                  onClick={handleLogout}
                >
                  Đăng xuất
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ fontSize: 12, padding: "5px 12px" }}
                onClick={() => setShowAuthModal(true)}
              >
                Đăng nhập
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content Area: 3 Pages */}
      <main className="app-main">
        {!authLoaded ? (
          <div className="spec-container" style={{ maxWidth: 760, paddingTop: 28 }}>
            <div className="skeleton" style={{ height: 280, borderRadius: 20 }} />
          </div>
        ) : authRequired && !authenticated ? (
          <div className="spec-container" style={{ maxWidth: 520, textAlign: "center", paddingTop: 48 }}>
            <div className="spec-card" style={{ padding: 32 }}>
              <h2 style={{ fontSize: 20, fontWeight: 800, color: "#0f172a", marginBottom: 8 }}>
                Chào mừng Thầy/Cô đến với Soi Đề AI
              </h2>
              <p style={{ fontSize: 13.5, color: "#475569", marginBottom: 18 }}>
                Đăng nhập hoặc tạo tài khoản miễn phí (30 câu/tháng) để bắt đầu thẩm định đề thi THPT.
              </p>
              <button type="button" className="btn btn-primary" onClick={() => setShowAuthModal(true)}>
                Đăng nhập / Đăng ký ngay
              </button>
            </div>
          </div>
        ) : (
          <div key={sessionKey}>
            {/* Page 1: Trang Kiểm tra đề */}
            {tab === "check" && (
              <CheckExamPage
                onDone={handleCheckDone}
                onGoToReport={handleGoToReport}
                currentCheckId={selectedCheckId}
                onClearCheck={() => setSelectedCheckId(null)}
                user={user}
                authRequired={authRequired}
                onRequireUpgrade={openUpgrade}
                onToast={handleToast}
              />
            )}

            {/* Page 2: Trang Báo cáo */}
            {tab === "report" && (
              <ReportPage
                checkId={selectedCheckId}
                onToast={handleToast}
                onBack={() => setTab("check")}
              />
            )}

            {/* Page 3: Trang Lịch sử */}
            {tab === "history" && (
              <HistoryPage
                onNewCheck={() => {
                  setSelectedCheckId(null);
                  setTab("check");
                }}
                onSelectCheck={handleSelectCheck}
                onGoToReport={handleGoToReport}
                onCheckDeleted={(id) => setSelectedCheckId((cur) => (cur === id ? null : cur))}
                onToast={handleToast}
              />
            )}
          </div>
        )}
      </main>

      <AuthModal
        open={showAuthModal}
        mandatory={authRequired && !authenticated}
        onClose={() => setShowAuthModal(false)}
        onSuccess={handleAuthSuccess}
      />

      <UpgradeModal
        open={upgradeState.open}
        user={user}
        reason={upgradeState.reason}
        onClose={() => setUpgradeState({ open: false, reason: "" })}
        onToast={handleToast}
      />

      <Toast toast={toast} onClose={handleCloseToast} />
    </div>
  );
}
