from fastapi import Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer

from app.core.security import decode_access_token
from app.models.auth import UserProfile

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/v1/auth/login")

# In-memory store for local development/testing when Supabase is not configured.
# Production uses Supabase PostgreSQL.
_LOCAL_USERS: dict[str, dict] = {}
_LOCAL_WORKSPACES: dict[str, dict] = {}
_LOCAL_MEMBERSHIPS: list[dict] = []
_LOCAL_BUSINESSES: dict[str, dict] = {}
_LOCAL_INTEGRATIONS: dict[str, dict] = {}
_LOCAL_INTEGRATION_HISTORY: list[dict] = []
_LOCAL_WORKFLOWS: dict[str, dict] = {}
_LOCAL_WORKFLOW_LOGS: list[dict] = []
_LOCAL_INCIDENTS: dict[str, dict] = {}


def get_current_user(token: str = Depends(oauth2_scheme)) -> UserProfile:
    payload = decode_access_token(token)
    user_id = payload.get("sub")
    email = payload.get("email")
    full_name = payload.get("full_name", "")
    if not user_id or not email:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication credentials.",
        )
    return UserProfile(id=user_id, email=email, full_name=full_name)
