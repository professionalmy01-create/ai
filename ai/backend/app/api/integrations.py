from datetime import datetime, timezone
import time
import uuid
from typing import List
import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.api.deps import (
    _LOCAL_INTEGRATIONS,
    _LOCAL_INTEGRATION_HISTORY,
    _LOCAL_MEMBERSHIPS,
    get_current_user,
)
from app.models.auth import UserProfile
from app.models.integration import (
    ConnectionTestResponse,
    IntegrationCreateRequest,
    IntegrationResponse,
)

router = APIRouter()


def _require_workspace_membership(workspace_id: str, user_id: str) -> None:
    if not any(
        m["workspace_id"] == workspace_id and m["user_id"] == user_id
        for m in _LOCAL_MEMBERSHIPS
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied: you are not a member of this workspace.",
        )


def _to_public_response(record: dict) -> IntegrationResponse:
    """Never expose raw integration credentials in API responses."""
    return IntegrationResponse(
        id=record["id"],
        workspace_id=record["workspace_id"],
        business_id=record["business_id"],
        name=record["name"],
        integration_type=record["integration_type"],
        base_url=record["base_url"],
        endpoints=record["endpoints"],
        auth_type=record["auth_type"],
        has_credentials=bool(record.get("encrypted_secret")),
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
    _require_workspace_membership(workspace_id, current_user.id)
    return [
        _to_public_response(r)
        for r in _LOCAL_INTEGRATIONS.values()
        if r["workspace_id"] == workspace_id
    ]


@router.post("", response_model=IntegrationResponse, status_code=status.HTTP_201_CREATED)
def register_integration(
    payload: IntegrationCreateRequest,
    current_user: UserProfile = Depends(get_current_user),
):
    _require_workspace_membership(payload.workspace_id, current_user.id)

    integration_id = str(uuid.uuid4())
    created_at = datetime.now(timezone.utc).isoformat()
    record = {
        "id": integration_id,
        "workspace_id": payload.workspace_id,
        "business_id": payload.business_id,
        "name": payload.name,
        "integration_type": payload.integration_type,
        "base_url": payload.base_url,
        "endpoints": payload.endpoints,
        "auth_type": payload.auth_config.auth_type,
        "header_name": payload.auth_config.header_name,
        "encrypted_secret": payload.auth_config.secret_value,
        "data_mappings": [m.model_dump() for m in payload.data_mappings],
        "health_status": "untested",
        "last_error": None,
        "is_demo": payload.is_demo,
        "created_at": created_at,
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

    _require_workspace_membership(record["workspace_id"], current_user.id)
    tested_at = datetime.now(timezone.utc).isoformat()
    start = time.perf_counter()

    if record["is_demo"]:
        latency_ms = int((time.perf_counter() - start) * 1000) + 12
        record["health_status"] = "healthy"
        record["last_error"] = None
        result = ConnectionTestResponse(
            integration_id=integration_id,
            success=True,
            status_code=200,
            latency_ms=latency_ms,
            message="Demo environment connection verified.",
            is_demo=True,
            tested_at=tested_at,
        )
    else:
        try:
            with httpx.Client(timeout=5.0) as client:
                resp = client.get(record["base_url"])
            latency_ms = int((time.perf_counter() - start) * 1000)
            success = 200 <= resp.status_code < 400
            record["health_status"] = "healthy" if success else "degraded"
            record["last_error"] = None if success else f"HTTP {resp.status_code}"
            result = ConnectionTestResponse(
                integration_id=integration_id,
                success=success,
                status_code=resp.status_code,
                latency_ms=latency_ms,
                message="Connection succeeded." if success else f"Received HTTP {resp.status_code}",
                is_demo=False,
                tested_at=tested_at,
            )
        except Exception as exc:
            latency_ms = int((time.perf_counter() - start) * 1000)
            record["health_status"] = "failing"
            record["last_error"] = str(exc)
            result = ConnectionTestResponse(
                integration_id=integration_id,
                success=False,
                status_code=None,
                latency_ms=latency_ms,
                message=f"Connection failed: {exc}",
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
    _require_workspace_membership(record["workspace_id"], current_user.id)
    return [h for h in _LOCAL_INTEGRATION_HISTORY if h["integration_id"] == integration_id]
