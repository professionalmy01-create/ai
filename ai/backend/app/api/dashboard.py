from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.api.deps import (
    _LOCAL_BUSINESSES,
    _LOCAL_INCIDENTS,
    _LOCAL_INTEGRATIONS,
    _LOCAL_MEMBERSHIPS,
    _LOCAL_WORKFLOWS,
    _LOCAL_WORKFLOW_LOGS,
    get_current_user,
)
from app.models.auth import UserProfile

router = APIRouter()


@router.get("/summary")
def get_dashboard_summary(
    workspace_id: str = Query(...),
    current_user: UserProfile = Depends(get_current_user),
):
    """Return real, non-fabricated operational metrics for a workspace."""
    is_member = any(
        m["workspace_id"] == workspace_id and m["user_id"] == current_user.id
        for m in _LOCAL_MEMBERSHIPS
    )
    if not is_member:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied: you are not a member of this workspace.",
        )

    businesses = [b for b in _LOCAL_BUSINESSES.values() if b["workspace_id"] == workspace_id]
    integrations = [i for i in _LOCAL_INTEGRATIONS.values() if i["workspace_id"] == workspace_id]
    workflows = [w for w in _LOCAL_WORKFLOWS.values() if w["workspace_id"] == workspace_id]
    logs = [l for l in _LOCAL_WORKFLOW_LOGS if l["workspace_id"] == workspace_id]
    incidents = [inc for inc in _LOCAL_INCIDENTS.values() if inc["workspace_id"] == workspace_id]

    return {
        "workspace_id": workspace_id,
        "businesses_count": len(businesses),
        "integrations": {
            "total": len(integrations),
            "healthy": sum(1 for i in integrations if i["health_status"] == "healthy"),
            "degraded": sum(1 for i in integrations if i["health_status"] == "degraded"),
            "failing": sum(1 for i in integrations if i["health_status"] == "failing"),
            "untested": sum(1 for i in integrations if i["health_status"] == "untested"),
        },
        "workflows": {
            "total": len(workflows),
            "active": sum(1 for w in workflows if w["is_active"]),
            "executions_total": len(logs),
            "executions_succeeded": sum(1 for l in logs if l["status"] == "succeeded"),
            "executions_skipped": sum(1 for l in logs if l["status"] == "skipped"),
            "executions_failed": sum(1 for l in logs if l["status"] == "failed"),
        },
        "reliability": {
            "incidents_total": len(incidents),
            "open_or_awaiting": sum(1 for inc in incidents if inc["status"] in ("open", "awaiting_approval")),
            "resolved": sum(1 for inc in incidents if inc["status"] == "resolved"),
            "outcomes_verified": sum(1 for inc in incidents if inc["outcome_verified"]),
        },
    }
