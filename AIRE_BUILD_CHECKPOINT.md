# AIRE v1.5 Build Checkpoint

Updated: 2026-12-21 (continued)

## Objective
Continue AIRE v1.5 on `feature/supabase-auth`, preserving the existing React + Vite, FastAPI, and Supabase architecture.

## Completed in this checkpoint
- Added a server-only Supabase service-role client factory in `backend/app/core/database.py`.
- Added `SUPABASE_SERVICE_ROLE_KEY` backend configuration. It must never be exposed through frontend/VITE variables.
- Replaced in-memory workspace list/create operations with Supabase persistence.
- Replaced in-memory business list/create/configuration update operations with Supabase persistence.
- Changed integrations and workflows workspace membership checks to read persisted Supabase memberships instead of the old in-memory membership list.
- Documented the required backend service-role environment variable in `backend/.env.example`.
- Centralized business API workspace membership checks on the shared database-backed helper in `backend/app/core/database.py`.

## Important decisions
- Keep all service-role operations on the FastAPI server.
- Continue verifying the Supabase access token through Supabase Auth.
- Verify workspace membership in the database before workspace-scoped API operations.
- Do not claim production readiness until database connectivity, runtime configuration, and automated tests are verified.

## Blockers / pending
- Supabase project metadata currently reports `ACTIVE_HEALTHY`, but a fresh verbose table inspection still timed out; live schema inspection remains blocked.
- The deployment environment must have `SUPABASE_SERVICE_ROLE_KEY` configured securely. It is not committed and must not be placed in frontend environment variables.
- Integrations, workflows, and other feature stores still contain in-memory data paths; their persistence is not yet complete.
- Run backend tests, frontend build, and live API/RLS integration checks after database connectivity is restored.

## Next actions
1. Restore/verify Supabase database connectivity and inspect actual deployed schema/migration state.
2. Confirm backend service-role secret is configured securely.
3. Complete persistent storage for integrations, workflows, logs, and remaining feature modules.
4. Add/run tests for membership isolation, workspace creation, business CRUD, and auth.
5. Run frontend and backend verification; then prepare a release PR only after checks pass.

## Latest continuation
- Verified the GitHub branch and Supabase project metadata are both accessible.
- Verified `businesses.py` now uses the shared membership helper (commit `9a5246f5058d2d1e65b4b7b80dde71c1ea5b67f0`).
- Did not attempt speculative integration/workflow persistence because deployed table columns and constraints could not be inspected while the database connection was timing out. Integration secrets also require a proper encryption/key-management design before persistent storage.

## Latest changed files
- `backend/app/core/config.py`
- `backend/app/core/database.py`
- `backend/app/api/workspaces.py`
- `backend/app/api/businesses.py`
- `backend/app/api/integrations.py`
- `backend/app/api/workflows.py`
- `backend/.env.example`
