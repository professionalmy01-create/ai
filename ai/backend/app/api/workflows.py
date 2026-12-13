from datetime import datetime, timezone
import uuid
from typing import Any, Dict, List
from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.api.deps import (
    _LOCAL_MEMBERSHIPS,
    _LOCAL_WORKFLOWS,
    _LOCAL_WORKFLOW_LOGS,
    get_current_user,
)
from app.models.auth import UserProfile
from app.models.workflow import (
    WorkflowCondition,
    WorkflowCreateRequest,
    WorkflowExecuteRequest,
    WorkflowExecutionLog,
    WorkflowResponse,
)

router = APIRouter()


def _require_workspace_membership(workspace_id: str, user_id: str) -> None:
    if not any(
        m["workspace_id"] == workspace_id and m["user_id"] == user_id
        for m in _LOCAL_MEMBERSHIPS
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied: you are not a member of this workspace.",
        )


def _evaluate_condition(cond: WorkflowCondition, payload: Dict[str, Any]) -> bool:
    """Deterministic condition evaluator. Never executes arbitrary user-supplied code."""
    actual = payload.get(cond.field)
    if cond.operator == "eq":
        return actual == cond.value
    if cond.operator == "neq":
        return actual != cond.value
    if cond.operator == "gt":
        return actual is not None and actual > cond.value
    if cond.operator == "lt":
        return actual is not None and actual < cond.value
    if cond.operator == "contains":
        return actual is not None and str(cond.value) in str(actual)
    return False


@router.get("", response_model=List[WorkflowResponse])
def list_workflows(
    workspace_id: str = Query(...),
    current_user: UserProfile = Depends(get_current_user),
):
    _require_workspace_membership(workspace_id, current_user.id)
    return [
        WorkflowResponse(**w)
        for w in _LOCAL_WORKFLOWS.values()
        if w["workspace_id"] == workspace_id
    ]


@router.post("", response_model=WorkflowResponse, status_code=status.HTTP_201_CREATED)
def create_workflow(
    payload: WorkflowCreateRequest,
    current_user: UserProfile = Depends(get_current_user),
):
    _require_workspace_membership(payload.workspace_id, current_user.id)
    wf_id = str(uuid.uuid4())
    record = {
        "id": wf_id,
        "workspace_id": payload.workspace_id,
        "business_id": payload.business_id,
        "name": payload.name,
        "version": 1,
        "trigger_type": payload.trigger_type,
        "nodes": [n.model_dump() for n in payload.nodes],
        "is_active": True,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    _LOCAL_WORKFLOWS[wf_id] = record
    return WorkflowResponse(**record)


@router.post("/{workflow_id}/execute", response_model=WorkflowExecutionLog)
def execute_workflow(
    workflow_id: str,
    body: WorkflowExecuteRequest,
    current_user: UserProfile = Depends(get_current_user),
):
    wf = _LOCAL_WORKFLOWS.get(workflow_id)
    if not wf:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workflow not found.")
    _require_workspace_membership(wf["workspace_id"], current_user.id)

    steps_executed: List[Dict[str, Any]] = []
    overall_status = "succeeded"

    for node in wf["nodes"]:
        if node["node_type"] == "condition" and node.get("condition"):
            cond = WorkflowCondition(**node["condition"])
            passed = _evaluate_condition(cond, body.payload)
            steps_executed.append({"node_id": node["id"], "type": "condition", "passed": passed})
            if not passed:
                overall_status = "skipped"
                break
        else:
            steps_executed.append({"node_id": node["id"], "type": node["node_type"], "status": "ok"})

    log_record = {
        "id": str(uuid.uuid4()),
        "workflow_id": workflow_id,
        "workspace_id": wf["workspace_id"],
        "status": overall_status,
        "steps_executed": steps_executed,
        "executed_at": datetime.now(timezone.utc).isoformat(),
    }
    _LOCAL_WORKFLOW_LOGS.append(log_record)
    return WorkflowExecutionLog(**log_record)


@router.get("/{workflow_id}/logs", response_model=List[WorkflowExecutionLog])
def get_workflow_logs(
    workflow_id: str,
    current_user: UserProfile = Depends(get_current_user),
):
    wf = _LOCAL_WORKFLOWS.get(workflow_id)
    if not wf:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workflow not found.")
    _require_workspace_membership(wf["workspace_id"], current_user.id)
    return [
        WorkflowExecutionLog(**log)
        for log in _LOCAL_WORKFLOW_LOGS
        if log["workflow_id"] == workflow_id
    ]
