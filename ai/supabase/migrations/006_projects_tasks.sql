-- AIRE v1.5: durable workspace projects and tasks.
-- Apply only after reviewing the target project's current migration state.

create table if not exists public.projects (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces(id) on delete cascade,
    name text not null check (char_length(trim(name)) between 1 and 160),
    description text not null default '',
    status text not null default 'active' check (status in ('active','completed','archived')),
    created_by uuid not null references auth.users(id) on delete restrict,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists projects_workspace_created_idx
    on public.projects(workspace_id, created_at desc);

create table if not exists public.tasks (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces(id) on delete cascade,
    project_id uuid not null references public.projects(id) on delete cascade,
    title text not null check (char_length(trim(title)) between 1 and 200),
    description text not null default '',
    status text not null default 'todo' check (status in ('todo','in_progress','done')),
    priority text not null default 'medium' check (priority in ('low','medium','high','urgent')),
    assignee_id uuid references auth.users(id) on delete set null,
    due_date date,
    created_by uuid not null references auth.users(id) on delete restrict,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    constraint tasks_project_workspace_match unique (id, workspace_id)
);

create index if not exists tasks_workspace_status_idx on public.tasks(workspace_id, status);
create index if not exists tasks_project_created_idx on public.tasks(project_id, created_at desc);

alter table public.projects enable row level security;
alter table public.tasks enable row level security;

drop policy if exists projects_workspace_member_access on public.projects;
create policy projects_workspace_member_access on public.projects
    for all to authenticated
    using (exists (
        select 1 from public.workspace_memberships wm
        where wm.workspace_id = projects.workspace_id and wm.user_id = (select auth.uid())
    ))
    with check (exists (
        select 1 from public.workspace_memberships wm
        where wm.workspace_id = projects.workspace_id and wm.user_id = (select auth.uid())
    ));

drop policy if exists tasks_workspace_member_access on public.tasks;
create policy tasks_workspace_member_access on public.tasks
    for all to authenticated
    using (exists (
        select 1 from public.workspace_memberships wm
        where wm.workspace_id = tasks.workspace_id and wm.user_id = (select auth.uid())
    ))
    with check (
        exists (
            select 1 from public.workspace_memberships wm
            where wm.workspace_id = tasks.workspace_id and wm.user_id = (select auth.uid())
        )
        and exists (
            select 1 from public.projects p
            where p.id = tasks.project_id and p.workspace_id = tasks.workspace_id
        )
        and (
            tasks.assignee_id is null or exists (
                select 1 from public.workspace_memberships assignee
                where assignee.workspace_id = tasks.workspace_id
                  and assignee.user_id = tasks.assignee_id
            )
        )
    );
