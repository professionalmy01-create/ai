from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)


def test_dashboard_summary_real_metrics():
    reg = client.post(
        "/api/v1/auth/register",
        json={"email": "dash@aire.dev", "password": "Password123!", "full_name": "Dash"},
    )
    token = reg.json()["access_token"]
    ws = client.post(
        "/api/v1/workspaces",
        headers={"Authorization": f"Bearer {token}"},
        json={"name": "Dash Workspace"},
    )
    ws_id = ws.json()["id"]

    res = client.get(
        f"/api/v1/dashboard/summary?workspace_id={ws_id}",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert res.status_code == 200
    data = res.json()
    assert data["businesses_count"] == 0
    assert data["integrations"]["total"] == 0
    assert data["workflows"]["total"] == 0
    assert data["reliability"]["incidents_total"] == 0
