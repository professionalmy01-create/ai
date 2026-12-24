-- AIRE v1.5: enforce workspace-consistent relational references.
-- Preflight first so existing mismatched rows are reported instead of silently rewritten.
DO $$
DECLARE
    mismatch_count bigint;
BEGIN
    SELECT count(*) INTO mismatch_count
    FROM public.integrations i
    JOIN public.businesses b ON b.id = i.business_id
    WHERE i.workspace_id <> b.workspace_id;
    IF mismatch_count > 0 THEN
        RAISE EXCEPTION 'Migration 009 blocked: % integrations reference businesses in another workspace.', mismatch_count;
    END IF;

    SELECT count(*) INTO mismatch_count
    FROM public.workflows w
    JOIN public.businesses b ON b.id = w.business_id
    WHERE w.workspace_id <> b.workspace_id;
    IF mismatch_count > 0 THEN
        RAISE EXCEPTION 'Migration 009 blocked: % workflows reference businesses in another workspace.', mismatch_count;
    END IF;

    SELECT count(*) INTO mismatch_count
    FROM public.workflow_execution_logs l
    JOIN public.workflows w ON w.id = l.workflow_id
    WHERE l.workspace_id <> w.workspace_id;
    IF mismatch_count > 0 THEN
        RAISE EXCEPTION 'Migration 009 blocked: % workflow logs reference workflows in another workspace.', mismatch_count;
    END IF;

    SELECT count(*) INTO mismatch_count
    FROM public.incidents inc
    JOIN public.integrations i ON i.id = inc.integration_id
    WHERE inc.workspace_id <> i.workspace_id;
    IF mismatch_count > 0 THEN
        RAISE EXCEPTION 'Migration 009 blocked: % incidents reference integrations in another workspace.', mismatch_count;
    END IF;
END;
$$;

-- Composite unique keys provide valid targets for workspace-scoped foreign keys.
ALTER TABLE public.businesses
    ADD CONSTRAINT businesses_id_workspace_id_key UNIQUE (id, workspace_id);
ALTER TABLE public.integrations
    ADD CONSTRAINT integrations_id_workspace_id_key UNIQUE (id, workspace_id);
ALTER TABLE public.workflows
    ADD CONSTRAINT workflows_id_workspace_id_key UNIQUE (id, workspace_id);

-- Replace single-column references with composite references that bind both IDs.
ALTER TABLE public.integrations
    DROP CONSTRAINT IF EXISTS integrations_business_id_fkey,
    ADD CONSTRAINT integrations_business_workspace_fkey
        FOREIGN KEY (business_id, workspace_id)
        REFERENCES public.businesses (id, workspace_id)
        ON DELETE CASCADE;

ALTER TABLE public.workflows
    DROP CONSTRAINT IF EXISTS workflows_business_id_fkey,
    ADD CONSTRAINT workflows_business_workspace_fkey
        FOREIGN KEY (business_id, workspace_id)
        REFERENCES public.businesses (id, workspace_id)
        ON DELETE CASCADE;

ALTER TABLE public.workflow_execution_logs
    DROP CONSTRAINT IF EXISTS workflow_execution_logs_workflow_id_fkey,
    ADD CONSTRAINT workflow_logs_workflow_workspace_fkey
        FOREIGN KEY (workflow_id, workspace_id)
        REFERENCES public.workflows (id, workspace_id)
        ON DELETE CASCADE;

ALTER TABLE public.incidents
    DROP CONSTRAINT IF EXISTS incidents_integration_id_fkey,
    ADD CONSTRAINT incidents_integration_workspace_fkey
        FOREIGN KEY (integration_id, workspace_id)
        REFERENCES public.integrations (id, workspace_id)
        ON DELETE CASCADE;
