"""Router Custom Data — Builder laporan Traffic & People (Harian / Per-Jam) + CRUD preset Shared/Private."""
from __future__ import annotations

import datetime
import json
import logging
import os
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.auth import require_auth
from app.api.routes_integrations import (
    LAPHAR_DB_NAME,
    LAPHAR_LOCATIONS,
    LAPHAR_SERVER_ID,
    SM_ANALITIK_DB_NAME,
    _BANDUNG_JENIS_OPTIONS,
    _BANDUNG_PEOPLE_CAMS,
    _BANDUNG_TRAFFIC_SPECS,
    _REGION_NATARU_SPECS,
    _connect,
    _find_server,
    _find_table_rowid_bounds,
    _normalize_jenis_kendaraan,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/integrations/custom-data", tags=["custom-data"])

_PRESETS_FILE = Path(__file__).resolve().parent.parent / "data" / "custom_reports.json"
_PRESETS_LOCK = threading.Lock()
_JOGJA_CCTV_CACHE: dict[str, Any] = {}

_WILAYAH_META: dict[str, dict[str, str]] = {
    "sc-jogja": {"label": "Smart Province DIY (Jogja)", "server_id": LAPHAR_SERVER_ID, "table": "summary_traffic_categories"},
    "sc-bandung": {"label": "Smart City Bandung (Jawa Barat)", "server_id": "sm_bandung", "table": "summary_traffic_categories"},
    "sc-bali": {"label": "Smart Province Bali", "server_id": "sm_bali", "table": "summary_traffic_category"},
    "sc-medan": {"label": "Smart City Medan (Sumatera Utara)", "server_id": "sm_medan", "table": "summary_traffic_categories"},
    "sc-solo": {"label": "Smart City Solo (Jawa Tengah)", "server_id": "sm_solo", "table": "summary_traffic_categories"},
}


def _load_presets() -> list[dict[str, Any]]:
    with _PRESETS_LOCK:
        if not _PRESETS_FILE.is_file():
            return []
        try:
            data = json.loads(_PRESETS_FILE.read_text(encoding="utf-8"))
            return data if isinstance(data, list) else []
        except Exception as exc:
            logger.warning("Gagal membaca custom_reports.json: %s", exc)
            return []


def _save_presets(items: list[dict[str, Any]]) -> None:
    with _PRESETS_LOCK:
        _PRESETS_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = _PRESETS_FILE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, _PRESETS_FILE)


def _get_jogja_cctvs() -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    """Ambil daftar 20 CCTV batas provinsi DIY & CCTV People Counting aktif DIY (di-cache di memori)."""
    if _JOGJA_CCTV_CACHE.get("traffic") is not None:
        return _JOGJA_CCTV_CACHE["traffic"], _JOGJA_CCTV_CACHE["people"]

    tr_list: list[dict[str, str]] = []
    pp_list: list[dict[str, str]] = []
    try:
        server = _find_server(LAPHAR_SERVER_ID)
        codes = [c for loc in LAPHAR_LOCATIONS for c in (loc["in_code"], loc["out_code"])]
        with _connect(server, LAPHAR_DB_NAME) as conn:
            with conn.transaction():
                conn.execute("SET LOCAL TRANSACTION READ ONLY")
                conn.execute("SET LOCAL statement_timeout = 12000")
                rows = conn.execute(
                    """
                    SELECT split_part(nama_cctv, ' ', 1) AS code, nama_cctv
                    FROM public.tbl_cctv
                    WHERE split_part(nama_cctv, ' ', 1) = ANY(%s)
                    """,
                    (codes,),
                ).fetchall()
                code_to_name = {str(r[0]): str(r[1]) for r in rows if r[0] and r[1]}
                for loc in LAPHAR_LOCATIONS:
                    if loc["in_code"] in code_to_name:
                        tr_list.append({"key": code_to_name[loc["in_code"]], "label": f"{loc['label']} (IN)", "direction": "IN"})
                    if loc["out_code"] in code_to_name:
                        tr_list.append({"key": code_to_name[loc["out_code"]], "label": f"{loc['label']} (OUT)", "direction": "OUT"})

                p_rows = conn.execute(
                    """
                    SELECT DISTINCT channel_name
                    FROM public.summary_human_body
                    WHERE ctddate >= CURRENT_DATE - INTERVAL '14 days'
                      AND channel_name IS NOT NULL
                    ORDER BY channel_name
                    LIMIT 30
                    """
                ).fetchall()
                for (ch,) in p_rows:
                    if ch:
                        pp_list.append({"key": str(ch), "label": str(ch)})
    except Exception as exc:
        logger.warning("Gagal memuat CCTV Jogja untuk Custom Data: %s", exc)

    if tr_list:
        _JOGJA_CCTV_CACHE["traffic"] = tr_list
        _JOGJA_CCTV_CACHE["people"] = pp_list
    return tr_list, pp_list


