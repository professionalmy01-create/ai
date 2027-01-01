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

API tests run without a database. The PostgreSQL integrity and RLS tests
(`tests/test_workspace_relational_integrity_db.py`,
`tests/test_collaboration_rls_db.py`, and `tests/test_workspace_rls_db.py`) are
skipped when `AIRE_TEST_DATABASE_URL` is not set. They create and drop their own
temporary databases, so point the variable at a local or disposable PostgreSQL
server only. Never point it at production. Set `AIRE_REQUIRE_DB_TESTS=1` to make
missing database configuration fail the test run instead of skipping it; CI sets
this flag.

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
10. `ai/supabase/migrations/010_task_project_workspace_integrity.sql`

Do not apply migrations from this repository automatically as part of deployment. Confirm the target Supabase project and review pending migrations first.

### Migration 009 and 010 operations

Migration 009 replaces four single-column foreign keys with workspace-scoped
composite keys. Migration 010 does the same for `tasks.project_id`. Both
migrations lock their affected tables while they run.

**Backup before applying:**

1. Confirm the target Supabase project ID. Never run these migrations against production from a local or CI shell.
2. Take a database backup or confirm that point-in-time recovery is enabled and the backup is usable. Export the affected tables as an extra check: `businesses`, `integrations`, `workflows`, `workflow_execution_logs`, `incidents`, `projects`, and `tasks`.
3. Record the current constraint definitions so rollback can be verified.

**Preflight:**

Both migrations run preflight checks before any schema change. They abort with an
error when cross-workspace references exist. You can also check first with read-only queries:

```sql
select count(*) from public.integrations i join public.businesses b on b.id = i.business_id where i.workspace_id <> b.workspace_id;
select count(*) from public.workflows w join public.businesses b on b.id = w.business_id where w.workspace_id <> b.workspace_id;
select count(*) from public.workflow_execution_logs l join public.workflows w on w.id = l.workflow_id where l.workspace_id <> w.workspace_id;
select count(*) from public.incidents inc join public.integrations i on i.id = inc.integration_id where inc.workspace_id <> i.workspace_id;
select count(*) from public.tasks t join public.projects p on p.id = t.project_id where t.workspace_id <> p.workspace_id;
```

If a query returns rows, stop. Inspect and repair those rows with the business owner before you retry the migration. Do not rewrite them blindly.

**Maintenance:**

1. Use a maintenance window. Pause API writes to the affected tables.
2. Apply migration 009 and then migration 010 in numerical order in the same reviewed change window.
3. Run the preflight queries again, then verify the new constraints with `\d+` or `pg_constraint`.
4. Resume writes and monitor API errors.

**Rollback:**

The recommended rollback is to restore the backup or use point-in-time recovery
to the state before the migration window. Both migrations remove weaker keys, so a
manual rollback must restore those keys explicitly. If a logical rollback is safe
for the incident:

```sql
-- Roll back migration 010
ALTER TABLE public.tasks DROP CONSTRAINT IF EXISTS tasks_project_workspace_fkey;
ALTER TABLE public.tasks ADD CONSTRAINT tasks_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;
ALTER TABLE public.projects DROP CONSTRAINT IF EXISTS projects_id_workspace_id_key;

-- Roll back migration 009
ALTER TABLE public.incidents DROP CONSTRAINT IF EXISTS incidents_integration_workspace_fkey;
ALTER TABLE public.incidents ADD CONSTRAINT incidents_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;
ALTER TABLE public.workflow_execution_logs DROP CONSTRAINT IF EXISTS workflow_logs_workflow_workspace_fkey;
ALTER TABLE public.workflow_execution_logs ADD CONSTRAINT workflow_execution_logs_workflow_id_fkey FOREIGN KEY (workflow_id) REFERENCES public.workflows(id) ON DELETE CASCADE;
ALTER TABLE public.workflows DROP CONSTRAINT IF EXISTS workflows_business_workspace_fkey;
ALTER TABLE public.workflows ADD CONSTRAINT workflows_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE CASCADE;
ALTER TABLE public.integrations DROP CONSTRAINT IF EXISTS integrations_business_workspace_fkey;
ALTER TABLE public.integrations ADD CONSTRAINT integrations_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE CASCADE;
ALTER TABLE public.workflows DROP CONSTRAINT IF EXISTS workflows_id_workspace_id_key;
ALTER TABLE public.integrations DROP CONSTRAINT IF EXISTS integrations_id_workspace_id_key;
ALTER TABLE public.businesses DROP CONSTRAINT IF EXISTS businesses_id_workspace_id_key;
```

Run rollback checks on a copy first. Verify old constraint names and data before production use.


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
- Migration 009 adds composite foreign keys so integrations, workflows, execution logs, and incidents cannot reference parent records from another workspace. Migration 010 adds the same protection for tasks and projects. Both include preflight checks and intentionally abort if existing cross-workspace references are found; investigate those rows before applying them.
- `GET /api/v1/health` is a liveness check only. It reports that the API process is running and returns the service name and version. It does not check Supabase or other dependencies.
- Integrations, workflow definitions, workflow execution logs, incidents, and dashboard metrics are held in process memory (`_LOCAL_*` stores in `app/api/deps.py`). They are not persisted to Supabase. They are lost on restart and are not shared between worker processes or API instances. Only authentication, workspaces, memberships, businesses, projects, tasks, comments, and checklist items use the persistent Supabase database.
- Several integration and workflow operations remain demo or partially implemented features. Do not treat demo connection checks or unsupported workflow actions as successful external operations.
