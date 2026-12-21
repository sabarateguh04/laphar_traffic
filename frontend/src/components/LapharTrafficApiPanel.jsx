import { useEffect, useState } from "react";
import { getLapharTraffic, getLapharTrafficSources } from "../services/api.js";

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

const COUNTING_FIELDS = [
  { path: "date", type: "string", desc: "Tanggal laporan dalam format YYYY-MM-DD." },
  { path: "jenis_kendaraan", type: "string | null", desc: "Filter jenis kendaraan yang aktif, atau null jika semua jenis." },
  { path: "jenis_options", type: "string[]", desc: "Daftar nilai valid untuk filter jenis_kendaraan (dari mstr_jenis_kendaraan)." },
  { path: "locations[]", type: "object[]", desc: "10 titik batas provinsi DIY–Jateng (urutan kolom tabel counting)." },
  { path: "locations[].key", type: "string", desc: "Key unik lokasi, dipakai untuk membaca nilai di rows[].values[key] dan totals.by_location[key]." },
  { path: "locations[].label", type: "string", desc: "Label header kolom tabel (mis. SP PRAMBANAN)." },
  { path: "locations[].in_code / out_code", type: "string", desc: "Kode CCTV arah masuk dan keluar (mis. CTV002 / CTV145)." },
  { path: "locations[].in_nama / out_nama", type: "string", desc: "Nama lengkap CCTV dari tabel tbl_cctv." },
  { path: "rows[]", type: "object[]", desc: "24 baris agregasi per jam (hour 0 sampai 23)." },
  { path: "rows[].hour", type: "number", desc: "Angka jam 0–23." },
  { path: "rows[].jam", type: "string", desc: "Label rentang jam (mis. 00.00-01.00)." },
  { path: "rows[].values[loc.key].masuk", type: "number", desc: "Jumlah kendaraan masuk pada jam dan lokasi tersebut." },
  { path: "rows[].values[loc.key].keluar", type: "number", desc: "Jumlah kendaraan keluar pada jam dan lokasi tersebut." },
  { path: "rows[].jumlah_masuk / jumlah_keluar", type: "number", desc: "Total masuk / keluar seluruh lokasi pada jam tersebut." },
  { path: "totals.by_location[loc.key]", type: "object", desc: "Akumulasi 24 jam { masuk, keluar } untuk setiap lokasi." },
  { path: "totals.jumlah_masuk / jumlah_keluar", type: "number", desc: "Grand total kendaraan masuk dan keluar hari tersebut." },
  { path: "server_id / server_name / db_name", type: "string", desc: "Identitas sumber data (tanpa kredensial database)." },
  { path: "latency_ms", type: "number", desc: "Waktu eksekusi query backend dalam milidetik." },
];

const SOURCE_FIELDS = [
  { path: "source.server_id", type: "string", desc: "ID server sumber (sm_jogja)." },
  { path: "source.server_name", type: "string", desc: "Nama tampilan server sumber (SM Jogja)." },
  { path: "source.db_name", type: "string", desc: "Nama database PostgreSQL sumber (sm_master_data)." },
  { path: "source.tables", type: "string[]", desc: "Daftar tabel yang digunakan dalam perhitungan dan mapping." },
  { path: "source.relation", type: "string", desc: "Relasi join utama antara data traffic dan master CCTV." },
  { path: "jenis_options", type: "string[]", desc: "Daftar kategori jenis kendaraan yang dapat dipakai di parameter jenis_kendaraan." },
  { path: "total_locations", type: "number", desc: "Jumlah lokasi batas provinsi (10)." },
  { path: "total_cctv", type: "number", desc: "Jumlah total kamera CCTV yang dimonitor (20: 10 masuk + 10 keluar)." },
  { path: "locations[].key / label", type: "string", desc: "Key unik dan label kolom lokasi Laphar." },
  { path: "locations[].in_code / in_nama", type: "string", desc: "Kode dan nama lengkap CCTV arah masuk." },
  { path: "locations[].in_masuk_prov / in_keluar_prov", type: "any", desc: "Atribut masuk_prov & keluar_prov dari tbl_cctv untuk CCTV masuk." },
  { path: "locations[].out_code / out_nama", type: "string", desc: "Kode dan nama lengkap CCTV arah keluar." },
  { path: "locations[].out_masuk_prov / out_keluar_prov", type: "any", desc: "Atribut masuk_prov & keluar_prov dari tbl_cctv untuk CCTV keluar." },
  { path: "latency_ms", type: "number", desc: "Waktu eksekusi query metadata dalam milidetik." },
];

