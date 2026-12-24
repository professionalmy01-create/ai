-- AIRE v1.5: tighten task collaboration permissions.
-- Apply after 007_task_collaboration.sql. This is additive and replaces broad
-- workspace-member FOR ALL policies with operation-specific access rules.

drop policy if exists task_comments_workspace_member_access on public.task_comments;
drop policy if exists task_comments_select_member on public.task_comments;
drop policy if exists task_comments_insert_self on public.task_comments;
drop policy if exists task_comments_update_author_or_admin on public.task_comments;
drop policy if exists task_comments_delete_author_or_admin on public.task_comments;

create policy task_comments_select_member on public.task_comments
    for select to authenticated
    using (exists (
        select 1 from public.workspace_memberships wm
        where wm.workspace_id = task_comments.workspace_id
          and wm.user_id = (select auth.uid())
    ));

create policy task_comments_insert_self on public.task_comments
    for insert to authenticated
    with check (
        author_id = (select auth.uid())
        and exists (
            select 1 from public.workspace_memberships wm
            where wm.workspace_id = task_comments.workspace_id
              and wm.user_id = (select auth.uid())
        )
    );

create policy task_comments_update_author_or_admin on public.task_comments
    for update to authenticated
    using (
        author_id = (select auth.uid())
        or exists (
            select 1 from public.workspace_memberships wm
            where wm.workspace_id = task_comments.workspace_id
              and wm.user_id = (select auth.uid())
              and wm.role in ('owner', 'admin')
        )
    )
    with check (
        author_id = (select auth.uid())
        or exists (
            select 1 from public.workspace_memberships wm
            where wm.workspace_id = task_comments.workspace_id
              and wm.user_id = (select auth.uid())
              and wm.role in ('owner', 'admin')
        )
    );

create policy task_comments_delete_author_or_admin on public.task_comments
    for delete to authenticated
    using (
        author_id = (select auth.uid())
        or exists (
            select 1 from public.workspace_memberships wm
            where wm.workspace_id = task_comments.workspace_id
              and wm.user_id = (select auth.uid())
              and wm.role in ('owner', 'admin')
        )
    );

drop policy if exists task_checklist_workspace_member_access on public.task_checklist_items;
drop policy if exists task_checklist_select_member on public.task_checklist_items;
drop policy if exists task_checklist_insert_self on public.task_checklist_items;
drop policy if exists task_checklist_update_creator_or_admin on public.task_checklist_items;
drop policy if exists task_checklist_delete_creator_or_admin on public.task_checklist_items;

create policy task_checklist_select_member on public.task_checklist_items
    for select to authenticated
    using (exists (
        select 1 from public.workspace_memberships wm
        where wm.workspace_id = task_checklist_items.workspace_id
          and wm.user_id = (select auth.uid())
    ));

create policy task_checklist_insert_self on public.task_checklist_items
    for insert to authenticated
    with check (
        created_by = (select auth.uid())
        and exists (
            select 1 from public.workspace_memberships wm
            where wm.workspace_id = task_checklist_items.workspace_id
              and wm.user_id = (select auth.uid())
        )
    );

create policy task_checklist_update_creator_or_admin on public.task_checklist_items
    for update to authenticated
    using (
        created_by = (select auth.uid())
        or exists (
            select 1 from public.workspace_memberships wm
            where wm.workspace_id = task_checklist_items.workspace_id
              and wm.user_id = (select auth.uid())
              and wm.role in ('owner', 'admin')
        )
    )
    with check (
        created_by = (select auth.uid())
        or exists (
            select 1 from public.workspace_memberships wm
            where wm.workspace_id = task_checklist_items.workspace_id
              and wm.user_id = (select auth.uid())
              and wm.role in ('owner', 'admin')
        )
    );

create policy task_checklist_delete_creator_or_admin on public.task_checklist_items
    for delete to authenticated
    using (
        created_by = (select auth.uid())
        or exists (
            select 1 from public.workspace_memberships wm
            where wm.workspace_id = task_checklist_items.workspace_id
              and wm.user_id = (select auth.uid())
              and wm.role in ('owner', 'admin')
        )
    );
