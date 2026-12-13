from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)


def test_integration_registration_and_credential_masking():
    reg = client.post(
        "/api/v1/auth/register",
        json={"email": "ops@aire.dev", "password": "Password123!", "full_name": "Ops"},
    )
    token = reg.json()["access_token"]

    ws = client.post(
        "/api/v1/workspaces",
        headers={"Authorization": f"Bearer {token}"},
        json={"name": "Ops Workspace"},
    )
    ws_id = ws.json()["id"]

    biz = client.post(
        "/api/v1/businesses",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "workspace_id": ws_id,
            "name": "Ops Store",
            "industry": "E-commerce",
            "business_type": "Online Retail",
        },
    )
    biz_id = biz.json()["id"]

    integ = client.post(
        "/api/v1/integrations",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "workspace_id": ws_id,
            "business_id": biz_id,
            "name": "Demo Stripe Gateway",
            "integration_type": "payment_gateway",
            "base_url": "https://api.stripe.com/v1",
            "auth_config": {"auth_type": "bearer_token", "secret_value": "sk_test_secret_123"},
            "is_demo": True,
        },
    )
    assert integ.status_code == 201
    data = integ.json()
    assert data["has_credentials"] is True
    assert "sk_test_secret_123" not in str(data)

    test_res = client.post(
        f"/api/v1/integrations/{data['id']}/test",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert test_res.status_code == 200
    assert test_res.json()["success"] is True
    assert test_res.json()["is_demo"] is True
