import { useEffect, useRef, useState } from "react";
import html2canvas from "html2canvas";
import { jsPDF } from "jspdf";
import ExcelJS from "exceljs";
import LoadingModal from "./LoadingModal.jsx";
import {
  generateHistoryNataruRegionInfografis,
  getHistoryNataruRegion,
  getHistoryNataruRegionApi,
  getHistoryNataruRegionPeople,
} from "../services/api.js";

const DEFAULT_PERIODS = [
  { key: "2023-2024", label: "OPERASI LILIN 2023", start_date: "2023-12-22", end_date: "2024-01-04" },
  { key: "2024-2025", label: "OPERASI LILIN 2024", start_date: "2024-12-28", end_date: "2025-01-09" },
  { key: "2025-2026", label: "OPERASI LILIN 2025", start_date: "2025-12-20", end_date: "2026-01-02" },
  { key: "2026-2027", label: "OPERASI LILIN 2026", start_date: "2026-12-23", end_date: "2027-01-03" },
];

const REGION_META = {
  "sc-bali": {
    slug: "bali",
    shortName: "Bali",
    titleUpper: "SMART PROVINCE BALI",
    modalSubtitle: "SMART PROVINCE BALI",
    trafficUpper: "SMART PROVINCE BALI PERBATASAN PROVINSI & WILAYAH",
    btnLabel: "Generate Infografis Prediksi & Proyeksi Bali (2023–2026)",
    peopleNihil: false,
  },
  "sc-medan": {
    slug: "medan",
    shortName: "Medan",
    titleUpper: "SMART CITY MEDAN",
    modalSubtitle: "SMART CITY MEDAN / Sumatera Utara",
    trafficUpper: "SMART CITY MEDAN BATAS KOTA SUMATERA UTARA",
    btnLabel: "Generate Infografis Prediksi & Proyeksi Medan (2023–2026)",
    peopleNihil: true,
  },
  "sc-solo": {
    slug: "solo",
    shortName: "Solo",
    titleUpper: "SMART CITY SOLO",
    modalSubtitle: "SMART CITY SOLO / Jawa Tengah",
    trafficUpper: "SMART CITY SOLO BATAS KOTA JAWA TENGAH",
    btnLabel: "Generate Infografis Prediksi & Proyeksi Solo (2023–2026)",
    peopleNihil: false,
  },
};

function formatDateIndonesian(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d)
    .toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" })
    .toUpperCase();
}

