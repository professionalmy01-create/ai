from datetime import datetime, timezone
import uuid
from typing import Any, Dict, List

from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.api.deps import _LOCAL_INTEGRATIONS, _LOCAL_WORKFLOWS, _LOCAL_WORKFLOW_LOGS, get_current_user
from app.core.database import require_business_in_workspace, require_workspace_membership
from app.models.auth import UserProfile
from app.models.workflow import (
    WorkflowCondition,
    WorkflowCreateRequest,
    WorkflowExecuteRequest,
    WorkflowExecutionLog,
    WorkflowResponse,
)

router = APIRouter()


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
    require_workspace_membership(workspace_id, current_user.id)
    return [
        WorkflowResponse(**workflow)
        for workflow in _LOCAL_WORKFLOWS.values()
        if workflow["workspace_id"] == workspace_id
    ]


@router.post("", response_model=WorkflowResponse, status_code=status.HTTP_201_CREATED)
def create_workflow(
    payload: WorkflowCreateRequest,
    current_user: UserProfile = Depends(get_current_user),
):
    require_workspace_membership(payload.workspace_id, current_user.id)
    require_business_in_workspace(payload.business_id, payload.workspace_id)

    # Integration references are optional, but any supplied reference must
    # resolve to an integration owned by the same workspace.
    for node in payload.nodes:
        if not node.integration_id:
            continue
        integration = _LOCAL_INTEGRATIONS.get(node.integration_id)
        if not integration or integration["workspace_id"] != payload.workspace_id:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Integration not found in this workspace.",
            )

    workflow_id = str(uuid.uuid4())
    record = {
        "id": workflow_id,
        "workspace_id": payload.workspace_id,
        "business_id": payload.business_id,
        "name": payload.name,
        "version": 1,
        "trigger_type": payload.trigger_type,
        "nodes": [node.model_dump() for node in payload.nodes],
        "is_active": True,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    _LOCAL_WORKFLOWS[workflow_id] = record
    return WorkflowResponse(**record)


@router.post("/{workflow_id}/execute", response_model=WorkflowExecutionLog)
def execute_workflow(
    workflow_id: str,
    body: WorkflowExecuteRequest,
    current_user: UserProfile = Depends(get_current_user),
):
    workflow = _LOCAL_WORKFLOWS.get(workflow_id)
    if not workflow:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workflow not found.")
    require_workspace_membership(workflow["workspace_id"], current_user.id)

    steps_executed: List[Dict[str, Any]] = []
    overall_status = "succeeded"

    for node in workflow["nodes"]:
        if node["node_type"] == "condition" and node.get("condition"):
            condition = WorkflowCondition(**node["condition"])
            passed = _evaluate_condition(condition, body.payload)
            steps_executed.append({"node_id": node["id"], "type": "condition", "passed": passed})
            if not passed:
                overall_status = "skipped"
                break
        elif node["node_type"] == "trigger":
            steps_executed.append({"node_id": node["id"], "type": "trigger", "status": "accepted"})
        else:
            # Do not report placeholder action nodes as successful executions.
            steps_executed.append({
                "node_id": node["id"],
                "type": node["node_type"],
                "status": "unsupported",
                "message": "Action execution is not implemented in this release.",
            })
            overall_status = "failed"
            break

    log_record = {
        "id": str(uuid.uuid4()),
        "workflow_id": workflow_id,
        "workspace_id": workflow["workspace_id"],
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
    workflow = _LOCAL_WORKFLOWS.get(workflow_id)
    if not workflow:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workflow not found.")
    require_workspace_membership(workflow["workspace_id"], current_user.id)
    return [
        WorkflowExecutionLog(**log)
        for log in _LOCAL_WORKFLOW_LOGS
        if log["workflow_id"] == workflow_id
    ]
