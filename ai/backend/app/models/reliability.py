from typing import List, Literal, Optional
from pydantic import BaseModel, Field

IncidentType = Literal[
    "api_failure",
    "timeout",
    "schema_mismatch",
    "duplicate_transaction",
]

RiskLevel = Literal["LOW", "MEDIUM", "HIGH"]
IncidentStatus = Literal["open", "awaiting_approval", "recovering", "resolved", "failed"]


class IncidentReportRequest(BaseModel):
    workspace_id: str
    integration_id: str
    incident_type: IncidentType
    error_detail: str = Field(min_length=2, max_length=1000)
    http_status: Optional[int] = None


class RecoveryActionRequest(BaseModel):
    approved_by_human: bool = False
    explicit_authorization_code: Optional[str] = None
    expected_business_outcome: str = Field(default="record_synced", min_length=2)


class IncidentResponse(BaseModel):
    id: str
    workspace_id: str
    integration_id: str
    incident_type: IncidentType
    error_detail: str
    diagnosis: str
    risk_level: RiskLevel
    recommended_action: str
    status: IncidentStatus
    outcome_verified: bool = False
    created_at: str
