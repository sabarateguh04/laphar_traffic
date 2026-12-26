"""Utilitas autentikasi 2 role (admin & operator) berbasis cookie sesi HMAC-SHA256."""
import base64
import hashlib
import hmac
import json
import time
from typing import Optional

from fastapi import HTTPException, Request

from app.config import settings

COOKIE_NAME = "laphar_session"
VALID_ROLES = ("admin", "operator")


def _signing_key() -> bytes:
    if settings.AUTH_SECRET:
        return settings.AUTH_SECRET.encode("utf-8")
    return settings.AUTH_RUNTIME_SECRET


def _b64e(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64d(text: str) -> bytes:
    padding = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + padding)


def _configured_accounts() -> list[tuple[str, str, str]]:
    """Daftar akun aktif dari .env sebagai (role, username, password). Fail-closed jika password kosong."""
    accounts: list[tuple[str, str, str]] = []
    if settings.AUTH_ADMIN_USERNAME and settings.AUTH_ADMIN_PASSWORD:
        accounts.append(("admin", settings.AUTH_ADMIN_USERNAME, settings.AUTH_ADMIN_PASSWORD))
    if settings.AUTH_OPERATOR_USERNAME and settings.AUTH_OPERATOR_PASSWORD:
        accounts.append(
            ("operator", settings.AUTH_OPERATOR_USERNAME, settings.AUTH_OPERATOR_PASSWORD)
        )
    if settings.AUTH_KAMSEL_USERNAME and settings.AUTH_KAMSEL_PASSWORD:
        accounts.append(
            ("operator", settings.AUTH_KAMSEL_USERNAME, settings.AUTH_KAMSEL_PASSWORD)
        )
    return accounts


def authenticate_user(username: str, password: str) -> Optional[dict[str, str]]:
    """Verifikasi kredensial constant-time. Mengembalikan {username, role} atau None."""
    u_bytes = (username or "").strip().encode("utf-8")
    p_bytes = (password or "").encode("utf-8")
    matched: Optional[dict[str, str]] = None
    for role, acct_user, acct_pass in _configured_accounts():
        u_ok = hmac.compare_digest(u_bytes, acct_user.encode("utf-8"))
        p_ok = hmac.compare_digest(p_bytes, acct_pass.encode("utf-8"))
        if u_ok and p_ok and matched is None:
            matched = {"username": acct_user, "role": role}
    return matched


def create_session_token(username: str, role: str) -> str:
    payload = {
        "u": username,
        "r": role,
        "exp": int(time.time()) + settings.AUTH_SESSION_TTL_SECONDS,
    }
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    sig = hmac.new(_signing_key(), raw, hashlib.sha256).digest()
    return f"{_b64e(raw)}.{_b64e(sig)}"


def verify_session_token(token: Optional[str]) -> Optional[dict[str, str]]:
    if not token or "." not in token:
        return None
    parts = token.split(".")
    if len(parts) != 2:
        return None
    raw_b64, sig_b64 = parts
    try:
        raw = _b64d(raw_b64)
        sig = _b64d(sig_b64)
    except Exception:
        return None
    expected_sig = hmac.new(_signing_key(), raw, hashlib.sha256).digest()
    if not hmac.compare_digest(sig, expected_sig):
        return None
    try:
        payload = json.loads(raw.decode("utf-8"))
    except Exception:
        return None
    if not isinstance(payload, dict):
        return None
    exp = payload.get("exp")
    user = payload.get("u")
    role = payload.get("r")
    if not isinstance(exp, (int, float)) or exp <= time.time():
        return None
    if not isinstance(user, str) or role not in VALID_ROLES:
        return None

    for acct_role, acct_user, _ in _configured_accounts():
        if acct_role == role and hmac.compare_digest(
            user.encode("utf-8"), acct_user.encode("utf-8")
        ):
            return {"username": acct_user, "role": role}
    return None


def extract_token(request: Request) -> Optional[str]:
    cookie_token = request.cookies.get(COOKIE_NAME)
    if cookie_token:
        return cookie_token
    auth_header = request.headers.get("Authorization", "")
    if auth_header.lower().startswith("bearer "):
        return auth_header[7:].strip() or None
    return None


def require_auth(request: Request) -> dict[str, str]:
    user = verify_session_token(extract_token(request))
    if not user:
        raise HTTPException(status_code=401, detail="Autentikasi diperlukan")
    return user


def require_admin(request: Request) -> dict[str, str]:
    user = require_auth(request)
    if user["role"] != "admin":
        raise HTTPException(status_code=403, detail="Akses khusus administrator")
    return user
