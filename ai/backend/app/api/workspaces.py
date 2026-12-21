import re
import uuid

from fastapi import APIRouter, Depends, HTTPException, status

from app.api.deps import _LOCAL_MEMBERSHIPS, _LOCAL_WORKSPACES, get_current_user
from app.models.auth import UserProfile
from app.models.workspace import WorkspaceCreateRequest, WorkspaceResponse

router = APIRouter()


def _slugify(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")
    return slug[:80] or "workspace"


@router.get("", response_model=list[WorkspaceResponse])
def list_workspaces(current_user: UserProfile = Depends(get_current_user)):
    """List only workspaces to which the authenticated user belongs."""
    memberships = [m for m in _LOCAL_MEMBERSHIPS if m["user_id"] == current_user.id]
    result = []
    for membership in memberships:
        workspace = _LOCAL_WORKSPACES.get(membership["workspace_id"])
        if workspace:
            result.append(WorkspaceResponse(**workspace, role=membership["role"]))
    return result


@router.post("", response_model=WorkspaceResponse, status_code=status.HTTP_201_CREATED)
def create_workspace(
    payload: WorkspaceCreateRequest,
    current_user: UserProfile = Depends(get_current_user),
):
    """Create a workspace and make its creator the workspace owner."""
    name = payload.name.strip()
    if len(name) < 2:
        raise HTTPException(status_code=422, detail="Workspace name must contain at least 2 characters.")

    workspace_id = str(uuid.uuid4())
    base_slug = _slugify(name)
    existing_slugs = {workspace["slug"] for workspace in _LOCAL_WORKSPACES.values()}
    slug = base_slug
    suffix = 2
    while slug in existing_slugs:
        slug = f"{base_slug[:70]}-{suffix}"
        suffix += 1

    record = {
        "id": workspace_id,
        "name": name,
        "slug": slug,
    }
    _LOCAL_WORKSPACES[workspace_id] = record
    _LOCAL_MEMBERSHIPS.append({
        "workspace_id": workspace_id,
        "user_id": current_user.id,
        "role": "owner",
    })
    return WorkspaceResponse(**record, role="owner")
