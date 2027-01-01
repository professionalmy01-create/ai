"""Shared constants for the PostgreSQL integrity regression tests."""

OLD_FKS = (
    "integrations_business_id_fkey",
    "workflows_business_id_fkey",
    "workflow_execution_logs_workflow_id_fkey",
    "incidents_integration_id_fkey",
)
NEW_FKS = {
    "integrations_business_workspace_fkey": (
        "integrations", "FOREIGN KEY (business_id, workspace_id) REFERENCES businesses(id, workspace_id)"),
    "workflows_business_workspace_fkey": (
        "workflows", "FOREIGN KEY (business_id, workspace_id) REFERENCES businesses(id, workspace_id)"),
    "workflow_logs_workflow_workspace_fkey": (
        "workflow_execution_logs", "FOREIGN KEY (workflow_id, workspace_id) REFERENCES workflows(id, workspace_id)"),
    "incidents_integration_workspace_fkey": (
        "incidents", "FOREIGN KEY (integration_id, workspace_id) REFERENCES integrations(id, workspace_id)"),
}
# key: (insert SQL, parent key in seed, new constraint name)
CROSS_INSERTS = {
    "integrations": (
        "insert into public.integrations (workspace_id, business_id, name, integration_type, base_url) "
        "values (%s, %s, 'Cross', 'api', 'https://example.com')",
        "biz_b", "integrations_business_workspace_fkey"),
    "workflows": (
        "insert into public.workflows (workspace_id, business_id, name, trigger_type) "
        "values (%s, %s, 'Cross', 'manual')",
        "biz_b", "workflows_business_workspace_fkey"),
    "workflow_logs": (
        "insert into public.workflow_execution_logs (workspace_id, workflow_id, status) "
        "values (%s, %s, 'succeeded')",
        "wf_b", "workflow_logs_workflow_workspace_fkey"),
    "incidents": (
        "insert into public.incidents (workspace_id, integration_id, incident_type, error_detail, diagnosis, "
        "risk_level, recommended_action, status) values (%s, %s, 'api_failure', 'Detail', 'Diagnosis', 'LOW', 'Retry', 'open')",
        "int_b", "incidents_integration_workspace_fkey"),
}
PREFLIGHT_MESSAGES = {
    "integrations": "Migration 009 blocked: 1 integrations reference businesses in another workspace.",
    "workflows": "Migration 009 blocked: 1 workflows reference businesses in another workspace.",
    "workflow_logs": "Migration 009 blocked: 1 workflow logs reference workflows in another workspace.",
    "incidents": "Migration 009 blocked: 1 incidents reference integrations in another workspace.",
}
# table key, constraint, prerequisite delete SQL, prerequisite row key, move SQL, moving row key
MOVE_CASES = (
    ("integrations", "integrations_business_workspace_fkey",
     "delete from public.incidents where id = %s", "inc_a",
     "update public.integrations set workspace_id = %s where id = %s", "int_a"),
    ("workflows", "workflows_business_workspace_fkey",
     "delete from public.workflow_execution_logs where id = %s", "log_a",
     "update public.workflows set workspace_id = %s where id = %s", "wf_a"),
    ("workflow_logs", "workflow_logs_workflow_workspace_fkey", None, None,
     "update public.workflow_execution_logs set workspace_id = %s where id = %s", "log_a"),
    ("incidents", "incidents_integration_workspace_fkey", None, None,
     "update public.incidents set workspace_id = %s where id = %s", "inc_a"),
)
COLLAB_TABLES = (
    ("task_comments", "comments", "body"),
    ("task_checklist_items", "checklist", "title"),
)
TASK_OLD_FK = "tasks_project_id_fkey"
TASK_NEW_FK = "tasks_project_workspace_fkey"
TASK_NEW_FK_DEFINITION = (
    "FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id)"
)
TASK_PREFLIGHT_MESSAGE = (
    "Migration 010 blocked: 1 tasks reference projects in another workspace."
)
