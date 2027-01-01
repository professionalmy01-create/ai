def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _create_workspace_and_business(client):
    ws = client.post(
        "/api/v1/workspaces",
        headers=_auth("member-a"),
        json={"name": "WF Workspace"},
    )
    assert ws.status_code == 201
    ws_id = ws.json()["id"]
    biz = client.post(
        "/api/v1/businesses",
        headers=_auth("member-a"),
        json={
            "workspace_id": ws_id,
            "name": "WF Store",
            "industry": "Retail",
            "business_type": "Store",
        },
    )
    assert biz.status_code == 201
    return ws_id, biz.json()["id"]


def test_workflow_creation_and_deterministic_execution(api_client):
    ws_id, biz_id = _create_workspace_and_business(api_client)
    wf = api_client.post(
        "/api/v1/workflows",
        headers=_auth("member-a"),
        json={
            "workspace_id": ws_id,
            "business_id": biz_id,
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

    exec_action = api_client.post(
        f"/api/v1/workflows/{wf_id}/execute",
        headers=_auth("member-a"),
        json={"payload": {"amount": 100}},
    )
    assert exec_action.status_code == 200
    body = exec_action.json()
    # Placeholder action nodes must not be reported as successful executions.
    assert body["status"] == "failed"
    assert body["steps_executed"][0]["passed"] is True
    assert body["steps_executed"][1]["status"] == "unsupported"

    exec_skip = api_client.post(
        f"/api/v1/workflows/{wf_id}/execute",
        headers=_auth("member-a"),
        json={"payload": {"amount": 0}},
    )
    assert exec_skip.status_code == 200
    assert exec_skip.json()["status"] == "skipped"
    assert exec_skip.json()["steps_executed"][0]["passed"] is False


def test_workflow_creation_requires_membership_and_business_scope(api_client):
    ws_id, biz_id = _create_workspace_and_business(api_client)
    payload = {
        "workspace_id": ws_id,
        "business_id": biz_id,
        "name": "Scoped Workflow",
        "trigger_type": "manual",
        "nodes": [{"id": "n1", "name": "Trigger", "node_type": "trigger"}],
    }
    denied = api_client.post(
        "/api/v1/workflows", headers=_auth("outsider"), json=payload
    )
    assert denied.status_code == 403

    wrong_business = api_client.post(
        "/api/v1/workflows",
        headers=_auth("member-a"),
        json={**payload, "business_id": "missing-business"},
    )
    assert wrong_business.status_code == 404
