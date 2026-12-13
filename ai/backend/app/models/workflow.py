from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field

TriggerType = Literal["manual", "webhook", "schedule", "event"]
ConditionOperator = Literal["eq", "neq", "gt", "lt", "contains"]


class WorkflowCondition(BaseModel):
    field: str
    operator: ConditionOperator
    value: Any


class WorkflowNode(BaseModel):
    id: str
    name: str
    node_type: Literal["trigger", "condition", "action"]
    integration_id: Optional[str] = None
    action_endpoint: Optional[str] = None
    condition: Optional[WorkflowCondition] = None
    timeout_seconds: int = Field(default=10, ge=1, le=60)
    max_retries: int = Field(default=2, ge=0, le=5)


class WorkflowCreateRequest(BaseModel):
    workspace_id: str
    business_id: str
    name: str = Field(min_length=2, max_length=120)
    trigger_type: TriggerType = "manual"
    nodes: List[WorkflowNode] = Field(default_factory=list)


class WorkflowResponse(BaseModel):
    id: str
    workspace_id: str
    business_id: str
    name: str
    version: int
    trigger_type: TriggerType
    nodes: List[WorkflowNode]
    is_active: bool
    created_at: str


class WorkflowExecuteRequest(BaseModel):
    payload: Dict[str, Any] = Field(default_factory=dict)


class WorkflowExecutionLog(BaseModel):
    id: str
    workflow_id: str
    workspace_id: str
    status: Literal["succeeded", "failed", "skipped"]
    steps_executed: List[Dict[str, Any]]
    executed_at: str
