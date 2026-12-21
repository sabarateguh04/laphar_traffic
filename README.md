# Laphar Traffic & Integrasi Database (IndoVIZ)

Aplikasi mandiri untuk monitoring **Laporan Harian Traffic (Laphar Traffic)** batas Provinsi DIY–Jawa Tengah serta utilitas koneksi & query read-only ke server PostgreSQL yang dikonfigurasi melalui `backend/.env`.

## Struktur

- `backend/` — FastAPI + psycopg3 (daftar server dari `.env`, test connection, daftar DB/schema/tabel, query `SELECT` read-only, dan endpoint agregasi Laphar Traffic).
- `frontend/` — React + Vite + TailwindCSS (sub-menu **Laphar Traffic** dengan tabel heatmap & export CSV + sub-menu **Server & Query**).

## Menjalankan Backend

```bash
cd backend
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
copy .env.example .env   # isi konfigurasi server INTEGRATION_*
uvicorn app.main:app --reload
```

Backend berjalan di `http://localhost:8000` (API docs: `http://localhost:8000/docs`).

## Menjalankan Frontend

```bash
cd frontend
npm install
npm run dev
```

Frontend berjalan di `http://localhost:5173`.
