/* AIRE 0005 — website fix preview, approval and verification workflow
 *
 * Every table is workspace-scoped and protected by Row Level Security.
 * - Findings, proposals and approvals are written by workspace members with
 *   write access (owner, admin, operator). Viewers can read only.
 * - Approval identity, timestamp and proposal snapshots are set by a trigger
 *   from auth.uid(). A client cannot supply the approving user.
 * - Execution logs, publications and verification runs are written by the
 *   server (Edge Functions). Signed-in users can read them only.
 * - Audits, approvals, execution logs and verification runs are append-only.
 */

/* ------------------------------------------------------------------ */
/* Tables                                                              */
/* ------------------------------------------------------------------ */

create table if not exists public.website_audits (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  integration_id uuid references public.integrations (id) on delete set null,
  website_url text not null,
  page_url text not null default '',
  http_status integer not null default 0,
  status text not null default 'completed' check (status in ('completed', 'failed')),
  page_title text not null default '',
  page_hash text not null default '',
  summary jsonb not null default '{}',
  created_by text not null default '',
  created_by_email text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists website_audits_workspace_idx on public.website_audits (workspace_id, created_at desc);
create index if not exists website_audits_business_idx on public.website_audits (business_id);

create table if not exists public.website_findings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  audit_id uuid references public.website_audits (id) on delete set null,
  integration_id uuid references public.integrations (id) on delete set null,
  finding_code text not null,
  website_url text not null,
  page_url text not null,
  title text not null,
  description text not null default '',
  severity text not null check (severity in ('critical', 'high', 'medium', 'low')),
  status text not null default 'open' check (status in (
    'open', 'preview_ready', 'awaiting_approval', 'approved', 'rejected', 'applied', 'verified', 'failed'
  )),
  detected_at timestamptz not null default now(),
  page_hash text not null default '',
  original_content text not null default '',
  recommended_correction text not null default '',
  evidence jsonb not null default '[]',
  context jsonb not null default '{}',
  source text not null default 'audit' check (source in ('audit', 'manual')),
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists website_findings_workspace_idx on public.website_findings (workspace_id, detected_at desc);
create index if not exists website_findings_business_idx on public.website_findings (business_id, status);
create index if not exists website_findings_page_idx on public.website_findings (page_url, finding_code);

create table if not exists public.fix_proposals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  finding_id uuid not null references public.website_findings (id) on delete cascade,
  version integer not null default 1 check (version >= 1),
  original_content text not null default '',
  proposed_content text not null default '',
  explanation text not null default '',
  reason text not null default '',
  expected_impact text not null default '',
  risk_level text not null default 'low' check (risk_level in ('low', 'medium', 'high')),
  requires_user_input boolean not null default false,
  missing_info jsonb not null default '[]',
  verification jsonb not null default '{}',
  initial_proposal jsonb not null default '{}',
  content_hash text not null default '',
  approved_hash text,
  approved_version integer,
  status text not null default 'preview_ready' check (status in (
    'preview_ready', 'saved', 'awaiting_approval', 'approved', 'rejected',
    'applied', 'preview_deployed', 'publish_approved', 'published', 'verified', 'failed'
  )),
  edited_by text,
  edited_at timestamptz,
  approved_by uuid references auth.users (id) on delete set null,
  approved_by_email text,
  approved_at timestamptz,
  final_approved_content text,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists fix_proposals_finding_idx on public.fix_proposals (finding_id);
create index if not exists fix_proposals_workspace_idx on public.fix_proposals (workspace_id, status);

create table if not exists public.fix_approvals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  proposal_id uuid not null references public.fix_proposals (id) on delete cascade,
  finding_id uuid not null references public.website_findings (id) on delete cascade,
  approving_user_id uuid references auth.users (id) on delete set null,
  approving_user_email text not null default '',
  approval_status text not null check (approval_status in ('approved', 'rejected', 'saved', 'edited')),
  decision_note text not null default '',
  proposal_version integer not null default 1,
  proposal_hash text not null default '',
  approval_expires_at timestamptz not null default (now() + interval '72 hours'),
  original_proposal jsonb not null default '{}',
  final_proposal jsonb not null default '{}',
  created_at timestamptz not null default now(),
  decided_at timestamptz not null default now()
);

