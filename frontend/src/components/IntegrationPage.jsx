import { useEffect, useRef, useState } from "react";
import CustomDataPanel from "./CustomDataPanel.jsx";
import HistoryNataruBandungPanel from "./HistoryNataruBandungPanel.jsx";
import HistoryNataruJogjaPanel from "./HistoryNataruJogjaPanel.jsx";
import HistoryNataruRegionPanel from "./HistoryNataruRegionPanel.jsx";
import LapharTrafficApiPanel from "./LapharTrafficApiPanel.jsx";
import LapharTrafficPanel from "./LapharTrafficPanel.jsx";
import LapharTrafficRealtimePanel from "./LapharTrafficRealtimePanel.jsx";
import PeopleMobilityApiPanel from "./PeopleMobilityApiPanel.jsx";
import PeopleMobilityPanel from "./PeopleMobilityPanel.jsx";
import SmAnalitikApiPanel from "./SmAnalitikApiPanel.jsx";
import SmAnalitikPanel from "./SmAnalitikPanel.jsx";
import {
  getIntegrationDatabases,
  getIntegrationSchemas,
  getIntegrationServers,
  getIntegrationTables,
  runIntegrationSelect,
  testIntegrationServer,
} from "../services/api.js";

const OTHER_MENU_GROUPS = [
  {
    group: "Laphar Traffic (DIY)",
    items: [
      { id: "laphar_realtime", label: "Laphar Traffic Realtime (DIY)" },
      { id: "laphar", label: "Laphar Traffic per-jam (DIY)" },
      { id: "laphar_api", label: "Laphar Traffic - API (DIY)", adminOnly: true },
    ],
  },
  {
    group: "People Mobility (DIY)",
    items: [
      { id: "people", label: "People Mobility (DIY)" },
      { id: "people_api", label: "People Mobility - API (DIY)", adminOnly: true },
    ],
  },
  {
    group: "DATA CCTV SM-PROVINCE",
    items: [
      { id: "sm_analitik", label: "DATA CCTV SM-PROVINCE" },
      { id: "sm_analitik_api", label: "DATA CCTV SM-PROVINCE - API", adminOnly: true },
    ],
  },
  {
    group: "Custom Report",
    items: [
      { id: "custom_data", label: "Custom Data", adminOnly: true },
    ],
  },
];

