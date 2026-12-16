import React, { useState, useEffect, useCallback, useRef } from "react";
import CheckExamPage from "./pages/B_Input.jsx";
import HistoryPage from "./pages/A_Overview.jsx";
import Toast from "./components/Toast.jsx";
import AuthModal from "./components/AuthModal.jsx";
import UpgradeModal from "./components/UpgradeModal.jsx";
import { IconFileText, IconClock, IconLogout } from "./components/Icons.jsx";
import { api, authLogout } from "./lib/api.js";

export default function App() {
  // 2 clear workspaces: "check" (input + unified results/report) and "history"
  const [tab, setTab] = useState("check");
  const [selectedCheckId, setSelectedCheckId] = useState(null);
  const [openedFromHistory, setOpenedFromHistory] = useState(false);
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
    } catch {
      // ignore
    }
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
    setOpenedFromHistory(false);
    handleToast("Đã hoàn tất kiểm tra đề thi.");
    loadQuota();
  }

  function handleSelectCheck(id) {
    setSelectedCheckId(id);
    setOpenedFromHistory(true);
    setTab("check");
  }

  function handleStartNew() {
    setSelectedCheckId(null);
    setOpenedFromHistory(false);
    setTab("check");
  }

  const sessionKey = `${user?.id || "anon"}-${authenticated ? 1 : 0}`;
  const quotaLeft = user?.quota_left ?? Math.max(0, (user?.monthly_quota || 30) - (user?.used_this_month || 0));

  return (
    <div className="app-layout">
      <header className="topbar no-print">
        <div className="app-container topbar-inner">
          <button type="button" className="brand-btn" onClick={handleStartNew}>
            <img src="/logo.png" alt="Soi Đề AI" className="brand-logo" />
            <span className="brand-name">Soi Đề AI</span>
          </button>

          <nav className="nav-pills" aria-label="Điều hướng chính">
            <button
              type="button"
              className={`nav-pill ${tab === "check" ? "active" : ""}`}
              onClick={() => setTab("check")}
            >
              <IconFileText size={15} />
              <span>Kiểm tra đề</span>
            </button>
            <button
              type="button"
              className={`nav-pill ${tab === "history" ? "active" : ""}`}
              onClick={() => setTab("history")}
            >
              <IconClock size={15} />
              <span>Lịch sử</span>
            </button>
          </nav>

          <div className="topbar-actions">
            {user && (
              <button
                type="button"
                className={`quota-pill ${user.unlimited ? "is-premium" : ""}`}
                onClick={() => !user.unlimited && openUpgrade("")}
                title={user.unlimited ? "Gói Premium không giới hạn" : "Nhấn để xem gói Premium"}
              >
                {user.unlimited ? "Premium" : `${quotaLeft}/${user.monthly_quota || 30} câu`}
              </button>
            )}

            {authenticated ? (
              <div className="user-chip">
                <span className="user-name">{user?.display_name || "Giáo viên"}</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={handleLogout}
                  title="Đăng xuất"
                >
                  <IconLogout size={14} />
                  <span>Đăng xuất</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setShowAuthModal(true)}
              >
                Đăng nhập
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="app-main">
        {!authLoaded ? (
          <div className="page-shell">
            <div className="skeleton" style={{ height: 260 }} />
          </div>
        ) : authRequired && !authenticated ? (
          <div className="page-shell" style={{ maxWidth: 460, paddingTop: 56 }}>
            <div className="surface-card surface-card-pad" style={{ textAlign: "center" }}>
              <h2 style={{ fontSize: 20, fontWeight: 800, color: "var(--ink-primary)", marginBottom: 8 }}>
                Đăng nhập để bắt đầu
              </h2>
              <p style={{ fontSize: 13.5, color: "var(--ink-secondary)", marginBottom: 20 }}>
                Tài khoản miễn phí gồm 30 câu thẩm định mỗi tháng.
              </p>
              <button type="button" className="btn btn-primary btn-lg" onClick={() => setShowAuthModal(true)}>
                Đăng nhập / Tạo tài khoản
              </button>
            </div>
          </div>
        ) : (
          <div key={sessionKey}>
            {tab === "check" && (
              <CheckExamPage
                onDone={handleCheckDone}
                currentCheckId={selectedCheckId}
                fromHistory={openedFromHistory}
                onBackToHistory={() => setTab("history")}
                onClearCheck={() => {
                  setSelectedCheckId(null);
                  setOpenedFromHistory(false);
                }}
                user={user}
                authRequired={authRequired}
                onRequireUpgrade={openUpgrade}
                onToast={handleToast}
              />
            )}

            {tab === "history" && (
              <HistoryPage
                onNewCheck={handleStartNew}
                onSelectCheck={handleSelectCheck}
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