create index if not exists fix_approvals_proposal_idx on public.fix_approvals (proposal_id, decided_at desc);
create index if not exists fix_approvals_workspace_idx on public.fix_approvals (workspace_id, decided_at desc);

create table if not exists public.fix_execution_logs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  proposal_id uuid not null references public.fix_proposals (id) on delete cascade,
  finding_id uuid not null references public.website_findings (id) on delete cascade,
  adapter text not null default 'none' check (adapter in ('lovable', 'react_vite', 'wordpress', 'none')),
  action text not null check (action in ('apply', 'deploy_preview', 'approve_publish', 'publish', 'verify')),
  status text not null check (status in ('pending', 'running', 'succeeded', 'failed', 'blocked')),
  authorized_by uuid references auth.users (id) on delete set null,
  authorized_by_email text not null default '',
  idempotency_key text,
  detail jsonb not null default '{}',
  error text,
  created_at timestamptz not null default now()
);

create unique index if not exists fix_execution_logs_idempotency_idx
  on public.fix_execution_logs (workspace_id, idempotency_key)
  where idempotency_key is not null;
create index if not exists fix_execution_logs_proposal_idx on public.fix_execution_logs (proposal_id, created_at desc);
create index if not exists fix_execution_logs_workspace_idx on public.fix_execution_logs (workspace_id, created_at desc);

create table if not exists public.fix_publications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  proposal_id uuid not null unique references public.fix_proposals (id) on delete cascade,
  finding_id uuid not null references public.website_findings (id) on delete cascade,
  adapter text not null check (adapter in ('lovable', 'react_vite', 'wordpress')),
  preview_url text,
  preview_evidence jsonb not null default '{}',
  status text not null default 'preview_ready' check (status in (
    'preview_ready', 'awaiting_final_approval', 'approved', 'published', 'failed'
  )),
  proposal_version integer not null default 1,
  proposal_hash text not null default '',
  publish_idempotency_key text,
  final_approved_by uuid references auth.users (id) on delete set null,
  final_approved_by_email text not null default '',
  final_approved_at timestamptz,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists fix_publications_workspace_idx on public.fix_publications (workspace_id, created_at desc);

create table if not exists public.verification_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  finding_id uuid not null references public.website_findings (id) on delete cascade,
  proposal_id uuid not null references public.fix_proposals (id) on delete cascade,
  execution_log_id uuid references public.fix_execution_logs (id) on delete set null,
  checked_url text not null,
  status text not null check (status in ('passed', 'failed', 'inconclusive')),
  evidence jsonb not null default '{}',
  checks jsonb not null default '[]',
  verified_at timestamptz not null default now(),
  created_by text not null default ''
);

create index if not exists verification_runs_proposal_idx on public.verification_runs (proposal_id, verified_at desc);
create index if not exists verification_runs_workspace_idx on public.verification_runs (workspace_id, verified_at desc);

-- One active publication per workspace. The server takes this row before it
-- starts a publish or rollback and removes it when the call ends.
create table if not exists public.fix_publication_locks (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  proposal_id uuid not null references public.fix_proposals (id) on delete cascade,
  locked_by uuid,
  locked_at timestamptz not null default now(),
  expires_at timestamptz not null
);
alter table public.fix_publication_locks enable row level security;

/* ------------------------------------------------------------------ */
/* Guards and triggers                                                 */
/* ------------------------------------------------------------------ */

-- Append-only history: no edits and no deletes.
create or replace function public.fix_history_immutable()
returns trigger
language plpgsql
as $$
begin
  raise exception 'This record is append-only and cannot be changed.';
end;
$$;

-- Canonical proposal hash (SHA-256 hex). The shared JS engine builds the same
-- canonical string, so browser, Edge Functions and database agree on one hash.
create or replace function public.fix_proposal_hash(p public.fix_proposals)
returns text
language sql
immutable
as $$
  select encode(
    sha256(convert_to(
      concat_ws(E'\n',
        p.finding_id::text,
        p.version::text,
        coalesce(p.original_content, ''),
        coalesce(p.proposed_content, ''),
        coalesce(p.explanation, ''),
        coalesce(p.reason, ''),
        coalesce(p.expected_impact, ''),
        coalesce(p.risk_level, 'low'),
        case when coalesce(p.requires_user_input, false) then 'true' else 'false' end
      ),
      'UTF8'
    )),
    'hex'
  );