/** Halaman "Integrasi" — default History Nataru Jogja, menu lainnya di dropdown. */
export default function IntegrationPage({ userRole = "operator" }) {
  const isAdmin = userRole === "admin";
  const [tab, setTab] = useState("history_nataru"); // "history_nataru" | "laphar_realtime" | "laphar" | "laphar_api" | "people" | "people_api" | "sm_analitik" | "sm_analitik_api" | "server"
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);
  const [servers, setServers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [testingById, setTestingById] = useState({});
  const [resultById, setResultById] = useState({});

  // Query testing state
  const [selectedServerId, setSelectedServerId] = useState("");
  const [dbName, setDbName] = useState("postgres");
  const [schemaName, setSchemaName] = useState("");
  const [databases, setDatabases] = useState([]);
  const [schemas, setSchemas] = useState([]);
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [queryLoading, setQueryLoading] = useState(false);
  const [queryError, setQueryError] = useState("");
  const [queryResult, setQueryResult] = useState(null);
  const [tableFilter, setTableFilter] = useState("");

  // SELECT query runner state
  const [sqlText, setSqlText] = useState("SELECT current_database(), current_user, now();");
  const [sqlLimit, setSqlLimit] = useState(100);
  const [sqlLoading, setSqlLoading] = useState(false);
  const [sqlError, setSqlError] = useState("");
  const [sqlResult, setSqlResult] = useState(null);

  useEffect(() => {
    if (!isAdmin && tab === "server") {
      setTab("history_nataru");
    }
  }, [isAdmin, tab]);

  useEffect(() => {
    if (!menuOpen) return;
    function handleOutside(e) {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setMenuOpen(false);
      }
    }
    function handleEsc(e) {
      if (e.key === "Escape") setMenuOpen(false);
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!isAdmin) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    async function load() {
      setLoading(true);
      try {
        const data = await getIntegrationServers();
        if (!cancelled) {
          setServers(data);
          if (data.length > 0) {
            setSelectedServerId((prev) => prev || data[0].id);
          }
          setError("");
        }
      } catch (err) {
        if (!cancelled) setError(err.message || "Gagal memuat daftar server integrasi");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin || !selectedServerId) return;
    let cancelled = false;
    async function loadServerDatabases() {
      setLoadingMeta(true);
      try {
        const res = await getIntegrationDatabases(selectedServerId);
        if (!cancelled) setDatabases(res.databases || []);
      } catch {
        if (!cancelled) setDatabases([]);
      } finally {
        if (!cancelled) setLoadingMeta(false);
      }
    }
    loadServerDatabases();
    return () => {
      cancelled = true;
    };
  }, [isAdmin, selectedServerId]);

  async function handleTest(serverId) {
    setTestingById((prev) => ({ ...prev, [serverId]: true }));
    setResultById((prev) => ({ ...prev, [serverId]: null }));
    try {
      const res = await testIntegrationServer(serverId);
      setResultById((prev) => ({ ...prev, [serverId]: res }));
    } catch (err) {
      setResultById((prev) => ({
        ...prev,
        [serverId]: { berhasil: false, pesan: err.message || "Gagal menguji koneksi" },
      }));
    } finally {
      setTestingById((prev) => ({ ...prev, [serverId]: false }));
    }
  }

  function handleTestAll() {
    for (const srv of servers) {
      if (!testingById[srv.id]) {
        handleTest(srv.id);
      }
    }
  }

  async function handleLoadDatabases() {
    if (!selectedServerId) return;
    setLoadingMeta(true);
    setQueryError("");
    try {
      const res = await getIntegrationDatabases(selectedServerId);
      setDatabases(res.databases || []);
      const scRes = await getIntegrationSchemas(selectedServerId, dbName);
      setSchemas(scRes.schemas || []);
    } catch (err) {
      setQueryError(err.message || "Gagal memuat daftar database/schema");
    } finally {
      setLoadingMeta(false);
    }
  }

  async function handleLoadSchemas(targetDb) {
    if (!selectedServerId) return;
    setLoadingMeta(true);
    setQueryError("");
    try {
      const scRes = await getIntegrationSchemas(selectedServerId, targetDb);
      setSchemas(scRes.schemas || []);
    } catch (err) {
      setQueryError(err.message || "Gagal memuat daftar schema");
    } finally {
      setLoadingMeta(false);
    }
  }

  async function handleQueryTables(e) {
    e?.preventDefault();
    if (!selectedServerId) return;
    setQueryLoading(true);
    setQueryError("");
    setQueryResult(null);
    setTableFilter("");
    try {
      const res = await getIntegrationTables(selectedServerId, {
        dbName: dbName.trim() || "postgres",
        schemaName: schemaName.trim(),
      });
      setQueryResult(res);
    } catch (err) {
      setQueryError(err.message || "Gagal mengambil daftar tabel");
    } finally {
      setQueryLoading(false);
    }
  }

  function handleSelectServer(serverId) {
    setSelectedServerId(serverId);
    setDatabases([]);
    setSchemas([]);
    setQueryError("");
    setQueryResult(null);
    setSqlError("");
    setSqlResult(null);
  }

  function handleFillSelect(schema, table) {
    const safeSchema = String(schema).replace(/"/g, '""');
    const safeTable = String(table).replace(/"/g, '""');
    setSqlText(`SELECT * FROM "${safeSchema}"."${safeTable}" LIMIT 50;`);
    setSqlError("");
  }

  async function handleRunSelect(e) {
    e?.preventDefault();
    if (!selectedServerId || !sqlText.trim()) return;
    setSqlLoading(true);
    setSqlError("");
    setSqlResult(null);
    try {
      const res = await runIntegrationSelect(selectedServerId, {
        dbName: dbName.trim() || "postgres",
        sql: sqlText,
        limit: Number(sqlLimit) || 100,
      });
      setSqlResult(res);
    } catch (err) {
      setSqlError(err.message || "Gagal menjalankan query SELECT");
    } finally {
      setSqlLoading(false);
    }
  }

  const anyTesting = servers.some((s) => testingById[s.id]);
  const filteredTables = (queryResult?.tables || []).filter((t) => {
    const q = tableFilter.trim().toLowerCase();
    if (!q) return true;
    return t.name.toLowerCase().includes(q) || t.schema.toLowerCase().includes(q);
  });

  const visibleOtherGroups = OTHER_MENU_GROUPS.map((grp) => ({
    ...grp,
    items: isAdmin ? grp.items : grp.items.filter((it) => !it.adminOnly),
  })).filter((grp) => grp.items.length > 0);
  const allOtherGroups = isAdmin
    ? [...visibleOtherGroups, { group: "Admin", items: [{ id: "server", label: "Server & Query" }] }]
    : visibleOtherGroups;
  const activeOtherItem = allOtherGroups.flatMap((g) => g.items).find((it) => it.id === tab) || null;

  return (
    <div className="flex-1 overflow-y-auto p-2">
      <div className="flex flex-col gap-2">
        <div className="panel relative z-30 px-3 py-2 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="seg">
              <button
                type="button"
                data-on={tab === "history_nataru"}
                onClick={() => {
                  setTab("history_nataru");
                  setMenuOpen(false);
                }}
              >
                History Ops Lilin Jogja
              </button>
              <button
                type="button"
                data-on={tab === "history_nataru_bandung"}
                onClick={() => {
                  setTab("history_nataru_bandung");
                  setMenuOpen(false);
                }}
              >
                History Ops Lilin Bandung
              </button>
              <button
                type="button"
                data-on={tab === "history_nataru_bali"}
                onClick={() => {
                  setTab("history_nataru_bali");
                  setMenuOpen(false);
                }}
              >
                History Ops Lilin Bali
              </button>
              <button
                type="button"
                data-on={tab === "history_nataru_medan"}
                onClick={() => {
                  setTab("history_nataru_medan");
                  setMenuOpen(false);
                }}
              >
                History Ops Lilin Medan
              </button>
              <button
                type="button"
                data-on={tab === "history_nataru_solo"}
                onClick={() => {
                  setTab("history_nataru_solo");
                  setMenuOpen(false);
                }}
              >
                History Ops Lilin Solo
              </button>
            </div>

            <div ref={menuRef} className="relative">
              <button
                type="button"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((v) => !v)}
                className={`h-7 px-3 rounded border text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap ${activeOtherItem
                  ? "border-[#2f6fed]/70 bg-[#243044] text-[#f4f7fb] font-semibold"
                  : "border-[#2a3240] bg-[#0e1218] text-[#9aa7b8] hover:text-white hover:border-[#3b475c]"
                  }`}
              >
                <span>{activeOtherItem ? activeOtherItem.label : "Menu Lainnya"}</span>
                <svg
                  className={`w-3.5 h-3.5 text-[#8b97a8] transition-transform ${menuOpen ? "rotate-180" : ""}`}
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <path
                    fillRule="evenodd"
                    d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
                    clipRule="evenodd"
                  />
                </svg>
              </button>

              {menuOpen && (
                <div className="absolute left-0 mt-1.5 w-60 rounded-md border border-[#334055] bg-[#141922] shadow-xl py-1.5 z-40">
                  {allOtherGroups.map((grp, gIdx) => (
                    <div key={grp.group} className={gIdx > 0 ? "mt-1 pt-1 border-t border-[#232a36]" : ""}>
                      <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#6d788a]">
                        {grp.group}
                      </div>
                      {grp.items.map((item) => {
                        const selected = item.id === tab;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              setTab(item.id);
                              setMenuOpen(false);
                            }}
                            className={`w-full text-left px-3 py-1.5 text-xs flex items-center gap-2 transition-colors ${selected
                              ? "bg-[#243044] text-white font-semibold"
                              : "text-[#c5d0dc] hover:bg-[#1b2230] hover:text-white"
                              }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${selected ? "bg-[#3d7eff]" : "bg-transparent"
                                }`}
                            />
                            <span>{item.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          <span className="text-[11px] text-[#6d788a]">
            {tab === "server" && isAdmin
              ? "Koneksi PostgreSQL, cek tabel, dan query SELECT"
              : tab === "laphar_api"
                ? "Dokumentasi & contoh JSON API Laphar Traffic untuk integrasi pihak lain"
                : tab === "people"
                  ? "Laporan counting Operasi Lilin dan rekap People Mobility per jam"
                  : tab === "people_api"
                    ? "Dokumentasi & contoh JSON API People Mobility untuk integrasi pihak lain"
                    : tab === "sm_analitik"
                      ? "Daftar CCTV semua source SM-* & Kodal"
                      : tab === "sm_analitik_api"
                        ? "Dokumentasi & live test API /get-cctv, /daily/traffic, /daily/people"
                        : tab === "history_nataru"
                          ? "History Ops Lilin Jogja (Operasi Lilin Progo 2024, 2025, 2026)"
                          : tab === "history_nataru_bandung"
                            ? "History Ops Lilin Bandung (Operasi Lilin Lodaya 2025, 2026 — SC Bandung)"
                            : tab === "history_nataru_bali"
                              ? "History Ops Lilin Bali (Operasi Lilin Agung 2023, 2024, 2025, 2026 — Smart Province Bali)"
                              : tab === "history_nataru_medan"
                                ? "History Ops Lilin Medan (Operasi Lilin Toba 2023, 2024, 2025, 2026 — SC Medan)"
                                : tab === "history_nataru_solo"
                                  ? "History Ops Lilin Solo (Operasi Lilin Candi 2023, 2024, 2025, 2026 — SC Solo)"
                                  : tab === "custom_data"
                                    ? "Custom Data Builder — Traffic / People, Harian / Per-Jam, Simpan Preset & Infografis"
                                    : tab === "laphar"
                                      ? "Laporan Traffic per-jam"
                                      : "Laporan Traffic Realtime"}
          </span>
        </div>

        {tab === "laphar_realtime" && <LapharTrafficRealtimePanel />}
        {tab === "laphar" && <LapharTrafficPanel />}
        {isAdmin && tab === "laphar_api" && <LapharTrafficApiPanel />}
        {tab === "history_nataru" && <HistoryNataruJogjaPanel isAdmin={isAdmin} />}
        {tab === "history_nataru_bandung" && <HistoryNataruBandungPanel isAdmin={isAdmin} />}
        {tab === "history_nataru_bali" && <HistoryNataruRegionPanel key="sc-bali" wilayah="sc-bali" isAdmin={isAdmin} />}
        {tab === "history_nataru_medan" && <HistoryNataruRegionPanel key="sc-medan" wilayah="sc-medan" isAdmin={isAdmin} />}
        {tab === "history_nataru_solo" && <HistoryNataruRegionPanel key="sc-solo" wilayah="sc-solo" isAdmin={isAdmin} />}
        {tab === "people" && <PeopleMobilityPanel />}
        {isAdmin && tab === "people_api" && <PeopleMobilityApiPanel />}
        {tab === "sm_analitik" && <SmAnalitikPanel />}
        {isAdmin && tab === "sm_analitik_api" && <SmAnalitikApiPanel />}
        {isAdmin && tab === "custom_data" && <CustomDataPanel />}

        {isAdmin && tab === "server" && (
          <>
            <div className="panel p-4">
              <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
                <h2 className="kicker">Integrasi Server Database</h2>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-[#8b97a8]">{servers.length} server terkonfigurasi</span>
                  {servers.length > 0 && (
                    <button
                      type="button"
                      onClick={handleTestAll}
                      disabled={anyTesting}
                      className="h-7 px-2.5 rounded border border-[#2a3240] bg-[#1a2333] text-xs font-medium text-[#e7edf5] hover:bg-[#243044] disabled:opacity-50"
                    >
                      {anyTesting ? "Menguji..." : "Test Semua"}
                    </button>
                  )}
                </div>
              </div>
              <p className="text-xs text-[#6d788a] mb-3">
                Daftar target server PostgreSQL yang dimuat dari <code className="bg-[#0e1218] px-1 rounded">backend/.env</code> khusus untuk menu Integrasi.
              </p>

              {error && (
                <div className="mb-3 px-3 py-2 rounded border border-red-500/40 bg-red-500/10 text-xs text-red-300">
                  {error}
                </div>
              )}

              {loading ? (
                <div className="text-xs text-[#8b97a8]">Memuat daftar server...</div>
              ) : servers.length === 0 ? (
                <div className="text-xs text-[#6d788a]">Belum ada server integrasi yang dikonfigurasi di .env.</div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {servers.map((srv) => {
                    const testing = Boolean(testingById[srv.id]);
                    const result = resultById[srv.id];
                    const isSelected = selectedServerId === srv.id;
                    return (
                      <div
                        key={srv.id}
                        className={`border rounded p-3 flex flex-col gap-2.5 bg-[#0e1218] ${isSelected ? "border-[#2f6fed]" : "border-[#2a3240]"
                          }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-[#e7edf5] truncate">{srv.name}</span>
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#1a2333] text-[#8b97a8] border border-[#2a3240]">
                            PostgreSQL
                          </span>
                        </div>

                        <dl className="grid grid-cols-[64px_1fr] gap-y-1 text-xs">
                          <dt className="text-[#6d788a]">Host</dt>
                          <dd className="font-mono text-[#c5d0dc]">{srv.host}</dd>
                          <dt className="text-[#6d788a]">Port</dt>
                          <dd className="font-mono text-[#c5d0dc]">{srv.port}</dd>
                          <dt className="text-[#6d788a]">User</dt>
                          <dd className="font-mono text-[#c5d0dc]">{srv.user}</dd>
                        </dl>

                        <div className="mt-auto pt-2 border-t border-[#232a36] flex flex-col gap-2">
                          <div className="flex gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleTest(srv.id)}
                              disabled={testing}
                              className="h-7 flex-1 rounded border border-[#2f6fed]/60 bg-[#1a2333] text-xs font-medium text-[#dce7f7] hover:bg-[#2f6fed] hover:text-white transition-colors disabled:opacity-50"
                            >
                              {testing ? "Menguji..." : "Test Connection"}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSelectServer(srv.id)}
                              className={`h-7 px-2.5 rounded border text-xs font-medium transition-colors ${isSelected
                                ? "border-[#2f6fed] bg-[#2f6fed]/20 text-white"
                                : "border-[#2a3240] bg-[#141922] text-[#8b97a8] hover:text-white"
                                }`}
                            >
                              {isSelected ? "Dipilih" : "Pilih"}
                            </button>
                          </div>

                          {result && (
                            <div
                              className={`text-[11px] px-2 py-1.5 rounded border break-words ${result.berhasil
                                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                                : "border-red-500/40 bg-red-500/10 text-red-300"
                                }`}
                            >
                              {result.pesan}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {servers.length > 0 && (
              <div className="panel p-4">
                <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
                  <h2 className="kicker">Query Testing — Cek Daftar Tabel</h2>
                  <button
                    type="button"
                    onClick={handleLoadDatabases}
                    disabled={!selectedServerId || loadingMeta}
                    className="h-7 px-2.5 rounded border border-[#2a3240] bg-[#1a2333] text-xs text-[#d7dee8] hover:bg-[#243044] disabled:opacity-50"
                  >
                    {loadingMeta ? "Memuat DB & Schema..." : "Muat Daftar DB & Schema"}
                  </button>
                </div>
                <p className="text-xs text-[#6d788a] mb-3">
                  Pilih server lalu masukkan nama database (<code className="bg-[#0e1218] px-1 rounded">db_name</code>) dan nama schema (misal{" "}
                  <code className="bg-[#0e1218] px-1 rounded">sm_master_data</code>; kosongkan schema untuk menampilkan semua schema user).
                </p>

                <form onSubmit={handleQueryTables} className="grid grid-cols-1 md:grid-cols-[1fr_1fr_1fr_auto] gap-2 items-end mb-3">
                  <div>
                    <label className="block text-[11px] text-[#8b97a8] mb-1">Server</label>
                    <select
                      value={selectedServerId}
                      onChange={(e) => handleSelectServer(e.target.value)}
                      className="field"
                    >
                      {servers.map((srv) => (
                        <option key={srv.id} value={srv.id}>
                          {srv.name} ({srv.host}:{srv.port})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] text-[#8b97a8] mb-1">Database (db_name)</label>
                    <div className="flex gap-1">
                      <input
                        list="integration-db-list"
                        value={dbName}
                        onChange={(e) => setDbName(e.target.value)}
                        placeholder="mis. sm_master_data"
                        className="field font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => handleLoadSchemas(dbName)}
                        disabled={!selectedServerId || loadingMeta}
                        title="Muat schema dari database ini"
                        className="px-2 rounded border border-[#2a3240] bg-[#0e1218] text-[11px] text-[#8b97a8] hover:text-white whitespace-nowrap disabled:opacity-50"
                      >
                        Schema
                      </button>
                    </div>
                    <datalist id="integration-db-list">
                      {databases.map((db) => (
                        <option key={db} value={db} />
                      ))}
                    </datalist>
                  </div>

                  <div>
                    <label className="block text-[11px] text-[#8b97a8] mb-1">Schema (opsional)</label>
                    <input
                      list="integration-schema-list"
                      value={schemaName}
                      onChange={(e) => setSchemaName(e.target.value)}
                      placeholder="Semua schema (mis. public)"
                      className="field font-mono"
                    />
                    <datalist id="integration-schema-list">
                      {schemas.map((sc) => (
                        <option key={sc} value={sc} />
                      ))}
                    </datalist>
                  </div>

                  <button
                    type="submit"
                    disabled={!selectedServerId || queryLoading}
                    className="h-[34px] px-4 rounded bg-[#2f6fed] text-xs font-semibold text-white hover:bg-[#3d7eff] disabled:opacity-50 whitespace-nowrap"
                  >
                    {queryLoading ? "Mengecek..." : "Cek Tabel"}
                  </button>
                </form>

                {(databases.length > 0 || schemas.length > 0) && (
                  <div className="flex flex-col gap-1.5 mb-3 text-[11px]">
                    {databases.length > 0 && (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[#6d788a]">DB tersedia:</span>
                        {databases.map((db) => (
                          <button
                            key={db}
                            type="button"
                            onClick={() => {
                              setDbName(db);
                              handleLoadSchemas(db);
                            }}
                            className={`px-1.5 py-0.5 rounded font-mono border ${dbName === db
                              ? "border-[#2f6fed] bg-[#2f6fed]/20 text-white"
                              : "border-[#2a3240] bg-[#0e1218] text-[#8b97a8] hover:text-white"
                              }`}
                          >
                            {db}
                          </button>
                        ))}
                      </div>
                    )}
                    {schemas.length > 0 && (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[#6d788a]">Schema di {dbName || "postgres"}:</span>
                        {schemas.map((sc) => (
                          <button
                            key={sc}
                            type="button"
                            onClick={() => setSchemaName(sc)}
                            className={`px-1.5 py-0.5 rounded font-mono border ${schemaName === sc
                              ? "border-[#2f6fed] bg-[#2f6fed]/20 text-white"
                              : "border-[#2a3240] bg-[#0e1218] text-[#8b97a8] hover:text-white"
                              }`}
                          >
                            {sc}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {queryError && (
                  <div className="mb-3 px-3 py-2 rounded border border-red-500/40 bg-red-500/10 text-xs text-red-300">
                    {queryError}
                  </div>
                )}

                {queryResult && (
                  <div className="border border-[#2a3240] bg-[#0e1218] rounded overflow-hidden">
                    <div className="px-3 py-2 border-b border-[#232a36] flex items-center justify-between gap-2 flex-wrap">
                      <div className="text-xs text-[#c5d0dc]">
                        <span className="font-semibold text-white">{queryResult.server_name}</span>
                        {" · "}
                        <span className="font-mono">{queryResult.db_name}</span>
                        {" / "}
                        <span className="font-mono">{queryResult.schema_name}</span>
                        {" · "}
                        <span className="text-emerald-300 font-medium">{queryResult.count} tabel</span>
                        <span className="text-[#6d788a]"> ({queryResult.latency_ms} ms)</span>
                      </div>
                      {queryResult.tables.length > 0 && (
                        <input
                          value={tableFilter}
                          onChange={(e) => setTableFilter(e.target.value)}
                          placeholder="Filter nama tabel..."
                          className="h-7 px-2 rounded bg-[#141922] border border-[#2a3240] text-xs text-[#e7edf5] focus:outline-none focus:border-[#3d7eff]"
                        />
                      )}
                    </div>

                    {filteredTables.length === 0 ? (
                      <div className="p-3 text-xs text-[#6d788a]">
                        {queryResult.tables.length === 0
                          ? "Tidak ada tabel ditemukan pada database/schema tersebut."
                          : "Tidak ada tabel yang cocok dengan filter."}
                      </div>
                    ) : (
                      <div className="max-h-80 overflow-y-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-[#141922] text-[#8b97a8] sticky top-0">
                            <tr>
                              <th className="px-3 py-2 font-medium w-12">#</th>
                              <th className="px-3 py-2 font-medium">Schema</th>
                              <th className="px-3 py-2 font-medium">Nama Tabel</th>
                              <th className="px-3 py-2 font-medium">Tipe</th>
                              <th className="px-3 py-2 font-medium text-right">Est. Baris</th>
                              <th className="px-3 py-2 font-medium text-right w-24">Aksi</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#1d2430]">
                            {filteredTables.map((tbl, idx) => (
                              <tr key={`${tbl.schema}.${tbl.name}`} className="hover:bg-[#141922]">
                                <td className="px-3 py-1.5 font-mono text-[#6d788a]">{idx + 1}</td>
                                <td className="px-3 py-1.5 font-mono text-[#8b97a8]">{tbl.schema}</td>
                                <td className="px-3 py-1.5 font-mono text-[#e7edf5]">{tbl.name}</td>
                                <td className="px-3 py-1.5 text-[#8b97a8]">{tbl.type}</td>
                                <td className="px-3 py-1.5 font-mono text-right text-[#c5d0dc]">
                                  {new Intl.NumberFormat("id-ID").format(tbl.est_rows)}
                                </td>
                                <td className="px-3 py-1.5 text-right">
                                  <button
                                    type="button"
                                    onClick={() => handleFillSelect(tbl.schema, tbl.name)}
                                    className="px-2 py-0.5 rounded border border-[#2a3240] bg-[#141922] text-[11px] text-[#c5d0dc] hover:border-[#2f6fed] hover:text-white"
                                  >
                                    SELECT
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {servers.length > 0 && (
              <div className="panel p-4">
                <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
                  <h2 className="kicker">Query Testing — Jalankan Query SELECT</h2>
                  <span className="text-[11px] px-2 py-0.5 rounded bg-[#1a2333] text-[#8b97a8] border border-[#2a3240]">
                    Read-Only · Timeout 60s
                  </span>
                </div>
                <p className="text-xs text-[#6d788a] mb-3">
                  Jalankan query <code className="bg-[#0e1218] px-1 rounded">SELECT</code> langsung ke server &amp; database yang dipilih di atas (tekan{" "}
                  <code className="bg-[#0e1218] px-1 rounded">Ctrl+Enter</code> untuk eksekusi cepat).
                </p>

                <form onSubmit={handleRunSelect} className="flex flex-col gap-2.5 mb-3">
                  <div className="grid grid-cols-1 md:grid-cols-[1fr_1fr_140px] gap-2">
                    <div>
                      <label className="block text-[11px] text-[#8b97a8] mb-1">Server</label>
                      <select
                        value={selectedServerId}
                        onChange={(e) => handleSelectServer(e.target.value)}
                        className="field"
                      >
                        {servers.map((srv) => (
                          <option key={srv.id} value={srv.id}>
                            {srv.name} ({srv.host}:{srv.port})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] text-[#8b97a8] mb-1">Database (db_name)</label>
                      <input
                        list="integration-db-list"
                        value={dbName}
                        onChange={(e) => setDbName(e.target.value)}
                        placeholder="postgres"
                        className="field font-mono"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] text-[#8b97a8] mb-1">Batas Baris</label>
                      <select
                        value={sqlLimit}
                        onChange={(e) => setSqlLimit(Number(e.target.value))}
                        className="field"
                      >
                        {[50, 100, 200, 500].map((n) => (
                          <option key={n} value={n}>
                            {n} baris
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] text-[#8b97a8] mb-1">SQL (khusus SELECT)</label>
                    <textarea
                      rows={4}
                      value={sqlText}
                      onChange={(e) => setSqlText(e.target.value)}
                      onKeyDown={(e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                          e.preventDefault();
                          handleRunSelect();
                        }
                      }}
                      placeholder='SELECT * FROM "public"."nama_tabel" LIMIT 50;'
                      className="field font-mono text-xs leading-relaxed resize-y"
                    />
                  </div>

                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="submit"
                      disabled={!selectedServerId || !sqlText.trim() || sqlLoading}
                      className="h-8 px-4 rounded bg-[#2f6fed] text-xs font-semibold text-white hover:bg-[#3d7eff] disabled:opacity-50"
                    >
                      {sqlLoading ? "Menjalankan..." : "Jalankan Query"}
                    </button>
                  </div>
                </form>

                {sqlError && (
                  <div className="mb-3 px-3 py-2 rounded border border-red-500/40 bg-red-500/10 text-xs text-red-300">
                    {sqlError}
                  </div>
                )}

                {sqlResult && (
                  <div className="border border-[#2a3240] bg-[#0e1218] rounded overflow-hidden">
                    <div className="px-3 py-2 border-b border-[#232a36] flex items-center justify-between gap-2 flex-wrap text-xs">
                      <div className="text-[#c5d0dc]">
                        <span className="font-semibold text-white">{sqlResult.server_name}</span>
                        {" · "}
                        <span className="font-mono">{sqlResult.db_name}</span>
                        {" · "}
                        <span className="text-emerald-300 font-medium">{sqlResult.row_count} baris</span>
                        {sqlResult.truncated && (
                          <span className="text-amber-300"> (dibatasi {sqlResult.limit} baris)</span>
                        )}
                        <span className="text-[#6d788a]"> ({sqlResult.latency_ms} ms)</span>
                      </div>
                      <span className="text-[11px] text-[#6d788a]">{sqlResult.columns.length} kolom</span>
                    </div>

                    {sqlResult.columns.length === 0 ? (
                      <div className="p-3 text-xs text-[#6d788a]">Query tidak mengembalikan kolom.</div>
                    ) : sqlResult.rows.length === 0 ? (
                      <div className="p-3 text-xs text-[#6d788a]">0 baris dikembalikan.</div>
                    ) : (
                      <div className="max-h-96 overflow-auto">
                        <table className="w-full text-left text-xs border-collapse">
                          <thead className="bg-[#141922] text-[#8b97a8] sticky top-0">
                            <tr>
                              <th className="px-3 py-2 font-medium w-10 border-b border-[#232a36]">#</th>
                              {sqlResult.columns.map((col, i) => (
                                <th
                                  key={`${col}-${i}`}
                                  className="px-3 py-2 font-mono font-medium whitespace-nowrap border-b border-[#232a36]"
                                >
                                  {col}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#1d2430]">
                            {sqlResult.rows.map((row, rIdx) => (
                              <tr key={rIdx} className="hover:bg-[#141922]">
                                <td className="px-3 py-1.5 font-mono text-[#6d788a] whitespace-nowrap">
                                  {rIdx + 1}
                                </td>
                                {row.map((cell, cIdx) => (
                                  <td
                                    key={cIdx}
                                    className="px-3 py-1.5 font-mono whitespace-nowrap max-w-xs truncate"
                                    title={cell === null ? "NULL" : String(cell)}
                                  >
                                    {cell === null ? (
                                      <span className="italic text-[#6d788a]">NULL</span>
                                    ) : (
                                      <span className="text-[#e7edf5]">{String(cell)}</span>
                                    )}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
