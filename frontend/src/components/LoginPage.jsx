import { useState } from "react";
import { login } from "../services/api.js";

export default function LoginPage({ onSuccess }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(e) {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError("Username dan password wajib diisi");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await login(username.trim(), password);
      onSuccess?.({
        username: res.username || username.trim(),
        role: res.role || "operator",
      });
    } catch (err) {
      setError(err.message || "Gagal login");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="h-screen w-full flex items-center justify-center bg-[#0b0e13] px-4">
      <div className="panel w-full max-w-sm p-6 flex flex-col gap-5 shadow-2xl">
        <div className="flex flex-col items-center gap-2 text-center">
          <img src="/korlantas-logo.png" alt="Korlantas Polri" className="h-14 w-auto" />
          <div className="text-sm font-semibold text-[#f2f5f8] tracking-wide">DATA ANALITIK SMART CITY POLICING</div>
          <p className="text-xs text-[#8b97a8]">Masuk untuk mengakses dashboard dan menu server.</p>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          {error && (
            <div className="px-3 py-2 rounded border border-red-500/40 bg-red-500/10 text-xs text-red-300">
              {error}
            </div>
          )}

          <div>
            <label htmlFor="login-username" className="block text-[11px] text-[#8b97a8] mb-1">
              Username
            </label>
            <input
              id="login-username"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoFocus
              autoComplete="username"
              placeholder="Masukkan username"
              className="field"
            />
          </div>

          <div>
            <label htmlFor="login-password" className="block text-[11px] text-[#8b97a8] mb-1">
              Password
            </label>
            <div className="relative">
              <input
                id="login-password"
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                placeholder="Masukkan password"
                className="field pr-20"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 px-2 py-0.5 rounded text-[11px] text-[#8b97a8] hover:text-white hover:bg-[#1a2333]"
              >
                {showPassword ? "Sembunyi" : "Lihat"}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="mt-1 h-9 w-full rounded bg-[#2f6fed] text-xs font-semibold text-white hover:bg-[#3d7eff] transition-colors disabled:opacity-50"
          >
            {loading ? "Memverifikasi..." : "Masuk"}
          </button>
        </form>

        <div className="pt-3 border-t border-[#232a36] text-center text-[10px] text-[#6d788a] tracking-wide">
          KORLANTAS POLRI
        </div>
      </div>
    </div>
  );
}
