# AIRE v1.5 — Business Creation & Integration Platform

> Create your business infrastructure. Connect your systems. Manage your operations. Ensure everything works together.

AIRE is a working SaaS application for creating digital businesses, configuring their operations, connecting external systems, automating hand-offs, and proving that business outcomes actually happened.

**No AI.** Every rule is deterministic code: templates, conditions, retries, risk scoring, approvals and verification.

---

## What works

| Module | Functionality |
| --- | --- |
| Authentication | Registration, login, logout, password recovery (Supabase), profiles, roles, workspace membership |
| Business creation | Multiple businesses per workspace, industry templates, objectives, profile editing, status, archiving |
| Templates | E-commerce, retail, travel, services, SaaS, logistics, education, custom; each suggests modules, systems and workflows |
| Configuration | Per-business module switches, currency, timezone; sensitive modules raise recovery risk |
| Integrations | REST/webhook registration, auth type, mapping rules, expected schema, timeouts, connection tests, live browser reachability check for public websites, error history, disconnect/reconnect |
| Website review | Server-side read of a public page: live reachability check, fixed checks on the HTML (placeholder counters, zero-only phone numbers, dead links, share tags, repeated text, alt text), problem list with severity and status, fix/reopen/ignore, audit record per change |
| Workflows | Visual builder (drag nodes, branches), triggers, conditions, actions, API requests, webhooks, delays, retries, execution history |
| Reliability | DETECT → DIAGNOSE → ASSESS RISK → DECIDE → EXECUTE → VERIFY with idempotency, approvals, policy blocks and audit records |
| Incidents | Evidence, diagnosis, business impact, risk, approvals, attempts, verification, resolution |
| Verification | Expected vs actual record fields, checks, timestamps, pass/fail; HTTP 200 alone never counts as success |
| Monitoring | Connection health, run log with steps, failure classes, connection tests |
| Analytics | All metrics derived from stored rows, including recovery and verification success rates |
| Settings | Workspace rename, member roles, audit log, deployment checklist, sandbox seeding |

Run `npm run dev` and use **Open the demo workspace** to try the whole chain without credentials.

---

## Stack

React 18 · TypeScript · Vite · Tailwind CSS · Supabase (PostgreSQL, Auth, Edge Functions) · GitHub Actions · Vercel config.

No AI SDK, no model API, no agent framework, no ML dependency.

---

## Run locally

```bash
npm install
npm run dev            # http://localhost:3000
npm test               # engine + repository tests
npm run typecheck
npm run build
```

Without Supabase environment variables the app runs in **local mode**: accounts, businesses, workflows, incidents and audit records live in this browser, and provider calls go to the built-in simulated systems. The interface always states which mode is active.

### Connect Supabase

1. Create a project at supabase.com.
2. `supabase link --project-ref <ref>`
3. `supabase db push` (applies `0001_init.sql`, `0002_webhooks.sql` and `0003_site_findings.sql`).
4. `supabase secrets set AIRE_CREDENTIAL_KEY=<32-byte base64> AIRE_ALLOWED_ORIGIN=<your app origin>`
5. Deploy the functions:

```bash
supabase functions deploy integration-test site-scan save-credential call-integration \
  workflow-run recover-incident verify-outcome seed-sandbox webhook-receive
```

6. Create `.env` from `.env.example`:

```
VITE_SUPABASE_URL=https://<project>.supabase.co
VITE_SUPABASE_ANON_KEY=<anon key>
```

7. Restart the dev server. The sidebar badge changes to **Supabase + RLS**.

With those two variables set, the build calls the deployed `site-scan` Edge Function. It does not call the Vite `/api/site-scan` address, which exists only for local mode.

Only the URL and anon key reach the browser. The service role key exists only inside Edge Functions.

---

## Architecture

```
src/
  lib/engine (shared)      reliability + workflow interpreter (pure, deterministic)
  lib/localRepo.ts         browser repository (same interface as Supabase)
  lib/supabaseRepo.ts      Supabase repository + Edge Function calls
  lib/pipeline.ts          diagnose / decide / execute / verify orchestration
  lib/analytics.ts         database-derived metrics
  pages/                   all 12 navigation modules
  components/              design system, charts, sidebar, workflow canvas
supabase/
  migrations/              schema, indexes, constraints, RLS, template seed
  functions/_shared/       types, engine, auth, crypto, connector, service
  functions/*              eight Edge Functions
tests/                     engine and end-to-end repository tests
```

