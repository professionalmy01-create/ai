/* AIRE 0004 — API role privileges and workspace bootstrap fix
 *
 * New Supabase projects do not grant table access to the API roles by
 * default. Row level security only filters rows after a role has a table
 * privilege. Grant the four data privileges to signed-in users and to the
 * server role that Edge Functions use. Keep anon without table access.
 *
 * Also fix public.bootstrap_workspace: its local variable `email` collided
 * with the `email` column in the ON CONFLICT clause, so the first sign-in
 * failed with "column reference email is ambiguous".
 */

grant usage on schema public to authenticated, service_role;

grant select, insert, update, delete on all tables in schema public to authenticated, service_role;
grant usage, select on all sequences in schema public to authenticated, service_role;

alter default privileges in schema public
  grant select, insert, update, delete on tables to authenticated, service_role;
alter default privileges in schema public
  grant usage, select on sequences to authenticated, service_role;

create or replace function public.bootstrap_workspace(workspace_name text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  existing uuid;
  created uuid;
  v_email text;
  base_slug text;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  select m.workspace_id into existing
  from public.memberships m
  where m.user_id = v_uid
  order by m.created_at asc
  limit 1;

  if existing is not null then
    return existing;
  end if;

  select coalesce(p.email, split_part(v_uid::text, '-', 1)) into v_email
  from public.profiles p where p.id = v_uid;

  base_slug := lower(regexp_replace(split_part(coalesce(v_email, 'workspace'), '@', 1), '[^a-z0-9]+', '-', 'g'));

  insert into public.workspaces (name, slug, owner_id)
  values (coalesce(nullif(trim(workspace_name), ''), 'My workspace'), base_slug || '-' || substr(v_uid::text, 1, 6), v_uid)
  returning id into created;

  insert into public.memberships (workspace_id, user_id, email, role)
  values (created, v_uid, coalesce(v_email, ''), 'owner')
  on conflict (workspace_id, email) do update set user_id = v_uid, role = 'owner';

  return created;
end;
$$;

revoke all on function public.bootstrap_workspace(text) from public;
grant execute on function public.bootstrap_workspace(text) to authenticated;
