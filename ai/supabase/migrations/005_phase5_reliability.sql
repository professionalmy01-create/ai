-- AIRE v1.5 Phase 5: Reliability & Recovery Engine

CREATE TABLE IF NOT EXISTS public.incidents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
    integration_id UUID NOT NULL REFERENCES public.integrations(id) ON DELETE CASCADE,
    incident_type TEXT NOT NULL,
    error_detail TEXT NOT NULL,
    diagnosis TEXT NOT NULL,
    risk_level TEXT NOT NULL CHECK (risk_level IN ('LOW', 'MEDIUM', 'HIGH')),
    recommended_action TEXT NOT NULL,
    status TEXT NOT NULL,
    outcome_verified BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.incidents ENABLE ROW LEVEL SECURITY;

CREATE POLICY incident_workspace_isolation ON public.incidents
    FOR ALL
    USING (
        EXISTS (
            SELECT 1 FROM public.workspace_memberships wm
            WHERE wm.workspace_id = incidents.workspace_id
              AND wm.user_id = auth.uid()
        )
    );