$$;

-- Findings: keep identity fields, and block client writes to server-owned statuses.
create or replace function public.fix_guard_finding()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    new.workspace_id := old.workspace_id;
    new.business_id := old.business_id;
    new.finding_code := old.finding_code;
    new.page_url := old.page_url;
    new.detected_at := old.detected_at;
    new.page_hash := old.page_hash;
    if auth.uid() is not null and pg_trigger_depth() <= 1 then
      if new.status in ('applied', 'verified', 'failed') and new.status is distinct from old.status then
        raise exception 'This finding status is set by the server after execution or verification.';
      end if;
    end if;
  end if;
  return new;
end;
$$;

-- Proposals: keep the first proposal snapshot, own the proposal hash, and
-- invalidate the approval when the content or the version changes.
create or replace function public.fix_guard_proposal()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_is_client boolean := auth.uid() is not null and pg_trigger_depth() <= 1;
  v_content_changed boolean;
begin
  if tg_op = 'INSERT' then
    if new.workspace_id is null then
      select f.workspace_id into new.workspace_id from public.website_findings f where f.id = new.finding_id;
    end if;
    if not exists (
      select 1 from public.website_findings f
      where f.id = new.finding_id and f.workspace_id = new.workspace_id
    ) then
      raise exception 'Finding not found in this workspace.';
    end if;
    new.version := greatest(coalesce(new.version, 1), 1);
    new.status := 'preview_ready';
    new.edited_by := null;
    new.edited_at := null;
    new.approved_by := null;
    new.approved_by_email := null;
    new.approved_at := null;
    new.approved_hash := null;
    new.approved_version := null;
    new.final_approved_content := null;
    new.content_hash := public.fix_proposal_hash(new);
    if new.initial_proposal is null or new.initial_proposal = '{}'::jsonb then
      new.initial_proposal := jsonb_build_object(
        'finding_id', new.finding_id,
        'version', new.version,
        'original_content', coalesce(new.original_content, ''),
        'proposed_content', coalesce(new.proposed_content, ''),
        'explanation', coalesce(new.explanation, ''),
        'reason', coalesce(new.reason, ''),
        'expected_impact', coalesce(new.expected_impact, ''),
        'risk_level', coalesce(new.risk_level, 'low'),
        'requires_user_input', coalesce(new.requires_user_input, false),
        'missing_info', coalesce(new.missing_info, '[]'::jsonb),
        'verification', coalesce(new.verification, '{}'::jsonb),
        'content_hash', new.content_hash,
        'status', new.status
      );
    end if;
    return new;
  end if;

  new.workspace_id := old.workspace_id;
  new.finding_id := old.finding_id;
  new.initial_proposal := old.initial_proposal;
  new.original_content := old.original_content;
  new.created_by := old.created_by;
  new.created_at := old.created_at;
  if coalesce(new.version, 0) < old.version then
    new.version := old.version;
  end if;
  new.content_hash := public.fix_proposal_hash(new);
  v_content_changed := new.content_hash <> old.content_hash;

  if v_content_changed then
    -- Stale approval protection: a content or version change clears the old approval.
    new.approved_by := null;
    new.approved_by_email := null;
    new.approved_at := null;
    new.approved_hash := null;
    new.approved_version := null;
    new.final_approved_content := null;
    new.updated_at := now();
  end if;

  if v_is_client then
    if new.status in ('applied', 'preview_deployed', 'publish_approved', 'published', 'verified', 'failed')
       and new.status is distinct from old.status then
      raise exception 'This proposal status is set by the server after execution or verification.';
    end if;
    if new.status = 'approved' and old.status is distinct from 'approved' then
      raise exception 'Approval must be recorded with an approval decision, not by editing the proposal.';
    end if;
    if not v_content_changed then
      -- Approval fields and status never come from a client edit.
      new.approved_by := old.approved_by;
      new.approved_by_email := old.approved_by_email;
      new.approved_at := old.approved_at;
      new.approved_hash := old.approved_hash;
      new.approved_version := old.approved_version;
      new.final_approved_content := old.final_approved_content;
      new.status := old.status;
    end if;
  end if;
  return new;
