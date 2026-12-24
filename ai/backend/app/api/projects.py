from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.api.deps import get_current_user
from app.core.database import (
    _require_collaboration_item_manager,
    get_supabase_admin,
    require_workspace_membership,
)
from app.models.auth import UserProfile
from app.models.projects import (
    ProjectCreateRequest, ProjectResponse, TaskCreateRequest,
    TaskResponse, TaskUpdateRequest, TaskCommentCreateRequest,
    TaskCommentResponse, ChecklistItemCreateRequest,
    ChecklistItemUpdateRequest, ChecklistItemResponse,
)

router = APIRouter()


@router.get("/projects", response_model=list[ProjectResponse])
def list_projects(
    workspace_id: str = Query(...),
    current_user: UserProfile = Depends(get_current_user),
):
    require_workspace_membership(workspace_id, current_user.id)
    try:
        rows = (get_supabase_admin().table("projects").select("*")
                .eq("workspace_id", workspace_id).order("created_at", desc=True)
                .execute().data or [])
        return rows
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not load projects.") from exc


@router.post("/projects", response_model=ProjectResponse, status_code=status.HTTP_201_CREATED)
def create_project(
    payload: ProjectCreateRequest,
    current_user: UserProfile = Depends(get_current_user),
):
    require_workspace_membership(payload.workspace_id, current_user.id)
    try:
        rows = (get_supabase_admin().table("projects").insert({
            "workspace_id": payload.workspace_id,
            "name": payload.name.strip(),
            "description": payload.description,
            "created_by": current_user.id,
        }).execute().data or [])
        if not rows:
            raise RuntimeError("Project insert returned no record")
        return rows[0]
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not create project.") from exc


@router.get("/tasks", response_model=list[TaskResponse])
def list_tasks(
    workspace_id: str = Query(...),
    project_id: str | None = Query(default=None),
    current_user: UserProfile = Depends(get_current_user),
):
    require_workspace_membership(workspace_id, current_user.id)
    try:
        query = (get_supabase_admin().table("tasks").select("*")
                 .eq("workspace_id", workspace_id))
        if project_id:
            query = query.eq("project_id", project_id)
        return query.order("created_at", desc=True).execute().data or []
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not load tasks.") from exc


@router.post("/tasks", response_model=TaskResponse, status_code=status.HTTP_201_CREATED)
def create_task(
    payload: TaskCreateRequest,
    current_user: UserProfile = Depends(get_current_user),
):
    require_workspace_membership(payload.workspace_id, current_user.id)
    db = get_supabase_admin()
    try:
        project = (db.table("projects").select("id,workspace_id")
                   .eq("id", payload.project_id).eq("workspace_id", payload.workspace_id)
                   .limit(1).execute().data or [])
        if not project:
            raise HTTPException(status_code=404, detail="Project not found in this workspace.")
        if payload.assignee_id:
            require_workspace_membership(payload.workspace_id, payload.assignee_id)
        record = payload.model_dump(mode="json")
        record.update({"title": payload.title.strip(), "created_by": current_user.id})
        rows = db.table("tasks").insert(record).execute().data or []
        if not rows:
            raise RuntimeError("Task insert returned no record")
        return rows[0]
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not create task.") from exc


@router.patch("/tasks/{task_id}", response_model=TaskResponse)
def update_task(
    task_id: str,
    payload: TaskUpdateRequest,
    workspace_id: str = Query(...),
    current_user: UserProfile = Depends(get_current_user),
):
    require_workspace_membership(workspace_id, current_user.id)
    changes = payload.model_dump(exclude_unset=True, mode="json")
    if not changes:
        raise HTTPException(status_code=422, detail="Provide at least one task field to update.")
    if "assignee_id" in changes and changes["assignee_id"]:
        require_workspace_membership(workspace_id, changes["assignee_id"])
    try:
        rows = (get_supabase_admin().table("tasks").update(changes)
                .eq("id", task_id).eq("workspace_id", workspace_id)
                .execute().data or [])
        if not rows:
            raise HTTPException(status_code=404, detail="Task not found in this workspace.")
        return rows[0]
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not update task.") from exc


@router.get("/tasks/{task_id}/comments", response_model=list[TaskCommentResponse])
def list_task_comments(
    task_id: str,
    workspace_id: str = Query(...),
    current_user: UserProfile = Depends(get_current_user),
):
    require_workspace_membership(workspace_id, current_user.id)
    db = get_supabase_admin()
    try:
        task = (db.table("tasks").select("id").eq("id", task_id)
                .eq("workspace_id", workspace_id).limit(1).execute().data or [])
        if not task:
            raise HTTPException(status_code=404, detail="Task not found in this workspace.")
        return (db.table("task_comments").select("*").eq("task_id", task_id)
                .eq("workspace_id", workspace_id).order("created_at").execute().data or [])
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not load task comments.") from exc


@router.post("/tasks/{task_id}/comments", response_model=TaskCommentResponse,
             status_code=status.HTTP_201_CREATED)