The browser and the Edge Functions import the **same** engine file (`supabase/functions/_shared/engine.ts`, aliased as `@shared`), so the risk and verification rules cannot drift.

### Database

19 related tables: profiles, workspaces, memberships, business_templates, businesses, business_configurations, integrations, integration_credentials, workflows, workflow_nodes, workflow_executions, incidents, recovery_actions, approvals, verifications, audit_logs, notifications, simulated_systems, simulated_records (+ webhook_deliveries). Foreign keys, checks, indexes and timestamps throughout.

Row Level Security is enabled on every table. Membership helpers (`is_workspace_member`, `can_write_workspace`, `is_workspace_admin`) guard all reads and writes. `integration_credentials` has **no** policies, so only the service role can read ciphertext. Workspace isolation is enforced in the database, not only in the UI.

### Reliability policy

| Risk | Score | Decision |
| --- | --- | --- |
| LOW | < 35 | Predefined safe recovery may run automatically |
| MEDIUM | 35–69 | Human approval required and recorded |
| HIGH | ≥ 70 | Explicit authorization by owner/admin, with a reference |

Score factors: failure class, recovery strategy, data sensitivity, previous attempts, reversibility, integration health. Irreversible actions are never auto-approved; `void_and_recreate` is always HIGH.

Webhook signature: `x-aire-signature: sha256=<hmac>` over the raw body, using the stored credential as key, plus a unique delivery id. Duplicates are acknowledged and not replayed.

---

## Testing

```bash
npm test
```

Covers: authentication and password rejection, workspace isolation, role-protected writes, business creation and configuration, integration registration, connection tests creating incidents, secret non-exposure, workflow branch execution, failure detection, diagnosis, risk scoring, approval gates, policy blocking, idempotency keys, recovery, and verification of the authoritative record.

Simulated systems are labelled as test doubles everywhere. Local mode stores data in the browser. Neither is presented as a live integration.

---

## Deployment

The repository includes `vercel.json` (SPA rewrite + security headers) and `.github/workflows/ci.yml` (typecheck, tests, build).

