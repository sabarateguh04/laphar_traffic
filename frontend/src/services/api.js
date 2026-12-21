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
