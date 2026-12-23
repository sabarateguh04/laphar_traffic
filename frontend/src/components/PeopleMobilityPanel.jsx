import { Fragment, useEffect, useState } from "react";
import { getPeopleCountingReport, getPeopleMobility } from "../services/api.js";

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

function fmtId(n) {
  return new Intl.NumberFormat("id-ID").format(n || 0);
}

function CountingCell({ value, emphasize = false }) {
  if (value == null) {
    return <td className="px-1.5 py-0.5 border border-[#c5d0dc] bg-white min-w-[72px]" />;
  }
  const zero = Number(value) === 0;
  return (
    <td
      className={`px-1.5 py-0.5 border border-[#c5d0dc] tabular-nums min-w-[72px] ${
        zero ? "bg-[#ff4d4d] text-black font-semibold" : emphasize ? "font-bold text-slate-900" : "text-slate-900"
      }`}
    >
      {zero ? "0" : fmtId(value)}
    </td>
  );
}

function fmtPct(part, total) {
  if (!total) return "0.0%";
  return `${((part / total) * 100).toFixed(1)}%`;
}

function lerpChannel(a, b, t) {
  return Math.round(a + (b - a) * t);
}

function heatBg(val, max, palette = "traffic") {
  if (!max || val <= 0) return undefined;
  const t = Math.max(0, Math.min(1, val / max));
  if (palette === "pria") {
    return `rgb(${lerpChannel(224, 147, t)}, ${lerpChannel(242, 197, t)}, ${lerpChannel(254, 253, t)})`;
  }
  if (palette === "wanita") {
    return `rgb(${lerpChannel(252, 249, t)}, ${lerpChannel(231, 168, t)}, ${lerpChannel(243, 212, t)})`;
  }
  if (palette === "unknown") {
    return `rgb(${lerpChannel(241, 203, t)}, ${lerpChannel(245, 213, t)}, ${lerpChannel(249, 225, t)})`;
  }
  if (palette === "total") {
    return `rgb(${lerpChannel(220, 167, t)}, ${lerpChannel(252, 243, t)}, ${lerpChannel(231, 208, t)})`;
  }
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

function CountingReportView({ report, loading }) {
  if (loading && !report) {
    return (
      <div className="panel p-6 text-center text-xs text-[#8b97a8]">
        Memuat laporan counting People CCTV...
      </div>
    );
  }
  if (!report) return null;

  const colSpan = 1 + report.locations.length * 2;

  return (
    <div className="panel p-2 overflow-hidden">
      <div className="overflow-x-auto rounded border border-[#1e3a5f]">
        <table className="w-full border-collapse text-center text-[11px] bg-white text-slate-900">
          <thead>
            <tr>
              <th colSpan={colSpan} className="bg-[#16325c] text-white font-bold text-[13px] tracking-wide py-2 px-3">
                {report.title}
              </th>
            </tr>
            <tr>
              <th colSpan={colSpan} className="bg-[#1d4e89] text-white font-bold text-xs py-1 px-3">
                TANGGAL: {report.tanggal_label}
              </th>
            </tr>
            <tr>
              <th
                rowSpan={2}
                className="bg-[#1e3a8a] text-white font-bold px-2 py-2 border border-[#16325c] whitespace-nowrap w-28"
              >
                Jam
              </th>
              {report.locations.map((loc) => (
                <th
                  key={loc.key}
                  colSpan={2}
                  title={
                    loc.channels?.length
                      ? `${loc.cctv_count} CCTV\n${loc.channels.join("\n")}`
                      : loc.match
                  }
                  style={{ backgroundColor: loc.color }}
                  className="text-white font-bold px-2 py-1.5 border border-[#16325c] leading-tight min-w-[150px]"
                >
                  {loc.label}
                  <div className="font-normal text-[9px] text-white/80 mt-0.5">
                    {loc.cctv_count} CCTV
                  </div>
                </th>
              ))}
            </tr>
            <tr>
              {report.locations.map((loc) => (
                <Fragment key={loc.key}>
                  <th
                    style={{ backgroundColor: loc.sub_color }}
                    className="text-white font-bold px-2 py-1 border border-[#16325c]"
                  >
                    PRIA
                  </th>
                  <th
                    style={{ backgroundColor: loc.sub_color }}
                    className="text-white font-bold px-2 py-1 border border-[#16325c]"
                  >
                    WANITA
                  </th>
                </Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {report.rows.map((row, idx) => (
              <tr key={row.hour} className={idx % 2 === 0 ? "bg-white" : "bg-[#f4f7fb]"}>
                <td className="px-2 py-0.5 border border-[#c5d0dc] font-semibold text-slate-700 whitespace-nowrap bg-[#e7eef8]">
                  {row.jam}
                </td>
                {report.locations.map((loc) => {
                  const cell = row.values[loc.key] || {};
                  return (
                    <Fragment key={loc.key}>
                      <CountingCell value={cell.pria} />
                      <CountingCell value={cell.wanita} />
                    </Fragment>
                  );
                })}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td className="px-2 py-1.5 border border-[#16325c] bg-[#1e3a8a] text-white font-bold whitespace-nowrap">
                JUMLAH
              </td>
              {report.locations.map((loc) => {
                const j = report.jumlah[loc.key] || { pria: 0, wanita: 0 };
                return (
                  <Fragment key={loc.key}>
                    <CountingCell value={j.pria} emphasize />
                    <CountingCell value={j.wanita} emphasize />
                  </Fragment>
                );
              })}
            </tr>
            <tr>
              <td className="px-2 py-1.5 border border-[#166534] bg-[#15803d] text-white font-bold whitespace-nowrap">
                TOTAL KESELURUHAN
              </td>
              {report.locations.map((loc) => (
                <td
                  key={loc.key}
                  colSpan={2}
                  className="px-2 py-1.5 border border-[#166534] bg-[#22c55e] text-white font-bold tabular-nums"
                >
                  {fmtId(report.total_keseluruhan[loc.key])}
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
      {report.unmapped_related?.length > 0 && (
        <div className="mt-2 px-1 text-[11px] text-amber-200/90">
          CCTV terkait yang belum masuk kolom: {report.unmapped_related.join(", ")}
        </div>
      )}
    </div>
  );
}

/** Sub-menu "People Mobility" — Laporan counting Operasi Lilin, mode ringkas, dan matriks CCTV. */
export default function PeopleMobilityPanel() {
  const [date, setDate] = useState(todayLocalIso);
  const [gender, setGender] = useState("");
  const [category, setCategory] = useState("");
  const [cctvFilter, setCctvFilter] = useState("");
  const [hideEmptyHours, setHideEmptyHours] = useState(false);

  const [viewMode, setViewMode] = useState("laporan"); // "laporan" | "summary" | "matrix"
  const [report, setReport] = useState(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState("");
  const [matrixLimit, setMatrixLimit] = useState("10"); // "5" | "10" | "all"
  const [selectedCctvKey, setSelectedCctvKey] = useState("");

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function load(targetDate = date, targetGender = gender, targetCategory = category) {
    setLoading(true);
    setError("");
    try {
      const res = await getPeopleMobility({
        date: targetDate,
        gender: targetGender !== "" ? targetGender : undefined,
        category: targetCategory || undefined,
      });
      setData(res);
    } catch (err) {
      setError(err.message || "Gagal memuat data People Mobility");
    } finally {
      setLoading(false);
    }
  }

  async function loadReport(targetDate = date) {
    setReportLoading(true);
    setReportError("");
    try {
      const res = await getPeopleCountingReport({ date: targetDate });
      setReport(res);
    } catch (err) {
      setReportError(err.message || "Gagal memuat laporan counting");
    } finally {
      setReportLoading(false);
    }
  }

  useEffect(() => {
    if (viewMode === "laporan") return;
    load(date, gender, category);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, gender, category, viewMode]);

  useEffect(() => {
    if (viewMode !== "laporan") return;
    loadReport(date);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, viewMode]);

  const allLocations = data?.locations || [];
  const allRows = data?.rows || [];

  // Filter nama/kode CCTV secara instan (mendukung keyword atau koma, mis. "MALIOBORO" atau "CTV051,CTV144")
  const cctvTerms = cctvFilter
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  const filteredLocations =
    cctvTerms.length === 0
      ? allLocations
      : allLocations.filter((loc) => {
          const hay = [
            loc.code,
            loc.label,
            loc.channel_name,
            loc.category || "",
            loc.instansi || "",
          ]
            .join(" ")
            .toLowerCase();
          return cctvTerms.some((term) => hay.includes(term));
        });

  const activeCctv = filteredLocations.find((l) => l.key === selectedCctvKey) || null;
  const effectiveLocations = activeCctv && viewMode === "summary" ? [activeCctv] : filteredLocations;

  function sumLocations(locs) {
    const agg = { pria: 0, wanita: 0, tidak_teridentifikasi: 0, total: 0 };
    for (const loc of locs) {
      const t = data?.totals?.by_location?.[loc.key];
      if (t) {
        agg.pria += t.pria;
        agg.wanita += t.wanita;
        agg.tidak_teridentifikasi += t.tidak_teridentifikasi;
        agg.total += t.total;
      }
    }
    return agg;
  }

  function buildAggregatedRows(locs) {
    return allRows.map((r) => {
      let pria = 0;
      let wanita = 0;
      let tidak_teridentifikasi = 0;
      for (const loc of locs) {
        const cell = r.values[loc.key];
        if (cell) {
          pria += cell.pria;
          wanita += cell.wanita;
          tidak_teridentifikasi += cell.tidak_teridentifikasi;
        }
      }
      return {
        hour: r.hour,
        jam: r.jam,
        values: r.values,
        pria,
        wanita,
        tidak_teridentifikasi,
        total: pria + wanita + tidak_teridentifikasi,
      };
    });
  }

  // Total & baris hasil filter (mengikuti filter Nama/Kode CCTV + klik drill-down pada mode Ringkas)
  const filteredTotals =
    cctvTerms.length === 0
      ? {
          pria: data?.totals?.jumlah_pria ?? 0,
          wanita: data?.totals?.jumlah_wanita ?? 0,
          tidak_teridentifikasi: data?.totals?.jumlah_tidak_teridentifikasi ?? 0,
          total: data?.totals?.jumlah_total ?? 0,
        }
      : sumLocations(filteredLocations);

  const summaryTotals = activeCctv ? sumLocations([activeCctv]) : filteredTotals;
  const rawSummaryRows =
    activeCctv || cctvTerms.length > 0
      ? buildAggregatedRows(effectiveLocations)
      : allRows.map((r) => ({
          hour: r.hour,
          jam: r.jam,
          pria: r.jumlah_pria,
          wanita: r.jumlah_wanita,
          tidak_teridentifikasi: r.jumlah_tidak_teridentifikasi,
          total: r.jumlah_total,
        }));
  const summaryRows = hideEmptyHours ? rawSummaryRows.filter((r) => r.total > 0) : rawSummaryRows;

  const maxSummaryPria = rawSummaryRows.reduce((m, r) => (r.pria > m ? r.pria : m), 0);
  const maxSummaryWanita = rawSummaryRows.reduce((m, r) => (r.wanita > m ? r.wanita : m), 0);
  const maxSummaryUnknown = rawSummaryRows.reduce(
    (m, r) => (r.tidak_teridentifikasi > m ? r.tidak_teridentifikasi : m),
    0
  );
  const maxSummaryTotal = rawSummaryRows.reduce((m, r) => (r.total > m ? r.total : m), 0);

  // Data untuk mode Matriks Jam × CCTV (default Top 10 CCTV terpadat dari hasil filter)
  const matrixLocations =
    matrixLimit === "all" ? filteredLocations : filteredLocations.slice(0, Number(matrixLimit));
  const rawMatrixRows =
    cctvTerms.length > 0
      ? buildAggregatedRows(filteredLocations)
      : allRows.map((r) => ({
          hour: r.hour,
          jam: r.jam,
          values: r.values,
          pria: r.jumlah_pria,
          wanita: r.jumlah_wanita,
          tidak_teridentifikasi: r.jumlah_tidak_teridentifikasi,
          total: r.jumlah_total,
        }));
  const matrixVisibleRows = hideEmptyHours ? rawMatrixRows.filter((r) => r.total > 0) : rawMatrixRows;

  const colMax = {};
  for (const loc of matrixLocations) {
    let maxVal = 0;
    for (const r of allRows) {
      const v = r.values[loc.key]?.total ?? 0;
      if (v > maxVal) maxVal = v;
    }
    colMax[loc.key] = maxVal;
  }
  const maxMatrixPria = rawMatrixRows.reduce((m, r) => (r.pria > m ? r.pria : m), 0);
  const maxMatrixWanita = rawMatrixRows.reduce((m, r) => (r.wanita > m ? r.wanita : m), 0);
  const maxMatrixUnknown = rawMatrixRows.reduce(
    (m, r) => (r.tidak_teridentifikasi > m ? r.tidak_teridentifikasi : m),
    0
  );
  const maxMatrixTotal = rawMatrixRows.reduce((m, r) => (r.total > m ? r.total : m), 0);

  const genderLabelText =
    gender === "1" ? "Pria" : gender === "2" ? "Wanita" : gender === "0" ? "Tidak Teridentifikasi" : "";

  const grandAllTotal = data?.totals?.jumlah_total ?? 0;
  const displayScopeTotals = viewMode === "summary" ? summaryTotals : filteredTotals;

  function handleExportReportCsv() {
    if (!report) return;
    const header = ["Jam"];
    for (const loc of report.locations) {
      header.push(`${loc.label} PRIA`, `${loc.label} WANITA`);
    }
    const body = report.rows.map((row) => {
      const cells = [row.jam];
      for (const loc of report.locations) {
        const v = row.values[loc.key] || {};
        cells.push(v.pria == null ? "" : v.pria, v.wanita == null ? "" : v.wanita);
      }
      return cells;
    });
    const jumlah = ["JUMLAH"];
    const total = ["TOTAL KESELURUHAN"];
    for (const loc of report.locations) {
      jumlah.push(report.jumlah[loc.key]?.pria ?? 0, report.jumlah[loc.key]?.wanita ?? 0);
      total.push(report.total_keseluruhan[loc.key] ?? 0, "");
    }
    const escape = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const csv = [header, ...body, jumlah, total].map((row) => row.map(escape).join(",")).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `counting-people-${report.date}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleExportCsv() {
    if (viewMode === "laporan") {
      handleExportReportCsv();
      return;
    }
    if (!data) return;
    const csvLocations = filteredLocations;
    const csvRawRows =
      cctvTerms.length > 0
        ? buildAggregatedRows(csvLocations)
        : allRows.map((r) => ({
            jam: r.jam,
            values: r.values,
            pria: r.jumlah_pria,
            wanita: r.jumlah_wanita,
            tidak_teridentifikasi: r.jumlah_tidak_teridentifikasi,
            total: r.jumlah_total,
          }));
    const rowsForCsv = hideEmptyHours ? csvRawRows.filter((r) => r.total > 0) : csvRawRows;
    const header = [
      "Jam",
      ...csvLocations.map((loc) => `${loc.code} ${loc.label}`),
      "PRIA (1)",
      "WANITA (2)",
      "TIDAK TERIDENTIFIKASI (0)",
      "TOTAL",
    ];
    const bodyRows = rowsForCsv.map((r) => [
      r.jam,
      ...csvLocations.map((loc) => r.values[loc.key]?.total ?? 0),
      r.pria,
      r.wanita,
      r.tidak_teridentifikasi,
      r.total,
    ]);
    const totalRow = [
      "TOTAL",
      ...csvLocations.map((loc) => data.totals.by_location[loc.key]?.total ?? 0),
      filteredTotals.pria,
      filteredTotals.wanita,
      filteredTotals.tidak_teridentifikasi,
      filteredTotals.total,
    ];
    const escape = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const csv = [header, ...bodyRows, totalRow].map((row) => row.map(escape).join(",")).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `people-mobility-${data.date}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex flex-col gap-2">
      {/* Toolbar */}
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

          {viewMode !== "laporan" && (
          <>
          <div>
            <label className="block text-[11px] text-[#8b97a8] mb-1">Gender</label>
            <select
              value={gender}
              onChange={(e) => setGender(e.target.value)}
              className="field w-auto text-xs min-w-[175px]"
            >
              <option value="">Semua Gender</option>
              <option value="1">Pria (1)</option>
              <option value="2">Wanita (2)</option>
              <option value="0">Tidak Teridentifikasi (0)</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-[#8b97a8] mb-1">Kategori CCTV</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="field w-auto text-xs min-w-[145px]"
            >
              <option value="">Semua Kategori</option>
              {(data?.category_options || []).map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-[#8b97a8] mb-1">Nama / Kode CCTV</label>
            <div className="flex items-center gap-1">
              <input
                list="people-cctv-list"
                value={cctvFilter}
                onChange={(e) => {
                  setCctvFilter(e.target.value);
                  setSelectedCctvKey("");
                }}
                placeholder="Semua CCTV (mis. MALIOBORO / CTV051)"
                className="field text-xs min-w-[230px]"
              />
              {cctvFilter && (
                <button
                  type="button"
                  onClick={() => {
                    setCctvFilter("");
                    setSelectedCctvKey("");
                  }}
                  title="Reset filter nama CCTV"
                  className="h-[30px] px-2 rounded border border-[#2a3240] bg-[#1a2333] text-xs text-[#c5d0dc] hover:text-white"
                >
                  ×
                </button>
              )}
            </div>
            <datalist id="people-cctv-list">
              {allLocations.map((loc) => (
                <option key={loc.key} value={loc.channel_name} />
              ))}
            </datalist>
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
          </>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="seg">
            <button type="button" data-on={viewMode === "laporan"} onClick={() => setViewMode("laporan")}>
              Laporan Counting
            </button>
            <button type="button" data-on={viewMode === "summary"} onClick={() => setViewMode("summary")}>
              Ringkas
            </button>
            <button type="button" data-on={viewMode === "matrix"} onClick={() => setViewMode("matrix")}>
              Matriks Jam × CCTV
            </button>
          </div>

          {viewMode === "matrix" && (
            <select
              value={matrixLimit}
              onChange={(e) => setMatrixLimit(e.target.value)}
              aria-label="Jumlah kolom CCTV"
              className="field w-auto text-xs py-1.5"
            >
              <option value="5">Top 5 CCTV</option>
              <option value="10">Top 10 CCTV</option>
              <option value="all">Semua ({filteredLocations.length} CCTV)</option>
            </select>
          )}

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={viewMode === "laporan" ? !report || reportLoading : !data || loading}
            className="h-8 px-3 rounded border border-[#2a3240] bg-[#1a2333] text-xs text-[#d7dee8] hover:bg-[#243044] disabled:opacity-50"
          >
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => (viewMode === "laporan" ? loadReport(date) : load(date, gender, category))}
            disabled={viewMode === "laporan" ? reportLoading : loading}
            className="h-8 px-3 rounded bg-[#2f6fed] text-xs font-semibold text-white hover:bg-[#3d7eff] disabled:opacity-50"
          >
            {(viewMode === "laporan" ? reportLoading : loading) ? "Memuat..." : "Refresh"}
          </button>
        </div>
      </div>

      {viewMode === "laporan" && report && (
        <div className="flex items-center justify-between gap-2 px-1 flex-wrap text-[11px] text-[#8b97a8]">
          <span>
            Sumber: <span className="font-mono text-[#c5d0dc]">{report.server_name}</span> /{" "}
            <span className="font-mono text-[#c5d0dc]">{report.db_name}.{report.table_name}</span> ({report.latency_ms} ms)
            {report.hari_ke ? ` · Hari ke-${report.hari_ke} sejak ${report.operasi_mulai}` : ""}
          </span>
          <span>Sel kosong = jam belum ada data. Angka 0 merah = jam sudah terhitung, lokasi tersebut nol.</span>
        </div>
      )}

      {viewMode !== "laporan" && data && (
        <div className="flex items-center justify-between gap-2 px-1 flex-wrap text-[11px] text-[#8b97a8]">
          <span>
            Sumber: <span className="font-mono text-[#c5d0dc]">{data.server_name}</span> /{" "}
            <span className="font-mono text-[#c5d0dc]">{data.db_name}.{data.table_name}</span> ({data.latency_ms} ms)
          </span>
          <div className="flex items-center gap-2 flex-wrap">
            {cctvTerms.length > 0 && (
              <>
                <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-200 font-mono">
                  Filter nama CCTV: &quot;{cctvFilter.trim()}&quot; ({filteredLocations.length} CCTV)
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setCctvFilter("");
                    setSelectedCctvKey("");
                  }}
                  className="px-2 py-0.5 rounded border border-[#2a3240] bg-[#141922] text-[#c5d0dc] hover:text-white"
                >
                  × Reset Filter
                </button>
              </>
            )}
            {activeCctv && viewMode === "summary" && (
              <>
                <span className="px-2 py-0.5 rounded bg-[#2f6fed]/20 border border-[#2f6fed]/50 text-[#dbeafe] font-mono">
                  Drill-down: {activeCctv.channel_name}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedCctvKey("")}
                  className="px-2 py-0.5 rounded border border-[#2a3240] bg-[#141922] text-[#c5d0dc] hover:text-white"
                >
                  × Semua CCTV
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {(viewMode === "laporan" ? reportError : error) && (
        <div className="panel p-3 border-red-500/40 bg-red-500/10 text-xs text-red-300">
          {viewMode === "laporan" ? reportError : error}
        </div>
      )}

      {viewMode === "laporan" ? (
        <CountingReportView report={report} loading={reportLoading} />
      ) : null}

      {/* 4 Kartu KPI */}
      {viewMode !== "laporan" && data && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
          <div className="panel p-3">
            <div className="text-[10px] uppercase tracking-wider text-[#8b97a8] font-semibold">
              {viewMode === "summary" && activeCctv ? `Total (${activeCctv.code})` : "Total People Mobility"}
            </div>
            <div className="mt-1 text-xl font-bold font-mono text-emerald-300 tabular-nums">
              {fmtNum(displayScopeTotals.total)}
            </div>
            <div className="text-[11px] text-[#6d788a] mt-0.5 truncate">
              {viewMode === "summary" && activeCctv
                ? `${fmtPct(displayScopeTotals.total, grandAllTotal)} dari seluruh CCTV`
                : cctvTerms.length > 0
                ? `${filteredLocations.length} dari ${allLocations.length} CCTV (${fmtPct(
                    displayScopeTotals.total,
                    grandAllTotal
                  )})`
                : `${allLocations.length} CCTV aktif${category ? ` · ${category}` : ""}`}
            </div>
          </div>

          <div className="panel p-3">
            <div className="text-[10px] uppercase tracking-wider text-[#8b97a8] font-semibold">
              Pria <span className="font-mono text-sky-300">(&apos;1&apos;)</span>
            </div>
            <div className="mt-1 text-xl font-bold font-mono text-sky-300 tabular-nums">
              {fmtNum(displayScopeTotals.pria)}
            </div>
            <div className="text-[11px] text-[#6d788a] mt-0.5">
              {fmtPct(displayScopeTotals.pria, displayScopeTotals.total)} dari total
            </div>
          </div>

          <div className="panel p-3">
            <div className="text-[10px] uppercase tracking-wider text-[#8b97a8] font-semibold">
              Wanita <span className="font-mono text-pink-300">(&apos;2&apos;)</span>
            </div>
            <div className="mt-1 text-xl font-bold font-mono text-pink-300 tabular-nums">
              {fmtNum(displayScopeTotals.wanita)}
            </div>
            <div className="text-[11px] text-[#6d788a] mt-0.5">
              {fmtPct(displayScopeTotals.wanita, displayScopeTotals.total)} dari total
            </div>
          </div>

          <div className="panel p-3">
            <div className="text-[10px] uppercase tracking-wider text-[#8b97a8] font-semibold">
              Tidak Teridentifikasi <span className="font-mono text-slate-300">(&apos;0&apos;)</span>
            </div>
            <div className="mt-1 text-xl font-bold font-mono text-slate-300 tabular-nums">
              {fmtNum(displayScopeTotals.tidak_teridentifikasi)}
            </div>
            <div className="text-[11px] text-[#6d788a] mt-0.5">
              {fmtPct(displayScopeTotals.tidak_teridentifikasi, displayScopeTotals.total)} dari total
            </div>
          </div>
        </div>
      )}

      {viewMode !== "laporan" && loading && !data ? (
        <div className="panel p-6 text-center text-xs text-[#8b97a8]">
          Memuat data People Mobility dari SM Jogja (summary_human_body)...
        </div>
      ) : data && viewMode === "summary" ? (
        <>
          {/* Panel A: Tabel Ringkas 24 Jam × Gender */}
          <div className="panel p-2 overflow-hidden">
            <div className="flex items-center justify-between gap-2 px-1 pb-2 flex-wrap text-[11px] text-[#8b97a8]">
              <span>
                {activeCctv ? (
                  <>
                    Detail per jam untuk <strong className="text-white">{activeCctv.channel_name}</strong>
                  </>
                ) : cctvTerms.length > 0 ? (
                  <>
                    Rekap 24 jam untuk <strong className="text-white">{filteredLocations.length} CCTV</strong> sesuai filter nama
                  </>
                ) : (
                  "Rekap 24 jam seluruh CCTV berdasarkan gender (tanpa scroll samping)"
                )}
              </span>
              <div className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-sm bg-[#0284c7] inline-block" />
                  Pria (1)
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-sm bg-[#db2777] inline-block" />
                  Wanita (2)
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-sm bg-[#64748b] inline-block" />
                  Tidak Terid. (0)
                </span>
              </div>
            </div>

            <div className="overflow-x-auto rounded border border-[#3b4a64]">
              <table className="w-full border-collapse text-center text-[11px] bg-white text-slate-900">
                <thead>
                  <tr>
                    <th
                      colSpan={6}
                      className="bg-[#1b3668] text-white font-bold text-sm tracking-wide py-2 px-3 border-b border-[#34548f]"
                    >
                      HASIL COUNTING PEOPLE MOBILITY PER JAM
                      {activeCctv ? ` — ${activeCctv.code} ${activeCctv.label}` : ""}
                      {genderLabelText ? ` — ${genderLabelText.toUpperCase()}` : ""}
                      {category && !activeCctv ? ` (${category})` : ""}
                    </th>
                  </tr>
                  <tr>
                    <th
                      colSpan={6}
                      className="bg-[#234580] text-white font-bold text-xs py-1 px-3 border-b border-[#34548f]"
                    >
                      TANGGAL: {formatDateIndonesian(data.date)}
                    </th>
                  </tr>
                  <tr>
                    <th className="bg-[#1f4178] text-white font-bold px-3 py-2 border border-[#4a6491] whitespace-nowrap w-28">
                      Jam
                    </th>
                    <th className="bg-[#0369a1] text-white font-bold px-3 py-1.5 border border-[#4a6491] whitespace-nowrap w-32">
                      PRIA <span className="font-mono text-[10px] font-normal text-sky-100">(1)</span>
                    </th>
                    <th className="bg-[#be185d] text-white font-bold px-3 py-1.5 border border-[#4a6491] whitespace-nowrap w-32">
                      WANITA <span className="font-mono text-[10px] font-normal text-pink-100">(2)</span>
                    </th>
                    <th className="bg-[#475569] text-white font-bold px-3 py-1.5 border border-[#4a6491] whitespace-nowrap w-44">
                      TIDAK TERIDENTIFIKASI{" "}
                      <span className="font-mono text-[10px] font-normal text-slate-200">(0)</span>
                    </th>
                    <th className="bg-[#15803d] text-white font-bold px-3 py-1.5 border border-[#4a6491] whitespace-nowrap w-32">
                      TOTAL
                    </th>
                    <th className="bg-[#244c8a] text-white font-bold px-3 py-1.5 border border-[#4a6491] text-left min-w-[180px]">
                      Proporsi &amp; Kepadatan
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {summaryRows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-6 text-slate-500 text-xs bg-white">
                        Belum ada data People Mobility pada tanggal ini.
                      </td>
                    </tr>
                  ) : (
                    summaryRows.map((row, idx) => {
                      const barWidth = maxSummaryTotal > 0 ? (row.total / maxSummaryTotal) * 100 : 0;
                      const pPct = row.total > 0 ? (row.pria / row.total) * 100 : 0;
                      const wPct = row.total > 0 ? (row.wanita / row.total) * 100 : 0;
                      const uPct = row.total > 0 ? (row.tidak_teridentifikasi / row.total) * 100 : 0;
                      return (
                        <tr
                          key={row.hour}
                          className={idx % 2 === 0 ? "bg-white hover:brightness-95" : "bg-[#f3f5f9] hover:brightness-95"}
                        >
                          <td className="px-3 py-1 border border-slate-300 font-semibold text-slate-700 whitespace-nowrap bg-[#e9edf4]">
                            {row.jam}
                          </td>
                          <td
                            style={{ backgroundColor: heatBg(row.pria, maxSummaryPria, "pria") || "#f8fafc" }}
                            className={`px-3 py-1 border border-slate-300 font-semibold tabular-nums ${
                              row.pria === 0 ? "text-slate-400" : "text-[#0c4a6e]"
                            }`}
                          >
                            {fmtNum(row.pria)}
                          </td>
                          <td
                            style={{ backgroundColor: heatBg(row.wanita, maxSummaryWanita, "wanita") || "#f8fafc" }}
                            className={`px-3 py-1 border border-slate-300 font-semibold tabular-nums ${
                              row.wanita === 0 ? "text-slate-400" : "text-[#831843]"
                            }`}
                          >
                            {fmtNum(row.wanita)}
                          </td>
                          <td
                            style={{
                              backgroundColor:
                                heatBg(row.tidak_teridentifikasi, maxSummaryUnknown, "unknown") || "#f8fafc",
                            }}
                            className={`px-3 py-1 border border-slate-300 font-semibold tabular-nums ${
                              row.tidak_teridentifikasi === 0 ? "text-slate-400" : "text-slate-800"
                            }`}
                          >
                            {fmtNum(row.tidak_teridentifikasi)}
                          </td>
                          <td
                            style={{ backgroundColor: heatBg(row.total, maxSummaryTotal, "total") || "#f8fafc" }}
                            className={`px-3 py-1 border border-slate-300 font-bold tabular-nums ${
                              row.total === 0 ? "text-slate-400" : "text-[#14532d]"
                            }`}
                          >
                            {fmtNum(row.total)}
                          </td>
                          <td className="px-3 py-1 border border-slate-300 text-left">
                            {row.total > 0 ? (
                              <div
                                className="w-full h-3 rounded-sm bg-slate-100 overflow-hidden"
                                title={`Pria: ${fmtPct(row.pria, row.total)} · Wanita: ${fmtPct(
                                  row.wanita,
                                  row.total
                                )} · Tidak Terid.: ${fmtPct(row.tidak_teridentifikasi, row.total)}`}
                              >
                                <div className="h-full flex" style={{ width: `${barWidth}%` }}>
                                  <div className="h-full bg-[#0284c7]" style={{ width: `${pPct}%` }} />
                                  <div className="h-full bg-[#db2777]" style={{ width: `${wPct}%` }} />
                                  <div className="h-full bg-[#64748b]" style={{ width: `${uPct}%` }} />
                                </div>
                              </div>
                            ) : (
                              <span className="text-[10px] text-slate-400">-</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
                <tfoot>
                  <tr className="bg-[#dce4f2] font-bold text-slate-900">
                    <td className="px-3 py-1.5 border border-slate-400 whitespace-nowrap">TOTAL</td>
                    <td className="px-3 py-1.5 border border-slate-400 bg-[#bae6fd] text-[#0c4a6e] tabular-nums">
                      {fmtNum(summaryTotals.pria)}
                    </td>
                    <td className="px-3 py-1.5 border border-slate-400 bg-[#fbcfe8] text-[#831843] tabular-nums">
                      {fmtNum(summaryTotals.wanita)}
                    </td>
                    <td className="px-3 py-1.5 border border-slate-400 bg-[#cbd5e1] text-slate-900 tabular-nums">
                      {fmtNum(summaryTotals.tidak_teridentifikasi)}
                    </td>
                    <td className="px-3 py-1.5 border border-slate-400 bg-[#bbf7d0] text-[#14532d] tabular-nums">
                      {fmtNum(summaryTotals.total)}
                    </td>
                    <td className="px-3 py-1.5 border border-slate-400 text-left text-[10px] font-normal text-slate-700">
                      {summaryTotals.total > 0
                        ? `P ${fmtPct(summaryTotals.pria, summaryTotals.total)} · W ${fmtPct(
                            summaryTotals.wanita,
                            summaryTotals.total
                          )} · T ${fmtPct(summaryTotals.tidak_teridentifikasi, summaryTotals.total)}`
                        : "-"}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>

          {/* Panel B: Daftar & Ringkasan per CCTV */}
          <div className="panel p-3">
            <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
              <div>
                <h3 className="kicker">Daftar Counting per CCTV ({filteredLocations.length} dari {allLocations.length} CCTV)</h3>
                <p className="text-[11px] text-[#6d788a] mt-0.5">
                  Klik baris CCTV untuk memfilter tabel 24 jam di atas (gunakan kotak <strong className="text-[#c5d0dc]">Nama / Kode CCTV</strong> di toolbar untuk mencari beberapa CCTV sekaligus).
                </p>
              </div>
            </div>

            <div className="overflow-x-auto border border-[#2a3240] bg-[#0e1218] rounded max-h-[420px] overflow-y-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-[#141922] text-[#8b97a8] sticky top-0">
                  <tr>
                    <th className="px-3 py-2 font-medium w-10 border-b border-[#232a36]">#</th>
                    <th className="px-3 py-2 font-medium border-b border-[#232a36]">Kode</th>
                    <th className="px-3 py-2 font-medium border-b border-[#232a36]">Nama CCTV (channel_name)</th>
                    <th className="px-3 py-2 font-medium border-b border-[#232a36]">Kategori</th>
                    <th className="px-3 py-2 font-medium border-b border-[#232a36]">Instansi</th>
                    <th className="px-3 py-2 font-medium text-right border-b border-[#232a36]">Pria (1)</th>
                    <th className="px-3 py-2 font-medium text-right border-b border-[#232a36]">Wanita (2)</th>
                    <th className="px-3 py-2 font-medium text-right border-b border-[#232a36]">Tidak Terid. (0)</th>
                    <th className="px-3 py-2 font-medium text-right border-b border-[#232a36]">Total</th>
                    <th className="px-3 py-2 font-medium text-right border-b border-[#232a36] w-16">%</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1d2430]">
                  {filteredLocations.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="px-3 py-4 text-center text-[#6d788a]">
                        Tidak ada CCTV yang cocok dengan pencarian.
                      </td>
                    </tr>
                  ) : (
                    filteredLocations.map((loc, idx) => {
                      const tot = data.totals.by_location[loc.key] || {
                        pria: 0,
                        wanita: 0,
                        tidak_teridentifikasi: 0,
                        total: 0,
                      };
                      const isSelected = activeCctv?.key === loc.key;
                      return (
                        <tr
                          key={loc.key}
                          onClick={() => setSelectedCctvKey((prev) => (prev === loc.key ? "" : loc.key))}
                          className={`cursor-pointer transition-colors ${
                            isSelected ? "bg-[#2f6fed]/20 hover:bg-[#2f6fed]/25" : "hover:bg-[#141922]"
                          }`}
                        >
                          <td className="px-3 py-1.5 font-mono text-[#6d788a]">{idx + 1}</td>
                          <td className="px-3 py-1.5 font-mono text-[#c5d0dc] whitespace-nowrap">{loc.code}</td>
                          <td className="px-3 py-1.5 font-mono text-[#e7edf5]">
                            {loc.channel_name}
                            {isSelected && (
                              <span className="ml-2 px-1.5 py-0.5 rounded bg-[#2f6fed]/30 text-[10px] text-blue-200 font-sans">
                                Dipilih
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-1.5 text-[#8b97a8] whitespace-nowrap">{loc.category || "-"}</td>
                          <td className="px-3 py-1.5 text-[#8b97a8] whitespace-nowrap">{loc.instansi || "-"}</td>
                          <td className="px-3 py-1.5 font-mono text-right text-sky-300 tabular-nums">
                            {fmtNum(tot.pria)}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-right text-pink-300 tabular-nums">
                            {fmtNum(tot.wanita)}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-right text-slate-300 tabular-nums">
                            {fmtNum(tot.tidak_teridentifikasi)}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-right font-semibold text-emerald-300 tabular-nums">
                            {fmtNum(tot.total)}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-right text-[#8b97a8] tabular-nums">
                            {fmtPct(tot.total, grandAllTotal)}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : data && viewMode === "matrix" ? (
        <div className="panel p-2 overflow-hidden">
          <div className="flex items-center justify-between gap-2 px-1 pb-2 flex-wrap text-[11px] text-[#8b97a8]">
            <span>
              {matrixLimit === "all" || matrixLocations.length === filteredLocations.length
                ? `Menampilkan ${matrixLocations.length} CCTV${cctvTerms.length > 0 ? " sesuai filter nama" : ""}.`
                : `Menampilkan Top ${matrixLocations.length} dari ${filteredLocations.length} CCTV terpadat; kolom ringkasan kanan menghitung ${filteredLocations.length} CCTV sesuai filter.`}
            </span>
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
                Tertinggi
              </span>
            </div>
          </div>

          <div className="overflow-x-auto rounded border border-[#3b4a64]">
            <table className="w-full border-collapse text-center text-[11px] bg-white text-slate-900">
              <thead>
                <tr>
                  <th
                    colSpan={matrixLocations.length + 5}
                    className="bg-[#1b3668] text-white font-bold text-sm tracking-wide py-2 px-3 border-b border-[#34548f]"
                  >
                    MATRIKS PEOPLE MOBILITY JAM × CCTV
                    {matrixLimit !== "all" ? ` (TOP ${matrixLocations.length})` : ""}
                    {genderLabelText ? ` — ${genderLabelText.toUpperCase()}` : ""}
                    {category ? ` (${category})` : ""}
                  </th>
                </tr>
                <tr>
                  <th
                    colSpan={matrixLocations.length + 5}
                    className="bg-[#234580] text-white font-bold text-xs py-1 px-3 border-b border-[#34548f]"
                  >
                    TANGGAL: {formatDateIndonesian(data.date)}
                  </th>
                </tr>
                <tr>
                  <th className="bg-[#1f4178] text-white font-bold px-2.5 py-2 border border-[#4a6491] whitespace-nowrap sticky left-0 z-10">
                    Jam
                  </th>
                  {matrixLocations.map((loc) => (
                    <th
                      key={loc.key}
                      title={`${loc.channel_name}${loc.category ? ` · ${loc.category}` : ""}`}
                      className="bg-[#244c8a] text-white font-bold px-2 py-1.5 border border-[#4a6491] leading-tight min-w-[92px] max-w-[130px]"
                    >
                      <div className="truncate">{loc.label}</div>
                      <div className="font-mono text-[9px] text-blue-200 font-normal mt-0.5">{loc.code}</div>
                    </th>
                  ))}
                  <th className="bg-[#0369a1] text-white font-bold px-2.5 py-1.5 border border-[#4a6491] whitespace-nowrap">
                    PRIA
                    <div className="font-mono text-[9px] font-normal text-sky-100">(1)</div>
                  </th>
                  <th className="bg-[#be185d] text-white font-bold px-2.5 py-1.5 border border-[#4a6491] whitespace-nowrap">
                    WANITA
                    <div className="font-mono text-[9px] font-normal text-pink-100">(2)</div>
                  </th>
                  <th className="bg-[#475569] text-white font-bold px-2 py-1.5 border border-[#4a6491] whitespace-nowrap">
                    TIDAK
                    <br />
                    TERIDENTIFIKASI
                    <div className="font-mono text-[9px] font-normal text-slate-200">(0)</div>
                  </th>
                  <th className="bg-[#15803d] text-white font-bold px-2.5 py-1.5 border border-[#4a6491] whitespace-nowrap">
                    TOTAL
                  </th>
                </tr>
              </thead>
              <tbody>
                {matrixVisibleRows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={matrixLocations.length + 5}
                      className="py-6 text-slate-500 text-xs bg-white"
                    >
                      Belum ada data People Mobility pada tanggal ini.
                    </td>
                  </tr>
                ) : (
                  matrixVisibleRows.map((row, idx) => (
                    <tr
                      key={row.hour}
                      className={idx % 2 === 0 ? "bg-white hover:brightness-95" : "bg-[#f3f5f9] hover:brightness-95"}
                    >
                      <td className="px-2.5 py-1 border border-slate-300 font-semibold text-slate-700 whitespace-nowrap bg-[#e9edf4] sticky left-0 z-10">
                        {row.jam}
                      </td>
                      {matrixLocations.map((loc) => {
                        const cell = row.values[loc.key] || {
                          pria: 0,
                          wanita: 0,
                          tidak_teridentifikasi: 0,
                          total: 0,
                        };
                        const maxVal = colMax[loc.key] || 0;
                        const bg = heatBg(cell.total, maxVal);
                        const isPeak = maxVal > 0 && cell.total === maxVal;
                        return (
                          <td
                            key={loc.key}
                            style={bg ? { backgroundColor: bg } : { backgroundColor: "#f8fafc" }}
                            title={`${loc.channel_name} (${row.jam})\nPria (1): ${fmtNum(
                              cell.pria
                            )}\nWanita (2): ${fmtNum(cell.wanita)}\nTidak Teridentifikasi (0): ${fmtNum(
                              cell.tidak_teridentifikasi
                            )}\nTotal: ${fmtNum(cell.total)}`}
                            className={`px-2 py-1 border border-slate-300 tabular-nums ${
                              cell.total === 0
                                ? "text-slate-400"
                                : isPeak
                                ? "font-bold text-slate-950"
                                : "text-slate-900"
                            }`}
                          >
                            {fmtNum(cell.total)}
                          </td>
                        );
                      })}
                      <td
                        style={{ backgroundColor: heatBg(row.pria, maxMatrixPria, "pria") || "#f8fafc" }}
                        className={`px-2.5 py-1 border border-slate-300 font-bold tabular-nums ${
                          row.pria === 0 ? "text-slate-400" : "text-[#0c4a6e]"
                        }`}
                      >
                        {fmtNum(row.pria)}
                      </td>
                      <td
                        style={{ backgroundColor: heatBg(row.wanita, maxMatrixWanita, "wanita") || "#f8fafc" }}
                        className={`px-2.5 py-1 border border-slate-300 font-bold tabular-nums ${
                          row.wanita === 0 ? "text-slate-400" : "text-[#831843]"
                        }`}
                      >
                        {fmtNum(row.wanita)}
                      </td>
                      <td
                        style={{
                          backgroundColor:
                            heatBg(row.tidak_teridentifikasi, maxMatrixUnknown, "unknown") || "#f8fafc",
                        }}
                        className={`px-2.5 py-1 border border-slate-300 font-bold tabular-nums ${
                          row.tidak_teridentifikasi === 0 ? "text-slate-400" : "text-slate-800"
                        }`}
                      >
                        {fmtNum(row.tidak_teridentifikasi)}
                      </td>
                      <td
                        style={{ backgroundColor: heatBg(row.total, maxMatrixTotal, "total") || "#f8fafc" }}
                        className={`px-2.5 py-1 border border-slate-300 font-bold tabular-nums ${
                          row.total === 0 ? "text-slate-400" : "text-[#14532d]"
                        }`}
                      >
                        {fmtNum(row.total)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              <tfoot>
                <tr className="bg-[#dce4f2] font-bold text-slate-900">
                  <td className="px-2.5 py-1.5 border border-slate-400 whitespace-nowrap sticky left-0 z-10 bg-[#dce4f2]">
                    TOTAL
                  </td>
                  {matrixLocations.map((loc) => {
                    const tot = data.totals.by_location[loc.key] || { total: 0 };
                    return (
                      <td key={loc.key} className="px-2 py-1.5 border border-slate-400 tabular-nums">
                        {fmtNum(tot.total)}
                      </td>
                    );
                  })}
                  <td className="px-2.5 py-1.5 border border-slate-400 bg-[#bae6fd] text-[#0c4a6e] tabular-nums">
                    {fmtNum(filteredTotals.pria)}
                  </td>
                  <td className="px-2.5 py-1.5 border border-slate-400 bg-[#fbcfe8] text-[#831843] tabular-nums">
                    {fmtNum(filteredTotals.wanita)}
                  </td>
                  <td className="px-2.5 py-1.5 border border-slate-400 bg-[#cbd5e1] text-slate-900 tabular-nums">
                    {fmtNum(filteredTotals.tidak_teridentifikasi)}
                  </td>
                  <td className="px-2.5 py-1.5 border border-slate-400 bg-[#bbf7d0] text-[#14532d] tabular-nums">
                    {fmtNum(filteredTotals.total)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  );
}
