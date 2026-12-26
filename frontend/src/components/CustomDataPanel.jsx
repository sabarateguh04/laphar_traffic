import { useEffect, useMemo, useRef, useState } from "react";
import html2canvas from "html2canvas";
import { jsPDF } from "jspdf";
import ExcelJS from "exceljs";
import LoadingModal from "./LoadingModal.jsx";
import {
  createCustomDataPreset,
  deleteCustomDataPreset,
  getCustomDataPresets,
  getCustomDataSources,
  runCustomDataQuery,
  updateCustomDataPreset,
} from "../services/api.js";

function fmtNum(n) {
  return new Intl.NumberFormat("id-ID").format(n || 0);
}

function fmtDateId(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d)
    .toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" })
    .toUpperCase();
}

function todayIso() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function daysAgoIso(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export default function CustomDataPanel() {
  const [sources, setSources] = useState([]);
  const [jenisOptions, setJenisOptions] = useState([]);
  const [presets, setPresets] = useState([]);
  const [initLoading, setInitLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Form state
  const [editingId, setEditingId] = useState(null);
  const [name, setName] = useState("Operasi Custom 2026");
  const [dataType, setDataType] = useState("traffic");
  const [wilayah, setWilayah] = useState("sc-jogja");
  const [startDate, setStartDate] = useState(daysAgoIso(3));
  const [endDate, setEndDate] = useState(todayIso());
  const [granularity, setGranularity] = useState("daily");
  const [jenisKendaraan, setJenisKendaraan] = useState("");
  const [selectedCctvs, setSelectedCctvs] = useState([]);
  const [visibility, setVisibility] = useState("shared");
  const [showCctvPicker, setShowCctvPicker] = useState(false);

  // Query result state
  const [queryLoading, setQueryLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);
  const [hideEmpty, setHideEmpty] = useState(false);
  const [exporting, setExporting] = useState("");
  const tableRef = useRef(null);

  // Infographic modal state
  const [showInfoModal, setShowInfoModal] = useState(false);
  const [infoDownloading, setInfoDownloading] = useState(false);
  const infoRef = useRef(null);

  async function loadInitial() {
    setInitLoading(true);
    setError("");
    try {
      const [srcRes, preRes] = await Promise.all([getCustomDataSources(), getCustomDataPresets()]);
      setSources(srcRes.sources || []);
      setJenisOptions(srcRes.jenis_options || []);
      setPresets(preRes.presets || []);
    } catch (err) {
      setError(err.message || "Gagal memuat konfigurasi Custom Data");
    } finally {
      setInitLoading(false);
    }
  }

  useEffect(() => {
    loadInitial();
  }, []);

  const activeSource = useMemo(
    () => sources.find((s) => s.wilayah === wilayah) || null,
    [sources, wilayah]
  );

  const availCctvs = useMemo(() => {
    if (!activeSource) return [];
    return dataType === "traffic" ? activeSource.traffic_cctvs || [] : activeSource.people_cctvs || [];
  }, [activeSource, dataType]);

  function currentPayload() {
    return {
      name: name.trim() || "Laporan Custom Data",
      data_type: dataType,
      wilayah,
      start_date: startDate,
      end_date: endDate,
      granularity,
      jenis_kendaraan: dataType === "traffic" ? jenisKendaraan || "" : "",
      cctvs: selectedCctvs,
      visibility,
    };
  }

  async function handleGenerate(overridePayload = null) {
    setQueryLoading(true);
    setError("");
    setNotice("");
    try {
      const p = overridePayload || currentPayload();
      const res = await runCustomDataQuery(p);
      setResult(res);
    } catch (err) {
      setError(err.message || "Gagal generate Custom Data");
    } finally {
      setQueryLoading(false);
    }
  }

  async function handleSavePreset() {
    if (!name.trim()) {
      setError("Nama Operasi / Laporan wajib diisi sebelum menyimpan.");
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const p = currentPayload();
      if (editingId) {
        await updateCustomDataPreset(editingId, p);
        setNotice(`Preset "${p.name}" berhasil diperbarui.`);
      } else {
        const res = await createCustomDataPreset(p);
        setEditingId(res.preset?.id || null);
        setNotice(`Preset "${p.name}" berhasil disimpan (${p.visibility === "shared" ? "Shared" : "Private"}).`);
      }
      const preRes = await getCustomDataPresets();
      setPresets(preRes.presets || []);
    } catch (err) {
      setError(err.message || "Gagal menyimpan preset");
    } finally {
      setSaving(false);
    }
  }

  function applyPresetToForm(preset, isEdit = false) {
    setEditingId(isEdit ? preset.id : null);
    setName(preset.name || "Laporan Custom");
    setDataType(preset.data_type || "traffic");
    setWilayah(preset.wilayah || "sc-jogja");
    setStartDate(preset.start_date || daysAgoIso(3));
    setEndDate(preset.end_date || todayIso());
    setGranularity(preset.granularity || "daily");
    setJenisKendaraan(preset.jenis_kendaraan || "");
    setSelectedCctvs(Array.isArray(preset.cctvs) ? preset.cctvs : []);
    setVisibility(preset.visibility || "shared");
  }

  async function handleViewPreset(preset) {
    applyPresetToForm(preset, false);
    await handleGenerate({
      name: preset.name,
      data_type: preset.data_type,
      wilayah: preset.wilayah,
      start_date: preset.start_date,
      end_date: preset.end_date,
      granularity: preset.granularity,
      jenis_kendaraan: preset.jenis_kendaraan || "",
      cctvs: preset.cctvs || [],
    });
  }

  function handleEditPreset(preset) {
    applyPresetToForm(preset, true);
    setNotice(`Mode Edit aktif untuk "${preset.name}". Ubah parameter lalu klik Update Preset.`);
  }

  async function handleDeletePreset(preset) {
    if (!window.confirm(`Hapus preset "${preset.name}"?`)) return;
    setError("");
    setNotice("");
    try {
      await deleteCustomDataPreset(preset.id);
      if (editingId === preset.id) setEditingId(null);
      const preRes = await getCustomDataPresets();
      setPresets(preRes.presets || []);
      setNotice(`Preset "${preset.name}" telah dihapus.`);
    } catch (err) {
      setError(err.message || "Gagal menghapus preset");
    }
  }

  function toggleCctv(key) {
    setSelectedCctvs((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  }

  const visibleRows = useMemo(() => {
    if (!result?.rows) return [];
    if (!hideEmpty) return result.rows;
    return result.rows.filter((r) => (r.total || 0) > 0);
  }, [result, hideEmpty]);

  function fileStem() {
    const slug = (result?.name || "custom_data").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    return `${slug}_${result?.wilayah || "sc"}_${result?.start_date || ""}_${result?.end_date || ""}`;
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportCsv() {
    if (!result) return;
    const isTr = result.data_type === "traffic";
    const headers = isTr
      ? [
          result.granularity === "hourly" ? "Waktu" : "Tanggal",
          ...result.locations.map((l) => l.label),
          "Jumlah Masuk",
          "Jumlah Keluar",
          "Total",
        ]
      : [
          result.granularity === "hourly" ? "Waktu" : "Tanggal",
          ...result.locations.flatMap((l) => [`${l.label} (Pria)`, `${l.label} (Wanita)`]),
          "Jumlah Pria",
          "Jumlah Wanita",
          "Total",
        ];
    const lines = [headers.map((h) => `"${String(h).replace(/"/g, '""')}"`).join(",")];
    for (const r of visibleRows) {
      const cols = isTr
        ? [r.row_label, ...result.locations.map((l) => r.values?.[l.key] ?? 0), r.jumlah_masuk, r.jumlah_keluar, r.total]
        : [
            r.row_label,
            ...result.locations.flatMap((l) => [r.values?.[l.key]?.pria ?? 0, r.values?.[l.key]?.wanita ?? 0]),
            r.jumlah_pria,
            r.jumlah_wanita,
            r.total,
          ];
      lines.push(cols.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(","));
    }
    triggerDownload(new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8" }), `${fileStem()}.csv`);
  }

  async function exportExcel() {
    if (!result) return;
    setExporting("excel");
    try {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet("Custom Data");
      const isTr = result.data_type === "traffic";
      ws.addRow([`${result.name.toUpperCase()} — ${result.wilayah_label.toUpperCase()}`]);
      ws.addRow([`PERIODE: ${fmtDateId(result.start_date)} S/D ${fmtDateId(result.end_date)} (${result.granularity === "hourly" ? "PER-JAM" : "HARIAN"})`]);
      const headers = isTr
        ? [result.granularity === "hourly" ? "Waktu" : "Tanggal", ...result.locations.map((l) => l.label), "Jumlah Masuk", "Jumlah Keluar", "Total"]
        : [
            result.granularity === "hourly" ? "Waktu" : "Tanggal",
            ...result.locations.flatMap((l) => [`${l.label} (Pria)`, `${l.label} (Wanita)`]),
            "Jumlah Pria",
            "Jumlah Wanita",
            "Total",
          ];
      ws.addRow(headers);
      for (const r of visibleRows) {
        ws.addRow(
          isTr
            ? [r.row_label, ...result.locations.map((l) => r.values?.[l.key] ?? 0), r.jumlah_masuk, r.jumlah_keluar, r.total]
            : [
                r.row_label,
                ...result.locations.flatMap((l) => [r.values?.[l.key]?.pria ?? 0, r.values?.[l.key]?.wanita ?? 0]),
                r.jumlah_pria,
                r.jumlah_wanita,
                r.total,
              ]
        );
      }
      const buf = await wb.xlsx.writeBuffer();
      triggerDownload(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `${fileStem()}.xlsx`);
    } finally {
      setExporting("");
    }
  }

  function exportWord() {
    if (!tableRef.current) return;
    const html = `<html><head><meta charset="utf-8"><style>table{border-collapse:collapse;font-family:Arial;font-size:10pt}th,td{border:1px solid #999;padding:4px 6px}</style></head><body>${tableRef.current.outerHTML}</body></html>`;
    triggerDownload(new Blob([html], { type: "application/msword" }), `${fileStem()}.doc`);
  }

  async function exportImage(kind) {
    if (!tableRef.current) return;
    setExporting(kind);
    try {
      const canvas = await html2canvas(tableRef.current, { scale: 2, backgroundColor: "#ffffff" });
      if (kind === "pdf") {
        const img = canvas.toDataURL("image/png");
        const pdf = new jsPDF({ orientation: "landscape", unit: "px", format: [canvas.width, canvas.height] });
        pdf.addImage(img, "PNG", 0, 0, canvas.width, canvas.height);
        pdf.save(`${fileStem()}.pdf`);
      } else {
        const mime = kind === "jpg" ? "image/jpeg" : "image/png";
        const a = document.createElement("a");
        a.href = canvas.toDataURL(mime, 0.95);
        a.download = `${fileStem()}.${kind}`;
        a.click();
      }
    } finally {
      setExporting("");
    }
  }

  async function handleDownloadInfografis() {
    if (!infoRef.current) return;
    setInfoDownloading(true);
    try {
      const canvas = await html2canvas(infoRef.current, { scale: 1.5, backgroundColor: "#dbeafe", useCORS: true });
      const a = document.createElement("a");
      a.href = canvas.toDataURL("image/png");
      a.download = `infografis_${fileStem()}.png`;
      a.click();
    } finally {
      setInfoDownloading(false);
    }
  }

  // Chart bars for 16:9 infographic (max 24 bars)
  const chartBars = useMemo(() => {
    if (!result?.rows?.length) return [];
    const rows = result.rows;
    if (rows.length <= 24) {
      return rows.map((r) => ({ label: r.row_label.split(" ")[0], val: r.total || 0 }));
    }
    // Aggregate by date or downsample to 24 buckets
    const step = Math.ceil(rows.length / 24);
    const out = [];
    for (let i = 0; i < rows.length; i += step) {
      const slice = rows.slice(i, i + step);
      out.push({
        label: slice[0].row_label.split(" ")[0],
        val: slice.reduce((acc, x) => acc + (x.total || 0), 0),
      });
    }
    return out;
  }, [result]);

  const maxBar = useMemo(() => Math.max(1, ...chartBars.map((b) => b.val)), [chartBars]);

  return (
    <div className="flex flex-col gap-3">
      {/* 1. Saved Presets Card */}
      <div className="panel p-3.5 flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h2 className="kicker">Daftar Custom Data Tersimpan ({presets.length})</h2>
            <p className="text-[11px] text-[#7c8a9e] mt-0.5">
              Klik <strong>View</strong> untuk langsung generate, <strong>Edit</strong> untuk ubah konfigurasi, atau <strong>Delete</strong> untuk menghapus.
            </p>
          </div>
          {editingId && (
            <button
              type="button"
              onClick={() => {
                setEditingId(null);
                setNotice("");
              }}
              className="h-7 px-2.5 rounded border border-amber-500/50 bg-amber-500/15 text-amber-300 text-xs font-medium hover:bg-amber-500/25"
            >
              + Buat Custom Baru
            </button>
          )}
        </div>

        {presets.length === 0 ? (
          <div className="text-xs text-[#7c8a9e] py-3 text-center border border-dashed border-[#2a3446] rounded-lg">
            Belum ada konfigurasi Custom Data yang disimpan. Silakan buat di form di bawah lalu klik <strong>Simpan Preset</strong>.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
            {presets.map((p) => (
              <div
                key={p.id}
                className={`rounded-lg border p-3 bg-[#101622] flex flex-col justify-between gap-2 ${
                  editingId === p.id ? "border-amber-400/70" : "border-[#253147]"
                }`}
              >
                <div className="flex flex-col gap-1">
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs font-bold text-[#f1f5f9] leading-snug">{p.name}</span>
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded font-semibold shrink-0 ${
                        p.visibility === "private"
                          ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                          : "bg-sky-500/20 text-sky-300 border border-sky-500/40"
                      }`}
                    >
                      {p.visibility === "private" ? "Private" : "Shared"}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap text-[10px] text-[#94a3b8]">
                    <span className="px-1.5 py-0.5 rounded bg-[#1a2438] text-[#cbd5e1] uppercase font-semibold">
                      {p.data_type}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-[#1a2438] text-[#cbd5e1] uppercase">
                      {p.wilayah}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-[#1a2438] text-[#cbd5e1]">
                      {p.granularity === "hourly" ? "Per-Jam" : "Harian"}
                    </span>
                  </div>
                  <div className="text-[11px] text-[#94a3b8] font-mono mt-0.5">
                    {p.start_date} s/d {p.end_date} · <span className="text-[#64748b]">oleh {p.created_by}</span>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 pt-2 border-t border-[#1d2739]">
                  <button
                    type="button"
                    onClick={() => handleViewPreset(p)}
                    className="flex-1 h-7 rounded bg-[#2563eb] text-white text-[11px] font-semibold hover:bg-[#3b82f6]"
                  >
                    View
                  </button>
                  {p.can_edit && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleEditPreset(p)}
                        className="h-7 px-2.5 rounded border border-[#334155] bg-[#1a2436] text-[#e2e8f0] text-[11px] hover:bg-[#24324a]"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeletePreset(p)}
                        className="h-7 px-2.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-[11px] hover:bg-red-500/20"
                      >
                        Delete
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 2. Form Builder Card */}
      <div className="panel p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="kicker">
            {editingId ? "Edit Konfigurasi Custom Data" : "Buat Custom Data Baru"}
          </h2>
          <span className="text-[11px] text-[#7c8a9e]">
            Otomatis membaca tabel backdate &amp; live sesuai rentang tanggal
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="flex flex-col gap-1">
            <label className="text-[11px] text-[#8b97a8] font-medium">Nama Operasi / Laporan</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Contoh: Operasi Ketupat 2026"
              className="h-8 px-2.5 rounded border border-[#2a3240] bg-[#0e1218] text-xs text-white focus:border-[#3d7eff] outline-none"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[11px] text-[#8b97a8] font-medium">Jenis Data</label>
            <select
              value={dataType}
              onChange={(e) => {
                setDataType(e.target.value);
                setSelectedCctvs([]);
              }}
              className="h-8 px-2 rounded border border-[#2a3240] bg-[#0e1218] text-xs text-white outline-none"
            >
              <option value="traffic">Traffic Counting (Kendaraan)</option>
              <option value="people">People Counting (Orang)</option>
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[11px] text-[#8b97a8] font-medium">Source / Wilayah</label>
            <select
              value={wilayah}
              onChange={(e) => {
                setWilayah(e.target.value);
                setSelectedCctvs([]);
              }}
              className="h-8 px-2 rounded border border-[#2a3240] bg-[#0e1218] text-xs text-white outline-none"
            >
              {sources.map((s) => (
                <option key={s.wilayah} value={s.wilayah}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[11px] text-[#8b97a8] font-medium">Mode Rekap</label>
            <select
              value={granularity}
              onChange={(e) => setGranularity(e.target.value)}
              className="h-8 px-2 rounded border border-[#2a3240] bg-[#0e1218] text-xs text-white outline-none"
            >
              <option value="daily">Total Harian (Per Tanggal)</option>
              <option value="hourly">Per-Jam (00:00 – 23:00)</option>
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[11px] text-[#8b97a8] font-medium">Dari Tanggal</label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="h-8 px-2 rounded border border-[#2a3240] bg-[#0e1218] text-xs text-white outline-none"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[11px] text-[#8b97a8] font-medium">Sampai Tanggal</label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="h-8 px-2 rounded border border-[#2a3240] bg-[#0e1218] text-xs text-white outline-none"
            />
          </div>

          {dataType === "traffic" && (
            <div className="flex flex-col gap-1">
              <label className="text-[11px] text-[#8b97a8] font-medium">Jenis Kendaraan</label>
              <select
                value={jenisKendaraan}
                onChange={(e) => setJenisKendaraan(e.target.value)}
                className="h-8 px-2 rounded border border-[#2a3240] bg-[#0e1218] text-xs text-white outline-none"
              >
                <option value="">Semua Jenis</option>
                {jenisOptions.map((j) => (
                  <option key={j} value={j}>
                    {j}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex flex-col gap-1">
            <label className="text-[11px] text-[#8b97a8] font-medium">Visibilitas Preset</label>
            <select
              value={visibility}
              onChange={(e) => setVisibility(e.target.value)}
              className="h-8 px-2 rounded border border-[#2a3240] bg-[#0e1218] text-xs text-white outline-none"
            >
              <option value="shared">Shared (Semua User &amp; Admin)</option>
              <option value="private">Private (Hanya Saya)</option>
            </select>
          </div>
        </div>

        {/* CCTV Picker */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setShowCctvPicker((v) => !v)}
              className="text-xs text-[#60a5fa] hover:text-[#93c5fd] font-medium"
            >
              {showCctvPicker ? "▾ Sembunyikan Pilihan CCTV" : "▸ Pilih CCTV Spesifik"}{" "}
              <span className="text-[#94a3b8]">
                ({selectedCctvs.length === 0 ? `Semua ${availCctvs.length} CCTV` : `${selectedCctvs.length} / ${availCctvs.length} dipilih`})
              </span>
            </button>
            {showCctvPicker && availCctvs.length > 0 && (
              <div className="flex items-center gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() => setSelectedCctvs(availCctvs.map((c) => c.key))}
                  className="text-[#60a5fa] hover:underline"
                >
                  Pilih Semua
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedCctvs([])}
                  className="text-[#94a3b8] hover:underline"
                >
                  Reset (Semua Default)
                </button>
              </div>
            )}
          </div>

          {showCctvPicker && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 p-2.5 rounded-lg border border-[#253147] bg-[#0c111b] max-h-48 overflow-y-auto">
              {availCctvs.length === 0 ? (
                <div className="text-xs text-[#64748b] col-span-full">Tidak ada CCTV {dataType} untuk wilayah ini.</div>
              ) : (
                availCctvs.map((c) => {
                  const checked = selectedCctvs.includes(c.key);
                  return (
                    <label
                      key={c.key}
                      className={`flex items-center gap-2 px-2 py-1 rounded text-xs cursor-pointer ${
                        checked ? "bg-[#1d3357] text-white" : "text-[#cbd5e1] hover:bg-[#141c2c]"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleCctv(c.key)}
                        className="accent-[#2563eb]"
                      />
                      <span className="truncate">{c.label}</span>
                    </label>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="flex items-center gap-2 flex-wrap pt-1">
          <button
            type="button"
            onClick={() => handleGenerate()}
            disabled={queryLoading}
            className="h-8 px-4 rounded bg-[#2563eb] text-white text-xs font-semibold hover:bg-[#3b82f6] disabled:opacity-50"
          >
            {queryLoading ? "Memproses..." : "Generate Data"}
          </button>
          <button
            type="button"
            onClick={handleSavePreset}
            disabled={saving}
            className="h-8 px-4 rounded border border-emerald-500/50 bg-emerald-600/20 text-emerald-200 text-xs font-semibold hover:bg-emerald-600/30 disabled:opacity-50"
          >
            {saving ? "Menyimpan..." : editingId ? "Update Preset" : "Simpan Preset"}
          </button>
          {result && (
            <button
              type="button"
              onClick={() => setShowInfoModal(true)}
              className="h-8 px-4 rounded bg-gradient-to-r from-[#1d4ed8] to-[#0284c7] text-white text-xs font-semibold hover:brightness-110 ml-auto"
            >
              Generate Infografis (16:9)
            </button>
          )}
        </div>

        {error && (
          <div className="px-3 py-2 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-xs">{error}</div>
        )}
        {notice && (
          <div className="px-3 py-2 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-xs">{notice}</div>
        )}
      </div>

      {/* 3. Result Table + Export */}
      {result && (
        <div className="panel p-3 flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs text-[#8b97a8] mr-1">Download:</span>
              <button type="button" onClick={exportCsv} className="h-7 px-2.5 rounded border border-[#2a3240] bg-[#141922] text-xs text-[#d7dee8] hover:bg-[#1f293b]">
                CSV
              </button>
              <button type="button" onClick={exportExcel} disabled={Boolean(exporting)} className="h-7 px-2.5 rounded border border-[#2a3240] bg-[#141922] text-xs text-[#d7dee8] hover:bg-[#1f293b]">
                Excel
              </button>
              <button type="button" onClick={exportWord} className="h-7 px-2.5 rounded border border-[#2a3240] bg-[#141922] text-xs text-[#d7dee8] hover:bg-[#1f293b]">
                Word
              </button>
              <button type="button" onClick={() => exportImage("pdf")} disabled={Boolean(exporting)} className="h-7 px-2.5 rounded border border-[#2a3240] bg-[#141922] text-xs text-[#d7dee8] hover:bg-[#1f293b]">
                PDF
              </button>
              <button type="button" onClick={() => exportImage("jpg")} disabled={Boolean(exporting)} className="h-7 px-2.5 rounded border border-[#2a3240] bg-[#141922] text-xs text-[#d7dee8] hover:bg-[#1f293b]">
                JPG
              </button>
              <button type="button" onClick={() => exportImage("png")} disabled={Boolean(exporting)} className="h-7 px-2.5 rounded border border-[#2a3240] bg-[#141922] text-xs text-[#d7dee8] hover:bg-[#1f293b]">
                PNG
              </button>
            </div>
            <div className="flex items-center gap-3 text-xs text-[#94a3b8]">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={hideEmpty} onChange={(e) => setHideEmpty(e.target.checked)} />
                <span>Sembunyikan baris kosong</span>
              </label>
              <span className="font-mono text-[11px]">({result.latency_ms} ms)</span>
            </div>
          </div>

          <div className="overflow-x-auto bg-white rounded border border-[#B7C3D6]">
            <table ref={tableRef} className="w-full text-[11px] text-center border-collapse text-[#1F2937]">
              <thead>
                <tr>
                  <th
                    colSpan={result.data_type === "traffic" ? result.locations.length + 4 : result.locations.length * 2 + 4}
                    className="bg-[#203864] text-white font-bold text-[14px] py-2 px-3"
                  >
                    {result.name.toUpperCase()} — {result.wilayah_label.toUpperCase()}
                    {result.jenis_kendaraan ? ` (${result.jenis_kendaraan})` : ""}
                  </th>
                </tr>
                <tr>
                  <th
                    colSpan={result.data_type === "traffic" ? result.locations.length + 4 : result.locations.length * 2 + 4}
                    className="bg-[#2F5597] text-white font-bold text-[11px] py-1 px-3"
                  >
                    PERIODE: {fmtDateId(result.start_date)} S/D {fmtDateId(result.end_date)} ({result.granularity === "hourly" ? "PER-JAM" : "TOTAL HARIAN"})
                  </th>
                </tr>
                {result.data_type === "traffic" ? (
                  <tr>
                    <th className="sticky left-0 z-20 bg-[#203864] text-white font-bold px-2.5 py-2 border border-[#8FA4C4] whitespace-nowrap shadow-[2px_0_4px_-1px_rgba(0,0,0,0.22)] min-w-[116px]">
                      {result.granularity === "hourly" ? "Waktu" : "Tanggal"}
                    </th>
                    {result.locations.map((loc, idx) => (
                      <th
                        key={loc.key}
                        style={{ backgroundColor: idx % 2 === 0 ? "#2F5597" : "#1F7A8C" }}
                        className="text-white font-bold px-2 py-1.5 border border-[#8FA4C4] leading-tight min-w-[96px]"
                      >
                        {loc.label}
                      </th>
                    ))}
                    <th className="bg-[#2D7E32] text-white font-bold px-2 py-1.5 border border-[#8FA4C4] whitespace-nowrap">MASUK</th>
                    <th className="bg-[#C65A11] text-white font-bold px-2 py-1.5 border border-[#8FA4C4] whitespace-nowrap">KELUAR</th>
                    <th className="bg-[#203864] text-white font-bold px-2 py-1.5 border border-[#8FA4C4] whitespace-nowrap">TOTAL</th>
                  </tr>
                ) : (
                  <>
                    <tr>
                      <th
                        rowSpan={2}
                        className="sticky left-0 z-20 bg-[#203864] text-white font-bold px-2.5 py-2 border border-[#8FA4C4] whitespace-nowrap shadow-[2px_0_4px_-1px_rgba(0,0,0,0.22)] min-w-[116px]"
                      >
                        {result.granularity === "hourly" ? "Waktu" : "Tanggal"}
                      </th>
                      {result.locations.map((loc, idx) => (
                        <th
                          key={loc.key}
                          colSpan={2}
                          style={{ backgroundColor: idx % 2 === 0 ? "#2F5597" : "#1F7A8C" }}
                          className="text-white font-bold px-2 py-1.5 border border-[#8FA4C4] min-w-[100px]"
                        >
                          {loc.label}
                        </th>
                      ))}
                      <th rowSpan={2} className="bg-[#2D7E32] text-white font-bold px-2 py-1.5 border border-[#8FA4C4]">PRIA</th>
                      <th rowSpan={2} className="bg-[#C65A11] text-white font-bold px-2 py-1.5 border border-[#8FA4C4]">WANITA</th>
                      <th rowSpan={2} className="bg-[#203864] text-white font-bold px-2 py-1.5 border border-[#8FA4C4]">TOTAL</th>
                    </tr>
                    <tr>
                      {result.locations.map((loc) => (
                        <th key={`${loc.key}-sub`} colSpan={2} className="p-0 border border-[#8FA4C4]">
                          <div className="grid grid-cols-2">
                            <span className="bg-[#DCEAF7] text-[#203864] font-semibold px-1.5 py-1 border-r border-[#8FA4C4]">Pria</span>
                            <span className="bg-[#FCE5D7] text-[#7C3404] font-semibold px-1.5 py-1">Wanita</span>
                          </div>
                        </th>
                      ))}
                    </tr>
                  </>
                )}
              </thead>
              <tbody>
                {visibleRows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={result.data_type === "traffic" ? result.locations.length + 4 : result.locations.length * 2 + 4}
                      className="py-6 text-slate-500 bg-white"
                    >
                      Tidak ada data pada rentang tanggal yang dipilih.
                    </td>
                  </tr>
                ) : (
                  visibleRows.map((row) => (
                    <tr key={row.row_key} className="bg-white hover:bg-slate-50">
                      <td className="sticky left-0 z-10 px-2 py-1 border border-[#B7C3D6] font-semibold text-[#203864] whitespace-nowrap bg-[#EEF1F6] shadow-[2px_0_4px_-1px_rgba(32,56,100,0.14)]">
                        {row.row_label}
                      </td>
                      {result.data_type === "traffic" ? (
                        <>
                          {result.locations.map((loc) => (
                            <td key={loc.key} className="px-1.5 py-1 border border-[#B7C3D6] tabular-nums">
                              {fmtNum(row.values?.[loc.key] || 0)}
                            </td>
                          ))}
                          <td className="px-2 py-1 border border-[#B7C3D6] font-bold bg-[#E2F0D9] tabular-nums">{fmtNum(row.jumlah_masuk)}</td>
                          <td className="px-2 py-1 border border-[#B7C3D6] font-bold bg-[#FBE5D6] tabular-nums">{fmtNum(row.jumlah_keluar)}</td>
                          <td className="px-2 py-1 border border-[#B7C3D6] font-bold bg-[#EEF1F6] text-[#203864] tabular-nums">{fmtNum(row.total)}</td>
                        </>
                      ) : (
                        <>
                          {result.locations.map((loc) => {
                            const c = row.values?.[loc.key] || { pria: 0, wanita: 0 };
                            return (
                              <td key={loc.key} colSpan={2} className="p-0 border border-[#B7C3D6]">
                                <div className="grid grid-cols-2">
                                  <span className="px-1.5 py-1 border-r border-[#B7C3D6] tabular-nums">{fmtNum(c.pria)}</span>
                                  <span className="px-1.5 py-1 tabular-nums">{fmtNum(c.wanita)}</span>
                                </div>
                              </td>
                            );
                          })}
                          <td className="px-2 py-1 border border-[#B7C3D6] font-bold bg-[#E2F0D9] tabular-nums">{fmtNum(row.jumlah_pria)}</td>
                          <td className="px-2 py-1 border border-[#B7C3D6] font-bold bg-[#FBE5D6] tabular-nums">{fmtNum(row.jumlah_wanita)}</td>
                          <td className="px-2 py-1 border border-[#B7C3D6] font-bold bg-[#EEF1F6] text-[#203864] tabular-nums">{fmtNum(row.total)}</td>
                        </>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
              <tfoot>
                <tr className="font-bold text-white">
                  <td className="sticky left-0 z-20 px-2 py-1.5 border border-[#8FA4C4] bg-[#203864] whitespace-nowrap shadow-[2px_0_4px_-1px_rgba(0,0,0,0.22)]">
                    KESELURUHAN
                  </td>
                  {result.data_type === "traffic" ? (
                    <>
                      {result.locations.map((loc) => (
                        <td key={loc.key} className="px-1.5 py-1.5 border border-[#8FA4C4] bg-[#305599] tabular-nums">
                          {fmtNum(result.totals.by_location?.[loc.key] || 0)}
                        </td>
                      ))}
                      <td className="px-2 py-1.5 border border-[#8FA4C4] bg-[#2D7E32] tabular-nums">{fmtNum(result.totals.jumlah_masuk)}</td>
                      <td className="px-2 py-1.5 border border-[#8FA4C4] bg-[#C65A11] tabular-nums">{fmtNum(result.totals.jumlah_keluar)}</td>
                      <td className="px-2 py-1.5 border border-[#8FA4C4] bg-[#203864] tabular-nums">{fmtNum(result.totals.total)}</td>
                    </>
                  ) : (
                    <>
                      {result.locations.map((loc) => {
                        const c = result.totals.by_location?.[loc.key] || { pria: 0, wanita: 0 };
                        return (
                          <td key={loc.key} colSpan={2} className="px-1.5 py-1.5 border border-[#8FA4C4] bg-[#305599] tabular-nums">
                            {fmtNum(c.pria + c.wanita)}
                          </td>
                        );
                      })}
                      <td className="px-2 py-1.5 border border-[#8FA4C4] bg-[#2D7E32] tabular-nums">{fmtNum(result.totals.jumlah_pria)}</td>
                      <td className="px-2 py-1.5 border border-[#8FA4C4] bg-[#C65A11] tabular-nums">{fmtNum(result.totals.jumlah_wanita)}</td>
                      <td className="px-2 py-1.5 border border-[#8FA4C4] bg-[#203864] tabular-nums">{fmtNum(result.totals.total)}</td>
                    </>
                  )}
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {/* 4. Executive 16:9 Infographic Modal */}
      {showInfoModal && result && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5"
          onClick={() => setShowInfoModal(false)}
        >
          <div
            className="w-full max-w-6xl max-h-[92vh] rounded-xl border border-[#2b3e5e] bg-[#0e1523] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-[#22324d] flex items-center justify-between gap-2 flex-wrap">
              <div className="text-sm font-bold text-white">
                Infografis Custom Data (16:9) — {result.name}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadInfografis}
                  disabled={infoDownloading}
                  className="h-8 px-3.5 rounded bg-[#2563eb] text-white text-xs font-semibold hover:bg-[#3b82f6] disabled:opacity-50"
                >
                  {infoDownloading ? "Menyiapkan PNG..." : "Download PNG (16:9)"}
                </button>
                <button
                  type="button"
                  onClick={() => setShowInfoModal(false)}
                  className="h-8 px-3 rounded border border-[#334155] bg-[#1a2436] text-xs text-[#e2e8f0] hover:bg-[#25334a]"
                >
                  Tutup
                </button>
              </div>
            </div>

            <div className="p-4 overflow-auto flex-1 bg-[#0b1019]">
              <div
                ref={infoRef}
                className="mx-auto rounded-xl overflow-hidden shadow-2xl flex flex-col justify-between"
                style={{
                  width: 1120,
                  minHeight: 630,
                  background: "linear-gradient(180deg, #e4f0fd 0%, #d4e8fa 100%)",
                  fontFamily: "Arial, sans-serif",
                  color: "#0b2246",
                }}
              >
                {/* Header */}
                <div
                  className="px-7 py-4 flex items-center justify-between"
                  style={{ background: "linear-gradient(90deg, #07265c 0%, #0e4296 60%, #155bc4 100%)" }}
                >
                  <div>
                    <div className="text-[11px] font-bold tracking-widest text-[#bae6fd] uppercase">
                      LAPORAN EKSEKUTIF CUSTOM DATA MONITORING CCTV
                    </div>
                    <div className="text-[26px] font-extrabold text-[#facc15] leading-tight mt-0.5 uppercase">
                      {result.name}
                    </div>
                    <div className="text-[12px] font-bold text-white/95 mt-0.5">
                      DITKAMSEL KORLANTAS POLRI &nbsp;|&nbsp; {result.wilayah_label.toUpperCase()} &nbsp;|&nbsp; {fmtDateId(result.start_date)} – {fmtDateId(result.end_date)} ({result.granularity === "hourly" ? "PER-JAM" : "HARIAN"})
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="inline-block px-3 py-1 rounded-full bg-[#facc15] text-[#0b2246] font-extrabold text-xs uppercase">
                      {result.data_type === "traffic" ? "TRAFFIC COUNTING" : "PEOPLE COUNTING"}
                    </div>
                    <div className="text-[11px] text-white/80 mt-1">{result.locations.length} Titik CCTV Aktif</div>
                  </div>
                </div>

                {/* Body Grid */}
                <div className="p-4 grid grid-cols-12 gap-3 flex-1">
                  {/* KPI Summary */}
                  <div className="col-span-12 bg-white rounded-xl border-2 border-[#a5caee] p-3.5 grid grid-cols-4 gap-3">
                    <div className="rounded-lg bg-[#eff6ff] border border-[#bfdbfe] p-3 text-center">
                      <div className="text-[11px] font-bold text-[#1e40af] uppercase">
                        {result.data_type === "traffic" ? "Total Kendaraan" : "Total People Counting"}
                      </div>
                      <div className="text-[26px] font-extrabold text-[#0b2246] mt-1">{fmtNum(result.summary.total)}</div>
                    </div>
                    {result.data_type === "traffic" ? (
                      <>
                        <div className="rounded-lg bg-[#ecfdf5] border border-[#a7f3d0] p-3 text-center">
                          <div className="text-[11px] font-bold text-[#15803d] uppercase">Arus Masuk (IN)</div>
                          <div className="text-[24px] font-extrabold text-[#0b2246] mt-1">{fmtNum(result.summary.masuk)}</div>
                          <div className="text-[11px] font-bold text-[#15803d]">{result.summary.pct_masuk}%</div>
                        </div>
                        <div className="rounded-lg bg-[#fef2f2] border border-[#fecaca] p-3 text-center">
                          <div className="text-[11px] font-bold text-[#b91c1c] uppercase">Arus Keluar (OUT)</div>
                          <div className="text-[24px] font-extrabold text-[#0b2246] mt-1">{fmtNum(result.summary.keluar)}</div>
                          <div className="text-[11px] font-bold text-[#b91c1c]">{result.summary.pct_keluar}%</div>
                        </div>
                        <div className="rounded-lg bg-[#f8fafc] border border-[#cbd5e1] p-3 text-center">
                          <div className="text-[11px] font-bold text-[#334155] uppercase">Selisih (IN – OUT)</div>
                          <div className="text-[24px] font-extrabold text-[#0b2246] mt-1">
                            {result.summary.selisih >= 0 ? "+" : ""}
                            {fmtNum(result.summary.selisih)}
                          </div>
                          <div className={`text-[11px] font-bold ${result.summary.selisih >= 0 ? "text-[#15803d]" : "text-[#b91c1c]"}`}>
                            {result.summary.selisih >= 0 ? "Dominan IN" : "Dominan OUT"}
                          </div>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="rounded-lg bg-[#eff6ff] border border-[#bfdbfe] p-3 text-center">
                          <div className="text-[11px] font-bold text-[#1d4ed8] uppercase">Pria</div>
                          <div className="text-[24px] font-extrabold text-[#0b2246] mt-1">{fmtNum(result.summary.pria)}</div>
                          <div className="text-[11px] font-bold text-[#1d4ed8]">{result.summary.pct_pria}%</div>
                        </div>
                        <div className="rounded-lg bg-[#fdf2f8] border border-[#fbcfe8] p-3 text-center">
                          <div className="text-[11px] font-bold text-[#be185d] uppercase">Wanita</div>
                          <div className="text-[24px] font-extrabold text-[#0b2246] mt-1">{fmtNum(result.summary.wanita)}</div>
                          <div className="text-[11px] font-bold text-[#be185d]">{result.summary.pct_wanita}%</div>
                        </div>
                        <div className="rounded-lg bg-[#f8fafc] border border-[#cbd5e1] p-3 text-center">
                          <div className="text-[11px] font-bold text-[#334155] uppercase">Rata-Rata per {result.granularity === "hourly" ? "Jam" : "Hari"}</div>
                          <div className="text-[24px] font-extrabold text-[#0b2246] mt-1">
                            {fmtNum(Math.round(result.summary.total / Math.max(1, visibleRows.length)))}
                          </div>
                        </div>
                      </>
                    )}
                  </div>

                  {/* Trend Bar Chart */}
                  <div className="col-span-7 bg-white rounded-xl border-2 border-[#a5caee] p-3.5 flex flex-col">
                    <div className="px-3 py-1 rounded-full bg-[#0e4296] text-white text-xs font-bold inline-block self-start mb-3">
                      TREN VOLUME ({result.granularity === "hourly" ? "PER-JAM" : "PER-HARI"})
                    </div>
                    <div className="flex-1 flex items-end gap-1.5 pt-4 pb-1 px-1 min-h-[180px]">
                      {chartBars.map((b, i) => {
                        const hPct = Math.max(4, Math.round((b.val / maxBar) * 100));
                        const isMax = b.val === maxBar && b.val > 0;
                        return (
                          <div key={i} className="flex-1 flex flex-col items-center gap-1 h-full justify-end">
                            <div className="text-[9px] font-bold text-[#0b2246]">
                              {b.val >= 1000 ? `${(b.val / 1000).toFixed(1)}k` : b.val}
                            </div>
                            <div
                              className="w-full rounded-t"
                              style={{
                                height: `${hPct}%`,
                                background: isMax ? "#dc2626" : "linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)",
                              }}
                            />
                            <div className="text-[9px] font-semibold text-[#475569] truncate max-w-full">{b.label}</div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Right Column: Classification + Top 5 */}
                  <div className="col-span-5 flex flex-col gap-3">
                    {result.data_type === "traffic" && result.summary.classes && (
                      <div className="bg-white rounded-xl border-2 border-[#a5caee] p-3">
                        <div className="px-3 py-1 rounded-full bg-[#0e4296] text-white text-xs font-bold inline-block mb-2">
                          KLASIFIKASI KENDARAAN
                        </div>
                        <div className="flex flex-col gap-1.5 text-xs">
                          {[
                            ["Sepeda Motor", result.summary.classes.motor, result.summary.classes.pct_motor, "#0e4296"],
                            ["Mobil", result.summary.classes.mobil, result.summary.classes.pct_mobil, "#2563eb"],
                            ["Bus", result.summary.classes.bus, result.summary.classes.pct_bus, "#f97316"],
                            ["Truk", result.summary.classes.truk, result.summary.classes.pct_truk, "#7c3aed"],
                          ].map(([lbl, val, pct, col]) => (
                            <div key={lbl} className="flex items-center gap-2">
                              <span className="w-24 font-bold text-[#0b2246]">{lbl}</span>
                              <div className="flex-1 h-2.5 rounded-full bg-[#e2e8f0] overflow-hidden">
                                <div className="h-full rounded-full" style={{ width: `${Math.min(100, pct)}%`, background: col }} />
                              </div>
                              <span className="w-20 text-right font-extrabold tabular-nums">{fmtNum(val)}</span>
                              <span className="w-11 text-right font-bold text-[#1e40af]">{pct}%</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="bg-white rounded-xl border-2 border-[#a5caee] p-3 flex-1">
                      <div className="px-3 py-1 rounded-full bg-[#0e4296] text-white text-xs font-bold inline-block mb-2">
                        TOP 5 LOKASI VOLUME TERTINGGI
                      </div>
                      <div className="flex flex-col gap-1.5 text-xs">
                        {(result.summary.top_locations || []).map((loc, idx) => (
                          <div key={loc.key} className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-[#f1f7ff] border border-[#dbeafe]">
                            <span className="font-bold text-[#0b2246] truncate">
                              {idx + 1}. {loc.label}
                            </span>
                            <span className="font-extrabold text-[#1d4ed8] tabular-nums shrink-0">{fmtNum(loc.total)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Footer */}
                <div
                  className="py-2 text-center text-white font-extrabold text-xs tracking-wider"
                  style={{ background: "linear-gradient(90deg, #072052 0%, #0a2e6e 100%)" }}
                >
                  DITKAMSEL KORLANTAS POLRI &nbsp;-&nbsp; POLISI BERSAMA MASYARAKAT
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      <LoadingModal
        open={initLoading || queryLoading}
        title={initLoading ? "Memuat Konfigurasi Custom Data..." : `Memproses Custom Data (${name})...`}
        subtitle={
          initLoading
            ? "Mengambil daftar source wilayah, CCTV, dan preset tersimpan..."
            : `Mengambil data ${dataType === "traffic" ? "Traffic" : "People Counting"} (${granularity === "hourly" ? "Per-Jam" : "Harian"}) periode ${startDate} s/d ${endDate}...`
        }
      />
    </div>
  );
}
