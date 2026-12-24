from datetime import datetime, timezone
import uuid
from typing import List, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.api.deps import _LOCAL_INCIDENTS, _LOCAL_INTEGRATIONS, get_current_user
from app.core.database import require_workspace_membership
from app.models.auth import UserProfile
from app.models.reliability import (
    IncidentReportRequest,
    IncidentResponse,
    IncidentType,
    RecoveryActionRequest,
    RiskLevel,
)

router = APIRouter()


def _diagnose_deterministically(incident_type: IncidentType) -> Tuple[str, RiskLevel, str]:
    """Deterministic diagnosis, risk classification, and recovery plan (Zero-AI)."""
    rules = {
        "timeout": (
            "Upstream endpoint exceeded configured response timeout.",
            "LOW",
            "controlled_retry_with_backoff",
        ),
        "api_failure": (
            "Upstream API returned an error response or connection failure.",
            "MEDIUM",
            "human_approved_retry",
        ),
        "schema_mismatch": (
            "Payload schema does not match target integration data mapping.",
            "MEDIUM",
            "review_mapping_and_replay",
        ),
        "duplicate_transaction": (
            "Potential duplicate transaction detected; automatic retry blocked to prevent double-charging.",
            "HIGH",
            "explicit_authorization_and_rollback_check",
        ),
    }
    return rules[incident_type]


@router.get("/incidents", response_model=List[IncidentResponse])
def list_incidents(
    workspace_id: str = Query(...),
    current_user: UserProfile = Depends(get_current_user),
):
    require_workspace_membership(workspace_id, current_user.id)
    return [
        IncidentResponse(**inc)
        for inc in _LOCAL_INCIDENTS.values()
        if inc["workspace_id"] == workspace_id
    ]


@router.post("/incidents", response_model=IncidentResponse, status_code=status.HTTP_201_CREATED)
def report_incident(
    payload: IncidentReportRequest,
    current_user: UserProfile = Depends(get_current_user),
):
    require_workspace_membership(payload.workspace_id, current_user.id)

    integration = _LOCAL_INTEGRATIONS.get(payload.integration_id)
    if not integration or integration["workspace_id"] != payload.workspace_id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Integration not found in this workspace.",
        )

    diagnosis, risk_level, recommended_action = _diagnose_deterministically(payload.incident_type)

    inc_id = str(uuid.uuid4())
    record = {
        "id": inc_id,
        "workspace_id": payload.workspace_id,
        "integration_id": payload.integration_id,
        "incident_type": payload.incident_type,
        "error_detail": payload.error_detail,
        "diagnosis": diagnosis,
        "risk_level": risk_level,
        "recommended_action": recommended_action,
        "status": "open" if risk_level == "LOW" else "awaiting_approval",
        "outcome_verified": False,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    _LOCAL_INCIDENTS[inc_id] = record
    return IncidentResponse(**record)


@router.post("/incidents/{incident_id}/recover", response_model=IncidentResponse)
def execute_recovery(
    incident_id: str,
    body: RecoveryActionRequest,
    current_user: UserProfile = Depends(get_current_user),
):
    record = _LOCAL_INCIDENTS.get(incident_id)
    if not record:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Incident not found.")
    require_workspace_membership(record["workspace_id"], current_user.id)

    # Approval is not execution, and a caller-provided expected outcome is not
    # independent evidence. Until a real, allowlisted recovery adapter and
    # verification step exist, fail closed and leave the incident unchanged.
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail=(
            "Recovery execution is not configured. The incident remains unchanged; "
            "approval or a caller-supplied expected outcome cannot mark it resolved."
        ),
    )
