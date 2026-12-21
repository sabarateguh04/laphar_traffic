"""Endpoint menu Integrasi — daftar server PostgreSQL dari .env, test koneksi, query testing, dan laphar traffic."""
import datetime
import decimal
import json
import re
import time
import uuid
from typing import Any, Optional

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from app.auth import require_auth
from app.config import settings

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


def _connect(server: dict, dbname: str = "postgres"):
    return psycopg.connect(
        host=server["host"],
        port=server["port"],
        user=server["user"],
        password=server["password"],
        dbname=dbname or "postgres",
        connect_timeout=5,
    )


def _short_err(exc: Exception) -> str:
    text = str(exc).strip()
    return text.splitlines()[0] if text else "Koneksi gagal"


@router.get("/servers", dependencies=[Depends(require_auth)])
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


@router.post("/servers/{server_id}/test-connection", dependencies=[Depends(require_auth)])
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


@router.get("/servers/{server_id}/databases", dependencies=[Depends(require_auth)])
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


@router.get("/servers/{server_id}/schemas", dependencies=[Depends(require_auth)])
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


@router.post("/servers/{server_id}/tables", dependencies=[Depends(require_auth)])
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


@router.post("/servers/{server_id}/query", dependencies=[Depends(require_auth)])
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
                conn.execute("SET LOCAL statement_timeout = 10000")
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
        raise HTTPException(status_code=400, detail=_short_err(exc)) from exc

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
        raise HTTPException(status_code=400, detail=_short_err(exc)) from exc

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
