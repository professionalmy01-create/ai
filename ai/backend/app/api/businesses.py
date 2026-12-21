from typing import List

from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.api.deps import get_current_user
from app.core.database import get_supabase_admin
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
    db = get_supabase_admin()
    try:
        membership = (
            db.table("workspace_memberships")
            .select("workspace_id")
            .eq("workspace_id", workspace_id)
            .eq("user_id", user_id)
            .limit(1)
            .execute()
            .data
        )
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not verify workspace membership.") from exc
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied: you are not a member of this workspace.")


def _to_response(row: dict) -> BusinessResponse:
    return BusinessResponse(**row)


@router.get("", response_model=List[BusinessResponse])
def list_businesses(
    workspace_id: str = Query(..., description="Workspace ID to filter businesses"),
    current_user: UserProfile = Depends(get_current_user),
):
    _require_workspace_membership(workspace_id, current_user.id)
    try:
        rows = (
            get_supabase_admin().table("businesses")
            .select("*")
            .eq("workspace_id", workspace_id)
            .order("created_at", desc=True)
            .execute()
            .data or []
        )
        return [_to_response(row) for row in rows]
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not load businesses from the database.") from exc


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
            raise HTTPException(status_code=404, detail=f"Template '{payload.template_id}' not found.")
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

    record = {
        "workspace_id": payload.workspace_id,
        "name": payload.name,
        "description": payload.description,
        "industry": payload.industry,
        "business_type": payload.business_type,
        "objectives": objectives,
        "template_id": payload.template_id,
        "configuration": config.model_dump(mode="json"),
    }
    try:
        rows = get_supabase_admin().table("businesses").insert(record).execute().data or []
        if not rows:
            raise RuntimeError("Business insert returned no record")
        return _to_response(rows[0])
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not create business in the database.") from exc


@router.put("/{business_id}/configuration", response_model=BusinessResponse)
def update_business_configuration(
    business_id: str,
    payload: BusinessUpdateConfigRequest,
    current_user: UserProfile = Depends(get_current_user),
):
    db = get_supabase_admin()
    try:
        rows = db.table("businesses").select("*").eq("id", business_id).limit(1).execute().data or []
        if not rows:
            raise HTTPException(status_code=404, detail="Business not found.")
        _require_workspace_membership(rows[0]["workspace_id"], current_user.id)
        updated = (
            db.table("businesses")
            .update({"configuration": payload.configuration.model_dump(mode="json")})
            .eq("id", business_id)
            .execute()
            .data or []
        )
        if not updated:
            raise HTTPException(status_code=404, detail="Business not found.")
        return _to_response(updated[0])
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not update business configuration.") from exc
