from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)


def test_workflow_creation_and_deterministic_execution():
    reg = client.post(
        "/api/v1/auth/register",
        json={"email": "wf@aire.dev", "password": "Password123!", "full_name": "WF User"},
    )
    token = reg.json()["access_token"]
    ws = client.post(
        "/api/v1/workspaces",
        headers={"Authorization": f"Bearer {token}"},
        json={"name": "WF Workspace"},
    )
    ws_id = ws.json()["id"]

    wf = client.post(
        "/api/v1/workflows",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "workspace_id": ws_id,
            "business_id": "biz-1",
            "name": "Order to Invoice",
            "trigger_type": "webhook",
            "nodes": [
                {
                    "id": "n1",
                    "name": "Check Order Total",
                    "node_type": "condition",
                    "condition": {"field": "amount", "operator": "gt", "value": 0},
                },
                {"id": "n2", "name": "Create Invoice", "node_type": "action"},
            ],
        },
    )
    assert wf.status_code == 201
    wf_id = wf.json()["id"]

    exec_ok = client.post(
        f"/api/v1/workflows/{wf_id}/execute",
        headers={"Authorization": f"Bearer {token}"},
        json={"payload": {"amount": 100}},
    )
    assert exec_ok.status_code == 200
    assert exec_ok.json()["status"] == "succeeded"

    exec_skip = client.post(
        f"/api/v1/workflows/{wf_id}/execute",
        headers={"Authorization": f"Bearer {token}"},
        json={"payload": {"amount": 0}},
    )
    assert exec_skip.status_code == 200
    assert exec_skip.json()["status"] == "skipped"
