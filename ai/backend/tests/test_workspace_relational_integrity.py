"""API-level regression tests for workspace authorization and scoped references."""

import copy

import pytest

from app.api import deps

WORKSPACE_A = "workspace-a"
WORKSPACE_B = "workspace-b"


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture()
def client(api_client, fake_db):
    fake_db.seed(
        "workspace_memberships",
        {"workspace_id": WORKSPACE_A, "user_id": "user-member-a", "role": "member"},
        {"workspace_id": WORKSPACE_A, "user_id": "user-other-a", "role": "member"},
        {"workspace_id": WORKSPACE_A, "user_id": "user-admin-a", "role": "admin"},
        {"workspace_id": WORKSPACE_A, "user_id": "user-owner-a", "role": "owner"},
        {"workspace_id": WORKSPACE_B, "user_id": "user-owner-b", "role": "owner"},
        {"workspace_id": WORKSPACE_B, "user_id": "user-admin-b", "role": "admin"},
    )
    fake_db.seed(
        "businesses",
        {"id": "business-a", "workspace_id": WORKSPACE_A},
        {"id": "business-b", "workspace_id": WORKSPACE_B},
    )
    return api_client


def _seed_integration(integration_id: str, workspace_id: str) -> None:
    deps._LOCAL_INTEGRATIONS[integration_id] = {
        "id": integration_id,
        "workspace_id": workspace_id,
    }


def test_incident_accepts_integration_from_same_workspace(client):
    _seed_integration("int-a", WORKSPACE_A)
    response = client.post(
        "/api/v1/reliability/incidents",
        headers=_auth("member-a"),
        json={
            "workspace_id": WORKSPACE_A,
            "integration_id": "int-a",
            "incident_type": "api_failure",
            "error_detail": "Upstream returned HTTP 500.",
        },
    )
    assert response.status_code == 201
    assert response.json()["integration_id"] == "int-a"


def test_incident_rejects_integration_from_another_workspace(client):
    _seed_integration("int-b", WORKSPACE_B)
    response = client.post(
        "/api/v1/reliability/incidents",
        headers=_auth("member-a"),
        json={
            "workspace_id": WORKSPACE_A,
            "integration_id": "int-b",
            "incident_type": "api_failure",
            "error_detail": "Upstream returned HTTP 500.",
        },
    )
    assert response.status_code == 404
    assert response.json()["detail"] == "Integration not found in this workspace."
    assert deps._LOCAL_INCIDENTS == {}


def test_incident_rejects_unknown_integration(client):
    response = client.post(
        "/api/v1/reliability/incidents",
        headers=_auth("member-a"),
        json={
            "workspace_id": WORKSPACE_A,
            "integration_id": "missing",
            "incident_type": "api_failure",
            "error_detail": "Upstream returned HTTP 500.",
        },
    )
    assert response.status_code == 404
    assert deps._LOCAL_INCIDENTS == {}


@pytest.mark.parametrize("token", ["outsider", "owner-b", "admin-b"])
def test_incident_requires_actual_workspace_membership(client, token):
    _seed_integration("int-a", WORKSPACE_A)
    response = client.post(
        "/api/v1/reliability/incidents",
        headers=_auth(token),
        json={
            "workspace_id": WORKSPACE_A,
            "integration_id": "int-a",
            "incident_type": "api_failure",
            "error_detail": "Upstream returned HTTP 500.",
        },
    )
    assert response.status_code == 403
    assert "not a member" in response.json()["detail"]
    assert deps._LOCAL_INCIDENTS == {}


def _workflow_payload(workspace_id: str, integration_id, business_id="business-a"):
    node = {
        "id": "node-1",
        "name": "Send to integration",
        "node_type": "action",
    }
    if integration_id is not None:
        node["integration_id"] = integration_id
    return {
        "workspace_id": workspace_id,
        "business_id": business_id,
        "name": "Test workflow",
        "trigger_type": "manual",
        "nodes": [node],
    }


def test_workflow_accepts_node_integration_from_same_workspace(client):
    _seed_integration("int-a", WORKSPACE_A)
    response = client.post(
        "/api/v1/workflows",
        headers=_auth("member-a"),
        json=_workflow_payload(WORKSPACE_A, "int-a"),
    )
    assert response.status_code == 201
    assert response.json()["nodes"][0]["integration_id"] == "int-a"


def test_workflow_rejects_node_integration_from_another_workspace(client):
    _seed_integration("int-b", WORKSPACE_B)
    response = client.post(
        "/api/v1/workflows",
        headers=_auth("member-a"),
        json=_workflow_payload(WORKSPACE_A, "int-b"),
    )
    assert response.status_code == 404
    assert response.json()["detail"] == "Integration not found in this workspace."
    assert deps._LOCAL_WORKFLOWS == {}


def test_workflow_rejects_unknown_node_integration(client):
    response = client.post(
        "/api/v1/workflows",
        headers=_auth("member-a"),
        json=_workflow_payload(WORKSPACE_A, "missing"),
    )
    assert response.status_code == 404
    assert deps._LOCAL_WORKFLOWS == {}


def test_workflow_allows_node_without_integration(client):
    response = client.post(
        "/api/v1/workflows",
        headers=_auth("member-a"),
        json=_workflow_payload(WORKSPACE_A, None),
    )
    assert response.status_code == 201
    assert response.json()["nodes"][0]["integration_id"] is None


def test_workflow_rejects_business_from_another_workspace(client):
    response = client.post(
        "/api/v1/workflows",
        headers=_auth("member-a"),
        json=_workflow_payload(WORKSPACE_A, None, business_id="business-b"),
    )
    assert response.status_code == 404
    assert response.json()["detail"] == "Business not found in this workspace."
    assert deps._LOCAL_WORKFLOWS == {}


