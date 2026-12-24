import { useEffect, useRef, useState } from "react";
import html2canvas from "html2canvas";
import { jsPDF } from "jspdf";
import ExcelJS from "exceljs";
import { getLapharTraffic } from "../services/api.js";

const OPERASI_MULAI = "2026-12-21";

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

function hariKe(iso) {
  if (!iso) return null;
  const [y, m, d] = iso.split("-").map(Number);
  const [sy, sm, sd] = OPERASI_MULAI.split("-").map(Number);
  const diff = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(sy, sm - 1, sd)) / 86400000) + 1;
  return diff >= 1 ? diff : null;
}

function reportTitle(iso, jenisKendaraan) {
  const year = (iso || "").slice(0, 4) || "2026";
  const day = hariKe(iso);
  const base = `HASIL COUNTING TRAFFIC CCTV SMART PROVINCE BATAS PROVINSI DIY-JAWA TENGAH OPERASI LILIN PROGO ${year}`;
  const withDay = day ? `${base} HARI KE: ${day}` : base;
  return jenisKendaraan ? `${withDay} (${jenisKendaraan})` : withDay;
}

function fmtNum(n) {
  return new Intl.NumberFormat("id-ID").format(n || 0);
}

function fmtComma(n) {
  return new Intl.NumberFormat("en-US").format(n || 0);
}

function lastCompletedHour(dateIso, now = new Date()) {
  const today = todayLocalIso();
  if (!dateIso || dateIso < today) return 23;
  if (dateIso > today) return -1;
  return now.getHours() - 1;
}

function zeroHourRow(row, locations) {
  const values = {};
  for (const loc of locations) values[loc.key] = { masuk: 0, keluar: 0 };
  return {
    ...row,
    values,
    jumlah_masuk: 0,
    jumlah_keluar: 0,
  };
}

function applyHourCutoff(data, cutoffHour) {
  const rows = (data.rows || []).map((row) => (row.hour <= cutoffHour ? row : zeroHourRow(row, data.locations)));
  const byLocation = {};
  let jumlahMasuk = 0;
  let jumlahKeluar = 0;
  for (const loc of data.locations) byLocation[loc.key] = { masuk: 0, keluar: 0 };
  for (const row of rows) {
    jumlahMasuk += row.jumlah_masuk;
    jumlahKeluar += row.jumlah_keluar;
    for (const loc of data.locations) {
      byLocation[loc.key].masuk += row.values[loc.key]?.masuk ?? 0;
      byLocation[loc.key].keluar += row.values[loc.key]?.keluar ?? 0;
    }
  }
  return {
    rows,
    totals: {
      by_location: byLocation,
      jumlah_masuk: jumlahMasuk,
      jumlah_keluar: jumlahKeluar,
    },
  };
}

const THEME = {
  title: "#203864",
  date: "#2F5597",
  jamHead: "#203864",
  locHeadBlue: "#2F5597",
  locHeadTeal: "#1F7A8C",
  masukHead: "#DCEAF7",
  masukHeadText: "#203864",
  keluarHead: "#FCE5D7",
  keluarHeadText: "#7C3404",
  jumlahMasuk: "#2D7E32",
  jumlahKeluar: "#C65A11",
  sidebar: "#EEF1F6",
  sidebarText: "#203864",
  footerJam: "#203864",
  footerTotal: "#305599",
  zero: "#FF0000",
  zeroText: "#FFFFFF",
  borderHead: "#8FA4C4",
  borderBody: "#B7C3D6",
  bodyText: "#1F2937",
};

