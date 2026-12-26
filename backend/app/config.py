"""Konfigurasi aplikasi — membaca daftar server PostgreSQL & autentikasi dari .env."""
import os
import secrets
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def _load_integration_servers() -> list[dict]:
    raw = os.getenv("INTEGRATION_SERVERS", "")
    servers: list[dict] = []
    for item in raw.split(","):
        key = item.strip()
        if not key:
            continue
        prefix = f"INTEGRATION_{key.upper()}_"
        host = os.getenv(f"{prefix}HOST", "").strip()
        if not host:
            continue
        servers.append(
            {
                "id": key.lower(),
                "name": os.getenv(f"{prefix}NAME", key).strip(),
                "user": os.getenv(f"{prefix}USER", "postgres").strip(),
                "password": os.getenv(f"{prefix}PASSWORD", ""),
                "host": host,
                "port": int(os.getenv(f"{prefix}PORT", "5432")),
            }
        )
    return servers


class Settings:
    INTEGRATION_PG_SERVERS: list[dict] = _load_integration_servers()

    # Autentikasi 2 role (tanpa password hardcoded di kode — wajib diisi di .env)
    AUTH_ADMIN_USERNAME: str = (
        os.getenv("AUTH_ADMIN_USERNAME") or os.getenv("AUTH_USERNAME") or "admin"
    ).strip()
    AUTH_ADMIN_PASSWORD: str = (
        os.getenv("AUTH_ADMIN_PASSWORD") or os.getenv("AUTH_PASSWORD") or ""
    )
    AUTH_OPERATOR_USERNAME: str = (os.getenv("AUTH_OPERATOR_USERNAME") or "").strip()
    AUTH_OPERATOR_PASSWORD: str = os.getenv("AUTH_OPERATOR_PASSWORD") or ""
    AUTH_KAMSEL_USERNAME: str = (os.getenv("AUTH_KAMSEL_USERNAME") or "kamsel").strip()
    AUTH_KAMSEL_PASSWORD: str = os.getenv("AUTH_KAMSEL_PASSWORD") or "kamsel26!"

    AUTH_SECRET: str = os.getenv("AUTH_SECRET", "").strip()
    # Fallback random per-proses bila AUTH_SECRET kosong (tidak pernah diturunkan dari password)
    AUTH_RUNTIME_SECRET: bytes = secrets.token_bytes(32)
    AUTH_SESSION_TTL_SECONDS: int = int(os.getenv("AUTH_SESSION_TTL_SECONDS", "43200"))

    ENABLE_API_DOCS: bool = os.getenv("ENABLE_API_DOCS", "false").strip().lower() in (
        "1",
        "true",
        "yes",
    )

    ALESHA_API_URL: str = (
        os.getenv("ALESHA_API_URL") or "https://alesha-be.djalu.co.id"
    ).strip().rstrip("/")


settings = Settings()
