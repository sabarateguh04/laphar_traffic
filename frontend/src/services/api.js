const BASE_URL = "/api";

async function request(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!res.ok) {
    if (res.status === 401 && path !== "/auth/login") {
      window.dispatchEvent(new Event("auth:unauthorized"));
    }
    const body = await res.json().catch(() => ({}));
    throw new Error(body.detail || `Request gagal: ${res.status}`);
  }
  if (res.status === 204) return null;
  return res.json();
}

export const getHealth = () => request("/health");

// ---- Auth ----
export const getAuthMe = () => request("/auth/me");
export const login = (username, password) =>
  request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
export const logout = () => request("/auth/logout", { method: "POST" });

// ---- Integrasi & Laphar Traffic ----
export const getIntegrationServers = () => request("/integrations/servers");
export const testIntegrationServer = (serverId) =>
  request(`/integrations/servers/${encodeURIComponent(serverId)}/test-connection`, {
    method: "POST",
  });
export const getIntegrationDatabases = (serverId) =>
  request(`/integrations/servers/${encodeURIComponent(serverId)}/databases`);
export const getIntegrationSchemas = (serverId, dbName = "postgres") => {
  const params = new URLSearchParams({ db_name: dbName || "postgres" });
  return request(`/integrations/servers/${encodeURIComponent(serverId)}/schemas?${params.toString()}`);
};
export const getIntegrationTables = (serverId, { dbName = "postgres", schemaName = "public" } = {}) =>
  request(`/integrations/servers/${encodeURIComponent(serverId)}/tables`, {
    method: "POST",
    body: JSON.stringify({ db_name: dbName || "postgres", schema_name: schemaName }),
  });
export const runIntegrationSelect = (serverId, { dbName = "postgres", sql, limit = 100 } = {}) =>
  request(`/integrations/servers/${encodeURIComponent(serverId)}/query`, {
    method: "POST",
    body: JSON.stringify({ db_name: dbName || "postgres", sql, limit }),
  });
export const getLapharTraffic = ({ date, jenisKendaraan } = {}) => {
  const params = new URLSearchParams();
  if (date) params.set("date", date);
  if (jenisKendaraan) params.set("jenis_kendaraan", jenisKendaraan);
  const qs = params.toString();
  return request(`/integrations/laphar-traffic${qs ? `?${qs}` : ""}`);
};
export const getLapharTrafficSources = () => request("/integrations/laphar-traffic/sources");
const _HISTORY_MEM_CACHE = new Map();
const _HISTORY_INFLIGHT = new Map();

function _cachedHistoryGet(url, periode, { force = false } = {}) {
  const isBackdate = Boolean(periode && periode !== "2026-2027");
  // Periode 2026-2027 (live) TIDAK di-cache di browser agar selalu realtime saat dibuka / refresh
  if (!isBackdate) {
    return request(url);
  }
  const now = Date.now();
  if (!force) {
    const hit = _HISTORY_MEM_CACHE.get(url);
    if (hit && now - hit.ts < 24 * 60 * 60 * 1000) {
      return Promise.resolve(hit.data);
    }
    const inflight = _HISTORY_INFLIGHT.get(url);
    if (inflight) return inflight;
  }
  const p = request(url)
    .then((data) => {
      _HISTORY_MEM_CACHE.set(url, { ts: Date.now(), data });
      _HISTORY_INFLIGHT.delete(url);
      return data;
    })
    .catch((err) => {
      _HISTORY_INFLIGHT.delete(url);
      throw err;
    });
  _HISTORY_INFLIGHT.set(url, p);
  return p;
}

export const getHistoryNataruJogja = ({ periode, jenisKendaraan, force = false } = {}) => {
  const params = new URLSearchParams();
  if (periode) params.set("periode", periode);
  if (jenisKendaraan) params.set("jenis_kendaraan", jenisKendaraan);
  const qs = params.toString();
  return _cachedHistoryGet(`/integrations/history-nataru-jogja${qs ? `?${qs}` : ""}`, periode, { force });
};
export const getHistoryNataruJogjaPeople = ({ periode, force = false } = {}) => {
  const params = new URLSearchParams();
  if (periode) params.set("periode", periode);
  const qs = params.toString();
  return _cachedHistoryGet(`/integrations/history-nataru-jogja/people${qs ? `?${qs}` : ""}`, periode, { force });
};
export const getHistoryNataruJogjaApi = ({ periode = "all" } = {}) => {
  const params = new URLSearchParams();
  if (periode) params.set("periode", periode);
  return request(`/integrations/history-nataru-jogja/api?${params.toString()}`);
};
export const generateHistoryNataruJogjaInfografis = () =>
  request("/integrations/history-nataru-jogja/infografis", {
    method: "POST",
  });

