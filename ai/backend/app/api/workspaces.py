import re
import uuid

from fastapi import APIRouter, Depends, HTTPException, status

from app.core.database import get_supabase_admin
from app.models.auth import UserProfile
from app.models.workspace import WorkspaceCreateRequest, WorkspaceResponse
from app.api.deps import get_current_user

router = APIRouter()


def _slugify(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")
    return slug[:80] or "workspace"


@router.get("", response_model=list[WorkspaceResponse])
def list_workspaces(current_user: UserProfile = Depends(get_current_user)):
    """List persisted workspaces for the authenticated user."""
    db = get_supabase_admin()
    try:
        memberships = (
            db.table("workspace_memberships")
            .select("workspace_id,role")
            .eq("user_id", current_user.id)
            .execute()
            .data or []
        )
        if not memberships:
            return []
        roles = {row["workspace_id"]: row["role"] for row in memberships}
        rows = (
            db.table("workspaces")
            .select("id,name,slug")
            .in_("id", list(roles.keys()))
            .execute()
            .data or []
        )
        return [WorkspaceResponse(**row, role=roles[row["id"]]) for row in rows]
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not load workspaces from the database.") from exc


@router.post("", response_model=WorkspaceResponse, status_code=status.HTTP_201_CREATED)
def create_workspace(
    payload: WorkspaceCreateRequest,
    current_user: UserProfile = Depends(get_current_user),
):
    """Create a persisted workspace and its owner membership."""
    db = get_supabase_admin()
    name = payload.name.strip()
    if len(name) < 2:
        raise HTTPException(status_code=422, detail="Workspace name must contain at least 2 characters.")

    base_slug = _slugify(name)
    slug = f"{base_slug}-{uuid.uuid4().hex[:8]}"
    workspace_id = str(uuid.uuid4())
    try:
        created = (
            db.table("workspaces")
            .insert({"id": workspace_id, "name": name, "slug": slug, "created_by": current_user.id})
            .execute()
            .data
        )
        if not created:
            raise RuntimeError("Workspace insert returned no record")
        try:
            db.table("workspace_memberships").insert({
                "workspace_id": workspace_id,
                "user_id": current_user.id,
                "role": "owner",
            }).execute()
        except Exception:
            db.table("workspaces").delete().eq("id", workspace_id).execute()
            raise
        return WorkspaceResponse(id=workspace_id, name=name, slug=slug, role="owner")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not create workspace in the database.") from exc
