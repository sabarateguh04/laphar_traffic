import { useEffect, useState } from "react";
import { getCctvApiList, getDailyPeople, getDailyTraffic } from "../services/api.js";

function todayLocalIso() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function downloadJson(filename, data) {
  const json = JSON.stringify(data, null, 2);
  const blob = new Blob([json], { type: "application/json;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const WILAYAH_OPTIONS = [
  { value: "all", label: "all (Semua Wilayah SM & Kodal)" },
  { value: "kodal", label: "kodal (Kodal)" },
  { value: "sc-solo", label: "sc-solo (SM Solo)" },
  { value: "sc-bali", label: "sc-bali (SM Bali)" },
  { value: "sc-medan", label: "sc-medan (SM Medan)" },
  { value: "sc-jogja", label: "sc-jogja (SM Jogja)" },
  { value: "sc-bandung", label: "sc-bandung (SM Bandung)" },
];

const SINGLE_WILAYAH_OPTIONS = WILAYAH_OPTIONS.filter((o) => o.value !== "all");

const STATUS_OPTIONS = [
  { value: "all", label: "all (Semua Status)" },
  { value: "hidup", label: "hidup" },
  { value: "mati", label: "mati" },
];

const RESPONSE_FIELDS = [
  { path: "wilayah", type: "string", desc: "Filter wilayah aktif (all atau kode wilayah sc-*)." },
  { path: "status_cctv", type: "string", desc: "Filter status CCTV aktif (all, hidup, atau mati)." },
  { path: "sources[]", type: "object[]", desc: "Status koneksi dan jumlah data dari tiap server SM-*." },
  { path: "total", type: "number", desc: "Total seluruh data CCTV yang dikembalikan sesuai filter." },
  { path: "data[].wilayah / source_name", type: "string", desc: "Kode wilayah (sc-*) dan nama server sumber (SM *)." },
  { path: "data[].polda / polres", type: "string | null", desc: "Nama Polda (tbl_polda) dan Polres (tbl_polres)." },
  { path: "data[].provinsi / kota", type: "string | null", desc: "Nama Provinsi (tbl_provinsi) dan Kota/Kabupaten (tbl_kota)." },
  { path: "data[].nama_cctv", type: "string | null", desc: "Nama kamera CCTV dari tbl_cctv." },
  { path: "data[].lat / lng", type: "string | null", desc: "Koordinat latitude dan longitude CCTV." },
  { path: "data[].status", type: "string | null", desc: "Status CCTV (hidup / mati)." },
  { path: "data[].rtsp_cctv", type: "string | null", desc: "URL stream RTSP internal dari tbl_cctv." },
  { path: "data[].rtsp_cctv_public", type: "string | null", desc: "URL stream RTSP public (relasi berdasarkan CCTV Name / nama_cctv)." },
  { path: "data[].hls_cctv", type: "string | null", desc: "URL stream HLS CCTV dari tbl_cctv." },
  { path: "data[].instansi", type: "string | null", desc: "Instansi pemilik/pengelola CCTV." },
  { path: "data[].channel_id", type: "string | null", desc: "Channel ID kamera dari tbl_cctv." },
  { path: "data[].jenis_cctv", type: "string | null", desc: "Jenis kamera CCTV dari tbl_cctv." },
  {
    path: "data[].keterangan_cctv",
    type: "string | null",
    desc: "Hasil derivasi cctv_in & cctv_out: (N,N)/(Y,N) = MASUK; (N,Y)/(Y,Y) = KELUAR.",
  },
  { path: "latency_ms", type: "number", desc: "Total waktu eksekusi query backend dalam milidetik." },
];

/** Sub-menu "SM-ANALITIK - API" — Dokumentasi & uji live /get-cctv, /daily/traffic, dan /daily/people. */
export default function SmAnalitikApiPanel() {
  const baseUrl = typeof window !== "undefined" ? window.location.origin : "http://localhost:4011";

  const [copiedKey, setCopiedKey] = useState("");

  // 1) /get-cctv state
  const [wilayah, setWilayah] = useState("all");
  const [statusCctv, setStatusCctv] = useState("all");
  const [compactJson, setCompactJson] = useState(true);
  const [snippetLang, setSnippetLang] = useState("curl");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // 2) /daily/traffic & /daily/people state
  const [dailyType, setDailyType] = useState("traffic"); // "traffic" | "people"
  const [dailyWilayah, setDailyWilayah] = useState("sc-jogja");
  const [dailyTanggal, setDailyTanggal] = useState(todayLocalIso);
  const [dailyCctvOptions, setDailyCctvOptions] = useState([]);
  const [dailyNamaCctv, setDailyNamaCctv] = useState("");
  const [dailyLoading, setDailyLoading] = useState(false);
  const [dailyError, setDailyError] = useState("");
  const [dailyData, setDailyData] = useState(null);

  async function fetchLive(w = wilayah, st = statusCctv) {
    setLoading(true);
    setError("");
    try {
      const res = await getCctvApiList({ wilayah: w, statusCctv: st });
      setData(res);
    } catch (err) {
      setError(err.message || "Gagal memuat respon /get-cctv");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchLive(wilayah, statusCctv);
  }, [wilayah, statusCctv]);

  // Muat daftar CCTV untuk dropdown tester /daily/traffic & /daily/people
  useEffect(() => {
    let cancelled = false;
    async function loadCctvForWilayah() {
      try {
        const res = await getCctvApiList({ wilayah: dailyWilayah, statusCctv: "all" });
        if (cancelled) return;
        const list = (res?.data || [])
          .map((item) => item.nama_cctv)
          .filter(Boolean);
        setDailyCctvOptions(list);
        if (list.length > 0) {
          setDailyNamaCctv((prev) => (list.includes(prev) ? prev : list[0]));
        } else {
          setDailyNamaCctv("");
        }
      } catch {
        if (!cancelled) setDailyCctvOptions([]);
      }
    }
    loadCctvForWilayah();
    return () => {
      cancelled = true;
    };
  }, [dailyWilayah]);

  async function handleTestDaily(e) {
    e?.preventDefault();
    if (!dailyWilayah || !dailyNamaCctv.trim()) return;
    setDailyLoading(true);
    setDailyError("");
    setDailyData(null);
    try {
      const fn = dailyType === "traffic" ? getDailyTraffic : getDailyPeople;
      const res = await fn({
        wilayah: dailyWilayah,
        namaCctv: dailyNamaCctv.trim(),
        tanggal: dailyTanggal,
      });
      setDailyData(res);
    } catch (err) {
      setDailyError(err.message || `Gagal memuat /daily/${dailyType}`);
    } finally {
      setDailyLoading(false);
    }
  }

  async function copyText(text, key) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? "" : prev)), 1800);
    } catch {
      // ignore clipboard error
    }
  }

  const queryParams = new URLSearchParams({
    wilayah,
    status_cctv: statusCctv,
  }).toString();
  const endpointUrl = `${baseUrl}/get-cctv?${queryParams}`;

  const dailyParams = new URLSearchParams({
    wilayah: dailyWilayah,
    nama_cctv: dailyNamaCctv || "",
    tanggal: dailyTanggal || todayLocalIso(),
  }).toString();
  const dailyEndpointUrl = `${baseUrl}/daily/${dailyType}?${dailyParams}`;

  const displayJson = (() => {
    if (!data) return "";
    if (!compactJson) return JSON.stringify(data, null, 2);
    const preview = {
      ...data,
      data: (data.data || []).slice(0, 3),
      _note:
        (data.data || []).length > 3
          ? `Menampilkan 3 dari ${data.data.length} item (nonaktifkan Ringkas untuk melihat semua)`
          : undefined,
    };
    return JSON.stringify(preview, null, 2);
  })();

  const codeSnippets = {
    curl: `# 1. List CCTV
curl -s "${endpointUrl}"

# 2. Counting Traffic per jam (1 titik CCTV)
curl -s "${baseUrl}/daily/traffic?${dailyParams}"

# 3. Counting People per jam (1 titik CCTV)
curl -s "${baseUrl}/daily/people?${dailyParams}"`,
    javascript: `// 1. List CCTV
const listRes = await fetch("${endpointUrl}");
const listJson = await listRes.json();

// 2. Daily Traffic per 1 CCTV
const trafficParams = new URLSearchParams({
  wilayah: "${dailyWilayah}",
  nama_cctv: "${dailyNamaCctv}",
  tanggal: "${dailyTanggal}",
});
const trafficJson = await (await fetch(\`${baseUrl}/daily/traffic?\${trafficParams}\`)).json();

// 3. Daily People per 1 CCTV
const peopleJson = await (await fetch(\`${baseUrl}/daily/people?\${trafficParams}\`)).json();`,
    python: `import requests

# 1. List CCTV
list_cctv = requests.get("${baseUrl}/get-cctv", params={"wilayah": "${wilayah}", "status_cctv": "${statusCctv}"}, timeout=20).json()

# 2. Daily Traffic per 1 CCTV
params = {"wilayah": "${dailyWilayah}", "nama_cctv": "${dailyNamaCctv}", "tanggal": "${dailyTanggal}"}
traffic = requests.get("${baseUrl}/daily/traffic", params=params, timeout=20).json()

# 3. Daily People per 1 CCTV
people = requests.get("${baseUrl}/daily/people", params=params, timeout=20).json()`,
  };

  function CopyBtn({ copyId, text, label = "Copy" }) {
    const active = copiedKey === copyId;
    return (
      <button
        type="button"
        onClick={() => copyText(text, copyId)}
        className={`h-7 px-2.5 rounded border text-xs font-medium transition-colors whitespace-nowrap ${
          active
            ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
            : "border-[#2a3240] bg-[#1a2333] text-[#d7dee8] hover:bg-[#243044]"
        }`}
      >
        {active ? "Tersalin" : label}
      </button>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {/* Section 1: GET /get-cctv */}
      <div className="panel p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h2 className="kicker">1. API Daftar CCTV — GET /get-cctv</h2>
            <p className="text-xs text-[#6d788a] mt-0.5">
              Mengambil daftar CCTV lengkap (Polda, Polres, Provinsi, Kota, Channel ID, Jenis CCTV, dan Keterangan CCTV).
            </p>
          </div>
          <span className="text-[11px] font-mono px-2 py-0.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300">
            GET /get-cctv
          </span>
        </div>

        <div className="flex items-center gap-2 bg-[#0e1218] border border-[#2a3240] rounded px-3 py-2 flex-wrap">
          <span className="px-1.5 py-0.5 rounded bg-[#2f6fed]/20 border border-[#2f6fed]/50 font-mono text-[11px] font-semibold text-blue-200">
            GET
          </span>
          <code className="font-mono text-xs text-[#e7edf5] break-all flex-1">{endpointUrl}</code>
          <CopyBtn copyId="url" text={endpointUrl} label="Copy URL" />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_auto] gap-2 items-end">
          <div>
            <label className="block text-[11px] text-[#8b97a8] mb-1">
              Parameter <code className="text-[#c5d0dc]">wilayah</code> (bisa dipisah koma)
            </label>
            <select value={wilayah} onChange={(e) => setWilayah(e.target.value)} className="field">
              {WILAYAH_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-[#8b97a8] mb-1">
              Parameter <code className="text-[#c5d0dc]">status_cctv</code>
            </label>
            <select value={statusCctv} onChange={(e) => setStatusCctv(e.target.value)} className="field">
              {STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={() => fetchLive(wilayah, statusCctv)}
            disabled={loading}
            className="h-[34px] px-4 rounded bg-[#2f6fed] text-xs font-semibold text-white hover:bg-[#3d7eff] disabled:opacity-50 whitespace-nowrap"
          >
            {loading ? "Menguji..." : "Test Live"}
          </button>
        </div>

        {data && (
          <div className="flex items-center gap-3 flex-wrap text-xs text-[#8b97a8] pt-1 border-t border-[#232a36]">
            <span>
              Total: <strong className="text-[#e7edf5] font-mono">{data.total}</strong>
            </span>
            <span>
              Latency: <strong className="text-emerald-300 font-mono">{data.latency_ms} ms</strong>
            </span>
            {(data.sources || []).map((s) => (
              <span key={s.id} className="font-mono text-[11px]">
                {s.wilayah}: <strong className={s.ok ? "text-[#c5d0dc]" : "text-red-300"}>{s.ok ? s.count : "err"}</strong>
              </span>
            ))}
          </div>
        )}
      </div>

      {error && (
        <div className="px-3 py-2 rounded border border-red-500/40 bg-red-500/10 text-xs text-red-300">
          {error}
        </div>
      )}

      {/* Section 2: GET /daily/traffic & GET /daily/people */}
      <div className="panel p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h2 className="kicker">2. API Counting Harian per 1 Titik Kamera — /daily/traffic &amp; /daily/people</h2>
            <p className="text-xs text-[#6d788a] mt-0.5">
              Agregasi sum per jam (00.00–24.00) dalam 1 hari untuk 1 kamera CCTV berdasarkan parameter{" "}
              <code className="bg-[#0e1218] px-1 rounded">wilayah</code>,{" "}
              <code className="bg-[#0e1218] px-1 rounded">nama_cctv</code>, dan{" "}
              <code className="bg-[#0e1218] px-1 rounded">tanggal</code>.
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setDailyType("traffic");
                setDailyData(null);
                setDailyError("");
              }}
              className={`h-7 px-2.5 rounded border text-xs font-mono font-medium ${
                dailyType === "traffic"
                  ? "border-[#2f6fed] bg-[#2f6fed]/20 text-white"
                  : "border-[#2a3240] bg-[#0e1218] text-[#8b97a8] hover:text-white"
              }`}
            >
              /daily/traffic
            </button>
            <button
              type="button"
              onClick={() => {
                setDailyType("people");
                setDailyData(null);
                setDailyError("");
              }}
              className={`h-7 px-2.5 rounded border text-xs font-mono font-medium ${
                dailyType === "people"
                  ? "border-[#2f6fed] bg-[#2f6fed]/20 text-white"
                  : "border-[#2a3240] bg-[#0e1218] text-[#8b97a8] hover:text-white"
              }`}
            >
              /daily/people
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 bg-[#0e1218] border border-[#2a3240] rounded px-3 py-2 flex-wrap">
          <span className="px-1.5 py-0.5 rounded bg-[#2f6fed]/20 border border-[#2f6fed]/50 font-mono text-[11px] font-semibold text-blue-200">
            GET
          </span>
          <code className="font-mono text-xs text-[#e7edf5] break-all flex-1">{dailyEndpointUrl}</code>
          <CopyBtn copyId="daily-url" text={dailyEndpointUrl} label="Copy URL" />
        </div>

        <form onSubmit={handleTestDaily} className="grid grid-cols-1 md:grid-cols-[180px_1fr_160px_auto] gap-2 items-end">
          <div>
            <label className="block text-[11px] text-[#8b97a8] mb-1">wilayah</label>
            <select
              value={dailyWilayah}
              onChange={(e) => setDailyWilayah(e.target.value)}
              className="field"
            >
              {SINGLE_WILAYAH_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-[#8b97a8] mb-1">nama_cctv</label>
            <input
              list="daily-cctv-options"
              value={dailyNamaCctv}
              onChange={(e) => setDailyNamaCctv(e.target.value)}
              placeholder="Pilih atau ketik nama_cctv..."
              className="field font-mono"
            />
            <datalist id="daily-cctv-options">
              {dailyCctvOptions.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </div>

          <div>
            <label className="block text-[11px] text-[#8b97a8] mb-1">tanggal</label>
            <input
              type="date"
              value={dailyTanggal}
              onChange={(e) => setDailyTanggal(e.target.value)}
              className="field font-mono"
            />
          </div>

          <button
            type="submit"
            disabled={dailyLoading || !dailyNamaCctv.trim()}
            className="h-[34px] px-4 rounded bg-[#2f6fed] text-xs font-semibold text-white hover:bg-[#3d7eff] disabled:opacity-50 whitespace-nowrap"
          >
            {dailyLoading ? "Menguji..." : "Test Live"}
          </button>
        </form>

        {dailyError && (
          <div className="px-3 py-2 rounded border border-red-500/40 bg-red-500/10 text-xs text-red-300">
            {dailyError}
          </div>
        )}

        {dailyData && (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2 flex-wrap text-xs text-[#8b97a8]">
              <div className="flex items-center gap-3 flex-wrap">
                <span>
                  Tabel: <code className="text-[#c5d0dc]">{dailyData.db_name}.{dailyData.table_name}</code>
                </span>
                {dailyType === "traffic" ? (
                  <span>
                    Total Harian:{" "}
                    <strong className="text-emerald-300 font-mono">{dailyData.totals?.total ?? 0}</strong>
                    {(dailyData.categories || []).length > 0 && (
                      <span className="ml-1.5">
                        (
                        {(dailyData.categories || [])
                          .map((cat) => `${cat}: ${dailyData.totals?.[cat] ?? 0}`)
                          .join(", ")}
                        )
                      </span>
                    )}
                  </span>
                ) : (
                  <span>
                    Total Harian:{" "}
                    <strong className="text-emerald-300 font-mono">{dailyData.totals?.total ?? 0}</strong>{" "}
                    (pria: {dailyData.totals?.pria ?? 0}, wanita: {dailyData.totals?.wanita ?? 0}, tidak_teridentifikasi:{" "}
                    {dailyData.totals?.tidak_teridentifikasi ?? 0})
                  </span>
                )}
                <span>
                  Latency: <strong className="text-[#e7edf5] font-mono">{dailyData.latency_ms} ms</strong>
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <CopyBtn copyId="daily-json" text={JSON.stringify(dailyData, null, 2)} label="Copy JSON" />
                <button
                  type="button"
                  onClick={() => downloadJson(`daily_${dailyType}_${dailyWilayah}_${dailyTanggal}.json`, dailyData)}
                  className="h-7 px-2.5 rounded border border-[#2a3240] bg-[#1a2333] text-xs font-medium text-[#d7dee8] hover:bg-[#243044]"
                >
                  Download JSON
                </button>
              </div>
            </div>
            <pre className="p-3 rounded bg-[#0e1218] border border-[#2a3240] text-xs font-mono text-[#c5d0dc] overflow-auto max-h-80">
              {JSON.stringify(dailyData, null, 2)}
            </pre>
          </div>
        )}
      </div>

      {/* Section 3: Snippets */}
      <div className="panel p-4 flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="kicker">Contoh Request</h3>
          <div className="flex items-center gap-1.5">
            {["curl", "javascript", "python"].map((lang) => (
              <button
                key={lang}
                type="button"
                onClick={() => setSnippetLang(lang)}
                className={`h-7 px-2.5 rounded border text-xs font-medium ${
                  snippetLang === lang
                    ? "border-[#2f6fed] bg-[#2f6fed]/20 text-white"
                    : "border-[#2a3240] bg-[#0e1218] text-[#8b97a8] hover:text-white"
                }`}
              >
                {lang === "curl" ? "cURL" : lang === "javascript" ? "JavaScript" : "Python"}
              </button>
            ))}
            <CopyBtn copyId="snippet" text={codeSnippets[snippetLang]} label="Copy Kode" />
          </div>
        </div>
        <pre className="p-3 rounded bg-[#0e1218] border border-[#2a3240] text-xs font-mono text-[#d7dee8] overflow-x-auto">
          {codeSnippets[snippetLang]}
        </pre>
      </div>

      {/* Section 4: Live JSON /get-cctv */}
      <div className="panel p-4 flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="kicker">Live Response JSON — GET /get-cctv</h3>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-[#8b97a8] cursor-pointer">
              <input
                type="checkbox"
                checked={compactJson}
                onChange={(e) => setCompactJson(e.target.checked)}
              />
              Ringkas (3 item)
            </label>
            {data && (
              <>
                <CopyBtn copyId="json" text={JSON.stringify(data, null, 2)} label="Copy JSON" />
                <button
                  type="button"
                  onClick={() => downloadJson(`get-cctv_${wilayah}_${statusCctv}.json`, data)}
                  className="h-7 px-2.5 rounded border border-[#2a3240] bg-[#1a2333] text-xs font-medium text-[#d7dee8] hover:bg-[#243044]"
                >
                  Download JSON
                </button>
              </>
            )}
          </div>
        </div>
        {loading ? (
          <div className="p-4 text-xs text-[#8b97a8]">Memuat response JSON...</div>
        ) : (
          <pre className="p-3 rounded bg-[#0e1218] border border-[#2a3240] text-xs font-mono text-[#c5d0dc] overflow-auto max-h-96">
            {displayJson}
          </pre>
        )}
      </div>

      {/* Section 5: Field Docs */}
      <div className="panel p-4 flex flex-col gap-2">
        <h3 className="kicker">Struktur Field Response — GET /get-cctv</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-[#141922] text-[#8b97a8]">
              <tr>
                <th className="px-3 py-2 font-medium border-b border-[#232a36]">Field</th>
                <th className="px-3 py-2 font-medium border-b border-[#232a36]">Tipe</th>
                <th className="px-3 py-2 font-medium border-b border-[#232a36]">Keterangan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1d2430]">
              {RESPONSE_FIELDS.map((f) => (
                <tr key={f.path} className="hover:bg-[#141922]">
                  <td className="px-3 py-1.5 font-mono text-[#e7edf5] whitespace-nowrap">{f.path}</td>
                  <td className="px-3 py-1.5 font-mono text-blue-300 whitespace-nowrap">{f.type}</td>
                  <td className="px-3 py-1.5 text-[#c5d0dc]">{f.desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
