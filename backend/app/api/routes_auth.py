"""Endpoint autentikasi dashboard — login (rate-limited), logout, dan cek sesi 2 role."""
import time
from collections import defaultdict

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel

from app.auth import (
    COOKIE_NAME,
    authenticate_user,
    create_session_token,
    extract_token,
    verify_session_token,
)
from app.config import settings

router = APIRouter(prefix="/api/auth", tags=["auth"])

LOGIN_WINDOW_SECONDS = 300
LOGIN_MAX_ATTEMPTS = 5
_FAILED_ATTEMPTS: dict[str, list[float]] = defaultdict(list)


class LoginRequest(BaseModel):
    username: str
    password: str


def _client_ip(request: Request) -> str:
    xff = request.headers.get("x-forwarded-for", "").strip()
    if xff:
        first = xff.split(",")[0].strip()
        if first:
            return first
    return request.client.host if request.client else "unknown"


def _prune_attempts(ip: str, now: float) -> list[float]:
    cutoff = now - LOGIN_WINDOW_SECONDS
    recent = [ts for ts in _FAILED_ATTEMPTS.get(ip, []) if ts > cutoff]
    if recent:
        _FAILED_ATTEMPTS[ip] = recent
    else:
        _FAILED_ATTEMPTS.pop(ip, None)
    return recent


def _is_https(request: Request) -> bool:
    if request.url.scheme == "https":
        return True
    proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    return proto == "https"


@router.post("/login")
def login(payload: LoginRequest, request: Request, response: Response):
    now = time.time()
    ip = _client_ip(request)
    recent = _prune_attempts(ip, now)
    if len(recent) >= LOGIN_MAX_ATTEMPTS:
        raise HTTPException(
            status_code=429,
            detail="Terlalu banyak percobaan login gagal. Coba lagi dalam beberapa menit.",
        )

    user = authenticate_user(payload.username, payload.password)
    if not user:
        _FAILED_ATTEMPTS[ip].append(now)
        raise HTTPException(status_code=401, detail="Username atau password salah")

    _FAILED_ATTEMPTS.pop(ip, None)
    token = create_session_token(user["username"], user["role"])
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        path="/",
        max_age=settings.AUTH_SESSION_TTL_SECONDS,
        secure=_is_https(request),
    )
    return {
        "authenticated": True,
        "username": user["username"],
        "role": user["role"],
    }


@router.post("/logout")
def logout(response: Response):
    response.delete_cookie(key=COOKIE_NAME, path="/")
    return {"authenticated": False}


@router.get("/me")
def me(request: Request):
    user = verify_session_token(extract_token(request))
    if not user:
        return {"authenticated": False, "username": None, "role": None}
    return {
        "authenticated": True,
        "username": user["username"],
        "role": user["role"],
    }
