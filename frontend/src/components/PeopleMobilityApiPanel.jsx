import { useEffect, useRef, useState } from "react";
import { getPeopleCountingReport, getPeopleMobility, getPeopleMobilitySources } from "../services/api.js";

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
  { path: "gender", type: "string | null", desc: "Kode filter gender aktif ('1', '2', '0') atau null jika semua gender." },
  { path: "gender_label", type: "string | null", desc: "Label gender aktif (Pria, Wanita, Tidak Teridentifikasi) atau null." },
  { path: "gender_options[]", type: "object[]", desc: "Mapping kode gender: { code: '1', label: 'Pria' }, { code: '2', label: 'Wanita' }, { code: '0', label: 'Tidak Teridentifikasi' }." },
  { path: "category", type: "string | null", desc: "Filter kategori CCTV aktif (mis. OBJEK VITAL), atau null jika semua kategori." },
  { path: "category_options", type: "string[]", desc: "Daftar kategori CCTV yang tersedia pada tanggal tersebut." },
  { path: "cctv", type: "string | null", desc: "Filter nama/kode CCTV aktif (bisa dipisah koma), atau null jika semua CCTV." },
  { path: "locations[]", type: "object[]", desc: "Daftar CCTV aktif sesuai filter, terurut dari total tertinggi ke terendah." },
  { path: "locations[].key", type: "string", desc: "Key unik CCTV (mis. ctv051), dipakai untuk membaca rows[].values[key] & totals.by_location[key]." },
  { path: "locations[].code / label", type: "string", desc: "Kode CCTV (CTV051) dan label lokasi singkat." },
  { path: "locations[].channel_name", type: "string", desc: "Nama lengkap channel dari tabel summary_human_body." },
  { path: "locations[].category / instansi", type: "string | null", desc: "Metadata dari tbl_cctv & mstr_cctv_category." },
  { path: "rows[]", type: "object[]", desc: "24 baris agregasi per jam (hour 0 sampai 23)." },
  { path: "rows[].hour / jam", type: "number / string", desc: "Angka jam 0–23 dan label rentang jam (mis. 00.00-01.00)." },
  { path: "rows[].values[loc.key]", type: "object", desc: "{ pria, wanita, tidak_teridentifikasi, total } untuk jam & CCTV tersebut." },
  { path: "rows[].jumlah_pria / jumlah_wanita", type: "number", desc: "Total Pria ('1') dan Wanita ('2') seluruh CCTV hasil filter pada jam tersebut." },
  { path: "rows[].jumlah_tidak_teridentifikasi", type: "number", desc: "Total Tidak Teridentifikasi ('0') seluruh CCTV hasil filter pada jam tersebut." },
  { path: "rows[].jumlah_total", type: "number", desc: "Total seluruh gender & CCTV hasil filter pada jam tersebut." },
  { path: "totals.by_location[loc.key]", type: "object", desc: "Akumulasi 24 jam { pria, wanita, tidak_teridentifikasi, total } per CCTV." },
  { path: "totals.jumlah_pria / jumlah_wanita", type: "number", desc: "Grand total Pria ('1') dan Wanita ('2') sesuai filter hari tersebut." },
  { path: "totals.jumlah_tidak_teridentifikasi", type: "number", desc: "Grand total Tidak Teridentifikasi ('0') sesuai filter hari tersebut." },
  { path: "totals.jumlah_total", type: "number", desc: "Grand total People Mobility sesuai filter hari tersebut." },
  { path: "server_id / server_name / db_name / table_name", type: "string", desc: "Identitas sumber data (sm_integration.summary_human_body)." },
  { path: "latency_ms", type: "number", desc: "Waktu eksekusi query backend dalam milidetik." },
];

const SOURCE_FIELDS = [
  { path: "source.server_id / server_name", type: "string", desc: "Identitas server sumber (sm_jogja / SM Jogja)." },
  { path: "source.db_name", type: "string", desc: "Database sumber data counting (sm_integration)." },
  { path: "source.master_db_name", type: "string", desc: "Database master CCTV (sm_master_data)." },
  { path: "source.tables", type: "string[]", desc: "Daftar tabel: summary_human_body, tbl_cctv, mstr_cctv_category." },
  { path: "source.relation", type: "string", desc: "Relasi join: summary_human_body.channel_name = tbl_cctv.nama_cctv." },
  { path: "gender_mapping", type: "object", desc: "Mapping kode field gender: { '1': 'Pria', '2': 'Wanita', '0': 'Tidak Teridentifikasi' }." },
  { path: "gender_options[]", type: "object[]", desc: "Array opsi gender { code, label } — nilai valid parameter gender." },
  { path: "category_options", type: "string[]", desc: "Daftar kategori CCTV aktif — nilai valid parameter category." },
  { path: "total_cctv", type: "number", desc: "Jumlah CCTV People Mobility aktif." },
  { path: "locations[]", type: "object[]", desc: "Daftar CCTV valid untuk parameter cctv (code, label, channel_name, category, instansi, kecamatan, kota, nama_objek_vital)." },
  { path: "latency_ms", type: "number", desc: "Waktu eksekusi query metadata dalam milidetik." },
];

