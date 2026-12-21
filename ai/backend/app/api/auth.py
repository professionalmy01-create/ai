from fastapi import APIRouter, Depends

from app.api.deps import get_current_user
from app.models.auth import UserProfile

router = APIRouter()


@router.get("/me", response_model=UserProfile)
def get_my_profile(current_user: UserProfile = Depends(get_current_user)) -> UserProfile:
    """Return the currently authenticated Supabase user."""
    return current_user
