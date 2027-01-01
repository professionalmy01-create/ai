-- AIRE v1.5: enforce workspace-consistent task/project references.
-- Apply after 009_workspace_relational_integrity.sql.
-- Preflight first so existing mismatched rows are reported instead of silently rewritten.

DO $$
DECLARE
    mismatch_count bigint;
BEGIN
    SELECT count(*) INTO mismatch_count
    FROM public.tasks t
    JOIN public.projects p ON p.id = t.project_id
    WHERE t.workspace_id <> p.workspace_id;

    IF mismatch_count > 0 THEN
        RAISE EXCEPTION 'Migration 010 blocked: % tasks reference projects in another workspace.', mismatch_count;
    END IF;
END;
$$;

-- Composite unique key provides a valid target for the workspace-scoped foreign key.
ALTER TABLE public.projects
    ADD CONSTRAINT projects_id_workspace_id_key UNIQUE (id, workspace_id);

-- Replace the single-column project reference with a composite reference that binds both IDs.
ALTER TABLE public.tasks
    DROP CONSTRAINT IF EXISTS tasks_project_id_fkey,
    ADD CONSTRAINT tasks_project_workspace_fkey
        FOREIGN KEY (project_id, workspace_id)
        REFERENCES public.projects (id, workspace_id)
        ON DELETE CASCADE;
