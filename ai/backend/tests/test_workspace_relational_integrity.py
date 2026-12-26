"""API-level regression tests for workspace-scoped references (no database)."""

import copy

import pytest
from fastapi.testclient import TestClient

from app.api import deps
from app.api import reliability as reliability_api
from app.api import workflows as workflows_api
from app.main import app
from app.models.auth import UserProfile

WORKSPACE_A = "workspace-a"
WORKSPACE_B = "workspace-b"
LOCAL_STORES = (
    "_LOCAL_INTEGRATIONS",
    "_LOCAL_WORKFLOWS",
    "_LOCAL_WORKFLOW_LOGS",
    "_LOCAL_INCIDENTS",
)


@pytest.fixture()
def client(monkeypatch):
    saved = {name: copy.deepcopy(getattr(deps, name)) for name in LOCAL_STORES}
    for name in LOCAL_STORES:
        getattr(deps, name).clear()

    def _current_user() -> UserProfile:
        return UserProfile(id="user-1", email="user@example.com", full_name="Test User")

    app.dependency_overrides[deps.get_current_user] = _current_user
    monkeypatch.setattr(workflows_api, "require_workspace_membership", lambda workspace_id, user_id: None)
    monkeypatch.setattr(
        workflows_api,
        "require_business_in_workspace",
        lambda business_id, workspace_id: {"id": business_id, "workspace_id": workspace_id},
    )
    monkeypatch.setattr(reliability_api, "require_workspace_membership", lambda workspace_id, user_id: None)
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.pop(deps.get_current_user, None)
        for name, value in saved.items():
            store = getattr(deps, name)
            store.clear()
            if isinstance(store, dict):
                store.update(value)
            else:
                store.extend(value)


def _seed_integration(integration_id: str, workspace_id: str) -> None:
    deps._LOCAL_INTEGRATIONS[integration_id] = {
        "id": integration_id,
        "workspace_id": workspace_id,
    }


def test_incident_accepts_integration_from_same_workspace(client):
    _seed_integration("int-a", WORKSPACE_A)
    response = client.post(
        "/api/v1/reliability/incidents",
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
        json={
            "workspace_id": WORKSPACE_A,
            "integration_id": "missing",
            "incident_type": "api_failure",
            "error_detail": "Upstream returned HTTP 500.",
        },
    )
    assert response.status_code == 404
    assert deps._LOCAL_INCIDENTS == {}


def _workflow_payload(workspace_id: str, integration_id):
    node = {
        "id": "node-1",
        "name": "Send to integration",
        "node_type": "action",
    }
    if integration_id is not None:
        node["integration_id"] = integration_id
    return {
        "workspace_id": workspace_id,
        "business_id": "business-a",
        "name": "Test workflow",
        "trigger_type": "manual",
        "nodes": [node],
    }


def test_workflow_accepts_node_integration_from_same_workspace(client):
    _seed_integration("int-a", WORKSPACE_A)
    response = client.post("/api/v1/workflows", json=_workflow_payload(WORKSPACE_A, "int-a"))
    assert response.status_code == 201
    assert response.json()["nodes"][0]["integration_id"] == "int-a"


def test_workflow_rejects_node_integration_from_another_workspace(client):
    _seed_integration("int-b", WORKSPACE_B)
    response = client.post("/api/v1/workflows", json=_workflow_payload(WORKSPACE_A, "int-b"))
    assert response.status_code == 404
    assert response.json()["detail"] == "Integration not found in this workspace."
    assert deps._LOCAL_WORKFLOWS == {}


def test_workflow_rejects_unknown_node_integration(client):
    response = client.post("/api/v1/workflows", json=_workflow_payload(WORKSPACE_A, "missing"))
    assert response.status_code == 404
    assert deps._LOCAL_WORKFLOWS == {}


def test_workflow_allows_node_without_integration(client):
    response = client.post("/api/v1/workflows", json=_workflow_payload(WORKSPACE_A, None))
    assert response.status_code == 201
    assert response.json()["nodes"][0]["integration_id"] is None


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