def _get_source_cctvs(wilayah: str) -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    wl = (wilayah or "").strip().lower()
    if wl == "sc-jogja":
        return _get_jogja_cctvs()
    if wl == "sc-bandung":
        tr = [{"key": cam, "label": lbl, "direction": d} for lbl, cam, d in _BANDUNG_TRAFFIC_SPECS]
        pp = [{"key": cam, "label": lbl} for lbl, cam in _BANDUNG_PEOPLE_CAMS]
        return tr, pp
    if wl in _REGION_NATARU_SPECS:
        spec = _REGION_NATARU_SPECS[wl]
        tr = [{"key": cam, "label": lbl, "direction": d} for lbl, cam, d in spec["traffic"]]
        pp = [{"key": cam, "label": lbl} for lbl, cam in spec["people"]]
        return tr, pp
    raise HTTPException(status_code=400, detail=f"Wilayah tidak valid: {wilayah}")


class CustomPresetIn(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    data_type: Literal["traffic", "people"] = "traffic"
    wilayah: Literal["sc-jogja", "sc-bandung", "sc-bali", "sc-medan", "sc-solo"] = "sc-jogja"
    start_date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    end_date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    granularity: Literal["daily", "hourly"] = "daily"
    jenis_kendaraan: Optional[str] = None
    cctvs: list[str] = Field(default_factory=list)
    visibility: Literal["shared", "private"] = "shared"


class CustomQueryIn(BaseModel):
    name: Optional[str] = "LAPORAN CUSTOM DATA"
    data_type: Literal["traffic", "people"] = "traffic"
    wilayah: Literal["sc-jogja", "sc-bandung", "sc-bali", "sc-medan", "sc-solo"] = "sc-jogja"
    start_date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    end_date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    granularity: Literal["daily", "hourly"] = "daily"
    jenis_kendaraan: Optional[str] = None
    cctvs: list[str] = Field(default_factory=list)


@router.get("/sources")
def get_custom_data_sources(user: dict = Depends(require_auth)):
    """Daftar 5 wilayah SC beserta list CCTV Traffic & People untuk form Custom Data."""
    out = []
    for wl, meta in _WILAYAH_META.items():
        tr, pp = _get_source_cctvs(wl)
        out.append({
            "wilayah": wl,
            "label": meta["label"],
            "traffic_cctvs": tr,
            "people_cctvs": pp,
        })
    return {
        "sources": out,
        "jenis_options": list(_BANDUNG_JENIS_OPTIONS),
        "current_user": user,
    }


@router.get("/presets")
def list_custom_presets(user: dict = Depends(require_auth)):
    """Daftar preset custom yang dapat dilihat user (semua shared + private milik sendiri)."""
    uname = user["username"]
    is_admin = user["role"] == "admin"
    items = _load_presets()
    visible = []
    for it in items:
        vis = it.get("visibility", "shared")
        owner = it.get("created_by", "")
        if vis == "shared" or owner == uname:
            visible.append({
                **it,
                "can_edit": (owner == uname) or (is_admin and vis == "shared"),
            })
    visible.sort(key=lambda x: x.get("updated_at") or x.get("created_at") or "", reverse=True)
    return {"presets": visible}


@router.post("/presets")
def create_custom_preset(payload: CustomPresetIn, user: dict = Depends(require_auth)):
    now_iso = (datetime.datetime.utcnow() + datetime.timedelta(hours=7)).strftime("%Y-%m-%d %H:%M:%S")
    item = {
        "id": uuid.uuid4().hex[:12],
        "name": payload.name.strip(),
        "data_type": payload.data_type,
        "wilayah": payload.wilayah,
        "start_date": payload.start_date,
        "end_date": payload.end_date,
        "granularity": payload.granularity,
        "jenis_kendaraan": (payload.jenis_kendaraan or "").strip().upper() or "",
        "cctvs": [c.strip() for c in payload.cctvs if c and c.strip()],
        "visibility": payload.visibility,
        "created_by": user["username"],
        "created_at": now_iso,
        "updated_at": now_iso,
    }
    items = _load_presets()
    items.append(item)
    _save_presets(items)
    return {"preset": {**item, "can_edit": True}}


@router.put("/presets/{preset_id}")
def update_custom_preset(preset_id: str, payload: CustomPresetIn, user: dict = Depends(require_auth)):
    uname = user["username"]
    is_admin = user["role"] == "admin"
    items = _load_presets()
    target = next((x for x in items if x.get("id") == preset_id), None)
    if not target:
        raise HTTPException(status_code=404, detail="Preset tidak ditemukan")
    owner = target.get("created_by", "")
    vis = target.get("visibility", "shared")
    if not ((owner == uname) or (is_admin and vis == "shared")):
        raise HTTPException(status_code=403, detail="Tidak memiliki izin mengubah preset ini")

    now_iso = (datetime.datetime.utcnow() + datetime.timedelta(hours=7)).strftime("%Y-%m-%d %H:%M:%S")
    target.update({
        "name": payload.name.strip(),
        "data_type": payload.data_type,
        "wilayah": payload.wilayah,
        "start_date": payload.start_date,
        "end_date": payload.end_date,
        "granularity": payload.granularity,
        "jenis_kendaraan": (payload.jenis_kendaraan or "").strip().upper() or "",
        "cctvs": [c.strip() for c in payload.cctvs if c and c.strip()],
        "visibility": payload.visibility,
        "updated_at": now_iso,
    })
    _save_presets(items)
    return {"preset": {**target, "can_edit": True}}


@router.delete("/presets/{preset_id}")
def delete_custom_preset(preset_id: str, user: dict = Depends(require_auth)):
    uname = user["username"]
    is_admin = user["role"] == "admin"
    items = _load_presets()
    target = next((x for x in items if x.get("id") == preset_id), None)
    if not target:
        raise HTTPException(status_code=404, detail="Preset tidak ditemukan")
    owner = target.get("created_by", "")
    vis = target.get("visibility", "shared")
    if not ((owner == uname) or (is_admin and vis == "shared")):
        raise HTTPException(status_code=403, detail="Tidak memiliki izin menghapus preset ini")

    new_items = [x for x in items if x.get("id") != preset_id]
    _save_presets(new_items)
    return {"deleted": True, "id": preset_id}


def _fmt_date_short_id(d: datetime.date) -> str:
    bln = ["", "Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"]
    return f"{d.day:02d} {bln[d.month]} {d.year}"


@router.post("/query")
def run_custom_data_query(payload: CustomQueryIn, user: dict = Depends(require_auth)):
    """Eksekusi query Custom Data (Traffic / People, Harian / Per-Jam, rentang tanggal bebas)."""
    try:
        start_d = datetime.date.fromisoformat(payload.start_date)
        end_d = datetime.date.fromisoformat(payload.end_date)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Format tanggal harus YYYY-MM-DD") from exc

    if start_d > end_d:
        raise HTTPException(status_code=400, detail="Tanggal mulai tidak boleh melebihi tanggal selesai")

    span_days = (end_d - start_d).days + 1
    if payload.granularity == "hourly" and span_days > 14:
        raise HTTPException(status_code=400, detail="Mode Per-Jam maksimal rentang 14 hari agar query tetap cepat")
    if payload.granularity == "daily" and span_days > 62:
        raise HTTPException(status_code=400, detail="Mode Total Harian maksimal rentang 62 hari")

    wl = payload.wilayah
    meta = _WILAYAH_META[wl]
    tr_all, pp_all = _get_source_cctvs(wl)
    avail = tr_all if payload.data_type == "traffic" else pp_all
    if not avail:
        raise HTTPException(status_code=400, detail=f"Tidak ada CCTV {payload.data_type} terkonfigurasi untuk {meta['label']}")

    selected_set = set(payload.cctvs) if payload.cctvs else None
    locs = [x for x in avail if (selected_set is None or x["key"] in selected_set)]
    if not locs:
        locs = list(avail)

    cam_names = [x["key"] for x in locs]
    cam_dir = {x["key"]: x.get("direction", "IN") for x in locs}
    jn_filter = (payload.jenis_kendaraan or "").strip().upper() or None
    if jn_filter and jn_filter not in _BANDUNG_JENIS_OPTIONS:
        jn_filter = None

    today_d = datetime.date.today()
    eff_end = min(end_d, today_d)
    days_list: list[datetime.date] = []
    cur = start_d
    while cur <= end_d:
        days_list.append(cur)
        cur += datetime.timedelta(days=1)

    started = time.perf_counter()
    server = _find_server(meta["server_id"])
    single_day = (start_d == end_d)

    # Build row buckets
    row_keys: list[tuple[str, str]] = []
    if payload.granularity == "daily":
        for d in days_list:
            row_keys.append((d.isoformat(), _fmt_date_short_id(d)))
    else:
        for d in days_list:
            for h in range(24):
                rk = f"{d.isoformat()}|{h:02d}"
                rl = f"{h:02d}:00 – {(h + 1) % 24:02d}:00" if single_day else f"{_fmt_date_short_id(d)} {h:02d}:00"
                row_keys.append((rk, rl))

    if payload.data_type == "traffic":
        buckets: dict[str, dict[str, Any]] = {
            rk: {
                "row_key": rk,
                "row_label": rl,
                "values": {c: 0 for c in cam_names},
                "jumlah_masuk": 0,
                "jumlah_keluar": 0,
                "total": 0,
            }
            for rk, rl in row_keys
        }
        classes = {"SEPEDA MOTOR": 0, "MOBIL PENUMPANG": 0, "BUS": 0, "MOBIL BARANG": 0}
        by_cam_tot = {c: 0 for c in cam_names}

        try:
            with _connect(server, SM_ANALITIK_DB_NAME) as conn:
                with conn.transaction():
                    conn.execute("SET LOCAL TRANSACTION READ ONLY")
                    conn.execute("SET LOCAL statement_timeout = 90000")

                    if start_d <= eff_end:
                        # Routing otomatis backdate < 2025-03-01 (tbl_traffic_sm / tbl_smart_traffic_history) vs modern (summary_traffic_*)
                        use_legacy_tbl: Optional[str] = None
                        if wl in ("sc-solo", "sc-bali", "sc-medan") and end_d < datetime.date(2025, 3, 1):
                            use_legacy_tbl = "tbl_traffic_sm" if start_d < datetime.date(2024, 12, 1) else "tbl_smart_traffic_history"

                        if use_legacy_tbl:
                            hr_expr = "EXTRACT(HOUR FROM jam)::int" if payload.granularity == "hourly" else "0"
                            rows_db = conn.execute(
                                f"""
                                SELECT
                                    tanggal,
                                    {hr_expr} AS hr,
                                    nama_cctv,
                                    SUM(COALESCE(motor, 0)) AS mot,
                                    SUM(COALESCE(minibus, 0)) AS mob,
                                    SUM(COALESCE(bus, 0)) AS bus,
                                    SUM(COALESCE(truck, 0)) AS trk,
                                    SUM(COALESCE(total, 0)) AS tot
                                FROM public.{use_legacy_tbl}
                                WHERE tanggal BETWEEN %s AND %s
                                  AND nama_cctv = ANY(%s)
                                GROUP BY tanggal, {hr_expr}, nama_cctv
                                """,
                                (start_d, eff_end, cam_names),
                            ).fetchall()
                            for dt_v, hr_v, ch, mot_v, mob_v, bus_v, trk_v, tot_v in rows_db:
                                iso = dt_v.isoformat() if hasattr(dt_v, "isoformat") else str(dt_v)
                                rk = iso if payload.granularity == "daily" else f"{iso}|{int(hr_v or 0):02d}"
                                slot = buckets.get(rk)
                                if not slot or ch not in by_cam_tot:
                                    continue
                                m_i = int(float(mot_v or 0))
                                c_i = int(float(mob_v or 0))
                                b_i = int(float(bus_v or 0))
                                t_i = int(float(trk_v or 0))
                                jmap = {"SEPEDA MOTOR": m_i, "MOBIL PENUMPANG": c_i, "BUS": b_i, "MOBIL BARANG": t_i}
                                if jn_filter:
                                    cnt = jmap.get(jn_filter, 0)
                                    classes[jn_filter] += cnt
                                else:
                                    cnt = int(float(tot_v or 0)) or (m_i + c_i + b_i + t_i)
                                    for jk, jv in jmap.items():
                                        classes[jk] += jv
                                slot["values"][ch] += cnt
                                by_cam_tot[ch] += cnt
                                if cam_dir.get(ch, "IN") == "IN":
                                    slot["jumlah_masuk"] += cnt
                                else:
                                    slot["jumlah_keluar"] += cnt
                                slot["total"] += cnt
                        else:
                            table_name = meta["table"]
                            if start_d == eff_end:
                                s_id, e_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, table_name, start_d)
                            else:
                                s_id, _ = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, table_name, start_d)
                                _, e_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, table_name, eff_end)
                                probe_d = eff_end
                                while e_id is None and probe_d > start_d:
                                    probe_d -= datetime.timedelta(days=1)
                                    _, e_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, table_name, probe_d)

                            if s_id is not None and e_id is not None:
                                pad = 80000
                                hr_expr = (
                                    "COALESCE(NULLIF(split_part(s.ctdtime::text, ':', 1), '')::int, 0)"
                                    if payload.granularity == "hourly"
                                    else "0"
                                )
                                rows_db = conn.execute(
                                    f"""
                                    SELECT
                                        s.ctddate,
                                        {hr_expr} AS hr,
                                        s.channel_name,
                                        COALESCE(m.jenis_kendaraan, 'LAINNYA') AS jenis,
                                        SUM(COALESCE(s.jml, 0)) AS tot
                                    FROM public.{table_name} s
                                    LEFT JOIN public.dahua_car_type d ON d.codetype::text = s.car_type::text
                                    LEFT JOIN public.mstr_jenis_kendaraan m ON m.rowid = d.jenis_kendaraan_id
                                    WHERE s.rowid BETWEEN %s AND %s
                                      AND s.ctddate BETWEEN %s AND %s
                                      AND s.channel_name = ANY(%s)
                                    GROUP BY s.ctddate, {hr_expr}, s.channel_name, COALESCE(m.jenis_kendaraan, 'LAINNYA')
                                    """,
                                    (max(0, s_id - pad), e_id + pad, start_d, eff_end, cam_names),
                                ).fetchall()
                                for dt_v, hr_v, ch, jn_raw, tot_v in rows_db:
                                    iso = dt_v.isoformat() if hasattr(dt_v, "isoformat") else str(dt_v)
                                    rk = iso if payload.granularity == "daily" else f"{iso}|{int(hr_v or 0):02d}"
                                    slot = buckets.get(rk)
                                    if not slot or ch not in by_cam_tot:
                                        continue
                                    norm_j = _normalize_jenis_kendaraan(jn_raw)
                                    if jn_filter and norm_j != jn_filter:
                                        continue
                                    cnt = int(tot_v or 0)
                                    slot["values"][ch] += cnt
                                    by_cam_tot[ch] += cnt
                                    if cam_dir.get(ch, "IN") == "IN":
                                        slot["jumlah_masuk"] += cnt
                                    else:
                                        slot["jumlah_keluar"] += cnt
                                    slot["total"] += cnt
                                    if norm_j and norm_j in classes:
                                        classes[norm_j] += cnt
        except HTTPException:
            raise
        except Exception as exc:
            logger.warning("Custom Data Traffic query error (%s): %s", wl, exc)
            raise HTTPException(status_code=503, detail=f"Gagal memuat Custom Data Traffic {meta['label']}: {exc}") from exc

        rows_out = [buckets[rk] for rk, _ in row_keys]
        tot_in = sum(r["jumlah_masuk"] for r in rows_out)
        tot_out = sum(r["jumlah_keluar"] for r in rows_out)
        grand = tot_in + tot_out
        denom_c = max(1, sum(classes.values()))
        top_locs = sorted(
            [{"key": x["key"], "label": x["label"], "direction": x.get("direction", "IN"), "total": by_cam_tot.get(x["key"], 0)} for x in locs],
            key=lambda z: z["total"],
            reverse=True,
        )
        return {
            "name": payload.name or "LAPORAN CUSTOM TRAFFIC",
            "data_type": "traffic",
            "wilayah": wl,
            "wilayah_label": meta["label"],
            "start_date": start_d.isoformat(),
            "end_date": end_d.isoformat(),
            "granularity": payload.granularity,
            "jenis_kendaraan": jn_filter or "",
            "locations": locs,
            "rows": rows_out,
            "totals": {"by_location": by_cam_tot, "jumlah_masuk": tot_in, "jumlah_keluar": tot_out, "total": grand},
            "summary": {
                "total": grand,
                "masuk": tot_in,
                "keluar": tot_out,
                "selisih": tot_in - tot_out,
                "pct_masuk": round((tot_in / max(1, grand)) * 100.0, 1),
                "pct_keluar": round((tot_out / max(1, grand)) * 100.0, 1),
                "classes": {
                    "motor": classes["SEPEDA MOTOR"],
                    "mobil": classes["MOBIL PENUMPANG"],
                    "bus": classes["BUS"],
                    "truk": classes["MOBIL BARANG"],
                    "pct_motor": round((classes["SEPEDA MOTOR"] / denom_c) * 100.0, 1),
                    "pct_mobil": round((classes["MOBIL PENUMPANG"] / denom_c) * 100.0, 1),
                    "pct_bus": round((classes["BUS"] / denom_c) * 100.0, 1),
                    "pct_truk": round((classes["MOBIL BARANG"] / denom_c) * 100.0, 1),
                },
                "top_locations": top_locs[:5],
            },
            "latency_ms": round((time.perf_counter() - started) * 1000),
        }

    # --- PEOPLE COUNTING ---
    buckets_pp: dict[str, dict[str, Any]] = {
        rk: {
            "row_key": rk,
            "row_label": rl,
            "values": {c: {"pria": 0, "wanita": 0} for c in cam_names},
            "jumlah_pria": 0,
            "jumlah_wanita": 0,
            "total": 0,
        }
        for rk, rl in row_keys
    }
    by_cam_pp = {c: {"pria": 0, "wanita": 0} for c in cam_names}

    try:
        with _connect(server, SM_ANALITIK_DB_NAME) as conn:
            with conn.transaction():
                conn.execute("SET LOCAL TRANSACTION READ ONLY")
                conn.execute("SET LOCAL statement_timeout = 90000")
                if start_d <= eff_end:
                    if start_d == eff_end:
                        ps_id, pe_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, "summary_human_body", start_d)
                    else:
                        ps_id, _ = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, "summary_human_body", start_d)
                        _, pe_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, "summary_human_body", eff_end)
                        probe_p = eff_end
                        while pe_id is None and probe_p > start_d:
                            probe_p -= datetime.timedelta(days=1)
                            _, pe_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, "summary_human_body", probe_p)
                    if ps_id is not None and pe_id is not None:
                        pad = 80000
                        hr_expr = (
                            "COALESCE(NULLIF(split_part(ctdtime::text, ':', 1), '')::int, 0)"
                            if payload.granularity == "hourly"
                            else "0"
                        )
                        p_rows = conn.execute(
                            f"""
                            SELECT
                                ctddate,
                                {hr_expr} AS hr,
                                channel_name,
                                LOWER(COALESCE(gender::text, '')) AS g,
                                SUM(COALESCE(jml, 0)) AS tot
                            FROM public.summary_human_body
                            WHERE rowid BETWEEN %s AND %s
                              AND ctddate BETWEEN %s AND %s
                              AND channel_name = ANY(%s)
                            GROUP BY ctddate, {hr_expr}, channel_name, LOWER(COALESCE(gender::text, ''))
                            """,
                            (max(0, ps_id - pad), pe_id + pad, start_d, eff_end, cam_names),
                        ).fetchall()
                        for dt_v, hr_v, ch, g_v, tot_v in p_rows:
                            iso = dt_v.isoformat() if hasattr(dt_v, "isoformat") else str(dt_v)
                            rk = iso if payload.granularity == "daily" else f"{iso}|{int(hr_v or 0):02d}"
                            slot = buckets_pp.get(rk)
                            if not slot or ch not in by_cam_pp:
                                continue
                            cnt = int(tot_v or 0)
                            if g_v in ("1", "male", "pria", "m", "laki-laki"):
                                slot["values"][ch]["pria"] += cnt
                                by_cam_pp[ch]["pria"] += cnt
                                slot["jumlah_pria"] += cnt
                            else:
                                slot["values"][ch]["wanita"] += cnt
                                by_cam_pp[ch]["wanita"] += cnt
                                slot["jumlah_wanita"] += cnt
                            slot["total"] += cnt
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Custom Data People query error (%s): %s", wl, exc)
        raise HTTPException(status_code=503, detail=f"Gagal memuat Custom Data People {meta['label']}: {exc}") from exc

    rows_out = [buckets_pp[rk] for rk, _ in row_keys]
    tot_p = sum(r["jumlah_pria"] for r in rows_out)
    tot_w = sum(r["jumlah_wanita"] for r in rows_out)
    grand_pp = tot_p + tot_w
    top_pp = sorted(
        [
            {
                "key": x["key"],
                "label": x["label"],
                "pria": by_cam_pp[x["key"]]["pria"],
                "wanita": by_cam_pp[x["key"]]["wanita"],
                "total": by_cam_pp[x["key"]]["pria"] + by_cam_pp[x["key"]]["wanita"],
            }
            for x in locs
        ],
        key=lambda z: z["total"],
        reverse=True,
    )
    return {
        "name": payload.name or "LAPORAN CUSTOM PEOPLE COUNTING",
        "data_type": "people",
        "wilayah": wl,
        "wilayah_label": meta["label"],
        "start_date": start_d.isoformat(),
        "end_date": end_d.isoformat(),
        "granularity": payload.granularity,
        "jenis_kendaraan": "",
        "locations": locs,
        "rows": rows_out,
        "totals": {"by_location": by_cam_pp, "jumlah_pria": tot_p, "jumlah_wanita": tot_w, "total": grand_pp},
        "summary": {
            "total": grand_pp,
            "pria": tot_p,
            "wanita": tot_w,
            "pct_pria": round((tot_p / max(1, grand_pp)) * 100.0, 1) if grand_pp > 0 else 0.0,
            "pct_wanita": round((tot_w / max(1, grand_pp)) * 100.0, 1) if grand_pp > 0 else 0.0,
            "top_locations": top_pp[:5],
        },
        "latency_ms": round((time.perf_counter() - started) * 1000),
    }
