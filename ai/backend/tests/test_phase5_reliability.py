from app.api import deps


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _create_workspace_business_and_integration(client):
    ws = client.post(
        "/api/v1/workspaces",
        headers=_auth("member-a"),
        json={"name": "Rel Workspace"},
    )
    assert ws.status_code == 201
    ws_id = ws.json()["id"]
    biz = client.post(
        "/api/v1/businesses",
        headers=_auth("member-a"),
        json={
            "workspace_id": ws_id,
            "name": "Rel Store",
            "industry": "Retail",
            "business_type": "Store",
        },
    )
    assert biz.status_code == 201
    integ = client.post(
        "/api/v1/integrations",
        headers=_auth("member-a"),
        json={
            "workspace_id": ws_id,
            "business_id": biz.json()["id"],
            "name": "Rel Integration",
            "integration_type": "custom_api",
            "base_url": "https://api.example.com",
            "auth_config": {"auth_type": "none"},
            "is_demo": True,
        },
    )
    assert integ.status_code == 201
    return ws_id, integ.json()["id"]


def test_reliability_risk_levels_and_approval_gates(api_client):
    ws_id, integration_id = _create_workspace_business_and_integration(api_client)

    # HIGH risk incident: duplicate_transaction
    inc = api_client.post(
        "/api/v1/reliability/incidents",
        headers=_auth("member-a"),
        json={
            "workspace_id": ws_id,
            "integration_id": integration_id,
            "incident_type": "duplicate_transaction",
            "error_detail": "Idempotency key collision on invoice #1042",
        },
    )
    assert inc.status_code == 201
    inc_data = inc.json()
    inc_id = inc_data["id"]
    assert inc_data["risk_level"] == "HIGH"
    assert inc_data["status"] == "awaiting_approval"

    # Recovery without authorization: fails closed and leaves the incident unchanged.
    blocked = api_client.post(
        f"/api/v1/reliability/incidents/{inc_id}/recover",
        headers=_auth("member-a"),
        json={"approved_by_human": True},
    )
    assert blocked.status_code == 501
    assert "Recovery execution is not configured" in blocked.json()["detail"]
    assert deps._LOCAL_INCIDENTS[inc_id]["status"] == "awaiting_approval"
    assert deps._LOCAL_INCIDENTS[inc_id]["outcome_verified"] is False

    # With explicit authorization: still fails closed until a real adapter exists.
    ok = api_client.post(
        f"/api/v1/reliability/incidents/{inc_id}/recover",
        headers=_auth("member-a"),
        json={
            "approved_by_human": True,
            "explicit_authorization_code": "AUTH-2026-01",
            "expected_business_outcome": "single_invoice_verified",
        },
    )
    assert ok.status_code == 501
    assert deps._LOCAL_INCIDENTS[inc_id]["status"] == "awaiting_approval"
    assert deps._LOCAL_INCIDENTS[inc_id]["outcome_verified"] is False


def test_recovery_requires_workspace_membership(api_client):
    ws_id, integration_id = _create_workspace_business_and_integration(api_client)
    inc = api_client.post(
        "/api/v1/reliability/incidents",
        headers=_auth("member-a"),
        json={
            "workspace_id": ws_id,
            "integration_id": integration_id,
            "incident_type": "api_failure",
            "error_detail": "Upstream returned HTTP 500.",
        },
    )
    assert inc.status_code == 201
    inc_id = inc.json()["id"]

    denied = api_client.post(
        f"/api/v1/reliability/incidents/{inc_id}/recover",
        headers=_auth("outsider"),
        json={"approved_by_human": True},
    )
    assert denied.status_code == 403
    assert deps._LOCAL_INCIDENTS[inc_id]["status"] == "awaiting_approval"
