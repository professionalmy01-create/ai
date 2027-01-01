def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def test_dashboard_summary_real_metrics(api_client):
    ws = api_client.post(
        "/api/v1/workspaces",
        headers=_auth("member-a"),
        json={"name": "Dash Workspace"},
    )
    assert ws.status_code == 201
    ws_id = ws.json()["id"]

    res = api_client.get(
        f"/api/v1/dashboard/summary?workspace_id={ws_id}",
        headers=_auth("member-a"),
    )
    assert res.status_code == 200
    data = res.json()
    assert data["workspace_id"] == ws_id
    assert data["businesses_count"] == 0
    assert data["integrations"]["total"] == 0
    assert data["workflows"]["total"] == 0
    assert data["reliability"]["incidents_total"] == 0


def test_dashboard_summary_requires_workspace_membership(api_client):
    ws = api_client.post(
        "/api/v1/workspaces",
        headers=_auth("member-a"),
        json={"name": "Private Dashboard"},
    )
    assert ws.status_code == 201
    ws_id = ws.json()["id"]

    for token in ("outsider", "owner-b", "admin-b"):
        denied = api_client.get(
            f"/api/v1/dashboard/summary?workspace_id={ws_id}",
            headers=_auth(token),
        )
        assert denied.status_code == 403
        assert "not a member" in denied.json()["detail"]
