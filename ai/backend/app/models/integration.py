from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field

IntegrationType = Literal[
    "rest_api",
    "webhook",
    "crm",
    "billing",
    "payment_gateway",
    "inventory",
    "booking",
    "ecommerce",
    "communication",
    "custom_api",
]

AuthType = Literal["none", "api_key", "bearer_token", "basic_auth", "oauth2_client_credentials", "hmac_webhook"]


class AuthConfigInput(BaseModel):
    auth_type: AuthType = "none"
    header_name: Optional[str] = "Authorization"
    secret_value: Optional[str] = None


class DataMappingRule(BaseModel):
    source_field: str
    target_field: str
    required: bool = False
    default_value: Optional[str] = None


class IntegrationCreateRequest(BaseModel):
    workspace_id: str
    business_id: str
    name: str = Field(min_length=2, max_length=120)
    integration_type: IntegrationType
    base_url: str = Field(min_length=4, max_length=500)
    endpoints: List[str] = Field(default_factory=list)
    auth_config: AuthConfigInput = Field(default_factory=AuthConfigInput)
    data_mappings: List[DataMappingRule] = Field(default_factory=list)
    is_demo: bool = False


class IntegrationResponse(BaseModel):
    id: str
    workspace_id: str
    business_id: str
    name: str
    integration_type: IntegrationType
    base_url: str
    endpoints: List[str]
    auth_type: AuthType
    has_credentials: bool
    data_mappings: List[DataMappingRule]
    health_status: Literal["healthy", "degraded", "failing", "untested"]
    last_error: Optional[str] = None
    is_demo: bool
    created_at: str


class ConnectionTestResponse(BaseModel):
    integration_id: str
    success: bool
    status_code: Optional[int] = None
    latency_ms: int
    message: str
    is_demo: bool
    tested_at: str
