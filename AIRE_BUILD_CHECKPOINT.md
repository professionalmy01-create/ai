# AIRE v1.5 Build Checkpoint

Updated: 2026-12-21 (continued)

## Objective
Continue AIRE v1.5 on `feature/supabase-auth`, preserving the existing React + Vite, FastAPI, and Supabase architecture. Avoid adding external API dependencies or integrations.

## Completed
- Added a server-only Supabase service-role client factory and backend configuration.
- Replaced in-memory workspace list/create operations with Supabase persistence.
- Replaced in-memory business list/create/configuration update operations with Supabase persistence.
- Centralized workspace membership checks for businesses, integrations, and workflows.
- Updated reliability routes to use the shared database-backed workspace membership helper rather than the obsolete in-memory membership list.
- Updated dashboard authorization to use the same database-backed membership helper.
- Added explicit workspace-member RLS `USING` and `WITH CHECK` policies for workflows and workflow execution logs. This fixes the missing execution-log policy in migration 004.
- Documented that the service-role key is backend-only and must not be exposed as a frontend/VITE variable.

## Important decisions
- No new external API integrations or API dependencies are being introduced.
- Keep service-role operations on the FastAPI server only.
- Verify workspace membership in the database before workspace-scoped operations.
- Do not claim production readiness until database connectivity, runtime configuration, and automated tests are verified.
- Keep all work on `feature/supabase-auth`; do not merge or deploy without explicit authorization.

## Remaining issues
- Supabase project metadata previously reported `ACTIVE_HEALTHY`, but live table inspection timed out. The deployed schema and migration state remain unverified.
- Integrations, workflows, workflow logs, incidents, and dashboard metrics still have in-memory data paths. Authorization is now database-backed for the affected routes, but persistence is not complete.
- Integration credentials must not be persisted in the current `encrypted_secret` field until real encryption and key management are implemented. The current name does not prove that values are encrypted.
- Existing tests appear to assume a local registration flow, while the current auth route only exposes the authenticated `/me` endpoint. Tests need to be reconciled with Supabase Auth before relying on them.
- Backend tests, frontend build, and live API/RLS checks have not been run in this environment.

## Next actions
1. Inspect and reconcile the test suite with Supabase Auth.
2. Add targeted tests for shared workspace-membership authorization and the risk-approval rules.
3. Complete persistence for integrations, workflows, logs, incidents, and dashboard metrics only after deployed schema details are verified.
4. Implement a secure server-side credential encryption/key-management design before storing integration secrets.
5. Run backend and frontend verification when a local checkout/runtime is available.

## Latest commits
- Reliability membership checks: `7fa2fbd1bf7ba7c4ec3d2dec5e3600238fddafa4`
- Dashboard membership checks: `30ff2da313db90a5dca7944757f0ee5c0bfa76de`
- Workflow and execution-log RLS policies: `ed8c96d67d6c025ed99aa1a0d1635f24d094beb9`
- Prior business membership-helper refactor: `9a5246f5058d2d1e65b4b7b80dde71c1ea5b67f0`
