import { useEffect, useMemo, useState } from "react";
import { getSmAnalitik } from "../services/api.js";

function fmtNum(n) {
  return new Intl.NumberFormat("id-ID").format(n || 0);
}

function csvEscape(val) {
  const s = val === null || val === undefined ? "" : String(val);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** Sub-menu "SM-ANALITIK" — Data tbl_cctv (join tbl_polda & tbl_polres) dari semua source SM-*. */
export default function SmAnalitikPanel() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Filters
  const [sourceFilter, setSourceFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [ketFilter, setKetFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [pageSize, setPageSize] = useState(50);
  const [page, setPage] = useState(1);

  async function loadData() {
    setLoading(true);
    setError("");
    try {
      const res = await getSmAnalitik();
      setData(res);
    } catch (err) {
      setError(err.message || "Gagal memuat DATA CCTV SM-PROVINCE");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData();
  }, []);

  const sources = data?.sources || [];
  const allRows = data?.rows || [];

  const statusOptions = useMemo(() => {
    const set = new Set();
    for (const r of allRows) {
      if (r.status) set.add(r.status.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [allRows]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allRows.filter((r) => {
      if (sourceFilter !== "all" && r.source_id !== sourceFilter) return false;
      if (statusFilter !== "all" && (r.status || "").trim() !== statusFilter) return false;
      if (ketFilter !== "all") {
        const ket = r.keterangan_cctv || "-";
        if (ket !== ketFilter) return false;
      }
      if (q) {
        const hay = [
          r.source_name,
          r.polda,
          r.polres,
          r.provinsi,
          r.kota,
          r.nama_cctv,
          r.channel_id,
          r.jenis_cctv,
          r.instansi,
          r.status,
          r.keterangan_cctv,
          r.rtsp_cctv,
          r.rtsp_cctv_public,
          r.hls_cctv,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allRows, sourceFilter, statusFilter, ketFilter, search]);

  useEffect(() => {
    setPage(1);
  }, [sourceFilter, statusFilter, ketFilter, search, pageSize]);

  const totalPages = pageSize === 0 ? 1 : Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const visibleRows = useMemo(() => {
    if (pageSize === 0) return filteredRows;
    const start = (safePage - 1) * pageSize;
    return filteredRows.slice(start, start + pageSize);
  }, [filteredRows, safePage, pageSize]);

  const summary = useMemo(() => {
    let masuk = 0;
    let keluar = 0;
    let hidup = 0;
    for (const r of filteredRows) {
      if (r.keterangan_cctv === "MASUK") masuk += 1;
      else if (r.keterangan_cctv === "KELUAR") keluar += 1;
      if ((r.status || "").trim().toLowerCase() === "hidup") hidup += 1;
    }
    return { total: filteredRows.length, masuk, keluar, hidup };
  }, [filteredRows]);

  function handleExportCsv() {
    if (filteredRows.length === 0) return;
    const headers = [
      "source",
      "polda",
      "polres",
      "provinsi",
      "kota",
      "nama_cctv",
      "lat",
      "lng",
      "status",
      "rtsp_cctv",
      "rtsp_cctv_public",
      "hls_cctv",
      "instansi",
      "channel_id",
      "jenis_cctv",
      "keterangan_cctv",
    ];
    const lines = [headers.join(",")];
    for (const r of filteredRows) {
      lines.push(
        [
          r.source_name,
          r.polda,
          r.polres,
          r.provinsi,
          r.kota,
          r.nama_cctv,
          r.lat,
          r.lng,
          r.status,
          r.rtsp_cctv,
          r.rtsp_cctv_public,
          r.hls_cctv,
          r.instansi,
          r.channel_id,
          r.jenis_cctv,
          r.keterangan_cctv,
        ]
          .map(csvEscape)
          .join(",")
      );
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sm_analitik_cctv_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="panel p-3 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h2 className="kicker">DATA CCTV SM-PROVINCE — Daftar CCTV Semua Source SM &amp; Kodal</h2>
            <p className="text-[11px] text-[#6d788a] mt-0.5">
              Sumber: <code className="bg-[#0e1218] px-1 rounded">sm_master_data.public.tbl_cctv</code> JOIN{" "}
              <code className="bg-[#0e1218] px-1 rounded">tbl_polda</code>,{" "}
              <code className="bg-[#0e1218] px-1 rounded">tbl_polres</code>,{" "}
              <code className="bg-[#0e1218] px-1 rounded">tbl_provinsi</code> &amp;{" "}
              <code className="bg-[#0e1218] px-1 rounded">tbl_kota</code>
              {data?.latency_ms != null && (
                <span className="ml-2 text-[#8b97a8]">({data.latency_ms} ms)</span>
              )}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={loading || filteredRows.length === 0}
              className="h-7 px-2.5 rounded border border-[#2a3240] bg-[#1a2333] text-xs font-medium text-[#d7dee8] hover:bg-[#243044] disabled:opacity-50"
            >
              Export CSV
            </button>
            <button
              type="button"
              onClick={loadData}
              disabled={loading}
              className="h-7 px-3 rounded bg-[#2f6fed] text-xs font-semibold text-white hover:bg-[#3d7eff] disabled:opacity-50"
            >
              {loading ? "Memuat..." : "Refresh"}
            </button>
          </div>
        </div>

        {sources.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => setSourceFilter("all")}
              className={`px-2 py-1 rounded text-[11px] font-medium border transition-colors ${
                sourceFilter === "all"
                  ? "border-[#2f6fed] bg-[#2f6fed]/20 text-white"
                  : "border-[#2a3240] bg-[#0e1218] text-[#8b97a8] hover:text-white"
              }`}
            >
              Semua ({fmtNum(allRows.length)})
            </button>
            {sources.map((src) => {
              const active = sourceFilter === src.id;
              return (
                <button
                  key={src.id}
                  type="button"
                  onClick={() => setSourceFilter(src.id)}
                  title={src.ok ? `${src.name} (${src.latency_ms} ms)` : src.error || "Gagal terhubung"}
                  className={`px-2 py-1 rounded text-[11px] font-medium border flex items-center gap-1.5 transition-colors ${
                    active
                      ? "border-[#2f6fed] bg-[#2f6fed]/20 text-white"
                      : "border-[#2a3240] bg-[#0e1218] text-[#c5d0dc] hover:border-[#3d7eff]"
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      src.ok ? "bg-emerald-400" : "bg-red-400"
                    }`}
                  />
                  <span>{src.name}</span>
                  <span className="font-mono text-[#8b97a8]">
                    {src.ok ? `(${fmtNum(src.count)})` : "(err)"}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[1fr_150px_150px_130px] gap-2 items-end">
          <div>
            <label className="block text-[11px] text-[#8b97a8] mb-1">Cari CCTV / Polda / Polres / Instansi</label>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Ketik kata kunci..."
              className="field"
            />
          </div>

          <div>
            <label className="block text-[11px] text-[#8b97a8] mb-1">Status</label>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="field"
            >
              <option value="all">Semua Status</option>
              {statusOptions.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-[#8b97a8] mb-1">Keterangan CCTV</label>
            <select
              value={ketFilter}
              onChange={(e) => setKetFilter(e.target.value)}
              className="field"
            >
              <option value="all">Semua</option>
              <option value="MASUK">MASUK</option>
              <option value="KELUAR">KELUAR</option>
              <option value="-">Kosong (-)</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-[#8b97a8] mb-1">Tampil / Halaman</label>
            <select
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
              className="field"
            >
              <option value={50}>50 baris</option>
              <option value={100}>100 baris</option>
              <option value={250}>250 baris</option>
              <option value={0}>Semua ({fmtNum(filteredRows.length)})</option>
            </select>
          </div>
        </div>

        <div className="flex items-center gap-3 flex-wrap text-xs text-[#8b97a8] pt-1 border-t border-[#232a36]">
          <span>
            Total tampil: <strong className="text-[#e7edf5] font-mono">{fmtNum(summary.total)}</strong>
          </span>
          <span>
            Hidup: <strong className="text-emerald-300 font-mono">{fmtNum(summary.hidup)}</strong>
          </span>
          <span>
            MASUK: <strong className="text-emerald-300 font-mono">{fmtNum(summary.masuk)}</strong>
          </span>
          <span>
            KELUAR: <strong className="text-amber-300 font-mono">{fmtNum(summary.keluar)}</strong>
          </span>
        </div>
      </div>

      {error && (
        <div className="px-3 py-2 rounded border border-red-500/40 bg-red-500/10 text-xs text-red-300">
          {error}
        </div>
      )}

      <div className="panel overflow-hidden">
        {loading ? (
          <div className="p-6 text-center text-xs text-[#8b97a8]">
            Memuat data CCTV dari semua source SM...
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="p-6 text-center text-xs text-[#6d788a]">
            Tidak ada data CCTV yang sesuai filter.
          </div>
        ) : (
          <>
            <div className="overflow-x-auto max-h-[65vh] overflow-y-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-[#141922] text-[#8b97a8] sticky top-0 z-10">
                  <tr>
                    <th className="px-2.5 py-2 font-medium border-b border-[#232a36] w-10">#</th>
                    <th className="px-2.5 py-2 font-medium border-b border-[#232a36] whitespace-nowrap">Source</th>
                    <th className="px-2.5 py-2 font-medium border-b border-[#232a36] whitespace-nowrap">Polda</th>
                    <th className="px-2.5 py-2 font-medium border-b border-[#232a36] whitespace-nowrap">Polres</th>
                    <th className="px-2.5 py-2 font-medium border-b border-[#232a36] whitespace-nowrap">Provinsi</th>
                    <th className="px-2.5 py-2 font-medium border-b border-[#232a36] whitespace-nowrap">Kota</th>
                    <th className="px-2.5 py-2 font-medium border-b border-[#232a36] whitespace-nowrap">Nama CCTV</th>
                    <th className="px-2.5 py-2 font-medium border-b border-[#232a36] whitespace-nowrap">Lat</th>
                    <th className="px-2.5 py-2 font-medium border-b border-[#232a36] whitespace-nowrap">Lng</th>
                    <th className="px-2.5 py-2 font-medium border-b border-[#232a36] whitespace-nowrap">Status</th>
                    <th className="px-2.5 py-2 font-medium border-b border-[#232a36] whitespace-nowrap">RTSP CCTV</th>
                    <th className="px-2.5 py-2 font-medium border-b border-[#232a36] whitespace-nowrap">RTSP CCTV Public</th>
                    <th className="px-2.5 py-2 font-medium border-b border-[#232a36] whitespace-nowrap">HLS CCTV</th>
                    <th className="px-2.5 py-2 font-medium border-b border-[#232a36] whitespace-nowrap">Instansi</th>
                    <th className="px-2.5 py-2 font-medium border-b border-[#232a36] whitespace-nowrap">Channel ID</th>
                    <th className="px-2.5 py-2 font-medium border-b border-[#232a36] whitespace-nowrap">Jenis CCTV</th>
                    <th className="px-2.5 py-2 font-medium border-b border-[#232a36] whitespace-nowrap">Keterangan CCTV</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1d2430]">
                  {visibleRows.map((row, idx) => {
                    const rowNum = pageSize === 0 ? idx + 1 : (safePage - 1) * pageSize + idx + 1;
                    const isHidup = (row.status || "").trim().toLowerCase() === "hidup";
                    return (
                      <tr key={`${row.source_id}-${rowNum}`} className="hover:bg-[#141922]">
                        <td className="px-2.5 py-1.5 font-mono text-[#6d788a] whitespace-nowrap">
                          {rowNum}
                        </td>
                        <td className="px-2.5 py-1.5 whitespace-nowrap">
                          <span className="px-1.5 py-0.5 rounded bg-[#1a2333] border border-[#2a3240] text-[11px] font-medium text-[#c5d0dc]">
                            {row.source_name}
                          </span>
                        </td>
                        <td className="px-2.5 py-1.5 text-[#e7edf5] whitespace-nowrap">
                          {row.polda || <span className="text-[#6d788a]">-</span>}
                        </td>
                        <td className="px-2.5 py-1.5 text-[#c5d0dc] whitespace-nowrap">
                          {row.polres || <span className="text-[#6d788a]">-</span>}
                        </td>
                        <td className="px-2.5 py-1.5 text-[#c5d0dc] whitespace-nowrap">
                          {row.provinsi || <span className="text-[#6d788a]">-</span>}
                        </td>
                        <td className="px-2.5 py-1.5 text-[#c5d0dc] whitespace-nowrap">
                          {row.kota || <span className="text-[#6d788a]">-</span>}
                        </td>
                        <td className="px-2.5 py-1.5 text-[#e7edf5] font-medium whitespace-nowrap">
                          {row.nama_cctv || <span className="text-[#6d788a]">-</span>}
                        </td>
                        <td className="px-2.5 py-1.5 font-mono text-[#c5d0dc] whitespace-nowrap">
                          {row.lat || <span className="text-[#6d788a]">-</span>}
                        </td>
                        <td className="px-2.5 py-1.5 font-mono text-[#c5d0dc] whitespace-nowrap">
                          {row.lng || <span className="text-[#6d788a]">-</span>}
                        </td>
                        <td className="px-2.5 py-1.5 whitespace-nowrap">
                          {row.status ? (
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                                isHidup
                                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                                  : "border-red-500/40 bg-red-500/15 text-red-300"
                              }`}
                            >
                              {row.status}
                            </span>
                          ) : (
                            <span className="text-[#6d788a]">-</span>
                          )}
                        </td>
                        <td
                          className="px-2.5 py-1.5 font-mono text-[#9fb0c7] max-w-[240px] truncate"
                          title={row.rtsp_cctv || ""}
                        >
                          {row.rtsp_cctv || <span className="text-[#6d788a]">-</span>}
                        </td>
                        <td
                          className="px-2.5 py-1.5 font-mono text-emerald-300 max-w-[240px] truncate"
                          title={row.rtsp_cctv_public || ""}
                        >
                          {row.rtsp_cctv_public || <span className="text-[#6d788a]">-</span>}
                        </td>
                        <td
                          className="px-2.5 py-1.5 font-mono text-[#9fb0c7] max-w-[240px] truncate"
                          title={row.hls_cctv || ""}
                        >
                          {row.hls_cctv ? (
                            <a
                              href={row.hls_cctv}
                              target="_blank"
                              rel="noreferrer"
                              className="text-blue-300 hover:underline"
                            >
                              {row.hls_cctv}
                            </a>
                          ) : (
                            <span className="text-[#6d788a]">-</span>
                          )}
                        </td>
                        <td className="px-2.5 py-1.5 text-[#c5d0dc] whitespace-nowrap">
                          {row.instansi || <span className="text-[#6d788a]">-</span>}
                        </td>
                        <td className="px-2.5 py-1.5 font-mono text-[#c5d0dc] whitespace-nowrap">
                          {row.channel_id || <span className="text-[#6d788a]">-</span>}
                        </td>
                        <td className="px-2.5 py-1.5 text-[#c5d0dc] whitespace-nowrap">
                          {row.jenis_cctv || <span className="text-[#6d788a]">-</span>}
                        </td>
                        <td className="px-2.5 py-1.5 whitespace-nowrap">
                          {row.keterangan_cctv === "MASUK" ? (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border border-emerald-500/40 bg-emerald-500/15 text-emerald-300">
                              MASUK
                            </span>
                          ) : row.keterangan_cctv === "KELUAR" ? (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border border-amber-500/40 bg-amber-500/15 text-amber-300">
                              KELUAR
                            </span>
                          ) : (
                            <span className="text-[#6d788a]">-</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {pageSize > 0 && totalPages > 1 && (
              <div className="px-3 py-2 border-t border-[#232a36] bg-[#10141b] flex items-center justify-between gap-2 text-xs text-[#8b97a8]">
                <span>
                  Halaman <strong className="text-[#e7edf5]">{safePage}</strong> dari{" "}
                  <strong className="text-[#e7edf5]">{totalPages}</strong> (
                  {fmtNum((safePage - 1) * pageSize + 1)}–
                  {fmtNum(Math.min(safePage * pageSize, filteredRows.length))} dari{" "}
                  {fmtNum(filteredRows.length)})
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    disabled={safePage <= 1}
                    className="h-7 px-2.5 rounded border border-[#2a3240] bg-[#141922] text-xs text-[#d7dee8] hover:border-[#3d7eff] disabled:opacity-40"
                  >
                    Sebelumnya
                  </button>
                  <button
                    type="button"
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    disabled={safePage >= totalPages}
                    className="h-7 px-2.5 rounded border border-[#2a3240] bg-[#141922] text-xs text-[#d7dee8] hover:border-[#3d7eff] disabled:opacity-40"
                  >
                    Berikutnya
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
