import { useEffect, useRef, useState } from "react";
import { getLapharTraffic } from "../services/api.js";

function todayLocalIso() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatDateIndonesian(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d)
    .toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" })
    .toUpperCase();
}

function fmtNum(n) {
  return new Intl.NumberFormat("en-US").format(n || 0);
}

function lerpChannel(a, b, t) {
  return Math.round(a + (b - a) * t);
}

function heatBg(val, max, palette = "traffic") {
  if (!max || val <= 0) return undefined;
  const t = Math.max(0, Math.min(1, val / max));
  if (palette === "masuk") {
    // Hijau muda -> hijau lebih pekat
    const r = lerpChannel(237, 169, t);
    const g = lerpChannel(247, 219, t);
    const b = lerpChannel(232, 142, t);
    return `rgb(${r}, ${g}, ${b})`;
  }
  if (palette === "keluar") {
    // Oranye muda -> oranye lebih pekat
    const r = lerpChannel(254, 244, t);
    const g = lerpChannel(240, 176, t);
    const b = lerpChannel(230, 132, t);
    return `rgb(${r}, ${g}, ${b})`;
  }
  // Traffic heatmap: hijau lembut (rendah) -> kuning lembut (sedang) -> merah lembut (tinggi)
  const stops =
    t <= 0.5
      ? [[220, 245, 226], [254, 243, 199], t * 2]
      : [[254, 243, 199], [252, 165, 165], (t - 0.5) * 2];
  const [c1, c2, localT] = stops;
  return `rgb(${lerpChannel(c1[0], c2[0], localT)}, ${lerpChannel(c1[1], c2[1], localT)}, ${lerpChannel(
    c1[2],
    c2[2],
    localT
  )})`;
}

