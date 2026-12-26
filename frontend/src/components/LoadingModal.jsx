export default function LoadingModal({ open, title = "Memuat Data...", subtitle = "Mohon tunggu sebentar..." }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4">
      <div className="w-full max-w-sm rounded-xl border border-[#2b3c5a] bg-[#121926] px-6 py-5 shadow-2xl flex flex-col items-center text-center gap-3">
        <svg
          className="w-9 h-9 animate-spin text-[#3d7eff]"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <circle
            className="opacity-25"
            cx="12"
            cy="12"
            r="10"
            stroke="currentColor"
            strokeWidth="3.5"
          />
          <path
            className="opacity-90"
            fill="currentColor"
            d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
          />
        </svg>
        <div className="flex flex-col gap-1">
          <div className="text-sm font-semibold text-[#f1f5f9]">{title}</div>
          <div className="text-xs text-[#94a3b8] leading-relaxed">{subtitle}</div>
        </div>
      </div>
    </div>
  );
}
