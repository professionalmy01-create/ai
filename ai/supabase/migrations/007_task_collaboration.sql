-- AIRE v1.5: task comments and checklist items.
-- Apply after migration 006_projects_tasks.sql. Do not apply automatically to production.

create table if not exists public.task_comments (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces(id) on delete cascade,
    task_id uuid not null,
    author_id uuid not null references auth.users(id) on delete restrict,
    body text not null check (char_length(trim(body)) between 1 and 5000),
    created_at timestamptz not null default now(),
    constraint task_comments_task_workspace_fk
        foreign key (task_id, workspace_id)
        references public.tasks(id, workspace_id) on delete cascade
);

create index if not exists task_comments_task_created_idx
    on public.task_comments(task_id, created_at);

create table if not exists public.task_checklist_items (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces(id) on delete cascade,
    task_id uuid not null,
    title text not null check (char_length(trim(title)) between 1 and 240),
    is_completed boolean not null default false,
    position integer not null default 0 check (position >= 0),
    created_by uuid not null references auth.users(id) on delete restrict,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    constraint task_checklist_task_workspace_fk
        foreign key (task_id, workspace_id)
        references public.tasks(id, workspace_id) on delete cascade
);

create index if not exists task_checklist_task_position_idx
    on public.task_checklist_items(task_id, position);

alter table public.task_comments enable row level security;
alter table public.task_checklist_items enable row level security;

drop policy if exists task_comments_workspace_member_access on public.task_comments;
create policy task_comments_workspace_member_access on public.task_comments
    for all to authenticated
    using (exists (
        select 1 from public.workspace_memberships wm
        where wm.workspace_id = task_comments.workspace_id
          and wm.user_id = (select auth.uid())
    ))
    with check (
        author_id = (select auth.uid())
        and exists (
            select 1 from public.workspace_memberships wm
            where wm.workspace_id = task_comments.workspace_id
              and wm.user_id = (select auth.uid())
        )
    );

drop policy if exists task_checklist_workspace_member_access on public.task_checklist_items;
create policy task_checklist_workspace_member_access on public.task_checklist_items
    for all to authenticated
    using (exists (
        select 1 from public.workspace_memberships wm
        where wm.workspace_id = task_checklist_items.workspace_id
          and wm.user_id = (select auth.uid())
    ))
    with check (
        created_by = (select auth.uid())
        and exists (
            select 1 from public.workspace_memberships wm
            where wm.workspace_id = task_checklist_items.workspace_id
              and wm.user_id = (select auth.uid())
        )
    );
