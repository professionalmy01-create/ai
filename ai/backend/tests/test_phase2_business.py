def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def test_templates_and_business_creation(api_client):
    # List all 8 templates
    tpl_res = api_client.get("/api/v1/templates")
    assert tpl_res.status_code == 200
    templates = tpl_res.json()
    assert len(templates) == 8

    # Current Supabase Auth: the bearer token is resolved to a user profile.
    ws = api_client.post(
        "/api/v1/workspaces",
        headers=_auth("member-a"),
        json={"name": "Acme Corp"},
    )
    assert ws.status_code == 201
    ws_id = ws.json()["id"]
    assert ws.json()["role"] == "owner"

    # Create business from ecommerce template
    biz = api_client.post(
        "/api/v1/businesses",
        headers=_auth("member-a"),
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


def test_business_creation_requires_workspace_membership(api_client, fake_db):
    ws = api_client.post(
        "/api/v1/workspaces",
        headers=_auth("member-a"),
        json={"name": "Member Workspace"},
    )
    assert ws.status_code == 201
    ws_id = ws.json()["id"]

    denied = api_client.post(
        "/api/v1/businesses",
        headers=_auth("outsider"),
        json={
            "workspace_id": ws_id,
            "name": "Denied Store",
            "industry": "Retail",
            "business_type": "Store",
        },
    )
    assert denied.status_code == 403
    assert fake_db.tables.get("businesses", []) == []
