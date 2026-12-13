-- AIRE v1.5 Phase 2: Business Creation & Configuration Engine

CREATE TABLE IF NOT EXISTS public.businesses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    industry TEXT NOT NULL,
    business_type TEXT NOT NULL,
    objectives JSONB NOT NULL DEFAULT '[]'::jsonb,
    template_id TEXT,
    configuration JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.businesses ENABLE ROW LEVEL SECURITY;

CREATE POLICY business_workspace_isolation ON public.businesses
    FOR ALL
    USING (
        EXISTS (
            SELECT 1 FROM public.workspace_memberships wm
            WHERE wm.workspace_id = businesses.workspace_id
              AND wm.user_id = auth.uid()
        )
    );
