from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.core.security import verify_supabase_access_token
from app.models.auth import UserProfile

bearer_scheme = HTTPBearer(auto_error=False)

# In-memory stores remain development/demo data stores; authentication itself
# is always verified by Supabase and never accepts locally minted tokens.
_LOCAL_USERS: dict[str, dict] = {}
_LOCAL_WORKSPACES: dict[str, dict] = {}
_LOCAL_MEMBERSHIPS: list[dict] = []
_LOCAL_BUSINESSES: dict[str, dict] = {}
_LOCAL_INTEGRATIONS: dict[str, dict] = {}
_LOCAL_INTEGRATION_HISTORY: list[dict] = []
_LOCAL_WORKFLOWS: dict[str, dict] = {}
_LOCAL_WORKFLOW_LOGS: list[dict] = []
_LOCAL_INCIDENTS: dict[str, dict] = {}


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
) -> UserProfile:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    user = verify_supabase_access_token(credentials.credentials)
    metadata = user.get("user_metadata") or {}
    full_name = metadata.get("full_name") or metadata.get("name") or ""
    return UserProfile(id=str(user["id"]), email=user["email"], full_name=full_name)