1. Push to GitHub.
2. Import the repository into Vercel (or any static host).
3. Add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` to the host environment.
4. Deploy the Edge Functions and set their secrets (step 4–5 above).
5. Add your production origin to `AIRE_ALLOWED_ORIGIN` and to the Supabase Auth redirect URLs, including `/reset-password`.
6. Rebuild after the variables are set. The build reads them at build time, so a change needs a new deploy.
7. Open Website review, scan a page, and read the `site-scan` logs. A function that is not deployed shows a clear message in the page, not a fake result.

---

## Website Fixes (preview, approval, publish and verify)

A controlled workflow for correcting real website problems without automatic changes:

1. **Audit.** `website-audit` (Supabase) or `/api/website-audit` (local dev server) reads the public page with the same SSRF and redirect guards as `site-scan`. It records a page fingerprint and six deterministic findings: placeholder phone numbers, broken statistics, duplicate testimonials, conflicting support hours, unverified marketing claims and incomplete package pricing. Scanned text is treated as data only; AIRE never executes or follows instructions from the page.
2. **Proposal.** Selecting a finding first rechecks the live page. If the page changed since the audit, the finding is stale and no proposal is built. Proposals come from fixed rules. Missing facts (phone numbers, prices, terms, statistics) stay as `[To confirm: …]` placeholders and block approval.
3. **Review and approve.** The owner inspects before/after content, explanation, risk and missing information. Approval records the signed-in user (set by a database trigger from `auth.uid()`), the exact proposal version and a SHA-256 hash of the content, and expires after 72 hours. Any edit raises the version, changes the hash, clears the approval and appends an `edited` record. Approvals are append-only.
4. **Apply.** Each adapter declares what it can do. Lovable and React/Vite are patch-only: AIRE prepares a patch and instructions and never writes to the site. WordPress can write only through an authorized connection in the workspace (provider `wordpress`, stored credential, `auth_config.page_id`). `apply` creates a **draft** page; it never changes the live page. Local mode never writes to a live site: it shows the patch instead.
5. **Preview and publish.** `deploy_preview` stores the draft preview record. Publishing needs a separate final approval from an owner or admin with an explicit confirmation checkbox (`approve_publish`), then a separate `publish` action. The publication record is bound to the approved proposal version and hash. A workspace-wide lock prevents simultaneous publications, and the WordPress page source must be unchanged since the preview.
6. **Verify.** `fix-verify` / Rescan & verify reads the live page again and compares it with the stored checks. Results are `passed`, `failed` or `inconclusive` (never `not_run` once stored), with the checked URL, HTTP status, page hash and each check as evidence. `applied` or `published` never becomes `verified` without a passing live read.
7. **Idempotency and history.** Execution requests accept an idempotency key; a repeated key returns the first result without a second run. Audits, approvals, execution logs and verification runs are append-only, and fix records cannot be deleted.

### Rollback procedure

Every apply log and publication record stores a recovery artifact: the page URL, the page fingerprint, the before content (for WordPress, the exact raw page source) and the after content. To roll back:

1. Open the proposal's **Execution log** (or the publication preview evidence) and copy the `before_content` from the recovery artifact. Do not retype it from memory.
2. For WordPress, restore that raw content through the same authorized connection or use the page revision history in WordPress admin. For patch-only adapters, reverse the patch in the project source and deploy through the normal process.
3. Run **Rescan & verify** in AIRE. A rollback is complete only when the original finding is confirmed again. The rollback and its result stay in the audit log.

### Supabase deployment (when you choose to apply it)

The migration `0005_website_fixes.sql` and the functions `website-audit`, `fix-execute` and `fix-verify` are included but **not applied** in this workspace. To enable them later: run `supabase db push`, deploy the three functions with `verify_jwt = true`, and keep `AIRE_CREDENTIAL_KEY` set (WordPress application passwords are encrypted with it).

---

## Honest limitations

These are real constraints of this build, not hidden behaviour:

- **No live Supabase project was available while building.** Migrations and Edge Functions are written and type-checked by review, but they were not executed here. The local mode and the shared engine are covered by tests.
- **Website Fixes WordPress path is untested against a live WordPress site.** No authorized WordPress account was available. Draft creation, publish and the publication lock follow the WordPress REST API contract and are covered by the shared gate and mapping tests, but no live write was performed. The patch-only flow (Lovable and React/Vite) and live verification are tested against stubbed page reads. WordPress direct editing only maps exact original text found in the raw page source; when markup or blocks hide the text, the action is refused and the owner uses the patch instructions.
- **Local mode calls no real provider API.** Workflow actions and connection tests reach simulated systems only, with these exceptions. A public website registered with authentication `None` gets a live reachability check from your browser; browsers cannot read status codes or bodies across domains, so that check proves only that the site answered.
- **Website review reads HTML, not a rendered page.** The reader runs on a server: the dev or preview server (`/api/site-scan`) in local mode, the `site-scan` Edge Function in Supabase mode. It downloads the page and applies fixed checks to the HTML. It does not run JavaScript, so text inserted by scripts is not read; when a page sends almost no text, it says so instead of guessing. It does not resolve DNS, test mailbox delivery, or click links. It refuses local and private addresses, and it checks each redirect step again so a public page cannot bounce the reader to a private one; it cannot catch a public name that resolves to a private address. A static build without Supabase has no reader, and the page shows that error.
- **Scheduled triggers need a scheduler.** There is no cron runner in this repository; use Supabase Cron or an external scheduler to call `workflow-run`.
- **Rollback is limited.** Reverting a provider record depends on the provider. AIRE offers reconciliation and void-and-recreate behind HIGH risk authorization; it does not pretend a generic undo exists.
- **Rate limiting is per function instance.** Put a gateway or Supabase rate limit in front of `webhook-receive` for hard quotas.
- **Password reset in local mode cannot send email.** Supabase Auth provides the real flow.
- **Local mode roles are enforced in the application.** In Supabase mode they are enforced by RLS as well.
- **Local mode credential encryption** uses a browser-local AES-GCM key. It keeps secrets out of the UI and logs, but it is not a production secret store.
- **One workspace per user** in the current navigation. The data model supports many; switching is not exposed yet.
- Audit logs are append-only by policy but not cryptographically chained.
