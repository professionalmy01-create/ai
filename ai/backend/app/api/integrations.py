from datetime import datetime, timezone
import time
import uuid
from typing import List

from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.api.deps import _LOCAL_INTEGRATIONS, _LOCAL_INTEGRATION_HISTORY, get_current_user
from app.core.database import require_business_in_workspace, require_workspace_membership
from app.models.auth import UserProfile
from app.models.integration import (
    ConnectionTestResponse,
    IntegrationCreateRequest,
    IntegrationResponse,
)

router = APIRouter()


def _to_public_response(record: dict) -> IntegrationResponse:
    """Return integration metadata only; credentials are never stored in this demo registry."""
    return IntegrationResponse(
        id=record["id"],
        workspace_id=record["workspace_id"],
        business_id=record["business_id"],
        name=record["name"],
        integration_type=record["integration_type"],
        base_url=record["base_url"],
        endpoints=record["endpoints"],
        auth_type=record["auth_type"],
        has_credentials=False,
        data_mappings=record["data_mappings"],
        health_status=record["health_status"],
        last_error=record.get("last_error"),
        is_demo=record["is_demo"],
        created_at=record["created_at"],
    )


@router.get("", response_model=List[IntegrationResponse])
def list_integrations(
    workspace_id: str = Query(...),
    current_user: UserProfile = Depends(get_current_user),
):
    require_workspace_membership(workspace_id, current_user.id)
    return [
        _to_public_response(record)
        for record in _LOCAL_INTEGRATIONS.values()
        if record["workspace_id"] == workspace_id
    ]


@router.post("", response_model=IntegrationResponse, status_code=status.HTTP_201_CREATED)
def register_integration(
    payload: IntegrationCreateRequest,
    current_user: UserProfile = Depends(get_current_user),
):
    require_workspace_membership(payload.workspace_id, current_user.id)
    require_business_in_workspace(payload.business_id, payload.workspace_id)

    if payload.auth_config.secret_value:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Credential storage is disabled until server-side encryption and key management are implemented.",
        )

    integration_id = str(uuid.uuid4())
    record = {
        "id": integration_id,
        "workspace_id": payload.workspace_id,
        "business_id": payload.business_id,
        "name": payload.name,
        "integration_type": payload.integration_type,
        "base_url": payload.base_url,
        "endpoints": payload.endpoints,
        "auth_type": payload.auth_config.auth_type,
        "data_mappings": [mapping.model_dump() for mapping in payload.data_mappings],
        "health_status": "untested",
        "last_error": None,
        "is_demo": payload.is_demo,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    _LOCAL_INTEGRATIONS[integration_id] = record
    return _to_public_response(record)


@router.post("/{integration_id}/test", response_model=ConnectionTestResponse)
def test_integration_connection(
    integration_id: str,
    current_user: UserProfile = Depends(get_current_user),
):
    record = _LOCAL_INTEGRATIONS.get(integration_id)
    if not record:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Integration not found.")

    require_workspace_membership(record["workspace_id"], current_user.id)
    tested_at = datetime.now(timezone.utc).isoformat()

    if record["is_demo"]:
        start = time.perf_counter()
        latency_ms = int((time.perf_counter() - start) * 1000) + 1
        record["health_status"] = "healthy"
        record["last_error"] = None
        result = ConnectionTestResponse(
            integration_id=integration_id,
            success=True,
            status_code=200,
            latency_ms=latency_ms,
            message="Demo environment check passed. No external service was contacted.",
            is_demo=True,
            tested_at=tested_at,
        )
    else:
        # External requests are intentionally disabled: this avoids SSRF and
        # respects the repository's no-external-API boundary.
        result = ConnectionTestResponse(
            integration_id=integration_id,
            success=False,
            status_code=None,
            latency_ms=0,
            message="Live connection tests are disabled. No external request was made.",
            is_demo=False,
            tested_at=tested_at,
        )

    _LOCAL_INTEGRATION_HISTORY.append(result.model_dump())
    return result


@router.get("/{integration_id}/history")
def get_integration_history(
    integration_id: str,
    current_user: UserProfile = Depends(get_current_user),
):
    record = _LOCAL_INTEGRATIONS.get(integration_id)
    if not record:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Integration not found.")
    require_workspace_membership(record["workspace_id"], current_user.id)
    return [item for item in _LOCAL_INTEGRATION_HISTORY if item["integration_id"] == integration_id]
