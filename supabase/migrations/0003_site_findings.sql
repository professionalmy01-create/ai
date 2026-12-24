/* AIRE 0003 — website review findings */

create table if not exists public.site_findings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  integration_id uuid references public.integrations (id) on delete set null,
  url text not null default '',
  title text not null,
  detail text not null default '',
  severity text not null default 'medium' check (severity in ('low', 'medium', 'high', 'critical')),
  status text not null default 'open' check (status in ('open', 'fixed', 'ignored')),
  -- 'manual' when a person wrote it, 'scan' when the page reader found it.
  source text not null default 'manual' check (source in ('manual', 'scan')),
  -- Stable check id from the reader, so a re-scan updates instead of duplicates.
  scan_key text,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  fixed_at timestamptz
);

create index if not exists site_findings_workspace_idx on public.site_findings (workspace_id);
create index if not exists site_findings_business_idx on public.site_findings (business_id, status);
create index if not exists site_findings_scan_idx on public.site_findings (integration_id, scan_key);

alter table public.site_findings enable row level security;

drop policy if exists site_findings_select on public.site_findings;
create policy site_findings_select on public.site_findings for select to authenticated
using (public.is_workspace_member(workspace_id));

drop policy if exists site_findings_write on public.site_findings;
create policy site_findings_write on public.site_findings for all to authenticated
using (public.can_write_workspace(workspace_id))
with check (public.can_write_workspace(workspace_id));
