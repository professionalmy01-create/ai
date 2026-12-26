# AIRE v1.5 — Business Creation & Integration Platform

**Zero-AI, deterministic SaaS platform** for creating, configuring, connecting, automating, monitoring, recovering, and verifying digital business infrastructure.

## Architecture

- **Frontend:** React + TypeScript + Vite + Tailwind CSS (`frontend/`)
- **Backend:** Python + FastAPI + Pydantic (`backend/`)
- **Database:** Supabase PostgreSQL with Row-Level Security (`ai/supabase/migrations/`)
- **Hosting:** Cloudflare Pages (Frontend) + Render (Backend)

## Local Setup

### 1. Backend
```bash
cd ai/backend
python -m venv .venv
source .venv/bin/activate  # Windows: .venv\\Scripts\\activate
pip install -r requirements.txt
cp .env.example .env
uvicorn app.main:app --reload --port 8000
```

### 2. Run Backend Tests
```bash
cd ai/backend
pytest -v
```

API tests run without a database. The PostgreSQL integrity tests
(`tests/test_workspace_relational_integrity_db.py` and
`tests/test_collaboration_rls_db.py`) are skipped when `AIRE_TEST_DATABASE_URL`
is not set. They create and drop their own temporary
databases, so point the variable at a local or disposable PostgreSQL server
only. Never point it at production.

```bash
cd ai/backend
pip install -r requirements-dev.txt
AIRE_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/postgres pytest -v
```

### 3. Frontend
```bash
cd ai/frontend
npm install
npm run dev
```

## Database (Supabase)

Apply the migrations in numerical order. Review each migration and test it in a non-production environment before applying it to production.

1. `ai/supabase/migrations/001_phase1_foundation.sql`
2. `ai/supabase/migrations/002_phase2_business_creation.sql`
3. `ai/supabase/migrations/003_phase3_integrations.sql`
4. `ai/supabase/migrations/004_phase4_workflows.sql`
5. `ai/supabase/migrations/005_phase5_reliability.sql`
6. `ai/supabase/migrations/006_projects_tasks.sql`
7. `ai/supabase/migrations/007_task_collaboration.sql`
8. `ai/supabase/migrations/008_task_collaboration_permissions.sql`
9. `ai/supabase/migrations/009_workspace_relational_integrity.sql`

Do not apply migrations from this repository automatically as part of deployment. Confirm the target Supabase project and review pending migrations first.

## Backend environment variables

Configure these on the backend host only:

- `SUPABASE_URL`: Supabase project URL.
- `SUPABASE_KEY`: Supabase publishable key (or legacy anon key), used for non-privileged operations.
- `SUPABASE_SERVICE_ROLE_KEY`: required by the backend's privileged persistence layer. Store it as a Render secret/environment variable. Never put it in frontend `VITE_*` variables, source control, or browser code.
- `CORS_ORIGINS`: comma-separated allowed frontend origins.

The service-role key bypasses Row-Level Security. Backend routes must perform explicit authentication, workspace-membership, and resource-scope checks before using the privileged client. Keep this key private and rotate it if it is exposed.

## Deployment

- **Backend (Render):** Connect the repository to Render using `render.yaml`. Set `SUPABASE_URL`, `SUPABASE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and `CORS_ORIGINS` in the Render service environment. Set the Render health check path to `/api/v1/health`.
- **Frontend (Cloudflare Pages):** Set root directory to `ai/frontend`, build command `npm run build`, output directory `dist`, and environment variable `VITE_API_BASE_URL` pointing to your Render backend URL.

## Known implementation limitations

- Incident and recovery data are currently held in process memory, not persisted to Supabase.
- Recovery execution is intentionally disabled until a real allowlisted recovery adapter and independent outcome verification are implemented. Human approval alone does not execute or verify recovery.
- Migration 008 narrows task comments and checklist edits/deletes to the record creator or workspace owner/admin. Apply it after migration 007 to replace the earlier broad policies.
- Migration 009 adds composite foreign keys so integrations, workflows, execution logs, and incidents cannot reference parent records from another workspace. It includes a preflight check and intentionally aborts if existing cross-workspace references are found; investigate those rows before applying it.
- `GET /api/v1/health` is a liveness check only. It reports that the API process is running and returns the service name and version. It does not check Supabase or other dependencies.
- Several integration and workflow operations remain demo or partially implemented features. Do not treat demo connection checks or unsupported workflow actions as successful external operations.
