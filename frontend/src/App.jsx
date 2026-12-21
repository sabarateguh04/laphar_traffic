import { useEffect, useState } from "react";
import IntegrationPage from "./components/IntegrationPage.jsx";
import LoginPage from "./components/LoginPage.jsx";
import { getAuthMe, getHealth, logout } from "./services/api.js";

export default function App() {
  const [now, setNow] = useState(new Date());
  const [backendOk, setBackendOk] = useState(false);
  const [authLoading, setAuthLoading] = useState(true);
  const [authSession, setAuthSession] = useState(null); // { username, role } | null
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    const clock = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(clock);
  }, []);

  useEffect(() => {
    let active = true;
    async function checkAuth() {
      try {
        const res = await getAuthMe();
        if (active) {
          setAuthSession(
            res?.authenticated ? { username: res.username, role: res.role || "operator" } : null
          );
        }
      } catch {
        if (active) setAuthSession(null);
      } finally {
        if (active) setAuthLoading(false);
      }
    }
    checkAuth();

    function handleUnauthorized() {
      setAuthSession(null);
    }
    window.addEventListener("auth:unauthorized", handleUnauthorized);
    return () => {
      active = false;
      window.removeEventListener("auth:unauthorized", handleUnauthorized);
    };
  }, []);

  useEffect(() => {
    let active = true;
    async function ping() {
      try {
        await getHealth();
        if (active) setBackendOk(true);
      } catch {
        if (active) setBackendOk(false);
      }
    }
    ping();
    const timer = setInterval(ping, 10000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await logout();
    } catch {
      // tetap hapus state lokal meski request logout gagal
    } finally {
      setAuthSession(null);
      setLoggingOut(false);
    }
  }

  if (authLoading) {
    return (
      <div className="h-screen w-full flex items-center justify-center bg-[#0b0e13] text-xs text-[#8b97a8]">
        Memeriksa sesi...
      </div>
    );
  }

  if (!authSession) {
    return <LoginPage onSuccess={(session) => setAuthSession(session)} />;
  }

  const jam = now.toLocaleTimeString("id-ID", { hour12: false });
  const isAdmin = authSession.role === "admin";

  return (
    <div className="h-screen flex flex-col bg-[#0b0e13] overflow-hidden">
      <header className="h-12 shrink-0 flex items-center justify-between gap-3 px-3 bg-[#10141b] border-b border-[#232a36]">
        <div className="flex items-center gap-3">
          <img src="/korlantas-logo.png" alt="Korlantas Polri" className="h-9 w-auto" />
          <div className="h-6 w-px bg-[#2a3240]" />
          <div className="text-sm font-semibold text-[#f2f5f8] leading-tight whitespace-nowrap tracking-wide">
            DATA ANALITIK SMART CITY POLICING
          </div>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <div className="flex items-center gap-2">
            <span className={`w-1.5 h-1.5 rounded-full ${backendOk ? "bg-emerald-400" : "bg-red-400"}`} />
            <span className="font-mono text-[#c5d0dc]">{jam}</span>
          </div>
          <div className="h-4 w-px bg-[#2a3240]" />
          <div className="hidden sm:flex items-center gap-1.5">
            <span className="font-mono text-[#c5d0dc]">{authSession.username}</span>
            <span
              className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold border ${
                isAdmin
                  ? "border-[#2f6fed]/60 bg-[#2f6fed]/20 text-blue-200"
                  : "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
              }`}
            >
              {isAdmin ? "ADMIN" : "OPERATOR"}
            </span>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            disabled={loggingOut}
            className="h-7 px-2.5 rounded border border-[#2a3240] bg-[#1a2333] text-xs font-medium text-[#d7dee8] hover:border-red-500/60 hover:bg-red-500/15 hover:text-red-200 transition-colors disabled:opacity-50"
          >
            {loggingOut ? "Keluar..." : "Logout"}
          </button>
        </div>
      </header>

      <IntegrationPage userRole={authSession.role} />

      <footer className="h-7 shrink-0 px-3 flex items-center gap-4 bg-[#090c11] border-t border-[#232a36] text-[11px] text-[#8b97a8]">
        <span className="flex items-center gap-1.5">
          <span className={`w-1.5 h-1.5 rounded-full ${backendOk ? "bg-emerald-400" : "bg-red-400"}`} />
          {backendOk ? "Backend terhubung" : "Backend terputus"}
        </span>
        <span className="ml-auto tracking-wide">KORLANTAS POLRI — SMART CITY POLICING</span>
      </footer>
    </div>
  );
}