/** Sub-menu "Laphar Traffic - API" — Dokumentasi & uji live respon JSON untuk integrasi eksternal. */
export default function LapharTrafficApiPanel() {
  const baseUrl = typeof window !== "undefined" ? window.location.origin : "http://localhost:4011";

  const [copiedKey, setCopiedKey] = useState("");
  const [date, setDate] = useState(todayLocalIso);
  const [jenisKendaraan, setJenisKendaraan] = useState("");
  const [compactCountingJson, setCompactCountingJson] = useState(true);
  const [snippetLang, setSnippetLang] = useState("curl");

  const [countingData, setCountingData] = useState(null);
  const [countingLoading, setCountingLoading] = useState(true);
  const [countingError, setCountingError] = useState("");

  const [sourcesData, setSourcesData] = useState(null);
  const [sourcesLoading, setSourcesLoading] = useState(true);
  const [sourcesError, setSourcesError] = useState("");

  async function copyText(text, key) {
    let ok = false;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        ok = true;
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? "" : prev));
      }, 1800);
    }
  }

  async function fetchCounting(targetDate = date, targetJenis = jenisKendaraan) {
    setCountingLoading(true);
    setCountingError("");
    try {
      const res = await getLapharTraffic({
        date: targetDate,
        jenisKendaraan: targetJenis || undefined,
      });
      setCountingData(res);
    } catch (err) {
      setCountingError(err.message || "Gagal mengambil respon API counting");
    } finally {
      setCountingLoading(false);
    }
  }

  async function fetchSources() {
    setSourcesLoading(true);
    setSourcesError("");
    try {
      const res = await getLapharTrafficSources();
      setSourcesData(res);
    } catch (err) {
      setSourcesError(err.message || "Gagal mengambil respon API sumber data & CCTV");
    } finally {
      setSourcesLoading(false);
    }
  }

  useEffect(() => {
    fetchSources();
  }, []);

  useEffect(() => {
    fetchCounting(date, jenisKendaraan);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, jenisKendaraan]);

  const params = new URLSearchParams();
  if (date) params.set("date", date);
  if (jenisKendaraan) params.set("jenis_kendaraan", jenisKendaraan);
  const countingQuery = params.toString();
  const countingUrl = `${baseUrl}/api/integrations/laphar-traffic${countingQuery ? `?${countingQuery}` : ""}`;
  const sourcesUrl = `${baseUrl}/api/integrations/laphar-traffic/sources`;

  const countingCurl = `curl -s "${countingUrl}"`;
  const sourcesCurl = `curl -s "${sourcesUrl}"`;

  const jenisOptions = countingData?.jenis_options || sourcesData?.jenis_options || [];

  const countingDisplayJson = (() => {
    if (!countingData) return "";
    if (!compactCountingJson) return JSON.stringify(countingData, null, 2);
    const preview = {
      ...countingData,
      rows: countingData.rows.slice(0, 2),
      _catatan_preview: `Tampilan ringkas: 2 dari ${countingData.rows.length} baris jam ditampilkan. Klik "Lengkap (24 jam)", "Copy JSON", atau "Download .json" untuk data penuh.`,
    };
    return JSON.stringify(preview, null, 2);
  })();

  const sourcesDisplayJson = sourcesData ? JSON.stringify(sourcesData, null, 2) : "";

  const codeSnippets = {
    curl: `# 1. Tabel Hasil Counting (24 jam per lokasi)
curl -s "${countingUrl}"

# 2. Sumber Data dan CCTV (ringan, tanpa agregasi jam)
curl -s "${sourcesUrl}"`,
    javascript: `const BASE_URL = "${baseUrl}";

// 1. Ambil Tabel Hasil Counting
const countingParams = new URLSearchParams({
  date: "${date || todayLocalIso()}",${jenisKendaraan ? `\n  jenis_kendaraan: "${jenisKendaraan}",` : ""}
});
const countingRes = await fetch(\`\${BASE_URL}/api/integrations/laphar-traffic?\${countingParams}\`);
const counting = await countingRes.json();
console.log("Grand total masuk/keluar:", counting.totals.jumlah_masuk, counting.totals.jumlah_keluar);

// 2. Ambil Sumber Data dan Daftar 20 CCTV
const sourcesRes = await fetch(\`\${BASE_URL}/api/integrations/laphar-traffic/sources\`);
const sources = await sourcesRes.json();
console.log("Database:", sources.source.db_name, "CCTV:", sources.total_cctv);`,
    python: `import requests

BASE_URL = "${baseUrl}"

# 1. Ambil Tabel Hasil Counting
params = {"date": "${date || todayLocalIso()}"${jenisKendaraan ? `, "jenis_kendaraan": "${jenisKendaraan}"` : ""}}
counting = requests.get(f"{BASE_URL}/api/integrations/laphar-traffic", params=params, timeout=20).json()
print("Grand total masuk/keluar:", counting["totals"]["jumlah_masuk"], counting["totals"]["jumlah_keluar"])

# 2. Ambil Sumber Data dan Daftar 20 CCTV
sources = requests.get(f"{BASE_URL}/api/integrations/laphar-traffic/sources", timeout=15).json()
print("Database:", sources["source"]["db_name"], "CCTV:", sources["total_cctv"])`,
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
      {/* Header & Ringkasan Integrasi */}
      <div className="panel p-4">
        <div className="flex items-start justify-between gap-3 flex-wrap mb-3">
          <div>
            <h2 className="kicker mb-1">Dokumentasi API — Laphar Traffic</h2>
            <p className="text-xs text-[#c5d0dc] leading-relaxed max-w-3xl">
              Gunakan 2 endpoint JSON read-only di bawah ini untuk membagikan data <strong className="text-white">Laphar Traffic</strong> ke aplikasi atau pengguna lain tanpa perlu memberikan akses ke UI maupun kredensial database PostgreSQL.
            </p>
          </div>
          <a
            href="/docs"
            target="_blank"
            rel="noreferrer"
            className="h-8 px-3 inline-flex items-center rounded border border-[#2f6fed]/60 bg-[#1a2333] text-xs font-medium text-[#dce7f7] hover:bg-[#2f6fed] hover:text-white transition-colors whitespace-nowrap"
          >
            Buka Swagger UI (/docs)
          </a>
        </div>

        <div className="flex items-center gap-2 flex-wrap mb-3 p-2.5 rounded border border-[#2a3240] bg-[#0e1218]">
          <span className="text-[11px] uppercase tracking-wider text-[#6d788a] font-semibold">Base URL</span>
          <code className="text-xs font-mono text-emerald-300 flex-1 min-w-[180px] break-all">{baseUrl}</code>
          <CopyBtn copyId="base-url" text={baseUrl} label="Copy Base URL" />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          <div className="p-3 rounded border border-[#2a3240] bg-[#0e1218]">
            <div className="flex items-center gap-2 mb-1.5">
              <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-mono text-[10px] font-bold">
                GET
              </span>
              <code className="text-xs font-mono text-[#e7edf5]">/api/integrations/laphar-traffic</code>
            </div>
            <div className="text-xs font-semibold text-white mb-0.5">1. Tabel Hasil Counting</div>
            <p className="text-[11px] text-[#8b97a8] leading-relaxed">
              Mengembalikan agregasi traffic 24 jam untuk 10 lokasi (masuk &amp; keluar), total per jam, total per lokasi, grand total, sekaligus opsi filter dan metadata CCTV.
            </p>
          </div>

          <div className="p-3 rounded border border-[#2a3240] bg-[#0e1218]">
            <div className="flex items-center gap-2 mb-1.5">
              <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-mono text-[10px] font-bold">
                GET
              </span>
              <code className="text-xs font-mono text-[#e7edf5]">/api/integrations/laphar-traffic/sources</code>
            </div>
            <div className="text-xs font-semibold text-white mb-0.5">2. Sumber Data dan CCTV</div>
            <p className="text-[11px] text-[#8b97a8] leading-relaxed">
              Endpoint ringan (tanpa agregasi per jam) untuk mengambil informasi sumber server/database, relasi tabel, daftar <code className="text-[#c5d0dc]">jenis_kendaraan</code>, dan mapping 20 CCTV.
            </p>
          </div>
        </div>
      </div>

      {/* Bagian 1: API Tabel Hasil Counting */}
      <div className="panel p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="kicker">1. API Tabel Hasil Counting</h3>
          <span className="text-[11px] text-[#8b97a8]">Format respon: <code className="font-mono text-[#c5d0dc]">application/json</code> · Tanpa autentikasi</span>
        </div>

        <div className="flex items-center gap-2 flex-wrap p-2.5 rounded border border-[#2a3240] bg-[#0e1218]">
          <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-mono text-[10px] font-bold">
            GET
          </span>
          <code className="text-xs font-mono text-[#e7edf5] flex-1 min-w-[200px] break-all">{countingUrl}</code>
          <CopyBtn copyId="counting-url" text={countingUrl} label="Copy URL" />
          <CopyBtn copyId="counting-curl" text={countingCurl} label="Copy cURL" />
          <a
            href={countingUrl}
            target="_blank"
            rel="noreferrer"
            className="h-7 px-2.5 inline-flex items-center rounded border border-[#2a3240] bg-[#141922] text-xs font-medium text-[#c5d0dc] hover:border-[#2f6fed] hover:text-white whitespace-nowrap"
          >
            Buka JSON
          </a>
        </div>

        <div>
          <div className="text-xs font-semibold text-[#e7edf5] mb-1.5">Query Parameters</div>
          <div className="overflow-x-auto border border-[#2a3240] rounded bg-[#0e1218]">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-[#141922] text-[#8b97a8]">
                <tr>
                  <th className="px-3 py-2 font-medium border-b border-[#232a36]">Parameter</th>
                  <th className="px-3 py-2 font-medium border-b border-[#232a36]">Tipe</th>
                  <th className="px-3 py-2 font-medium border-b border-[#232a36]">Wajib</th>
                  <th className="px-3 py-2 font-medium border-b border-[#232a36]">Default</th>
                  <th className="px-3 py-2 font-medium border-b border-[#232a36]">Keterangan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1d2430]">
                <tr>
                  <td className="px-3 py-1.5 font-mono text-emerald-300">date</td>
                  <td className="px-3 py-1.5 font-mono text-[#8b97a8]">string</td>
                  <td className="px-3 py-1.5 text-[#8b97a8]">Opsional</td>
                  <td className="px-3 py-1.5 font-mono text-[#c5d0dc]">Hari ini</td>
                  <td className="px-3 py-1.5 text-[#c5d0dc]">Tanggal laporan format <code className="font-mono">YYYY-MM-DD</code> (mis. <code className="font-mono">{todayLocalIso()}</code>).</td>
                </tr>
                <tr>
                  <td className="px-3 py-1.5 font-mono text-emerald-300">jenis_kendaraan</td>
                  <td className="px-3 py-1.5 font-mono text-[#8b97a8]">string</td>
                  <td className="px-3 py-1.5 text-[#8b97a8]">Opsional</td>
                  <td className="px-3 py-1.5 font-mono text-[#c5d0dc]">(semua)</td>
                  <td className="px-3 py-1.5 text-[#c5d0dc]">
                    Filter kategori kendaraan:{" "}
                    {jenisOptions.length > 0 ? jenisOptions.join(", ") : "BUS, MOBIL BARANG, MOBIL PENUMPANG, RANSUS, SEPEDA MOTOR"}.
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div>
          <div className="text-xs font-semibold text-[#e7edf5] mb-1.5">Struktur Field Respon JSON (Tabel Hasil Counting)</div>
          <div className="overflow-x-auto border border-[#2a3240] rounded bg-[#0e1218] max-h-72 overflow-y-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-[#141922] text-[#8b97a8] sticky top-0">
                <tr>
                  <th className="px-3 py-2 font-medium border-b border-[#232a36]">Field</th>
                  <th className="px-3 py-2 font-medium border-b border-[#232a36]">Tipe</th>
                  <th className="px-3 py-2 font-medium border-b border-[#232a36]">Keterangan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1d2430]">
                {COUNTING_FIELDS.map((f) => (
                  <tr key={f.path} className="hover:bg-[#141922]">
                    <td className="px-3 py-1.5 font-mono text-[#e7edf5] whitespace-nowrap">{f.path}</td>
                    <td className="px-3 py-1.5 font-mono text-amber-300 whitespace-nowrap">{f.type}</td>
                    <td className="px-3 py-1.5 text-[#c5d0dc]">{f.desc}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="p-3 rounded border border-[#2a3240] bg-[#0e1218]">
          <div className="text-xs font-semibold text-[#e7edf5] mb-1">Panduan Singkat Pemetaan ke Tabel Counting</div>
          <ul className="list-disc list-inside text-[11px] text-[#c5d0dc] space-y-1">
            <li>
              <strong className="text-white">Header kolom</strong>: loop <code className="font-mono text-emerald-300">data.locations</code> untuk membuat 2 sub-kolom (<code className="font-mono">Masuk</code> / <code className="font-mono">Keluar</code>) dengan label <code className="font-mono">loc.label</code> serta kode <code className="font-mono">loc.in_code</code> dan <code className="font-mono">loc.out_code</code>.
            </li>
            <li>
              <strong className="text-white">Isi 24 baris jam</strong>: loop <code className="font-mono text-emerald-300">data.rows</code>, tampilkan <code className="font-mono">row.jam</code>, ambil angka tiap lokasi dari <code className="font-mono">row.values[loc.key].masuk</code> &amp; <code className="font-mono">row.values[loc.key].keluar</code>, lalu kolom kanan dari <code className="font-mono">row.jumlah_masuk</code> &amp; <code className="font-mono">row.jumlah_keluar</code>.
            </li>
            <li>
              <strong className="text-white">Baris TOTAL</strong>: ambil per lokasi dari <code className="font-mono text-emerald-300">data.totals.by_location[loc.key]</code> serta grand total dari <code className="font-mono">data.totals.jumlah_masuk</code> &amp; <code className="font-mono">data.totals.jumlah_keluar</code>.
            </li>
          </ul>
        </div>

        {/* Uji Live Counting */}
        <div className="border border-[#2a3240] rounded bg-[#0e1218] overflow-hidden">
          <div className="px-3 py-2.5 border-b border-[#232a36] bg-[#141922] flex items-end justify-between gap-3 flex-wrap">
            <div className="flex items-end gap-2.5 flex-wrap">
              <div>
                <label className="block text-[10px] text-[#8b97a8] mb-1">Tanggal</label>
                <input
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="field w-auto text-xs py-1"
                />
              </div>
              <div>
                <label className="block text-[10px] text-[#8b97a8] mb-1">Jenis Kendaraan</label>
                <select
                  value={jenisKendaraan}
                  onChange={(e) => setJenisKendaraan(e.target.value)}
                  className="field w-auto text-xs py-1 min-w-[155px]"
                >
                  <option value="">Semua Jenis</option>
                  {jenisOptions.map((j) => (
                    <option key={j} value={j}>
                      {j}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                onClick={() => fetchCounting(date, jenisKendaraan)}
                disabled={countingLoading}
                className="h-7 px-3 rounded bg-[#2f6fed] text-xs font-semibold text-white hover:bg-[#3d7eff] disabled:opacity-50"
              >
                {countingLoading ? "Memuat..." : "Ambil Respon Live"}
              </button>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <div className="seg">
                <button
                  type="button"
                  data-on={compactCountingJson}
                  onClick={() => setCompactCountingJson(true)}
                >
                  Ringkas (2 jam)
                </button>
                <button
                  type="button"
                  data-on={!compactCountingJson}
                  onClick={() => setCompactCountingJson(false)}
                >
                  Lengkap (24 jam)
                </button>
              </div>
              {countingData && (
                <>
                  <CopyBtn
                    copyId="counting-json"
                    text={JSON.stringify(countingData, null, 2)}
                    label="Copy JSON"
                  />
                  <button
                    type="button"
                    onClick={() => downloadJson(`laphar-traffic-${countingData.date}.json`, countingData)}
                    className="h-7 px-2.5 rounded border border-[#2a3240] bg-[#1a2333] text-xs font-medium text-[#d7dee8] hover:bg-[#243044]"
                  >
                    Download .json
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="px-3 py-1.5 border-b border-[#1d2430] flex items-center justify-between gap-2 flex-wrap text-[11px]">
            {countingError ? (
              <span className="text-red-300">{countingError}</span>
            ) : countingData ? (
              <div className="flex items-center gap-2 flex-wrap text-[#8b97a8]">
                <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-mono text-[10px]">
                  200 OK
                </span>
                <span>{countingData.latency_ms} ms</span>
                <span>·</span>
                <span>{countingData.locations.length} lokasi</span>
                <span>·</span>
                <span>{countingData.rows.length} baris jam</span>
                <span>·</span>
                <span>
                  Total: <span className="text-emerald-300 font-mono">{countingData.totals.jumlah_masuk}</span> masuk /{" "}
                  <span className="text-amber-300 font-mono">{countingData.totals.jumlah_keluar}</span> keluar
                </span>
              </div>
            ) : (
              <span className="text-[#8b97a8]">Memuat contoh respon JSON live...</span>
            )}
            {compactCountingJson && countingData && (
              <span className="text-amber-300/90">Preview dipotong (Copy/Download tetap 24 jam penuh)</span>
            )}
          </div>

          <pre className="p-3 text-[11px] font-mono text-[#c5d0dc] overflow-auto max-h-96 leading-relaxed">
            {countingLoading && !countingData
              ? "Memuat respon dari /api/integrations/laphar-traffic ..."
              : countingDisplayJson || "// Belum ada data"}
          </pre>
        </div>
      </div>

      {/* Bagian 2: API Sumber Data dan CCTV */}
      <div className="panel p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="kicker">2. API Sumber Data dan CCTV</h3>
          <span className="text-[11px] text-[#8b97a8]">Endpoint ringan untuk metadata &amp; daftar 20 CCTV</span>
        </div>

        <div className="flex items-center gap-2 flex-wrap p-2.5 rounded border border-[#2a3240] bg-[#0e1218]">
          <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-mono text-[10px] font-bold">
            GET
          </span>
          <code className="text-xs font-mono text-[#e7edf5] flex-1 min-w-[200px] break-all">{sourcesUrl}</code>
          <CopyBtn copyId="sources-url" text={sourcesUrl} label="Copy URL" />
          <CopyBtn copyId="sources-curl" text={sourcesCurl} label="Copy cURL" />
          <a
            href={sourcesUrl}
            target="_blank"
            rel="noreferrer"
            className="h-7 px-2.5 inline-flex items-center rounded border border-[#2a3240] bg-[#141922] text-xs font-medium text-[#c5d0dc] hover:border-[#2f6fed] hover:text-white whitespace-nowrap"
          >
            Buka JSON
          </a>
        </div>

        <p className="text-[11px] text-[#8b97a8]">
          Tidak memerlukan query parameter dan tidak menjalankan agregasi traffic per jam sehingga lebih cepat untuk mengambil daftar CCTV atau opsi filter. Sebagai catatan, field <code className="font-mono text-[#c5d0dc]">locations</code>, <code className="font-mono text-[#c5d0dc]">server_name</code>, dan <code className="font-mono text-[#c5d0dc]">db_name</code> juga sudah disertakan di respon endpoint pertama.
        </p>

        <div>
          <div className="text-xs font-semibold text-[#e7edf5] mb-1.5">Struktur Field Respon JSON (Sumber Data &amp; CCTV)</div>
          <div className="overflow-x-auto border border-[#2a3240] rounded bg-[#0e1218] max-h-64 overflow-y-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-[#141922] text-[#8b97a8] sticky top-0">
                <tr>
                  <th className="px-3 py-2 font-medium border-b border-[#232a36]">Field</th>
                  <th className="px-3 py-2 font-medium border-b border-[#232a36]">Tipe</th>
                  <th className="px-3 py-2 font-medium border-b border-[#232a36]">Keterangan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1d2430]">
                {SOURCE_FIELDS.map((f) => (
                  <tr key={f.path} className="hover:bg-[#141922]">
                    <td className="px-3 py-1.5 font-mono text-[#e7edf5] whitespace-nowrap">{f.path}</td>
                    <td className="px-3 py-1.5 font-mono text-amber-300 whitespace-nowrap">{f.type}</td>
                    <td className="px-3 py-1.5 text-[#c5d0dc]">{f.desc}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Uji Live Sources */}
        <div className="border border-[#2a3240] rounded bg-[#0e1218] overflow-hidden">
          <div className="px-3 py-2 border-b border-[#232a36] bg-[#141922] flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap text-[11px]">
              {sourcesError ? (
                <span className="text-red-300">{sourcesError}</span>
              ) : sourcesData ? (
                <>
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-mono text-[10px]">
                    200 OK
                  </span>
                  <span className="text-[#8b97a8]">{sourcesData.latency_ms} ms</span>
                  <span className="text-[#8b97a8]">·</span>
                  <span className="text-[#c5d0dc]">
                    {sourcesData.total_locations} lokasi · {sourcesData.total_cctv} CCTV
                  </span>
                </>
              ) : (
                <span className="text-[#8b97a8]">Memuat sumber data &amp; daftar CCTV...</span>
              )}
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={fetchSources}
                disabled={sourcesLoading}
                className="h-7 px-3 rounded bg-[#2f6fed] text-xs font-semibold text-white hover:bg-[#3d7eff] disabled:opacity-50"
              >
                {sourcesLoading ? "Memuat..." : "Ambil Respon Live"}
              </button>
              {sourcesData && (
                <>
                  <CopyBtn copyId="sources-json" text={sourcesDisplayJson} label="Copy JSON" />
                  <button
                    type="button"
                    onClick={() => downloadJson("laphar-traffic-sources.json", sourcesData)}
                    className="h-7 px-2.5 rounded border border-[#2a3240] bg-[#1a2333] text-xs font-medium text-[#d7dee8] hover:bg-[#243044]"
                  >
                    Download .json
                  </button>
                </>
              )}
            </div>
          </div>

          <pre className="p-3 text-[11px] font-mono text-[#c5d0dc] overflow-auto max-h-96 leading-relaxed">
            {sourcesLoading && !sourcesData
              ? "Memuat respon dari /api/integrations/laphar-traffic/sources ..."
              : sourcesDisplayJson || "// Belum ada data"}
          </pre>
        </div>
      </div>

      {/* Bagian 3: Contoh Kode Konsumsi API & Respon Error */}
      <div className="panel p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="kicker">3. Contoh Kode Konsumsi API &amp; Respon Error</h3>
          <div className="flex items-center gap-2">
            <div className="seg">
              <button type="button" data-on={snippetLang === "curl"} onClick={() => setSnippetLang("curl")}>
                cURL
              </button>
              <button
                type="button"
                data-on={snippetLang === "javascript"}
                onClick={() => setSnippetLang("javascript")}
              >
                JavaScript (fetch)
              </button>
              <button type="button" data-on={snippetLang === "python"} onClick={() => setSnippetLang("python")}>
                Python (requests)
              </button>
            </div>
            <CopyBtn copyId="snippet-code" text={codeSnippets[snippetLang]} label="Copy Kode" />
          </div>
        </div>

        <pre className="p-3 rounded border border-[#2a3240] bg-[#0e1218] text-[11px] font-mono text-[#c5d0dc] overflow-x-auto leading-relaxed">
          {codeSnippets[snippetLang]}
        </pre>

        <div>
          <div className="text-xs font-semibold text-[#e7edf5] mb-1.5">Respon Error Standar</div>
          <div className="overflow-x-auto border border-[#2a3240] rounded bg-[#0e1218]">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-[#141922] text-[#8b97a8]">
                <tr>
                  <th className="px-3 py-2 font-medium border-b border-[#232a36] w-28">HTTP Status</th>
                  <th className="px-3 py-2 font-medium border-b border-[#232a36]">Penyebab Umum</th>
                  <th className="px-3 py-2 font-medium border-b border-[#232a36]">Contoh Body JSON</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1d2430]">
                <tr>
                  <td className="px-3 py-1.5 font-mono text-amber-300">400 Bad Request</td>
                  <td className="px-3 py-1.5 text-[#c5d0dc]">Format <code className="font-mono">date</code> salah atau koneksi/query ke database sumber gagal.</td>
                  <td className="px-3 py-1.5 font-mono text-[#8b97a8]">{`{"detail": "Format tanggal harus YYYY-MM-DD"}`}</td>
                </tr>
                <tr>
                  <td className="px-3 py-1.5 font-mono text-red-300">404 Not Found</td>
                  <td className="px-3 py-1.5 text-[#c5d0dc]">Server <code className="font-mono">sm_jogja</code> belum terkonfigurasi di <code className="font-mono">backend/.env</code>.</td>
                  <td className="px-3 py-1.5 font-mono text-[#8b97a8]">{`{"detail": "Server integrasi tidak ditemukan"}`}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
