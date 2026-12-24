-- AIRE v1.5 — initial schema
-- Apply with: supabase db push  (or paste into the SQL editor)
-- Everything is workspace-scoped and protected by Row Level Security.

create extension if not exists pgcrypto;

/* ------------------------------------------------------------------ */
/* Profiles                                                            */
/* ------------------------------------------------------------------ */

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  full_name text not null default '',
  created_at timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', split_part(coalesce(new.email, ''), '@', 1))
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

/* ------------------------------------------------------------------ */
/* Workspaces and membership                                           */
/* ------------------------------------------------------------------ */

create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null default '',
  owner_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.memberships (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid references auth.users (id) on delete cascade,
  email text not null,
  role text not null default 'operator' check (role in ('owner', 'admin', 'operator', 'viewer')),
  created_at timestamptz not null default now(),
  unique (workspace_id, email)
);

create index if not exists memberships_user_idx on public.memberships (user_id);
create index if not exists memberships_workspace_idx on public.memberships (workspace_id);

create or replace function public.is_workspace_member(ws uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.memberships m
    where m.workspace_id = ws and m.user_id = auth.uid()
  );
$$;

create or replace function public.can_write_workspace(ws uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.memberships m
    where m.workspace_id = ws
      and m.user_id = auth.uid()
      and m.role in ('owner', 'admin', 'operator')
  );
$$;

create or replace function public.is_workspace_admin(ws uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.memberships m
    where m.workspace_id = ws
      and m.user_id = auth.uid()
      and m.role in ('owner', 'admin')
  );
$$;

