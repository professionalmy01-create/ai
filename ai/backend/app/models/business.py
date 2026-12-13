from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class BusinessModuleConfig(BaseModel):
    customer_management: bool = False
    product_service: bool = False
    order_management: bool = False
    billing: bool = False
    inventory: bool = False
    booking: bool = False
    notifications: bool = True


class BusinessConfiguration(BaseModel):
    departments: List[str] = Field(default_factory=list)
    modules: BusinessModuleConfig = Field(default_factory=BusinessModuleConfig)
    custom_settings: Dict[str, Any] = Field(default_factory=dict)


class BusinessTemplate(BaseModel):
    id: str
    name: str
    industry: str
    business_type: str
    description: str
    suggested_objectives: List[str]
    suggested_modules: BusinessModuleConfig
    suggested_departments: List[str]
    suggested_integrations: List[str]
    suggested_workflows: List[str]
    operational_settings: Dict[str, Any] = Field(default_factory=dict)


class BusinessCreateRequest(BaseModel):
    workspace_id: str
    name: str = Field(min_length=2, max_length=120)
    description: str = Field(default="", max_length=1000)
    industry: str = Field(min_length=2, max_length=80)
    business_type: str = Field(min_length=2, max_length=80)
    objectives: List[str] = Field(default_factory=list)
    template_id: Optional[str] = None
    configuration: Optional[BusinessConfiguration] = None


class BusinessUpdateConfigRequest(BaseModel):
    configuration: BusinessConfiguration


class BusinessResponse(BaseModel):
    id: str
    workspace_id: str
    name: str
    description: str
    industry: str
    business_type: str
    objectives: List[str]
    template_id: Optional[str]
    configuration: BusinessConfiguration
    created_at: str
