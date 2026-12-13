# AIRE v1.5 — Business Creation & Integration Platform

**Zero-AI, deterministic SaaS platform** for creating, configuring, connecting, automating, monitoring, recovering, and verifying digital business infrastructure.

## Architecture

- **Frontend:** React + TypeScript + Vite + Tailwind CSS (`frontend/`)
- **Backend:** Python + FastAPI + Pydantic (`backend/`)
- **Database:** Supabase PostgreSQL with Row-Level Security (`supabase/migrations/`)
- **Hosting:** Cloudflare Pages (Frontend) + Render (Backend)

## Local Setup

### 1. Backend
```bash
cd backend
python -m venv .venv
source .venv/bin/activate  # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env
uvicorn app.main:app --reload --port 8000
```

### 2. Run Backend Tests
```bash
cd backend
pytest -v
```

### 3. Frontend
```bash
cd frontend
npm install
npm run dev
```

## Database (Supabase)

Run the SQL migrations in order inside your Supabase SQL Editor:
1. `supabase/migrations/001_phase1_foundation.sql`
2. `supabase/migrations/002_phase2_business_creation.sql`
3. `supabase/migrations/003_phase3_integrations.sql`
4. `supabase/migrations/004_phase4_workflows.sql`
5. `supabase/migrations/005_phase5_reliability.sql`

## Deployment

- **Backend (Render):** Connect the repository to Render using `render.yaml` and set `SUPABASE_URL`, `SUPABASE_KEY`, and `CORS_ORIGINS`.
- **Frontend (Cloudflare Pages):** Set root directory to `frontend`, build command `npm run build`, output directory `dist`, and environment variable `VITE_API_BASE_URL` pointing to your Render backend URL.
