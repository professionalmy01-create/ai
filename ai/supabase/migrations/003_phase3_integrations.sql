-- AIRE v1.5 Phase 3: Integration Management Engine

CREATE TABLE IF NOT EXISTS public.integrations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
    business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    integration_type TEXT NOT NULL,
    base_url TEXT NOT NULL,
    endpoints JSONB NOT NULL DEFAULT '[]'::jsonb,
    auth_type TEXT NOT NULL DEFAULT 'none',
    encrypted_secret TEXT,
    data_mappings JSONB NOT NULL DEFAULT '[]'::jsonb,
    health_status TEXT NOT NULL DEFAULT 'untested',
    last_error TEXT,
    is_demo BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.integrations ENABLE ROW LEVEL SECURITY;

CREATE POLICY integration_workspace_isolation ON public.integrations
    FOR ALL
    USING (
        EXISTS (
            SELECT 1 FROM public.workspace_memberships wm
            WHERE wm.workspace_id = integrations.workspace_id
              AND wm.user_id = auth.uid()
        )
    );
