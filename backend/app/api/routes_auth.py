"""Endpoint autentikasi dashboard — login, logout, dan cek sesi."""
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel

from app.auth import (
    COOKIE_NAME,
    create_session_token,
    extract_token,
    verify_credentials,
    verify_session_token,
)
from app.config import settings

router = APIRouter(prefix="/api/auth", tags=["auth"])


class LoginRequest(BaseModel):
    username: str
    password: str


@router.post("/login")
def login(payload: LoginRequest, request: Request, response: Response):
    if not verify_credentials(payload.username, payload.password):
        raise HTTPException(status_code=401, detail="Username atau password salah")

    token = create_session_token(settings.AUTH_USERNAME)
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        path="/",
        max_age=settings.AUTH_SESSION_TTL_SECONDS,
        secure=(request.url.scheme == "https"),
    )
    return {"authenticated": True, "username": settings.AUTH_USERNAME}


@router.post("/logout")
def logout(response: Response):
    response.delete_cookie(key=COOKIE_NAME, path="/")
    return {"authenticated": False}


@router.get("/me")
def me(request: Request):
    user = verify_session_token(extract_token(request))
    return {"authenticated": bool(user), "username": user}