function hexToRgb(hex) {
  const h = hex.replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function mixHex(from, to, t) {
  const a = hexToRgb(from);
  const b = hexToRgb(to);
  const p = Math.max(0, Math.min(1, t));
  const rgb = a.map((v, i) => Math.round(v + (b[i] - v) * p));
  return `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

function valueStyle() {
  return { backgroundColor: "#FFFFFF", color: THEME.bodyText };
}

function excelColLetter(n) {
  let s = "";
  let num = n;
  while (num > 0) {
    const rem = (num - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    num = Math.floor((num - 1) / 26);
  }
  return s;
}

function jumlahStyle(value, max, kind, pending = false) {
  const scales = {
    masuk: ["#E2F0D9", "#D5E8CC"],
    keluar: ["#FBE5D6", "#F7D9C4"],
  };
  const [from, to] = scales[kind];
  if (Number(value) === 0) return { backgroundColor: from, color: THEME.bodyText };
  const t = max > 0 ? Math.max(0, Math.min(1, Number(value) / max)) : 0;
  return { backgroundColor: mixHex(from, to, t), color: THEME.bodyText };
}

function jumlahMaxima(rows, cutoffHour) {
  let masuk = 0;
  let keluar = 0;
  for (const row of rows) {
    if (row.hour > cutoffHour) continue;
    masuk = Math.max(masuk, row.jumlah_masuk || 0);
    keluar = Math.max(keluar, row.jumlah_keluar || 0);
  }
  return { masuk, keluar };
}

function locHeadColor(idx) {
  return idx % 2 === 0 ? THEME.locHeadBlue : THEME.locHeadTeal;
}

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function buildMatrix(data, rows) {
  const header1 = ["Jam"];
  const header2 = [""];
  for (const loc of data.locations) {
    header1.push(loc.label, "");
    header2.push("Masuk", "Keluar");
  }
  header1.push("JUMLAH MASUK", "JUMLAH KELUAR");
  header2.push("", "");
  const body = rows.map((r) => [
    r.jam,
    ...data.locations.flatMap((loc) => [r.values[loc.key]?.masuk ?? 0, r.values[loc.key]?.keluar ?? 0]),
    r.jumlah_masuk,
    r.jumlah_keluar,
  ]);
  const total = [
    "KESELURUHAN",
    ...data.locations.flatMap((loc) => [
      data.totals.by_location[loc.key]?.masuk ?? 0,
      data.totals.by_location[loc.key]?.keluar ?? 0,
    ]),
    data.totals.jumlah_masuk,
    data.totals.jumlah_keluar,
  ];
  return { header1, header2, body, total };
}

/** Sub-menu "Laphar Traffic" — laporan counting batas provinsi, tampilan mengikuti lembar Operasi Lilin. */
export default function LapharTrafficPanel() {
  const [date, setDate] = useState(todayLocalIso);
  const [jenisKendaraan, setJenisKendaraan] = useState("");
  const [hideEmptyHours, setHideEmptyHours] = useState(false);
  const [showCctvList, setShowCctvList] = useState(false);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState("");
  const [clock, setClock] = useState(() => Date.now());
  const tableRef = useRef(null);

  async function load(targetDate = date, targetJenis = jenisKendaraan) {
    setLoading(true);
    setError("");
    try {
      const res = await getLapharTraffic({
        date: targetDate,
        jenisKendaraan: targetJenis || undefined,
      });
      setData(res);
    } catch (err) {
      setError(err.message || "Gagal memuat data Laphar Traffic");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load(date, jenisKendaraan);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, jenisKendaraan]);

  useEffect(() => {
    const id = setInterval(() => setClock(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);

  const cutoffHour = lastCompletedHour(date, new Date(clock));
  const display = data ? applyHourCutoff(data, cutoffHour) : null;
  const allRows = display?.rows || [];
  const displayTotals = display?.totals || data?.totals;
  const visibleRows = hideEmptyHours
    ? allRows.filter((r) => r.jumlah_masuk > 0 || r.jumlah_keluar > 0)
    : allRows;
  const jumlahMax = jumlahMaxima(allRows, cutoffHour);

  function fileBase() {
    return `laphar-traffic-${data.date}`;
  }

  function handleExportCsv() {
    if (!data) return;
    const { header1, header2, body, total } = buildMatrix({ ...data, totals: displayTotals }, visibleRows);
    const escape = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const totalCsv = total.map((value, idx) => (idx === 0 ? value : fmtComma(value)));
    const csv = [header1, header2, ...body, totalCsv].map((row) => row.map(escape).join(",")).join("\r\n");
    downloadBlob(`${fileBase()}.csv`, new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" }));
  }

  async function handleExportExcel() {
    if (!data || !displayTotals) return;
    const { header1, header2, body, total } = buildMatrix(
      { ...data, totals: displayTotals },
      visibleRows
    );
    const title = reportTitle(data.date, jenisKendaraan);
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet("Laphar Traffic per-jam");
    const colCount = header1.length;
    const paint = (cell, fill, font = "FFFFFF", bold = true, border = THEME.borderHead, size = 11) => {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: `FF${fill.replace("#", "").toUpperCase()}` } };
      cell.font = { bold, color: { argb: `FF${font.replace("#", "").toUpperCase()}` }, name: "Calibri", size };
      cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
      const borderArgb = `FF${border.replace("#", "").toUpperCase()}`;
      cell.border = {
        top: { style: "thin", color: { argb: borderArgb } },
        left: { style: "thin", color: { argb: borderArgb } },
        bottom: { style: "thin", color: { argb: borderArgb } },
        right: { style: "thin", color: { argb: borderArgb } },
      };
    };
    const paintValue = (cell, value, pending, bold = false) => {
      const style = valueStyle(value, pending);
      paint(cell, style.backgroundColor, style.color, bold, THEME.borderBody, 11);
      cell.numFmt = "#,##0";
    };
    const paintJumlah = (cell, value, max, kind, pending) => {
      const style = jumlahStyle(value, max, kind, pending);
      paint(cell, style.backgroundColor, style.color, true, THEME.borderBody, 11);
      cell.numFmt = "#,##0";
    };

    sheet.mergeCells(1, 1, 1, colCount);
    sheet.getCell(1, 1).value = title;
    paint(sheet.getCell(1, 1), THEME.title, "FFFFFF", true, THEME.borderHead, 15);
    sheet.getRow(1).height = 34;

    sheet.mergeCells(2, 1, 2, colCount);
    sheet.getCell(2, 1).value = `TANGGAL: ${formatDateIndonesian(data.date)}`;
    paint(sheet.getCell(2, 1), THEME.date, "FFFFFF", true, THEME.borderHead, 11);
    sheet.getRow(2).height = 24;

    sheet.mergeCells(3, 1, 4, 1);
    sheet.getCell(3, 1).value = "Jam";
    paint(sheet.getCell(3, 1), THEME.jamHead, "FFFFFF", true, THEME.borderHead, 11);
    paint(sheet.getCell(4, 1), THEME.jamHead, "FFFFFF", true, THEME.borderHead, 11);
    data.locations.forEach((loc, idx) => {
      const c = 2 + idx * 2;
      sheet.mergeCells(3, c, 3, c + 1);
      sheet.getCell(3, c).value = loc.label;
      paint(sheet.getCell(3, c), locHeadColor(idx), "FFFFFF", true, THEME.borderHead, 11);
      paint(sheet.getCell(3, c + 1), locHeadColor(idx), "FFFFFF", true, THEME.borderHead, 11);
      sheet.getCell(4, c).value = "Masuk";
      sheet.getCell(4, c + 1).value = "Keluar";
      paint(sheet.getCell(4, c), THEME.masukHead, THEME.masukHeadText, true, THEME.borderHead, 11);
      paint(sheet.getCell(4, c + 1), THEME.keluarHead, THEME.keluarHeadText, true, THEME.borderHead, 11);
    });
    sheet.mergeCells(3, colCount - 1, 4, colCount - 1);
    sheet.mergeCells(3, colCount, 4, colCount);
    sheet.getCell(3, colCount - 1).value = "JUMLAH MASUK";
    sheet.getCell(3, colCount).value = "JUMLAH KELUAR";
    paint(sheet.getCell(3, colCount - 1), THEME.jumlahMasuk, "FFFFFF", true, THEME.borderHead, 11);
    paint(sheet.getCell(4, colCount - 1), THEME.jumlahMasuk, "FFFFFF", true, THEME.borderHead, 11);
    paint(sheet.getCell(3, colCount), THEME.jumlahKeluar, "FFFFFF", true, THEME.borderHead, 11);
    paint(sheet.getCell(4, colCount), THEME.jumlahKeluar, "FFFFFF", true, THEME.borderHead, 11);
    sheet.getRow(3).height = 42;
    sheet.getRow(4).height = 24;

    const firstDataRow = 5;
    const lastDataRow = 4 + body.length;

    body.forEach((row, rowIdx) => {
      const rNum = firstDataRow + rowIdx;
      const excelRow = sheet.getRow(rNum);
      excelRow.height = 22;
      const pending = (visibleRows[rowIdx]?.hour ?? 0) > cutoffHour;
      const masukRefs = data.locations.map((_, idx) => `${excelColLetter(2 + idx * 2)}${rNum}`).join(",");
      const keluarRefs = data.locations.map((_, idx) => `${excelColLetter(3 + idx * 2)}${rNum}`).join(",");

      row.forEach((value, colIdx) => {
        const cell = excelRow.getCell(colIdx + 1);
        if (colIdx === 0) {
          cell.value = value;
          paint(cell, THEME.sidebar, THEME.sidebarText, true, THEME.borderBody, 11);
          return;
        }
        if (colIdx === colCount - 2) {
          cell.value = masukRefs
            ? { formula: `SUM(${masukRefs})`, result: Number(value) || 0 }
            : Number(value) || 0;
          paintJumlah(cell, value, jumlahMax.masuk, "masuk", pending);
          return;
        }
        if (colIdx === colCount - 1) {
          cell.value = keluarRefs
            ? { formula: `SUM(${keluarRefs})`, result: Number(value) || 0 }
            : Number(value) || 0;
          paintJumlah(cell, value, jumlahMax.keluar, "keluar", pending);
          return;
        }
        cell.value = Number(value) || 0;
        paintValue(cell, value, pending);
      });
    });

    const totalRow = sheet.getRow(firstDataRow + body.length);
    totalRow.height = 26;
    total.forEach((value, colIdx) => {
      const cell = totalRow.getCell(colIdx + 1);
      if (colIdx === 0) {
        cell.value = value;
        paint(cell, THEME.footerJam, "FFFFFF", true, THEME.borderHead, 11);
        return;
      }
      const colLetter = excelColLetter(colIdx + 1);
      cell.value =
        body.length > 0
          ? { formula: `SUM(${colLetter}${firstDataRow}:${colLetter}${lastDataRow})`, result: Number(value) || 0 }
          : 0;
      if (colIdx === colCount - 2) paint(cell, THEME.jumlahMasuk, "FFFFFF", true, THEME.borderHead, 11);
      else if (colIdx === colCount - 1) paint(cell, THEME.jumlahKeluar, "FFFFFF", true, THEME.borderHead, 11);
      else paint(cell, THEME.footerTotal, "FFFFFF", true, THEME.borderHead, 11);
      cell.numFmt = "#,##0";
    });

    sheet.columns.forEach((col, idx) => {
      if (idx === 0) col.width = 18;
      else if (idx >= colCount - 2) col.width = 15;
      else col.width = 13;
    });
    const buffer = await book.xlsx.writeBuffer();
    downloadBlob(
      `${fileBase()}.xlsx`,
      new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
    );
  }

  function tableHtml() {
    const node = tableRef.current;
    if (!node) return "";
    const clone = node.cloneNode(true);
    const sourceNodes = [node, ...node.querySelectorAll("*")];
    const cloneNodes = [clone, ...clone.querySelectorAll("*")];
    sourceNodes.forEach((el, idx) => {
      const cs = getComputedStyle(el);
      const target = cloneNodes[idx];
      target.setAttribute(
        "style",
        [
          `background:${cs.backgroundColor}`,
          `color:${cs.color}`,
          `font-size:${cs.fontSize}`,
          `font-weight:${cs.fontWeight}`,
          `text-align:${cs.textAlign}`,
          `border:1px solid ${cs.borderTopColor}`,
          `padding:${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}`,
          "border-collapse:collapse",
        ].join(";")
      );
    });
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${reportTitle(
      data.date,
      jenisKendaraan
    )}</title></head><body>${clone.outerHTML}</body></html>`;
  }

  function handleExportWord() {
    if (!data || !tableRef.current) return;
    const html = tableHtml();
    downloadBlob(`${fileBase()}.doc`, new Blob(["\uFEFF" + html], { type: "application/msword" }));
  }

  async function captureTable() {
    if (!tableRef.current) throw new Error("Tabel belum siap diunduh");
    return html2canvas(tableRef.current, {
      backgroundColor: "#ffffff",
      scale: 2,
      useCORS: true,
    });
  }

  async function handleExportImage(kind) {
    if (!data) return;
    setExporting(kind);
    setError("");
    try {
      const canvas = await captureTable();
      const mime = kind === "jpg" ? "image/jpeg" : "image/png";
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, mime, 0.95));
      if (!blob) throw new Error("Gagal membuat gambar");
      downloadBlob(`${fileBase()}.${kind}`, blob);
    } catch (err) {
      setError(err.message || "Gagal mengunduh gambar");
    } finally {
      setExporting("");
    }
  }

  async function handleExportPdf() {
    if (!data) return;
    setExporting("pdf");
    setError("");
    try {
      const canvas = await captureTable();
      const img = canvas.toDataURL("image/jpeg", 0.95);
      const pdf = new jsPDF({ orientation: "landscape", unit: "mm", format: "a3" });
      const pageW = pdf.internal.pageSize.getWidth();
      const pageH = pdf.internal.pageSize.getHeight();
      const margin = 6;
      const maxW = pageW - margin * 2;
      const maxH = pageH - margin * 2;
      const ratio = Math.min(maxW / canvas.width, maxH / canvas.height);
      const w = canvas.width * ratio;
      const h = canvas.height * ratio;
      pdf.addImage(img, "JPEG", (pageW - w) / 2, margin, w, h);
      pdf.save(`${fileBase()}.pdf`);
    } catch (err) {
      setError(err.message || "Gagal mengunduh PDF");
    } finally {
      setExporting("");
    }
  }

  const exportDisabled = !data || loading || Boolean(exporting);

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
              SUMBER : <span className="font-mono text-[#c5d0dc]">DB DIY</span> ({data.latency_ms} ms)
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
            onClick={() => load(date, jenisKendaraan)}
            disabled={loading}
            className="h-8 px-3 rounded bg-[#2f6fed] text-xs font-semibold text-white hover:bg-[#3d7eff] disabled:opacity-50"
          >
            {loading ? "Memuat..." : "Refresh"}
          </button>
        </div>
      </div>

      <div className="panel p-2 flex items-center gap-1.5 flex-wrap">
        <span className="text-[11px] text-[#8b97a8] mr-1">Download</span>
        {[
          ["csv", "CSV", handleExportCsv],
          ["xlsx", "Excel", handleExportExcel],
          ["doc", "Word", handleExportWord],
          ["pdf", "PDF", handleExportPdf],
          ["jpg", "JPG", () => handleExportImage("jpg")],
          ["png", "PNG", () => handleExportImage("png")],
        ].map(([key, label, action]) => (
          <button
            key={key}
            type="button"
            onClick={action}
            disabled={exportDisabled}
            className="h-8 px-3 rounded border border-[#2a3240] bg-[#1a2333] text-xs text-[#d7dee8] hover:bg-[#243044] disabled:opacity-50"
          >
            {exporting === key || (exporting === "jpg" && key === "jpg") || (exporting === "png" && key === "png")
              ? "Menyiapkan..."
              : label}
          </button>
        ))}
      </div>

      {error && (
        <div className="panel p-3 border-red-500/40 bg-red-500/10 text-xs text-red-300">{error}</div>
      )}

      <div className="panel p-2 overflow-hidden">
        {loading && !data ? (
          <div className="p-6 text-center text-xs text-[#8b97a8]">Memuat data Laphar Traffic dari SM Jogja...</div>
        ) : data ? (
          <div className="overflow-x-auto rounded border border-[#203864]">
            <table
              ref={tableRef}
              className="w-full border-collapse text-center text-[11px] bg-white text-slate-900"
            >
              <thead>
                <tr>
                  <th
                    colSpan={data.locations.length * 2 + 3}
                    className="bg-[#203864] text-white font-bold text-[15px] tracking-wide py-2 px-3"
                  >
                    {reportTitle(data.date, jenisKendaraan)}
                  </th>
                </tr>
                <tr>
                  <th
                    colSpan={data.locations.length * 2 + 3}
                    className="bg-[#2F5597] text-white font-bold text-[11px] py-1 px-3"
                  >
                    TANGGAL: {formatDateIndonesian(data.date)}
                  </th>
                </tr>
                <tr>
                  <th
                    rowSpan={2}
                    className="bg-[#203864] text-white font-bold px-2.5 py-2 border border-[#8FA4C4] whitespace-nowrap"
                  >
                    Jam
                  </th>
                  {data.locations.map((loc, idx) => (
                    <th
                      key={loc.key}
                      colSpan={2}
                      style={{ backgroundColor: locHeadColor(idx) }}
                      className="text-white font-bold px-2 py-1.5 border border-[#8FA4C4] leading-tight min-w-[108px]"
                    >
                      {loc.label}
                    </th>
                  ))}
                  <th
                    rowSpan={2}
                    className="bg-[#2D7E32] text-white font-bold px-2 py-1.5 border border-[#8FA4C4] whitespace-nowrap"
                  >
                    JUMLAH
                    <br />
                    MASUK
                  </th>
                  <th
                    rowSpan={2}
                    className="bg-[#C65A11] text-white font-bold px-2 py-1.5 border border-[#8FA4C4] whitespace-nowrap"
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
                      className="py-6 text-slate-500 text-[11px] bg-white"
                    >
                      Belum ada data counting pada tanggal ini.
                    </td>
                  </tr>
                ) : (
                  visibleRows.map((row) => {
                    const pending = row.hour > cutoffHour;
                    return (
                    <tr key={row.hour} className="bg-white">
                      <td className="px-2 py-0.5 border border-[#B7C3D6] font-semibold text-[#203864] whitespace-nowrap bg-[#EEF1F6]">
                        {row.jam}
                      </td>
                      {data.locations.map((loc) => {
                        const cell = row.values[loc.key] || { masuk: 0, keluar: 0 };
                        return <LocCells key={loc.key} masuk={cell.masuk} keluar={cell.keluar} pending={pending} />;
                      })}
                      <td
                        style={jumlahStyle(row.jumlah_masuk, jumlahMax.masuk, "masuk", pending)}
                        className="px-2 py-0.5 border border-[#B7C3D6] font-bold tabular-nums"
                      >
                        {fmtNum(row.jumlah_masuk)}
                      </td>
                      <td
                        style={jumlahStyle(row.jumlah_keluar, jumlahMax.keluar, "keluar", pending)}
                        className="px-2 py-0.5 border border-[#B7C3D6] font-bold tabular-nums"
                      >
                        {fmtNum(row.jumlah_keluar)}
                      </td>
                    </tr>
                    );
                  })
                )}
              </tbody>
              <tfoot>
                <tr className="font-bold text-white">
                  <td className="px-2 py-1.5 border border-[#8FA4C4] bg-[#203864] whitespace-nowrap">KESELURUHAN</td>
                  {data.locations.map((loc) => {
                    const tot = displayTotals.by_location[loc.key] || { masuk: 0, keluar: 0 };
                    return <LocCells key={loc.key} masuk={tot.masuk} keluar={tot.keluar} isTotal />;
                  })}
                  <td className="px-2 py-1.5 border border-[#8FA4C4] bg-[#2D7E32] tabular-nums">
                    {fmtComma(displayTotals.jumlah_masuk)}
                  </td>
                  <td className="px-2 py-1.5 border border-[#8FA4C4] bg-[#C65A11] tabular-nums">
                    {fmtComma(displayTotals.jumlah_keluar)}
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
                  const tot = displayTotals.by_location[loc.key] || { masuk: 0, keluar: 0 };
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
        className="bg-[#DCEAF7] text-[#203864] font-semibold px-2 py-1 border border-[#8FA4C4] text-[11px]"
      >
        Masuk
      </th>
      <th
        title={`Keluar: ${loc.out_nama}`}
        className="bg-[#FCE5D7] text-[#7C3404] font-semibold px-2 py-1 border border-[#8FA4C4] text-[11px]"
      >
        Keluar
      </th>
    </>
  );
}

function LocCells({ masuk, keluar, isTotal = false, pending = false }) {
  if (isTotal) {
    return (
      <>
        <td className="px-1.5 py-1.5 border border-[#8FA4C4] bg-[#305599] text-white tabular-nums">{fmtComma(masuk)}</td>
        <td className="px-1.5 py-1.5 border border-[#8FA4C4] bg-[#305599] text-white tabular-nums">{fmtComma(keluar)}</td>
      </>
    );
  }
  return (
    <>
      <td
        style={valueStyle(masuk, pending)}
        className="px-1.5 py-0.5 border border-[#B7C3D6] tabular-nums"
      >
        {fmtNum(masuk)}
      </td>
      <td
        style={valueStyle(keluar, pending)}
        className="px-1.5 py-0.5 border border-[#B7C3D6] tabular-nums"
      >
        {fmtNum(keluar)}
      </td>
    </>
  );
}
