from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)


def test_reliability_risk_levels_and_approval_gates():
    reg = client.post(
        "/api/v1/auth/register",
        json={"email": "rel@aire.dev", "password": "Password123!", "full_name": "Rel"},
    )
    token = reg.json()["access_token"]
    ws = client.post(
        "/api/v1/workspaces",
        headers={"Authorization": f"Bearer {token}"},
        json={"name": "Rel Workspace"},
    )
    ws_id = ws.json()["id"]

    # HIGH risk incident: duplicate_transaction
    inc = client.post(
        "/api/v1/reliability/incidents",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "workspace_id": ws_id,
            "integration_id": "int-1",
            "incident_type": "duplicate_transaction",
            "error_detail": "Idempotency key collision on invoice #1042",
        },
    )
    assert inc.status_code == 201
    inc_id = inc.json()["id"]
    assert inc.json()["risk_level"] == "HIGH"

    # Attempt recovery without authorization -> 403
    blocked = client.post(
        f"/api/v1/reliability/incidents/{inc_id}/recover",
        headers={"Authorization": f"Bearer {token}"},
        json={"approved_by_human": True},
    )
    assert blocked.status_code == 403

    # With explicit authorization -> 200 & outcome_verified=True
    ok = client.post(
        f"/api/v1/reliability/incidents/{inc_id}/recover",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "approved_by_human": True,
            "explicit_authorization_code": "AUTH-2026-01",
            "expected_business_outcome": "single_invoice_verified",
        },
    )
    assert ok.status_code == 200
    assert ok.json()["status"] == "resolved"
    assert ok.json()["outcome_verified"] is True