export const getHistoryNataruBandung = ({ periode, jenisKendaraan, force = false } = {}) => {
  const params = new URLSearchParams();
  if (periode) params.set("periode", periode);
  if (jenisKendaraan) params.set("jenis_kendaraan", jenisKendaraan);
  const qs = params.toString();
  return _cachedHistoryGet(`/integrations/history-nataru-bandung/table${qs ? `?${qs}` : ""}`, periode, { force });
};
export const getHistoryNataruBandungPeople = ({ periode, force = false } = {}) => {
  const params = new URLSearchParams();
  if (periode) params.set("periode", periode);
  const qs = params.toString();
  return _cachedHistoryGet(`/integrations/history-nataru-bandung/people${qs ? `?${qs}` : ""}`, periode, { force });
};
export const getHistoryNataruBandungApi = ({ periode = "all" } = {}) => {
  const params = new URLSearchParams();
  if (periode) params.set("periode", periode);
  return request(`/integrations/history-nataru-bandung/api?${params.toString()}`);
};
export const generateHistoryNataruBandungInfografis = () =>
  request("/integrations/history-nataru-bandung/infografis", {
    method: "POST",
  });

export const getHistoryNataruRegion = ({ wilayah, periode, jenisKendaraan, force = false } = {}) => {
  const params = new URLSearchParams();
  if (wilayah) params.set("wilayah", wilayah);
  if (periode) params.set("periode", periode);
  if (jenisKendaraan) params.set("jenis_kendaraan", jenisKendaraan);
  return _cachedHistoryGet(`/integrations/history-nataru-region/table?${params.toString()}`, periode, { force });
};
export const getHistoryNataruRegionPeople = ({ wilayah, periode, force = false } = {}) => {
  const params = new URLSearchParams();
  if (wilayah) params.set("wilayah", wilayah);
  if (periode) params.set("periode", periode);
  return _cachedHistoryGet(`/integrations/history-nataru-region/people?${params.toString()}`, periode, { force });
};
export const getHistoryNataruRegionApi = ({ wilayah, periode = "all" } = {}) => {
  const params = new URLSearchParams();
  if (wilayah) params.set("wilayah", wilayah);
  if (periode) params.set("periode", periode);
  return request(`/integrations/history-nataru-region/api?${params.toString()}`);
};
export const generateHistoryNataruRegionInfografis = ({ wilayah } = {}) => {
  const params = new URLSearchParams();
  if (wilayah) params.set("wilayah", wilayah);
  return request(`/integrations/history-nataru-region/infografis?${params.toString()}`, {
    method: "POST",
  });
};

// ---- People Mobility (summary_human_body) ----
export const getPeopleMobility = ({ date, gender, category, cctv } = {}) => {
  const params = new URLSearchParams();
  if (date) params.set("date", date);
  if (gender !== undefined && gender !== null && gender !== "") params.set("gender", gender);
  if (category) params.set("category", category);
  if (cctv) params.set("cctv", cctv);
  const qs = params.toString();
  return request(`/integrations/people-mobility${qs ? `?${qs}` : ""}`);
};
export const getPeopleMobilitySources = () => request("/integrations/people-mobility/sources");
export const getPeopleCountingReport = ({ date } = {}) => {
  const params = new URLSearchParams();
  if (date) params.set("date", date);
  const qs = params.toString();
  return request(`/integrations/people-mobility/counting-report${qs ? `?${qs}` : ""}`);
};

// ---- SM-ANALITIK (tbl_cctv join tbl_polda & tbl_polres semua source SM-*) ----
export const getSmAnalitik = ({ serverId } = {}) => {
  const params = new URLSearchParams();
  if (serverId && serverId !== "all") params.set("server_id", serverId);
  const qs = params.toString();
  return request(`/integrations/sm-analitik${qs ? `?${qs}` : ""}`);
};
export const getCctvApiList = ({ wilayah = "all", statusCctv = "all" } = {}) => {
  const params = new URLSearchParams();
  if (wilayah) params.set("wilayah", wilayah);
  if (statusCctv) params.set("status_cctv", statusCctv);
  return request(`/integrations/get-cctv?${params.toString()}`);
};
export const getDailyTraffic = ({ wilayah, namaCctv, tanggal } = {}) => {
  const params = new URLSearchParams();
  if (wilayah) params.set("wilayah", wilayah);
  if (namaCctv) params.set("nama_cctv", namaCctv);
  if (tanggal) params.set("tanggal", tanggal);
  return request(`/integrations/daily/traffic?${params.toString()}`);
};
export const getDailyPeople = ({ wilayah, namaCctv, tanggal } = {}) => {
  const params = new URLSearchParams();
  if (wilayah) params.set("wilayah", wilayah);
  if (namaCctv) params.set("nama_cctv", namaCctv);
  if (tanggal) params.set("tanggal", tanggal);
  return request(`/integrations/daily/people?${params.toString()}`);
};

// ---- Custom Data Builder & Presets ----
export const getCustomDataSources = () => request("/integrations/custom-data/sources");
export const getCustomDataCctvs = (wilayah, dataType = "traffic") =>
  request(
    `/integrations/custom-data/cctvs?wilayah=${encodeURIComponent(wilayah)}&data_type=${encodeURIComponent(dataType)}`
  );
export const getCustomDataPresets = () => request("/integrations/custom-data/presets");
export const createCustomDataPreset = (payload) =>
  request("/integrations/custom-data/presets", {
    method: "POST",
    body: JSON.stringify(payload),
  });
export const updateCustomDataPreset = (id, payload) =>
  request(`/integrations/custom-data/presets/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
export const deleteCustomDataPreset = (id) =>
  request(`/integrations/custom-data/presets/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
export const runCustomDataQuery = (payload) =>
  request("/integrations/custom-data/query", {
    method: "POST",
    body: JSON.stringify(payload),
  });