const MINI_RESULT_EXAMPLE = `{
  // 1) Metadata & filter yang sedang aktif
  "date": "2026-12-21",
  "gender": null,
  "gender_label": null,
  "category": null,
  "cctv": "CTV051",
  "category_options": ["BATAS KOTA", "DALAM KOTA", "OBJEK VITAL"],

  // 2) Daftar CCTV dinamis — ambil "key" untuk membaca rows & totals
  "locations": [
    {
      "key": "ctv051",
      "code": "CTV051",
      "label": "DISKOM YOGYA BENTENG V MALIOBORO",
      "channel_name": "CTV051 DISKOM YOGYA BENTENG V MALIOBORO",
      "category": "OBJEK VITAL"
    }
  ],

  // 3) Data 24 jam (hour 0..23) + Grand Total
  "rows": [
    {
      "hour": 0,
      "jam": "00.00-01.00",
      "values": {
        "ctv051": { "pria": 120, "wanita": 95, "tidak_teridentifikasi": 18, "total": 233 }
      },
      "jumlah_pria": 120,
      "jumlah_wanita": 95,
      "jumlah_tidak_teridentifikasi": 18,
      "jumlah_total": 233
    }
  ],
  "totals": {
    "by_location": {
      "ctv051": { "pria": 48000, "wanita": 41000, "tidak_teridentifikasi": 15271, "total": 104271 }
    },
    "jumlah_pria": 48000,
    "jumlah_wanita": 41000,
    "jumlah_tidak_teridentifikasi": 15271,
    "jumlah_total": 104271
  }
}`;

