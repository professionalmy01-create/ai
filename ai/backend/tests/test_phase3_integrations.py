from app.api import deps


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _create_workspace_and_business(client, token, suffix):
    ws = client.post(
        "/api/v1/workspaces",
        headers=_auth(token),
        json={"name": f"Ops Workspace {suffix}"},
    )
    assert ws.status_code == 201
    ws_id = ws.json()["id"]
    biz = client.post(
        "/api/v1/businesses",
        headers=_auth(token),
        json={
            "workspace_id": ws_id,
            "name": f"Ops Store {suffix}",
            "industry": "E-commerce",
            "business_type": "Online Retail",
        },
    )
    assert biz.status_code == 201
    return ws_id, biz.json()["id"]


def test_integration_registration_and_credential_masking(api_client):
    ws_id, biz_id = _create_workspace_and_business(api_client, "member-a", "A")

    integ = api_client.post(
        "/api/v1/integrations",
        headers=_auth("member-a"),
        json={
            "workspace_id": ws_id,
            "business_id": biz_id,
            "name": "Demo Stripe Gateway",
            "integration_type": "payment_gateway",
            "base_url": "https://api.stripe.com/v1",
            "auth_config": {"auth_type": "none"},
            "is_demo": True,
        },
    )
    assert integ.status_code == 201
    data = integ.json()
    # Credential storage is disabled until server-side encryption exists.
    assert data["has_credentials"] is False
    assert "secret_value" not in str(data)

    test_res = api_client.post(
        f"/api/v1/integrations/{data['id']}/test",
        headers=_auth("member-a"),
    )
    assert test_res.status_code == 200
    assert test_res.json()["success"] is True
    assert test_res.json()["is_demo"] is True
    assert "No external service was contacted" in test_res.json()["message"]


def test_integration_rejects_credentials_until_encryption_exists(api_client):
    ws_id, biz_id = _create_workspace_and_business(api_client, "member-a", "Cred")

    rejected = api_client.post(
        "/api/v1/integrations",
        headers=_auth("member-a"),
        json={
            "workspace_id": ws_id,
            "business_id": biz_id,
            "name": "Credential Integration",
            "integration_type": "payment_gateway",
            "base_url": "https://api.stripe.com/v1",
            "auth_config": {
                "auth_type": "bearer_token",
                "secret_value": "sk_test_secret_123",
            },
            "is_demo": True,
        },
    )
    assert rejected.status_code == 422
    assert "Credential storage is disabled" in rejected.json()["detail"]
    assert deps._LOCAL_INTEGRATIONS == {}


def test_live_integration_test_is_disabled_without_external_request(api_client):
    ws_id, biz_id = _create_workspace_and_business(api_client, "member-a", "Live")

    integ = api_client.post(
        "/api/v1/integrations",
        headers=_auth("member-a"),
        json={
            "workspace_id": ws_id,
            "business_id": biz_id,
            "name": "Live Integration",
            "integration_type": "custom_api",
            "base_url": "https://api.example.com",
            "auth_config": {"auth_type": "none"},
            "is_demo": False,
        },
    )
    assert integ.status_code == 201
    test_res = api_client.post(
        f"/api/v1/integrations/{integ.json()['id']}/test",
        headers=_auth("member-a"),
    )
    assert test_res.status_code == 200
    assert test_res.json()["success"] is False
    assert test_res.json()["is_demo"] is False
    assert "Live connection tests are disabled" in test_res.json()["message"]


def test_integration_registration_requires_membership_and_business_scope(api_client):
    ws_id, biz_id = _create_workspace_and_business(api_client, "member-a", "Scope")

    payload = {
        "workspace_id": ws_id,
        "business_id": biz_id,
        "name": "Scoped Integration",
        "integration_type": "custom_api",
        "base_url": "https://api.example.com",
        "auth_config": {"auth_type": "none"},
        "is_demo": True,
    }
    denied = api_client.post(
        "/api/v1/integrations", headers=_auth("outsider"), json=payload
    )
    assert denied.status_code == 403

    wrong_workspace = api_client.post(
        "/api/v1/integrations",
        headers=_auth("member-a"),
        json={**payload, "business_id": "missing-business"},
    )
    assert wrong_workspace.status_code == 404
    assert deps._LOCAL_INTEGRATIONS == {}