function formatDateShort(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function reportTitle(periodeLabel, jenisKendaraan, meta) {
  const base = `HASIL COUNTING TRAFFIC CCTV ${meta?.trafficUpper || "SMART CITY"} HISTORY ${periodeLabel || "OPS LILIN"}`;
  return jenisKendaraan ? `${base} (${jenisKendaraan})` : base;
}

function peopleReportTitle(periodeLabel, meta) {
  return `HASIL COUNTING PEOPLE CCTV ${meta?.titleUpper || "SMART CITY"} HISTORY ${periodeLabel || "OPS LILIN"}`;
}

function fmtNum(n) {
  return new Intl.NumberFormat("id-ID").format(n || 0);
}

function fmtComma(n) {
  return new Intl.NumberFormat("en-US").format(n || 0);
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

function jumlahStyle(value, max, kind) {
  const scales = {
    masuk: ["#E2F0D9", "#D5E8CC"],
    keluar: ["#FBE5D6", "#F7D9C4"],
  };
  const [from, to] = scales[kind];
  if (Number(value) === 0) return { backgroundColor: from, color: THEME.bodyText };
  const t = max > 0 ? Math.max(0, Math.min(1, Number(value) / max)) : 0;
  return { backgroundColor: mixHex(from, to, t), color: THEME.bodyText };
}

function jumlahMaxima(rows) {
  let masuk = 0;
  let keluar = 0;
  for (const row of rows) {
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
  const header1 = ["Tanggal"];
  const header2 = [""];
  for (const loc of data.locations) {
    header1.push(loc.label, "");
    header2.push("Masuk", "Keluar");
  }
  header1.push("JUMLAH MASUK", "JUMLAH KELUAR");
  header2.push("", "");
  const body = rows.map((r) => [
    formatDateShort(r.date),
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

/** Sub-menu "History Nataru {meta.shortName}" — rekap harian 20 Des s/d 10 Jan per tahun, tampilan sama dengan Laphar Traffic. */
export default function HistoryNataruRegionPanel({ wilayah = "sc-bali", isAdmin = false }) {
  const meta = REGION_META[wilayah] || REGION_META["sc-bali"];
  const [periode, setPeriode] = useState("2026-2027");
  const [jenisKendaraan, setJenisKendaraan] = useState("");
  const [hideEmptyDays, setHideEmptyDays] = useState(false);
  const [showCctvList, setShowCctvList] = useState(false);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState("");
  const tableRef = useRef(null);

  // Counting People state
  const [peopleData, setPeopleData] = useState(null);
  const [peopleLoading, setPeopleLoading] = useState(true);
  const [peopleError, setPeopleError] = useState("");
  const [peopleExporting, setPeopleExporting] = useState("");
  const [showPeopleCctvList, setShowPeopleCctvList] = useState(false);
  const peopleTableRef = useRef(null);

  // API panel state
  const [showApiPanel, setShowApiPanel] = useState(false);
  const [apiPeriode, setApiPeriode] = useState("all");
  const [apiData, setApiData] = useState(null);
  const [apiLoading, setApiLoading] = useState(false);
  const [apiError, setApiError] = useState("");
  const [apiCopied, setApiCopied] = useState("");

  // Infografis Prediksi & Proyeksi {meta.shortName} (2023–2026) state
  const [infoLoading, setInfoLoading] = useState(false);
  const [infoError, setInfoError] = useState("");
  const [infoResult, setInfoResult] = useState(null);
  const [showInfoModal, setShowInfoModal] = useState(false);

  async function handleGenerateInfografis() {
    setInfoLoading(true);
    setInfoError("");
    try {
      const res = await generateHistoryNataruRegionInfografis({ wilayah });
      setInfoResult(res);
      setShowInfoModal(true);
    } catch (err) {
      setInfoError(err.message || `Gagal membuat Infografis Prediksi & Proyeksi ${meta.shortName}`);
    } finally {
      setInfoLoading(false);
    }
  }

  function handleDownloadInfografis() {
    if (!infoResult?.image_data_url) return;
    const a = document.createElement("a");
    a.href = infoResult.image_data_url;
    a.download = infoResult.filename || `infografis_prediksi_proyeksi_ops_lilin_${meta.slug}_2026.png`;
    a.click();
  }

  async function loadApiPreview(targetPeriode = apiPeriode) {
    setApiLoading(true);
    setApiError("");
    try {
      const res = await getHistoryNataruRegionApi({ wilayah, periode: targetPeriode });
      setApiData(res);
    } catch (err) {
      setApiError(err.message || `Gagal memuat API History Ops Lilin ${meta.shortName}`);
    } finally {
      setApiLoading(false);
    }
  }

  useEffect(() => {
    if (showApiPanel) {
      loadApiPreview(apiPeriode);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showApiPanel, apiPeriode]);

  async function copyApiText(text, key) {
    try {
      await navigator.clipboard.writeText(text);
      setApiCopied(key);
      setTimeout(() => setApiCopied((prev) => (prev === key ? "" : prev)), 1800);
    } catch {
      // ignore clipboard error
    }
  }

  const originUrl = typeof window !== "undefined" ? window.location.origin : "http://localhost:4011";
  const apiUrl = `${originUrl}/history-nataru-region/api?wilayah=${encodeURIComponent(wilayah)}&periode=${encodeURIComponent(apiPeriode)}`;

  async function load(targetPeriode = periode, targetJenis = jenisKendaraan, force = false) {
    setLoading(true);
    setError("");
    try {
      const res = await getHistoryNataruRegion({
        wilayah,
        periode: targetPeriode,
        jenisKendaraan: targetJenis || undefined,
        force,
      });
      setData(res);
    } catch (err) {
      setError(err.message || `Gagal memuat data History Ops Lilin ${meta.shortName}`);
    } finally {
      setLoading(false);
    }
  }

  async function loadPeople(targetPeriode = periode, force = false) {
    setPeopleLoading(true);
    setPeopleError("");
    try {
      const res = await getHistoryNataruRegionPeople({ wilayah, periode: targetPeriode, force });
      setPeopleData(res);
    } catch (err) {
      setPeopleError(err.message || `Gagal memuat data Counting People History Ops Lilin ${meta.shortName}`);
    } finally {
      setPeopleLoading(false);
    }
  }

  useEffect(() => {
    load(periode, jenisKendaraan);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [periode, jenisKendaraan]);

  useEffect(() => {
    loadPeople(periode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [periode]);

  const allRows = data?.rows || [];
  const visibleRows = hideEmptyDays
    ? allRows.filter((r) => r.jumlah_masuk > 0 || r.jumlah_keluar > 0)
    : allRows;
  const jumlahMax = jumlahMaxima(allRows);
  const periodOptions = data?.period_options || DEFAULT_PERIODS;

  const allPeopleRows = peopleData?.rows || [];
  const visiblePeopleRows = hideEmptyDays
    ? allPeopleRows.filter((r) => r.jumlah_total > 0)
    : allPeopleRows;
  const peopleMaxPria = allPeopleRows.reduce((m, r) => Math.max(m, r.jumlah_pria || 0), 0);
  const peopleMaxWanita = allPeopleRows.reduce((m, r) => Math.max(m, r.jumlah_wanita || 0), 0);

  function fileBase() {
    return `history-ops-lilin-${meta.slug}-${data.periode}`;
  }

  function handleExportCsv() {
    if (!data) return;
    const { header1, header2, body, total } = buildMatrix(data, visibleRows);
    const escape = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const totalCsv = total.map((value, idx) => (idx === 0 ? value : fmtComma(value)));
    const csv = [header1, header2, ...body, totalCsv].map((row) => row.map(escape).join(",")).join("\r\n");
    downloadBlob(`${fileBase()}.csv`, new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" }));
  }

  async function handleExportExcel() {
    if (!data) return;
    const { header1, body, total } = buildMatrix(data, visibleRows);
    const title = reportTitle(data.periode_label, jenisKendaraan);
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet(`Ops Lilin ${data.periode}`);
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
    const paintValue = (cell, bold = false) => {
      const style = valueStyle();
      paint(cell, style.backgroundColor, style.color, bold, THEME.borderBody, 11);
      cell.numFmt = "#,##0";
    };
    const paintJumlah = (cell, value, max, kind) => {
      const style = jumlahStyle(value, max, kind);
      paint(cell, style.backgroundColor, style.color, true, THEME.borderBody, 11);
      cell.numFmt = "#,##0";
    };

    sheet.mergeCells(1, 1, 1, colCount);
    sheet.getCell(1, 1).value = title;
    paint(sheet.getCell(1, 1), THEME.title, "FFFFFF", true, THEME.borderHead, 15);
    sheet.getRow(1).height = 34;

    sheet.mergeCells(2, 1, 2, colCount);
    sheet.getCell(2, 1).value = `PERIODE: ${formatDateIndonesian(data.start_date)} S/D ${formatDateIndonesian(data.end_date)}`;
    paint(sheet.getCell(2, 1), THEME.date, "FFFFFF", true, THEME.borderHead, 11);
    sheet.getRow(2).height = 24;

    sheet.mergeCells(3, 1, 4, 1);
    sheet.getCell(3, 1).value = "Tanggal";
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
          paintJumlah(cell, value, jumlahMax.masuk, "masuk");
          return;
        }
        if (colIdx === colCount - 1) {
          cell.value = keluarRefs
            ? { formula: `SUM(${keluarRefs})`, result: Number(value) || 0 }
            : Number(value) || 0;
          paintJumlah(cell, value, jumlahMax.keluar, "keluar");
          return;
        }
        cell.value = Number(value) || 0;
        paintValue(cell);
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
      data.periode_label,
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
  const peopleExportDisabled = !peopleData || peopleLoading || Boolean(peopleExporting);

  function peopleFileBase() {
    return `history-ops-lilin-${meta.slug}-people-${peopleData.periode}`;
  }

  function handlePeopleExportCsv() {
    if (!peopleData) return;
    const locs = peopleData.locations || [];
    const header1 = ["Tanggal", ...locs.flatMap((l) => [l.label, ""]), "JUMLAH PRIA", "JUMLAH WANITA", "TOTAL"];
    const header2 = ["", ...locs.flatMap(() => ["Pria", "Wanita"]), "", "", ""];
    const body = visiblePeopleRows.map((r) => [
      formatDateShort(r.date),
      ...locs.flatMap((l) => [r.values[l.key]?.pria ?? 0, r.values[l.key]?.wanita ?? 0]),
      r.jumlah_pria,
      r.jumlah_wanita,
      r.jumlah_total,
    ]);
    const jumlahRow = [
      "JUMLAH",
      ...locs.flatMap((l) => [
        fmtComma(peopleData.jumlah?.[l.key]?.pria ?? 0),
        fmtComma(peopleData.jumlah?.[l.key]?.wanita ?? 0),
      ]),
      fmtComma(peopleData.grand_pria),
      fmtComma(peopleData.grand_wanita),
      fmtComma(peopleData.grand_total),
    ];
    const totalRow = [
      "TOTAL KESELURUHAN",
      ...locs.flatMap((l) => [fmtComma(peopleData.total_keseluruhan?.[l.key] ?? 0), ""]),
      "",
      "",
      fmtComma(peopleData.grand_total),
    ];
    const escape = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const csv = [header1, header2, ...body, jumlahRow, totalRow].map((row) => row.map(escape).join(",")).join("\r\n");
    downloadBlob(`${peopleFileBase()}.csv`, new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" }));
  }

  async function handlePeopleExportExcel() {
    if (!peopleData) return;
    const locs = peopleData.locations || [];
    const colCount = 1 + locs.length * 2 + 3;
    const title = peopleReportTitle(peopleData.periode_label, meta);
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet(`People ${peopleData.periode}`);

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

    sheet.mergeCells(1, 1, 1, colCount);
    sheet.getCell(1, 1).value = title;
    paint(sheet.getCell(1, 1), THEME.title, "FFFFFF", true, THEME.borderHead, 15);
    sheet.getRow(1).height = 34;

    sheet.mergeCells(2, 1, 2, colCount);
    sheet.getCell(2, 1).value = `PERIODE: ${formatDateIndonesian(peopleData.start_date)} S/D ${formatDateIndonesian(peopleData.end_date)}`;
    paint(sheet.getCell(2, 1), THEME.date, "FFFFFF", true, THEME.borderHead, 11);
    sheet.getRow(2).height = 24;

    sheet.mergeCells(3, 1, 4, 1);
    sheet.getCell(3, 1).value = "Tanggal";
    paint(sheet.getCell(3, 1), THEME.jamHead, "FFFFFF", true, THEME.borderHead, 11);
    paint(sheet.getCell(4, 1), THEME.jamHead, "FFFFFF", true, THEME.borderHead, 11);

    locs.forEach((loc, idx) => {
      const c = 2 + idx * 2;
      sheet.mergeCells(3, c, 3, c + 1);
      sheet.getCell(3, c).value = `${loc.label}\n(${loc.cctv_count} CCTV)`;
      paint(sheet.getCell(3, c), locHeadColor(idx), "FFFFFF", true, THEME.borderHead, 11);
      paint(sheet.getCell(3, c + 1), locHeadColor(idx), "FFFFFF", true, THEME.borderHead, 11);
      sheet.getCell(4, c).value = "Pria";
      sheet.getCell(4, c + 1).value = "Wanita";
      paint(sheet.getCell(4, c), THEME.masukHead, THEME.masukHeadText, true, THEME.borderHead, 11);
      paint(sheet.getCell(4, c + 1), THEME.keluarHead, THEME.keluarHeadText, true, THEME.borderHead, 11);
    });

    const colPriaTot = colCount - 2;
    const colWanitaTot = colCount - 1;
    const colAllTot = colCount;
    sheet.mergeCells(3, colPriaTot, 4, colPriaTot);
    sheet.mergeCells(3, colWanitaTot, 4, colWanitaTot);
    sheet.mergeCells(3, colAllTot, 4, colAllTot);
    sheet.getCell(3, colPriaTot).value = "JUMLAH PRIA";
    sheet.getCell(3, colWanitaTot).value = "JUMLAH WANITA";
    sheet.getCell(3, colAllTot).value = "TOTAL";
    paint(sheet.getCell(3, colPriaTot), THEME.jumlahMasuk, "FFFFFF", true, THEME.borderHead, 11);
    paint(sheet.getCell(4, colPriaTot), THEME.jumlahMasuk, "FFFFFF", true, THEME.borderHead, 11);
    paint(sheet.getCell(3, colWanitaTot), THEME.jumlahKeluar, "FFFFFF", true, THEME.borderHead, 11);
    paint(sheet.getCell(4, colWanitaTot), THEME.jumlahKeluar, "FFFFFF", true, THEME.borderHead, 11);
    paint(sheet.getCell(3, colAllTot), THEME.jamHead, "FFFFFF", true, THEME.borderHead, 11);
    paint(sheet.getCell(4, colAllTot), THEME.jamHead, "FFFFFF", true, THEME.borderHead, 11);
    sheet.getRow(3).height = 42;
    sheet.getRow(4).height = 24;

    const firstDataRow = 5;
    const lastDataRow = 4 + visiblePeopleRows.length;

    visiblePeopleRows.forEach((row, rowIdx) => {
      const rNum = firstDataRow + rowIdx;
      const excelRow = sheet.getRow(rNum);
      excelRow.height = 22;
      const priaRefs = locs.map((_, idx) => `${excelColLetter(2 + idx * 2)}${rNum}`).join(",");
      const wanitaRefs = locs.map((_, idx) => `${excelColLetter(3 + idx * 2)}${rNum}`).join(",");

      const c0 = excelRow.getCell(1);
      c0.value = formatDateShort(row.date);
      paint(c0, THEME.sidebar, THEME.sidebarText, true, THEME.borderBody, 11);

      locs.forEach((loc, idx) => {
        const cP = excelRow.getCell(2 + idx * 2);
        const cW = excelRow.getCell(3 + idx * 2);
        cP.value = Number(row.values?.[loc.key]?.pria) || 0;
        cW.value = Number(row.values?.[loc.key]?.wanita) || 0;
        paint(cP, "#FFFFFF", THEME.bodyText, false, THEME.borderBody, 11);
        paint(cW, "#FFFFFF", THEME.bodyText, false, THEME.borderBody, 11);
        cP.numFmt = "#,##0";
        cW.numFmt = "#,##0";
      });

      const cpTot = excelRow.getCell(colPriaTot);
      cpTot.value = priaRefs ? { formula: `SUM(${priaRefs})`, result: Number(row.jumlah_pria) || 0 } : 0;
      const stP = jumlahStyle(row.jumlah_pria, peopleMaxPria, "masuk");
      paint(cpTot, stP.backgroundColor, stP.color, true, THEME.borderBody, 11);
      cpTot.numFmt = "#,##0";

      const cwTot = excelRow.getCell(colWanitaTot);
      cwTot.value = wanitaRefs ? { formula: `SUM(${wanitaRefs})`, result: Number(row.jumlah_wanita) || 0 } : 0;
      const stW = jumlahStyle(row.jumlah_wanita, peopleMaxWanita, "keluar");
      paint(cwTot, stW.backgroundColor, stW.color, true, THEME.borderBody, 11);
      cwTot.numFmt = "#,##0";

      const caTot = excelRow.getCell(colAllTot);
      caTot.value = {
        formula: `SUM(${excelColLetter(colPriaTot)}${rNum}:${excelColLetter(colWanitaTot)}${rNum})`,
        result: Number(row.jumlah_total) || 0,
      };
      paint(caTot, THEME.sidebar, THEME.sidebarText, true, THEME.borderBody, 11);
      caTot.numFmt = "#,##0";
    });

    // Baris JUMLAH (per kolom Pria & Wanita)
    const jumlahRowNum = firstDataRow + visiblePeopleRows.length;
    const jumlahRow = sheet.getRow(jumlahRowNum);
    jumlahRow.height = 25;
    const j0 = jumlahRow.getCell(1);
    j0.value = "JUMLAH";
    paint(j0, THEME.footerJam, "FFFFFF", true, THEME.borderHead, 11);

    for (let colIdx = 2; colIdx <= colCount; colIdx++) {
      const cell = jumlahRow.getCell(colIdx);
      const colLetter = excelColLetter(colIdx);
      let resVal = 0;
      if (colIdx === colPriaTot) resVal = Number(peopleData.grand_pria) || 0;
      else if (colIdx === colWanitaTot) resVal = Number(peopleData.grand_wanita) || 0;
      else if (colIdx === colAllTot) resVal = Number(peopleData.grand_total) || 0;
      else {
        const locIdx = Math.floor((colIdx - 2) / 2);
        const isWanita = (colIdx - 2) % 2 === 1;
        const locKey = locs[locIdx]?.key;
        resVal = Number(peopleData.jumlah?.[locKey]?.[isWanita ? "wanita" : "pria"]) || 0;
      }
      cell.value =
        visiblePeopleRows.length > 0
          ? { formula: `SUM(${colLetter}${firstDataRow}:${colLetter}${lastDataRow})`, result: resVal }
          : 0;
      if (colIdx === colPriaTot) paint(cell, THEME.jumlahMasuk, "FFFFFF", true, THEME.borderHead, 11);
      else if (colIdx === colWanitaTot) paint(cell, THEME.jumlahKeluar, "FFFFFF", true, THEME.borderHead, 11);
      else if (colIdx === colAllTot) paint(cell, THEME.footerJam, "FFFFFF", true, THEME.borderHead, 11);
      else paint(cell, THEME.footerTotal, "FFFFFF", true, THEME.borderHead, 11);
      cell.numFmt = "#,##0";
    }

    // Baris TOTAL KESELURUHAN (merge 2 kolom per lokasi)
    const totalRowNum = jumlahRowNum + 1;
    const totalRow = sheet.getRow(totalRowNum);
    totalRow.height = 26;
    const t0 = totalRow.getCell(1);
    t0.value = "TOTAL KESELURUHAN";
    paint(t0, THEME.footerJam, "FFFFFF", true, THEME.borderHead, 11);

    locs.forEach((loc, idx) => {
      const c1 = 2 + idx * 2;
      const c2 = c1 + 1;
      sheet.mergeCells(totalRowNum, c1, totalRowNum, c2);
      const cell = totalRow.getCell(c1);
      cell.value = {
        formula: `SUM(${excelColLetter(c1)}${jumlahRowNum}:${excelColLetter(c2)}${jumlahRowNum})`,
        result: Number(peopleData.total_keseluruhan?.[loc.key]) || 0,
      };
      paint(cell, THEME.title, "FFFFFF", true, THEME.borderHead, 11);
      paint(totalRow.getCell(c2), THEME.title, "FFFFFF", true, THEME.borderHead, 11);
      cell.numFmt = "#,##0";
    });

    sheet.mergeCells(totalRowNum, colPriaTot, totalRowNum, colAllTot);
    const grandCell = totalRow.getCell(colPriaTot);
    grandCell.value = {
      formula: `SUM(${excelColLetter(colPriaTot)}${jumlahRowNum}:${excelColLetter(colWanitaTot)}${jumlahRowNum})`,
      result: Number(peopleData.grand_total) || 0,
    };
    paint(grandCell, THEME.footerJam, "FFFFFF", true, THEME.borderHead, 11);
    paint(totalRow.getCell(colWanitaTot), THEME.footerJam, "FFFFFF", true, THEME.borderHead, 11);
    paint(totalRow.getCell(colAllTot), THEME.footerJam, "FFFFFF", true, THEME.borderHead, 11);
    grandCell.numFmt = "#,##0";

    sheet.columns.forEach((col, idx) => {
      if (idx === 0) col.width = 20;
      else if (idx >= colCount - 3) col.width = 15;
      else col.width = 14;
    });
    const buffer = await book.xlsx.writeBuffer();
    downloadBlob(
      `${peopleFileBase()}.xlsx`,
      new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
    );
  }

  function peopleTableHtml() {
    const node = peopleTableRef.current;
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
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${peopleReportTitle(
      peopleData.periode_label
    )}</title></head><body>${clone.outerHTML}</body></html>`;
  }

  function handlePeopleExportWord() {
    if (!peopleData || !peopleTableRef.current) return;
    downloadBlob(`${peopleFileBase()}.doc`, new Blob(["\uFEFF" + peopleTableHtml()], { type: "application/msword" }));
  }

  async function capturePeopleTable() {
    if (!peopleTableRef.current) throw new Error("Tabel Counting People belum siap diunduh");
    return html2canvas(peopleTableRef.current, { backgroundColor: "#ffffff", scale: 2, useCORS: true });
  }

  async function handlePeopleExportImage(kind) {
    if (!peopleData) return;
    setPeopleExporting(kind);
    setPeopleError("");
    try {
      const canvas = await capturePeopleTable();
      const mime = kind === "jpg" ? "image/jpeg" : "image/png";
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, mime, 0.95));
      if (!blob) throw new Error("Gagal membuat gambar");
      downloadBlob(`${peopleFileBase()}.${kind}`, blob);
    } catch (err) {
      setPeopleError(err.message || "Gagal mengunduh gambar");
    } finally {
      setPeopleExporting("");
    }
  }

  async function handlePeopleExportPdf() {
    if (!peopleData) return;
    setPeopleExporting("pdf");
    setPeopleError("");
    try {
      const canvas = await capturePeopleTable();
      const img = canvas.toDataURL("image/jpeg", 0.95);
      const pdf = new jsPDF({ orientation: "landscape", unit: "mm", format: "a3" });
      const pageW = pdf.internal.pageSize.getWidth();
      const pageH = pdf.internal.pageSize.getHeight();
      const margin = 6;
      const ratio = Math.min((pageW - margin * 2) / canvas.width, (pageH - margin * 2) / canvas.height);
      const w = canvas.width * ratio;
      const h = canvas.height * ratio;
      pdf.addImage(img, "JPEG", (pageW - w) / 2, margin, w, h);
      pdf.save(`${peopleFileBase()}.pdf`);
    } catch (err) {
      setPeopleError(err.message || "Gagal mengunduh PDF");
    } finally {
      setPeopleExporting("");
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="panel p-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3 flex-wrap">
          <div>
            <label className="block text-[11px] text-[#8b97a8] mb-1">Periode Ops Lilin</label>
            <select
              value={periode}
              onChange={(e) => setPeriode(e.target.value)}
              className="field w-auto text-xs min-w-[180px]"
            >
              {periodOptions.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.label} ({formatDateShort(p.start_date)} – {formatDateShort(p.end_date)})
                </option>
              ))}
            </select>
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
              checked={hideEmptyDays}
              onChange={(e) => setHideEmptyDays(e.target.checked)}
              className="rounded border-[#2a3240]"
            />
            Sembunyikan tanggal kosong (0)
          </label>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {data && (
            <span className="text-[11px] text-[#8b97a8]">
              SUMBER : <span className="font-mono text-[#c5d0dc]">DB {meta.shortName.toUpperCase()}</span> ({data.latency_ms} ms)
            </span>
          )}
          {isAdmin && (
            <button
              type="button"
              onClick={() => setShowApiPanel((v) => !v)}
              className={`h-8 px-3 rounded border text-xs font-medium ${
                showApiPanel
                  ? "border-[#2f6fed] bg-[#2f6fed]/20 text-white"
                  : "border-[#2a3240] bg-[#1a2333] text-[#d7dee8] hover:bg-[#243044]"
              }`}
            >
              {showApiPanel ? "Tutup API JSON" : "API JSON"}
            </button>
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
            onClick={() => {
              load(periode, jenisKendaraan, true);
              loadPeople(periode, true);
            }}
            disabled={loading || peopleLoading}
            className="h-8 px-3 rounded bg-[#2f6fed] text-xs font-semibold text-white hover:bg-[#3d7eff] disabled:opacity-50"
          >
            {loading || peopleLoading ? "Memuat..." : "Refresh"}
          </button>
        </div>
      </div>

      {isAdmin && showApiPanel && (
        <div className="panel p-4 flex flex-col gap-3 border-[#2f6fed]/40">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h3 className="kicker">API History Ops Lilin {meta.shortName} (Traffic + Klasifikasi Kendaraan &amp; People + Klasifikasi Gender)</h3>
              <p className="text-[11px] text-[#6d788a] mt-0.5">
                Endpoint publik read-only untuk konsumsi eksternal. Parameter <code className="bg-[#0e1218] px-1 rounded">periode</code>:{" "}
                <code className="bg-[#0e1218] px-1 rounded">all</code>,{" "}
                <code className="bg-[#0e1218] px-1 rounded">2025-2026</code> (<code className="bg-[#0e1218] px-1 rounded">2025</code>),{" "}
                <code className="bg-[#0e1218] px-1 rounded">2026-2027</code> (<code className="bg-[#0e1218] px-1 rounded">2026</code>).
              </p>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <select
                value={apiPeriode}
                onChange={(e) => setApiPeriode(e.target.value)}
                className="field w-auto text-xs"
              >
                <option value="all">all (Semua 2 Periode: 2025–2026)</option>
                {periodOptions.map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.key} ({p.label})
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => loadApiPreview(apiPeriode)}
                disabled={apiLoading}
                className="h-8 px-3 rounded bg-[#2f6fed] text-xs font-semibold text-white hover:bg-[#3d7eff] disabled:opacity-50"
              >
                {apiLoading ? "Memuat..." : "Test Live"}
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 bg-[#0e1218] border border-[#2a3240] rounded px-3 py-2 flex-wrap">
            <span className="px-1.5 py-0.5 rounded bg-[#2f6fed]/20 border border-[#2f6fed]/50 font-mono text-[11px] font-semibold text-blue-200">
              GET
            </span>
            <code className="font-mono text-xs text-[#e7edf5] break-all flex-1">{apiUrl}</code>
            <button
              type="button"
              onClick={() => copyApiText(apiUrl, "url")}
              className="h-7 px-2.5 rounded border border-[#2a3240] bg-[#1a2333] text-xs text-[#d7dee8] hover:bg-[#243044]"
            >
              {apiCopied === "url" ? "Tersalin" : "Copy URL"}
            </button>
            <button
              type="button"
              onClick={() => copyApiText(`curl -s "${apiUrl}"`, "curl")}
              className="h-7 px-2.5 rounded border border-[#2a3240] bg-[#1a2333] text-xs text-[#d7dee8] hover:bg-[#243044]"
            >
              {apiCopied === "curl" ? "Tersalin" : "Copy cURL"}
            </button>
            {apiData && (
              <button
                type="button"
                onClick={() =>
                  downloadBlob(
                    `history-ops-lilin-${meta.slug}-api-${apiPeriode}.json`,
                    new Blob([JSON.stringify(apiData, null, 2)], { type: "application/json;charset=utf-8;" })
                  )
                }
                className="h-7 px-2.5 rounded border border-[#2a3240] bg-[#1a2333] text-xs text-[#d7dee8] hover:bg-[#243044]"
              >
                Download JSON
              </button>
            )}
          </div>

          {apiError && (
            <div className="px-3 py-2 rounded border border-red-500/40 bg-red-500/10 text-xs text-red-300">
              {apiError}
            </div>
          )}

          {apiLoading ? (
            <div className="text-xs text-[#8b97a8]">Memuat response JSON...</div>
          ) : apiData ? (
            <pre className="p-3 rounded bg-[#0e1218] border border-[#2a3240] text-xs font-mono text-[#c5d0dc] overflow-auto max-h-96">
              {JSON.stringify(apiData, null, 2)}
            </pre>
          ) : null}
        </div>
      )}

      <div className="panel p-2 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[11px] text-[#8b97a8] mr-1">Download Counting Traffic</span>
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
              {exporting === key ? "Menyiapkan..." : label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {infoResult && !showInfoModal && (
            <button
              type="button"
              onClick={() => setShowInfoModal(true)}
              className="h-8 px-3 rounded border border-[#2f6fed]/50 bg-[#1a2333] text-xs font-medium text-blue-200 hover:bg-[#243044]"
            >
              Lihat Preview Terakhir
            </button>
          )}
          <button
            type="button"
            onClick={handleGenerateInfografis}
            disabled={infoLoading}
            title="Generate Infografis Perbandingan Operasi Lilin 2024–2026 secara dinamis mengikuti hari berjalan (H1–H_N)"
            className="h-8 px-3.5 rounded bg-gradient-to-r from-[#1d5bd6] to-[#2f6fed] hover:from-[#2563eb] hover:to-[#3b82f6] text-xs font-semibold text-white flex items-center gap-1.5 shadow-sm border border-[#60a5fa]/40 disabled:opacity-60"
          >
            {infoLoading ? (
              <>
                <span className="inline-block w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                Membuat Infografis...
              </>
            ) : (
              <>
                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <path d="M7 16v-4M12 16V8M17 16v-6" />
                </svg>
                {meta.btnLabel}
              </>
            )}
          </button>
        </div>
      </div>

      {infoError && (
        <div className="panel p-3 border-red-500/40 bg-red-500/10 text-xs text-red-300 flex items-center justify-between gap-2">
          <span>{infoError}</span>
          <button
            type="button"
            onClick={() => setInfoError("")}
            className="text-[11px] underline text-red-200 hover:text-white"
          >
            Tutup
          </button>
        </div>
      )}

      {error && (
        <div className="panel p-3 border-red-500/40 bg-red-500/10 text-xs text-red-300">{error}</div>
      )}

      <div className="panel p-2 overflow-hidden">
        {loading && !data ? (
          <div className="p-6 text-center text-xs text-[#8b97a8]">Memuat data History Ops Lilin {meta.shortName}...</div>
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
                    {reportTitle(data.periode_label, jenisKendaraan)}
                  </th>
                </tr>
                <tr>
                  <th
                    colSpan={data.locations.length * 2 + 3}
                    className="bg-[#2F5597] text-white font-bold text-[11px] py-1 px-3"
                  >
                    PERIODE: {formatDateIndonesian(data.start_date)} S/D {formatDateIndonesian(data.end_date)}
                  </th>
                </tr>
                <tr>
                  <th
                    rowSpan={2}
                    className="sticky left-0 z-20 bg-[#203864] text-white font-bold px-2.5 py-2 border border-[#8FA4C4] whitespace-nowrap shadow-[2px_0_4px_-1px_rgba(0,0,0,0.22)] min-w-[104px] sm:min-w-[126px]"
                  >
                    Tanggal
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
                      Belum ada data counting pada periode ini.
                    </td>
                  </tr>
                ) : (
                  visibleRows.map((row) => (
                    <tr key={row.date} className="bg-white">
                      <td className="sticky left-0 z-10 px-2 py-0.5 border border-[#B7C3D6] font-semibold text-[#203864] whitespace-nowrap bg-[#EEF1F6] shadow-[2px_0_4px_-1px_rgba(32,56,100,0.14)]">
                        {formatDateShort(row.date)}
                      </td>
                      {data.locations.map((loc) => {
                        const cell = row.values[loc.key] || { masuk: 0, keluar: 0 };
                        return <LocCells key={loc.key} masuk={cell.masuk} keluar={cell.keluar} />;
                      })}
                      <td
                        style={jumlahStyle(row.jumlah_masuk, jumlahMax.masuk, "masuk")}
                        className="px-2 py-0.5 border border-[#B7C3D6] font-bold tabular-nums"
                      >
                        {fmtNum(row.jumlah_masuk)}
                      </td>
                      <td
                        style={jumlahStyle(row.jumlah_keluar, jumlahMax.keluar, "keluar")}
                        className="px-2 py-0.5 border border-[#B7C3D6] font-bold tabular-nums"
                      >
                        {fmtNum(row.jumlah_keluar)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              <tfoot>
                <tr className="font-bold text-white">
                  <td className="sticky left-0 z-20 px-2 py-1.5 border border-[#8FA4C4] bg-[#203864] whitespace-nowrap shadow-[2px_0_4px_-1px_rgba(0,0,0,0.22)]">KESELURUHAN</td>
                  {data.locations.map((loc) => {
                    const tot = data.totals.by_location[loc.key] || { masuk: 0, keluar: 0 };
                    return <LocCells key={loc.key} masuk={tot.masuk} keluar={tot.keluar} isTotal />;
                  })}
                  <td className="px-2 py-1.5 border border-[#8FA4C4] bg-[#2D7E32] tabular-nums">
                    {fmtComma(data.totals.jumlah_masuk)}
                  </td>
                  <td className="px-2 py-1.5 border border-[#8FA4C4] bg-[#C65A11] tabular-nums">
                    {fmtComma(data.totals.jumlah_keluar)}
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
              Tabel: <code className="bg-[#0e1218] px-1 rounded">{data.table_name}</code>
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

      {/* ==================== TABEL COUNTING PEOPLE ==================== */}
      <div className="panel p-2 flex items-center justify-between gap-2 flex-wrap mt-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[11px] text-[#8b97a8] mr-1">Download Counting People</span>
          {[
            ["csv", "CSV", handlePeopleExportCsv],
            ["xlsx", "Excel", handlePeopleExportExcel],
            ["doc", "Word", handlePeopleExportWord],
            ["pdf", "PDF", handlePeopleExportPdf],
            ["jpg", "JPG", () => handlePeopleExportImage("jpg")],
            ["png", "PNG", () => handlePeopleExportImage("png")],
          ].map(([key, label, action]) => (
            <button
              key={key}
              type="button"
              onClick={action}
              disabled={peopleExportDisabled}
              className="h-8 px-3 rounded border border-[#2a3240] bg-[#1a2333] text-xs text-[#d7dee8] hover:bg-[#243044] disabled:opacity-50"
            >
              {peopleExporting === key ? "Menyiapkan..." : label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {peopleData && (
            <span className="text-[11px] text-[#8b97a8]">
              SUMBER : <span className="font-mono text-[#c5d0dc]">DB {meta.shortName.toUpperCase()}</span> ({peopleData.latency_ms} ms)
            </span>
          )}
          <button
            type="button"
            onClick={() => setShowPeopleCctvList((v) => !v)}
            className="h-8 px-3 rounded border border-[#2a3240] bg-[#1a2333] text-xs text-[#d7dee8] hover:bg-[#243044]"
          >
            {showPeopleCctvList ? "Sembunyikan Mapping CCTV People" : "Tampilkan Mapping CCTV People"}
          </button>
        </div>
      </div>

      {peopleError && (
        <div className="panel p-3 border-red-500/40 bg-red-500/10 text-xs text-red-300">{peopleError}</div>
      )}

      <div className="panel p-2 overflow-hidden">
        {peopleLoading && !peopleData ? (
          <div className="p-6 text-center text-xs text-[#8b97a8]">Memuat data Counting People History Ops Lilin {meta.shortName}...</div>
        ) : peopleData ? (
          <div className="overflow-x-auto rounded border border-[#203864]">
            <table
              ref={peopleTableRef}
              className="w-full border-collapse text-center text-[11px] bg-white text-slate-900"
            >
              <thead>
                <tr>
                  <th
                    colSpan={peopleData.locations.length * 2 + 4}
                    className="bg-[#203864] text-white font-bold text-[15px] tracking-wide py-2 px-3"
                  >
                    {peopleReportTitle(peopleData.periode_label, meta)}
                  </th>
                </tr>
                <tr>
                  <th
                    colSpan={peopleData.locations.length * 2 + 4}
                    className="bg-[#2F5597] text-white font-bold text-[11px] py-1 px-3"
                  >
                    PERIODE: {formatDateIndonesian(peopleData.start_date)} S/D {formatDateIndonesian(peopleData.end_date)}
                  </th>
                </tr>
                <tr>
                  <th
                    rowSpan={2}
                    className="sticky left-0 z-20 bg-[#203864] text-white font-bold px-2.5 py-2 border border-[#8FA4C4] whitespace-nowrap shadow-[2px_0_4px_-1px_rgba(0,0,0,0.22)] min-w-[104px] sm:min-w-[126px]"
                  >
                    Tanggal
                  </th>
                  {peopleData.locations.map((loc, idx) => (
                    <th
                      key={loc.key}
                      colSpan={2}
                      style={{ backgroundColor: locHeadColor(idx) }}
                      className="text-white font-bold px-2 py-1.5 border border-[#8FA4C4] leading-tight min-w-[120px]"
                    >
                      <div>{loc.label}</div>
                      <div className="text-[10px] font-normal opacity-85 mt-0.5">{loc.cctv_count} CCTV</div>
                    </th>
                  ))}
                  <th
                    rowSpan={2}
                    className="bg-[#2D7E32] text-white font-bold px-2 py-1.5 border border-[#8FA4C4] whitespace-nowrap"
                  >
                    JUMLAH
                    <br />
                    PRIA
                  </th>
                  <th
                    rowSpan={2}
                    className="bg-[#C65A11] text-white font-bold px-2 py-1.5 border border-[#8FA4C4] whitespace-nowrap"
                  >
                    JUMLAH
                    <br />
                    WANITA
                  </th>
                  <th
                    rowSpan={2}
                    className="bg-[#203864] text-white font-bold px-2 py-1.5 border border-[#8FA4C4] whitespace-nowrap"
                  >
                    TOTAL
                  </th>
                </tr>
                <tr>
                  {peopleData.locations.map((loc) => (
                    <PeopleSubHeaders key={loc.key} loc={loc} />
                  ))}
                </tr>
              </thead>
              <tbody>
                {visiblePeopleRows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={peopleData.locations.length * 2 + 4}
                      className="py-6 text-slate-500 text-[11px] bg-white"
                    >
                      Belum ada data counting people pada periode ini.
                    </td>
                  </tr>
                ) : (
                  visiblePeopleRows.map((row) => (
                    <tr key={row.date} className="bg-white">
                      <td className="sticky left-0 z-10 px-2 py-0.5 border border-[#B7C3D6] font-semibold text-[#203864] whitespace-nowrap bg-[#EEF1F6] shadow-[2px_0_4px_-1px_rgba(32,56,100,0.14)]">
                        {formatDateShort(row.date)}
                      </td>
                      {peopleData.locations.map((loc) => {
                        const cell = row.values?.[loc.key] || { pria: 0, wanita: 0 };
                        return <LocCells key={loc.key} masuk={cell.pria} keluar={cell.wanita} />;
                      })}
                      <td
                        style={jumlahStyle(row.jumlah_pria, peopleMaxPria, "masuk")}
                        className="px-2 py-0.5 border border-[#B7C3D6] font-bold tabular-nums"
                      >
                        {fmtNum(row.jumlah_pria)}
                      </td>
                      <td
                        style={jumlahStyle(row.jumlah_wanita, peopleMaxWanita, "keluar")}
                        className="px-2 py-0.5 border border-[#B7C3D6] font-bold tabular-nums"
                      >
                        {fmtNum(row.jumlah_wanita)}
                      </td>
                      <td className="px-2 py-0.5 border border-[#B7C3D6] font-bold tabular-nums bg-[#EEF1F6] text-[#203864]">
                        {fmtNum(row.jumlah_total)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              <tfoot>
                <tr className="font-bold text-white">
                  <td className="sticky left-0 z-20 px-2 py-1.5 border border-[#8FA4C4] bg-[#203864] whitespace-nowrap shadow-[2px_0_4px_-1px_rgba(0,0,0,0.22)]">JUMLAH</td>
                  {peopleData.locations.map((loc) => {
                    const j = peopleData.jumlah?.[loc.key] || { pria: 0, wanita: 0 };
                    return <LocCells key={loc.key} masuk={j.pria} keluar={j.wanita} isTotal />;
                  })}
                  <td className="px-2 py-1.5 border border-[#8FA4C4] bg-[#2D7E32] tabular-nums">
                    {fmtComma(peopleData.grand_pria)}
                  </td>
                  <td className="px-2 py-1.5 border border-[#8FA4C4] bg-[#C65A11] tabular-nums">
                    {fmtComma(peopleData.grand_wanita)}
                  </td>
                  <td className="px-2 py-1.5 border border-[#8FA4C4] bg-[#203864] tabular-nums">
                    {fmtComma(peopleData.grand_total)}
                  </td>
                </tr>
                <tr className="font-bold text-white">
                  <td className="sticky left-0 z-20 px-2 py-1.5 border border-[#8FA4C4] bg-[#203864] whitespace-nowrap shadow-[2px_0_4px_-1px_rgba(0,0,0,0.22)]">
                    TOTAL KESELURUHAN
                  </td>
                  {peopleData.locations.map((loc) => (
                    <td
                      key={loc.key}
                      colSpan={2}
                      className="px-2 py-1.5 border border-[#8FA4C4] bg-[#203864] tabular-nums"
                    >
                      {fmtComma(peopleData.total_keseluruhan?.[loc.key] ?? 0)}
                    </td>
                  ))}
                  <td colSpan={3} className="px-2 py-1.5 border border-[#8FA4C4] bg-[#203864] tabular-nums">
                    {fmtComma(peopleData.grand_total)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        ) : null}
      </div>

      {showPeopleCctvList && peopleData?.locations && (
        <div className="panel p-3">
          <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
            <h3 className="kicker">Sumber Data CCTV Counting People (6 Lokasi Operasi Lilin)</h3>
            <span className="text-[11px] text-[#6d788a]">
              Tabel: <code className="bg-[#0e1218] px-1 rounded">{peopleData.db_name}.{peopleData.table_name}</code>
            </span>
          </div>
          <div className="overflow-x-auto border border-[#2a3240] bg-[#0e1218] rounded">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-[#141922] text-[#8b97a8]">
                <tr>
                  <th className="px-3 py-2 font-medium w-10 border-b border-[#232a36]">#</th>
                  <th className="px-3 py-2 font-medium border-b border-[#232a36]">Lokasi</th>
                  <th className="px-3 py-2 font-medium border-b border-[#232a36]">Aturan / CCTV Terpetakan</th>
                  <th className="px-3 py-2 font-medium text-right border-b border-[#232a36]">Pria</th>
                  <th className="px-3 py-2 font-medium text-right border-b border-[#232a36]">Wanita</th>
                  <th className="px-3 py-2 font-medium text-right border-b border-[#232a36]">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1d2430]">
                {peopleData.locations.map((loc, idx) => {
                  const j = peopleData.jumlah?.[loc.key] || { pria: 0, wanita: 0 };
                  return (
                    <tr key={loc.key} className="hover:bg-[#141922]">
                      <td className="px-3 py-1.5 font-mono text-[#6d788a]">{idx + 1}</td>
                      <td className="px-3 py-1.5 font-semibold text-[#e7edf5] whitespace-nowrap">
                        {loc.label} ({loc.cctv_count} CCTV)
                      </td>
                      <td className="px-3 py-1.5 font-mono text-[#c5d0dc]">
                        {loc.channels && loc.channels.length > 0 ? loc.channels.join(", ") : loc.match}
                      </td>
                      <td className="px-3 py-1.5 font-mono text-right text-emerald-300 tabular-nums">
                        {fmtNum(j.pria)}
                      </td>
                      <td className="px-3 py-1.5 font-mono text-right text-amber-300 tabular-nums">
                        {fmtNum(j.wanita)}
                      </td>
                      <td className="px-3 py-1.5 font-mono text-right text-[#e7edf5] font-semibold tabular-nums">
                        {fmtNum(peopleData.total_keseluruhan?.[loc.key] ?? 0)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {showInfoModal && infoResult && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setShowInfoModal(false)}
        >
          <div
            className="bg-[#0f1623] border border-[#2a3852] rounded-xl shadow-2xl max-w-5xl w-full max-h-[92vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-[#22304a] flex items-center justify-between gap-3 flex-wrap bg-[#131d2e]">
              <div>
                <h3 className="text-sm font-bold text-white">
                  Infografis Prediksi & Proyeksi Operasi Lilin 2026 ({meta.modalSubtitle})
                </h3>
                <p className="text-[11px] text-[#8ea0b8] mt-0.5">
                  Pembandingan otomatis H1–H{infoResult.compare_days || "?"} ({infoResult.compare_days || "?"} hari berjalan) ·{" "}
                  {infoResult.date_label || "Live API"} · {infoResult.dimensions || "1920x1080"}
                </p>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={handleGenerateInfografis}
                  disabled={infoLoading}
                  className="h-8 px-3 rounded border border-[#2a3852] bg-[#1a2538] text-xs text-[#d7dee8] hover:bg-[#24324a] disabled:opacity-50"
                >
                  {infoLoading ? "Memperbarui..." : "Regenerate Terbaru"}
                </button>
                <button
                  type="button"
                  onClick={handleDownloadInfografis}
                  className="h-8 px-3.5 rounded bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white"
                >
                  Download PNG
                </button>
                <button
                  type="button"
                  onClick={() => setShowInfoModal(false)}
                  className="h-8 px-3 rounded border border-[#2a3852] bg-[#1a2538] text-xs text-[#d7dee8] hover:bg-[#24324a]"
                >
                  Tutup
                </button>
              </div>
            </div>

            <div className="p-4 overflow-auto flex-1 flex items-start justify-center bg-[#0b1019]">
              <img
                src={infoResult.image_data_url}
                alt="Infografis Prediksi & Proyeksi Operasi Lilin 2026 {meta.titleUpper}"
                className="max-w-full h-auto rounded-lg shadow-xl border border-[#1f2c44]"
              />
            </div>
          </div>
        </div>
      )}
      <LoadingModal
        open={infoLoading || loading || peopleLoading}
        title={
          infoLoading
            ? `Sedang Membuat Infografis ${meta.shortName}...`
            : `Memuat Data History Ops Lilin ${meta.shortName}...`
        }
        subtitle={
          infoLoading
            ? "Menyiapkan infografis Prediksi & Proyeksi Operasi Lilin 2026, mohon tunggu sebentar..."
            : `Mengambil data Traffic & People Counting periode ${periode}, mohon tunggu sebentar...`
        }
      />
    </div>
  );
}

function PeopleSubHeaders({ loc }) {
  const tip = loc.channels && loc.channels.length > 0 ? loc.channels.join(", ") : loc.match;
  return (
    <>
      <th
        title={`Pria — ${tip}`}
        className="bg-[#DCEAF7] text-[#203864] font-semibold px-2 py-1 border border-[#8FA4C4] text-[11px]"
      >
        Pria
      </th>
      <th
        title={`Wanita — ${tip}`}
        className="bg-[#FCE5D7] text-[#7C3404] font-semibold px-2 py-1 border border-[#8FA4C4] text-[11px]"
      >
        Wanita
      </th>
    </>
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

function LocCells({ masuk, keluar, isTotal = false }) {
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
      <td style={valueStyle()} className="px-1.5 py-0.5 border border-[#B7C3D6] tabular-nums">
        {fmtNum(masuk)}
      </td>
      <td style={valueStyle()} className="px-1.5 py-0.5 border border-[#B7C3D6] tabular-nums">
        {fmtNum(keluar)}
      </td>
    </>
  );
}