@pytest.mark.parametrize("token", ["outsider", "owner-b", "admin-b"])
def test_workflow_requires_actual_workspace_membership(client, token):
    response = client.post(
        "/api/v1/workflows",
        headers=_auth(token),
        json=_workflow_payload(WORKSPACE_A, None),
    )
    assert response.status_code == 403
    assert "not a member" in response.json()["detail"]
    assert deps._LOCAL_WORKFLOWS == {}


@pytest.mark.parametrize("initial_status", ["open", "awaiting_approval"])
def test_recovery_fails_closed_and_leaves_incident_unchanged(client, initial_status):
    incident_id = "incident-1"
    deps._LOCAL_INCIDENTS[incident_id] = {
        "id": incident_id,
        "workspace_id": WORKSPACE_A,
        "integration_id": "int-a",
        "incident_type": "api_failure",
        "error_detail": "Upstream returned HTTP 500.",
        "diagnosis": "Upstream API returned an error response or connection failure.",
        "risk_level": "MEDIUM",
        "recommended_action": "human_approved_retry",
        "status": initial_status,
        "outcome_verified": False,
        "created_at": "2026-01-01T00:00:00+00:00",
    }
    before = copy.deepcopy(deps._LOCAL_INCIDENTS[incident_id])
    response = client.post(
        f"/api/v1/reliability/incidents/{incident_id}/recover",
        headers=_auth("member-a"),
        json={
            "approved_by_human": True,
            "explicit_authorization_code": "APPROVED-BY-TEST",
            "expected_business_outcome": "record_synced",
        },
    )
    assert response.status_code == 501
    assert "Recovery execution is not configured" in response.json()["detail"]
    assert deps._LOCAL_INCIDENTS[incident_id] == before
    assert deps._LOCAL_INCIDENTS[incident_id]["outcome_verified"] is False


def test_recovery_requires_actual_workspace_membership(client):
    incident_id = "incident-1"
    deps._LOCAL_INCIDENTS[incident_id] = {
        "id": incident_id,
        "workspace_id": WORKSPACE_A,
        "integration_id": "int-a",
        "incident_type": "api_failure",
        "error_detail": "Upstream returned HTTP 500.",
        "diagnosis": "Upstream API returned an error response or connection failure.",
        "risk_level": "MEDIUM",
        "recommended_action": "human_approved_retry",
        "status": "awaiting_approval",
        "outcome_verified": False,
        "created_at": "2026-01-01T00:00:00+00:00",
    }
    before = copy.deepcopy(deps._LOCAL_INCIDENTS[incident_id])
    response = client.post(
        f"/api/v1/reliability/incidents/{incident_id}/recover",
        headers=_auth("owner-b"),
        json={"approved_by_human": True},
    )
    assert response.status_code == 403
    assert deps._LOCAL_INCIDENTS[incident_id] == before


@pytest.fixture()
def checklist_client(api_client, fake_db):
    fake_db.seed(
        "workspace_memberships",
        {"workspace_id": WORKSPACE_A, "user_id": "user-member-a", "role": "member"},
        {"workspace_id": WORKSPACE_A, "user_id": "user-other-a", "role": "member"},
        {"workspace_id": WORKSPACE_A, "user_id": "user-admin-a", "role": "admin"},
        {"workspace_id": WORKSPACE_A, "user_id": "user-owner-a", "role": "owner"},
        {"workspace_id": WORKSPACE_B, "user_id": "user-owner-b", "role": "owner"},
    )
    fake_db.seed(
        "task_checklist_items",
        {
            "id": "item-1",
            "workspace_id": WORKSPACE_A,
            "task_id": "task-1",
            "title": "Original",
            "is_completed": False,
            "position": 0,
            "created_by": "user-member-a",
            "created_at": "2026-01-01T00:00:00+00:00",
        },
    )
    return api_client


def test_checklist_author_can_update_and_delete_own_item(checklist_client):
    updated = checklist_client.patch(
        f"/api/v1/tasks/task-1/checklist/item-1?workspace_id={WORKSPACE_A}",
        headers=_auth("member-a"),
        json={"is_completed": True},
    )
    assert updated.status_code == 200
    assert updated.json()["is_completed"] is True

    deleted = checklist_client.delete(
        f"/api/v1/tasks/task-1/checklist/item-1?workspace_id={WORKSPACE_A}",
        headers=_auth("member-a"),
    )
    assert deleted.status_code == 204


@pytest.mark.parametrize("token", ["other-member-a", "outsider", "owner-b"])
def test_checklist_non_author_or_non_member_cannot_update_or_delete(checklist_client, token):
    updated = checklist_client.patch(
        f"/api/v1/tasks/task-1/checklist/item-1?workspace_id={WORKSPACE_A}",
        headers=_auth(token),
        json={"is_completed": True},
    )
    assert updated.status_code == 403
    deleted = checklist_client.delete(
        f"/api/v1/tasks/task-1/checklist/item-1?workspace_id={WORKSPACE_A}",
        headers=_auth(token),
    )
    assert deleted.status_code == 403


@pytest.mark.parametrize("token", ["admin-a", "owner-a"])
def test_checklist_admin_and_owner_can_manage_author_item(checklist_client, token):
    updated = checklist_client.patch(
        f"/api/v1/tasks/task-1/checklist/item-1?workspace_id={WORKSPACE_A}",
        headers=_auth(token),
        json={"title": "Changed by manager"},
    )
    assert updated.status_code == 200
    assert updated.json()["title"] == "Changed by manager"

    deleted = checklist_client.delete(
        f"/api/v1/tasks/task-1/checklist/item-1?workspace_id={WORKSPACE_A}",
        headers=_auth(token),
    )
    assert deleted.status_code == 204
