"""Entrypoint FastAPI — Laphar Traffic & Integrasi Database."""
from pathlib import Path

from typing import Optional

from fastapi import FastAPI, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.api import routes_auth, routes_custom_data, routes_integrations
from app.config import settings

app = FastAPI(
    title="DATA ANALITIK SMART CITY POLICING",
    docs_url="/docs" if settings.ENABLE_API_DOCS else None,
    redoc_url="/redoc" if settings.ENABLE_API_DOCS else None,
    openapi_url="/openapi.json" if settings.ENABLE_API_DOCS else None,
)

# CORS publik hanya untuk endpoint GET read-only (tanpa credentials lintas-origin)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET"],
    allow_headers=["*"],
)


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "same-origin"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    return response


app.include_router(routes_auth.router)
app.include_router(routes_integrations.router)
app.include_router(routes_custom_data.router)


@app.on_event("startup")
def _start_nataru_warmer():
    routes_integrations.start_nataru_cache_prewarmer()


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.get("/get-cctv")
def get_cctv_root(
    wilayah: Optional[str] = Query(
        default=None,
        description="Filter wilayah: all atau sc-solo, sc-bali, sc-medan, sc-jogja, sc-bandung (bisa dipisah koma)",
    ),
    willayah: Optional[str] = Query(default=None, description="Alias parameter wilayah"),
    status_cctv: str = Query(default="all", description="Filter status CCTV: all, hidup, mati"),
):
    return routes_integrations.fetch_get_cctv_response(
        wilayah=wilayah, willayah=willayah, status_cctv=status_cctv
    )


@app.get("/daily/traffic")
def get_daily_traffic_root(
    wilayah: Optional[str] = Query(
        default=None,
        description="Kode wilayah: sc-solo, sc-bali, sc-medan, sc-jogja, sc-bandung",
    ),
    willayah: Optional[str] = Query(default=None, description="Alias parameter wilayah"),
    nama_cctv: str = Query(..., description="Nama CCTV sesuai field nama_cctv dari /get-cctv"),
    tanggal: Optional[str] = Query(default=None, description="Tanggal YYYY-MM-DD (default hari ini)"),
    date: Optional[str] = Query(default=None, description="Alias parameter tanggal"),
):
    return routes_integrations.fetch_daily_traffic_response(
        wilayah=wilayah, willayah=willayah, nama_cctv=nama_cctv, tanggal=tanggal, date=date
    )


@app.get("/daily/people")
def get_daily_people_root(
    wilayah: Optional[str] = Query(
        default=None,
        description="Kode wilayah: sc-solo, sc-bali, sc-medan, sc-jogja, sc-bandung",
    ),
    willayah: Optional[str] = Query(default=None, description="Alias parameter wilayah"),
    nama_cctv: str = Query(..., description="Nama CCTV sesuai field nama_cctv dari /get-cctv"),
    tanggal: Optional[str] = Query(default=None, description="Tanggal YYYY-MM-DD (default hari ini)"),
    date: Optional[str] = Query(default=None, description="Alias parameter tanggal"),
):
    return routes_integrations.fetch_daily_people_response(
        wilayah=wilayah, willayah=willayah, nama_cctv=nama_cctv, tanggal=tanggal, date=date
    )


@app.get("/history-nataru-jogja")
def get_history_nataru_jogja_root(
    periode: str = Query(
        default="all",
        description="Filter periode: all, 2024-2025 (2024), 2025-2026 (2025), atau 2026-2027 (2026)",
    ),
):
    return routes_integrations.fetch_history_nataru_api_response(periode=periode)


@app.get("/stream/rtsp")
async def get_stream_rtsp_root(
    request: Request,
    wilayah: Optional[str] = Query(
        default=None,
        description="Kode wilayah: sc-solo, sc-bali, sc-medan, sc-jogja, sc-bandung",
    ),
    willayah: Optional[str] = Query(default=None, description="Alias parameter wilayah"),
    nama_cctv: str = Query(..., description="Nama CCTV sesuai field nama_cctv dari /get-cctv"),
):
    return await routes_integrations.stream_rtsp_response(
        request=request, wilayah=wilayah, willayah=willayah, nama_cctv=nama_cctv
    )


FRONTEND_DIST_DIR = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if FRONTEND_DIST_DIR.is_dir():
    app.mount("/", StaticFiles(directory=FRONTEND_DIST_DIR, html=True), name="frontend")
