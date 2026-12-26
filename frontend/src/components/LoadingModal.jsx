import { useEffect, useState } from "react";

const DATA_STEPS = [
  "Menghubungkan ke server analitik CCTV...",
  "Mengagregasi volume kendaraan & people counting...",
  "Menyusun rekap arus masuk & keluar per titik...",
  "Hampir selesai, menyiapkan tabel laporan...",
];

const INFO_STEPS = [
  "Menarik data historis & realisasi H1–H-1...",
  "Menghitung proyeksi Laju Aktual & Pola Historis...",
  "Merender grafik tren, donut & Top 5 lokasi...",
  "Menyiapkan infografis 16:9 resolusi tinggi...",
];

function fmtElapsed(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export default function LoadingModal({
  open,
  title = "Memuat Data...",
  subtitle = "Mohon tunggu sebentar...",
}) {
  const [elapsed, setElapsed] = useState(0);
  const [stepIdx, setStepIdx] = useState(0);

  const isInfografis = (title || "").toLowerCase().includes("infografis");
  const steps = isInfografis ? INFO_STEPS : DATA_STEPS;

  useEffect(() => {
    if (!open) {
      setElapsed(0);
      setStepIdx(0);
      return;
    }
    const tSec = setInterval(() => setElapsed((v) => v + 1), 1000);
    const tStep = setInterval(() => setStepIdx((v) => (v + 1) % steps.length), 2600);
    return () => {
      clearInterval(tSec);
      clearInterval(tStep);
    };
  }, [open, steps.length]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4">
      <style>{`
        @keyframes lm-sweep {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(260%); }
        }
        @keyframes lm-spin-rev {
          from { transform: rotate(360deg); }
          to { transform: rotate(0deg); }
        }
        @keyframes lm-bar-bounce {
          0%, 100% { transform: scaleY(0.35); opacity: 0.45; }
          50% { transform: scaleY(1); opacity: 1; }
        }
      `}</style>

      <div className="w-full max-w-md rounded-2xl border border-[#2d4268] bg-gradient-to-b from-[#151f30] to-[#0f1623] px-6 py-6 shadow-[0_24px_60px_rgba(0,0,0,0.65)] flex flex-col items-center text-center gap-4">
        {/* Dual-ring radar + animated equalizer */}
        <div className="relative flex items-center justify-center w-20 h-20">
          <div className="absolute inset-0 rounded-full bg-[#3d7eff]/15 animate-ping" style={{ animationDuration: "2.2s" }} />
          <div className="absolute inset-1 rounded-full border-2 border-transparent border-t-[#3d7eff] border-r-[#38bdf8] animate-spin" style={{ animationDuration: "1.1s" }} />
          <div
            className="absolute inset-3 rounded-full border-2 border-transparent border-b-[#facc15] border-l-[#60a5fa]"
            style={{ animation: "lm-spin-rev 1.8s linear infinite" }}
          />
          <div className="relative z-10 flex items-end justify-center gap-1 h-7">
            {[0, 0.15, 0.3, 0.45].map((delay, i) => (
              <span
                key={i}
                className="w-1.5 h-6 rounded-full bg-gradient-to-t from-[#2563eb] to-[#38bdf8] origin-bottom"
                style={{ animation: `lm-bar-bounce 0.95s ease-in-out ${delay}s infinite` }}
              />
            ))}
          </div>
        </div>

        {/* Title & subtitle */}
        <div className="flex flex-col gap-1">
          <div className="text-[15px] font-bold tracking-wide text-[#f8fafc]">{title}</div>
          <div className="text-xs text-[#94a3b8] leading-relaxed">{subtitle}</div>
        </div>

        {/* Shimmering indeterminate progress bar */}
        <div className="w-full h-2 rounded-full bg-[#1e2b42] overflow-hidden border border-[#2a3b59]">
          <div
            className="h-full w-2/5 rounded-full bg-gradient-to-r from-[#2563eb] via-[#38bdf8] to-[#facc15]"
            style={{ animation: "lm-sweep 1.45s cubic-bezier(0.4, 0, 0.2, 1) infinite" }}
          />
        </div>

        {/* Rotating status step + live timer */}
        <div className="w-full flex items-center justify-between gap-2 pt-1 text-[11px] text-[#cbd5e1] border-t border-[#1f2d45]">
          <span className="flex items-center gap-2 truncate">
            <span className="w-2 h-2 rounded-full bg-[#38bdf8] animate-pulse shrink-0" />
            <span className="truncate">{steps[stepIdx]}</span>
          </span>
          <span className="font-mono text-[#60a5fa] bg-[#1a263b] px-2 py-0.5 rounded border border-[#2a3c5c] shrink-0 tabular-nums">
            {fmtElapsed(elapsed)}
          </span>
        </div>
      </div>
    </div>
  );
}
