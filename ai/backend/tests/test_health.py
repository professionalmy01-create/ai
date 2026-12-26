from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.main import app

client = TestClient(app)

SECRET_VALUES = (
    "https://example-project.supabase.co",
    "publishable-key-sentinel-xyz",
    "service-role-key-sentinel-xyz",
    "jwt-secret-sentinel-xyz",
    "jwt-signing-key-sentinel-xyz",
)


def test_health_returns_status_service_and_version():
    response = client.get("/api/v1/health")
    assert response.status_code == 200
    settings = get_settings()
    assert response.json() == {
        "status": "ok",
        "service": settings.APP_NAME,
        "version": settings.APP_VERSION,
    }


def test_health_does_not_require_authentication():
    response = client.get("/api/v1/health")
    assert response.status_code == 200
    assert "authorization" not in {k.lower() for k in response.headers}


def test_protected_route_still_requires_authentication():
    response = client.get("/api/v1/auth/me")
    assert response.status_code == 401


def test_health_works_without_supabase_configuration(monkeypatch):
    for name in ("SUPABASE_URL", "SUPABASE_KEY", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_JWT_SECRET"):
        monkeypatch.setenv(name, "")
    get_settings.cache_clear()
    try:
        response = client.get("/api/v1/health")
        assert response.status_code == 200
        assert response.json()["status"] == "ok"
    finally:
        get_settings.cache_clear()


def test_health_never_exposes_configuration_or_secrets(monkeypatch):
    monkeypatch.setenv("SUPABASE_URL", SECRET_VALUES[0])
    monkeypatch.setenv("SUPABASE_KEY", SECRET_VALUES[1])
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", SECRET_VALUES[2])
    monkeypatch.setenv("SUPABASE_JWT_SECRET", SECRET_VALUES[3])
    monkeypatch.setenv("JWT_SECRET_KEY", SECRET_VALUES[4])
    get_settings.cache_clear()
    try:
        response = client.get("/api/v1/health")
        assert response.status_code == 200
        body = response.text
        for value in SECRET_VALUES:
            assert value not in body
        assert set(response.json().keys()) == {"status", "service", "version"}
        lowered = body.lower()
        for forbidden in ("supabase", "secret", "password", "postgres", "token", "key"):
            assert forbidden not in lowered
    finally:
        get_settings.cache_clear()


def test_unknown_health_subpath_returns_404():
    response = client.get("/api/v1/health/ready")
    assert response.status_code == 404


def test_health_rejects_non_get_methods():
    response = client.post("/api/v1/health")
    assert response.status_code == 405