end;
$$;

-- Approval identity, timestamp and snapshots come from the database, never from
-- the request body.
create or replace function public.fix_approval_before()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := '';
  v_hash text := '';
  p public.fix_proposals;
  f public.website_findings;
begin
  if v_uid is null then
    raise exception 'Sign in to decide a fix proposal.';
  end if;

  select * into p from public.fix_proposals where id = new.proposal_id for update;
  if not found then
    raise exception 'Proposal not found.';
  end if;
  if new.workspace_id is not null and new.workspace_id <> p.workspace_id then
    raise exception 'Proposal does not belong to this workspace.';
  end if;
  if not public.can_write_workspace(p.workspace_id) then
    raise exception 'Your role cannot decide a fix proposal.';
  end if;
  if p.status in ('applied', 'preview_deployed', 'publish_approved', 'published', 'verified', 'failed') then
    raise exception 'This proposal was already executed or verified and cannot be decided again.';
  end if;

  select * into f from public.website_findings where id = p.finding_id;
  if not found then
    raise exception 'Finding not found for this proposal.';
  end if;

  if new.approval_status = 'approved' then
    if p.proposed_content ~* '\[[^\]]*(confirm|enter|pending|request|missing)[^\]]*\]' then
      raise exception 'Fill in the missing information before approval.';
    end if;
    if p.requires_user_input
       and lower(regexp_replace(p.proposed_content, '\s+', '', 'g')) = lower(regexp_replace(p.original_content, '\s+', '', 'g')) then
      raise exception 'This fix needs verified information before approval. Edit the proposal first.';
    end if;
    if btrim(p.proposed_content) = '' and f.finding_code <> 'broken_statistics' then
      raise exception 'Enter the corrected content before approval.';
    end if;
  end if;

  -- The approval always binds to the current version and hash. A client cannot
  -- approve an older version or supply its own fingerprint.
  v_hash := public.fix_proposal_hash(p);
  if coalesce(p.content_hash, '') = '' then
    raise exception 'This proposal has no content hash. Reload the proposal before you decide.';
  end if;
  if p.content_hash <> v_hash then
    raise exception 'Proposal integrity check failed. Reload the proposal before you decide.';
  end if;

  select coalesce(email, '') into v_email from public.profiles where id = v_uid;
  if coalesce(v_email, '') = '' then
    v_email := coalesce(auth.jwt() ->> 'email', '');
  end if;

  new.workspace_id := p.workspace_id;
  new.finding_id := p.finding_id;
  new.proposal_id := p.id;
  new.approving_user_id := v_uid;
  new.approving_user_email := v_email;
  new.proposal_version := p.version;
  new.proposal_hash := v_hash;
  new.decided_at := now();
  new.created_at := now();
  new.approval_expires_at := now() + interval '72 hours';
  new.decision_note := coalesce(new.decision_note, '');
  new.original_proposal := coalesce(nullif(p.initial_proposal, '{}'::jsonb), '{}'::jsonb);
  new.final_proposal := jsonb_build_object(
    'id', p.id,
    'finding_id', p.finding_id,
    'version', p.version,
    'content_hash', v_hash,
    'original_content', p.original_content,
    'proposed_content', p.proposed_content,
    'explanation', p.explanation,
    'reason', p.reason,
    'expected_impact', p.expected_impact,
    'risk_level', p.risk_level,
    'requires_user_input', p.requires_user_input,
    'missing_info', p.missing_info,
    'verification', p.verification
  );
  return new;
end;
$$;

