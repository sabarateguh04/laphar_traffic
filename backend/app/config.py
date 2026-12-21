"""Konfigurasi aplikasi — membaca daftar server PostgreSQL dari .env."""
import os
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
    AUTH_USERNAME: str = os.getenv("AUTH_USERNAME", "admin").strip() or "admin"
    AUTH_PASSWORD: str = os.getenv("AUTH_PASSWORD", "djalu12!")
    AUTH_SECRET: str = os.getenv("AUTH_SECRET", "").strip()
    AUTH_SESSION_TTL_SECONDS: int = int(os.getenv("AUTH_SESSION_TTL_SECONDS", "43200"))


settings = Settings()
