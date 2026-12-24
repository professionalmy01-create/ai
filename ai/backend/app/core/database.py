from functools import lru_cache
from typing import Optional

from fastapi import HTTPException, status
from supabase import Client, create_client

from app.core.config import get_settings


def require_workspace_membership(workspace_id: str, user_id: str) -> None:
    """Check membership against the persistent database, never process memory."""
    db = get_supabase_admin()
    try:
        rows = (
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
    if not rows:
        raise HTTPException(status_code=403, detail="Access denied: you are not a member of this workspace.")


def require_business_in_workspace(business_id: str, workspace_id: str) -> dict:
    """Return a business only when it belongs to the supplied workspace."""
    db = get_supabase_admin()
    try:
        rows = (
            db.table("businesses")
            .select("id,workspace_id")
            .eq("id", business_id)
            .eq("workspace_id", workspace_id)
            .limit(1)
            .execute()
            .data or []
        )
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not verify business ownership.") from exc
    if not rows:
        raise HTTPException(status_code=404, detail="Business not found in this workspace.")
    return rows[0]


def _require_collaboration_item_manager(
    db: Client, workspace_id: str, user_id: str, created_by: str
) -> None:
    """Allow the record creator or a workspace owner/admin to change it."""
    if created_by == user_id:
        return
    try:
        rows = (
            db.table("workspace_memberships")
            .select("role")
            .eq("workspace_id", workspace_id)
            .eq("user_id", user_id)
            .limit(1)
            .execute()
            .data or []
        )
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not verify workspace role.") from exc
    if not rows or rows[0].get("role") not in ("owner", "admin"):
        raise HTTPException(
            status_code=403,
            detail="Only the creator or a workspace owner/admin can change this item.",
        )


@lru_cache(maxsize=1)
def get_supabase() -> Optional[Client]:
    """Public-key client for non-privileged operations."""
    settings = get_settings()
    if not settings.SUPABASE_URL or not settings.SUPABASE_KEY:
        return None
    return create_client(settings.SUPABASE_URL, settings.SUPABASE_KEY)


@lru_cache(maxsize=1)
def get_supabase_admin() -> Client:
    """Server-only service-role client. Never return it to a client."""
    settings = get_settings()
    if not settings.SUPABASE_URL or not settings.SUPABASE_SERVICE_ROLE_KEY:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Persistent database access is not configured. Set SUPABASE_SERVICE_ROLE_KEY on the API server.",
        )
    return create_client(settings.SUPABASE_URL, settings.SUPABASE_SERVICE_ROLE_KEY)