-- Apply the decision to the proposal and the finding in the same transaction.
create or replace function public.fix_approval_after()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.approval_status = 'approved' then
    update public.fix_proposals
       set status = 'approved',
           approved_by = new.approving_user_id,
           approved_by_email = new.approving_user_email,
           approved_at = new.decided_at,
           approved_hash = new.proposal_hash,
           approved_version = new.proposal_version,
           final_approved_content = proposed_content,
           updated_at = now()
     where id = new.proposal_id;
    update public.website_findings set status = 'approved', updated_at = now() where id = new.finding_id;
  elsif new.approval_status = 'rejected' then
    update public.fix_proposals set status = 'rejected', updated_at = now() where id = new.proposal_id;
    update public.website_findings set status = 'rejected', updated_at = now() where id = new.finding_id;
  elsif new.approval_status = 'saved' then
    update public.fix_proposals set status = 'awaiting_approval', updated_at = now() where id = new.proposal_id;
    update public.website_findings set status = 'awaiting_approval', updated_at = now() where id = new.finding_id;
  else
    update public.fix_proposals
       set status = 'preview_ready',
           approved_by = null,
           approved_by_email = null,
           approved_at = null,
           approved_hash = null,
           approved_version = null,
           final_approved_content = null,
           updated_at = now()
     where id = new.proposal_id;
    update public.website_findings set status = 'preview_ready', updated_at = now() where id = new.finding_id;
  end if;
  return new;
end;
$$;

-- Publishing needs a recorded final approval from an owner or admin, and the
-- approval must cover the exact proposal version and hash.
create or replace function public.fix_publication_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  p public.fix_proposals;
begin
  if tg_op = 'UPDATE' then
    new.workspace_id := old.workspace_id;
    new.proposal_id := old.proposal_id;
    new.finding_id := old.finding_id;
    new.adapter := old.adapter;
    new.created_at := old.created_at;
  end if;
  if new.status in ('approved', 'published') then
    if new.final_approved_by is null or new.final_approved_at is null then
      raise exception 'Final approval is required before publishing.';
    end if;
    if btrim(coalesce(new.final_approved_by_email, '')) = '' then
      raise exception 'Final approval must record the approving user.';
    end if;
    if not exists (
      select 1 from public.memberships m
      where m.workspace_id = new.workspace_id
        and m.user_id = new.final_approved_by
        and m.role in ('owner', 'admin')
    ) then
      raise exception 'Only an owner or admin can give final approval for publication.';
    end if;
    select * into p from public.fix_proposals where id = new.proposal_id;
    if not found then
      raise exception 'Proposal not found.';
    end if;
    if coalesce(new.proposal_hash, '') = '' or new.proposal_version is null then
      raise exception 'The publication record needs the approved proposal hash and version.';
    end if;
    if new.proposal_hash <> p.content_hash or new.proposal_version <> p.version then
      raise exception 'The proposal changed after final approval. Approve publication again.';
    end if;
  end if;
  if new.status = 'published' and new.published_at is null then
    new.published_at := now();
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists fix_audits_immutable on public.website_audits;
create trigger fix_audits_immutable before update or delete on public.website_audits
  for each row execute function public.fix_history_immutable();

drop trigger if exists fix_approvals_immutable on public.fix_approvals;
create trigger fix_approvals_immutable before update or delete on public.fix_approvals
  for each row execute function public.fix_history_immutable();

drop trigger if exists fix_execution_logs_immutable on public.fix_execution_logs;
create trigger fix_execution_logs_immutable before update or delete on public.fix_execution_logs
  for each row execute function public.fix_history_immutable();

drop trigger if exists verification_runs_immutable on public.verification_runs;
create trigger verification_runs_immutable before update or delete on public.verification_runs
  for each row execute function public.fix_history_immutable();

drop trigger if exists fix_findings_guard on public.website_findings;
create trigger fix_findings_guard before update on public.website_findings
  for each row execute function public.fix_guard_finding();

drop trigger if exists fix_proposals_guard on public.fix_proposals;
create trigger fix_proposals_guard before insert or update on public.fix_proposals
  for each row execute function public.fix_guard_proposal();

drop trigger if exists fix_approvals_before on public.fix_approvals;
create trigger fix_approvals_before before insert on public.fix_approvals
  for each row execute function public.fix_approval_before();

drop trigger if exists fix_approvals_after on public.fix_approvals;
create trigger fix_approvals_after after insert on public.fix_approvals
  for each row execute function public.fix_approval_after();

drop trigger if exists fix_publications_guard on public.fix_publications;
create trigger fix_publications_guard before insert or update on public.fix_publications
  for each row execute function public.fix_publication_guard();

