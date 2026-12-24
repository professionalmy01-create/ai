-- Webhook duplicate protection. The table is service-role only.
create table if not exists public.webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  integration_id uuid not null references public.integrations (id) on delete cascade,
  delivery_id text not null,
  received_at timestamptz not null default now(),
  unique (integration_id, delivery_id)
);

alter table public.webhook_deliveries enable row level security;
create index if not exists webhook_deliveries_integration_idx on public.webhook_deliveries (integration_id, received_at desc);
