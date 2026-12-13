from typing import Optional
from supabase import Client, create_client
from app.core.config import get_settings

_supabase_client: Optional[Client] = None


def get_supabase() -> Optional[Client]:
    """Return configured Supabase client, or None if credentials are not set."""
    global _supabase_client
    if _supabase_client is not None:
        return _supabase_client

    settings = get_settings()
    if settings.SUPABASE_URL and settings.SUPABASE_KEY:
        _supabase_client = create_client(settings.SUPABASE_URL, settings.SUPABASE_KEY)
    return _supabase_client
