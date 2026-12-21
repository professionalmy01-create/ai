from datetime import date
from typing import Literal

from pydantic import BaseModel, Field


ProjectStatus = Literal["active", "completed", "archived"]
TaskStatus = Literal["todo", "in_progress", "done"]
TaskPriority = Literal["low", "medium", "high", "urgent"]


class ProjectCreateRequest(BaseModel):
    workspace_id: str
    name: str = Field(min_length=1, max_length=160)
    description: str = ""


class ProjectResponse(BaseModel):
    id: str
    workspace_id: str
    name: str
    description: str = ""
    status: ProjectStatus = "active"
    created_by: str
    created_at: str


class TaskCreateRequest(BaseModel):
    workspace_id: str
    project_id: str
    title: str = Field(min_length=1, max_length=200)
    description: str = ""
    priority: TaskPriority = "medium"
    assignee_id: str | None = None
    due_date: date | None = None


class TaskUpdateRequest(BaseModel):
    status: TaskStatus | None = None
    priority: TaskPriority | None = None
    assignee_id: str | None = None
    due_date: date | None = None


class TaskResponse(BaseModel):
    id: str
    workspace_id: str
    project_id: str
    title: str
    description: str = ""
    status: TaskStatus = "todo"
    priority: TaskPriority = "medium"
    assignee_id: str | None = None
    due_date: date | None = None
    created_by: str
    created_at: str
