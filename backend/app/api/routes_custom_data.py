"""Router Custom Data — Builder laporan Traffic & People (Harian / Per-Jam) dengan Custom Titik/Simpang + semua CCTV hidup/mati + CRUD preset Shared/Private."""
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

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from app.auth import require_admin
from app.api.routes_integrations import (
    LAPHAR_SERVER_ID,
    SM_ANALITIK_DB_NAME,
    _BANDUNG_JENIS_OPTIONS,
    _connect,
    _find_server,
    _find_table_rowid_bounds,
    _normalize_jenis_kendaraan,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/integrations/custom-data", tags=["custom-data"])

_PRESETS_FILE = Path(__file__).resolve().parent.parent / "data" / "custom_reports.json"
_PRESETS_LOCK = threading.Lock()
_ALL_CCTV_CACHE: dict[str, tuple[float, list[dict[str, str]]]] = {}
_CCTV_DISK_CACHE_DIR = Path(__file__).resolve().parent.parent / "data" / "backdate_cache" / "custom_cctvs"
_CCTV_CACHE_TTL_SEC = 6 * 3600.0

_WILAYAH_META: dict[str, dict[str, str]] = {
    "kodal": {"label": "KODAL Korlantas (Nasional)", "server_id": "kodal", "table": "summary_traffic_category"},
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


def _fetch_all_cctvs_for_wilayah(wilayah: str, data_type: str = "traffic") -> list[dict[str, str]]:
    """Ambil daftar CCTV (hidup & mati) yang BENAR-BENAR memiliki data Traffic / People (live + historis), dengan disk cache 6 jam."""
    wl = (wilayah or "").strip().lower()
    dt_kind = "people" if (data_type or "").strip().lower() == "people" else "traffic"
    if wl not in _WILAYAH_META:
        raise HTTPException(status_code=400, detail=f"Wilayah tidak valid: {wilayah}")

    ckey = f"{wl}_{dt_kind}"
    now_m = time.monotonic()
    cached = _ALL_CCTV_CACHE.get(ckey)
    if cached and (now_m - cached[0]) < _CCTV_CACHE_TTL_SEC:
        return cached[1]

    # Cek disk cache (awet lintas restart PM2, refresh tiap 6 jam)
    disk_fp = _CCTV_DISK_CACHE_DIR / f"{ckey}.json"
    if disk_fp.is_file():
        try:
            age = time.time() - disk_fp.stat().st_mtime
            if age < _CCTV_CACHE_TTL_SEC:
                obj = json.loads(disk_fp.read_text(encoding="utf-8"))
                if isinstance(obj, list) and obj:
                    _ALL_CCTV_CACHE[ckey] = (now_m, obj)
                    return obj
        except Exception:
            pass

    meta = _WILAYAH_META[wl]
    server = _find_server(meta["server_id"])
    today_d = datetime.date.today()

    status_map: dict[str, tuple[str, str]] = {}
    recent_set: set[str] = set()
    hist_set: set[str] = set()

    try:
        with _connect(server, SM_ANALITIK_DB_NAME) as conn:
            with conn.transaction():
                conn.execute("SET LOCAL TRANSACTION READ ONLY")
                conn.execute("SET LOCAL statement_timeout = 45000")

                # 1. Status hidup/mati dari tbl_cctv
                c_rows = conn.execute(
                    """
                    SELECT
                        TRIM(nama_cctv) AS nama_cctv,
                        COALESCE(TRIM(status::text), '') AS status,
                        COALESCE(TRIM(jenis_cctv::text), '') AS jenis
                    FROM public.tbl_cctv
                    WHERE nama_cctv IS NOT NULL AND TRIM(nama_cctv) <> ''
                    """
                ).fetchall()
                for nm, st, jn in c_rows:
                    nm_s = str(nm or "").strip()
                    if not nm_s:
                        continue
                    st_l = str(st or "").strip().lower()
                    st_norm = "HIDUP" if st_l in ("hidup", "online", "aktif", "active", "1", "y", "true", "up") else ("MATI" if st_l else "-")
                    status_map[nm_s] = (st_norm, str(jn or "").strip())

                if dt_kind == "traffic":
                    tbl = meta["table"]
                    d_tr = today_d - datetime.timedelta(days=5)
                    s_id, _ = _find_table_rowid_bounds(conn, meta["server_id"], SM_ANALITIK_DB_NAME, tbl, d_tr)
                    if s_id is not None:
                        r_rows = conn.execute(
                            f"SELECT DISTINCT TRIM(channel_name) FROM public.{tbl} WHERE rowid >= %s AND jml > 0",
                            (max(0, s_id - 20000),),
                        ).fetchall()
                        recent_set = {str(r[0]).strip() for r in r_rows if r[0]}
                    has_sm = conn.execute("SELECT to_regclass('public.tbl_traffic_sm')").fetchone()[0]
                    if has_sm:
                        h_rows = conn.execute("SELECT DISTINCT TRIM(nama_cctv) FROM public.tbl_traffic_sm WHERE total > 0").fetchall()
                        hist_set = {str(r[0]).strip() for r in h_rows if r[0]}
                else:
                    d_pp = today_d - datetime.timedelta(days=14)
                    ps_id, _ = _find_table_rowid_bounds(conn, meta["server_id"], SM_ANALITIK_DB_NAME, "summary_human_body", d_pp)
                    if ps_id is not None:
                        p_rows = conn.execute(
                            "SELECT DISTINCT TRIM(channel_name) FROM public.summary_human_body WHERE rowid >= %s AND jml > 0",
                            (max(0, ps_id - 20000),),
                        ).fetchall()
                        recent_set = {str(r[0]).strip() for r in p_rows if r[0]}
    except Exception as exc:
        logger.warning("Gagal memuat daftar CCTV aktif %s (%s): %s", wl, dt_kind, exc)
        raise HTTPException(status_code=503, detail=f"Gagal memuat daftar CCTV {meta['label']}: {exc}") from exc

    all_active = sorted(recent_set | hist_set)
    items: list[dict[str, str]] = []
    for nm_s in all_active:
        st_norm, jn_s = status_map.get(nm_s, ("-", ""))
        src_tag = "LIVE" if nm_s in recent_set else "HISTORIS"
        items.append({
            "key": nm_s,
            "label": nm_s,
            "status": st_norm,
            "jenis": jn_s,
            "data_source": src_tag,
        })

    _ALL_CCTV_CACHE[ckey] = (now_m, items)
    try:
        _CCTV_DISK_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        tmp = disk_fp.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(items, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, disk_fp)
    except Exception:
        pass
    return items


def prewarm_custom_data_cctvs() -> None:
    """Pre-warm daftar CCTV yang memiliki data Traffic & People untuk ke-5 SC."""
    for wl in _WILAYAH_META.keys():
        for dt_kind in ("traffic", "people"):
            try:
                _fetch_all_cctvs_for_wilayah(wl, dt_kind)
                logger.info("[CUSTOM_CCTV_PREWARM] Ready: %s (%s)", wl, dt_kind)
            except Exception as exc:
                logger.warning("[CUSTOM_CCTV_PREWARM] Skip %s (%s): %s", wl, dt_kind, exc)
            time.sleep(0.3)


class CustomGroupIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    in_cctvs: list[str] = Field(default_factory=list)
    out_cctvs: list[str] = Field(default_factory=list)
    cctvs: list[str] = Field(default_factory=list)


class CustomPresetIn(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    data_type: Literal["traffic", "people"] = "traffic"
    wilayah: Literal["kodal", "sc-jogja", "sc-bandung", "sc-bali", "sc-medan", "sc-solo"] = "sc-jogja"
    start_date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    end_date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    granularity: Literal["daily", "hourly"] = "daily"
    jenis_kendaraan: Optional[str] = None
    groups: list[CustomGroupIn] = Field(default_factory=list)
    visibility: Literal["shared", "private"] = "shared"


class CustomQueryIn(BaseModel):
    name: Optional[str] = "LAPORAN CUSTOM DATA"
    data_type: Literal["traffic", "people"] = "traffic"
    wilayah: Literal["kodal", "sc-jogja", "sc-bandung", "sc-bali", "sc-medan", "sc-solo"] = "sc-jogja"
    start_date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    end_date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    granularity: Literal["daily", "hourly"] = "daily"
    jenis_kendaraan: Optional[str] = None
    groups: list[CustomGroupIn] = Field(default_factory=list)


@router.get("/sources")
def get_custom_data_sources(user: dict = Depends(require_admin)):
    """Daftar 5 wilayah SC & opsi jenis kendaraan untuk form Custom Data."""
    return {
        "sources": [{"wilayah": wl, "label": meta["label"]} for wl, meta in _WILAYAH_META.items()],
        "jenis_options": list(_BANDUNG_JENIS_OPTIONS),
        "current_user": user,
    }


@router.get("/cctvs")
def get_custom_data_cctvs(
    wilayah: str = Query(..., description="sc-jogja, sc-bandung, sc-bali, sc-medan, sc-solo"),
    data_type: str = Query(default="traffic", description="traffic atau people"),
    user: dict = Depends(require_admin),
):
    """Ambil daftar CCTV (hidup & mati) yang terverifikasi memiliki data Traffic atau People Counting (live + historis)."""
    items = _fetch_all_cctvs_for_wilayah(wilayah, data_type)
    hidup_cnt = sum(1 for x in items if x["status"] == "HIDUP")
    mati_cnt = sum(1 for x in items if x["status"] == "MATI")
    return {
        "wilayah": wilayah,
        "data_type": data_type,
        "total": len(items),
        "hidup": hidup_cnt,
        "mati": mati_cnt,
        "cctvs": items,
    }


@router.get("/presets")
def list_custom_presets(user: dict = Depends(require_admin)):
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


def _clean_groups(groups: list[CustomGroupIn]) -> list[dict[str, Any]]:
    out = []
    for g in groups:
        nm = (g.name or "").strip()
        if not nm:
            continue
        out.append({
            "name": nm,
            "in_cctvs": [c.strip() for c in g.in_cctvs if c and c.strip()],
            "out_cctvs": [c.strip() for c in g.out_cctvs if c and c.strip()],
            "cctvs": [c.strip() for c in g.cctvs if c and c.strip()],
        })
    return out


@router.post("/presets")
def create_custom_preset(payload: CustomPresetIn, user: dict = Depends(require_admin)):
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
        "groups": _clean_groups(payload.groups),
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
def update_custom_preset(preset_id: str, payload: CustomPresetIn, user: dict = Depends(require_admin)):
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
        "groups": _clean_groups(payload.groups),
        "visibility": payload.visibility,
        "updated_at": now_iso,
    })
    _save_presets(items)
    return {"preset": {**target, "can_edit": True}}


@router.delete("/presets/{preset_id}")
def delete_custom_preset(preset_id: str, user: dict = Depends(require_admin)):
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
def run_custom_data_query(payload: CustomQueryIn, user: dict = Depends(require_admin)):
    """Eksekusi query Custom Data berbasis Custom Titik/Simpang (Traffic IN/OUT atau People)."""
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

    cleaned_groups = _clean_groups(payload.groups)
    if not cleaned_groups:
        raise HTTPException(status_code=400, detail="Tambahkan minimal 1 Titik / Simpang beserta CCTV-nya terlebih dahulu.")

    all_cams_set: set[str] = set()
    for g in cleaned_groups:
        if payload.data_type == "traffic":
            all_cams_set.update(g["in_cctvs"])
            all_cams_set.update(g["out_cctvs"])
        else:
            all_cams_set.update(g["cctvs"])

    cam_names = sorted(all_cams_set)
    if not cam_names:
        raise HTTPException(status_code=400, detail="Pilih minimal 1 CCTV pada Titik / Simpang yang dibuat.")

    wl = payload.wilayah
    meta = _WILAYAH_META[wl]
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

    group_metas = [
        {
            "key": f"grp_{idx}",
            "label": g["name"],
            "in_cctvs": g["in_cctvs"],
            "out_cctvs": g["out_cctvs"],
            "cctvs": g["cctvs"],
        }
        for idx, g in enumerate(cleaned_groups)
    ]

    if payload.data_type == "traffic":
        # Raw counts per (row_key, channel_name)
        raw_counts: dict[str, dict[str, int]] = {rk: {} for rk, _ in row_keys}
        classes = {"SEPEDA MOTOR": 0, "MOBIL PENUMPANG": 0, "BUS": 0, "MOBIL BARANG": 0}

        try:
            with _connect(server, SM_ANALITIK_DB_NAME) as conn:
                with conn.transaction():
                    conn.execute("SET LOCAL TRANSACTION READ ONLY")
                    conn.execute("SET LOCAL statement_timeout = 90000")

                    if start_d <= eff_end:
                        # 1. PRIORITAS UTAMA: cek dulu dari tabel summary_traffic_* (realtime & modern)
                        table_name = meta["table"]
                        dates_with_summary: set[str] = set()
                        if start_d == eff_end:
                            s_id, e_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, table_name, start_d)
                        else:
                            s_id, _ = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, table_name, start_d)
                            _, e_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, table_name, eff_end)
                            probe_d = eff_end
                            while e_id is None and probe_d > start_d:
                                probe_d -= datetime.timedelta(days=1)
                                _, e_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, table_name, probe_d)

                        is_hr = payload.granularity == "hourly"
                        if s_id is not None and e_id is not None:
                            pad = 80000
                            hr_sel = (
                                "COALESCE(NULLIF(split_part(s.ctdtime::text, ':', 1), '')::int, 0) AS hr"
                                if is_hr
                                else "0 AS hr"
                            )
                            hr_grp = (
                                ", COALESCE(NULLIF(split_part(s.ctdtime::text, ':', 1), '')::int, 0)"
                                if is_hr
                                else ""
                            )
                            rows_db = conn.execute(
                                f"""
                                SELECT
                                    s.ctddate,
                                    {hr_sel},
                                    s.channel_name,
                                    COALESCE(m.jenis_kendaraan, 'LAINNYA') AS jenis,
                                    SUM(COALESCE(s.jml, 0)) AS tot
                                FROM public.{table_name} s
                                LEFT JOIN public.dahua_car_type d ON d.codetype::text = s.car_type::text
                                LEFT JOIN public.mstr_jenis_kendaraan m ON m.rowid = d.jenis_kendaraan_id
                                WHERE s.rowid BETWEEN %s AND %s
                                  AND s.ctddate BETWEEN %s AND %s
                                  AND s.channel_name = ANY(%s)
                                GROUP BY s.ctddate{hr_grp}, s.channel_name, COALESCE(m.jenis_kendaraan, 'LAINNYA')
                                """,
                                (max(0, s_id - pad), e_id + pad, start_d, eff_end, cam_names),
                            ).fetchall()
                            for dt_v, hr_v, ch, jn_raw, tot_v in rows_db:
                                iso = dt_v.isoformat() if hasattr(dt_v, "isoformat") else str(dt_v)
                                rk = iso if payload.granularity == "daily" else f"{iso}|{int(hr_v or 0):02d}"
                                rmap = raw_counts.get(rk)
                                if rmap is None:
                                    continue
                                norm_j = _normalize_jenis_kendaraan(jn_raw)
                                if jn_filter and norm_j != jn_filter:
                                    continue
                                cnt = int(tot_v or 0)
                                if cnt > 0:
                                    dates_with_summary.add(iso)
                                rmap[ch] = rmap.get(ch, 0) + cnt
                                if norm_j and norm_j in classes:
                                    classes[norm_j] += cnt

                        # 2. FALLBACK HISTORIS (logic sama dengan tab History Nataru):
                        # Untuk tanggal < hari ini yang belum punya data di summary_traffic_*, cek tbl_smart_traffic_history & tbl_traffic_sm
                        missing_hist_dates = [
                            d for d in days_list
                            if d < today_d and d.isoformat() not in dates_with_summary
                        ]
                        if missing_hist_dates and wl in ("sc-solo", "sc-bali", "sc-medan"):
                            hr_sel_h = "EXTRACT(HOUR FROM jam)::int AS hr" if is_hr else "0 AS hr"
                            hr_grp_h = ", EXTRACT(HOUR FROM jam)::int" if is_hr else ""
                            for leg_tbl, date_subset in (
                                ("tbl_smart_traffic_history", [d for d in missing_hist_dates if d >= datetime.date(2024, 12, 1)]),
                                ("tbl_traffic_sm", [d for d in missing_hist_dates if d < datetime.date(2024, 12, 1)]),
                            ):
                                if not date_subset:
                                    continue
                                has_leg = conn.execute("SELECT to_regclass(%s)", (f"public.{leg_tbl}",)).fetchone()[0]
                                if not has_leg:
                                    continue
                                d_min, d_max = min(date_subset), max(date_subset)
                                allowed_iso = {d.isoformat() for d in date_subset}
                                rows_h = conn.execute(
                                    f"""
                                    SELECT
                                        tanggal,
                                        {hr_sel_h},
                                        nama_cctv,
                                        SUM(COALESCE(motor, 0)) AS mot,
                                        SUM(COALESCE(minibus, 0)) AS mob,
                                        SUM(COALESCE(bus, 0)) AS bus,
                                        SUM(COALESCE(truck, 0)) AS trk,
                                        SUM(COALESCE(total, 0)) AS tot
                                    FROM public.{leg_tbl}
                                    WHERE tanggal BETWEEN %s AND %s
                                      AND nama_cctv = ANY(%s)
                                    GROUP BY tanggal{hr_grp_h}, nama_cctv
                                    """,
                                    (d_min, d_max, cam_names),
                                ).fetchall()
                                for dt_v, hr_v, ch, mot_v, mob_v, bus_v, trk_v, tot_v in rows_h:
                                    iso = dt_v.isoformat() if hasattr(dt_v, "isoformat") else str(dt_v)
                                    if iso not in allowed_iso:
                                        continue
                                    rk = iso if payload.granularity == "daily" else f"{iso}|{int(hr_v or 0):02d}"
                                    rmap = raw_counts.get(rk)
                                    if rmap is None:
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
                                    rmap[ch] = rmap.get(ch, 0) + cnt
        except HTTPException:
            raise
        except Exception as exc:
            logger.warning("Custom Data Traffic query error (%s): %s", wl, exc)
            raise HTTPException(status_code=503, detail=f"Gagal memuat Custom Data Traffic {meta['label']}: {exc}") from exc

        # Aggregate per user-defined Titik/Simpang group
        tot_by_grp = {gm["key"]: {"masuk": 0, "keluar": 0} for gm in group_metas}
        rows_out: list[dict[str, Any]] = []
        tot_in = 0
        tot_out = 0
        for rk, rl in row_keys:
            rmap = raw_counts[rk]
            vals: dict[str, dict[str, int]] = {}
            r_in = 0
            r_out = 0
            for gm in group_metas:
                v_in = sum(rmap.get(c, 0) for c in gm["in_cctvs"])
                v_out = sum(rmap.get(c, 0) for c in gm["out_cctvs"])
                vals[gm["key"]] = {"masuk": v_in, "keluar": v_out}
                tot_by_grp[gm["key"]]["masuk"] += v_in
                tot_by_grp[gm["key"]]["keluar"] += v_out
                r_in += v_in
                r_out += v_out
            tot_in += r_in
            tot_out += r_out
            rows_out.append({
                "row_key": rk,
                "row_label": rl,
                "values": vals,
                "jumlah_masuk": r_in,
                "jumlah_keluar": r_out,
                "total": r_in + r_out,
            })

        grand = tot_in + tot_out
        denom_c = max(1, sum(classes.values()))
        top_locs = sorted(
            [
                {
                    "key": gm["key"],
                    "label": gm["label"],
                    "masuk": tot_by_grp[gm["key"]]["masuk"],
                    "keluar": tot_by_grp[gm["key"]]["keluar"],
                    "total": tot_by_grp[gm["key"]]["masuk"] + tot_by_grp[gm["key"]]["keluar"],
                }
                for gm in group_metas
            ],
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
            "locations": group_metas,
            "rows": rows_out,
            "totals": {"by_location": tot_by_grp, "jumlah_masuk": tot_in, "jumlah_keluar": tot_out, "total": grand},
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
    raw_pp: dict[str, dict[str, dict[str, int]]] = {rk: {} for rk, _ in row_keys}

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
                        is_hr = payload.granularity == "hourly"
                        hr_sel = (
                            "COALESCE(NULLIF(split_part(ctdtime::text, ':', 1), '')::int, 0) AS hr"
                            if is_hr
                            else "0 AS hr"
                        )
                        hr_grp = (
                            ", COALESCE(NULLIF(split_part(ctdtime::text, ':', 1), '')::int, 0)"
                            if is_hr
                            else ""
                        )
                        p_rows = conn.execute(
                            f"""
                            SELECT
                                ctddate,
                                {hr_sel},
                                channel_name,
                                LOWER(COALESCE(gender::text, '')) AS g,
                                SUM(COALESCE(jml, 0)) AS tot
                            FROM public.summary_human_body
                            WHERE rowid BETWEEN %s AND %s
                              AND ctddate BETWEEN %s AND %s
                              AND channel_name = ANY(%s)
                            GROUP BY ctddate{hr_grp}, channel_name, LOWER(COALESCE(gender::text, ''))
                            """,
                            (max(0, ps_id - pad), pe_id + pad, start_d, eff_end, cam_names),
                        ).fetchall()
                        for dt_v, hr_v, ch, g_v, tot_v in p_rows:
                            iso = dt_v.isoformat() if hasattr(dt_v, "isoformat") else str(dt_v)
                            rk = iso if payload.granularity == "daily" else f"{iso}|{int(hr_v or 0):02d}"
                            rmap = raw_pp.get(rk)
                            if rmap is None:
                                continue
                            slot = rmap.setdefault(ch, {"pria": 0, "wanita": 0})
                            cnt = int(tot_v or 0)
                            if g_v in ("1", "male", "pria", "m", "laki-laki"):
                                slot["pria"] += cnt
                            else:
                                slot["wanita"] += cnt
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Custom Data People query error (%s): %s", wl, exc)
        raise HTTPException(status_code=503, detail=f"Gagal memuat Custom Data People {meta['label']}: {exc}") from exc

    tot_by_grp_pp = {gm["key"]: {"pria": 0, "wanita": 0} for gm in group_metas}
    rows_out_pp: list[dict[str, Any]] = []
    tot_p = 0
    tot_w = 0
    for rk, rl in row_keys:
        rmap = raw_pp[rk]
        vals_pp: dict[str, dict[str, int]] = {}
        r_p = 0
        r_w = 0
        for gm in group_metas:
            vp = sum((rmap.get(c) or {}).get("pria", 0) for c in gm["cctvs"])
            vw = sum((rmap.get(c) or {}).get("wanita", 0) for c in gm["cctvs"])
            vals_pp[gm["key"]] = {"pria": vp, "wanita": vw}
            tot_by_grp_pp[gm["key"]]["pria"] += vp
            tot_by_grp_pp[gm["key"]]["wanita"] += vw
            r_p += vp
            r_w += vw
        tot_p += r_p
        tot_w += r_w
        rows_out_pp.append({
            "row_key": rk,
            "row_label": rl,
            "values": vals_pp,
            "jumlah_pria": r_p,
            "jumlah_wanita": r_w,
            "total": r_p + r_w,
        })

    grand_pp = tot_p + tot_w
    top_pp = sorted(
        [
            {
                "key": gm["key"],
                "label": gm["label"],
                "pria": tot_by_grp_pp[gm["key"]]["pria"],
                "wanita": tot_by_grp_pp[gm["key"]]["wanita"],
                "total": tot_by_grp_pp[gm["key"]]["pria"] + tot_by_grp_pp[gm["key"]]["wanita"],
            }
            for gm in group_metas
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
        "locations": group_metas,
        "rows": rows_out_pp,
        "totals": {"by_location": tot_by_grp_pp, "jumlah_pria": tot_p, "jumlah_wanita": tot_w, "total": grand_pp},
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