/** Sub-menu "People Mobility - API" — Panduan lengkap alur, asal nilai parameter, skenario & uji live. */
export default function PeopleMobilityApiPanel() {
  const baseUrl = typeof window !== "undefined" ? window.location.origin : "http://localhost:4011";
  const liveTesterRef = useRef(null);

  const [copiedKey, setCopiedKey] = useState("");
  const [date, setDate] = useState(todayLocalIso);
  const [gender, setGender] = useState("");
  const [category, setCategory] = useState("");
  const [cctv, setCctv] = useState("");
  const [compactJson, setCompactJson] = useState(true);
  const [snippetLang, setSnippetLang] = useState("curl");

  const [showCctvRef, setShowCctvRef] = useState(true);
  const [cctvRefSearch, setCctvRefSearch] = useState("");
  const [showFullFields, setShowFullFields] = useState(false);

  const [countingData, setCountingData] = useState(null);
  const [countingLoading, setCountingLoading] = useState(true);
  const [countingError, setCountingError] = useState("");

  const [sourcesData, setSourcesData] = useState(null);
  const [sourcesLoading, setSourcesLoading] = useState(true);
  const [sourcesError, setSourcesError] = useState("");

  const [reportData, setReportData] = useState(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState("");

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

  async function fetchCounting(
    targetDate = date,
    targetGender = gender,
    targetCategory = category,
    targetCctv = cctv
  ) {
    setCountingLoading(true);
    setCountingError("");
    try {
      const res = await getPeopleMobility({
        date: targetDate,
        gender: targetGender !== "" ? targetGender : undefined,
        category: targetCategory || undefined,
        cctv: targetCctv.trim() || undefined,
      });
      setCountingData(res);
    } catch (err) {
      setCountingError(err.message || "Gagal mengambil respon API People Mobility");
    } finally {
      setCountingLoading(false);
    }
  }

  async function fetchReport(targetDate = date) {
    setReportLoading(true);
    setReportError("");
    try {
      const res = await getPeopleCountingReport({ date: targetDate });
      setReportData(res);
    } catch (err) {
      setReportError(err.message || "Gagal mengambil laporan counting");
    } finally {
      setReportLoading(false);
    }
  }

  async function fetchSources() {
    setSourcesLoading(true);
    setSourcesError("");
    try {
      const res = await getPeopleMobilitySources();
      setSourcesData(res);
    } catch (err) {
      setSourcesError(err.message || "Gagal mengambil respon API sumber data People Mobility");
    } finally {
      setSourcesLoading(false);
    }
  }

  useEffect(() => {
    fetchSources();
  }, []);

  useEffect(() => {
    fetchCounting(date, gender, category, cctv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, gender, category]);

  function applyPresetAndTest(preset, shouldScroll = true) {
    const nextDate = preset.date ?? date;
    const nextGender = preset.gender ?? "";
    const nextCategory = preset.category ?? "";
    const nextCctv = preset.cctv ?? "";
    setDate(nextDate);
    setGender(nextGender);
    setCategory(nextCategory);
    setCctv(nextCctv);
    fetchCounting(nextDate, nextGender, nextCategory, nextCctv);
    if (shouldScroll) {
      liveTesterRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  const params = new URLSearchParams();
  if (date) params.set("date", date);
  if (gender !== "") params.set("gender", gender);
  if (category) params.set("category", category);
  if (cctv.trim()) params.set("cctv", cctv.trim());
  const countingQuery = params.toString();
  const countingUrl = `${baseUrl}/api/integrations/people-mobility${countingQuery ? `?${countingQuery}` : ""}`;
  const sourcesUrl = `${baseUrl}/api/integrations/people-mobility/sources`;

  const countingCurl = `curl -s "${countingUrl}"`;
  const sourcesCurl = `curl -s "${sourcesUrl}"`;

  const categoryOptions = sourcesData?.category_options || countingData?.category_options || [];
  const genderOptions = sourcesData?.gender_options || [
    { code: "1", label: "Pria" },
    { code: "2", label: "Wanita" },
    { code: "0", label: "Tidak Teridentifikasi" },
  ];
  const sourceLocations = sourcesData?.locations || [];
  const filteredSourceLocations = sourceLocations.filter((loc) => {
    const q = cctvRefSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      loc.code.toLowerCase().includes(q) ||
      loc.channel_name.toLowerCase().includes(q) ||
      (loc.category || "").toLowerCase().includes(q) ||
      (loc.instansi || "").toLowerCase().includes(q)
    );
  });

  const buildScenarioUrl = (opts) => {
    const sp = new URLSearchParams();
    sp.set("date", date || todayLocalIso());
    if (opts.gender !== undefined && opts.gender !== "") sp.set("gender", opts.gender);
    if (opts.category) sp.set("category", opts.category);
    if (opts.cctv) sp.set("cctv", opts.cctv);
    return `${baseUrl}/api/integrations/people-mobility?${sp.toString()}`;
  };

  const sampleCategory = categoryOptions.includes("OBJEK VITAL")
    ? "OBJEK VITAL"
    : categoryOptions[0] || "OBJEK VITAL";

  const scenarios = [
    {
      id: "all",
      badge: "Skenario 1",
      title: "Rekap Harian Penuh (Semua CCTV & Gender)",
      preset: { date, gender: "", category: "", cctv: "" },
      resultDesc:
        "Mengembalikan seluruh CCTV aktif hari itu, 24 baris jam lengkap dengan pria, wanita, tidak_teridentifikasi, total, serta grand total harian.",
    },
    {
      id: "gender",
      badge: "Skenario 2",
      title: "Filter 1 Gender (contoh: Pria saja)",
      preset: { date, gender: "1", category: "", cctv: "" },
      resultDesc:
        'Field gender bernilai "1" & gender_label: "Pria". Hanya angka pria yang terisi (wanita & tidak_teridentifikasi otomatis bernilai 0).',
    },
    {
      id: "category",
      badge: "Skenario 3",
      title: `Filter 1 Kategori (${sampleCategory})`,
      preset: { date, gender: "", category: sampleCategory, cctv: "" },
      resultDesc: `Array locations, rows[].jumlah_*, dan totals otomatis disaring hanya menjumlahkan CCTV berkategori ${sampleCategory}.`,
    },
    {
      id: "cctv",
      badge: "Skenario 4",
      title: "Filter Kawasan / Beberapa CCTV (MALIOBORO)",
      preset: { date, gender: "", category: "", cctv: "MALIOBORO" },
      resultDesc:
        'Bisa isi potongan nama ("MALIOBORO") atau kode dipisah koma ("CTV051,CTV144"). Respon hanya berisi CCTV yang cocok + total khususnya.',
    },
  ];

  const countingDisplayJson = (() => {
    if (!countingData) return "";
    if (!compactJson) return JSON.stringify(countingData, null, 2);
    const preview = {
      ...countingData,
      rows: countingData.rows.slice(0, 2),
      _catatan_preview: `Tampilan ringkas: 2 dari ${countingData.rows.length} baris jam ditampilkan. Klik "Lengkap (24 jam)", "Copy JSON", atau "Download .json" untuk data penuh.`,
    };
    return JSON.stringify(preview, null, 2);
  })();

  const sourcesDisplayJson = sourcesData ? JSON.stringify(sourcesData, null, 2) : "";

  const codeSnippets = {
    curl: `# LANGKAH 1: Ambil daftar nilai parameter valid (gender, category, cctv)
curl -s "${sourcesUrl}"

# LANGKAH 2: Ambil hasil counting sesuai parameter dari Langkah 1
curl -s "${countingUrl}"`,
    javascript: `const BASE_URL = "${baseUrl}";

// LANGKAH 1: Ambil daftar nilai valid untuk filter (gender, category, cctv)
const sourcesRes = await fetch(\`\${BASE_URL}/api/integrations/people-mobility/sources\`);
const sources = await sourcesRes.json();
console.log("Opsi gender:", sources.gender_options);       // 1=Pria, 2=Wanita, 0=Tidak Teridentifikasi
console.log("Opsi category:", sources.category_options);   // mis. ["BATAS KOTA", "DALAM KOTA", "OBJEK VITAL"]
console.log("Daftar CCTV:", sources.locations.map((l) => l.code));

// LANGKAH 2: Ambil data counting 24 jam menggunakan parameter dari Langkah 1
const params = new URLSearchParams({
  date: "${date || todayLocalIso()}",${gender !== "" ? `\n  gender: "${gender}",` : ""}${category ? `\n  category: "${category}",` : ""}${cctv.trim() ? `\n  cctv: "${cctv.trim()}",` : ""}
});
const res = await fetch(\`\${BASE_URL}/api/integrations/people-mobility?\${params}\`);
const mobility = await res.json();

// Cara membaca nilai per CCTV dari respon:
for (const loc of mobility.locations) {
  const tot = mobility.totals.by_location[loc.key];
  console.log(loc.code, loc.label, "=>", tot); // { pria, wanita, tidak_teridentifikasi, total }
}`,
    python: `import requests

BASE_URL = "${baseUrl}"

# LANGKAH 1: Ambil daftar nilai valid untuk filter (gender, category, cctv)
sources = requests.get(f"{BASE_URL}/api/integrations/people-mobility/sources", timeout=15).json()
print("Opsi gender:", sources["gender_options"])
print("Opsi category:", sources["category_options"])
print("Contoh kode CCTV:", [l["code"] for l in sources["locations"][:5]])

# LANGKAH 2: Ambil data counting 24 jam menggunakan parameter dari Langkah 1
params = {"date": "${date || todayLocalIso()}"${gender !== "" ? `, "gender": "${gender}"` : ""}${category ? `, "category": "${category}"` : ""}${cctv.trim() ? `, "cctv": "${cctv.trim()}"` : ""}}
mobility = requests.get(f"{BASE_URL}/api/integrations/people-mobility", params=params, timeout=20).json()

# Cara membaca nilai per CCTV dari respon:
for loc in mobility["locations"]:
    tot = mobility["totals"]["by_location"][loc["key"]]
    print(loc["code"], loc["label"], "=>", tot)  # pria, wanita, tidak_teridentifikasi, total`,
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
      {/* Bagian 0: Header, Perbedaan dengan Traffic & Alur 2 Langkah */}
      <div className="panel p-4 flex flex-col gap-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h2 className="kicker mb-1">Panduan API — People Mobility</h2>
            <p className="text-xs text-[#c5d0dc] leading-relaxed max-w-3xl">
              2 endpoint JSON read-only <strong className="text-white">(publik tanpa login)</strong> dari tabel{" "}
              <code className="font-mono text-emerald-300">summary_human_body</code>. Halaman ini disusun agar user lain langsung paham{" "}
              <strong className="text-white">urutan panggil API</strong>,{" "}
              <strong className="text-white">isi parameter didapat dari mana</strong>, dan{" "}
              <strong className="text-white">bentuk hasil JSON-nya</strong>.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap p-2.5 rounded border border-[#2a3240] bg-[#0e1218]">
          <span className="text-[11px] uppercase tracking-wider text-[#6d788a] font-semibold">Base URL</span>
          <code className="text-xs font-mono text-emerald-300 flex-1 min-w-[180px] break-all">{baseUrl}</code>
          <CopyBtn copyId="pm-base-url" text={baseUrl} label="Copy Base URL" />
        </div>

        {/* Callout Perbedaan dengan Laphar Traffic */}
        <div className="p-3 rounded border border-amber-500/35 bg-amber-500/10">
          <div className="text-xs font-semibold text-amber-200 mb-1">Perbedaan dengan API Laphar Traffic</div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] text-[#dbe3ee]">
            <div className="p-2 rounded bg-[#0e1218]/70 border border-[#2a3240]">
              <div className="font-semibold text-white mb-0.5">Laphar Traffic (Kendaraan)</div>
              <ul className="list-disc list-inside space-y-0.5 text-[#b6c2d2]">
                <li>10 lokasi batas provinsi <strong>statis / tetap</strong></li>
                <li>Nilai per sel: <code className="font-mono text-emerald-300">{`{ masuk, keluar }`}</code></li>
                <li>Filter kendaraan: <code className="font-mono">jenis_kendaraan</code></li>
              </ul>
            </div>
            <div className="p-2 rounded bg-[#0e1218]/70 border border-[#2a3240]">
              <div className="font-semibold text-white mb-0.5">People Mobility (Orang)</div>
              <ul className="list-disc list-inside space-y-0.5 text-[#b6c2d2]">
                <li>Daftar CCTV <strong>dinamis</strong> sesuai yang aktif di tanggal terpilih (urut terpadat)</li>
                <li>Nilai per sel: <code className="font-mono text-sky-300">{`{ pria, wanita, tidak_teridentifikasi, total }`}</code></li>
                <li>Filter tambahan: <code className="font-mono">gender</code>, <code className="font-mono">category</code>, dan <code className="font-mono">cctv</code></li>
              </ul>
            </div>
          </div>
        </div>

        {/* Alur 2 Langkah */}
        <div>
          <div className="text-xs font-semibold text-[#e7edf5] mb-1.5">Alur 2 Langkah Konsumsi API</div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            <div className="p-3 rounded border border-[#2f6fed]/50 bg-[#0e1218]">
              <div className="flex items-center gap-2 mb-1.5">
                <span className="px-1.5 py-0.5 rounded bg-[#2f6fed]/25 border border-[#2f6fed]/60 text-blue-200 font-mono text-[10px] font-bold">
                  LANGKAH 1
                </span>
                <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-mono text-[10px] font-bold">
                  GET
                </span>
                <code className="text-xs font-mono text-[#e7edf5] truncate">/api/integrations/people-mobility/sources</code>
              </div>
              <div className="text-xs font-semibold text-white mb-0.5">Ambil Daftar Nilai Parameter Valid</div>
              <p className="text-[11px] text-[#8b97a8] leading-relaxed">
                Panggil endpoint ringan ini terlebih dahulu untuk mendapatkan opsi valid <code className="text-[#c5d0dc]">gender</code>,{" "}
                <code className="text-[#c5d0dc]">category</code>, dan daftar kode/nama <code className="text-[#c5d0dc]">cctv</code> yang aktif.
              </p>
            </div>

            <div className="p-3 rounded border border-emerald-500/40 bg-[#0e1218]">
              <div className="flex items-center gap-2 mb-1.5">
                <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/50 text-emerald-200 font-mono text-[10px] font-bold">
                  LANGKAH 2
                </span>
                <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-mono text-[10px] font-bold">
                  GET
                </span>
                <code className="text-xs font-mono text-[#e7edf5] truncate">/api/integrations/people-mobility</code>
              </div>
              <div className="text-xs font-semibold text-white mb-0.5">Ambil Data Counting 24 Jam</div>
              <p className="text-[11px] text-[#8b97a8] leading-relaxed">
                Kirim parameter opsional (<code className="text-[#c5d0dc]">date</code>, <code className="text-[#c5d0dc]">gender</code>,{" "}
                <code className="text-[#c5d0dc]">category</code>, <code className="text-[#c5d0dc]">cctv</code>) dari Langkah 1 untuk mendapatkan tabel 24 jam &amp; total.
              </p>
            </div>
          </div>
        </div>

        <div className="p-3 rounded border border-teal-500/40 bg-[#0e1218]">
          <div className="flex items-center gap-2 mb-1.5 flex-wrap">
            <span className="px-1.5 py-0.5 rounded bg-teal-500/20 border border-teal-500/50 text-teal-200 font-mono text-[10px] font-bold">
              LAPORAN
            </span>
            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-mono text-[10px] font-bold">
              GET
            </span>
            <code className="text-xs font-mono text-[#e7edf5]">/api/integrations/people-mobility/counting-report</code>
          </div>
          <div className="text-xs font-semibold text-white mb-0.5">Laporan Counting Operasi Lilin</div>
          <p className="text-[11px] text-[#8b97a8] leading-relaxed mb-2">
            Parameter opsional <code className="text-[#c5d0dc]">date</code> (YYYY-MM-DD). Respon sudah dikelompokkan ke 6 kolom
            laporan: Malioboro, St. Yogyakarta, St. Lempuyangan, Bandara YIA keberangkatan, Bandara YIA kedatangan, dan
            Terminal Giwangan. Tiap jam berisi <code className="text-[#c5d0dc]">pria</code> dan <code className="text-[#c5d0dc]">wanita</code>{" "}
            (null jika jam belum ada data). Juga ada <code className="text-[#c5d0dc]">jumlah</code>,{" "}
            <code className="text-[#c5d0dc]">total_keseluruhan</code>, <code className="text-[#c5d0dc]">hari_ke</code>, dan{" "}
            <code className="text-[#c5d0dc]">title</code>.
          </p>
          <div className="flex items-center gap-2 flex-wrap">
            <code className="text-[11px] font-mono text-emerald-300 break-all">
              {baseUrl}/api/integrations/people-mobility/counting-report?date={date}
            </code>
            <button
              type="button"
              onClick={() => fetchReport(date)}
              disabled={reportLoading}
              className="h-7 px-2 rounded bg-[#0f766e] text-[11px] font-semibold text-white disabled:opacity-50"
            >
              {reportLoading ? "Memuat..." : "Uji laporan"}
            </button>
          </div>
          {reportError && <div className="mt-2 text-[11px] text-red-300">{reportError}</div>}
          {reportData && (
            <pre className="mt-2 max-h-56 overflow-auto text-[10px] leading-relaxed font-mono text-[#d7dee8] bg-[#141922] border border-[#2a3240] rounded p-2">
              {JSON.stringify(
                {
                  title: reportData.title,
                  date: reportData.date,
                  tanggal_label: reportData.tanggal_label,
                  hari_ke: reportData.hari_ke,
                  locations: reportData.locations?.map((loc) => ({
                    key: loc.key,
                    label: loc.label,
                    cctv_count: loc.cctv_count,
                  })),
                  jumlah: reportData.jumlah,
                  total_keseluruhan: reportData.total_keseluruhan,
                  grand_total: reportData.grand_total,
                  sample_row: reportData.rows?.[0],
                },
                null,
                2
              )}
            </pre>
          )}
        </div>
      </div>

      {/* Bagian 1: Panduan Parameter & Asal Nilainya (LIVE dari /sources) */}
      <div className="panel p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="kicker">1. Isi List Parameter &amp; Didapat Dari Mana</h3>
          <span className="text-[11px] text-[#8b97a8]">
            Semua parameter bersifat <strong className="text-[#c5d0dc]">opsional</strong> — kosongkan untuk mengambil seluruh data hari ini
          </span>
        </div>

        <div className="overflow-x-auto border border-[#2a3240] rounded bg-[#0e1218]">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-[#141922] text-[#8b97a8]">
              <tr>
                <th className="px-3 py-2 font-medium border-b border-[#232a36]">Parameter</th>
                <th className="px-3 py-2 font-medium border-b border-[#232a36]">Tipe / Default</th>
                <th className="px-3 py-2 font-medium border-b border-[#232a36]">Asal Nilai Parameter (Didapat Dari Mana)</th>
                <th className="px-3 py-2 font-medium border-b border-[#232a36]">Contoh Isi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1d2430]">
              <tr>
                <td className="px-3 py-2 font-mono text-emerald-300 font-semibold">date</td>
                <td className="px-3 py-2 text-[#8b97a8] whitespace-nowrap">
                  <code className="font-mono">string</code> · hari ini
                </td>
                <td className="px-3 py-2 text-[#c5d0dc]">
                  Bebas diisi tanggal laporan yang diinginkan dalam format ISO <code className="font-mono">YYYY-MM-DD</code>.
                </td>
                <td className="px-3 py-2 font-mono text-amber-200 whitespace-nowrap">{todayLocalIso()}</td>
              </tr>
              <tr>
                <td className="px-3 py-2 font-mono text-emerald-300 font-semibold">gender</td>
                <td className="px-3 py-2 text-[#8b97a8] whitespace-nowrap">
                  <code className="font-mono">string</code> · semua
                </td>
                <td className="px-3 py-2 text-[#c5d0dc]">
                  Statis dari <code className="font-mono text-blue-300">/sources → gender_options[].code</code> (atau{" "}
                  <code className="font-mono">gender_mapping</code>):{" "}
                  <code className="font-mono text-sky-300">1</code>=Pria,{" "}
                  <code className="font-mono text-pink-300">2</code>=Wanita,{" "}
                  <code className="font-mono text-slate-300">0</code>=Tidak Teridentifikasi.
                </td>
                <td className="px-3 py-2 font-mono text-amber-200 whitespace-nowrap">1 / 2 / 0</td>
              </tr>
              <tr>
                <td className="px-3 py-2 font-mono text-emerald-300 font-semibold">category</td>
                <td className="px-3 py-2 text-[#8b97a8] whitespace-nowrap">
                  <code className="font-mono">string</code> · semua
                </td>
                <td className="px-3 py-2 text-[#c5d0dc]">
                  Diambil dari <code className="font-mono text-blue-300">/sources → category_options[]</code> (sumber:{" "}
                  <code className="font-mono">mstr_cctv_category.category</code>).
                </td>
                <td className="px-3 py-2 font-mono text-amber-200 whitespace-nowrap">{sampleCategory}</td>
              </tr>
              <tr>
                <td className="px-3 py-2 font-mono text-emerald-300 font-semibold">cctv</td>
                <td className="px-3 py-2 text-[#8b97a8] whitespace-nowrap">
                  <code className="font-mono">string</code> · semua
                </td>
                <td className="px-3 py-2 text-[#c5d0dc]">
                  Diambil dari <code className="font-mono text-blue-300">/sources → locations[].code</code> atau{" "}
                  <code className="font-mono">channel_name</code>. Mendukung <em>partial match</em> &amp; multiple dipisah koma.
                </td>
                <td className="px-3 py-2 font-mono text-amber-200 whitespace-nowrap">MALIOBORO / CTV051,CTV144</td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Nilai Parameter Valid Live dari /sources */}
        <div className="p-3 rounded border border-[#2a3240] bg-[#0e1218] flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="text-xs font-semibold text-white">
              Daftar Nilai Parameter Valid Saat Ini{" "}
              <span className="font-normal text-[#8b97a8]">(diambil live dari /sources — klik untuk mencoba di Uji Live)</span>
            </div>
            <button
              type="button"
              onClick={fetchSources}
              disabled={sourcesLoading}
              className="h-6 px-2 rounded border border-[#2a3240] bg-[#1a2333] text-[11px] text-[#c5d0dc] hover:text-white disabled:opacity-50"
            >
              {sourcesLoading ? "Memuat..." : "Muat Ulang /sources"}
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <div className="text-[11px] text-[#8b97a8] mb-1.5">
                Nilai valid <code className="font-mono text-emerald-300">gender</code>:
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => applyPresetAndTest({ gender: "", category, cctv }, true)}
                  className={`px-2 py-1 rounded border text-[11px] font-mono ${
                    gender === ""
                      ? "border-[#2f6fed] bg-[#2f6fed]/25 text-white"
                      : "border-[#2a3240] bg-[#141922] text-[#c5d0dc] hover:border-[#2f6fed]"
                  }`}
                >
                  (semua)
                </button>
                {genderOptions.map((g) => (
                  <button
                    key={g.code}
                    type="button"
                    onClick={() => applyPresetAndTest({ gender: g.code, category, cctv }, true)}
                    className={`px-2 py-1 rounded border text-[11px] ${
                      gender === g.code
                        ? "border-[#2f6fed] bg-[#2f6fed]/25 text-white"
                        : "border-[#2a3240] bg-[#141922] text-[#c5d0dc] hover:border-[#2f6fed]"
                    }`}
                  >
                    <code className="font-mono text-amber-200">{g.code}</code> → {g.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="text-[11px] text-[#8b97a8] mb-1.5">
                Nilai valid <code className="font-mono text-emerald-300">category</code> ({categoryOptions.length}):
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => applyPresetAndTest({ gender, category: "", cctv }, true)}
                  className={`px-2 py-1 rounded border text-[11px] font-mono ${
                    category === ""
                      ? "border-[#2f6fed] bg-[#2f6fed]/25 text-white"
                      : "border-[#2a3240] bg-[#141922] text-[#c5d0dc] hover:border-[#2f6fed]"
                  }`}
                >
                  (semua)
                </button>
                {categoryOptions.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => applyPresetAndTest({ gender, category: cat, cctv }, true)}
                    className={`px-2 py-1 rounded border text-[11px] font-mono ${
                      category === cat
                        ? "border-[#2f6fed] bg-[#2f6fed]/25 text-white"
                        : "border-[#2a3240] bg-[#141922] text-[#c5d0dc] hover:border-[#2f6fed]"
                    }`}
                  >
                    {cat}
                  </button>
                ))}
                {categoryOptions.length === 0 && !sourcesLoading && (
                  <span className="text-[11px] text-[#6d788a]">Belum ada data kategori.</span>
                )}
              </div>
            </div>
          </div>

          <div className="pt-2 border-t border-[#1d2430]">
            <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
              <div className="text-[11px] text-[#8b97a8]">
                Nilai valid <code className="font-mono text-emerald-300">cctv</code> ({filteredSourceLocations.length} dari{" "}
                {sourceLocations.length} CCTV aktif):
              </div>
              <div className="flex items-center gap-2">
                {showCctvRef && (
                  <input
                    value={cctvRefSearch}
                    onChange={(e) => setCctvRefSearch(e.target.value)}
                    placeholder="Cari kode / nama CCTV..."
                    className="h-7 px-2 rounded bg-[#141922] border border-[#2a3240] text-xs text-[#e7edf5] w-48 focus:outline-none focus:border-[#3d7eff]"
                  />
                )}
                <button
                  type="button"
                  onClick={() => setShowCctvRef((v) => !v)}
                  className="h-7 px-2.5 rounded border border-[#2a3240] bg-[#141922] text-[11px] text-[#c5d0dc] hover:text-white"
                >
                  {showCctvRef ? "Sembunyikan List" : "Tampilkan List CCTV"}
                </button>
              </div>
            </div>

            {showCctvRef && (
              <div className="max-h-56 overflow-y-auto border border-[#232a36] rounded">
                <table className="w-full text-left text-[11px] border-collapse">
                  <thead className="bg-[#141922] text-[#8b97a8] sticky top-0">
                    <tr>
                      <th className="px-2.5 py-1.5 font-medium border-b border-[#232a36]">Kode (code)</th>
                      <th className="px-2.5 py-1.5 font-medium border-b border-[#232a36]">Nama Lengkap (channel_name)</th>
                      <th className="px-2.5 py-1.5 font-medium border-b border-[#232a36]">Kategori</th>
                      <th className="px-2.5 py-1.5 font-medium border-b border-[#232a36] text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1d2430]">
                    {filteredSourceLocations.map((loc) => (
                      <tr key={loc.key} className="hover:bg-[#141922]">
                        <td className="px-2.5 py-1 font-mono text-amber-200 whitespace-nowrap">{loc.code}</td>
                        <td className="px-2.5 py-1 font-mono text-[#e7edf5]">{loc.channel_name}</td>
                        <td className="px-2.5 py-1 text-[#8b97a8] whitespace-nowrap">{loc.category || "-"}</td>
                        <td className="px-2.5 py-1 text-right whitespace-nowrap">
                          <div className="inline-flex gap-1">
                            <button
                              type="button"
                              onClick={() => applyPresetAndTest({ gender, category, cctv: loc.code }, true)}
                              className="px-2 py-0.5 rounded border border-[#2f6fed]/60 bg-[#2f6fed]/15 text-[10px] text-blue-200 hover:bg-[#2f6fed] hover:text-white"
                            >
                              Pakai di Uji Live
                            </button>
                            <button
                              type="button"
                              onClick={() => copyText(loc.code, `ref-${loc.key}`)}
                              className="px-2 py-0.5 rounded border border-[#2a3240] bg-[#141922] text-[10px] text-[#c5d0dc] hover:text-white"
                            >
                              {copiedKey === `ref-${loc.key}` ? "Tersalin" : "Copy"}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {filteredSourceLocations.length === 0 && (
                      <tr>
                        <td colSpan={4} className="px-2.5 py-3 text-center text-[#6d788a]">
                          {sourcesLoading ? "Memuat daftar CCTV..." : "Tidak ada CCTV cocok dengan pencarian."}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Bagian 2: Contoh Skenario Request -> Hasil */}
      <div className="panel p-4 flex flex-col gap-3">
        <div>
          <h3 className="kicker">2. Contoh Skenario Request → Hasil (Result-nya Seperti Apa)</h3>
          <p className="text-[11px] text-[#8b97a8] mt-0.5">
            Pilih skenario di bawah untuk menyalin URL contoh atau langsung menjalankannya di panel Uji Live.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          {scenarios.map((sc) => {
            const scUrl = buildScenarioUrl(sc.preset);
            return (
              <div
                key={sc.id}
                className="p-3 rounded border border-[#2a3240] bg-[#0e1218] flex flex-col gap-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white">{sc.title}</span>
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#1a2333] border border-[#2a3240] text-[#8b97a8]">
                    {sc.badge}
                  </span>
                </div>
                <code className="text-[11px] font-mono text-emerald-300 bg-[#141922] px-2 py-1.5 rounded border border-[#232a36] break-all">
                  GET {scUrl}
                </code>
                <p className="text-[11px] text-[#b6c2d2] leading-relaxed">{sc.resultDesc}</p>
                <div className="mt-auto flex items-center gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => applyPresetAndTest(sc.preset, true)}
                    className="h-7 px-2.5 rounded bg-[#2f6fed] text-[11px] font-semibold text-white hover:bg-[#3d7eff]"
                  >
                    Coba di Uji Live
                  </button>
                  <CopyBtn copyId={`sc-${sc.id}`} text={scUrl} label="Copy URL" />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Bagian 3: Endpoint 1 + Bentuk Result + Uji Live */}
      <div ref={liveTesterRef} className="panel p-4 flex flex-col gap-3 scroll-mt-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="kicker">3. Endpoint Counting &amp; Uji Live JSON</h3>
          <span className="text-[11px] text-[#8b97a8]">Format respon: <code className="font-mono text-[#c5d0dc]">application/json</code> · Tanpa login</span>
        </div>

        <div className="flex items-center gap-2 flex-wrap p-2.5 rounded border border-[#2a3240] bg-[#0e1218]">
          <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-mono text-[10px] font-bold">
            GET
          </span>
          <code className="text-xs font-mono text-[#e7edf5] flex-1 min-w-[200px] break-all">{countingUrl}</code>
          <CopyBtn copyId="pm-counting-url" text={countingUrl} label="Copy URL" />
          <CopyBtn copyId="pm-counting-curl" text={countingCurl} label="Copy cURL" />
          <a
            href={countingUrl}
            target="_blank"
            rel="noreferrer"
            className="h-7 px-2.5 inline-flex items-center rounded border border-[#2a3240] bg-[#141922] text-xs font-medium text-[#c5d0dc] hover:border-[#2f6fed] hover:text-white whitespace-nowrap"
          >
            Buka JSON
          </a>
        </div>

        {/* Gambaran Bentuk Result JSON (3 Bagian) */}
        <div className="p-3 rounded border border-[#2a3240] bg-[#0e1218]">
          <div className="flex items-center justify-between gap-2 flex-wrap mb-1.5">
            <div className="text-xs font-semibold text-[#e7edf5]">
              Bentuk Result JSON (3 Bagian Utama)
            </div>
            <button
              type="button"
              onClick={() => setShowFullFields((v) => !v)}
              className="text-[11px] text-blue-300 hover:text-blue-200 underline"
            >
              {showFullFields ? "Sembunyikan Kamus Field Lengkap" : "Lihat Kamus Field Lengkap"}
            </button>
          </div>
          <pre className="p-2.5 rounded border border-[#232a36] bg-[#141922] text-[11px] font-mono text-[#c5d0dc] overflow-x-auto leading-relaxed">
            {MINI_RESULT_EXAMPLE}
          </pre>
          <p className="text-[11px] text-[#8b97a8] mt-2">
            Kunci membacanya: loop <code className="font-mono text-emerald-300">data.locations</code>, ambil <code className="font-mono text-amber-200">loc.key</code> (mis. <code className="font-mono">ctv051</code>), lalu pakai key itu untuk mengakses{" "}
            <code className="font-mono">row.values[loc.key]</code> (per jam) dan{" "}
            <code className="font-mono">data.totals.by_location[loc.key]</code> (total 24 jam).
          </p>
        </div>

        {showFullFields && (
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
        )}

        {/* Uji Live */}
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
                <label className="block text-[10px] text-[#8b97a8] mb-1">Gender</label>
                <select
                  value={gender}
                  onChange={(e) => setGender(e.target.value)}
                  className="field w-auto text-xs py-1 min-w-[165px]"
                >
                  <option value="">Semua Gender</option>
                  <option value="1">Pria (1)</option>
                  <option value="2">Wanita (2)</option>
                  <option value="0">Tidak Teridentifikasi (0)</option>
                </select>
              </div>
              <div>
                <label className="block text-[10px] text-[#8b97a8] mb-1">Kategori CCTV</label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="field w-auto text-xs py-1 min-w-[145px]"
                >
                  <option value="">Semua Kategori</option>
                  {categoryOptions.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[10px] text-[#8b97a8] mb-1">Nama / Kode CCTV</label>
                <input
                  value={cctv}
                  onChange={(e) => setCctv(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      fetchCounting(date, gender, category, cctv);
                    }
                  }}
                  placeholder="mis. MALIOBORO atau CTV051,CTV144"
                  className="field w-auto text-xs py-1 min-w-[205px]"
                />
              </div>
              <button
                type="button"
                onClick={() => fetchCounting(date, gender, category, cctv)}
                disabled={countingLoading}
                className="h-7 px-3 rounded bg-[#2f6fed] text-xs font-semibold text-white hover:bg-[#3d7eff] disabled:opacity-50"
              >
                {countingLoading ? "Memuat..." : "Ambil Respon Live"}
              </button>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <div className="seg">
                <button type="button" data-on={compactJson} onClick={() => setCompactJson(true)}>
                  Ringkas (2 jam)
                </button>
                <button type="button" data-on={!compactJson} onClick={() => setCompactJson(false)}>
                  Lengkap (24 jam)
                </button>
              </div>
              {countingData && (
                <>
                  <CopyBtn
                    copyId="pm-counting-json"
                    text={JSON.stringify(countingData, null, 2)}
                    label="Copy JSON"
                  />
                  <button
                    type="button"
                    onClick={() => downloadJson(`people-mobility-${countingData.date}.json`, countingData)}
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
                <span>{countingData.locations.length} CCTV</span>
                <span>·</span>
                <span>{countingData.rows.length} baris jam</span>
                <span>·</span>
                <span>
                  Pria: <span className="text-sky-300 font-mono">{countingData.totals.jumlah_pria}</span> · Wanita:{" "}
                  <span className="text-pink-300 font-mono">{countingData.totals.jumlah_wanita}</span> · Tidak Terid.:{" "}
                  <span className="text-slate-300 font-mono">{countingData.totals.jumlah_tidak_teridentifikasi}</span>
                </span>
              </div>
            ) : (
              <span className="text-[#8b97a8]">Memuat contoh respon JSON live...</span>
            )}
            {compactJson && countingData && (
              <span className="text-amber-300/90">Preview dipotong (Copy/Download tetap 24 jam penuh)</span>
            )}
          </div>

          <pre className="p-3 text-[11px] font-mono text-[#c5d0dc] overflow-auto max-h-96 leading-relaxed">
            {countingLoading && !countingData
              ? "Memuat respon dari /api/integrations/people-mobility ..."
              : countingDisplayJson || "// Belum ada data"}
          </pre>
        </div>
      </div>

      {/* Bagian 4: Endpoint 2 (/sources) */}
      <div className="panel p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="kicker">4. Endpoint Sumber Data &amp; Daftar Parameter (/sources)</h3>
          <span className="text-[11px] text-[#8b97a8]">Endpoint Langkah 1 untuk mengambil opsi filter valid</span>
        </div>

        <div className="flex items-center gap-2 flex-wrap p-2.5 rounded border border-[#2a3240] bg-[#0e1218]">
          <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-mono text-[10px] font-bold">
            GET
          </span>
          <code className="text-xs font-mono text-[#e7edf5] flex-1 min-w-[200px] break-all">{sourcesUrl}</code>
          <CopyBtn copyId="pm-sources-url" text={sourcesUrl} label="Copy URL" />
          <CopyBtn copyId="pm-sources-curl" text={sourcesCurl} label="Copy cURL" />
          <a
            href={sourcesUrl}
            target="_blank"
            rel="noreferrer"
            className="h-7 px-2.5 inline-flex items-center rounded border border-[#2a3240] bg-[#141922] text-xs font-medium text-[#c5d0dc] hover:border-[#2f6fed] hover:text-white whitespace-nowrap"
          >
            Buka JSON
          </a>
        </div>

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
                  <span className="text-[#c5d0dc]">{sourcesData.total_cctv} CCTV aktif</span>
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
                  <CopyBtn copyId="pm-sources-json" text={sourcesDisplayJson} label="Copy JSON" />
                  <button
                    type="button"
                    onClick={() => downloadJson("people-mobility-sources.json", sourcesData)}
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
              ? "Memuat respon dari /api/integrations/people-mobility/sources ..."
              : sourcesDisplayJson || "// Belum ada data"}
          </pre>
        </div>
      </div>

      {/* Bagian 5: Contoh Kode & Respon Error */}
      <div className="panel p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="kicker">5. Contoh Kode Lengkap (Langkah 1 → Langkah 2) &amp; Error</h3>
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
            <CopyBtn copyId="pm-snippet-code" text={codeSnippets[snippetLang]} label="Copy Kode" />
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
                  <td className="px-3 py-1.5 text-[#c5d0dc]">Format <code className="font-mono">date</code> salah atau nilai <code className="font-mono">gender</code> di luar 0/1/2.</td>
                  <td className="px-3 py-1.5 font-mono text-[#8b97a8]">{`{"detail": "Parameter gender harus '1' (Pria), '2' (Wanita), atau '0' (Tidak Teridentifikasi)"}`}</td>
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
