"""Endpoint menu Integrasi — daftar server PostgreSQL dari .env, test koneksi, query testing, dan laphar traffic."""
import asyncio
import concurrent.futures
import datetime
import decimal
import hashlib
import json
import logging
import os
import re
import shutil
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Optional

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from app.auth import require_admin
from app.config import settings

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/integrations", tags=["integrations"])


class TableListRequest(BaseModel):
    db_name: str = "postgres"
    schema_name: Optional[str] = "public"


class SelectQueryRequest(BaseModel):
    db_name: str = "postgres"
    sql: str
    limit: int = 100


LAPHAR_SERVER_ID = "sm_jogja"
LAPHAR_DB_NAME = "sm_master_data"
LAPHAR_LOCATIONS = [
    {"key": "sp_prambanan", "label": "SP PRAMBANAN", "in_code": "CTV002", "out_code": "CTV145"},
    {"key": "sp_tempel", "label": "SP TEMPEL", "in_code": "CTV456", "out_code": "CTV457"},
    {"key": "sp_kikis", "label": "SP KIKIS", "in_code": "CTV152", "out_code": "CTV161"},
    {"key": "congot_temon", "label": "CONGOT, TEMON", "in_code": "CTV004", "out_code": "CTV135"},
    {"key": "sindutan_temon", "label": "SINDUTAN, TEMON", "in_code": "CTV102", "out_code": "CTV137"},
    {"key": "samudera_raksa", "label": "SAMUDERA RAKSA, KALIBAWANG", "in_code": "CTV155", "out_code": "CTV158"},
    {"key": "gedangsari", "label": "GEDANGSARI", "in_code": "CTV526", "out_code": "CTV531"},
    {"key": "ngawen", "label": "NGAWEN", "in_code": "CTV528", "out_code": "CTV527"},
    {"key": "semin", "label": "SEMIN", "in_code": "CTV006", "out_code": "CTV139"},
    {"key": "rongkop", "label": "RONGKOP", "in_code": "CTV005", "out_code": "CTV138"},
]
LAPHAR_CODES = [c for loc in LAPHAR_LOCATIONS for c in (loc["in_code"], loc["out_code"])]


_DANGEROUS_KEYWORDS_RE = re.compile(
    r"\b(insert|update|delete|drop|alter|truncate|create|grant|revoke|copy|call|do|execute)\b",
    re.IGNORECASE,
)

_BLOCKED_PG_IDENTIFIERS_RE = re.compile(
    r"\b(pg_shadow|pg_authid|pg_auth_members|pg_user_mappings|pg_foreign_server|pg_roles|"
    r"pg_read_file|pg_read_binary_file|pg_ls_dir|pg_ls_logdir|pg_ls_waldir|pg_ls_tmpdir|"
    r"pg_stat_file|pg_execute_server_program|lo_import|lo_export|lo_get|lo_put|lo_from_bytea|"
    r"dblink|dblink_connect|dblink_exec|set_config|current_setting|pg_reload_conf|"
    r"pg_terminate_backend|pg_cancel_backend|pg_sleep)\b",
    re.IGNORECASE,
)


def _strip_sql_comments_and_strings(sql: str) -> str:
    """Hilangkan komentar dan literal string agar pengecekan ';' / kata kunci akurat."""
    out: list[str] = []
    i = 0
    n = len(sql)
    while i < n:
        ch = sql[i]
        nxt = sql[i + 1] if i + 1 < n else ""
        if ch == "-" and nxt == "-":
            nl = sql.find("\n", i + 2)
            i = n if nl == -1 else nl + 1
            out.append(" ")
        elif ch == "/" and nxt == "*":
            end = sql.find("*/", i + 2)
            i = n if end == -1 else end + 2
            out.append(" ")
        elif ch == "'":
            i += 1
            while i < n:
                if sql[i] == "'" and i + 1 < n and sql[i + 1] == "'":
                    i += 2
                elif sql[i] == "'":
                    i += 1
                    break
                else:
                    i += 1
            out.append("''")
        elif ch == '"':
            i += 1
            while i < n:
                if sql[i] == '"' and i + 1 < n and sql[i + 1] == '"':
                    i += 2
                elif sql[i] == '"':
                    i += 1
                    break
                else:
                    i += 1
            out.append('""')
        else:
            out.append(ch)
            i += 1
    return "".join(out)


def _validate_select_sql(raw_sql: str) -> str:
    sql = (raw_sql or "").strip()
    if not sql:
        raise HTTPException(status_code=400, detail="Query SQL tidak boleh kosong")

    stripped = _strip_sql_comments_and_strings(sql).strip()
    if stripped.endswith(";"):
        stripped = stripped[:-1].strip()
    if ";" in stripped:
        raise HTTPException(status_code=400, detail="Hanya satu statement SELECT yang diizinkan")
    if not re.match(r"^(select|with)\b", stripped, re.IGNORECASE):
        raise HTTPException(status_code=400, detail="Hanya query SELECT (atau WITH ... SELECT) yang diizinkan")
    if _DANGEROUS_KEYWORDS_RE.search(stripped):
        raise HTTPException(status_code=400, detail="Query hanya boleh bersifat read-only (SELECT)")
    if _BLOCKED_PG_IDENTIFIERS_RE.search(stripped):
        raise HTTPException(status_code=400, detail="Query mengakses fungsi atau tabel sistem yang dibatasi")

    # Hapus ';' paling akhir pada SQL asli jika ada
    if sql.endswith(";"):
        sql = sql[:-1].strip()
    return sql


def _json_cell(val: Any) -> Any:
    if val is None or isinstance(val, (bool, int, float, str)):
        return val
    if isinstance(val, decimal.Decimal):
        return float(val)
    if isinstance(val, (datetime.datetime, datetime.date, datetime.time)):
        return val.isoformat()
    if isinstance(val, (uuid.UUID,)):
        return str(val)
    if isinstance(val, (bytes, bytearray, memoryview)):
        return f"<{len(val)} bytes>"
    if isinstance(val, (dict, list)):
        return json.dumps(val, ensure_ascii=False, default=str)
    return str(val)


def _find_server(server_id: str) -> dict:
    for server in settings.INTEGRATION_PG_SERVERS:
        if server["id"] == server_id:
            return server
    raise HTTPException(status_code=404, detail="Server integrasi tidak ditemukan")


def _close_db(conn) -> None:
    """Tutup koneksi PostgreSQL segera, termasuk saat query gagal di tengah jalan."""
    if conn is None:
        return
    try:
        if not conn.closed:
            conn.close()
    except Exception:
        pass


_BACKDATE_CACHE_DIR = Path(__file__).resolve().parent.parent / "data" / "backdate_cache"
_MEM_BACKDATE_CACHE: dict[str, dict[str, Any]] = {}
_LIVE_TTL_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_CACHE_META_LOCK = threading.Lock()
_INFLIGHT_LOCKS: dict[str, threading.Lock] = {}


def _get_inflight_lock(full_key: str) -> threading.Lock:
    with _CACHE_META_LOCK:
        lock = _INFLIGHT_LOCKS.get(full_key)
        if lock is None:
            lock = threading.Lock()
            _INFLIGHT_LOCKS[full_key] = lock
        return lock


def _backdate_cache_file(namespace: str, key: str) -> Path:
    safe_ns = re.sub(r"[^a-z0-9_-]+", "_", namespace.lower()).strip("_") or "default"
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()[:24]
    safe_prefix = re.sub(r"[^a-z0-9_-]+", "_", key.lower()).strip("_")[:48]
    fname = f"{safe_prefix}_{digest}.json" if safe_prefix else f"{digest}.json"
    return _BACKDATE_CACHE_DIR / safe_ns / fname


def _read_backdate_cache(namespace: str, key: str) -> Optional[dict[str, Any]]:
    full_key = f"{namespace}:{key}"
    cached = _MEM_BACKDATE_CACHE.get(full_key)
    if cached is not None:
        return {**cached, "latency_ms": 0, "cached": True}
    fpath = _backdate_cache_file(namespace, key)
    if not fpath.is_file():
        return None
    try:
        payload = json.loads(fpath.read_text(encoding="utf-8"))
        if isinstance(payload, dict):
            _MEM_BACKDATE_CACHE[full_key] = payload
            return {**payload, "latency_ms": 0, "cached": True}
    except Exception as exc:
        logger.warning("Gagal membaca backdate cache %s: %s", fpath, exc)
    return None


def _write_backdate_cache(namespace: str, key: str, payload: dict[str, Any]) -> None:
    full_key = f"{namespace}:{key}"
    stored = {**payload, "cached": True}
    _MEM_BACKDATE_CACHE[full_key] = stored
    try:
        fpath = _backdate_cache_file(namespace, key)
        fpath.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = fpath.with_suffix(".json.tmp")
        tmp_path.write_text(json.dumps(stored, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp_path, fpath)
    except Exception as exc:
        logger.warning("Gagal menyimpan backdate cache %s:%s: %s", namespace, key, exc)


def _cached_fetch(
    namespace: str,
    key: str,
    is_backdate: bool,
    compute_fn,
    live_ttl_sec: float = 15.0,
) -> dict[str, Any]:
    """Ambil data dengan persistent disk cache untuk backdate dan TTL+singleflight untuk live."""
    full_key = f"{namespace}:{key}"
    if is_backdate:
        hit = _read_backdate_cache(namespace, key)
        if hit is not None:
            return hit
    elif live_ttl_sec > 0:
        entry = _LIVE_TTL_CACHE.get(full_key)
        if entry and (time.monotonic() - entry[0]) < live_ttl_sec:
            return {**entry[1], "cached": True}

    lock = _get_inflight_lock(full_key)
    with lock:
        if is_backdate:
            hit = _read_backdate_cache(namespace, key)
            if hit is not None:
                return hit
        elif live_ttl_sec > 0:
            entry = _LIVE_TTL_CACHE.get(full_key)
            if entry and (time.monotonic() - entry[0]) < live_ttl_sec:
                return {**entry[1], "cached": True}

        result = compute_fn()
        if is_backdate:
            _write_backdate_cache(namespace, key, result)
        elif live_ttl_sec > 0:
            _LIVE_TTL_CACHE[full_key] = (time.monotonic(), result)
        return result


@contextmanager
def _connect(server: dict, dbname: str = "postgres"):
    """Buka 1 koneksi PostgreSQL (timeout 15s + retry 1x) dan selalu tutup begitu blok selesai."""
    conn = None
    last_exc: Optional[Exception] = None
    for attempt in range(2):
        try:
            conn = psycopg.connect(
                host=server["host"],
                port=server["port"],
                user=server["user"],
                password=server["password"],
                dbname=dbname or "postgres",
                connect_timeout=15,
                keepalives=1,
                keepalives_idle=30,
                keepalives_interval=10,
                keepalives_count=3,
            )
            last_exc = None
            break
        except psycopg.OperationalError as exc:
            last_exc = exc
            if attempt == 0:
                time.sleep(0.5)
    if last_exc is not None:
        raise last_exc
    try:
        yield conn
    finally:
        _close_db(conn)


def _raw_err(exc: Exception) -> str:
    text = str(exc).strip()
    return text.splitlines()[0] if text else "Koneksi gagal"


def _short_err(exc: Exception) -> str:
    text = _raw_err(exc)
    low = text.lower()
    if "canceling statement due to statement timeout" in low:
        return "Query dibatalkan karena melebihi batas waktu. Tabel besar bisa lebih lama saat data belum ada di cache server."
    if "connection timeout expired" in low or "timeout expired" in low:
        return "Koneksi database timeout. Server tidak merespons tepat waktu, atau slot koneksi PostgreSQL sedang penuh."
    if "too many connections" in low or "remaining connection slots" in low or "too many clients" in low:
        return "Koneksi database penuh (max connections PostgreSQL). Coba lagi beberapa saat."
    if "connection refused" in low:
        return "Koneksi database ditolak. Server PostgreSQL tidak dapat dihubungi."
    if "could not connect" in low or "connection failed" in low:
        return "Gagal terhubung ke database. Periksa jaringan atau status server PostgreSQL."
    return text


def _public_db_detail(exc: Exception, fallback: str) -> str:
    mapped = _short_err(exc)
    if mapped != _raw_err(exc):
        return mapped
    return fallback


@router.get("/servers", dependencies=[Depends(require_admin)])
def list_integration_servers():
    """Daftar server PostgreSQL dari .env untuk menu Integrasi (tanpa password)."""
    return [
        {
            "id": s["id"],
            "name": s["name"],
            "user": s["user"],
            "host": s["host"],
            "port": s["port"],
        }
        for s in settings.INTEGRATION_PG_SERVERS
    ]


@router.post("/servers/{server_id}/test-connection", dependencies=[Depends(require_admin)])
def test_integration_server_connection(server_id: str):
    """Uji koneksi TCP + autentikasi PostgreSQL ke server integrasi terpilih."""
    server = _find_server(server_id)
    started = time.perf_counter()
    try:
        with _connect(server, "postgres") as conn:
            conn.execute("SELECT 1").fetchone()
        latency_ms = round((time.perf_counter() - started) * 1000)
        return {
            "berhasil": True,
            "pesan": f"Koneksi berhasil ({latency_ms} ms)",
            "latency_ms": latency_ms,
        }
    except Exception as exc:
        return {
            "berhasil": False,
            "pesan": _short_err(exc),
            "latency_ms": None,
        }


@router.get("/servers/{server_id}/databases", dependencies=[Depends(require_admin)])
def list_server_databases(server_id: str):
    """Ambil daftar database non-template pada server PostgreSQL terpilih."""
    server = _find_server(server_id)
    try:
        with _connect(server, "postgres") as conn:
            rows = conn.execute(
                "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname"
            ).fetchall()
        return {"databases": [r[0] for r in rows]}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=_short_err(exc)) from exc


@router.get("/servers/{server_id}/schemas", dependencies=[Depends(require_admin)])
def list_server_schemas(
    server_id: str,
    db_name: str = Query("postgres", description="Nama database tujuan"),
):
    """Ambil daftar schema user pada database terpilih."""
    server = _find_server(server_id)
    target_db = (db_name or "postgres").strip() or "postgres"
    try:
        with _connect(server, target_db) as conn:
            rows = conn.execute(
                """
                SELECT schema_name
                FROM information_schema.schemata
                WHERE schema_name NOT LIKE 'pg\\_%%' ESCAPE '\\'
                  AND schema_name <> 'information_schema'
                ORDER BY schema_name
                """
            ).fetchall()
        return {"db_name": target_db, "schemas": [r[0] for r in rows]}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=_short_err(exc)) from exc