/* ------------------------------------------------------------------ */
/* Row Level Security                                                  */
/* ------------------------------------------------------------------ */

alter table public.website_audits enable row level security;
alter table public.website_findings enable row level security;
alter table public.fix_proposals enable row level security;
alter table public.fix_approvals enable row level security;
alter table public.fix_execution_logs enable row level security;
alter table public.fix_publications enable row level security;
alter table public.verification_runs enable row level security;

-- Audits: members read; writers add; no client update or delete.
drop policy if exists website_audits_select on public.website_audits;
create policy website_audits_select on public.website_audits for select to authenticated
using (public.is_workspace_member(workspace_id));

drop policy if exists website_audits_insert on public.website_audits;
create policy website_audits_insert on public.website_audits for insert to authenticated
with check (public.can_write_workspace(workspace_id));

-- Findings: members read; writers add and update; no client delete.
drop policy if exists website_findings_select on public.website_findings;
create policy website_findings_select on public.website_findings for select to authenticated
using (public.is_workspace_member(workspace_id));

drop policy if exists website_findings_insert on public.website_findings;
create policy website_findings_insert on public.website_findings for insert to authenticated
with check (public.can_write_workspace(workspace_id));

drop policy if exists website_findings_update on public.website_findings;
create policy website_findings_update on public.website_findings for update to authenticated
using (public.can_write_workspace(workspace_id))
with check (public.can_write_workspace(workspace_id));

-- Proposals: members read; writers add and update; no client delete.
drop policy if exists fix_proposals_select on public.fix_proposals;
create policy fix_proposals_select on public.fix_proposals for select to authenticated
using (public.is_workspace_member(workspace_id));

drop policy if exists fix_proposals_insert on public.fix_proposals;
create policy fix_proposals_insert on public.fix_proposals for insert to authenticated
with check (public.can_write_workspace(workspace_id));

drop policy if exists fix_proposals_update on public.fix_proposals;
create policy fix_proposals_update on public.fix_proposals for update to authenticated
using (public.can_write_workspace(workspace_id))
with check (public.can_write_workspace(workspace_id));

-- Approvals: members read; writers add a decision. The trigger owns the identity.
drop policy if exists fix_approvals_select on public.fix_approvals;
create policy fix_approvals_select on public.fix_approvals for select to authenticated
using (public.is_workspace_member(workspace_id));

drop policy if exists fix_approvals_insert on public.fix_approvals;
create policy fix_approvals_insert on public.fix_approvals for insert to authenticated
with check (
  public.can_write_workspace(workspace_id)
  and approving_user_id = auth.uid()
);

-- Server-managed tables: members read only. No insert, update or delete policy.
drop policy if exists fix_execution_logs_select on public.fix_execution_logs;
create policy fix_execution_logs_select on public.fix_execution_logs for select to authenticated
using (public.is_workspace_member(workspace_id));

drop policy if exists fix_publications_select on public.fix_publications;
create policy fix_publications_select on public.fix_publications for select to authenticated
using (public.is_workspace_member(workspace_id));

drop policy if exists verification_runs_select on public.verification_runs;
create policy verification_runs_select on public.verification_runs for select to authenticated
using (public.is_workspace_member(workspace_id));

/* ------------------------------------------------------------------ */
/* Privileges                                                          */
/* ------------------------------------------------------------------ */

revoke all on public.website_audits, public.website_findings, public.fix_proposals,
  public.fix_approvals, public.fix_execution_logs, public.fix_publications,
  public.verification_runs from anon;

grant select, insert on public.website_audits to authenticated;
grant select, insert, update on public.website_findings to authenticated;
grant select, insert, update on public.fix_proposals to authenticated;
grant select, insert on public.fix_approvals to authenticated;
grant select on public.fix_execution_logs, public.fix_publications, public.verification_runs to authenticated;

grant select, insert, update, delete on public.website_audits, public.website_findings,
  public.fix_proposals, public.fix_approvals, public.fix_execution_logs,
  public.fix_publications, public.verification_runs to service_role;

revoke all on public.fix_publication_locks from anon, authenticated;
grant select, insert, update, delete on public.fix_publication_locks to service_role;