def create_task_comment(
    task_id: str,
    payload: TaskCommentCreateRequest,
    current_user: UserProfile = Depends(get_current_user),
):
    require_workspace_membership(payload.workspace_id, current_user.id)
    db = get_supabase_admin()
    try:
        task = (db.table("tasks").select("id").eq("id", task_id)
                .eq("workspace_id", payload.workspace_id).limit(1).execute().data or [])
        if not task:
            raise HTTPException(status_code=404, detail="Task not found in this workspace.")
        rows = (db.table("task_comments").insert({
            "workspace_id": payload.workspace_id,
            "task_id": task_id,
            "author_id": current_user.id,
            "body": payload.body.strip(),
        }).execute().data or [])
        if not rows:
            raise RuntimeError("Comment insert returned no record")
        return rows[0]
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not add task comment.") from exc


@router.get("/tasks/{task_id}/checklist", response_model=list[ChecklistItemResponse])
def list_task_checklist(
    task_id: str,
    workspace_id: str = Query(...),
    current_user: UserProfile = Depends(get_current_user),
):
    require_workspace_membership(workspace_id, current_user.id)
    db = get_supabase_admin()
    try:
        task = (db.table("tasks").select("id").eq("id", task_id)
                .eq("workspace_id", workspace_id).limit(1).execute().data or [])
        if not task:
            raise HTTPException(status_code=404, detail="Task not found in this workspace.")
        return (db.table("task_checklist_items").select("*").eq("task_id", task_id)
                .eq("workspace_id", workspace_id).order("position").execute().data or [])
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not load task checklist.") from exc


@router.post("/tasks/{task_id}/checklist", response_model=ChecklistItemResponse,
             status_code=status.HTTP_201_CREATED)
def create_task_checklist_item(
    task_id: str,
    payload: ChecklistItemCreateRequest,
    current_user: UserProfile = Depends(get_current_user),
):
    require_workspace_membership(payload.workspace_id, current_user.id)
    db = get_supabase_admin()
    try:
        task = (db.table("tasks").select("id").eq("id", task_id)
                .eq("workspace_id", payload.workspace_id).limit(1).execute().data or [])
        if not task:
            raise HTTPException(status_code=404, detail="Task not found in this workspace.")
        existing = (db.table("task_checklist_items").select("position")
                    .eq("task_id", task_id).eq("workspace_id", payload.workspace_id)
                    .order("position", desc=True).limit(1).execute().data or [])
        position = (existing[0]["position"] + 1) if existing else 0
        rows = (db.table("task_checklist_items").insert({
            "workspace_id": payload.workspace_id, "task_id": task_id,
            "title": payload.title.strip(), "position": position,
            "created_by": current_user.id,
        }).execute().data or [])
        if not rows:
            raise RuntimeError("Checklist insert returned no record")
        return rows[0]
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not add checklist item.") from exc


@router.patch("/tasks/{task_id}/checklist/{item_id}", response_model=ChecklistItemResponse)
def update_task_checklist_item(
    task_id: str,
    item_id: str,
    payload: ChecklistItemUpdateRequest,
    workspace_id: str = Query(...),
    current_user: UserProfile = Depends(get_current_user),
):
    require_workspace_membership(workspace_id, current_user.id)
    changes = payload.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(status_code=422, detail="Provide a checklist field to update.")
    if any(value is None for value in changes.values()):
        raise HTTPException(status_code=422, detail="Checklist fields cannot be null.")
    if "title" in changes:
        changes["title"] = changes["title"].strip()
        if not changes["title"]:
            raise HTTPException(status_code=422, detail="Checklist title cannot be empty.")
    db = get_supabase_admin()
    try:
        existing = (db.table("task_checklist_items").select("created_by")
                    .eq("id", item_id).eq("task_id", task_id)
                    .eq("workspace_id", workspace_id).limit(1).execute().data or [])
        if not existing:
            raise HTTPException(status_code=404, detail="Checklist item not found.")
        _require_collaboration_item_manager(db, workspace_id, current_user.id, existing[0]["created_by"])
        rows = (db.table("task_checklist_items").update(changes)
                .eq("id", item_id).eq("task_id", task_id)
                .eq("workspace_id", workspace_id).execute().data or [])
        if not rows:
            raise HTTPException(status_code=404, detail="Checklist item not found.")
        return rows[0]
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not update checklist item.") from exc


@router.delete("/tasks/{task_id}/checklist/{item_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_task_checklist_item(
    task_id: str,
    item_id: str,
    workspace_id: str = Query(...),
    current_user: UserProfile = Depends(get_current_user),
):
    require_workspace_membership(workspace_id, current_user.id)
    db = get_supabase_admin()
    try:
        existing = (db.table("task_checklist_items").select("created_by")
                    .eq("id", item_id).eq("task_id", task_id)
                    .eq("workspace_id", workspace_id).limit(1).execute().data or [])
        if not existing:
            raise HTTPException(status_code=404, detail="Checklist item not found.")
        _require_collaboration_item_manager(db, workspace_id, current_user.id, existing[0]["created_by"])
        rows = (db.table("task_checklist_items").delete().select("id")
                .eq("id", item_id).eq("task_id", task_id)
                .eq("workspace_id", workspace_id).execute().data or [])
        if not rows:
            raise HTTPException(status_code=404, detail="Checklist item not found.")
        return None
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not delete checklist item.") from exc
