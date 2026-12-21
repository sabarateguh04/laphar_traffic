"""Entrypoint FastAPI — Laphar Traffic & Integrasi Database."""
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api import routes_integrations

app = FastAPI(title="Laphar Traffic - IndoVIZ")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(routes_integrations.router)


@app.get("/api/health")
def health():
    return {"status": "ok"}
