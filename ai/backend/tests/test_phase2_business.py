from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)


def test_templates_and_business_creation():
    # List all 8 templates
    tpl_res = client.get("/api/v1/templates")
    assert tpl_res.status_code == 200
    templates = tpl_res.json()
    assert len(templates) == 8

    # Register user and create workspace
    reg = client.post(
        "/api/v1/auth/register",
        json={"email": "founder@acme.com", "password": "Password123!", "full_name": "Founder"},
    )
    assert reg.status_code == 201
    token = reg.json()["access_token"]

    ws = client.post(
        "/api/v1/workspaces",
        headers={"Authorization": f"Bearer {token}"},
        json={"name": "Acme Corp"},
    )
    assert ws.status_code == 201
    ws_id = ws.json()["id"]

    # Create business from ecommerce template
    biz = client.post(
        "/api/v1/businesses",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "workspace_id": ws_id,
            "name": "Acme Store",
            "description": "Online retail storefront",
            "industry": "E-commerce",
            "business_type": "Online Retail",
            "template_id": "ecommerce",
        },
    )
    assert biz.status_code == 201
    biz_data = biz.json()
    assert biz_data["configuration"]["modules"]["order_management"] is True
    assert biz_data["configuration"]["modules"]["booking"] is False
