"""Utilitas autentikasi berbasis cookie sesi bertanda tangan HMAC-SHA256 (stdlib)."""
import base64
import hashlib
import hmac
import json
import time
from typing import Optional

from fastapi import HTTPException, Request

from app.config import settings

COOKIE_NAME = "laphar_session"


def _signing_key() -> bytes:
    if settings.AUTH_SECRET:
        return settings.AUTH_SECRET.encode("utf-8")
    seed = f"indoviz-laphar-auth:{settings.AUTH_USERNAME}:{settings.AUTH_PASSWORD}"
    return hashlib.sha256(seed.encode("utf-8")).digest()


def _b64e(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64d(text: str) -> bytes:
    padding = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + padding)


def verify_credentials(username: str, password: str) -> bool:
    u_ok = hmac.compare_digest(
        (username or "").strip().encode("utf-8"),
        settings.AUTH_USERNAME.encode("utf-8"),
    )
    p_ok = hmac.compare_digest(
        (password or "").encode("utf-8"),
        settings.AUTH_PASSWORD.encode("utf-8"),
    )
    return u_ok and p_ok


def create_session_token(username: str) -> str:
    payload = {
        "u": username,
        "exp": int(time.time()) + settings.AUTH_SESSION_TTL_SECONDS,
    }
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    sig = hmac.new(_signing_key(), raw, hashlib.sha256).digest()
    return f"{_b64e(raw)}.{_b64e(sig)}"


def verify_session_token(token: Optional[str]) -> Optional[str]:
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
    if not isinstance(exp, (int, float)) or exp <= time.time():
        return None
    if not isinstance(user, str) or not hmac.compare_digest(
        user.encode("utf-8"), settings.AUTH_USERNAME.encode("utf-8")
    ):
        return None
    return user


def extract_token(request: Request) -> Optional[str]:
    cookie_token = request.cookies.get(COOKIE_NAME)
    if cookie_token:
        return cookie_token
    auth_header = request.headers.get("Authorization", "")
    if auth_header.lower().startswith("bearer "):
        return auth_header[7:].strip() or None
    return None


def require_auth(request: Request) -> str:
    user = verify_session_token(extract_token(request))
    if not user:
        raise HTTPException(status_code=401, detail="Autentikasi diperlukan")
    return user