@router.post("/servers/{server_id}/tables", dependencies=[Depends(require_admin)])
def list_server_tables(server_id: str, payload: TableListRequest):
    """Daftar tabel pada db_name + schema_name (kosongkan schema_name untuk semua schema user)."""
    server = _find_server(server_id)
    target_db = (payload.db_name or "postgres").strip() or "postgres"
    target_schema = (payload.schema_name or "").strip()

    started = time.perf_counter()
    try:
        with _connect(server, target_db) as conn:
            if target_schema:
                rows = conn.execute(
                    """
                    SELECT
                        t.table_schema,
                        t.table_name,
                        t.table_type,
                        COALESCE(s.n_live_tup, 0) AS est_rows
                    FROM information_schema.tables t
                    LEFT JOIN pg_stat_user_tables s
                      ON s.schemaname = t.table_schema AND s.relname = t.table_name
                    WHERE t.table_schema = %s
                    ORDER BY t.table_schema, t.table_name
                    """,
                    (target_schema,),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT
                        t.table_schema,
                        t.table_name,
                        t.table_type,
                        COALESCE(s.n_live_tup, 0) AS est_rows
                    FROM information_schema.tables t
                    LEFT JOIN pg_stat_user_tables s
                      ON s.schemaname = t.table_schema AND s.relname = t.table_name
                    WHERE t.table_schema NOT LIKE 'pg\\_%%' ESCAPE '\\'
                      AND t.table_schema <> 'information_schema'
                    ORDER BY t.table_schema, t.table_name
                    """
                ).fetchall()
        latency_ms = round((time.perf_counter() - started) * 1000)
        tables = [
            {
                "schema": r[0],
                "name": r[1],
                "type": r[2],
                "est_rows": int(r[3] or 0),
            }
            for r in rows
        ]
        return {
            "server_id": server["id"],
            "server_name": server["name"],
            "db_name": target_db,
            "schema_name": target_schema or "(semua schema user)",
            "latency_ms": latency_ms,
            "count": len(tables),
            "tables": tables,
        }
    except Exception as exc:
        raise HTTPException(status_code=400, detail=_short_err(exc)) from exc


@router.post("/servers/{server_id}/query", dependencies=[Depends(require_admin)])
def run_server_select_query(server_id: str, payload: SelectQueryRequest):
    """Jalankan satu query SELECT read-only ke database terpilih dengan batas baris."""
    server = _find_server(server_id)
    target_db = (payload.db_name or "postgres").strip() or "postgres"
    sql = _validate_select_sql(payload.sql)
    limit = max(1, min(int(payload.limit or 100), 500))

    started = time.perf_counter()
    try:
        with _connect(server, target_db) as conn:
            with conn.transaction():
                conn.execute("SET LOCAL TRANSACTION READ ONLY")
                # Tabel besar di server remote sering butuh >10 dtk saat data belum ada di cache.
                conn.execute("SET LOCAL statement_timeout = 60000")
                cur = conn.execute(sql)
                columns = [desc.name for desc in cur.description] if cur.description else []
                fetched = cur.fetchmany(limit + 1) if columns else []
        latency_ms = round((time.perf_counter() - started) * 1000)
        truncated = len(fetched) > limit
        rows = [[_json_cell(cell) for cell in row] for row in fetched[:limit]]
        return {
            "server_id": server["id"],
            "server_name": server["name"],
            "db_name": target_db,
            "columns": columns,
            "rows": rows,
            "row_count": len(rows),
            "truncated": truncated,
            "limit": limit,
            "latency_ms": latency_ms,
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=400, detail=_short_err(exc)) from exc


def _fetch_laphar_metadata(conn) -> tuple[dict[str, dict[str, Any]], list[str]]:
    """Ambil metadata CCTV batas provinsi dan opsi jenis kendaraan."""
    cctv_rows = conn.execute(
        """
        SELECT split_part(nama_cctv, ' ', 1) AS code, nama_cctv, masuk_prov, keluar_prov
        FROM tbl_cctv
        WHERE split_part(nama_cctv, ' ', 1) = ANY(%s)
        """,
        (LAPHAR_CODES,),
    ).fetchall()
    cctv_by_code = {
        r[0]: {
            "code": r[0],
            "nama_cctv": r[1],
            "masuk_prov": _json_cell(r[2]),
            "keluar_prov": _json_cell(r[3]),
        }
        for r in cctv_rows
    }

    jenis_rows = conn.execute(
        "SELECT DISTINCT jenis_kendaraan FROM mstr_jenis_kendaraan ORDER BY jenis_kendaraan"
    ).fetchall()
    jenis_options = [r[0] for r in jenis_rows if r[0]]
    return cctv_by_code, jenis_options


@router.get("/laphar-traffic/sources")
def get_laphar_traffic_sources():
    """Sumber data, relasi tabel, opsi jenis kendaraan, dan mapping 20 CCTV Laphar Traffic (ringan, tanpa agregasi per jam)."""
    server = _find_server(LAPHAR_SERVER_ID)
    started = time.perf_counter()

    try:
        with _connect(server, LAPHAR_DB_NAME) as conn:
            with conn.transaction():
                conn.execute("SET LOCAL TRANSACTION READ ONLY")
                conn.execute("SET LOCAL statement_timeout = 10000")
                cctv_by_code, jenis_options = _fetch_laphar_metadata(conn)
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Public endpoint DB error (laphar sources): %s", _raw_err(exc))
        raise HTTPException(
            status_code=503,
            detail=_public_db_detail(exc, "Gagal mengambil data dari sumber database"),
        ) from exc

    locations_out = []
    for loc in LAPHAR_LOCATIONS:
        in_info = cctv_by_code.get(loc["in_code"], {})
        out_info = cctv_by_code.get(loc["out_code"], {})
        locations_out.append(
            {
                **loc,
                "in_nama": in_info.get("nama_cctv", loc["in_code"]),
                "in_masuk_prov": in_info.get("masuk_prov"),
                "in_keluar_prov": in_info.get("keluar_prov"),
                "out_nama": out_info.get("nama_cctv", loc["out_code"]),
                "out_masuk_prov": out_info.get("masuk_prov"),
                "out_keluar_prov": out_info.get("keluar_prov"),
            }
        )

    latency_ms = round((time.perf_counter() - started) * 1000)
    return {
        "source": {
            "server_id": server["id"],
            "server_name": server["name"],
            "db_name": LAPHAR_DB_NAME,
            "tables": [
                "summary_traffic_categories",
                "tbl_cctv",
                "dahua_car_type",
                "mstr_jenis_kendaraan",
            ],
            "relation": "summary_traffic_categories.channel_name = tbl_cctv.nama_cctv",
        },
        "jenis_options": jenis_options,
        "total_locations": len(locations_out),
        "total_cctv": len(LAPHAR_CODES),
        "locations": locations_out,
        "latency_ms": latency_ms,
    }


@router.get("/laphar-traffic")
def get_laphar_traffic(
    date: Optional[str] = Query(None, description="Tanggal YYYY-MM-DD (default hari ini)"),
    jenis_kendaraan: Optional[str] = Query(None, description="Filter jenis kendaraan dari mstr_jenis_kendaraan"),
):
    """Laporan Harian Traffic batas provinsi DIY dari SM Jogja -> sm_master_data."""
    server = _find_server(LAPHAR_SERVER_ID)
    if date:
        try:
            target_date = datetime.date.fromisoformat(date.strip())
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Format tanggal harus YYYY-MM-DD") from exc
    else:
        target_date = datetime.date.today()

    jenis_filter = (jenis_kendaraan or "").strip() or None
    started = time.perf_counter()

    try:
        with _connect(server, LAPHAR_DB_NAME) as conn:
            with conn.transaction():
                conn.execute("SET LOCAL TRANSACTION READ ONLY")
                conn.execute("SET LOCAL statement_timeout = 15000")

                cctv_by_code, jenis_options = _fetch_laphar_metadata(conn)

                params: list[Any] = [target_date, LAPHAR_CODES]
                jenis_sql = ""
                if jenis_filter:
                    jenis_sql = " AND m.jenis_kendaraan = %s"
                    params.append(jenis_filter)

                agg_rows = conn.execute(
                    f"""
                    SELECT
                        EXTRACT(HOUR FROM s.ctdtime)::int AS jam_ke,
                        split_part(c.nama_cctv, ' ', 1) AS code,
                        COALESCE(SUM(s.jml), 0)::bigint AS total
                    FROM summary_traffic_categories s
                    INNER JOIN tbl_cctv c ON c.nama_cctv = s.channel_name
                    LEFT JOIN dahua_car_type d ON d.codetype = s.car_type
                    LEFT JOIN mstr_jenis_kendaraan m ON m.rowid = d.jenis_kendaraan_id
                    WHERE s.ctddate = %s
                      AND split_part(c.nama_cctv, ' ', 1) = ANY(%s)
                      {jenis_sql}
                    GROUP BY jam_ke, code
                    """,
                    params,
                ).fetchall()
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Public endpoint DB error (laphar counting): %s", _raw_err(exc))
        raise HTTPException(
            status_code=503,
            detail=_public_db_detail(exc, "Gagal mengambil data dari sumber database"),
        ) from exc

    counts: dict[tuple[int, str], int] = {
        (int(jam), code): int(total or 0) for jam, code, total in agg_rows
    }

    rows: list[dict[str, Any]] = []
    totals_by_loc = {loc["key"]: {"masuk": 0, "keluar": 0} for loc in LAPHAR_LOCATIONS}
    grand_masuk = 0
    grand_keluar = 0

    for hour in range(24):
        next_hour = hour + 1
        jam_label = f"{hour:02d}.00-{next_hour:02d}.00"
        values: dict[str, dict[str, int]] = {}
        row_masuk = 0
        row_keluar = 0
        for loc in LAPHAR_LOCATIONS:
            m_val = counts.get((hour, loc["in_code"]), 0)
            k_val = counts.get((hour, loc["out_code"]), 0)
            values[loc["key"]] = {"masuk": m_val, "keluar": k_val}
            row_masuk += m_val
            row_keluar += k_val
            totals_by_loc[loc["key"]]["masuk"] += m_val
            totals_by_loc[loc["key"]]["keluar"] += k_val
        grand_masuk += row_masuk
        grand_keluar += row_keluar
        rows.append(
            {
                "hour": hour,
                "jam": jam_label,
                "values": values,
                "jumlah_masuk": row_masuk,
                "jumlah_keluar": row_keluar,
            }
        )

    locations_out = [
        {
            **loc,
            "in_nama": cctv_by_code.get(loc["in_code"], {}).get("nama_cctv", loc["in_code"]),
            "out_nama": cctv_by_code.get(loc["out_code"], {}).get("nama_cctv", loc["out_code"]),
        }
        for loc in LAPHAR_LOCATIONS
    ]

    latency_ms = round((time.perf_counter() - started) * 1000)
    return {
        "server_id": server["id"],
        "server_name": server["name"],
        "db_name": LAPHAR_DB_NAME,
        "date": target_date.isoformat(),
        "jenis_kendaraan": jenis_filter,
        "jenis_options": jenis_options,
        "locations": locations_out,
        "rows": rows,
        "totals": {
            "by_location": totals_by_loc,
            "jumlah_masuk": grand_masuk,
            "jumlah_keluar": grand_keluar,
        },
        "latency_ms": latency_ms,
    }


NATARU_PERIODS: dict[str, dict[str, Any]] = {
    "2024-2025": {
        "key": "2024-2025",
        "label": "OPERASI LILIN 2024",
        "start_date": datetime.date(2024, 12, 28),
        "end_date": datetime.date(2025, 1, 9),
        "table": "summary_traffic_category",
        "fallback_counting_start": datetime.date(2025, 1, 1),
        "fallback_counting_end": datetime.date(2025, 1, 8),
    },
    "2025-2026": {
        "key": "2025-2026",
        "label": "OPERASI LILIN 2025",
        "start_date": datetime.date(2025, 12, 20),
        "end_date": datetime.date(2026, 1, 2),
        "table": "summary_traffic_categories",
    },
    "2026-2027": {
        "key": "2026-2027",
        "label": "OPERASI LILIN 2026",
        "start_date": datetime.date(2026, 12, 23),
        "end_date": datetime.date(2027, 1, 3),
        "table": "summary_traffic_categories",
    },
}


@router.get("/history-nataru-jogja")
def get_history_nataru_jogja(
    periode: str = Query("2025-2026", description="Periode Operasi Lilin: 2024-2025, 2025-2026, atau 2026-2027"),
    jenis_kendaraan: Optional[str] = Query(None, description="Filter jenis kendaraan dari mstr_jenis_kendaraan"),
):
    """Rekap harian History Nataru Jogja sesuai periode Operasi Lilin untuk 20 CCTV batas provinsi DIY."""
    period_key = (periode or "2025-2026").strip()
    period_cfg = NATARU_PERIODS.get(period_key)
    if not period_cfg:
        raise HTTPException(
            status_code=400,
            detail=f"Parameter periode '{periode}' tidak valid. Pilihan: {', '.join(NATARU_PERIODS.keys())}",
        )

    jenis_filter = (jenis_kendaraan or "").strip() or None
    cache_key = (
        f"{period_key}__{period_cfg['start_date'].isoformat()}__{period_cfg['end_date'].isoformat()}"
        f"__{jenis_filter or 'all'}"
    )
    return _cached_fetch(
        "history_nataru_jogja",
        cache_key,
        is_backdate=period_cfg["end_date"] < datetime.date.today(),
        compute_fn=lambda: _compute_history_nataru_jogja(period_key, period_cfg, jenis_filter),
        live_ttl_sec=0.0,
    )


def _compute_history_nataru_jogja(
    period_key: str, period_cfg: dict[str, Any], jenis_filter: Optional[str]
) -> dict[str, Any]:
    server = _find_server(LAPHAR_SERVER_ID)
    started = time.perf_counter()

    try:
        # 1. Ambil metadata 20 CCTV & jenis kendaraan dari sm_master_data
        with _connect(server, LAPHAR_DB_NAME) as conn_master:
            with conn_master.transaction():
                conn_master.execute("SET LOCAL TRANSACTION READ ONLY")
                conn_master.execute("SET LOCAL statement_timeout = 15000")
                cctv_by_code, jenis_options = _fetch_laphar_metadata(conn_master)
                name_rows = conn_master.execute(
                    """
                    SELECT split_part(nama_cctv, ' ', 1) AS code, nama_cctv
                    FROM public.tbl_cctv
                    WHERE split_part(nama_cctv, ' ', 1) = ANY(%s)
                    """,
                    (LAPHAR_CODES,),
                ).fetchall()
                car_types_for_jenis: Optional[list[str]] = None
                if jenis_filter:
                    ct_rows = conn_master.execute(
                        """
                        SELECT DISTINCT d.codetype
                        FROM public.dahua_car_type d
                        INNER JOIN public.mstr_jenis_kendaraan m ON m.rowid = d.jenis_kendaraan_id
                        WHERE m.jenis_kendaraan = %s AND d.codetype IS NOT NULL
                        """,
                        (jenis_filter,),
                    ).fetchall()
                    car_types_for_jenis = [r[0] for r in ct_rows if r[0] is not None]

        exact_names = sorted({r[1] for r in name_rows if r[1]})
        tbl_name = period_cfg["table"]
        start_dt = period_cfg["start_date"]
        end_dt = period_cfg["end_date"]
        agg_rows: list[tuple[Any, Any, Any]] = []
        fallback_used = False

        # 2. Query langsung ke sm_integration (tabel asli ber-index ctddate & channel_name)
        if exact_names and (jenis_filter is None or (car_types_for_jenis and len(car_types_for_jenis) > 0)):
            with _connect(server, PEOPLE_DB_NAME) as conn_int:
                with conn_int.transaction():
                    conn_int.execute("SET LOCAL TRANSACTION READ ONLY")
                    conn_int.execute("SET LOCAL statement_timeout = 45000")

                    params: list[Any] = [start_dt, end_dt, exact_names]
                    car_type_sql = ""
                    if car_types_for_jenis is not None:
                        car_type_sql = " AND car_type = ANY(%s)"
                        params.append(car_types_for_jenis)

                    agg_rows = conn_int.execute(
                        f"""
                        SELECT
                            ctddate,
                            split_part(channel_name, ' ', 1) AS code,
                            COALESCE(SUM(jml), 0)::bigint AS total
                        FROM public.{tbl_name}
                        WHERE ctddate BETWEEN %s AND %s
                          AND channel_name = ANY(%s)
                          {car_type_sql}
                        GROUP BY ctddate, split_part(channel_name, ' ', 1)
                        """,
                        params,
                    ).fetchall()

                    # Untuk 2024-2025 tanpa filter jenis kendaraan, lengkapi 1-8 Jan 2025 dari summary_traffic_counting
                    if (
                        jenis_filter is None
                        and "fallback_counting_start" in period_cfg
                        and "fallback_counting_end" in period_cfg
                    ):
                        fb_rows = conn_int.execute(
                            """
                            SELECT
                                ctddate,
                                split_part(channel_name, ' ', 1) AS code,
                                COALESCE(SUM(jml), 0)::bigint AS total
                            FROM public.summary_traffic_counting
                            WHERE ctddate BETWEEN %s AND %s
                              AND channel_name = ANY(%s)
                            GROUP BY ctddate, split_part(channel_name, ' ', 1)
                            """,
                            (
                                period_cfg["fallback_counting_start"],
                                period_cfg["fallback_counting_end"],
                                exact_names,
                            ),
                        ).fetchall()
                        if fb_rows:
                            fallback_used = True
                            agg_rows.extend(fb_rows)
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Public endpoint DB error (history nataru jogja): %s", _raw_err(exc))
        raise HTTPException(
            status_code=503,
            detail=_public_db_detail(exc, "Gagal mengambil data History Nataru Jogja dari sumber database"),
        ) from exc

    counts: dict[tuple[datetime.date, str], int] = {}
    for dt_val, code, total in agg_rows:
        if dt_val is None or not code:
            continue
        key = (dt_val, code)
        counts[key] = counts.get(key, 0) + int(total or 0)

    rows: list[dict[str, Any]] = []
    totals_by_loc = {loc["key"]: {"masuk": 0, "keluar": 0} for loc in LAPHAR_LOCATIONS}
    grand_masuk = 0
    grand_keluar = 0

    cur = start_dt
    day_idx = 1
    while cur <= end_dt:
        values: dict[str, dict[str, int]] = {}
        row_masuk = 0
        row_keluar = 0
        for loc in LAPHAR_LOCATIONS:
            m_val = counts.get((cur, loc["in_code"]), 0)
            k_val = counts.get((cur, loc["out_code"]), 0)
            values[loc["key"]] = {"masuk": m_val, "keluar": k_val}
            row_masuk += m_val
            row_keluar += k_val
            totals_by_loc[loc["key"]]["masuk"] += m_val
            totals_by_loc[loc["key"]]["keluar"] += k_val
        grand_masuk += row_masuk
        grand_keluar += row_keluar
        rows.append(
            {
                "day_index": day_idx,
                "date": cur.isoformat(),
                "values": values,
                "jumlah_masuk": row_masuk,
                "jumlah_keluar": row_keluar,
            }
        )
        cur += datetime.timedelta(days=1)
        day_idx += 1

    locations_out = [
        {
            **loc,
            "in_nama": cctv_by_code.get(loc["in_code"], {}).get("nama_cctv", loc["in_code"]),
            "out_nama": cctv_by_code.get(loc["out_code"], {}).get("nama_cctv", loc["out_code"]),
        }
        for loc in LAPHAR_LOCATIONS
    ]

    periods_meta = [
        {
            "key": p["key"],
            "label": p["label"],
            "start_date": p["start_date"].isoformat(),
            "end_date": p["end_date"].isoformat(),
        }
        for p in NATARU_PERIODS.values()
    ]

    result = {
        "server_id": server["id"],
        "server_name": server["name"],
        "db_name": PEOPLE_DB_NAME,
        "table_name": (
            f"{tbl_name} + summary_traffic_counting (1-8 Jan 2025)" if fallback_used else tbl_name
        ),
        "periode": period_key,
        "periode_label": period_cfg["label"],
        "start_date": start_dt.isoformat(),
        "end_date": end_dt.isoformat(),
        "period_options": periods_meta,
        "jenis_kendaraan": jenis_filter,
        "jenis_options": jenis_options,
        "locations": locations_out,
        "rows": rows,
        "totals": {
            "by_location": totals_by_loc,
            "jumlah_masuk": grand_masuk,
            "jumlah_keluar": grand_keluar,
        },
        "latency_ms": round((time.perf_counter() - started) * 1000),
    }

    return result


def _find_human_body_rowid_range(
    conn, start_date: datetime.date, end_date: datetime.date
) -> tuple[Optional[int], Optional[int]]:
    """Binary search batas rowid untuk rentang [start_date, end_date] pada summary_human_body."""
    bounds = conn.execute("SELECT MIN(rowid), MAX(rowid) FROM summary_human_body").fetchone()
    if not bounds or bounds[0] is None or bounds[1] is None:
        return None, None
    lo, hi = int(bounds[0]), int(bounds[1])

    def first_row_at_or_after(rid: int):
        return conn.execute(
            "SELECT rowid, ctddate FROM summary_human_body WHERE rowid >= %s ORDER BY rowid ASC LIMIT 1",
            (rid,),
        ).fetchone()

    # Lower bound: rowid pertama dengan ctddate >= start_date
    l, r = lo, hi
    start_id: Optional[int] = None
    while l <= r:
        mid = (l + r) // 2
        row = first_row_at_or_after(mid)
        if not row:
            break
        rid, dt = int(row[0]), row[1]
        if dt is None or dt < start_date:
            l = max(mid + 1, rid + 1)
        else:
            start_id = rid
            r = mid - 1

    if start_id is None:
        return None, None

    # Upper bound: rowid terakhir sebelum ctddate >= end_date + 1 hari
    after_end = end_date + datetime.timedelta(days=1)
    l, r = start_id, hi
    end_id = hi
    while l <= r:
        mid = (l + r) // 2
        row = first_row_at_or_after(mid)
        if not row:
            break
        rid, dt = int(row[0]), row[1]
        if dt is None or dt < after_end:
            l = max(mid + 1, rid + 1)
        else:
            end_id = rid - 1
            r = mid - 1

    if end_id < start_id:
        return None, None
    return start_id, end_id


@router.get("/history-nataru-jogja/people")
def get_history_nataru_jogja_people(
    periode: str = Query("2025-2026", description="Periode Operasi Lilin: 2024-2025, 2025-2026, atau 2026-2027"),
):
    """Rekap harian History Nataru Jogja (Counting People) untuk 6 lokasi Operasi Lilin."""
    period_key = (periode or "2025-2026").strip()
    period_cfg = NATARU_PERIODS.get(period_key)
    if not period_cfg:
        raise HTTPException(
            status_code=400,
            detail=f"Parameter periode '{periode}' tidak valid. Pilihan: {', '.join(NATARU_PERIODS.keys())}",
        )

    cache_key = (
        f"v2__{period_key}__{period_cfg['start_date'].isoformat()}__{period_cfg['end_date'].isoformat()}"
    )
    return _cached_fetch(
        "history_nataru_jogja_people",
        cache_key,
        is_backdate=period_cfg["end_date"] < datetime.date.today(),
        compute_fn=lambda: _compute_history_nataru_jogja_people(period_key, period_cfg),
        live_ttl_sec=0.0,
    )


def _compute_history_nataru_jogja_people(
    period_key: str, period_cfg: dict[str, Any]
) -> dict[str, Any]:
    server = _find_server(LAPHAR_SERVER_ID)
    started = time.perf_counter()
    start_dt = period_cfg["start_date"]
    end_dt = period_cfg["end_date"]

    try:
        with _connect(server, PEOPLE_DB_NAME) as conn:
            with conn.transaction():
                conn.execute("SET LOCAL TRANSACTION READ ONLY")
                conn.execute("SET LOCAL statement_timeout = 45000")
                start_id, end_id = _find_human_body_rowid_range(conn, start_dt, end_dt)
                agg_rows = []
                if start_id is not None and end_id is not None:
                    pad = 50000
                    agg_rows = conn.execute(
                        """
                        SELECT
                            ctddate,
                            channel_name,
                            COALESCE(gender, '0') AS gender,
                            COALESCE(SUM(jml), 0)::bigint AS total
                        FROM public.summary_human_body
                        WHERE rowid BETWEEN %s AND %s
                          AND ctddate BETWEEN %s AND %s
                          AND gender IN ('1', '2')
                        GROUP BY ctddate, channel_name, COALESCE(gender, '0')
                        """,
                        (max(0, start_id - pad), end_id + pad, start_dt, end_dt),
                    ).fetchall()
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Public endpoint DB error (history nataru people): %s", _raw_err(exc))
        raise HTTPException(
            status_code=503,
            detail=_public_db_detail(exc, "Gagal mengambil data Counting People History Nataru dari database"),
        ) from exc

    cell: dict[tuple[datetime.date, str, str], int] = {}
    channels_by_site: dict[str, set[str]] = {site["key"]: set() for site in COUNTING_REPORT_SITES}

    for dt_val, ch, g_code, total in agg_rows:
        if dt_val is None or not ch:
            continue
        site_key = _assign_counting_site(ch)
        if not site_key:
            continue
        g_norm = str(g_code).strip()
        if g_norm not in ("1", "2"):
            continue
        t_int = int(total or 0)
        channels_by_site[site_key].add(ch)
        if t_int == 0:
            continue
        key = (dt_val, site_key, g_norm)
        cell[key] = cell.get(key, 0) + t_int

    jumlah: dict[str, dict[str, int]] = {
        site["key"]: {"pria": 0, "wanita": 0} for site in COUNTING_REPORT_SITES
    }
    rows: list[dict[str, Any]] = []
    grand_pria = 0
    grand_wanita = 0

    cur = start_dt
    day_idx = 1
    while cur <= end_dt:
        values: dict[str, dict[str, int]] = {}
        row_pria = 0
        row_wanita = 0
        for site in COUNTING_REPORT_SITES:
            p = cell.get((cur, site["key"], "1"), 0)
            w = cell.get((cur, site["key"], "2"), 0)
            values[site["key"]] = {"pria": p, "wanita": w}
            jumlah[site["key"]]["pria"] += p
            jumlah[site["key"]]["wanita"] += w
            row_pria += p
            row_wanita += w
        grand_pria += row_pria
        grand_wanita += row_wanita
        rows.append(
            {
                "day_index": day_idx,
                "date": cur.isoformat(),
                "values": values,
                "jumlah_pria": row_pria,
                "jumlah_wanita": row_wanita,
                "jumlah_total": row_pria + row_wanita,
            }
        )
        cur += datetime.timedelta(days=1)
        day_idx += 1

    total_keseluruhan: dict[str, int] = {
        site["key"]: jumlah[site["key"]]["pria"] + jumlah[site["key"]]["wanita"]
        for site in COUNTING_REPORT_SITES
    }
    locations = [
        {
            "key": site["key"],
            "label": site["label"],
            "color": site["color"],
            "sub_color": site["sub_color"],
            "match": site["match"],
            "cctv_count": len(channels_by_site[site["key"]]),
            "channels": sorted(channels_by_site[site["key"]]),
        }
        for site in COUNTING_REPORT_SITES
    ]

    return {
        "server_id": server["id"],
        "server_name": server["name"],
        "db_name": PEOPLE_DB_NAME,
        "table_name": PEOPLE_TABLE_NAME,
        "periode": period_key,
        "periode_label": period_cfg["label"],
        "start_date": start_dt.isoformat(),
        "end_date": end_dt.isoformat(),
        "locations": locations,
        "rows": rows,
        "jumlah": jumlah,
        "total_keseluruhan": total_keseluruhan,
        "grand_pria": grand_pria,
        "grand_wanita": grand_wanita,
        "grand_total": grand_pria + grand_wanita,
        "latency_ms": round((time.perf_counter() - started) * 1000),
    }


NATARU_PERIODE_ALIASES: dict[str, str] = {
    "2024": "2024-2025",
    "2024-2025": "2024-2025",
    "2025": "2025-2026",
    "2025-2026": "2025-2026",
    "2026": "2026-2027",
    "2026-2027": "2026-2027",
}


def _compute_history_nataru_full_period(
    period_key: str, period_cfg: dict[str, Any]
) -> dict[str, Any]:
    """Gabungan Counting Traffic (dengan klasifikasi kendaraan) + Counting People (dengan klasifikasi gender) per periode."""
    server = _find_server(LAPHAR_SERVER_ID)
    started = time.perf_counter()
    start_dt = period_cfg["start_date"]
    end_dt = period_cfg["end_date"]
    tbl_name = period_cfg["table"]

    in_codes = {loc["in_code"] for loc in LAPHAR_LOCATIONS}
    out_codes = {loc["out_code"] for loc in LAPHAR_LOCATIONS}

    try:
        # 1. Metadata 20 CCTV + mapping car_type -> jenis_kendaraan dari sm_master_data
        with _connect(server, LAPHAR_DB_NAME) as conn_master:
            with conn_master.transaction():
                conn_master.execute("SET LOCAL TRANSACTION READ ONLY")
                conn_master.execute("SET LOCAL statement_timeout = 15000")
                cctv_by_code, jenis_options = _fetch_laphar_metadata(conn_master)
                name_rows = conn_master.execute(
                    """
                    SELECT split_part(nama_cctv, ' ', 1) AS code, nama_cctv
                    FROM public.tbl_cctv
                    WHERE split_part(nama_cctv, ' ', 1) = ANY(%s)
                    """,
                    (LAPHAR_CODES,),
                ).fetchall()
                car_map_rows = conn_master.execute(
                    """
                    SELECT d.codetype, m.jenis_kendaraan
                    FROM public.dahua_car_type d
                    INNER JOIN public.mstr_jenis_kendaraan m ON m.rowid = d.jenis_kendaraan_id
                    WHERE d.codetype IS NOT NULL AND m.jenis_kendaraan IS NOT NULL
                    """
                ).fetchall()

        exact_names = sorted({r[1] for r in name_rows if r[1]})
        car_type_to_jenis: dict[str, str] = {
            str(ct).strip(): _slug_key(str(jk))
            for ct, jk in car_map_rows
            if ct is not None and jk is not None
        }
        cat_keys: list[str] = []
        cat_set: set[str] = set()
        for j in jenis_options:
            sk = _slug_key(j)
            if sk not in cat_set:
                cat_set.add(sk)
                cat_keys.append(sk)

        # 2. Query traffic + people di sm_integration dalam 1 koneksi
        traffic_agg: list[tuple[Any, Any, Any, Any]] = []
        fallback_agg: list[tuple[Any, Any, Any]] = []
        people_agg: list[tuple[Any, Any, Any, Any]] = []
        fallback_used = False

        with _connect(server, PEOPLE_DB_NAME) as conn_int:
            with conn_int.transaction():
                conn_int.execute("SET LOCAL TRANSACTION READ ONLY")
                conn_int.execute("SET LOCAL statement_timeout = 60000")

                if exact_names:
                    traffic_agg = conn_int.execute(
                        f"""
                        SELECT
                            ctddate,
                            split_part(channel_name, ' ', 1) AS code,
                            COALESCE(NULLIF(TRIM(car_type), ''), 'LAINNYA') AS car_type,
                            COALESCE(SUM(jml), 0)::bigint AS total
                        FROM public.{tbl_name}
                        WHERE ctddate BETWEEN %s AND %s
                          AND channel_name = ANY(%s)
                        GROUP BY ctddate, split_part(channel_name, ' ', 1), COALESCE(NULLIF(TRIM(car_type), ''), 'LAINNYA')
                        """,
                        (start_dt, end_dt, exact_names),
                    ).fetchall()

                    if "fallback_counting_start" in period_cfg and "fallback_counting_end" in period_cfg:
                        fallback_agg = conn_int.execute(
                            """
                            SELECT
                                ctddate,
                                split_part(channel_name, ' ', 1) AS code,
                                COALESCE(SUM(jml), 0)::bigint AS total
                            FROM public.summary_traffic_counting
                            WHERE ctddate BETWEEN %s AND %s
                              AND channel_name = ANY(%s)
                            GROUP BY ctddate, split_part(channel_name, ' ', 1)
                            """,
                            (
                                period_cfg["fallback_counting_start"],
                                period_cfg["fallback_counting_end"],
                                exact_names,
                            ),
                        ).fetchall()
                        if fallback_agg:
                            fallback_used = True

                start_id, end_id = _find_human_body_rowid_range(conn_int, start_dt, end_dt)
                if start_id is not None and end_id is not None:
                    pad = 50000
                    people_agg = conn_int.execute(
                        """
                        SELECT
                            ctddate,
                            channel_name,
                            COALESCE(gender, '0') AS gender,
                            COALESCE(SUM(jml), 0)::bigint AS total
                        FROM public.summary_human_body
                        WHERE rowid BETWEEN %s AND %s
                          AND ctddate BETWEEN %s AND %s
                        GROUP BY ctddate, channel_name, COALESCE(gender, '0')
                        """,
                        (max(0, start_id - pad), end_id + pad, start_dt, end_dt),
                    ).fetchall()
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Public endpoint DB error (history nataru full API): %s", _raw_err(exc))
        raise HTTPException(
            status_code=503,
            detail=_public_db_detail(exc, "Gagal mengambil data API History Nataru Jogja dari database"),
        ) from exc

    # ---- Proses Traffic (per tanggal, lokasi, & klasifikasi kendaraan) ----
    tr_loc_counts: dict[tuple[datetime.date, str], int] = {}
    tr_cat_counts: dict[tuple[datetime.date, str, str], int] = {}  # (date, cat_slug, 'masuk'|'keluar')

    for dt_val, code, raw_ct, total in traffic_agg:
        if dt_val is None or not code:
            continue
        t_int = int(total or 0)
        tr_loc_counts[(dt_val, code)] = tr_loc_counts.get((dt_val, code), 0) + t_int
        direction = "masuk" if code in in_codes else ("keluar" if code in out_codes else None)
        if direction:
            ct_str = str(raw_ct or "").strip()
            cat_slug = car_type_to_jenis.get(ct_str) or "lainnya"
            if cat_slug not in cat_set:
                cat_set.add(cat_slug)
                cat_keys.append(cat_slug)
            ck = (dt_val, cat_slug, direction)
            tr_cat_counts[ck] = tr_cat_counts.get(ck, 0) + t_int

    for dt_val, code, total in fallback_agg:
        if dt_val is None or not code:
            continue
        t_int = int(total or 0)
        tr_loc_counts[(dt_val, code)] = tr_loc_counts.get((dt_val, code), 0) + t_int
        direction = "masuk" if code in in_codes else ("keluar" if code in out_codes else None)
        if direction:
            cat_slug = "tanpa_klasifikasi"
            if cat_slug not in cat_set:
                cat_set.add(cat_slug)
                cat_keys.append(cat_slug)
            ck = (dt_val, cat_slug, direction)
            tr_cat_counts[ck] = tr_cat_counts.get(ck, 0) + t_int

    tr_totals_by_loc = {loc["key"]: {"masuk": 0, "keluar": 0, "total": 0} for loc in LAPHAR_LOCATIONS}
    tr_totals_by_cat = {ck: {"masuk": 0, "keluar": 0, "total": 0} for ck in cat_keys}
    tr_grand_masuk = 0
    tr_grand_keluar = 0
    traffic_rows: list[dict[str, Any]] = []

    # ---- Proses People (per tanggal, 6 lokasi, & klasifikasi gender) ----
    ppl_cell: dict[tuple[datetime.date, str, str], int] = {}
    channels_by_site: dict[str, set[str]] = {site["key"]: set() for site in COUNTING_REPORT_SITES}
    for dt_val, ch, g_code, total in people_agg:
        if dt_val is None or not ch:
            continue
        site_key = _assign_counting_site(ch)
        if not site_key:
            continue
        g_norm = str(g_code).strip()
        if g_norm not in PEOPLE_GENDER_MAP:
            g_norm = "0"
        t_int = int(total or 0)
        channels_by_site[site_key].add(ch)
        if t_int == 0:
            continue
        pk = (dt_val, site_key, g_norm)
        ppl_cell[pk] = ppl_cell.get(pk, 0) + t_int

    ppl_totals_by_loc = {
        site["key"]: {"pria": 0, "wanita": 0, "tidak_teridentifikasi": 0, "total": 0}
        for site in COUNTING_REPORT_SITES
    }
    ppl_grand_pria = 0
    ppl_grand_wanita = 0
    ppl_grand_unknown = 0
    people_rows: list[dict[str, Any]] = []

    cur = start_dt
    day_idx = 1
    while cur <= end_dt:
        # Traffic row
        t_by_loc: dict[str, dict[str, int]] = {}
        row_m = 0
        row_k = 0
        for loc in LAPHAR_LOCATIONS:
            m_val = tr_loc_counts.get((cur, loc["in_code"]), 0)
            k_val = tr_loc_counts.get((cur, loc["out_code"]), 0)
            t_by_loc[loc["key"]] = {"masuk": m_val, "keluar": k_val, "total": m_val + k_val}
            row_m += m_val
            row_k += k_val
            tr_totals_by_loc[loc["key"]]["masuk"] += m_val
            tr_totals_by_loc[loc["key"]]["keluar"] += k_val
            tr_totals_by_loc[loc["key"]]["total"] += m_val + k_val

        t_klas: dict[str, dict[str, int]] = {}
        for ck in cat_keys:
            cm = tr_cat_counts.get((cur, ck, "masuk"), 0)
            ck_val = tr_cat_counts.get((cur, ck, "keluar"), 0)
            t_klas[ck] = {"masuk": cm, "keluar": ck_val, "total": cm + ck_val}
            tr_totals_by_cat[ck]["masuk"] += cm
            tr_totals_by_cat[ck]["keluar"] += ck_val
            tr_totals_by_cat[ck]["total"] += cm + ck_val

        tr_grand_masuk += row_m
        tr_grand_keluar += row_k
        traffic_rows.append(
            {
                "day_index": day_idx,
                "date": cur.isoformat(),
                "by_location": t_by_loc,
                "klasifikasi": t_klas,
                "jumlah_masuk": row_m,
                "jumlah_keluar": row_k,
                "total": row_m + row_k,
            }
        )

        # People row
        p_by_loc: dict[str, dict[str, int]] = {}
        rp = rw = ru = 0
        for site in COUNTING_REPORT_SITES:
            p = ppl_cell.get((cur, site["key"], "1"), 0)
            w = ppl_cell.get((cur, site["key"], "2"), 0)
            u = ppl_cell.get((cur, site["key"], "0"), 0)
            p_by_loc[site["key"]] = {
                "pria": p,
                "wanita": w,
                "tidak_teridentifikasi": u,
                "total": p + w + u,
            }
            rp += p
            rw += w
            ru += u
            ppl_totals_by_loc[site["key"]]["pria"] += p
            ppl_totals_by_loc[site["key"]]["wanita"] += w
            ppl_totals_by_loc[site["key"]]["tidak_teridentifikasi"] += u
            ppl_totals_by_loc[site["key"]]["total"] += p + w + u

        ppl_grand_pria += rp
        ppl_grand_wanita += rw
        ppl_grand_unknown += ru
        people_rows.append(
            {
                "day_index": day_idx,
                "date": cur.isoformat(),
                "by_location": p_by_loc,
                "klasifikasi": {
                    "pria": rp,
                    "wanita": rw,
                    "tidak_teridentifikasi": ru,
                    "total": rp + rw + ru,
                },
            }
        )

        cur += datetime.timedelta(days=1)
        day_idx += 1

    traffic_locations_out = [
        {
            **loc,
            "in_nama": cctv_by_code.get(loc["in_code"], {}).get("nama_cctv", loc["in_code"]),
            "out_nama": cctv_by_code.get(loc["out_code"], {}).get("nama_cctv", loc["out_code"]),
        }
        for loc in LAPHAR_LOCATIONS
    ]
    people_locations_out = [
        {
            "key": site["key"],
            "label": site["label"],
            "match": site["match"],
            "cctv_count": len(channels_by_site[site["key"]]),
            "channels": sorted(channels_by_site[site["key"]]),
        }
        for site in COUNTING_REPORT_SITES
    ]

    return {
        "periode": period_key,
        "periode_label": period_cfg["label"],
        "start_date": start_dt.isoformat(),
        "end_date": end_dt.isoformat(),
        "durasi_hari": (end_dt - start_dt).days + 1,
        "traffic": {
            "table_name": (
                f"{tbl_name} + summary_traffic_counting (1-8 Jan 2025)" if fallback_used else tbl_name
            ),
            "categories": cat_keys,
            "locations": traffic_locations_out,
            "rows": traffic_rows,
            "totals": {
                "by_location": tr_totals_by_loc,
                "klasifikasi": tr_totals_by_cat,
                "jumlah_masuk": tr_grand_masuk,
                "jumlah_keluar": tr_grand_keluar,
                "total": tr_grand_masuk + tr_grand_keluar,
            },
        },
        "people": {
            "table_name": PEOPLE_TABLE_NAME,
            "gender_mapping": PEOPLE_GENDER_MAP,
            "locations": people_locations_out,
            "rows": people_rows,
            "totals": {
                "by_location": ppl_totals_by_loc,
                "klasifikasi": {
                    "pria": ppl_grand_pria,
                    "wanita": ppl_grand_wanita,
                    "tidak_teridentifikasi": ppl_grand_unknown,
                    "total": ppl_grand_pria + ppl_grand_wanita + ppl_grand_unknown,
                },
            },
        },
        "latency_ms": round((time.perf_counter() - started) * 1000),
    }


def fetch_history_nataru_api_response(periode: Optional[str] = "all") -> dict[str, Any]:
    """Endpoint publik gabungan History Nataru Jogja (Traffic + Klasifikasi Kendaraan & People + Klasifikasi Gender)."""
    started = time.perf_counter()
    raw = (periode or "all").strip().lower()
    today = datetime.date.today()

    if not raw or raw == "all":
        target_keys = list(NATARU_PERIODS.keys())
        periode_out = "all"
    else:
        mapped = NATARU_PERIODE_ALIASES.get(raw)
        if not mapped or mapped not in NATARU_PERIODS:
            raise HTTPException(
                status_code=400,
                detail="Parameter periode tidak valid. Pilihan: all, 2024-2025 (atau 2024), 2025-2026 (atau 2025), 2026-2027 (atau 2026)",
            )
        target_keys = [mapped]
        periode_out = mapped

    periods_data: list[dict[str, Any]] = []
    for pkey in target_keys:
        pcfg = NATARU_PERIODS[pkey]
        ckey = f"full_v1__{pkey}__{pcfg['start_date'].isoformat()}__{pcfg['end_date'].isoformat()}"
        item = _cached_fetch(
            "history_nataru_jogja_api",
            ckey,
            is_backdate=pcfg["end_date"] < today,
            compute_fn=lambda k=pkey, cfg=pcfg: _compute_history_nataru_full_period(k, cfg),
            live_ttl_sec=15.0,
        )
        periods_data.append(item)

    return {
        "sumber": "DB DIY",
        "periode": periode_out,
        "available_periods": [
            {
                "key": p["key"],
                "label": p["label"],
                "start_date": p["start_date"].isoformat(),
                "end_date": p["end_date"].isoformat(),
                "durasi_hari": (p["end_date"] - p["start_date"]).days + 1,
            }
            for p in NATARU_PERIODS.values()
        ],
        "data": periods_data,
        "latency_ms": round((time.perf_counter() - started) * 1000),
    }


@router.get("/history-nataru-jogja/api")
def get_history_nataru_jogja_api(
    periode: str = Query(
        "all",
        description="Filter periode: all, 2024-2025 (2024), 2025-2026 (2025), atau 2026-2027 (2026)",
    ),
):
    return fetch_history_nataru_api_response(periode=periode)


# ---------------------------------------------------------------------------
# People Mobility (summary_human_body di sm_integration + metadata tbl_cctv)
# ---------------------------------------------------------------------------

PEOPLE_DB_NAME = "sm_integration"
PEOPLE_TABLE_NAME = "summary_human_body"
PEOPLE_GENDER_MAP: dict[str, str] = {
    "1": "Pria",
    "2": "Wanita",
    "0": "Tidak Teridentifikasi",
}
PEOPLE_GENDER_OPTIONS: list[dict[str, str]] = [
    {"code": "1", "label": "Pria"},
    {"code": "2", "label": "Wanita"},
    {"code": "0", "label": "Tidak Teridentifikasi"},
]
# Laporan counting Operasi Lilin — hari ke-1 = 21 Desember 2026 (sesuai lembar counting).
COUNTING_OPERASI_NAMA = "OPERASI LILIN PROGO"
COUNTING_OPERASI_MULAI = datetime.date(2026, 12, 21)
_BULAN_ID = (
    "",
    "JANUARI",
    "FEBRUARI",
    "MARET",
    "APRIL",
    "MEI",
    "JUNI",
    "JULI",
    "AGUSTUS",
    "SEPTEMBER",
    "OKTOBER",
    "NOVEMBER",
    "DESEMBER",
)
COUNTING_REPORT_SITES: list[dict[str, str]] = [
    {
        "key": "malioboro",
        "label": "MALIOBORO",
        "color": "#0f766e",
        "sub_color": "#14b8a6",
        "match": "Nama CCTV mengandung MALIOBORO",
    },
    {
        "key": "st_yogyakarta",
        "label": "ST. YOGYAKARTA",
        "color": "#0f766e",
        "sub_color": "#2dd4bf",
        "match": "CTV144 SMRTCTY FR STASIUN TUGU (1 CCTV)",
    },
    {
        "key": "st_lempuyangan",
        "label": "ST. LEMPUYANGAN",
        "color": "#1e3a8a",
        "sub_color": "#3b82f6",
        "match": "Nama CCTV mengandung LEMPUYANGAN",
    },
    {
        "key": "yia_keberangkatan",
        "label": "BANDARA YIA PINTU KEBERANGKATAN",
        "color": "#0284c7",
        "sub_color": "#38bdf8",
        "match": "CTV131 BANDARA YIA PINTU KEBERANGKATAN (1 CCTV)",
    },
    {
        "key": "yia_kedatangan",
        "label": "BANDARA YIA PINTU KEDATANGAN",
        "color": "#1d4ed8",
        "sub_color": "#60a5fa",
        "match": "Nama CCTV mengandung YIA dan KEDATANGAN / DATANG / ARRIVAL",
    },
    {
        "key": "terminal_giwangan",
        "label": "TERMINAL GIWANGAN",
        "color": "#1e3a8a",
        "sub_color": "#1d4ed8",
        "match": "Nama CCTV mengandung GIWANGAN",
    },
]
_COUNTING_RELATED_HINTS = ("MALIOBORO", "LEMPUYANGAN", "GIWANGAN", "YIA", "STASIUN", "TUGU", "BANDARA")
# Cache batas rowid untuk tanggal historis yang sudah selesai (< hari ini)
_HUMAN_BODY_ROWID_CACHE: dict[datetime.date, tuple[int, int]] = {}


def _normalize_gender_filter(raw: Optional[str]) -> Optional[str]:
    val = (raw or "").strip().lower()
    if not val:
        return None
    if val in ("1", "pria"):
        return "1"
    if val in ("2", "wanita"):
        return "2"
    if val in ("0", "tidak teridentifikasi", "tidak_teridentifikasi"):
        return "0"
    raise HTTPException(
        status_code=400,
        detail="Parameter gender harus '1' (Pria), '2' (Wanita), atau '0' (Tidak Teridentifikasi)",
    )


def _find_human_body_rowid_bounds(conn, target_date: datetime.date) -> tuple[Optional[int], Optional[int]]:
    """Binary search batas rowid untuk target_date pada tabel summary_human_body (hanya ber-index rowid)."""
    today = datetime.date.today()
    if target_date < today and target_date in _HUMAN_BODY_ROWID_CACHE:
        return _HUMAN_BODY_ROWID_CACHE[target_date]

    bounds = conn.execute("SELECT MIN(rowid), MAX(rowid) FROM summary_human_body").fetchone()
    if not bounds or bounds[0] is None or bounds[1] is None:
        return None, None
    lo, hi = int(bounds[0]), int(bounds[1])

    def first_row_at_or_after(rid: int):
        return conn.execute(
            "SELECT rowid, ctddate FROM summary_human_body WHERE rowid >= %s ORDER BY rowid ASC LIMIT 1",
            (rid,),
        ).fetchone()

    # Lower bound: rowid pertama dengan ctddate >= target_date
    l, r = lo, hi
    start_id: Optional[int] = None
    while l <= r:
        mid = (l + r) // 2
        row = first_row_at_or_after(mid)
        if not row:
            break
        rid, dt = int(row[0]), row[1]
        if dt is None or dt < target_date:
            l = max(mid + 1, rid + 1)
        else:
            start_id = rid
            r = mid - 1

    if start_id is None:
        return None, None

    # Upper bound: rowid terakhir sebelum ctddate >= target_date + 1 hari
    next_day = target_date + datetime.timedelta(days=1)
    l, r = start_id, hi
    end_id = hi
    while l <= r:
        mid = (l + r) // 2
        row = first_row_at_or_after(mid)
        if not row:
            break
        rid, dt = int(row[0]), row[1]
        if dt is None or dt < next_day:
            l = max(mid + 1, rid + 1)
        else:
            end_id = rid - 1
            r = mid - 1

    if end_id < start_id:
        return None, None

    if target_date < today:
        _HUMAN_BODY_ROWID_CACHE[target_date] = (start_id, end_id)
    return start_id, end_id


def _fetch_cctv_metadata_by_names(server: dict, channel_names: list[str]) -> dict[str, dict[str, Any]]:
    """Ambil metadata kategori/instansi/lokasi CCTV dari sm_master_data.tbl_cctv."""
    if not channel_names:
        return {}
    codes = sorted({name.split(" ", 1)[0] for name in channel_names if name})
    try:
        with _connect(server, LAPHAR_DB_NAME) as conn:
            with conn.transaction():
                conn.execute("SET LOCAL TRANSACTION READ ONLY")
                conn.execute("SET LOCAL statement_timeout = 10000")
                meta_rows = conn.execute(
                    """
                    SELECT
                        c.nama_cctv,
                        split_part(c.nama_cctv, ' ', 1) AS code,
                        m.category,
                        c.instansi,
                        c.kecamatan,
                        c.kota,
                        c.nama_objek_vital
                    FROM tbl_cctv c
                    LEFT JOIN mstr_cctv_category m ON m.rowid = c.cctv_category_id
                    WHERE c.nama_cctv = ANY(%s)
                       OR split_part(c.nama_cctv, ' ', 1) = ANY(%s)
                    """,
                    (channel_names, codes),
                ).fetchall()
    except Exception:
        return {}

    by_exact: dict[str, dict[str, Any]] = {}
    by_code: dict[str, dict[str, Any]] = {}
    for nama_cctv, code, category, instansi, kecamatan, kota, objek_vital in meta_rows:
        item = {
            "category": category or None,
            "instansi": instansi or None,
            "kecamatan": kecamatan or None,
            "kota": kota or None,
            "nama_objek_vital": objek_vital or None,
        }
        if nama_cctv and nama_cctv not in by_exact:
            by_exact[nama_cctv] = item
        if code and code not in by_code:
            by_code[code] = item

    out: dict[str, dict[str, Any]] = {}
    for ch in channel_names:
        code = ch.split(" ", 1)[0] if ch else ""
        if ch in by_exact:
            out[ch] = by_exact[ch]
        elif code in by_code:
            out[ch] = by_code[code]
    return out


def _format_tanggal_id(target_date: datetime.date) -> str:
    return f"{target_date.day} {_BULAN_ID[target_date.month]} {target_date.year}"


def _fetch_people_hourly_rows(
    server: dict,
    target_date: datetime.date,
    gender_filter: Optional[str] = None,
) -> list[tuple]:
    """Agregasi summary_human_body per jam, channel, dan gender untuk satu tanggal."""
    with _connect(server, PEOPLE_DB_NAME) as conn:
        with conn.transaction():
            conn.execute("SET LOCAL TRANSACTION READ ONLY")
            conn.execute("SET LOCAL statement_timeout = 15000")

            start_id, end_id = _find_human_body_rowid_bounds(conn, target_date)
            if start_id is None or end_id is None:
                return []

            pad = 30000
            params: list[Any] = [max(0, start_id - pad), end_id + pad, target_date]
            gender_sql = ""
            if gender_filter is not None:
                gender_sql = " AND gender = %s"
                params.append(gender_filter)

            return conn.execute(
                f"""
                SELECT
                    EXTRACT(HOUR FROM ctdtime)::int AS jam_ke,
                    channel_name,
                    COALESCE(gender, '0') AS gender,
                    COALESCE(SUM(jml), 0)::bigint AS total
                FROM summary_human_body
                WHERE rowid BETWEEN %s AND %s
                  AND ctddate = %s
                  {gender_sql}
                GROUP BY jam_ke, channel_name, COALESCE(gender, '0')
                """,
                params,
            ).fetchall()


def _assign_counting_site(channel_name: str) -> Optional[str]:
    """Petakan nama CCTV ke salah satu kolom laporan Operasi Lilin."""
    name = re.sub(r"\s+", " ", (channel_name or "").strip()).upper()
    if not name:
        return None
    code = name.split(" ", 1)[0]
    if code == "CTV144" or name == "CTV144 SMRTCTY FR STASIUN TUGU":
        return "st_yogyakarta"
    if code == "CTV131" or name == "CTV131 BANDARA YIA PINTU KEBERANGKATAN":
        return "yia_keberangkatan"
    if "LEMPUYANGAN" in name:
        return "st_lempuyangan"
    if "GIWANGAN" in name:
        return "terminal_giwangan"
    if "MALIOBORO" in name:
        return "malioboro"
    if "YIA" in name:
        if any(token in name for token in ("KEDATANGAN", "ARRIVAL", " DATANG", "PINTU DATANG")):
            return "yia_kedatangan"
        return None
    return None


def _build_people_location(channel_name: str, meta: dict[str, Any], used_keys: set[str]) -> dict[str, Any]:
    parts = channel_name.split(" ", 1)
    code = parts[0].strip() if parts else channel_name
    label = parts[1].strip() if len(parts) > 1 and parts[1].strip() else channel_name

    base_key = re.sub(r"[^a-z0-9]+", "_", code.lower()).strip("_") or "cctv"
    key = base_key
    suffix = 2
    while key in used_keys:
        key = f"{base_key}_{suffix}"
        suffix += 1
    used_keys.add(key)

    return {
        "key": key,
        "code": code,
        "label": label,
        "channel_name": channel_name,
        "category": meta.get("category"),
        "instansi": meta.get("instansi"),
        "kecamatan": meta.get("kecamatan"),
        "kota": meta.get("kota"),
        "nama_objek_vital": meta.get("nama_objek_vital"),
    }


@router.get("/people-mobility/sources")
def get_people_mobility_sources():
    """Sumber data, mapping gender, dan daftar CCTV aktif People Mobility (summary_human_body)."""
    server = _find_server(LAPHAR_SERVER_ID)
    started = time.perf_counter()

    try:
        with _connect(server, PEOPLE_DB_NAME) as conn:
            with conn.transaction():
                conn.execute("SET LOCAL TRANSACTION READ ONLY")
                conn.execute("SET LOCAL statement_timeout = 15000")
                ch_rows = conn.execute(
                    """
                    SELECT DISTINCT channel_name
                    FROM (
                        SELECT channel_name
                        FROM summary_human_body
                        ORDER BY rowid DESC
                        LIMIT 400000
                    ) t
                    WHERE channel_name IS NOT NULL
                    ORDER BY channel_name
                    """
                ).fetchall()
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Public endpoint DB error (people sources): %s", _raw_err(exc))
        raise HTTPException(
            status_code=503,
            detail=_public_db_detail(exc, "Gagal mengambil data dari sumber database"),
        ) from exc

    channel_names = [r[0] for r in ch_rows if r[0]]
    meta_by_name = _fetch_cctv_metadata_by_names(server, channel_names)

    used_keys: set[str] = set()
    locations = [
        _build_people_location(ch, meta_by_name.get(ch, {}), used_keys)
        for ch in channel_names
    ]
    category_options = sorted({loc["category"] for loc in locations if loc.get("category")})

    latency_ms = round((time.perf_counter() - started) * 1000)
    return {
        "source": {
            "server_id": server["id"],
            "server_name": server["name"],
            "db_name": PEOPLE_DB_NAME,
            "master_db_name": LAPHAR_DB_NAME,
            "tables": [
                PEOPLE_TABLE_NAME,
                "tbl_cctv",
                "mstr_cctv_category",
            ],
            "relation": "summary_human_body.channel_name = tbl_cctv.nama_cctv",
        },
        "gender_mapping": PEOPLE_GENDER_MAP,
        "gender_options": PEOPLE_GENDER_OPTIONS,
        "category_options": category_options,
        "total_cctv": len(locations),
        "locations": locations,
        "latency_ms": latency_ms,
    }


@router.get("/people-mobility/counting-report")
def get_people_counting_report(
    date: Optional[str] = Query(None, description="Tanggal YYYY-MM-DD (default hari ini)"),
):
    """Laporan counting Operasi Lilin: 6 lokasi × Pria/Wanita per jam, plus jumlah dan total keseluruhan."""
    server = _find_server(LAPHAR_SERVER_ID)
    if date:
        try:
            target_date = datetime.date.fromisoformat(date.strip())
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Format tanggal harus YYYY-MM-DD") from exc
    else:
        target_date = datetime.date.today()

    started = time.perf_counter()
    try:
        agg_rows = _fetch_people_hourly_rows(server, target_date, None)
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Public endpoint DB error (people counting report): %s", _raw_err(exc))
        raise HTTPException(
            status_code=503,
            detail=_public_db_detail(exc, "Gagal mengambil data dari sumber database"),
        ) from exc

    # (hour, site_key, gender) -> jumlah. Gender hanya '1' pria dan '2' wanita.
    cell: dict[tuple[int, str, str], int] = {}
    channels_by_site: dict[str, set[str]] = {site["key"]: set() for site in COUNTING_REPORT_SITES}
    unmapped_related: list[str] = []
    seen_channels: set[str] = set()

    for jam, ch, g_code, total in agg_rows:
        if not ch:
            continue
        site_key = _assign_counting_site(ch)
        if ch not in seen_channels:
            seen_channels.add(ch)
            if site_key:
                channels_by_site[site_key].add(ch)
            elif any(hint in ch.upper() for hint in _COUNTING_RELATED_HINTS):
                unmapped_related.append(ch)
        if not site_key:
            continue
        g_norm = str(g_code).strip()
        if g_norm not in ("1", "2"):
            continue
        t_int = int(total or 0)
        if t_int == 0:
            continue
        key = (int(jam), site_key, g_norm)
        cell[key] = cell.get(key, 0) + t_int

    active_hours = {hour for (hour, _site, _g) in cell.keys()}
    jumlah: dict[str, dict[str, int]] = {}
    total_keseluruhan: dict[str, int] = {}
    rows: list[dict[str, Any]] = []

    for site in COUNTING_REPORT_SITES:
        jumlah[site["key"]] = {"pria": 0, "wanita": 0}

    for hour in range(24):
        jam_label = f"{hour:02d}.00-{(hour + 1) % 24:02d}.00"
        if hour == 23:
            jam_label = "23.00-24.00"
        values: dict[str, dict[str, Optional[int]]] = {}
        hour_active = hour in active_hours
        for site in COUNTING_REPORT_SITES:
            if not hour_active:
                values[site["key"]] = {"pria": None, "wanita": None}
                continue
            p = cell.get((hour, site["key"], "1"), 0)
            w = cell.get((hour, site["key"], "2"), 0)
            values[site["key"]] = {"pria": p, "wanita": w}
            jumlah[site["key"]]["pria"] += p
            jumlah[site["key"]]["wanita"] += w
        rows.append({"hour": hour, "jam": jam_label, "values": values, "aktif": hour_active})

    for site in COUNTING_REPORT_SITES:
        key = site["key"]
        total_keseluruhan[key] = jumlah[key]["pria"] + jumlah[key]["wanita"]

    hari_ke = (target_date - COUNTING_OPERASI_MULAI).days + 1
    if hari_ke < 1:
        hari_ke = None
    operasi_label = f"{COUNTING_OPERASI_NAMA} {target_date.year}"
    title = f"HASIL COUNTING PEOPLE CCTV SMART PROVINCE {operasi_label}"
    if hari_ke is not None:
        title = f"{title} HARI KE: {hari_ke}"

    locations = [
        {
            "key": site["key"],
            "label": site["label"],
            "color": site["color"],
            "sub_color": site["sub_color"],
            "match": site["match"],
            "cctv_count": len(channels_by_site[site["key"]]),
            "channels": sorted(channels_by_site[site["key"]]),
        }
        for site in COUNTING_REPORT_SITES
    ]

    latency_ms = round((time.perf_counter() - started) * 1000)
    return {
        "server_id": server["id"],
        "server_name": server["name"],
        "db_name": PEOPLE_DB_NAME,
        "table_name": PEOPLE_TABLE_NAME,
        "date": target_date.isoformat(),
        "tanggal_label": _format_tanggal_id(target_date),
        "operasi": operasi_label,
        "operasi_mulai": COUNTING_OPERASI_MULAI.isoformat(),
        "hari_ke": hari_ke,
        "title": title,
        "locations": locations,
        "rows": rows,
        "jumlah": jumlah,
        "total_keseluruhan": total_keseluruhan,
        "grand_total": sum(total_keseluruhan.values()),
        "unmapped_related": sorted(unmapped_related),
        "latency_ms": latency_ms,
    }


@router.get("/people-mobility")
def get_people_mobility(
    date: Optional[str] = Query(None, description="Tanggal YYYY-MM-DD (default hari ini)"),
    gender: Optional[str] = Query(
        None,
        description="Filter gender: '1' (Pria), '2' (Wanita), atau '0' (Tidak Teridentifikasi)",
    ),
    category: Optional[str] = Query(
        None,
        description="Filter kategori CCTV dari mstr_cctv_category (mis. OBJEK VITAL, DALAM KOTA, BATAS KOTA)",
    ),
    cctv: Optional[str] = Query(
        None,
        description="Filter nama/kode CCTV (partial match case-insensitive, bisa dipisah koma, mis. MALIOBORO atau CTV051,CTV144)",
    ),
):
    """Counting People Mobility per jam & per CCTV dari SM Jogja -> sm_integration.summary_human_body."""
    server = _find_server(LAPHAR_SERVER_ID)
    if date:
        try:
            target_date = datetime.date.fromisoformat(date.strip())
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Format tanggal harus YYYY-MM-DD") from exc
    else:
        target_date = datetime.date.today()

    gender_filter = _normalize_gender_filter(gender)
    category_filter = (category or "").strip() or None
    cctv_filter = (cctv or "").strip() or None
    started = time.perf_counter()

    try:
        agg_rows = _fetch_people_hourly_rows(server, target_date, gender_filter)
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Public endpoint DB error (people counting): %s", _raw_err(exc))
        raise HTTPException(
            status_code=503,
            detail=_public_db_detail(exc, "Gagal mengambil data dari sumber database"),
        ) from exc

    # Kumpulkan agregasi awal per (jam, channel_name, gender_code)
    counts: dict[tuple[int, str, str], int] = {}
    channel_totals: dict[str, int] = {}
    for jam, ch, g_code, total in agg_rows:
        if not ch:
            continue
        g_norm = str(g_code).strip()
        if g_norm not in PEOPLE_GENDER_MAP:
            g_norm = "0"
        t_int = int(total or 0)
        key = (int(jam), ch, g_norm)
        counts[key] = counts.get(key, 0) + t_int
        channel_totals[ch] = channel_totals.get(ch, 0) + t_int

    all_channels = sorted(channel_totals.keys())
    meta_by_name = _fetch_cctv_metadata_by_names(server, all_channels)

    used_keys: set[str] = set()
    all_locations = [
        _build_people_location(ch, meta_by_name.get(ch, {}), used_keys)
        for ch in all_channels
    ]
    category_options = sorted({loc["category"] for loc in all_locations if loc.get("category")})

    if category_filter:
        cat_lower = category_filter.lower()
        locations = [
            loc for loc in all_locations if (loc.get("category") or "").lower() == cat_lower
        ]
    else:
        locations = all_locations

    if cctv_filter:
        terms = [t.strip().lower() for t in cctv_filter.split(",") if t.strip()]
        if terms:
            locations = [
                loc
                for loc in locations
                if any(term in (loc.get("channel_name") or "").lower() for term in terms)
            ]

    # Urutkan kolom berdasarkan total tertinggi lalu kode CCTV
    locations.sort(key=lambda loc: (-channel_totals.get(loc["channel_name"], 0), loc["code"]))

    rows: list[dict[str, Any]] = []
    totals_by_loc = {
        loc["key"]: {"pria": 0, "wanita": 0, "tidak_teridentifikasi": 0, "total": 0}
        for loc in locations
    }
    grand_pria = 0
    grand_wanita = 0
    grand_unknown = 0

    for hour in range(24):
        jam_label = f"{hour:02d}.00-{hour + 1:02d}.00"
        values: dict[str, dict[str, int]] = {}
        row_pria = 0
        row_wanita = 0
        row_unknown = 0

        for loc in locations:
            ch = loc["channel_name"]
            p = counts.get((hour, ch, "1"), 0)
            w = counts.get((hour, ch, "2"), 0)
            u = counts.get((hour, ch, "0"), 0)
            tot = p + w + u
            values[loc["key"]] = {
                "pria": p,
                "wanita": w,
                "tidak_teridentifikasi": u,
                "total": tot,
            }
            row_pria += p
            row_wanita += w
            row_unknown += u
            totals_by_loc[loc["key"]]["pria"] += p
            totals_by_loc[loc["key"]]["wanita"] += w
            totals_by_loc[loc["key"]]["tidak_teridentifikasi"] += u
            totals_by_loc[loc["key"]]["total"] += tot

        grand_pria += row_pria
        grand_wanita += row_wanita
        grand_unknown += row_unknown
        rows.append(
            {
                "hour": hour,
                "jam": jam_label,
                "values": values,
                "jumlah_pria": row_pria,
                "jumlah_wanita": row_wanita,
                "jumlah_tidak_teridentifikasi": row_unknown,
                "jumlah_total": row_pria + row_wanita + row_unknown,
            }
        )

    latency_ms = round((time.perf_counter() - started) * 1000)
    return {
        "server_id": server["id"],
        "server_name": server["name"],
        "db_name": PEOPLE_DB_NAME,
        "table_name": PEOPLE_TABLE_NAME,
        "date": target_date.isoformat(),
        "gender": gender_filter,
        "gender_label": PEOPLE_GENDER_MAP.get(gender_filter) if gender_filter is not None else None,
        "gender_options": PEOPLE_GENDER_OPTIONS,
        "category": category_filter,
        "category_options": category_options,
        "cctv": cctv_filter,
        "locations": locations,
        "rows": rows,
        "totals": {
            "by_location": totals_by_loc,
            "jumlah_pria": grand_pria,
            "jumlah_wanita": grand_wanita,
            "jumlah_tidak_teridentifikasi": grand_unknown,
            "jumlah_total": grand_pria + grand_wanita + grand_unknown,
        },
        "latency_ms": latency_ms,
    }


SM_ANALITIK_DB_NAME = "sm_master_data"
SM_ANALITIK_SQL = """
SELECT
    p.polda,
    pr.polres,
    prov.prov_name AS provinsi,
    k.city_name AS kota,
    c.nama_cctv,
    c.lat,
    c.lng,
    c.status,
    c.rtsp_cctv,
    c.hls_cctv,
    c.instansi,
    c.channel_id,
    c.jenis_cctv,
    CASE
        WHEN UPPER(TRIM(COALESCE(c.cctv_in, ''))) = 'N' AND UPPER(TRIM(COALESCE(c.cctv_out, ''))) = 'N' THEN 'MASUK'
        WHEN UPPER(TRIM(COALESCE(c.cctv_in, ''))) = 'N' AND UPPER(TRIM(COALESCE(c.cctv_out, ''))) = 'Y' THEN 'KELUAR'
        WHEN UPPER(TRIM(COALESCE(c.cctv_in, ''))) = 'Y' AND UPPER(TRIM(COALESCE(c.cctv_out, ''))) = 'Y' THEN 'KELUAR'
        WHEN UPPER(TRIM(COALESCE(c.cctv_in, ''))) = 'Y' AND UPPER(TRIM(COALESCE(c.cctv_out, ''))) = 'N' THEN 'MASUK'
        ELSE NULL
    END AS keterangan_cctv,
    cat.category AS category
FROM public.tbl_cctv c
LEFT JOIN public.mstr_cctv_category cat
    ON c.cctv_category_id = cat.rowid
LEFT JOIN public.tbl_polda p
    ON TRIM(CAST(p.polda_id AS TEXT)) = TRIM(CAST(c.polda_id AS TEXT))
LEFT JOIN public.tbl_polres pr
    ON TRIM(CAST(pr.polres_id AS TEXT)) = TRIM(CAST(c.polres_id AS TEXT))
LEFT JOIN public.tbl_provinsi prov
    ON prov.prov_id = COALESCE(pr.prov_id, p.prov_id)
LEFT JOIN public.tbl_kota k
    ON k.city_id = pr.kota_id
ORDER BY c.rowid
"""


def _decode_text(val: Any) -> Optional[str]:
    if val is None:
        return None
    if isinstance(val, (bytes, bytearray, memoryview)):
        return bytes(val).decode("utf-8", errors="replace")
    return str(val)


def _norm_cctv_name(name: Optional[str]) -> str:
    return re.sub(r"\s+", " ", (name or "").strip()).upper()


def _canon_cctv_name(name: Optional[str]) -> str:
    norm = _norm_cctv_name(name)
    return re.sub(r"\b(CTV|CTE)0*(\d+)\b", lambda m: f"{m.group(1)}{int(m.group(2))}", norm)


def _load_rtsp_public_maps() -> tuple[dict[str, str], dict[str, str]]:
    data_path = Path(__file__).resolve().parent.parent / "data" / "rtsp_public_map.json"
    if not data_path.is_file():
        return {}, {}
    try:
        raw = json.loads(data_path.read_text(encoding="utf-8"))
    except Exception as exc:
        logger.warning("Gagal membaca rtsp_public_map.json: %s", exc)
        return {}, {}
    exact: dict[str, str] = {}
    canon: dict[str, str] = {}
    for k, url in raw.items():
        if not isinstance(k, str) or not isinstance(url, str) or not url.strip():
            continue
        nk = _norm_cctv_name(k)
        ck = _canon_cctv_name(k)
        exact[nk] = url.strip()
        if ck not in canon:
            canon[ck] = url.strip()
    return exact, canon


_RTSP_PUBLIC_EXACT, _RTSP_PUBLIC_CANON = _load_rtsp_public_maps()


def _lookup_rtsp_public(nama_cctv: Optional[str]) -> Optional[str]:
    if not nama_cctv:
        return None
    nk = _norm_cctv_name(nama_cctv)
    if nk in _RTSP_PUBLIC_EXACT:
        return _RTSP_PUBLIC_EXACT[nk]
    ck = _canon_cctv_name(nama_cctv)
    return _RTSP_PUBLIC_CANON.get(ck)


SM_WILAYAH_MAP: dict[str, str] = {
    "kodal": "kodal",
    "sc-kodal": "kodal",
    "sc-solo": "sm_solo",
    "sc-bali": "sm_bali",
    "sc-medan": "sm_medan",
    "sc-jogja": "sm_jogja",
    "sc-bandung": "sm_bandung",
}
SM_SERVER_TO_WILAYAH: dict[str, str] = {
    "kodal": "kodal",
    "sm_solo": "sc-solo",
    "sm_bali": "sc-bali",
    "sm_medan": "sc-medan",
    "sm_jogja": "sc-jogja",
    "sm_bandung": "sc-bandung",
}
VALID_WILAYAH_OPTIONS = ["all", "kodal", "sc-solo", "sc-bali", "sc-medan", "sc-jogja", "sc-bandung"]
VALID_STATUS_CCTV_OPTIONS = ["all", "hidup", "mati"]


def _sm_analitik_servers() -> list[dict]:
    return [
        s
        for s in settings.INTEGRATION_PG_SERVERS
        if s["id"].startswith("sm_") or s["id"] == "kodal"
    ]


def _resolve_wilayah_servers(raw_wilayah: Optional[str]) -> tuple[str, list[dict]]:
    sm_by_id = {s["id"]: s for s in _sm_analitik_servers()}
    val = (raw_wilayah or "all").strip().lower()
    if not val or val == "all":
        return "all", list(sm_by_id.values())

    requested_tokens = [t.strip().lower() for t in val.split(",") if t.strip()]
    if "all" in requested_tokens:
        return "all", list(sm_by_id.values())

    selected: list[dict] = []
    seen_ids: set[str] = set()
    normalized_labels: list[str] = []
    for token in requested_tokens:
        server_id = SM_WILAYAH_MAP.get(token)
        if not server_id:
            # Terima juga alias sm-solo / sm_solo
            alt = token.replace("-", "_")
            if alt in sm_by_id:
                server_id = alt
        if not server_id or server_id not in sm_by_id:
            raise HTTPException(
                status_code=400,
                detail=f"Parameter wilayah '{token}' tidak valid. Pilihan: {', '.join(VALID_WILAYAH_OPTIONS)}",
            )
        if server_id not in seen_ids:
            seen_ids.add(server_id)
            selected.append(sm_by_id[server_id])
            normalized_labels.append(SM_SERVER_TO_WILAYAH.get(server_id, server_id))

    return ",".join(normalized_labels), selected


def _fetch_sm_analitik_server(
    server: dict, status_filter: Optional[str] = None
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    t0 = time.perf_counter()
    wilayah_code = SM_SERVER_TO_WILAYAH.get(server["id"], server["id"])
    try:
        with _connect(server, SM_ANALITIK_DB_NAME) as conn:
            conn.execute("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY")
            conn.execute("SET statement_timeout = 10000")
            if status_filter:
                sql = SM_ANALITIK_SQL.replace(
                    "ORDER BY c.rowid",
                    "WHERE LOWER(TRIM(COALESCE(c.status, ''))) = %s\nORDER BY c.rowid",
                )
                raw_rows = conn.execute(sql, (status_filter,)).fetchall()
            else:
                raw_rows = conn.execute(SM_ANALITIK_SQL).fetchall()
        rows: list[dict[str, Any]] = []
        for r in raw_rows:
            nama_cctv_val = _decode_text(r[4])
            rows.append(
                {
                    "wilayah": wilayah_code,
                    "source_id": server["id"],
                    "source_name": server["name"],
                    "polda": _decode_text(r[0]),
                    "polres": _decode_text(r[1]),
                    "provinsi": _decode_text(r[2]),
                    "kota": _decode_text(r[3]),
                    "nama_cctv": nama_cctv_val,
                    "lat": _decode_text(r[5]),
                    "lng": _decode_text(r[6]),
                    "status": _decode_text(r[7]),
                    "rtsp_cctv": _decode_text(r[8]),
                    "rtsp_cctv_public": _lookup_rtsp_public(nama_cctv_val),
                    "hls_cctv": _decode_text(r[9]),
                    "instansi": _decode_text(r[10]),
                    "channel_id": _decode_text(r[11]),
                    "jenis_cctv": _decode_text(r[12]),
                    "keterangan_cctv": _decode_text(r[13]),
                    "category": _decode_text(r[14]) if len(r) > 14 else None,
                }
            )
        meta = {
            "id": server["id"],
            "wilayah": wilayah_code,
            "name": server["name"],
            "count": len(rows),
            "ok": True,
            "error": None,
            "latency_ms": round((time.perf_counter() - t0) * 1000),
        }
        return meta, rows
    except Exception as exc:
        logger.warning("SM-ANALITIK gagal query server %s: %s", server["id"], exc)
        meta = {
            "id": server["id"],
            "wilayah": wilayah_code,
            "name": server["name"],
            "count": 0,
            "ok": False,
            "error": _short_err(exc),
            "latency_ms": round((time.perf_counter() - t0) * 1000),
        }
        return meta, []


@router.get("/sm-analitik")
def get_sm_analitik(
    server_id: Optional[str] = Query(default=None, description="Opsional filter 1 server (mis. kodal, sm_jogja)"),
):
    """Mengambil data tbl_cctv (join tbl_polda, tbl_polres, tbl_provinsi, tbl_kota) dari semua source SM-* & Kodal."""
    started = time.perf_counter()
    sm_servers = _sm_analitik_servers()
    if server_id and server_id.strip().lower() != "all":
        target_id = server_id.strip().lower()
        sm_servers = [s for s in sm_servers if s["id"] == target_id]
        if not sm_servers:
            raise HTTPException(status_code=404, detail=f"Source SM '{server_id}' tidak ditemukan")

    sources_meta: list[dict[str, Any]] = []
    all_rows: list[dict[str, Any]] = []

    if sm_servers:
        with concurrent.futures.ThreadPoolExecutor(max_workers=len(sm_servers)) as pool:
            results = list(pool.map(_fetch_sm_analitik_server, sm_servers))
        for meta, rows in results:
            sources_meta.append(meta)
            all_rows.extend(rows)

    return {
        "db_name": SM_ANALITIK_DB_NAME,
        "sources": sources_meta,
        "total": len(all_rows),
        "rows": all_rows,
        "latency_ms": round((time.perf_counter() - started) * 1000),
    }


def fetch_get_cctv_response(
    wilayah: Optional[str] = None,
    willayah: Optional[str] = None,
    status_cctv: str = "all",
) -> dict[str, Any]:
    """Handler bersama untuk endpoint GET /get-cctv dan GET /api/integrations/get-cctv."""
    started = time.perf_counter()
    raw_wilayah = wilayah if wilayah is not None else willayah
    wilayah_label, target_servers = _resolve_wilayah_servers(raw_wilayah)

    status_norm = (status_cctv or "all").strip().lower()
    if status_norm not in VALID_STATUS_CCTV_OPTIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Parameter status_cctv '{status_cctv}' tidak valid. Pilihan: {', '.join(VALID_STATUS_CCTV_OPTIONS)}",
        )
    sql_status = None if status_norm == "all" else status_norm

    sources_meta: list[dict[str, Any]] = []
    all_rows: list[dict[str, Any]] = []

    if target_servers:
        with concurrent.futures.ThreadPoolExecutor(max_workers=len(target_servers)) as pool:
            results = list(pool.map(lambda srv: _fetch_sm_analitik_server(srv, sql_status), target_servers))
        for meta, rows in results:
            sources_meta.append(meta)
            all_rows.extend(rows)

    return {
        "wilayah": wilayah_label,
        "status_cctv": status_norm,
        "sources": sources_meta,
        "total": len(all_rows),
        "data": all_rows,
        "latency_ms": round((time.perf_counter() - started) * 1000),
    }


@router.get("/get-cctv")
def get_cctv_api(
    wilayah: Optional[str] = Query(
        default=None,
        description="Filter wilayah: all atau sc-solo, sc-bali, sc-medan, sc-jogja, sc-bandung (bisa dipisah koma)",
    ),
    willayah: Optional[str] = Query(default=None, description="Alias parameter wilayah"),
    status_cctv: str = Query(default="all", description="Filter status CCTV: all, hidup, mati"),
):
    return fetch_get_cctv_response(wilayah=wilayah, willayah=willayah, status_cctv=status_cctv)


# ---------------------------------------------------------------------------
# Daily Counting per 1 Titik Kamera (/daily/traffic & /daily/people)
# ---------------------------------------------------------------------------

_DAILY_ROWID_CACHE: dict[tuple[str, str, str, datetime.date], tuple[int, int]] = {}
_TRAFFIC_TABLE_CACHE: dict[str, str] = {}


def _resolve_single_wilayah(raw_wilayah: Optional[str]) -> tuple[str, dict]:
    val = (raw_wilayah or "").strip().lower()
    if not val or val == "all":
        raise HTTPException(
            status_code=400,
            detail="Parameter wilayah wajib diisi 1 wilayah: kodal, sc-solo, sc-bali, sc-medan, sc-jogja, atau sc-bandung",
        )
    sm_by_id = {s["id"]: s for s in _sm_analitik_servers()}
    server_id = SM_WILAYAH_MAP.get(val)
    if not server_id:
        alt = val.replace("-", "_")
        if alt in sm_by_id:
            server_id = alt
    if not server_id or server_id not in sm_by_id:
        raise HTTPException(
            status_code=400,
            detail=f"Parameter wilayah '{raw_wilayah}' tidak valid. Pilihan: kodal, sc-solo, sc-bali, sc-medan, sc-jogja, sc-bandung",
        )
    return SM_SERVER_TO_WILAYAH.get(server_id, server_id), sm_by_id[server_id]


def _parse_tanggal(raw_tanggal: Optional[str]) -> datetime.date:
    if not raw_tanggal or not raw_tanggal.strip():
        return datetime.date.today()
    try:
        return datetime.date.fromisoformat(raw_tanggal.strip())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Format tanggal harus YYYY-MM-DD") from exc


def _resolve_traffic_table(conn, server_id: str) -> str:
    if server_id in _TRAFFIC_TABLE_CACHE:
        return _TRAFFIC_TABLE_CACHE[server_id]
    rows = conn.execute(
        """
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name IN ('summary_traffic_categories', 'summary_traffic_category')
        """
    ).fetchall()
    found = {_decode_text(r[0]) for r in rows}
    if "summary_traffic_categories" in found:
        tbl = "summary_traffic_categories"
    elif "summary_traffic_category" in found:
        tbl = "summary_traffic_category"
    else:
        raise HTTPException(
            status_code=404,
            detail=f"Tabel summary traffic tidak ditemukan di server {server_id}",
        )
    _TRAFFIC_TABLE_CACHE[server_id] = tbl
    return tbl


_DAILY_START_ROWID_CACHE: dict[tuple[str, str, str, datetime.date], int] = {}


def _today_wib() -> datetime.date:
    return (datetime.datetime.utcnow() + datetime.timedelta(hours=7)).date()


def _find_table_rowid_bounds(
    conn,
    server_id: str,
    db_name: str,
    table_name: str,
    target_date: datetime.date,
) -> tuple[Optional[int], Optional[int]]:
    """Binary search batas rowid untuk target_date pada tabel summary berbasis rowid."""
    if table_name not in ("summary_traffic_categories", "summary_traffic_category", "summary_human_body"):
        raise ValueError(f"Unsupported table: {table_name}")

    today = _today_wib()
    cache_key = (server_id, db_name, table_name, target_date)
    if target_date < today and cache_key in _DAILY_ROWID_CACHE:
        return _DAILY_ROWID_CACHE[cache_key]

    bounds = conn.execute(f"SELECT MIN(rowid), MAX(rowid) FROM public.{table_name}").fetchone()
    if not bounds or bounds[0] is None or bounds[1] is None:
        return None, None
    lo, hi = int(bounds[0]), int(bounds[1])

    # Fast path untuk hari ini: start_id tidak pernah berubah sepanjang hari, end_id selalu MAX(rowid)
    if target_date == today and cache_key in _DAILY_START_ROWID_CACHE:
        cached_start = _DAILY_START_ROWID_CACHE[cache_key]
        if cached_start <= hi:
            return cached_start, hi

    def first_row_at_or_after(rid: int):
        return conn.execute(
            f"SELECT rowid, ctddate FROM public.{table_name} WHERE rowid >= %s ORDER BY rowid ASC LIMIT 1",
            (rid,),
        ).fetchone()

    l, r = lo, hi
    start_id: Optional[int] = None
    while l <= r:
        mid = (l + r) // 2
        row = first_row_at_or_after(mid)
        if not row:
            break
        rid, dt = int(row[0]), row[1]
        if dt is None or dt < target_date:
            l = max(mid + 1, rid + 1)
        else:
            start_id = rid
            r = mid - 1

    if start_id is None:
        return None, None

    # Untuk hari ini, tidak perlu binary search besok — end_id adalah MAX(rowid) saat ini
    if target_date >= today:
        _DAILY_START_ROWID_CACHE[cache_key] = start_id
        return start_id, hi

    next_day = target_date + datetime.timedelta(days=1)
    l, r = start_id, hi
    end_id = hi
    while l <= r:
        mid = (l + r) // 2
        row = first_row_at_or_after(mid)
        if not row:
            break
        rid, dt = int(row[0]), row[1]
        if dt is None or dt < next_day:
            l = max(mid + 1, rid + 1)
        else:
            end_id = rid - 1
            r = mid - 1

    if end_id < start_id:
        return None, None

    if target_date < today:
        _DAILY_ROWID_CACHE[cache_key] = (start_id, end_id)
    return start_id, end_id


def _fetch_single_cctv_info(server: dict, wilayah_code: str, nama_cctv: str) -> Optional[dict[str, Any]]:
    try:
        with _connect(server, SM_ANALITIK_DB_NAME) as conn:
            conn.execute("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY")
            conn.execute("SET statement_timeout = 5000")
            sql = SM_ANALITIK_SQL.replace(
                "ORDER BY c.rowid",
                "WHERE LOWER(TRIM(COALESCE(c.nama_cctv, ''))) = LOWER(TRIM(%s))\nORDER BY c.rowid\nLIMIT 1",
            )
            r = conn.execute(sql, (nama_cctv,)).fetchone()
            if not r:
                return None
            nama_cctv_val = _decode_text(r[4])
            return {
                "wilayah": wilayah_code,
                "source_id": server["id"],
                "source_name": server["name"],
                "polda": _decode_text(r[0]),
                "polres": _decode_text(r[1]),
                "provinsi": _decode_text(r[2]),
                "kota": _decode_text(r[3]),
                "nama_cctv": nama_cctv_val,
                "lat": _decode_text(r[5]),
                "lng": _decode_text(r[6]),
                "status": _decode_text(r[7]),
                "rtsp_cctv": _decode_text(r[8]),
                "rtsp_cctv_public": _lookup_rtsp_public(nama_cctv_val),
                "hls_cctv": _decode_text(r[9]),
                "instansi": _decode_text(r[10]),
                "channel_id": _decode_text(r[11]),
                "jenis_cctv": _decode_text(r[12]),
                "keterangan_cctv": _decode_text(r[13]),
                "category": _decode_text(r[14]) if len(r) > 14 else None,
            }
    except Exception:
        return None


def _slug_key(label: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", (label or "").strip().lower()).strip("_")
    return slug or "lainnya"


def fetch_daily_traffic_response(
    wilayah: Optional[str],
    nama_cctv: str,
    tanggal: Optional[str] = None,
    willayah: Optional[str] = None,
    date: Optional[str] = None,
) -> dict[str, Any]:
    """Counting traffic per jam (00.00-24.00) dengan rincian jenis kendaraan untuk 1 titik kamera pada 1 tanggal."""
    started = time.perf_counter()
    wilayah_code, server = _resolve_single_wilayah(wilayah if wilayah is not None else willayah)
    cctv_name = (nama_cctv or "").strip()
    if not cctv_name:
        raise HTTPException(status_code=400, detail="Parameter nama_cctv wajib diisi")
    target_date = _parse_tanggal(tanggal if tanggal is not None else date)

    cctv_info = _fetch_single_cctv_info(server, wilayah_code, cctv_name)
    resolved_name = (cctv_info or {}).get("nama_cctv") or cctv_name

    try:
        with _connect(server, SM_ANALITIK_DB_NAME) as conn:
            with conn.transaction():
                conn.execute("SET LOCAL TRANSACTION READ ONLY")
                conn.execute("SET LOCAL statement_timeout = 15000")
                table_name = _resolve_traffic_table(conn, server["id"])
                master_jenis_rows = conn.execute(
                    """
                    SELECT DISTINCT jenis_kendaraan
                    FROM public.mstr_jenis_kendaraan
                    WHERE jenis_kendaraan IS NOT NULL AND TRIM(jenis_kendaraan) <> ''
                    ORDER BY jenis_kendaraan
                    """
                ).fetchall()
                start_id, end_id = _find_table_rowid_bounds(
                    conn, server["id"], SM_ANALITIK_DB_NAME, table_name, target_date
                )
                if (start_id is None or end_id is None) and table_name == "summary_traffic_categories":
                    # Fallback ke summary_traffic_category untuk data historis 2025 (mis. sc-bandung)
                    has_old = conn.execute("SELECT to_regclass('public.summary_traffic_category')").fetchone()
                    if has_old and has_old[0]:
                        alt_s, alt_e = _find_table_rowid_bounds(
                            conn, server["id"], SM_ANALITIK_DB_NAME, "summary_traffic_category", target_date
                        )
                        if alt_s is not None and alt_e is not None:
                            table_name, start_id, end_id = "summary_traffic_category", alt_s, alt_e
                agg_rows = []
                if start_id is not None and end_id is not None:
                    pad = 50000
                    agg_rows = conn.execute(
                        f"""
                        SELECT
                            EXTRACT(HOUR FROM s.ctdtime)::int AS jam_ke,
                            COALESCE(
                                NULLIF(TRIM(m.jenis_kendaraan), ''),
                                NULLIF(TRIM(s.car_type), ''),
                                'LAINNYA'
                            ) AS kategori,
                            COALESCE(SUM(s.jml), 0)::bigint AS total
                        FROM public.{table_name} s
                        LEFT JOIN public.dahua_car_type d ON d.codetype = s.car_type
                        LEFT JOIN public.mstr_jenis_kendaraan m ON m.rowid = d.jenis_kendaraan_id
                        WHERE s.rowid BETWEEN %s AND %s
                          AND s.ctddate = %s
                          AND LOWER(TRIM(COALESCE(s.channel_name, ''))) = LOWER(TRIM(%s))
                        GROUP BY jam_ke, kategori
                        """,
                        (max(0, start_id - pad), end_id + pad, target_date, resolved_name),
                    ).fetchall()
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Daily traffic DB error (%s): %s", server["id"], _raw_err(exc))
        raise HTTPException(
            status_code=503,
            detail=_public_db_detail(exc, "Gagal mengambil data traffic dari sumber database"),
        ) from exc

    # Siapkan daftar kategori (dari master + kategori lain yang muncul di data)
    cat_keys: list[str] = []
    cat_set: set[str] = set()
    for (j_name,) in master_jenis_rows:
        k = _slug_key(_decode_text(j_name) or "")
        if k not in cat_set:
            cat_set.add(k)
            cat_keys.append(k)

    counts: dict[tuple[int, str], int] = {}
    for jam, kategori, total in agg_rows:
        if jam is None:
            continue
        k = _slug_key(_decode_text(kategori) or "lainnya")
        if k not in cat_set:
            cat_set.add(k)
            cat_keys.append(k)
        key = (int(jam), k)
        counts[key] = counts.get(key, 0) + int(total or 0)

    totals_by_cat: dict[str, int] = {k: 0 for k in cat_keys}
    grand_total = 0
    rows: list[dict[str, Any]] = []
    for hour in range(24):
        row_item: dict[str, Any] = {
            "hour": hour,
            "jam": f"{hour:02d}.00-{hour + 1:02d}.00",
        }
        row_total = 0
        for k in cat_keys:
            val = counts.get((hour, k), 0)
            row_item[k] = val
            totals_by_cat[k] += val
            row_total += val
        row_item["total"] = row_total
        grand_total += row_total
        rows.append(row_item)

    totals_out: dict[str, int] = {**totals_by_cat, "total": grand_total}

    return {
        "wilayah": wilayah_code,
        "server_id": server["id"],
        "server_name": server["name"],
        "db_name": SM_ANALITIK_DB_NAME,
        "table_name": table_name,
        "tanggal": target_date.isoformat(),
        "nama_cctv": resolved_name,
        "cctv": cctv_info,
        "categories": cat_keys,
        "rows": rows,
        "totals": totals_out,
        "latency_ms": round((time.perf_counter() - started) * 1000),
    }


def fetch_daily_people_response(
    wilayah: Optional[str],
    nama_cctv: str,
    tanggal: Optional[str] = None,
    willayah: Optional[str] = None,
    date: Optional[str] = None,
) -> dict[str, Any]:
    """Counting people mobility per jam (00.00-24.00) dengan rincian gender untuk 1 titik kamera pada 1 tanggal."""
    started = time.perf_counter()
    wilayah_code, server = _resolve_single_wilayah(wilayah if wilayah is not None else willayah)
    cctv_name = (nama_cctv or "").strip()
    if not cctv_name:
        raise HTTPException(status_code=400, detail="Parameter nama_cctv wajib diisi")
    target_date = _parse_tanggal(tanggal if tanggal is not None else date)

    cctv_info = _fetch_single_cctv_info(server, wilayah_code, cctv_name)
    resolved_name = (cctv_info or {}).get("nama_cctv") or cctv_name

    try:
        with _connect(server, PEOPLE_DB_NAME) as conn:
            with conn.transaction():
                conn.execute("SET LOCAL TRANSACTION READ ONLY")
                conn.execute("SET LOCAL statement_timeout = 15000")
                start_id, end_id = _find_table_rowid_bounds(
                    conn, server["id"], PEOPLE_DB_NAME, PEOPLE_TABLE_NAME, target_date
                )
                agg_rows = []
                if start_id is not None and end_id is not None:
                    pad = 50000
                    agg_rows = conn.execute(
                        f"""
                        SELECT
                            EXTRACT(HOUR FROM ctdtime)::int AS jam_ke,
                            COALESCE(gender, '0') AS gender,
                            COALESCE(SUM(jml), 0)::bigint AS total
                        FROM public.{PEOPLE_TABLE_NAME}
                        WHERE rowid BETWEEN %s AND %s
                          AND ctddate = %s
                          AND LOWER(TRIM(COALESCE(channel_name, ''))) = LOWER(TRIM(%s))
                        GROUP BY jam_ke, COALESCE(gender, '0')
                        """,
                        (max(0, start_id - pad), end_id + pad, target_date, resolved_name),
                    ).fetchall()
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Daily people DB error (%s): %s", server["id"], _raw_err(exc))
        raise HTTPException(
            status_code=503,
            detail=_public_db_detail(exc, "Gagal mengambil data people dari sumber database"),
        ) from exc

    counts: dict[tuple[int, str], int] = {}
    for jam, g_code, total in agg_rows:
        if jam is None:
            continue
        g_norm = str(_decode_text(g_code) or "0").strip()
        if g_norm not in PEOPLE_GENDER_MAP:
            g_norm = "0"
        key = (int(jam), g_norm)
        counts[key] = counts.get(key, 0) + int(total or 0)

    rows: list[dict[str, Any]] = []
    grand_pria = 0
    grand_wanita = 0
    grand_unknown = 0
    for hour in range(24):
        p = counts.get((hour, "1"), 0)
        w = counts.get((hour, "2"), 0)
        u = counts.get((hour, "0"), 0)
        tot = p + w + u
        grand_pria += p
        grand_wanita += w
        grand_unknown += u
        rows.append(
            {
                "hour": hour,
                "jam": f"{hour:02d}.00-{hour + 1:02d}.00",
                "pria": p,
                "wanita": w,
                "tidak_teridentifikasi": u,
                "total": tot,
            }
        )

    return {
        "wilayah": wilayah_code,
        "server_id": server["id"],
        "server_name": server["name"],
        "db_name": PEOPLE_DB_NAME,
        "table_name": PEOPLE_TABLE_NAME,
        "tanggal": target_date.isoformat(),
        "nama_cctv": resolved_name,
        "cctv": cctv_info,
        "gender_mapping": PEOPLE_GENDER_MAP,
        "rows": rows,
        "totals": {
            "pria": grand_pria,
            "wanita": grand_wanita,
            "tidak_teridentifikasi": grand_unknown,
            "total": grand_pria + grand_wanita + grand_unknown,
        },
        "latency_ms": round((time.perf_counter() - started) * 1000),
    }


@router.get("/daily/traffic")
def get_daily_traffic_api(
    wilayah: Optional[str] = Query(default=None, description="Kode wilayah: sc-solo, sc-bali, sc-medan, sc-jogja, sc-bandung"),
    willayah: Optional[str] = Query(default=None, description="Alias parameter wilayah"),
    nama_cctv: str = Query(..., description="Nama CCTV sesuai field nama_cctv dari /get-cctv"),
    tanggal: Optional[str] = Query(default=None, description="Tanggal YYYY-MM-DD (default hari ini)"),
    date: Optional[str] = Query(default=None, description="Alias parameter tanggal"),
):
    return fetch_daily_traffic_response(
        wilayah=wilayah, willayah=willayah, nama_cctv=nama_cctv, tanggal=tanggal, date=date
    )


@router.get("/daily/people")
def get_daily_people_api(
    wilayah: Optional[str] = Query(default=None, description="Kode wilayah: sc-solo, sc-bali, sc-medan, sc-jogja, sc-bandung"),
    willayah: Optional[str] = Query(default=None, description="Alias parameter wilayah"),
    nama_cctv: str = Query(..., description="Nama CCTV sesuai field nama_cctv dari /get-cctv"),
    tanggal: Optional[str] = Query(default=None, description="Tanggal YYYY-MM-DD (default hari ini)"),
    date: Optional[str] = Query(default=None, description="Alias parameter tanggal"),
):
    return fetch_daily_people_response(
        wilayah=wilayah, willayah=willayah, nama_cctv=nama_cctv, tanggal=tanggal, date=date
    )


# ---------------------------------------------------------------------------
# RTSP -> MJPEG Live Relay (/stream/rtsp & /api/integrations/stream/rtsp)
# Mengambil field rtsp_cctv langsung dari /get-cctv sesuai (wilayah, nama_cctv)
# ---------------------------------------------------------------------------

_RTSP_LOOKUP_CACHE: dict[str, tuple[float, dict[str, str]]] = {}
_RTSP_CACHE_TTL_SEC = 120.0
_RTSP_MAX_CONCURRENT = 24
_RTSP_ACTIVE_STREAMS = 0


def _lookup_rtsp_cctv(wilayah: Optional[str], nama_cctv: str) -> tuple[str, str]:
    wilayah_norm, srv = _resolve_single_wilayah(wilayah)
    now = time.monotonic()
    cached = _RTSP_LOOKUP_CACHE.get(wilayah_norm)
    if cached and now - cached[0] < _RTSP_CACHE_TTL_SEC:
        mapping = cached[1]
    else:
        _, rows = _fetch_sm_analitik_server(srv, None)
        mapping = {}
        for row in rows:
            nm = str(row.get("nama_cctv") or "").strip()
            rtsp = str(row.get("rtsp_cctv") or "").strip()
            if nm and rtsp:
                mapping[nm.lower()] = rtsp
        _RTSP_LOOKUP_CACHE[wilayah_norm] = (now, mapping)

    target = nama_cctv.strip().lower()
    rtsp_url = mapping.get(target)
    if not rtsp_url:
        for k, v in mapping.items():
            if target in k or k in target:
                rtsp_url = v
                break
    if not rtsp_url or not re.match(r"^(rtsp|rtmp)://", rtsp_url, re.IGNORECASE):
        raise HTTPException(
            status_code=404,
            detail=f"Field rtsp_cctv tidak tersedia untuk CCTV '{nama_cctv}' pada wilayah '{wilayah_norm}'",
        )
    return wilayah_norm, rtsp_url


async def stream_rtsp_response(
    request: Request,
    wilayah: Optional[str] = None,
    willayah: Optional[str] = None,
    nama_cctv: str = "",
) -> StreamingResponse:
    global _RTSP_ACTIVE_STREAMS
    if not shutil.which("ffmpeg"):
        raise HTTPException(status_code=503, detail="ffmpeg tidak tersedia di server untuk relay RTSP")
    if _RTSP_ACTIVE_STREAMS >= _RTSP_MAX_CONCURRENT:
        raise HTTPException(status_code=503, detail="Batas maksimum stream RTSP aktif tercapai")

    raw_wilayah = wilayah if wilayah is not None else willayah
    _, rtsp_url = await asyncio.to_thread(_lookup_rtsp_cctv, raw_wilayah, nama_cctv)

    cmd = [
        "ffmpeg",
        "-nostdin",
        "-loglevel",
        "error",
        "-rtsp_transport",
        "tcp",
        "-rw_timeout",
        "10000000",
        "-i",
        rtsp_url,
        "-an",
        "-vf",
        "scale=640:-2",
        "-r",
        "5",
        "-q:v",
        "6",
        "-f",
        "mjpeg",
        "-",
    ]
    proc = await asyncio.create_subprocess_exec(
        *cmd,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
    )

    async def frame_generator():
        global _RTSP_ACTIVE_STREAMS
        _RTSP_ACTIVE_STREAMS += 1
        buf = bytearray()
        try:
            assert proc.stdout is not None
            while True:
                if await request.is_disconnected():
                    break
                try:
                    chunk = await asyncio.wait_for(proc.stdout.read(16384), timeout=15.0)
                except asyncio.TimeoutError:
                    break
                if not chunk:
                    break
                buf.extend(chunk)
                while True:
                    start = buf.find(b"\xff\xd8")
                    if start == -1:
                        if len(buf) > 262144:
                            buf.clear()
                        break
                    end = buf.find(b"\xff\xd9", start + 2)
                    if end == -1:
                        if start > 0:
                            del buf[:start]
                        break
                    jpg = bytes(buf[start : end + 2])
                    del buf[: end + 2]
                    yield (
                        b"--frame\r\n"
                        b"Content-Type: image/jpeg\r\n"
                        + f"Content-Length: {len(jpg)}\r\n\r\n".encode("ascii")
                        + jpg
                        + b"\r\n"
                    )
        finally:
            _RTSP_ACTIVE_STREAMS = max(0, _RTSP_ACTIVE_STREAMS - 1)
            if proc.returncode is None:
                try:
                    proc.kill()
                except ProcessLookupError:
                    pass
                try:
                    await asyncio.wait_for(proc.wait(), timeout=3.0)
                except Exception:
                    pass

    return StreamingResponse(
        frame_generator(),
        media_type="multipart/x-mixed-replace; boundary=frame",
        headers={
            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
            "Pragma": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/stream/rtsp")
async def get_stream_rtsp_api(
    request: Request,
    wilayah: Optional[str] = Query(default=None, description="Kode wilayah: sc-solo, sc-bali, sc-medan, sc-jogja, sc-bandung"),
    willayah: Optional[str] = Query(default=None, description="Alias parameter wilayah"),
    nama_cctv: str = Query(..., description="Nama CCTV sesuai field nama_cctv dari /get-cctv"),
):
    return await stream_rtsp_response(request=request, wilayah=wilayah, willayah=willayah, nama_cctv=nama_cctv)


@router.post("/history-nataru-jogja/infografis")
async def generate_history_nataru_jogja_infografis():
    """
    Proxy dinamis ke Alesha AI (`POST /api/reports/auto-schedule/jogja-nataru/generate`)
    untuk membuat Infografis Perbandingan Operasi Lilin 2024–2026 SC Jogja secara live
    (otomatis menyesuaikan jumlah hari berjalan H1..H_N, tanpa kirim WA).
    """
    import base64
    import json as _json
    import ssl
    import urllib.error
    import urllib.request

    alesha_base = settings.ALESHA_API_URL
    gen_url = f"{alesha_base}/api/reports/auto-schedule/jogja-nataru/generate"

    def _call_alesha() -> dict[str, Any]:
        ctx = ssl._create_unverified_context()
        ua = "LapharTraffic/1.0"
        req = urllib.request.Request(
            gen_url,
            data=b"{}",
            headers={
                "Content-Type": "application/json",
                "Accept": "application/json",
                "User-Agent": ua,
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=120, context=ctx) as resp:
            body = _json.loads(resp.read().decode("utf-8"))

        payload = body.get("data") or body
        artifact = payload.get("artifact") or {}
        image_data_url = str(artifact.get("image_data_url") or "").strip()
        if not image_data_url:
            dl_url = str(artifact.get("download_url") or "").strip()
            if not dl_url:
                raise RuntimeError("Alesha API tidak mengembalikan image_data_url maupun download_url infografis.")
            full_img_url = dl_url if dl_url.startswith(("http://", "https://")) else f"{alesha_base}{dl_url}"
            img_req = urllib.request.Request(full_img_url, headers={"User-Agent": ua}, method="GET")
            with urllib.request.urlopen(img_req, timeout=60, context=ctx) as img_resp:
                png_bytes = img_resp.read()
            b64 = base64.b64encode(png_bytes).decode("ascii")
            image_data_url = f"data:image/png;base64,{b64}"

        return {
            "success": True,
            "filename": artifact.get("filename") or "infografis_perbandingan_nataru_jogja_2024_2026.png",
            "dimensions": artifact.get("dimensions") or "1600x1548",
            "compare_days": payload.get("compare_days") or artifact.get("compare_days"),
            "date_label": artifact.get("date_label") or "",
            "summary": payload.get("summary") or {},
            "prediction": payload.get("prediction") or {},
            "image_data_url": image_data_url,
        }

    try:
        return await asyncio.to_thread(_call_alesha)
    except urllib.error.HTTPError as exc:
        err_body = ""
        try:
            err_body = exc.read().decode("utf-8", errors="ignore")[:300]
        except Exception:
            pass
        raise HTTPException(
            status_code=502,
            detail=f"Gagal generate infografis dari Alesha ({exc.code}): {err_body or exc.reason}",
        ) from exc
    except Exception as exc:
        logger.warning("Generate Infografis History Nataru Jogja gagal: %s", exc)
        raise HTTPException(
            status_code=502,
            detail=f"Gagal menghubungi layanan infografis Alesha ({alesha_base}): {exc}",
        ) from exc


# ---------------------------------------------------------------------------
# History Nataru SC Bandung (2025-2026 & 2026-2027) — 14 CCTV Traffic + 2 CCTV People
# ---------------------------------------------------------------------------
_BANDUNG_NATARU_PERIODS: dict[str, dict[str, Any]] = {
    "2025-2026": {
        "key": "2025-2026",
        "label": "OPERASI LILIN 2025",
        "start_date": datetime.date(2025, 12, 20),
        "end_date": datetime.date(2026, 1, 2),
        "table": "summary_traffic_category",
    },
    "2026-2027": {
        "key": "2026-2027",
        "label": "OPERASI LILIN 2026",
        "start_date": datetime.date(2026, 12, 23),
        "end_date": datetime.date(2027, 1, 3),
        "table": "summary_traffic_categories",
    },
}

_BANDUNG_TRAFFIC_SPECS: list[tuple[str, str, str]] = [
    ("SP3 Ledeng (IN)", "CTV001-SMCT-SP3-LEDENG", "IN"),
    ("SP3 Cibeureum (IN)", "CTV002-SMCT-SP3-CIBEUREUM", "IN"),
    ("SP Pasirkoja (IN)", "CTV003-SMCT-SP-PASIRKOJA", "IN"),
    ("SP Kopo (IN)", "CTV004-SMCT-SP-KOPO", "IN"),
    ("Exit Tol Buah Batu (IN)", "CTV005-SMCT-EXIT-TOL-BUAH-BATU", "IN"),
    ("SP3 Cibiru (IN)", "CTV006-SMCT-SP3-CIBIRU", "IN"),
    ("Moh Toha RS Sartika Asih (IN)", "CTV138-KOM-MOH TOHA-RS SARTIKA ASIH", "IN"),
    ("SP3 Ledeng (OUT)", "CTV023-SP3-LEDENG-OUT", "OUT"),
    ("SP3 Cibeureum (OUT)", "CTV024-SP3-CIBEUREUM-OUT", "OUT"),
    ("SP3 Cibiru (OUT)", "CTV028-SP3-CIBIRU-OUT", "OUT"),
    ("Terusan Buah Batu Jembatan Tol (OUT)", "CTV123-KOM-TERUSAN-BUAH-BATU-JEMBATAN-TOL", "OUT"),
    ("Cibaduyut Dekat TPS (OUT)", "CTV133-KOM-CIBADUYUT-DEKAT TPS", "OUT"),
    ("Moh Toha RS Sartika Asih (OUT)", "CTV139-KOM-MOH TOHA-RS SARTIKA ASIH", "OUT"),
    ("Kopo Miko Mall (OUT)", "CTV203-KOM-KOPO MIKO MALL", "OUT"),
]

_BANDUNG_PEOPLE_CAMS: list[tuple[str, str]] = [
    ("Asia Afrika", "CTV008-SMCT-SP-ASIA-AFRIKA"),
    ("Asia Afrika BRI", "CTV031-KOM-ASIA-AFRIKA-BRI"),
]

_BANDUNG_TRAFFIC_PAIRS: list[dict[str, str]] = [
    {"key": "sp3_ledeng", "label": "SP3 LEDENG", "in_nama": "CTV001-SMCT-SP3-LEDENG", "out_nama": "CTV023-SP3-LEDENG-OUT"},
    {"key": "sp3_cibeureum", "label": "SP3 CIBEUREUM", "in_nama": "CTV002-SMCT-SP3-CIBEUREUM", "out_nama": "CTV024-SP3-CIBEUREUM-OUT"},
    {"key": "sp3_cibiru", "label": "SP3 CIBIRU", "in_nama": "CTV006-SMCT-SP3-CIBIRU", "out_nama": "CTV028-SP3-CIBIRU-OUT"},
    {"key": "buah_batu", "label": "BUAH BATU", "in_nama": "CTV005-SMCT-EXIT-TOL-BUAH-BATU", "out_nama": "CTV123-KOM-TERUSAN-BUAH-BATU-JEMBATAN-TOL"},
    {"key": "moh_toha", "label": "MOH TOHA RS SARTIKA ASIH", "in_nama": "CTV138-KOM-MOH TOHA-RS SARTIKA ASIH", "out_nama": "CTV139-KOM-MOH TOHA-RS SARTIKA ASIH"},
    {"key": "sp_kopo", "label": "SP KOPO / MIKO MALL", "in_nama": "CTV004-SMCT-SP-KOPO", "out_nama": "CTV203-KOM-KOPO MIKO MALL"},
    {"key": "sp_pasirkoja", "label": "PASIRKOJA / CIBADUYUT", "in_nama": "CTV003-SMCT-SP-PASIRKOJA", "out_nama": "CTV133-KOM-CIBADUYUT-DEKAT TPS"},
]

_BANDUNG_JENIS_OPTIONS: list[str] = ["SEPEDA MOTOR", "MOBIL PENUMPANG", "BUS", "MOBIL BARANG"]

_BANDUNG_NATARU_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}


def _merge_nataru_live_day(base_res: dict[str, Any], today_res: dict[str, Any], today_iso: str) -> dict[str, Any]:
    """Gabungkan cache permanen hari selesai (H1..H-1) dengan query live hari berjalan (1 hari saja)."""
    t_row = next((r for r in (today_res.get("rows") or []) if r.get("date") == today_iso), None)
    p_row = next((r for r in (today_res.get("people_rows") or []) if r.get("date") == today_iso), None)
    merged_rows = [
        (t_row if (t_row is not None and r.get("date") == today_iso) else r)
        for r in (base_res.get("rows") or [])
    ]
    merged_pp = [
        (p_row if (p_row is not None and r.get("date") == today_iso) else r)
        for r in (base_res.get("people_rows") or [])
    ]
    return {
        **base_res,
        "rows": merged_rows,
        "people_rows": merged_pp,
        "latency_ms": int(today_res.get("latency_ms") or 0),
    }


@router.get("/history-nataru-bandung")
def get_history_nataru_bandung(
    periode: str = Query(default="2025-2026", description="Periode: 2025-2026 atau 2026-2027"),
):
    """Agregasi harian Traffic (14 CCTV + 4 jenis kendaraan) & People Counting (2 CCTV + pola 24 jam) SC Bandung."""
    pk = (periode or "2025-2026").strip()
    if pk not in _BANDUNG_NATARU_PERIODS:
        raise HTTPException(status_code=400, detail=f"Periode tidak valid: {pk}. Gunakan 2025-2026 atau 2026-2027.")

    cfg = _BANDUNG_NATARU_PERIODS[pk]
    start_d: datetime.date = cfg["start_date"]
    end_d: datetime.date = cfg["end_date"]
    table_name: str = cfg["table"]
    today_d = _today_wib()
    is_backdate = end_d < today_d

    def _compute(q_start: datetime.date, q_end: datetime.date) -> dict[str, Any]:
        server = _find_server("sm_bandung")
        cam_dir = {cam: d for _, cam, d in _BANDUNG_TRAFFIC_SPECS}
        cam_names = [cam for _, cam, _ in _BANDUNG_TRAFFIC_SPECS]
        pp_names = [cam for _, cam in _BANDUNG_PEOPLE_CAMS]

        days_list: list[datetime.date] = []
        cur = start_d
        while cur <= end_d:
            days_list.append(cur)
            cur += datetime.timedelta(days=1)

        tr_by_day: dict[str, dict[str, Any]] = {
            d.isoformat(): {
                "date": d.isoformat(),
                "jumlah_masuk": 0,
                "jumlah_keluar": 0,
                "values": {},
                "by_jenis": {j: 0 for j in _BANDUNG_JENIS_OPTIONS},
                "by_cam_jenis": {},
            }
            for d in days_list
        }
        pp_by_day: dict[str, dict[str, Any]] = {
            d.isoformat(): {"date": d.isoformat(), "jumlah_pria": 0, "jumlah_wanita": 0, "by_cam": {}}
            for d in days_list
        }
        pp_hourly_sum = [0] * 24

        started = time.perf_counter()
        try:
            with _connect(server, SM_ANALITIK_DB_NAME) as conn:
                with conn.transaction():
                    conn.execute("SET LOCAL TRANSACTION READ ONLY")
                    conn.execute("SET LOCAL statement_timeout = 90000")

                    # 1. Traffic aggregated by (ctddate, channel_name, jenis_kendaraan) using rowid bounds
                    eff_end = min(q_end, today_d)
                    if q_start == eff_end:
                        s_id, e_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, table_name, q_start)
                    else:
                        s_id, _ = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, table_name, q_start)
                        _, e_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, table_name, eff_end)
                        probe_d = eff_end
                        while e_id is None and probe_d > q_start:
                            probe_d -= datetime.timedelta(days=1)
                            _, e_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, table_name, probe_d)

                    if s_id is not None and e_id is not None:
                        pad = 80000
                        t_rows = conn.execute(
                            f"""
                            SELECT
                                s.ctddate,
                                s.channel_name,
                                COALESCE(m.jenis_kendaraan, 'LAINNYA') AS jenis,
                                SUM(COALESCE(s.jml, 0)) AS tot
                            FROM public.{table_name} s
                            LEFT JOIN public.dahua_car_type d ON d.codetype::text = s.car_type::text
                            LEFT JOIN public.mstr_jenis_kendaraan m ON m.rowid = d.jenis_kendaraan_id
                            WHERE s.rowid BETWEEN %s AND %s
                              AND s.ctddate BETWEEN %s AND %s
                              AND s.channel_name = ANY(%s)
                            GROUP BY s.ctddate, s.channel_name, COALESCE(m.jenis_kendaraan, 'LAINNYA')
                            """,
                            (max(0, s_id - pad), e_id + pad, q_start, eff_end, cam_names),
                        ).fetchall()
                        for dt_v, ch, jn, tot_v in t_rows:
                            iso = dt_v.isoformat() if hasattr(dt_v, "isoformat") else str(dt_v)
                            slot = tr_by_day.get(iso)
                            if not slot:
                                continue
                            cnt = int(tot_v or 0)
                            direction = cam_dir.get(ch, "IN")
                            if direction == "IN":
                                slot["jumlah_masuk"] += cnt
                            else:
                                slot["jumlah_keluar"] += cnt
                            slot["values"][ch] = slot["values"].get(ch, 0) + cnt
                            ju = str(jn or "").upper()
                            if ju in slot["by_jenis"]:
                                slot["by_jenis"][ju] += cnt
                                cam_j = slot["by_cam_jenis"].setdefault(ch, {})
                                cam_j[ju] = cam_j.get(ju, 0) + cnt

                    # 2. People Counting aggregated by (ctddate, channel_name, hour, gender) from summary_human_body
                    if q_start == eff_end:
                        ps_id, pe_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, "summary_human_body", q_start)
                    else:
                        ps_id, _ = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, "summary_human_body", q_start)
                        _, pe_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, "summary_human_body", eff_end)
                        probe_p = eff_end
                        while pe_id is None and probe_p > q_start:
                            probe_p -= datetime.timedelta(days=1)
                            _, pe_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, "summary_human_body", probe_p)

                    if ps_id is not None and pe_id is not None:
                        pad = 80000
                        p_rows = conn.execute(
                            """
                            SELECT
                                ctddate,
                                channel_name,
                                COALESCE(NULLIF(split_part(ctdtime::text, ':', 1), '')::int, 0) AS hr,
                                LOWER(COALESCE(gender::text, '')) AS g,
                                SUM(COALESCE(jml, 0)) AS tot
                            FROM public.summary_human_body
                            WHERE rowid BETWEEN %s AND %s
                              AND ctddate BETWEEN %s AND %s
                              AND channel_name = ANY(%s)
                            GROUP BY ctddate, channel_name, COALESCE(NULLIF(split_part(ctdtime::text, ':', 1), '')::int, 0), LOWER(COALESCE(gender::text, ''))
                            """,
                            (max(0, ps_id - pad), pe_id + pad, q_start, eff_end, pp_names),
                        ).fetchall()
                        for dt_v, ch, hr_v, g_v, tot_v in p_rows:
                            iso = dt_v.isoformat() if hasattr(dt_v, "isoformat") else str(dt_v)
                            slot = pp_by_day.get(iso)
                            if not slot:
                                continue
                            cnt = int(tot_v or 0)
                            cam_slot = slot["by_cam"].setdefault(ch, {"pria": 0, "wanita": 0})
                            if g_v in ("1", "male", "pria", "m", "laki-laki"):
                                slot["jumlah_pria"] += cnt
                                cam_slot["pria"] += cnt
                            else:
                                slot["jumlah_wanita"] += cnt
                                cam_slot["wanita"] += cnt
                            h_int = int(hr_v or 0)
                            if 0 <= h_int < 24 and iso < today_d.isoformat():
                                pp_hourly_sum[h_int] += cnt
        except HTTPException:
            raise
        except Exception as exc:
            logger.warning("History Nataru Bandung error (%s): %s", pk, exc)
            raise HTTPException(status_code=503, detail=f"Gagal memuat history Nataru Bandung: {exc}") from exc

        return {
            "wilayah": "sc-bandung",
            "periode": pk,
            "periode_label": cfg["label"],
            "start_date": start_d.isoformat(),
            "end_date": end_d.isoformat(),
            "locations": [{"key": cam, "label": lbl, "direction": d} for lbl, cam, d in _BANDUNG_TRAFFIC_SPECS],
            "people_locations": [{"key": cam, "label": lbl} for lbl, cam in _BANDUNG_PEOPLE_CAMS],
            "rows": [tr_by_day[d.isoformat()] for d in days_list],
            "people_rows": [pp_by_day[d.isoformat()] for d in days_list],
            "people_hourly_sum": pp_hourly_sum,
            "latency_ms": round((time.perf_counter() - started) * 1000),
        }

    if not is_backdate and start_d < today_d <= end_d:
        yesterday_d = today_d - datetime.timedelta(days=1)
        base_res = _cached_fetch(
            namespace="history_nataru_bandung",
            key=f"{pk}_upto_{yesterday_d.isoformat()}",
            is_backdate=True,
            compute_fn=lambda: _compute(start_d, yesterday_d),
            live_ttl_sec=180.0,
        )
        today_res = _cached_fetch(
            namespace="history_nataru_bandung",
            key=f"{pk}_day_{today_d.isoformat()}",
            is_backdate=False,
            compute_fn=lambda: _compute(today_d, today_d),
            live_ttl_sec=5.0,
        )
        return _merge_nataru_live_day(base_res, today_res, today_d.isoformat())

    return _cached_fetch(
        namespace="history_nataru_bandung",
        key=pk,
        is_backdate=is_backdate,
        compute_fn=lambda: _compute(start_d, end_d),
        live_ttl_sec=0.0,
    )


@router.get("/history-nataru-bandung/table")
def get_history_nataru_bandung_table(
    periode: str = Query(default="2025-2026", description="Periode: 2025-2026 atau 2026-2027"),
    jenis_kendaraan: Optional[str] = Query(default=None, description="Opsional filter jenis kendaraan"),
):
    """Format tabel harian Traffic History Nataru SC Bandung (7 koridor Masuk/Keluar) identik dengan tab History Nataru Jogja."""
    base = get_history_nataru_bandung(periode=periode)
    jn_f = (jenis_kendaraan or "").strip().upper() or None

    period_opts = [
        {
            "key": k,
            "label": v["label"],
            "start_date": v["start_date"].isoformat(),
            "end_date": v["end_date"].isoformat(),
        }
        for k, v in _BANDUNG_NATARU_PERIODS.items()
    ]

    tot_by_loc = {p["key"]: {"masuk": 0, "keluar": 0} for p in _BANDUNG_TRAFFIC_PAIRS}
    tot_in = 0
    tot_out = 0
    rows_out: list[dict[str, Any]] = []

    for r in base["rows"]:
        vals_out: dict[str, dict[str, int]] = {}
        r_in = 0
        r_out = 0
        for pair in _BANDUNG_TRAFFIC_PAIRS:
            in_cam = pair["in_nama"]
            out_cam = pair["out_nama"]
            if jn_f:
                v_in = int(((r.get("by_cam_jenis") or {}).get(in_cam) or {}).get(jn_f) or 0)
                v_out = int(((r.get("by_cam_jenis") or {}).get(out_cam) or {}).get(jn_f) or 0)
            else:
                v_in = int((r.get("values") or {}).get(in_cam) or 0)
                v_out = int((r.get("values") or {}).get(out_cam) or 0)
            vals_out[pair["key"]] = {"masuk": v_in, "keluar": v_out}
            r_in += v_in
            r_out += v_out
            tot_by_loc[pair["key"]]["masuk"] += v_in
            tot_by_loc[pair["key"]]["keluar"] += v_out
        tot_in += r_in
        tot_out += r_out
        rows_out.append({
            "date": r["date"],
            "values": vals_out,
            "jumlah_masuk": r_in,
            "jumlah_keluar": r_out,
        })

    return {
        "wilayah": "sc-bandung",
        "periode": base["periode"],
        "periode_label": base["periode_label"],
        "start_date": base["start_date"],
        "end_date": base["end_date"],
        "period_options": period_opts,
        "jenis_kendaraan": jn_f,
        "jenis_options": list(_BANDUNG_JENIS_OPTIONS),
        "locations": [
            {
                "key": p["key"],
                "label": p["label"],
                "in_code": p["in_nama"].split("-")[0],
                "in_nama": p["in_nama"],
                "out_code": p["out_nama"].split("-")[0],
                "out_nama": p["out_nama"],
            }
            for p in _BANDUNG_TRAFFIC_PAIRS
        ],
        "rows": rows_out,
        "totals": {
            "by_location": tot_by_loc,
            "jumlah_masuk": tot_in,
            "jumlah_keluar": tot_out,
        },
        "latency_ms": base["latency_ms"],
    }


@router.get("/history-nataru-bandung/people")
def get_history_nataru_bandung_people(
    periode: str = Query(default="2025-2026", description="Periode: 2025-2026 atau 2026-2027"),
):
    """Format tabel harian Counting People History Nataru SC Bandung (2 CCTV Asia Afrika) identik dengan tab History Nataru Jogja."""
    base = get_history_nataru_bandung(periode=periode)
    locs_meta = [
        {"key": f"pp_{i}", "label": lbl.upper(), "cam": cam, "cctv_count": 1, "channels": [cam], "match": cam}
        for i, (lbl, cam) in enumerate(_BANDUNG_PEOPLE_CAMS)
    ]

    jumlah_by_loc = {lm["key"]: {"pria": 0, "wanita": 0} for lm in locs_meta}
    tot_pria = 0
    tot_wanita = 0
    rows_out: list[dict[str, Any]] = []

    for pr in base["people_rows"]:
        vals_out: dict[str, dict[str, int]] = {}
        r_p = 0
        r_w = 0
        by_cam = pr.get("by_cam") or {}
        for lm in locs_meta:
            c = by_cam.get(lm["cam"]) or {}
            vp = int(c.get("pria") or 0)
            vw = int(c.get("wanita") or 0)
            vals_out[lm["key"]] = {"pria": vp, "wanita": vw}
            r_p += vp
            r_w += vw
            jumlah_by_loc[lm["key"]]["pria"] += vp
            jumlah_by_loc[lm["key"]]["wanita"] += vw
        tot_pria += r_p
        tot_wanita += r_w
        rows_out.append({
            "date": pr["date"],
            "values": vals_out,
            "jumlah_pria": r_p,
            "jumlah_wanita": r_w,
            "jumlah_total": r_p + r_w,
        })

    return {
        "wilayah": "sc-bandung",
        "periode": base["periode"],
        "periode_label": base["periode_label"],
        "start_date": base["start_date"],
        "end_date": base["end_date"],
        "locations": locs_meta,
        "rows": rows_out,
        "jumlah": jumlah_by_loc,
        "total_keseluruhan": {k: v["pria"] + v["wanita"] for k, v in jumlah_by_loc.items()},
        "total_pria": tot_pria,
        "total_wanita": tot_wanita,
        "grand_total": tot_pria + tot_wanita,
        "latency_ms": base["latency_ms"],
    }


@router.get("/history-nataru-bandung/api")
def get_history_nataru_bandung_api(
    periode: str = Query(default="all", description="Periode: all, 2025-2026, atau 2026-2027"),
):
    """API JSON gabungan Traffic + People Counting History Nataru SC Bandung."""
    p = (periode or "all").strip().lower()
    if p == "all":
        keys = ["2025-2026", "2026-2027"]
    elif p in ("2025", "2025-2026"):
        keys = ["2025-2026"]
    elif p in ("2026", "2026-2027"):
        keys = ["2026-2027"]
    else:
        raise HTTPException(status_code=400, detail=f"Periode tidak valid: {periode}")
    return {
        "wilayah": "sc-bandung",
        "periode": p,
        "data": {k: get_history_nataru_bandung(periode=k) for k in keys},
    }


@router.post("/history-nataru-bandung/infografis")
async def generate_history_nataru_bandung_infografis():
    """Proxy dinamis ke Alesha AI (`POST /api/reports/auto-schedule/bandung-nataru/generate`) untuk SC Bandung."""
    import base64
    import json as _json
    import ssl
    import urllib.error
    import urllib.request

    alesha_base = settings.ALESHA_API_URL
    gen_url = f"{alesha_base}/api/reports/auto-schedule/bandung-nataru/generate"

    def _call_alesha() -> dict[str, Any]:
        ctx = ssl._create_unverified_context()
        ua = "LapharTraffic/1.0"
        req = urllib.request.Request(
            gen_url,
            data=b"{}",
            headers={"Content-Type": "application/json", "Accept": "application/json", "User-Agent": ua},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=180, context=ctx) as resp:
            body = _json.loads(resp.read().decode("utf-8"))

        payload = body.get("data") or body
        artifact = payload.get("artifact") or {}
        image_data_url = str(artifact.get("image_data_url") or "").strip()
        if not image_data_url:
            dl_url = str(artifact.get("download_url") or "").strip()
            if not dl_url:
                raise RuntimeError("Alesha API tidak mengembalikan image_data_url infografis Bandung.")
            full_img_url = dl_url if dl_url.startswith(("http://", "https://")) else f"{alesha_base}{dl_url}"
            img_req = urllib.request.Request(full_img_url, headers={"User-Agent": ua}, method="GET")
            with urllib.request.urlopen(img_req, timeout=60, context=ctx) as img_resp:
                b64 = base64.b64encode(img_resp.read()).decode("ascii")
            image_data_url = f"data:image/png;base64,{b64}"

        return {
            "success": True,
            "filename": artifact.get("filename") or "infografis_prediksi_proyeksi_nataru_bandung_2026.png",
            "dimensions": artifact.get("dimensions") or "1920x1080",
            "compare_days": payload.get("compare_days") or artifact.get("compare_days"),
            "date_label": artifact.get("date_label") or "",
            "summary": payload.get("summary") or {},
            "prediction": payload.get("prediction") or {},
            "image_data_url": image_data_url,
        }

    try:
        return await asyncio.to_thread(_call_alesha)
    except urllib.error.HTTPError as exc:
        err_body = ""
        try:
            err_body = exc.read().decode("utf-8", errors="ignore")[:300]
        except Exception:
            pass
        raise HTTPException(
            status_code=502,
            detail=f"Gagal generate infografis Bandung dari Alesha ({exc.code}): {err_body or exc.reason}",
        ) from exc
    except Exception as exc:
        logger.warning("Generate Infografis History Nataru Bandung gagal: %s", exc)
        raise HTTPException(
            status_code=502,
            detail=f"Gagal menghubungi layanan infografis Alesha ({alesha_base}): {exc}",
        ) from exc


# ---------------------------------------------------------------------------
# History Nataru Multi-Region (SC Solo, SC Medan, Smart Province Bali — 2025-2026)
# ---------------------------------------------------------------------------
_REGION_NATARU_SPECS: dict[str, dict[str, Any]] = {
    "sc-solo": {
        "server_id": "sm_solo",
        "tables": {"2025-2026": "summary_traffic_categories", "2026-2027": "summary_traffic_categories"},
        "traffic": [
            ("Tugu Lilin (IN)", "CTV009-KORLAN-SIMPANG-TUGU-LILIN", "IN"),
            ("Banyuanyar (IN)", "CTV004-KORLAN-SIMPANG-BANYUANYAR", "IN"),
            ("Makuto (IN)", "CTV015-KORLAN-TUGU-MAKUTO", "IN"),
            ("Jurug (IN)", "CTV328-SMCT-ANPR-JURUG", "IN"),
            ("Ringroad Mojosongo (IN)", "CTV008-KORLAN-SIMPANG-RING-ROAD-MOJOSONGO", "IN"),
            ("Tamansari (OUT)", "CTV038-KORLAN-DEPAN-RM-TAMANSARI", "OUT"),
            ("Tanjung Anom (OUT)", "CTV057-KORLAN-BATAS-KOTA-TANJUNG-ANOM", "OUT"),
            ("Kleco (OUT)", "CTV011-KORLAN-BATAS-KOTA-KLECO", "OUT"),
            ("Jurug (OUT)", "CTV007-KORLAN-BATAS-JURUG", "OUT"),
            ("Barat Lottemart (OUT)", "CTV058-KORLAN-SIMPANG-EMPAT-BARAT-LOTTE-MART", "OUT"),
        ],
        "people": [
            ("Masjid Syekh Zayed", "CTV327-SMCT-ANPR-MASJID-ZAYED"),
            ("Balai Kota Surakarta", "CTV107-DSHB-BALAIKOTA-SURAKARTA"),
            ("Pasar Gede", "CTV021-KORLAN-SIMPANG-EMPAT-PASAR-GEDE"),
        ],
    },
    "sc-medan": {
        "server_id": "sm_medan",
        "tables": {"2025-2026": "summary_traffic_categories", "2026-2027": "summary_traffic_categories"},
        "traffic": [
            ("Simpang Pos (IN)", "CTV077 DSHB VID SIMPANG POS II-I", "IN"),
            ("Glugur (IN)", "CTV207 DHSB VID GLUGUR 3", "IN"),
            ("Pinang Baris (IN)", "CTV135 DSHB VID SIMP P BARIS 2", "IN"),
            ("Mandala (IN)", "CTV014 DSHB VID SIMP MANDALA 3", "IN"),
            ("Simpang Pos (OUT)", "CTV076 DSHB VID SIMPANG POS I-I", "OUT"),
            ("Glugur (OUT)", "CTV185 DSHB VID GLUGUR", "OUT"),
            ("Pinang Baris (OUT)", "CTV201 DHSB VID SIMP P BARIS 1", "OUT"),
            ("Raja Ah. Nasution (OUT)", "CTV192 DSHB VID SIMP RAJA AH NASUTION", "OUT"),
        ],
        "people": [],
    },
    "sc-bali": {
        "server_id": "sm_bali",
        "tables": {"2025-2026": "summary_traffic_category", "2026-2027": "summary_traffic_category"},
        "traffic": [
            ("Gilimanuk Pelabuhan (IN)", "CTV18 KORLAN GILIMANUK PELABUHAN", "IN"),
            ("Rest Area Yeh Leh (IN)", "CTV130 ATMS JBR REST AREA YEH LEH", "IN"),
            ("Rest Area Selabih (OUT)", "CTV131 ATMS TBN REST AREA SELABIH", "OUT"),
            ("Badung Mengwi (IN)", "CTV13 SMARTCITY BADUNG MENGWI", "IN"),
            ("Badung Hyno (IN)", "CTV14 SMARTCITY BADUNG HYNO", "IN"),
            ("Denpasar TL Umanyar (IN)", "CTV09 SMARTCITY DENPASAR TL UMANYAR", "IN"),
            ("Pospol Dakdakan (OUT)", "CTV136 ATMS TBN POSPOL DAKDAKAN", "OUT"),
            ("WR Supratman (IN)", "CTV10 SMARTCITY DENPASAR WR SUPRATMAN", "IN"),
            ("Simpang Ketewel Gianyar (IN)", "CTV21 KORLAN SIMPANG KETEWEL GIANYAR", "IN"),
            ("Simpang Ketewel (OUT)", "CTV12 SMARTCITY GIANYAR SIMPANG KETEWEL", "OUT"),
            ("Bandara Ngurah Rai (IN)", "CTV31 KORLAN BANDARA NGURAH RAI", "IN"),
            ("Bandara Ngurah Rai (OUT)", "CTV204 KORLAN BANDARA NGURAH RAI", "OUT"),
            ("Lippo Mall Kuta (OUT)", "CTV23 KORLAN LIPPO MALL KUTA", "OUT"),
        ],
        "extra_traffic_servers": [
            {
                "server_id": "kodal",
                "table": "summary_traffic_category",
                "traffic": [
                    ("Gilimanuk / Ketapang (OUT)", "CTV019 KORLAN JATIM PELABUHAN KETAPANG", "OUT"),
                ],
            }
        ],
        "people": [
            ("Jembrana Gilimanuk", "CTV15 SMARTCITY JEMBRANA GILIMANUK"),
            ("Karangasem Padang Bai", "CTV16 SMARTCITY KARANGASEM PADANG BAI"),
            ("Kuta Indian Downtown", "CTV180 DISKOM BDG KUTA INDIAN DOWNTOWN"),
        ],
    },
}


_REGION_NATARU_PERIODS: dict[str, dict[str, Any]] = {
    "2023-2024": {
        "key": "2023-2024",
        "label": "OPERASI LILIN 2023",
        "start_date": datetime.date(2023, 12, 22),
        "end_date": datetime.date(2024, 1, 4),
    },
    "2024-2025": {
        "key": "2024-2025",
        "label": "OPERASI LILIN 2024",
        "start_date": datetime.date(2024, 12, 28),
        "end_date": datetime.date(2025, 1, 9),
    },
    **_BANDUNG_NATARU_PERIODS,
}


_REGION_TRAFFIC_PAIRS: dict[str, list[dict[str, Any]]] = {
    "sc-solo": [
        {"key": "jurug", "label": "JURUG", "in_nama": "CTV328-SMCT-ANPR-JURUG", "out_nama": "CTV007-KORLAN-BATAS-JURUG"},
        {"key": "tugu_lilin", "label": "TUGU LILIN", "in_nama": "CTV009-KORLAN-SIMPANG-TUGU-LILIN", "out_nama": ""},
        {"key": "banyuanyar", "label": "BANYUANYAR", "in_nama": "CTV004-KORLAN-SIMPANG-BANYUANYAR", "out_nama": ""},
        {"key": "makuto", "label": "MAKUTO", "in_nama": "CTV015-KORLAN-TUGU-MAKUTO", "out_nama": ""},
        {"key": "mojosongo", "label": "RINGROAD MOJOSONGO", "in_nama": "CTV008-KORLAN-SIMPANG-RING-ROAD-MOJOSONGO", "out_nama": ""},
        {"key": "tamansari", "label": "TAMANSARI", "in_nama": "", "out_nama": "CTV038-KORLAN-DEPAN-RM-TAMANSARI"},
        {"key": "tanjung_anom", "label": "TANJUNG ANOM", "in_nama": "", "out_nama": "CTV057-KORLAN-BATAS-KOTA-TANJUNG-ANOM"},
        {"key": "kleco", "label": "KLECO", "in_nama": "", "out_nama": "CTV011-KORLAN-BATAS-KOTA-KLECO"},
        {"key": "barat_lottemart", "label": "BARAT LOTTEMART", "in_nama": "", "out_nama": "CTV058-KORLAN-SIMPANG-EMPAT-BARAT-LOTTE-MART"},
    ],
    "sc-medan": [
        {"key": "simpang_pos", "label": "SIMPANG POS", "in_nama": "CTV077 DSHB VID SIMPANG POS II-I", "out_nama": "CTV076 DSHB VID SIMPANG POS I-I"},
        {"key": "glugur", "label": "GLUGUR", "in_nama": "CTV207 DHSB VID GLUGUR 3", "out_nama": "CTV185 DSHB VID GLUGUR"},
        {"key": "pinang_baris", "label": "PINANG BARIS", "in_nama": "CTV135 DSHB VID SIMP P BARIS 2", "out_nama": "CTV201 DHSB VID SIMP P BARIS 1"},
        {"key": "mandala", "label": "MANDALA", "in_nama": "CTV014 DSHB VID SIMP MANDALA 3", "out_nama": ""},
        {"key": "raja_ah_nasution", "label": "RAJA AH. NASUTION", "in_nama": "", "out_nama": "CTV192 DSHB VID SIMP RAJA AH NASUTION"},
    ],
    "sc-bali": [
        {"key": "gilimanuk", "label": "GILIMANUK PELABUHAN", "in_nama": "CTV18 KORLAN GILIMANUK PELABUHAN", "out_nama": "CTV019 KORLAN JATIM PELABUHAN KETAPANG"},
        {"key": "yeh_leh", "label": "REST AREA YEH LEH", "in_nama": "CTV130 ATMS JBR REST AREA YEH LEH", "out_nama": ""},
        {"key": "selabih", "label": "REST AREA SELABIH", "in_nama": "", "out_nama": "CTV131 ATMS TBN REST AREA SELABIH"},
        {"key": "mengwi", "label": "BADUNG MENGWI", "in_nama": "CTV13 SMARTCITY BADUNG MENGWI", "out_nama": ""},
        {"key": "hyno", "label": "BADUNG HYNO", "in_nama": "CTV14 SMARTCITY BADUNG HYNO", "out_nama": ""},
        {"key": "tl_umanyar", "label": "TL UMANYAR", "in_nama": "CTV09 SMARTCITY DENPASAR TL UMANYAR", "out_nama": ""},
        {"key": "dakdakan", "label": "POSPOL DAKDAKAN", "in_nama": "", "out_nama": "CTV136 ATMS TBN POSPOL DAKDAKAN"},
        {"key": "wr_supratman", "label": "WR SUPRATMAN", "in_nama": "CTV10 SMARTCITY DENPASAR WR SUPRATMAN", "out_nama": ""},
        {"key": "ketewel", "label": "SIMPANG KETEWEL", "in_nama": "CTV21 KORLAN SIMPANG KETEWEL GIANYAR", "out_nama": "CTV12 SMARTCITY GIANYAR SIMPANG KETEWEL"},
        {"key": "bandara", "label": "BANDARA NGURAH RAI", "in_nama": "CTV31 KORLAN BANDARA NGURAH RAI", "out_nama": "CTV204 KORLAN BANDARA NGURAH RAI"},
        {"key": "lippo_kuta", "label": "LIPPO MALL KUTA", "in_nama": "", "out_nama": "CTV23 KORLAN LIPPO MALL KUTA"},
    ],
}


def _normalize_jenis_kendaraan(jn: Any) -> Optional[str]:
    u = str(jn or "").strip().upper()
    if u in ("SEPEDA MOTOR", "MOTOR", "MOTORCYCLE", "R2"):
        return "SEPEDA MOTOR"
    if u in ("MOBIL PENUMPANG", "MINIBUS", "MOBIL", "CAR", "SEDAN", "MPV", "SUV", "R4"):
        return "MOBIL PENUMPANG"
    if u in ("BUS", "MICROBUS"):
        return "BUS"
    if u in ("MOBIL BARANG", "TRUCK", "TRUK", "PICKUP"):
        return "MOBIL BARANG"
    return None


@router.get("/history-nataru-region")
def get_history_nataru_region(
    wilayah: str = Query(..., description="Kode wilayah: sc-solo, sc-medan, sc-bali, atau sc-bandung"),
    periode: str = Query(default="2025-2026", description="Periode: 2023-2024, 2024-2025, 2025-2026, atau 2026-2027"),
):
    """Agregasi harian Traffic & People Counting 2023-2024/2024-2025/2025-2026/2026-2027 dengan persistent backdate cache untuk Solo, Medan, Bali, Bandung."""
    wl = (wilayah or "").strip().lower()
    if wl in ("sc-bandung", "bandung"):
        return get_history_nataru_bandung(periode=periode)
    if wl not in _REGION_NATARU_SPECS:
        raise HTTPException(status_code=400, detail=f"Wilayah tidak valid: {wilayah}. Gunakan sc-solo, sc-medan, sc-bali, atau sc-bandung.")
    pk = (periode or "2025-2026").strip()
    if pk not in _REGION_NATARU_PERIODS:
        raise HTTPException(status_code=400, detail=f"Periode tidak valid: {pk}. Gunakan 2023-2024, 2024-2025, 2025-2026, atau 2026-2027.")

    reg_cfg = _REGION_NATARU_SPECS[wl]
    p_cfg = _REGION_NATARU_PERIODS[pk]
    start_d: datetime.date = p_cfg["start_date"]
    end_d: datetime.date = p_cfg["end_date"]
    backdate_legacy_table = "tbl_traffic_sm" if pk == "2023-2024" else ("tbl_smart_traffic_history" if pk == "2024-2025" else None)
    table_name: str = backdate_legacy_table or reg_cfg["tables"][pk]
    today_d = _today_wib()
    is_backdate = end_d < today_d

    def _compute(q_start: datetime.date, q_end: datetime.date) -> dict[str, Any]:
        server = _find_server(reg_cfg["server_id"])
        tr_specs = reg_cfg["traffic"]
        pp_specs = reg_cfg["people"]
        cam_dir = {cam: d for _, cam, d in tr_specs}
        cam_names = [cam for _, cam, _ in tr_specs]
        pp_names = [cam for _, cam in pp_specs]

        days_list: list[datetime.date] = []
        cur = start_d
        while cur <= end_d:
            days_list.append(cur)
            cur += datetime.timedelta(days=1)

        tr_by_day: dict[str, dict[str, Any]] = {
            d.isoformat(): {
                "date": d.isoformat(),
                "jumlah_masuk": 0,
                "jumlah_keluar": 0,
                "values": {},
                "by_jenis": {j: 0 for j in _BANDUNG_JENIS_OPTIONS},
                "by_cam_jenis": {},
            }
            for d in days_list
        }
        pp_by_day: dict[str, dict[str, Any]] = {
            d.isoformat(): {"date": d.isoformat(), "jumlah_pria": 0, "jumlah_wanita": 0, "by_cam": {}}
            for d in days_list
        }
        pp_hourly_sum = [0] * 24

        started = time.perf_counter()
        try:
            with _connect(server, SM_ANALITIK_DB_NAME) as conn:
                with conn.transaction():
                    conn.execute("SET LOCAL TRANSACTION READ ONLY")
                    conn.execute("SET LOCAL statement_timeout = 90000")
                    eff_end = min(q_end, today_d)

                    if backdate_legacy_table and cam_names:
                        h_rows = conn.execute(
                            f"""
                            SELECT
                                tanggal,
                                nama_cctv,
                                SUM(COALESCE(motor, 0)) AS mot,
                                SUM(COALESCE(minibus, 0)) AS mob,
                                SUM(COALESCE(bus, 0)) AS bus,
                                SUM(COALESCE(truck, 0)) AS trk,
                                SUM(COALESCE(total, 0)) AS tot
                            FROM public.{backdate_legacy_table}
                            WHERE tanggal BETWEEN %s AND %s
                              AND nama_cctv = ANY(%s)
                            GROUP BY tanggal, nama_cctv
                            """,
                            (q_start, eff_end, cam_names),
                        ).fetchall()
                        for dt_v, ch, mot_v, mob_v, bus_v, trk_v, tot_v in h_rows:
                            iso = dt_v.isoformat() if hasattr(dt_v, "isoformat") else str(dt_v)
                            slot = tr_by_day.get(iso)
                            if not slot:
                                continue
                            mot_i = int(float(mot_v or 0))
                            mob_i = int(float(mob_v or 0))
                            bus_i = int(float(bus_v or 0))
                            trk_i = int(float(trk_v or 0))
                            cnt = int(float(tot_v or 0)) or (mot_i + mob_i + bus_i + trk_i)
                            if cam_dir.get(ch, "IN") == "IN":
                                slot["jumlah_masuk"] += cnt
                            else:
                                slot["jumlah_keluar"] += cnt
                            slot["values"][ch] = slot["values"].get(ch, 0) + cnt
                            slot["by_jenis"]["SEPEDA MOTOR"] += mot_i
                            slot["by_jenis"]["MOBIL PENUMPANG"] += mob_i
                            slot["by_jenis"]["BUS"] += bus_i
                            slot["by_jenis"]["MOBIL BARANG"] += trk_i
                            cam_j = slot["by_cam_jenis"].setdefault(ch, {})
                            cam_j["SEPEDA MOTOR"] = cam_j.get("SEPEDA MOTOR", 0) + mot_i
                            cam_j["MOBIL PENUMPANG"] = cam_j.get("MOBIL PENUMPANG", 0) + mob_i
                            cam_j["BUS"] = cam_j.get("BUS", 0) + bus_i
                            cam_j["MOBIL BARANG"] = cam_j.get("MOBIL BARANG", 0) + trk_i
                    else:
                        if q_start == eff_end:
                            s_id, e_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, table_name, q_start)
                        else:
                            s_id, _ = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, table_name, q_start)
                            _, e_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, table_name, eff_end)
                            probe_d = eff_end
                            while e_id is None and probe_d > q_start:
                                probe_d -= datetime.timedelta(days=1)
                                _, e_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, table_name, probe_d)

                        if s_id is not None and e_id is not None and cam_names:
                            pad = 80000
                            t_rows = conn.execute(
                                f"""
                                SELECT
                                    s.ctddate,
                                    s.channel_name,
                                    COALESCE(m.jenis_kendaraan, 'LAINNYA') AS jenis,
                                    SUM(COALESCE(s.jml, 0)) AS tot
                                FROM public.{table_name} s
                                LEFT JOIN public.dahua_car_type d ON d.codetype::text = s.car_type::text
                                LEFT JOIN public.mstr_jenis_kendaraan m ON m.rowid = d.jenis_kendaraan_id
                                WHERE s.rowid BETWEEN %s AND %s
                                  AND s.ctddate BETWEEN %s AND %s
                                  AND s.channel_name = ANY(%s)
                                GROUP BY s.ctddate, s.channel_name, COALESCE(m.jenis_kendaraan, 'LAINNYA')
                                """,
                                (max(0, s_id - pad), e_id + pad, q_start, eff_end, cam_names),
                            ).fetchall()
                            for dt_v, ch, jn, tot_v in t_rows:
                                iso = dt_v.isoformat() if hasattr(dt_v, "isoformat") else str(dt_v)
                                slot = tr_by_day.get(iso)
                                if not slot:
                                    continue
                                cnt = int(tot_v or 0)
                                if cam_dir.get(ch, "IN") == "IN":
                                    slot["jumlah_masuk"] += cnt
                                else:
                                    slot["jumlah_keluar"] += cnt
                                slot["values"][ch] = slot["values"].get(ch, 0) + cnt
                                ju = _normalize_jenis_kendaraan(jn)
                                if ju and ju in slot["by_jenis"]:
                                    slot["by_jenis"][ju] += cnt
                                    cam_j = slot["by_cam_jenis"].setdefault(ch, {})
                                    cam_j[ju] = cam_j.get(ju, 0) + cnt

                    if pp_names:
                        pp_found = 0
                        if q_start == eff_end:
                            ps_id, pe_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, "summary_human_body", q_start)
                        else:
                            ps_id, _ = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, "summary_human_body", q_start)
                            _, pe_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, "summary_human_body", eff_end)
                            probe_p = eff_end
                            while pe_id is None and probe_p > q_start:
                                probe_p -= datetime.timedelta(days=1)
                                _, pe_id = _find_table_rowid_bounds(conn, server["id"], SM_ANALITIK_DB_NAME, "summary_human_body", probe_p)
                        if ps_id is not None and pe_id is not None:
                            pad = 80000
                            p_rows = conn.execute(
                                """
                                SELECT
                                    ctddate,
                                    channel_name,
                                    COALESCE(NULLIF(split_part(ctdtime::text, ':', 1), '')::int, 0) AS hr,
                                    LOWER(COALESCE(gender::text, '')) AS g,
                                    SUM(COALESCE(jml, 0)) AS tot
                                FROM public.summary_human_body
                                WHERE rowid BETWEEN %s AND %s
                                  AND ctddate BETWEEN %s AND %s
                                  AND channel_name = ANY(%s)
                                GROUP BY ctddate, channel_name, COALESCE(NULLIF(split_part(ctdtime::text, ':', 1), '')::int, 0), LOWER(COALESCE(gender::text, ''))
                                """,
                                (max(0, ps_id - pad), pe_id + pad, q_start, eff_end, pp_names),
                            ).fetchall()
                            for dt_v, ch, hr_v, g_v, tot_v in p_rows:
                                iso = dt_v.isoformat() if hasattr(dt_v, "isoformat") else str(dt_v)
                                slot = pp_by_day.get(iso)
                                if not slot:
                                    continue
                                cnt = int(tot_v or 0)
                                pp_found += cnt
                                cam_slot = slot["by_cam"].setdefault(ch, {"pria": 0, "wanita": 0})
                                if g_v in ("1", "male", "pria", "m", "laki-laki"):
                                    slot["jumlah_pria"] += cnt
                                    cam_slot["pria"] += cnt
                                else:
                                    slot["jumlah_wanita"] += cnt
                                    cam_slot["wanita"] += cnt
                                h_int = int(hr_v or 0)
                                if 0 <= h_int < 24 and iso < today_d.isoformat():
                                    pp_hourly_sum[h_int] += cnt

                        # Backdate fallback 2024: jika summary_human_body kosong (mis. Bali 2024), cek tbl_live_traffic_objek_vital
                        if pp_found == 0 and is_backdate and pk == "2024-2025":
                            try:
                                ov_rows = conn.execute(
                                    """
                                    SELECT
                                        tanggal,
                                        nama_cctv,
                                        SUM(COALESCE(pria, 0)) AS pria,
                                        SUM(COALESCE(wanita, 0)) AS wanita
                                    FROM public.tbl_live_traffic_objek_vital
                                    WHERE tanggal BETWEEN %s AND %s
                                      AND nama_cctv = ANY(%s)
                                    GROUP BY tanggal, nama_cctv
                                    """,
                                    (q_start, eff_end, pp_names),
                                ).fetchall()
                                for dt_v, ch, pr_v, wn_v in ov_rows:
                                    iso = dt_v.isoformat() if hasattr(dt_v, "isoformat") else str(dt_v)
                                    slot = pp_by_day.get(iso)
                                    if not slot:
                                        continue
                                    pi = int(float(pr_v or 0))
                                    wi = int(float(wn_v or 0))
                                    slot["jumlah_pria"] += pi
                                    slot["jumlah_wanita"] += wi
                                    cam_slot = slot["by_cam"].setdefault(ch, {"pria": 0, "wanita": 0})
                                    cam_slot["pria"] += pi
                                    cam_slot["wanita"] += wi
                            except Exception:
                                pass

            # Tarik CCTV lintas server (mis. Ketapang OUT untuk Bali dari server KODAL)
            extra_servers = reg_cfg.get("extra_traffic_servers") or []
            for ex_cfg in extra_servers:
                ex_tr_specs = ex_cfg.get("traffic") or []
                if not ex_tr_specs:
                    continue
                ex_cam_dir = {cam: d for _, cam, d in ex_tr_specs}
                ex_cam_names = [cam for _, cam, _ in ex_tr_specs]
                try:
                    ex_server = _find_server(ex_cfg["server_id"])
                    ex_tbl = ex_cfg.get("table", "summary_traffic_category")
                    with _connect(ex_server, SM_ANALITIK_DB_NAME) as ex_conn:
                        with ex_conn.transaction():
                            ex_conn.execute("SET LOCAL TRANSACTION READ ONLY")
                            ex_conn.execute("SET LOCAL statement_timeout = 90000")
                            eff_end = min(q_end, today_d)
                            ex_found = 0

                            if backdate_legacy_table:
                                has_leg = ex_conn.execute(
                                    "SELECT to_regclass(%s)", (f"public.{backdate_legacy_table}",)
                                ).fetchone()[0]
                                if has_leg:
                                    h_rows = ex_conn.execute(
                                        f"""
                                        SELECT
                                            tanggal,
                                            nama_cctv,
                                            SUM(COALESCE(motor, 0)) AS mot,
                                            SUM(COALESCE(minibus, 0)) AS mob,
                                            SUM(COALESCE(bus, 0)) AS bus,
                                            SUM(COALESCE(truck, 0)) AS trk,
                                            SUM(COALESCE(total, 0)) AS tot
                                        FROM public.{backdate_legacy_table}
                                        WHERE tanggal BETWEEN %s AND %s
                                          AND nama_cctv = ANY(%s)
                                        GROUP BY tanggal, nama_cctv
                                        """,
                                        (q_start, eff_end, ex_cam_names),
                                    ).fetchall()
                                    for dt_v, ch, mot_v, mob_v, bus_v, trk_v, tot_v in h_rows:
                                        iso = dt_v.isoformat() if hasattr(dt_v, "isoformat") else str(dt_v)
                                        slot = tr_by_day.get(iso)
                                        if not slot:
                                            continue
                                        mot_i = int(float(mot_v or 0))
                                        mob_i = int(float(mob_v or 0))
                                        bus_i = int(float(bus_v or 0))
                                        trk_i = int(float(trk_v or 0))
                                        cnt = int(float(tot_v or 0)) or (mot_i + mob_i + bus_i + trk_i)
                                        ex_found += cnt
                                        if ex_cam_dir.get(ch, "OUT") == "IN":
                                            slot["jumlah_masuk"] += cnt
                                        else:
                                            slot["jumlah_keluar"] += cnt
                                        slot["values"][ch] = slot["values"].get(ch, 0) + cnt
                                        slot["by_jenis"]["SEPEDA MOTOR"] += mot_i
                                        slot["by_jenis"]["MOBIL PENUMPANG"] += mob_i
                                        slot["by_jenis"]["BUS"] += bus_i
                                        slot["by_jenis"]["MOBIL BARANG"] += trk_i
                                        cam_j = slot["by_cam_jenis"].setdefault(ch, {})
                                        cam_j["SEPEDA MOTOR"] = cam_j.get("SEPEDA MOTOR", 0) + mot_i
                                        cam_j["MOBIL PENUMPANG"] = cam_j.get("MOBIL PENUMPANG", 0) + mob_i
                                        cam_j["BUS"] = cam_j.get("BUS", 0) + bus_i
                                        cam_j["MOBIL BARANG"] = cam_j.get("MOBIL BARANG", 0) + trk_i

                            if ex_found == 0:
                                if q_start == eff_end:
                                    xs_id, xe_id = _find_table_rowid_bounds(ex_conn, ex_server["id"], SM_ANALITIK_DB_NAME, ex_tbl, q_start)
                                else:
                                    xs_id, _ = _find_table_rowid_bounds(ex_conn, ex_server["id"], SM_ANALITIK_DB_NAME, ex_tbl, q_start)
                                    _, xe_id = _find_table_rowid_bounds(ex_conn, ex_server["id"], SM_ANALITIK_DB_NAME, ex_tbl, eff_end)
                                    probe_x = eff_end
                                    while xe_id is None and probe_x > q_start:
                                        probe_x -= datetime.timedelta(days=1)
                                        _, xe_id = _find_table_rowid_bounds(ex_conn, ex_server["id"], SM_ANALITIK_DB_NAME, ex_tbl, probe_x)
                                if xs_id is not None and xe_id is not None:
                                    x_pad = 300000
                                    x_rows = ex_conn.execute(
                                        f"""
                                        SELECT
                                            s.ctddate,
                                            s.channel_name,
                                            COALESCE(m.jenis_kendaraan, 'LAINNYA') AS jenis,
                                            SUM(COALESCE(s.jml, 0)) AS tot
                                        FROM public.{ex_tbl} s
                                        LEFT JOIN public.dahua_car_type d ON d.codetype::text = s.car_type::text
                                        LEFT JOIN public.mstr_jenis_kendaraan m ON m.rowid = d.jenis_kendaraan_id
                                        WHERE s.rowid BETWEEN %s AND %s
                                          AND s.ctddate BETWEEN %s AND %s
                                          AND s.channel_name = ANY(%s)
                                        GROUP BY s.ctddate, s.channel_name, COALESCE(m.jenis_kendaraan, 'LAINNYA')
                                        """,
                                        (max(0, xs_id - x_pad), xe_id + x_pad, q_start, eff_end, ex_cam_names),
                                    ).fetchall()
                                    for dt_v, ch, jn, tot_v in x_rows:
                                        iso = dt_v.isoformat() if hasattr(dt_v, "isoformat") else str(dt_v)
                                        slot = tr_by_day.get(iso)
                                        if not slot:
                                            continue
                                        cnt = int(tot_v or 0)
                                        if ex_cam_dir.get(ch, "OUT") == "IN":
                                            slot["jumlah_masuk"] += cnt
                                        else:
                                            slot["jumlah_keluar"] += cnt
                                        slot["values"][ch] = slot["values"].get(ch, 0) + cnt
                                        ju = _normalize_jenis_kendaraan(jn)
                                        if ju and ju in slot["by_jenis"]:
                                            slot["by_jenis"][ju] += cnt
                                            cam_j = slot["by_cam_jenis"].setdefault(ch, {})
                                            cam_j[ju] = cam_j.get(ju, 0) + cnt
                except Exception as ex_err:
                    logger.warning("Extra server Nataru error (%s/%s %s): %s", wl, ex_cfg.get("server_id"), pk, ex_err)
        except HTTPException:
            raise
        except Exception as exc:
            logger.warning("History Nataru Region error (%s %s): %s", wl, pk, exc)
            raise HTTPException(status_code=503, detail=f"Gagal memuat history Nataru {wl}: {exc}") from exc

        all_tr_specs = list(tr_specs)
        for ex_cfg in (reg_cfg.get("extra_traffic_servers") or []):
            all_tr_specs.extend(ex_cfg.get("traffic") or [])

        return {
            "wilayah": wl,
            "periode": pk,
            "periode_label": p_cfg["label"],
            "start_date": start_d.isoformat(),
            "end_date": end_d.isoformat(),
            "locations": [{"key": cam, "label": lbl, "direction": d} for lbl, cam, d in all_tr_specs],
            "people_locations": [{"key": cam, "label": lbl} for lbl, cam in pp_specs],
            "rows": [tr_by_day[d.isoformat()] for d in days_list],
            "people_rows": [pp_by_day[d.isoformat()] for d in days_list],
            "people_hourly_sum": pp_hourly_sum,
            "latency_ms": round((time.perf_counter() - started) * 1000),
        }

    cache_ver = "v3" if wl == "sc-bali" else "v2"
    if not is_backdate and start_d < today_d <= end_d:
        yesterday_d = today_d - datetime.timedelta(days=1)
        base_res = _cached_fetch(
            namespace=f"history_nataru_{wl}",
            key=f"{pk}_upto_{yesterday_d.isoformat()}_{cache_ver}",
            is_backdate=True,
            compute_fn=lambda: _compute(start_d, yesterday_d),
            live_ttl_sec=180.0,
        )
        today_res = _cached_fetch(
            namespace=f"history_nataru_{wl}",
            key=f"{pk}_day_{today_d.isoformat()}_{cache_ver}",
            is_backdate=False,
            compute_fn=lambda: _compute(today_d, today_d),
            live_ttl_sec=5.0,
        )
        return _merge_nataru_live_day(base_res, today_res, today_d.isoformat())

    return _cached_fetch(
        namespace=f"history_nataru_{wl}",
        key=f"{pk}_{cache_ver}",
        is_backdate=is_backdate,
        compute_fn=lambda: _compute(start_d, end_d),
        live_ttl_sec=0.0,
    )


@router.get("/history-nataru-region/table")
def get_history_nataru_region_table(
    wilayah: str = Query(..., description="Kode wilayah: sc-solo, sc-medan, atau sc-bali"),
    periode: str = Query(default="2025-2026", description="Periode: 2023-2024, 2024-2025, 2025-2026, atau 2026-2027"),
    jenis_kendaraan: Optional[str] = Query(default=None),
):
    """Format tabel harian Counting Traffic History Nataru untuk SC Solo, SC Medan, Smart Province Bali."""
    wl = (wilayah or "").strip().lower()
    if wl in ("sc-bandung", "bandung"):
        return get_history_nataru_bandung_table(periode=periode, jenis_kendaraan=jenis_kendaraan)
    if wl not in _REGION_TRAFFIC_PAIRS:
        raise HTTPException(status_code=400, detail=f"Wilayah tidak valid: {wilayah}")

    base = get_history_nataru_region(wilayah=wl, periode=periode)
    jn_f = (jenis_kendaraan or "").strip().upper() or None
    if jn_f and jn_f not in _BANDUNG_JENIS_OPTIONS:
        raise HTTPException(status_code=400, detail=f"Jenis kendaraan tidak valid: {jenis_kendaraan}")

    pairs = _REGION_TRAFFIC_PAIRS[wl]
    period_opts = [
        {
            "key": k,
            "label": v["label"],
            "start_date": v["start_date"].isoformat(),
            "end_date": v["end_date"].isoformat(),
        }
        for k, v in _REGION_NATARU_PERIODS.items()
    ]

    tot_by_loc = {p["key"]: {"masuk": 0, "keluar": 0} for p in pairs}
    tot_in = 0
    tot_out = 0
    rows_out: list[dict[str, Any]] = []

    for r in base["rows"]:
        vals_out: dict[str, dict[str, int]] = {}
        r_in = 0
        r_out = 0
        for pair in pairs:
            in_cam = pair["in_nama"]
            out_cam = pair["out_nama"]
            if jn_f:
                v_in = int(((r.get("by_cam_jenis") or {}).get(in_cam) or {}).get(jn_f) or 0) if in_cam else 0
                v_out = int(((r.get("by_cam_jenis") or {}).get(out_cam) or {}).get(jn_f) or 0) if out_cam else 0
            else:
                v_in = int((r.get("values") or {}).get(in_cam) or 0) if in_cam else 0
                v_out = int((r.get("values") or {}).get(out_cam) or 0) if out_cam else 0
            vals_out[pair["key"]] = {"masuk": v_in, "keluar": v_out}
            r_in += v_in
            r_out += v_out
            tot_by_loc[pair["key"]]["masuk"] += v_in
            tot_by_loc[pair["key"]]["keluar"] += v_out
        tot_in += r_in
        tot_out += r_out
        rows_out.append({
            "date": r["date"],
            "values": vals_out,
            "jumlah_masuk": r_in,
            "jumlah_keluar": r_out,
        })

    return {
        "wilayah": wl,
        "periode": base["periode"],
        "periode_label": base["periode_label"],
        "start_date": base["start_date"],
        "end_date": base["end_date"],
        "period_options": period_opts,
        "jenis_kendaraan": jn_f,
        "jenis_options": list(_BANDUNG_JENIS_OPTIONS),
        "locations": [
            {
                "key": p["key"],
                "label": p["label"],
                "in_code": p["in_nama"].split("-")[0].split(" ")[0] if p["in_nama"] else "",
                "in_nama": p["in_nama"],
                "out_code": p["out_nama"].split("-")[0].split(" ")[0] if p["out_nama"] else "",
                "out_nama": p["out_nama"],
            }
            for p in pairs
        ],
        "rows": rows_out,
        "totals": {
            "by_location": tot_by_loc,
            "jumlah_masuk": tot_in,
            "jumlah_keluar": tot_out,
        },
        "latency_ms": base["latency_ms"],
    }


@router.get("/history-nataru-region/people")
def get_history_nataru_region_people(
    wilayah: str = Query(..., description="Kode wilayah: sc-solo, sc-medan, atau sc-bali"),
    periode: str = Query(default="2025-2026", description="Periode: 2023-2024, 2024-2025, 2025-2026, atau 2026-2027"),
):
    """Format tabel harian Counting People History Nataru untuk SC Solo, SC Medan, Smart Province Bali."""
    wl = (wilayah or "").strip().lower()
    if wl in ("sc-bandung", "bandung"):
        return get_history_nataru_bandung_people(periode=periode)
    if wl not in _REGION_NATARU_SPECS:
        raise HTTPException(status_code=400, detail=f"Wilayah tidak valid: {wilayah}")

    base = get_history_nataru_region(wilayah=wl, periode=periode)
    pp_specs = _REGION_NATARU_SPECS[wl]["people"]
    locs_meta = [
        {"key": f"pp_{i}", "label": lbl.upper(), "cam": cam, "cctv_count": 1, "channels": [cam], "match": cam}
        for i, (lbl, cam) in enumerate(pp_specs)
    ]

    jumlah_by_loc = {lm["key"]: {"pria": 0, "wanita": 0} for lm in locs_meta}
    tot_pria = 0
    tot_wanita = 0
    rows_out: list[dict[str, Any]] = []

    for pr in base["people_rows"]:
        vals_out: dict[str, dict[str, int]] = {}
        r_p = 0
        r_w = 0
        by_cam = pr.get("by_cam") or {}
        for lm in locs_meta:
            c = by_cam.get(lm["cam"]) or {}
            vp = int(c.get("pria") or 0)
            vw = int(c.get("wanita") or 0)
            vals_out[lm["key"]] = {"pria": vp, "wanita": vw}
            r_p += vp
            r_w += vw
            jumlah_by_loc[lm["key"]]["pria"] += vp
            jumlah_by_loc[lm["key"]]["wanita"] += vw
        tot_pria += r_p
        tot_wanita += r_w
        rows_out.append({
            "date": pr["date"],
            "values": vals_out,
            "jumlah_pria": r_p,
            "jumlah_wanita": r_w,
            "jumlah_total": r_p + r_w,
        })

    return {
        "wilayah": wl,
        "periode": base["periode"],
        "periode_label": base["periode_label"],
        "start_date": base["start_date"],
        "end_date": base["end_date"],
        "locations": locs_meta,
        "rows": rows_out,
        "jumlah": jumlah_by_loc,
        "total_keseluruhan": {k: v["pria"] + v["wanita"] for k, v in jumlah_by_loc.items()},
        "total_pria": tot_pria,
        "total_wanita": tot_wanita,
        "grand_total": tot_pria + tot_wanita,
        "latency_ms": base["latency_ms"],
    }


@router.get("/history-nataru-region/api")
def get_history_nataru_region_api(
    wilayah: str = Query(..., description="Kode wilayah: sc-solo, sc-medan, atau sc-bali"),
    periode: str = Query(default="all", description="Periode: all, 2023-2024, 2024-2025, 2025-2026, atau 2026-2027"),
):
    """API JSON gabungan Traffic + People Counting History Nataru untuk SC Solo, SC Medan, Smart Province Bali."""
    wl = (wilayah or "").strip().lower()
    if wl in ("sc-bandung", "bandung"):
        return get_history_nataru_bandung_api(periode=periode)
    if wl not in _REGION_NATARU_SPECS:
        raise HTTPException(status_code=400, detail=f"Wilayah tidak valid: {wilayah}")
    p = (periode or "all").strip().lower()
    if p == "all":
        keys = ["2023-2024", "2024-2025", "2025-2026", "2026-2027"]
    elif p in ("2023", "2023-2024"):
        keys = ["2023-2024"]
    elif p in ("2024", "2024-2025"):
        keys = ["2024-2025"]
    elif p in ("2025", "2025-2026"):
        keys = ["2025-2026"]
    elif p in ("2026", "2026-2027"):
        keys = ["2026-2027"]
    else:
        raise HTTPException(status_code=400, detail=f"Periode tidak valid: {periode}")
    return {
        "wilayah": wl,
        "periode": p,
        "data": {k: get_history_nataru_region(wilayah=wl, periode=k) for k in keys},
    }


@router.post("/history-nataru-region/infografis")
async def generate_history_nataru_region_infografis(
    wilayah: str = Query(..., description="Kode wilayah: sc-solo, sc-medan, atau sc-bali"),
):
    """Proxy dinamis ke Alesha AI (`POST /api/reports/auto-schedule/{solo|medan|bali}-nataru/generate`)."""
    import base64
    import json as _json
    import ssl
    import urllib.error
    import urllib.request

    wl = (wilayah or "").strip().lower()
    slug_map = {
        "sc-solo": "solo",
        "solo": "solo",
        "sc-medan": "medan",
        "medan": "medan",
        "sc-bali": "bali",
        "bali": "bali",
        "sc-bandung": "bandung",
        "bandung": "bandung",
    }
    slug = slug_map.get(wl)
    if not slug:
        raise HTTPException(status_code=400, detail=f"Wilayah tidak valid: {wilayah}")

    alesha_base = settings.ALESHA_API_URL
    gen_url = f"{alesha_base}/api/reports/auto-schedule/{slug}-nataru/generate"

    def _call_alesha() -> dict[str, Any]:
        ctx = ssl._create_unverified_context()
        ua = "LapharTraffic/1.0"
        req = urllib.request.Request(
            gen_url,
            data=b"{}",
            headers={"Content-Type": "application/json", "Accept": "application/json", "User-Agent": ua},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=180, context=ctx) as resp:
            body = _json.loads(resp.read().decode("utf-8"))

        payload = body.get("data") or body
        artifact = payload.get("artifact") or {}
        image_data_url = str(artifact.get("image_data_url") or "").strip()
        if not image_data_url:
            dl_url = str(artifact.get("download_url") or "").strip()
            if not dl_url:
                raise RuntimeError(f"Alesha API tidak mengembalikan image_data_url infografis {slug}.")
            full_img_url = dl_url if dl_url.startswith(("http://", "https://")) else f"{alesha_base}{dl_url}"
            img_req = urllib.request.Request(full_img_url, headers={"User-Agent": ua}, method="GET")
            with urllib.request.urlopen(img_req, timeout=60, context=ctx) as img_resp:
                b64 = base64.b64encode(img_resp.read()).decode("ascii")
            image_data_url = f"data:image/png;base64,{b64}"

        return {
            "success": True,
            "filename": artifact.get("filename") or f"infografis_prediksi_proyeksi_nataru_{slug}_2026.png",
            "dimensions": artifact.get("dimensions") or "1920x1080",
            "compare_days": payload.get("compare_days") or artifact.get("compare_days"),
            "date_label": artifact.get("date_label") or "",
            "summary": payload.get("summary") or {},
            "prediction": payload.get("prediction") or {},
            "image_data_url": image_data_url,
        }

    try:
        return await asyncio.to_thread(_call_alesha)
    except urllib.error.HTTPError as exc:
        err_body = ""
        try:
            err_body = exc.read().decode("utf-8", errors="ignore")[:300]
        except Exception:
            pass
        raise HTTPException(
            status_code=502,
            detail=f"Gagal generate infografis {slug} dari Alesha ({exc.code}): {err_body or exc.reason}",
        ) from exc
    except Exception as exc:
        logger.warning("Generate Infografis History Nataru %s gagal: %s", slug, exc)
        raise HTTPException(
            status_code=502,
            detail=f"Gagal menghubungi layanan infografis Alesha ({alesha_base}): {exc}",
        ) from exc


_PREWARMER_STARTED = False


def start_nataru_cache_prewarmer() -> None:
    """Background daemon ringan untuk menghangatkan cache backdate (2023-2025 & H-1 2026) tanpa memblokir startup."""
    global _PREWARMER_STARTED
    if _PREWARMER_STARTED:
        return
    _PREWARMER_STARTED = True

    def _warm_once() -> None:
        jobs = [
            ("jogja 2024-2025", lambda: get_history_nataru_jogja(periode="2024-2025", jenis_kendaraan=None)),
            ("jogja 2025-2026", lambda: get_history_nataru_jogja(periode="2025-2026", jenis_kendaraan=None)),
            ("jogja people 2024-2025", lambda: get_history_nataru_jogja_people(periode="2024-2025")),
            ("jogja people 2025-2026", lambda: get_history_nataru_jogja_people(periode="2025-2026")),
            ("bandung 2025-2026", lambda: get_history_nataru_bandung(periode="2025-2026")),
            ("bandung 2026-2027", lambda: get_history_nataru_bandung(periode="2026-2027")),
        ]
        for wl in ("sc-solo", "sc-bali", "sc-medan"):
            for pk in ("2023-2024", "2024-2025", "2025-2026", "2026-2027"):
                jobs.append((f"{wl} {pk}", lambda _w=wl, _p=pk: get_history_nataru_region(wilayah=_w, periode=_p)))

        for label, fn in jobs:
            try:
                fn()
                logger.info("[NATARU_PREWARM] Ready: %s", label)
            except Exception as exc:
                logger.warning("[NATARU_PREWARM] Skip %s: %s", label, exc)
            time.sleep(0.3)

        try:
            from app.api.routes_custom_data import prewarm_custom_data_cctvs
            prewarm_custom_data_cctvs()
        except Exception as exc:
            logger.warning("[NATARU_PREWARM] Custom CCTV prewarm skip: %s", exc)

    def _loop() -> None:
        time.sleep(6.0)
        _warm_once()
        # Harian 00:05 WIB (17:05 UTC): pre-warm hari H-1 sebelum auto-report WA 00:15 WIB
        while True:
            try:
                now_utc = datetime.datetime.utcnow()
                now_wib = now_utc + datetime.timedelta(hours=7)
                next_run = now_wib.replace(hour=0, minute=5, second=0, microsecond=0)
                if next_run <= now_wib:
                    next_run += datetime.timedelta(days=1)
                wait_sec = max(60.0, (next_run - now_wib).total_seconds())
                time.sleep(wait_sec)
                _warm_once()
            except Exception as exc:
                logger.warning("[NATARU_PREWARM] Loop error: %s", exc)
                time.sleep(300.0)

    t = threading.Thread(target=_loop, name="nataru-cache-prewarmer", daemon=True)
    t.start()
