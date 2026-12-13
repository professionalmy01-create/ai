from datetime import datetime, timezone
import uuid
from typing import List
from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.api.deps import _LOCAL_BUSINESSES, _LOCAL_MEMBERSHIPS, get_current_user
from app.core.templates import get_template
from app.models.auth import UserProfile
from app.models.business import (
    BusinessConfiguration,
    BusinessCreateRequest,
    BusinessResponse,
    BusinessUpdateConfigRequest,
)

router = APIRouter()


def _require_workspace_membership(workspace_id: str, user_id: str) -> None:
    is_member = any(
        m["workspace_id"] == workspace_id and m["user_id"] == user_id
        for m in _LOCAL_MEMBERSHIPS
    )
    if not is_member:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied: you are not a member of this workspace.",
        )


@router.get("", response_model=List[BusinessResponse])
def list_businesses(
    workspace_id: str = Query(..., description="Workspace ID to filter businesses"),
    current_user: UserProfile = Depends(get_current_user),
):
    _require_workspace_membership(workspace_id, current_user.id)
    return [
        BusinessResponse(**b)
        for b in _LOCAL_BUSINESSES.values()
        if b["workspace_id"] == workspace_id
    ]


@router.post("", response_model=BusinessResponse, status_code=status.HTTP_201_CREATED)
def create_business(
    payload: BusinessCreateRequest,
    current_user: UserProfile = Depends(get_current_user),
):
    _require_workspace_membership(payload.workspace_id, current_user.id)

    config = payload.configuration
    objectives = list(payload.objectives)

    if payload.template_id:
        tpl = get_template(payload.template_id)
        if not tpl:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Template '{payload.template_id}' not found.",
            )
        if config is None:
            config = BusinessConfiguration(
                departments=list(tpl.suggested_departments),
                modules=tpl.suggested_modules.model_copy(),
                custom_settings=dict(tpl.operational_settings),
            )
        if not objectives:
            objectives = list(tpl.suggested_objectives)

    if config is None:
        config = BusinessConfiguration()

    business_id = str(uuid.uuid4())
    created_at = datetime.now(timezone.utc).isoformat()
    record = {
        "id": business_id,
        "workspace_id": payload.workspace_id,
        "name": payload.name,
        "description": payload.description,
        "industry": payload.industry,
        "business_type": payload.business_type,
        "objectives": objectives,
        "template_id": payload.template_id,
        "configuration": config.model_dump(),
        "created_at": created_at,
    }
    _LOCAL_BUSINESSES[business_id] = record
    return BusinessResponse(**record)


@router.put("/{business_id}/configuration", response_model=BusinessResponse)
def update_business_configuration(
    business_id: str,
    payload: BusinessUpdateConfigRequest,
    current_user: UserProfile = Depends(get_current_user),
):
    record = _LOCAL_BUSINESSES.get(business_id)
    if not record:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Business not found.")

    _require_workspace_membership(record["workspace_id"], current_user.id)
    record["configuration"] = payload.configuration.model_dump()
    return BusinessResponse(**record)