create or replace function public.bootstrap_workspace(workspace_name text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  existing uuid;
  created uuid;
  email text;
  base_slug text;
begin
  if uid is null then
    raise exception 'not authenticated';
  end if;

  select m.workspace_id into existing
  from public.memberships m
  where m.user_id = uid
  order by m.created_at asc
  limit 1;

  if existing is not null then
    return existing;
  end if;

  select coalesce(p.email, split_part(uid::text, '-', 1)) into email
  from public.profiles p where p.id = uid;

  base_slug := lower(regexp_replace(split_part(coalesce(email, 'workspace'), '@', 1), '[^a-z0-9]+', '-', 'g'));

  insert into public.workspaces (name, slug, owner_id)
  values (coalesce(nullif(trim(workspace_name), ''), 'My workspace'), base_slug || '-' || substr(uid::text, 1, 6), uid)
  returning id into created;

  insert into public.memberships (workspace_id, user_id, email, role)
  values (created, uid, coalesce(email, ''), 'owner')
  on conflict (workspace_id, email) do update set user_id = uid, role = 'owner';

  return created;
end;
$$;

create or replace function public.claim_invites()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  mail text := lower(coalesce(auth.jwt() ->> 'email', ''));
  updated integer;
begin
  if auth.uid() is null or mail = '' then
    return 0;
  end if;
  update public.memberships
     set user_id = auth.uid()
   where user_id is null and lower(email) = mail;
  get diagnostics updated = row_count;
  return updated;
end;
$$;

revoke all on function public.bootstrap_workspace(text) from public;
grant execute on function public.bootstrap_workspace(text) to authenticated;
revoke all on function public.claim_invites() from public;
grant execute on function public.claim_invites() to authenticated;

/* ------------------------------------------------------------------ */
/* Templates, businesses and configuration                             */
/* ------------------------------------------------------------------ */

create table if not exists public.business_templates (
  slug text primary key,
  name text not null,
  industry text not null,
  description text not null,
  modules text[] not null default '{}',
  integrations jsonb not null default '[]',
  workflows jsonb not null default '[]',
  objectives jsonb not null default '[]'
);

create table if not exists public.businesses (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  created_by uuid references auth.users (id) on delete set null,
  name text not null check (length(trim(name)) > 0),
  description text not null default '',
  industry text not null default 'custom'
    check (industry in ('ecommerce', 'retail', 'travel', 'services', 'saas', 'logistics', 'education', 'custom')),
  business_type text not null default '',
  objectives text[] not null default '{}',
  status text not null default 'draft' check (status in ('draft', 'active', 'paused', 'archived')),
  template_slug text references public.business_templates (slug) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists businesses_workspace_idx on public.businesses (workspace_id);
create index if not exists businesses_status_idx on public.businesses (workspace_id, status);

create table if not exists public.business_configurations (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null unique references public.businesses (id) on delete cascade,
  enabled_modules text[] not null default '{}',
  settings jsonb not null default '{}',
  updated_at timestamptz not null default now()
);

/* ------------------------------------------------------------------ */
/* Integrations and encrypted credentials                              */
/* ------------------------------------------------------------------ */

create table if not exists public.integrations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  name text not null,
  provider text not null default 'custom',
  kind text not null default 'rest' check (kind in ('rest', 'webhook', 'custom')),
  base_url text not null default '',
  auth_type text not null default 'none' check (auth_type in ('none', 'bearer', 'api_key', 'basic')),
  auth_config jsonb not null default '{}',
  mapping jsonb not null default '[]',
  expected_schema jsonb not null default '[]',
  timeout_ms integer not null default 10000 check (timeout_ms between 500 and 60000),
  status text not null default 'untested' check (status in ('untested', 'connected', 'error', 'disabled')),
  last_tested_at timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);

create index if not exists integrations_workspace_idx on public.integrations (workspace_id);
create index if not exists integrations_business_idx on public.integrations (business_id);

-- Ciphertext only. No RLS policy grants access: reads happen through the
-- service role inside Edge Functions.
create table if not exists public.integration_credentials (
  id uuid primary key default gen_random_uuid(),
  integration_id uuid not null unique references public.integrations (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  cipher text not null,
  iv text not null,
  updated_at timestamptz not null default now()
);

/* ------------------------------------------------------------------ */
/* Workflows                                                           */
/* ------------------------------------------------------------------ */

create table if not exists public.workflows (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  name text not null,
  description text not null default '',
  trigger_type text not null default 'manual' check (trigger_type in ('manual', 'webhook', 'schedule', 'event')),
  trigger_event text not null default 'manual.trigger',
  status text not null default 'draft' check (status in ('draft', 'active', 'paused')),
  retry_max_attempts integer not null default 2 check (retry_max_attempts between 1 and 10),
  retry_backoff_seconds integer not null default 30 check (retry_backoff_seconds between 0 and 3600),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists workflows_business_idx on public.workflows (business_id);
create index if not exists workflows_workspace_idx on public.workflows (workspace_id);

create table if not exists public.workflow_nodes (
  id text primary key,
  workflow_id uuid not null references public.workflows (id) on delete cascade,
  type text not null check (type in ('trigger', 'condition', 'action', 'api_request', 'webhook', 'delay')),
  name text not null,
  config jsonb not null default '{}',
  position jsonb not null default '{"x":0,"y":0}',
  next text,
  created_at timestamptz not null default now()
);

create index if not exists workflow_nodes_workflow_idx on public.workflow_nodes (workflow_id);

create table if not exists public.workflow_executions (
  id uuid primary key default gen_random_uuid(),
  workflow_id uuid not null references public.workflows (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  status text not null check (status in ('running', 'success', 'failed')),
  trigger_source text not null default 'manual',
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  steps jsonb not null default '[]',
  idempotency_key text,
  error text,
  created_at timestamptz not null default now()
);

create index if not exists executions_workflow_idx on public.workflow_executions (workflow_id);
create index if not exists executions_workspace_idx on public.workflow_executions (workspace_id, started_at desc);

/* ------------------------------------------------------------------ */
/* Reliability records                                                 */
/* ------------------------------------------------------------------ */

create table if not exists public.incidents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  integration_id uuid references public.integrations (id) on delete set null,
  workflow_id uuid references public.workflows (id) on delete set null,
  category text not null check (category in (
    'api_error', 'timeout', 'schema_mismatch', 'duplicate_transaction',
    'not_found', 'authorization', 'rate_limit', 'verification_failed'
  )),
  severity text not null default 'medium' check (severity in ('low', 'medium', 'high', 'critical')),
  title text not null,
  evidence jsonb not null default '[]',
  diagnosis jsonb,
  business_impact text not null default '',
  status text not null default 'open' check (status in (
    'open', 'diagnosed', 'awaiting_approval', 'recovering', 'resolved', 'failed'
  )),
  risk text check (risk in ('LOW', 'MEDIUM', 'HIGH')),
  affected_record text,
  context jsonb not null default '{}',
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz
);

create index if not exists incidents_workspace_idx on public.incidents (workspace_id, created_at desc);
create index if not exists incidents_open_idx on public.incidents (workspace_id, status);
create index if not exists incidents_business_idx on public.incidents (business_id);

create table if not exists public.recovery_actions (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid not null references public.incidents (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  strategy text not null check (strategy in (
    'retry_with_idempotency', 'wait_and_retry', 'refresh_credentials',
    'resend_payload', 'reconcile_state', 'void_and_recreate', 'manual_review'
  )),
  status text not null default 'planned' check (status in ('planned', 'blocked', 'running', 'succeeded', 'failed')),
  idempotency_key text not null,
  plan jsonb not null default '[]',
  risk text not null check (risk in ('LOW', 'MEDIUM', 'HIGH')),
  result text,
  created_at timestamptz not null default now(),
  executed_at timestamptz
);

create index if not exists recovery_actions_incident_idx on public.recovery_actions (incident_id);

create table if not exists public.approvals (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid not null references public.incidents (id) on delete cascade,
  recovery_action_id uuid not null references public.recovery_actions (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  requested_by text not null,
  decided_by text,
  decision text not null default 'pending' check (decision in ('pending', 'approved', 'rejected')),
  note text not null default '',
  created_at timestamptz not null default now(),
  decided_at timestamptz
);

create index if not exists approvals_incident_idx on public.approvals (incident_id);
create index if not exists approvals_pending_idx on public.approvals (workspace_id, decision);

create table if not exists public.verifications (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid references public.incidents (id) on delete cascade,
  execution_id uuid references public.workflow_executions (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  expected_outcome text not null default '',
  actual_outcome text not null default '',
  checks jsonb not null default '[]',
  status text not null check (status in ('passed', 'failed')),
  verified_at timestamptz not null default now()
);

create index if not exists verifications_workspace_idx on public.verifications (workspace_id, verified_at desc);
create index if not exists verifications_incident_idx on public.verifications (incident_id);

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  actor_id uuid references auth.users (id) on delete set null,
  actor_email text not null default '',
  action text not null,
  resource_type text not null,
  resource_id text not null default '',
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);

create index if not exists audit_logs_workspace_idx on public.audit_logs (workspace_id, created_at desc);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null,
  body text not null default '',
  kind text not null default 'info' check (kind in ('info', 'warning', 'error', 'success')),
  read boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists notifications_user_idx on public.notifications (user_id, read);

/* ------------------------------------------------------------------ */
/* Simulated (test double) systems                                     */
/* ------------------------------------------------------------------ */

create table if not exists public.simulated_systems (
  id uuid primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  name text not null,
  module text not null default 'orders',
  behaviour text not null default 'healthy' check (behaviour in (
    'healthy', 'server_error', 'timeout', 'schema_mismatch', 'duplicate', 'auth_error'
  )),
  latency_ms integer not null default 120 check (latency_ms between 0 and 30000),
  created_at timestamptz not null default now()
);

create index if not exists simulated_systems_business_idx on public.simulated_systems (business_id);

create table if not exists public.simulated_records (
  id uuid primary key default gen_random_uuid(),
  system_id uuid not null,
  business_id uuid not null references public.businesses (id) on delete cascade,
  kind text not null default 'order' check (kind in ('order', 'invoice', 'payment', 'inventory', 'booking', 'customer')),
  reference text not null,
  payload jsonb not null default '{}',
  created_at timestamptz not null default now()
);

create index if not exists simulated_records_reference_idx on public.simulated_records (business_id, reference);

/* ------------------------------------------------------------------ */
/* Row Level Security                                                  */
/* ------------------------------------------------------------------ */

alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.memberships enable row level security;
alter table public.business_templates enable row level security;
alter table public.businesses enable row level security;
alter table public.business_configurations enable row level security;
alter table public.integrations enable row level security;
alter table public.integration_credentials enable row level security;
alter table public.workflows enable row level security;
alter table public.workflow_nodes enable row level security;
alter table public.workflow_executions enable row level security;
alter table public.incidents enable row level security;
alter table public.recovery_actions enable row level security;
alter table public.approvals enable row level security;
alter table public.verifications enable row level security;
alter table public.audit_logs enable row level security;
alter table public.notifications enable row level security;
alter table public.simulated_systems enable row level security;
alter table public.simulated_records enable row level security;

-- Profiles
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
using (
  id = auth.uid()
  or exists (
    select 1 from public.memberships mine
    join public.memberships theirs on theirs.workspace_id = mine.workspace_id
    where mine.user_id = auth.uid() and theirs.user_id = profiles.id
  )
);
drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles for update to authenticated
using (id = auth.uid()) with check (id = auth.uid());

-- Workspaces
drop policy if exists workspaces_select on public.workspaces;
create policy workspaces_select on public.workspaces for select to authenticated
using (public.is_workspace_member(id));
drop policy if exists workspaces_update on public.workspaces;
create policy workspaces_update on public.workspaces for update to authenticated
using (public.is_workspace_admin(id)) with check (public.is_workspace_admin(id));
drop policy if exists workspaces_insert on public.workspaces;
create policy workspaces_insert on public.workspaces for insert to authenticated
with check (owner_id = auth.uid());

-- Memberships
drop policy if exists memberships_select on public.memberships;
create policy memberships_select on public.memberships for select to authenticated
using (public.is_workspace_member(workspace_id));
drop policy if exists memberships_write on public.memberships;
create policy memberships_write on public.memberships for all to authenticated
using (public.is_workspace_admin(workspace_id))
with check (public.is_workspace_admin(workspace_id));

-- Templates
drop policy if exists templates_select on public.business_templates;
create policy templates_select on public.business_templates for select to authenticated using (true);

-- Businesses
drop policy if exists businesses_select on public.businesses;
create policy businesses_select on public.businesses for select to authenticated
using (public.is_workspace_member(workspace_id));
drop policy if exists businesses_write on public.businesses;
create policy businesses_write on public.businesses for all to authenticated
using (public.can_write_workspace(workspace_id))
with check (public.can_write_workspace(workspace_id));

-- Configurations
drop policy if exists configurations_select on public.business_configurations;
create policy configurations_select on public.business_configurations for select to authenticated
using (exists (select 1 from public.businesses b where b.id = business_id and public.is_workspace_member(b.workspace_id)));
drop policy if exists configurations_write on public.business_configurations;
create policy configurations_write on public.business_configurations for all to authenticated
using (exists (select 1 from public.businesses b where b.id = business_id and public.can_write_workspace(b.workspace_id)))
with check (exists (select 1 from public.businesses b where b.id = business_id and public.can_write_workspace(b.workspace_id)));

-- Integrations
drop policy if exists integrations_select on public.integrations;
create policy integrations_select on public.integrations for select to authenticated
using (public.is_workspace_member(workspace_id));
drop policy if exists integrations_write on public.integrations;
create policy integrations_write on public.integrations for all to authenticated
using (public.can_write_workspace(workspace_id))
with check (public.can_write_workspace(workspace_id));

-- Credentials: intentionally no policies. Service role only.

-- Workflows
drop policy if exists workflows_select on public.workflows;
create policy workflows_select on public.workflows for select to authenticated
using (public.is_workspace_member(workspace_id));
drop policy if exists workflows_write on public.workflows;
create policy workflows_write on public.workflows for all to authenticated
using (public.can_write_workspace(workspace_id))
with check (public.can_write_workspace(workspace_id));

-- Nodes (through workflow)
drop policy if exists nodes_select on public.workflow_nodes;
create policy nodes_select on public.workflow_nodes for select to authenticated
using (exists (select 1 from public.workflows w where w.id = workflow_id and public.is_workspace_member(w.workspace_id)));
drop policy if exists nodes_write on public.workflow_nodes;
create policy nodes_write on public.workflow_nodes for all to authenticated
using (exists (select 1 from public.workflows w where w.id = workflow_id and public.can_write_workspace(w.workspace_id)))
with check (exists (select 1 from public.workflows w where w.id = workflow_id and public.can_write_workspace(w.workspace_id)));

-- Executions
drop policy if exists executions_select on public.workflow_executions;
create policy executions_select on public.workflow_executions for select to authenticated
using (public.is_workspace_member(workspace_id));
drop policy if exists executions_write on public.workflow_executions;
create policy executions_write on public.workflow_executions for all to authenticated
using (public.can_write_workspace(workspace_id))
with check (public.can_write_workspace(workspace_id));

-- Incidents
drop policy if exists incidents_select on public.incidents;
create policy incidents_select on public.incidents for select to authenticated
using (public.is_workspace_member(workspace_id));
drop policy if exists incidents_write on public.incidents;
create policy incidents_write on public.incidents for all to authenticated
using (public.can_write_workspace(workspace_id))
with check (public.can_write_workspace(workspace_id));

-- Recovery actions
drop policy if exists recovery_select on public.recovery_actions;
create policy recovery_select on public.recovery_actions for select to authenticated
using (public.is_workspace_member(workspace_id));
drop policy if exists recovery_write on public.recovery_actions;
create policy recovery_write on public.recovery_actions for all to authenticated
using (public.can_write_workspace(workspace_id))
with check (public.can_write_workspace(workspace_id));

-- Approvals
drop policy if exists approvals_select on public.approvals;
create policy approvals_select on public.approvals for select to authenticated
using (public.is_workspace_member(workspace_id));
drop policy if exists approvals_insert on public.approvals;
create policy approvals_insert on public.approvals for insert to authenticated
with check (public.can_write_workspace(workspace_id));
drop policy if exists approvals_update on public.approvals;
create policy approvals_update on public.approvals for update to authenticated
using (public.can_write_workspace(workspace_id))
with check (public.can_write_workspace(workspace_id));

-- Verifications
drop policy if exists verifications_select on public.verifications;
create policy verifications_select on public.verifications for select to authenticated
using (public.is_workspace_member(workspace_id));
drop policy if exists verifications_write on public.verifications;
create policy verifications_write on public.verifications for all to authenticated
using (public.can_write_workspace(workspace_id))
with check (public.can_write_workspace(workspace_id));

-- Audit logs: everyone in the workspace reads, writes must name themselves.
drop policy if exists audit_select on public.audit_logs;
create policy audit_select on public.audit_logs for select to authenticated
using (public.is_workspace_member(workspace_id));
drop policy if exists audit_insert on public.audit_logs;
create policy audit_insert on public.audit_logs for insert to authenticated
with check (public.is_workspace_member(workspace_id) and actor_id = auth.uid());

-- Notifications: own rows only for read state.
drop policy if exists notifications_select on public.notifications;
create policy notifications_select on public.notifications for select to authenticated
using (user_id = auth.uid() and public.is_workspace_member(workspace_id));
drop policy if exists notifications_update on public.notifications;
create policy notifications_update on public.notifications for update to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists notifications_insert on public.notifications;
create policy notifications_insert on public.notifications for insert to authenticated
with check (user_id = auth.uid() and public.is_workspace_member(workspace_id));

-- Simulated systems and records
drop policy if exists sim_systems_select on public.simulated_systems;
create policy sim_systems_select on public.simulated_systems for select to authenticated
using (public.is_workspace_member(workspace_id));
drop policy if exists sim_systems_write on public.simulated_systems;
create policy sim_systems_write on public.simulated_systems for all to authenticated
using (public.can_write_workspace(workspace_id))
with check (public.can_write_workspace(workspace_id));

drop policy if exists sim_records_select on public.simulated_records;
create policy sim_records_select on public.simulated_records for select to authenticated
using (exists (select 1 from public.businesses b where b.id = business_id and public.is_workspace_member(b.workspace_id)));
drop policy if exists sim_records_write on public.simulated_records;
create policy sim_records_write on public.simulated_records for all to authenticated
using (exists (select 1 from public.businesses b where b.id = business_id and public.can_write_workspace(b.workspace_id)))
with check (exists (select 1 from public.businesses b where b.id = business_id and public.can_write_workspace(b.workspace_id)));

/* ------------------------------------------------------------------ */
/* Seed templates                                                      */
/* ------------------------------------------------------------------ */

insert into public.business_templates (slug, name, industry, description, modules, integrations, workflows, objectives)
values
  ('ecommerce', 'E-commerce', 'ecommerce',
   'Online store operations: catalogue, carts, orders, payments and fulfilment across connected systems.',
   array['customers','products','orders','billing','inventory','notifications','settings'],
   '[{"name":"Storefront REST API","kind":"rest","description":"Read orders and push stock updates."},{"name":"Payment provider webhook","kind":"webhook","description":"Receive payment status events."},{"name":"Warehouse system","kind":"rest","description":"Reserve stock and confirm dispatch."}]',
   '[{"name":"Order paid to reserve stock","description":"Reserve inventory when a payment succeeds.","trigger":"webhook"},{"name":"Daily stock sync","description":"Push catalogue stock to the storefront.","trigger":"schedule"}]',
   '["Increase online revenue","Reduce failed orders","Keep stock accurate"]'),
  ('retail', 'Retail', 'retail',
   'Physical retail operations: point of sale, stock, purchasing and store-level reporting.',
   array['customers','products','orders','billing','inventory','notifications','settings'],
   '[{"name":"POS REST API","kind":"rest","description":"Import sales and refunds."},{"name":"Supplier ordering endpoint","kind":"rest","description":"Raise purchase orders."}]',
   '[{"name":"Low stock to supplier order","description":"Create a purchase order when stock drops.","trigger":"event"},{"name":"Close of day reconciliation","description":"Compare POS totals with recorded sales.","trigger":"schedule"}]',
   '["Keep shelves stocked","Reconcile daily sales","Reduce stock-outs"]'),
  ('travel', 'Travel & tourism', 'travel',
   'Bookings, suppliers, itineraries and traveller notifications for travel operators and agencies.',
   array['customers','products','orders','bookings','billing','notifications','settings'],
   '[{"name":"Booking engine REST API","kind":"rest","description":"Create and read bookings."},{"name":"Supplier availability API","kind":"rest","description":"Check supplier capacity."},{"name":"Traveller notification webhook","kind":"webhook","description":"Send itinerary updates."}]',
   '[{"name":"Booking created to supplier confirmation","description":"Book the supplier after a traveller books.","trigger":"webhook"},{"name":"Booking cancelled to notify traveller","description":"Send cancellation details.","trigger":"event"}]',
   '["Confirm every booking","Reduce supplier mismatches","Keep travellers informed"]'),
  ('services', 'Service business', 'services',
   'Client work, appointments, quoting and invoicing for agencies, clinics and professional services.',
   array['customers','products','bookings','billing','notifications','settings'],
   '[{"name":"Calendar API","kind":"rest","description":"Read and create appointments."},{"name":"Accounting system","kind":"rest","description":"Record invoices and payments."}]',
   '[{"name":"Appointment completed to invoice","description":"Create an invoice after the appointment.","trigger":"event"},{"name":"Invoice overdue to reminder","description":"Notify the client about an overdue invoice.","trigger":"schedule"}]',
   '["Bill every completed job","Reduce no-shows","Keep client records accurate"]'),
  ('saas', 'SaaS business', 'saas',
   'Subscriptions, seats, usage billing and lifecycle messaging for software products.',
   array['customers','products','orders','billing','notifications','settings'],
   '[{"name":"Billing REST API","kind":"rest","description":"Create subscriptions and invoices."},{"name":"Billing webhook","kind":"webhook","description":"Receive payment lifecycle events."},{"name":"CRM endpoint","kind":"rest","description":"Sync account records."}]',
   '[{"name":"Subscription paid to grant access","description":"Provision access after payment.","trigger":"webhook"},{"name":"Payment failed to dunning","description":"Start the dunning sequence.","trigger":"event"}]',
   '["Reduce churn","Bill subscriptions correctly","Keep entitlement data in sync"]'),
  ('logistics', 'Logistics', 'logistics',
   'Shipments, carrier integrations, proof of delivery and exception handling.',
   array['customers','orders','inventory','notifications','settings'],
   '[{"name":"Carrier REST API","kind":"rest","description":"Create shipments and read tracking."},{"name":"Carrier status webhook","kind":"webhook","description":"Receive tracking events."},{"name":"Warehouse scanner endpoint","kind":"rest","description":"Sync pick and pack events."}]',
   '[{"name":"Shipment created to carrier booking","description":"Book the carrier and store tracking.","trigger":"event"},{"name":"Delivery exception to notify","description":"Inform the customer about a delay.","trigger":"webhook"}]',
   '["Ship on time","Resolve carrier exceptions","Keep tracking accurate"]'),
  ('education', 'Education', 'education',
   'Enrolments, cohorts, attendance and fee collection for schools and training providers.',
   array['customers','products','bookings','billing','notifications','settings'],
   '[{"name":"Student information system","kind":"rest","description":"Create enrolments and read cohorts."},{"name":"Payment gateway","kind":"rest","description":"Record fee payments."},{"name":"Notification service","kind":"webhook","description":"Send class updates."}]',
   '[{"name":"Enrolment to student record","description":"Create the student record after enrolment.","trigger":"event"},{"name":"Fee received to receipt","description":"Issue a receipt after payment.","trigger":"webhook"}]',
   '["Enrol students without errors","Collect fees on time","Track attendance"]'),
  ('custom', 'Custom business', 'custom',
   'Start from an empty operation and choose modules, integrations and workflows yourself.',
   array['customers','orders','notifications','settings'],
   '[{"name":"Custom REST API","kind":"rest","description":"Connect any REST endpoint."}]',
   '[{"name":"Custom workflow","description":"Start with a blank trigger.","trigger":"manual"}]',
   '["Build a custom operation"]')
on conflict (slug) do update set
  name = excluded.name,
  industry = excluded.industry,
  description = excluded.description,
  modules = excluded.modules,
  integrations = excluded.integrations,
  workflows = excluded.workflows,
  objectives = excluded.objectives;
