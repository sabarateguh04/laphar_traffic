import { useEffect, useState } from "react";
import IntegrationPage from "./components/IntegrationPage.jsx";
import { getHealth } from "./services/api.js";

export default function App() {
  const [now, setNow] = useState(new Date());
  const [backendOk, setBackendOk] = useState(false);

  useEffect(() => {
    const clock = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(clock);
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

  const jam = now.toLocaleTimeString("id-ID", { hour12: false });

  return (
    <div className="h-screen flex flex-col bg-[#0b0e13] overflow-hidden">
      <header className="h-12 shrink-0 flex items-center justify-between gap-3 px-3 bg-[#10141b] border-b border-[#232a36]">
        <div className="flex items-center gap-3">
          <img src="/indoviz-logo.png" alt="INDOVIZ Video Analytics" className="h-9 w-auto" />
          <div className="h-6 w-px bg-[#2a3240]" />
          <div className="text-sm font-semibold text-[#f2f5f8] leading-tight whitespace-nowrap">
            Integrasi &amp; Laphar Traffic
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className={`w-1.5 h-1.5 rounded-full ${backendOk ? "bg-emerald-400" : "bg-red-400"}`} />
          <span className="font-mono text-[#c5d0dc]">{jam}</span>
        </div>
      </header>

      <IntegrationPage />

      <footer className="h-7 shrink-0 px-3 flex items-center gap-4 bg-[#090c11] border-t border-[#232a36] text-[11px] text-[#8b97a8]">
        <span className="flex items-center gap-1.5">
          <span className={`w-1.5 h-1.5 rounded-full ${backendOk ? "bg-emerald-400" : "bg-red-400"}`} />
          {backendOk ? "Backend terhubung" : "Backend terputus"}
        </span>
        <span className="ml-auto tracking-wide">INDOVIZ</span>
      </footer>
    </div>
  );
}