/** Sub-menu "Laphar Traffic Realtime" — tampilan laporan sebelum restyle per-jam. */
export default function LapharTrafficRealtimePanel() {
  const [date, setDate] = useState(todayLocalIso);
  const [jenisKendaraan, setJenisKendaraan] = useState("");
  const [hideEmptyHours, setHideEmptyHours] = useState(false);
  const [showCctvList, setShowCctvList] = useState(true);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const requestSeq = useRef(0);

  async function load(targetDate = date, targetJenis = jenisKendaraan, { silent = false } = {}) {
    const seq = ++requestSeq.current;
    if (!silent) setLoading(true);
    try {
      const res = await getLapharTraffic({
        date: targetDate,
        jenisKendaraan: targetJenis || undefined,
      });
      if (seq !== requestSeq.current) return;
      setData(res);
      setError("");
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(err.message || "Gagal memuat data Laphar Traffic");
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }

  useEffect(() => {
    load(date, jenisKendaraan);
    const timer = setInterval(() => {
      load(date, jenisKendaraan, { silent: true });
    }, 5000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, jenisKendaraan]);

  function handleExportCsv() {
    if (!data) return;
    const header1 = [
      "Jam",
      ...data.locations.flatMap((loc) => [`${loc.label} (Masuk)`, `${loc.label} (Keluar)`]),
      "JUMLAH MASUK",
      "JUMLAH KELUAR",
    ];
    const bodyRows = visibleRows.map((r) => [
      r.jam,
      ...data.locations.flatMap((loc) => [
        r.values[loc.key]?.masuk ?? 0,
        r.values[loc.key]?.keluar ?? 0,
      ]),
      r.jumlah_masuk,
      r.jumlah_keluar,
    ]);
    const totalRow = [
      "TOTAL",
      ...data.locations.flatMap((loc) => [
        data.totals.by_location[loc.key]?.masuk ?? 0,
        data.totals.by_location[loc.key]?.keluar ?? 0,
      ]),
      data.totals.jumlah_masuk,
      data.totals.jumlah_keluar,
    ];
    const escape = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const csv = [header1, ...bodyRows, totalRow].map((row) => row.map(escape).join(",")).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `laphar-traffic-${data.date}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const allRows = data?.rows || [];
  const visibleRows = hideEmptyHours
    ? allRows.filter((r) => r.jumlah_masuk > 0 || r.jumlah_keluar > 0)
    : allRows;

  // Hitung nilai maksimum per kolom (dari seluruh jam pada tanggal terpilih) untuk skala warna heatmap.
  const colMax = {};
  if (data?.locations) {
    for (const loc of data.locations) {
      let maxIn = 0;
      let maxOut = 0;
      for (const r of allRows) {
        const v = r.values[loc.key];
        if (v) {
          if (v.masuk > maxIn) maxIn = v.masuk;
          if (v.keluar > maxOut) maxOut = v.keluar;
        }
      }
      colMax[loc.key] = { masuk: maxIn, keluar: maxOut };
    }
  }
  const maxJumlahMasuk = allRows.reduce((m, r) => (r.jumlah_masuk > m ? r.jumlah_masuk : m), 0);
  const maxJumlahKeluar = allRows.reduce((m, r) => (r.jumlah_keluar > m ? r.jumlah_keluar : m), 0);

  return (
    <div className="flex flex-col gap-2">
      <div className="panel p-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3 flex-wrap">
          <div>
            <label className="block text-[11px] text-[#8b97a8] mb-1">Tanggal</label>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="field w-auto text-xs"
            />
          </div>

          <div>
            <label className="block text-[11px] text-[#8b97a8] mb-1">Jenis Kendaraan</label>
            <select
              value={jenisKendaraan}
              onChange={(e) => setJenisKendaraan(e.target.value)}
              className="field w-auto text-xs min-w-[160px]"
            >
              <option value="">Semua Jenis</option>
              {(data?.jenis_options || []).map((j) => (
                <option key={j} value={j}>
                  {j}
                </option>
              ))}
            </select>
          </div>

          <label className="flex items-center gap-1.5 text-xs text-[#c5d0dc] pt-4 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={hideEmptyHours}
              onChange={(e) => setHideEmptyHours(e.target.checked)}
              className="rounded border-[#2a3240]"
            />
            Sembunyikan jam kosong (0)
          </label>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {data && (
            <span className="text-[11px] text-[#8b97a8]">
              Sumber: <span className="font-mono text-[#c5d0dc]">{data.server_name}</span> /{" "}
              <span className="font-mono text-[#c5d0dc]">{data.db_name}</span> ({data.latency_ms} ms)
            </span>
          )}
          <button
            type="button"
            onClick={() => setShowCctvList((v) => !v)}
            className="h-8 px-3 rounded border border-[#2a3240] bg-[#1a2333] text-xs text-[#d7dee8] hover:bg-[#243044]"
          >
            {showCctvList ? "Sembunyikan Mapping CCTV" : "Tampilkan Mapping CCTV"}
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={!data || loading}
            className="h-8 px-3 rounded border border-[#2a3240] bg-[#1a2333] text-xs text-[#d7dee8] hover:bg-[#243044] disabled:opacity-50"
          >
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => load(date, jenisKendaraan)}
            disabled={loading}
            className="h-8 px-3 rounded bg-[#2f6fed] text-xs font-semibold text-white hover:bg-[#3d7eff] disabled:opacity-50"
          >
            {loading ? "Memuat..." : "Refresh"}
          </button>
        </div>
      </div>

      {error && (
        <div className="panel p-3 border-red-500/40 bg-red-500/10 text-xs text-red-300">{error}</div>
      )}

      <div className="panel p-2 overflow-hidden">
        {data && (
          <div className="flex items-center justify-between gap-2 px-1 pb-2 flex-wrap text-[11px] text-[#8b97a8]">
            <span>Skala warna kepadatan per kolom (berdasarkan jam terendah s.d. tertinggi) · Auto refresh 5 detik</span>
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1">
                <span className="w-3 h-3 rounded-sm border border-slate-400 bg-[#f8fafc] inline-block" />
                Kosong (0)
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-3 h-3 rounded-sm border border-slate-400 bg-[#dcf5e2] inline-block" />
                Rendah
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-3 h-3 rounded-sm border border-slate-400 bg-[#fef3c7] inline-block" />
                Sedang
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-3 h-3 rounded-sm border border-slate-400 bg-[#fca5a5] inline-block" />
                Tertinggi (Jam Sibuk)
              </span>
            </div>
          </div>
        )}
        {loading && !data ? (
          <div className="p-6 text-center text-xs text-[#8b97a8]">Memuat data Laphar Traffic dari SM Jogja...</div>
        ) : data ? (
          <div className="overflow-x-auto rounded border border-[#3b4a64]">
            <table className="w-full border-collapse text-center text-[11px] bg-white text-slate-900">
              <thead>
                <tr>
                  <th
                    colSpan={data.locations.length * 2 + 3}
                    className="bg-[#1b3668] text-white font-bold text-sm tracking-wide py-2 px-3 border-b border-[#34548f]"
                  >
                    HASIL COUNTING TRAFFIC CCTV SMART PROVINCE BATAS PROVINSI DIY-JAWA TENGAH
                    {jenisKendaraan ? ` (${jenisKendaraan})` : ""}
                  </th>
                </tr>
                <tr>
                  <th
                    colSpan={data.locations.length * 2 + 3}
                    className="bg-[#234580] text-white font-bold text-xs py-1 px-3 border-b border-[#34548f]"
                  >
                    TANGGAL: {formatDateIndonesian(data.date)}
                  </th>
                </tr>
                <tr>
                  <th
                    rowSpan={2}
                    className="bg-[#1f4178] text-white font-bold px-2.5 py-2 border border-[#4a6491] whitespace-nowrap"
                  >
                    Jam
                  </th>
                  {data.locations.map((loc) => (
                    <th
                      key={loc.key}
                      colSpan={2}
                      className="bg-[#244c8a] text-white font-bold px-2 py-1.5 border border-[#4a6491] leading-tight min-w-[110px]"
                    >
                      {loc.label}
                    </th>
                  ))}
                  <th
                    rowSpan={2}
                    className="bg-[#4b8329] text-white font-bold px-2.5 py-1.5 border border-[#4a6491] whitespace-nowrap"
                  >
                    JUMLAH
                    <br />
                    MASUK
                  </th>
                  <th
                    rowSpan={2}
                    className="bg-[#b45309] text-white font-bold px-2.5 py-1.5 border border-[#4a6491] whitespace-nowrap"
                  >
                    JUMLAH
                    <br />
                    KELUAR
                  </th>
                </tr>
                <tr>
                  {data.locations.map((loc) => (
                    <SubHeaders key={loc.key} loc={loc} />
                  ))}
                </tr>
              </thead>
              <tbody>
                {visibleRows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={data.locations.length * 2 + 3}
                      className="py-6 text-slate-500 text-xs bg-white"
                    >
                      Belum ada data counting pada tanggal ini.
                    </td>
                  </tr>
                ) : (
                  visibleRows.map((row, idx) => (
                    <tr
                      key={row.hour}
                      className={idx % 2 === 0 ? "bg-white hover:brightness-95" : "bg-[#f3f5f9] hover:brightness-95"}
                    >
                      <td className="px-2.5 py-1 border border-slate-300 font-semibold text-slate-700 whitespace-nowrap bg-[#e9edf4]">
                        {row.jam}
                      </td>
                      {data.locations.map((loc) => {
                        const cell = row.values[loc.key] || { masuk: 0, keluar: 0 };
                        const maxCell = colMax[loc.key] || { masuk: 0, keluar: 0 };
                        return (
                          <LocCells
                            key={loc.key}
                            masuk={cell.masuk}
                            keluar={cell.keluar}
                            maxMasuk={maxCell.masuk}
                            maxKeluar={maxCell.keluar}
                          />
                        );
                      })}
                      <td
                        style={{ backgroundColor: heatBg(row.jumlah_masuk, maxJumlahMasuk, "masuk") || "#f8fafc" }}
                        className={`px-2.5 py-1 border border-slate-300 font-bold tabular-nums ${
                          row.jumlah_masuk === 0 ? "text-slate-400" : "text-[#1f4e0e]"
                        }`}
                      >
                        {fmtNum(row.jumlah_masuk)}
                      </td>
                      <td
                        style={{ backgroundColor: heatBg(row.jumlah_keluar, maxJumlahKeluar, "keluar") || "#f8fafc" }}
                        className={`px-2.5 py-1 border border-slate-300 font-bold tabular-nums ${
                          row.jumlah_keluar === 0 ? "text-slate-400" : "text-[#7c3404]"
                        }`}
                      >
                        {fmtNum(row.jumlah_keluar)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              <tfoot>
                <tr className="bg-[#dce4f2] font-bold text-slate-900">
                  <td className="px-2.5 py-1.5 border border-slate-400 whitespace-nowrap">TOTAL</td>
                  {data.locations.map((loc) => {
                    const tot = data.totals.by_location[loc.key] || { masuk: 0, keluar: 0 };
                    return (
                      <LocCells
                        key={loc.key}
                        masuk={tot.masuk}
                        keluar={tot.keluar}
                        isTotal
                      />
                    );
                  })}
                  <td className="px-2.5 py-1.5 border border-slate-400 bg-[#c6e0b4] text-[#1f4e0e] tabular-nums">
                    {fmtNum(data.totals.jumlah_masuk)}
                  </td>
                  <td className="px-2.5 py-1.5 border border-slate-400 bg-[#f8cbad] text-[#7c3404] tabular-nums">
                    {fmtNum(data.totals.jumlah_keluar)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        ) : null}
      </div>

      {showCctvList && data?.locations && (
        <div className="panel p-3">
          <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
            <h3 className="kicker">Sumber Data CCTV per Kolom (20 CCTV Batas Provinsi Yogyakarta)</h3>
            <span className="text-[11px] text-[#6d788a]">
              Relasi: <code className="bg-[#0e1218] px-1 rounded">summary_traffic_categories.channel_name = tbl_cctv.nama_cctv</code>
            </span>
          </div>
          <div className="overflow-x-auto border border-[#2a3240] bg-[#0e1218] rounded">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-[#141922] text-[#8b97a8]">
                <tr>
                  <th className="px-3 py-2 font-medium w-10 border-b border-[#232a36]">#</th>
                  <th className="px-3 py-2 font-medium border-b border-[#232a36]">Kolom Laphar</th>
                  <th className="px-3 py-2 font-medium border-b border-[#232a36]">CCTV Masuk (nama_cctv)</th>
                  <th className="px-3 py-2 font-medium text-right border-b border-[#232a36]">Total Masuk</th>
                  <th className="px-3 py-2 font-medium border-b border-[#232a36]">CCTV Keluar (nama_cctv)</th>
                  <th className="px-3 py-2 font-medium text-right border-b border-[#232a36]">Total Keluar</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1d2430]">
                {data.locations.map((loc, idx) => {
                  const tot = data.totals.by_location[loc.key] || { masuk: 0, keluar: 0 };
                  return (
                    <tr key={loc.key} className="hover:bg-[#141922]">
                      <td className="px-3 py-1.5 font-mono text-[#6d788a]">{idx + 1}</td>
                      <td className="px-3 py-1.5 font-semibold text-[#e7edf5] whitespace-nowrap">{loc.label}</td>
                      <td className="px-3 py-1.5 font-mono text-emerald-300">{loc.in_nama}</td>
                      <td className="px-3 py-1.5 font-mono text-right text-[#c5d0dc] tabular-nums">
                        {fmtNum(tot.masuk)}
                      </td>
                      <td className="px-3 py-1.5 font-mono text-amber-300">{loc.out_nama}</td>
                      <td className="px-3 py-1.5 font-mono text-right text-[#c5d0dc] tabular-nums">
                        {fmtNum(tot.keluar)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function SubHeaders({ loc }) {
  return (
    <>
      <th
        title={`Masuk: ${loc.in_nama}`}
        className="bg-[#d9e2f3] text-slate-800 font-semibold px-2 py-1 border border-[#4a6491] text-[10px] leading-tight"
      >
        <div>Masuk</div>
        <div className="font-mono text-[9px] text-slate-600 font-normal">{loc.in_code}</div>
      </th>
      <th
        title={`Keluar: ${loc.out_nama}`}
        className="bg-[#fce4d6] text-slate-800 font-semibold px-2 py-1 border border-[#4a6491] text-[10px] leading-tight"
      >
        <div>Keluar</div>
        <div className="font-mono text-[9px] text-slate-600 font-normal">{loc.out_code}</div>
      </th>
    </>
  );
}

function LocCells({ masuk, keluar, maxMasuk = 0, maxKeluar = 0, isTotal = false }) {
  if (isTotal) {
    return (
      <>
        <td className="px-2 py-1.5 border border-slate-400 tabular-nums">{fmtNum(masuk)}</td>
        <td className="px-2 py-1.5 border border-slate-400 tabular-nums">{fmtNum(keluar)}</td>
      </>
    );
  }
  const bgIn = heatBg(masuk, maxMasuk);
  const bgOut = heatBg(keluar, maxKeluar);
  const peakIn = maxMasuk > 0 && masuk === maxMasuk;
  const peakOut = maxKeluar > 0 && keluar === maxKeluar;
  return (
    <>
      <td
        style={bgIn ? { backgroundColor: bgIn } : { backgroundColor: "#f8fafc" }}
        className={`px-2 py-1 border border-slate-300 tabular-nums ${
          masuk === 0 ? "text-slate-400" : peakIn ? "font-bold text-slate-950" : "text-slate-900"
        }`}
      >
        {fmtNum(masuk)}
      </td>
      <td
        style={bgOut ? { backgroundColor: bgOut } : { backgroundColor: "#f8fafc" }}
        className={`px-2 py-1 border border-slate-300 tabular-nums ${
          keluar === 0 ? "text-slate-400" : peakOut ? "font-bold text-slate-950" : "text-slate-900"
        }`}
      >
        {fmtNum(keluar)}
      </td>
    </>
  );
}
