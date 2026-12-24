import React, { useCallback, useEffect, useState, type FormEvent } from "react";
import { TaskCollaborationPanel } from "./TaskCollaborationPanel";

type Workspace = { id: string; name: string };
type Project = {
  id: string; workspace_id: string; name: string; description: string;
  status: "active" | "completed" | "archived"; created_at: string;
};
type Task = {
  id: string; workspace_id: string; project_id: string; title: string;
  description: string; status: "todo" | "in_progress" | "done";
  priority: "low" | "medium" | "high" | "urgent"; due_date: string | null;
};
type Props = { section: "Projects" | "My Tasks"; apiBase: string; token: string; workspace?: Workspace };

async function api<T>(url: string, token: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(init?.headers ?? {}) },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.detail || `Request failed (${response.status})`);
  }
  return response.json() as Promise<T>;
}

const fieldClass = "w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm";
const buttonClass = "rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50";

export function ProjectsTasksPanel({ section, apiBase, token, workspace }: Props) {
  const workspaceId = workspace?.id ?? "";
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [projectName, setProjectName] = useState("");
  const [projectDescription, setProjectDescription] = useState("");
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDescription, setTaskDescription] = useState("");
  const [taskProjectId, setTaskProjectId] = useState("");
  const [taskPriority, setTaskPriority] = useState<Task["priority"]>("medium");
  const [taskDueDate, setTaskDueDate] = useState("");
  const [filterProject, setFilterProject] = useState("all");
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    if (!workspaceId) { setProjects([]); setTasks([]); return; }
    setError("");
    try {
      const [projectRows, taskRows] = await Promise.all([
        api<Project[]>(`${apiBase}/projects?workspace_id=${encodeURIComponent(workspaceId)}`, token),
        api<Task[]>(`${apiBase}/tasks?workspace_id=${encodeURIComponent(workspaceId)}`, token),
      ]);
      setProjects(projectRows);
      setTasks(taskRows);
      setTaskProjectId(current => projectRows.some(project => project.id === current) ? current : (projectRows[0]?.id ?? ""));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load workspace projects and tasks.");
    }
  }, [apiBase, token, workspaceId]);

  useEffect(() => { void load(); }, [load]);

  async function createProject(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId || !projectName.trim()) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await api<Project>(`${apiBase}/projects`, token, {
        method: "POST",
        body: JSON.stringify({ workspace_id: workspaceId, name: projectName.trim(), description: projectDescription.trim() }),
      });
      setProjectName(""); setProjectDescription(""); setNotice("Project created."); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not create project."); }
    finally { setBusy(false); }
  }

  async function createTask(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId || !taskProjectId || !taskTitle.trim()) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await api<Task>(`${apiBase}/tasks`, token, {
        method: "POST",
        body: JSON.stringify({
          workspace_id: workspaceId, project_id: taskProjectId, title: taskTitle.trim(),
          description: taskDescription.trim(), priority: taskPriority, due_date: taskDueDate || null,
        }),
      });
      setTaskTitle(""); setTaskDescription(""); setTaskDueDate(""); setNotice("Task created."); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not create task."); }
    finally { setBusy(false); }
  }

  async function updateTask(task: Task, status: Task["status"]) {
    setBusy(true); setError(""); setNotice("");
    try {
      await api<Task>(`${apiBase}/tasks/${task.id}?workspace_id=${encodeURIComponent(workspaceId)}`, token, {
        method: "PATCH", body: JSON.stringify({ status }),
      });
      setNotice("Task status updated."); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update task."); }
    finally { setBusy(false); }
  }

  if (!workspace) return <section className="rounded-xl border border-slate-800 p-5 text-sm text-slate-400">Create or select a workspace to manage projects and tasks.</section>;

  const visibleTasks = tasks.filter(task =>
    (section === "Projects" ? filterProject === "all" || task.project_id === filterProject : task.status !== "done")
  );

  return <div className="max-w-5xl space-y-5">
    {error && <p role="alert" className="rounded-lg border border-rose-800 bg-rose-950/40 p-3 text-sm text-rose-300">{error}</p>}
    {notice && <p role="status" className="rounded-lg border border-emerald-800 bg-emerald-950/40 p-3 text-sm text-emerald-300">{notice}</p>}
    {section === "Projects" && <>
      <section className="rounded-xl border border-slate-800 bg-slate-900/50 p-5">
        <h3 className="mb-3 text-base font-semibold">Create project</h3>
        <form onSubmit={createProject} className="grid gap-3 md:grid-cols-2">
          <input className={fieldClass} required maxLength={160} value={projectName} onChange={event => setProjectName(event.target.value)} placeholder="Project name" />
          <input className={fieldClass} value={projectDescription} onChange={event => setProjectDescription(event.target.value)} placeholder="Short description" />
          <button className={buttonClass} disabled={busy || !projectName.trim()}>Create project</button>
        </form>
      </section>
      <section className="rounded-xl border border-slate-800 bg-slate-900/50 p-5">
        <h3 className="mb-3 text-base font-semibold">Workspace projects</h3>
        {projects.length === 0 ? <p className="text-sm text-slate-400">No projects yet. Create the first project above.</p> :
          <div className="grid gap-3 md:grid-cols-2">{projects.map(project => <article key={project.id} className="rounded-lg border border-slate-800 p-4">
            <div className="flex items-start justify-between gap-3"><h4 className="font-medium">{project.name}</h4><span className="rounded bg-slate-800 px-2 py-1 text-xs">{project.status}</span></div>
            {project.description && <p className="mt-2 text-sm text-slate-400">{project.description}</p>}
            <p className="mt-3 text-xs text-slate-500">{tasks.filter(task => task.project_id === project.id).length} tasks</p>
          </article>)}</div>}
      </section>
    </>}
    <section className="rounded-xl border border-slate-800 bg-slate-900/50 p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-base font-semibold">{section === "My Tasks" ? "Open tasks" : "Project tasks"}</h3>
        {section === "Projects" && <select aria-label="Filter tasks by project" className={fieldClass + " max-w-xs"} value={filterProject} onChange={event => setFilterProject(event.target.value)}>
          <option value="all">All projects</option>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>}
      </div>
      {section === "Projects" && <form onSubmit={createTask} className="mb-5 grid gap-3 md:grid-cols-2">
        <input className={fieldClass} required maxLength={200} value={taskTitle} onChange={event => setTaskTitle(event.target.value)} placeholder="Task title" />
        <select className={fieldClass} required value={taskProjectId} onChange={event => setTaskProjectId(event.target.value)}>
          <option value="">Select project</option>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
        <input className={fieldClass} value={taskDescription} onChange={event => setTaskDescription(event.target.value)} placeholder="Task description" />
        <div className="grid grid-cols-2 gap-3">
          <select className={fieldClass} value={taskPriority} onChange={event => setTaskPriority(event.target.value as Task["priority"])}>
            <option value="low">Low priority</option><option value="medium">Medium priority</option><option value="high">High priority</option><option value="urgent">Urgent</option>
          </select>
          <input className={fieldClass} type="date" value={taskDueDate} onChange={event => setTaskDueDate(event.target.value)} />
        </div>
        <button className={buttonClass} disabled={busy || !projects.length || !taskTitle.trim()}>Add task</button>
      </form>}
      {visibleTasks.length === 0 ? <p className="text-sm text-slate-400">No tasks to show.</p> :
        <div className="space-y-2">{visibleTasks.map(task => <React.Fragment key={task.id}><article className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 p-3">
          <div className="min-w-0"><p className="text-sm font-medium">{task.title}</p><p className="mt-1 text-xs text-slate-500">{projects.find(project => project.id === task.project_id)?.name ?? "Project"} · {task.priority}{task.due_date ? ` · Due ${task.due_date}` : ""}</p>{task.description && <p className="mt-1 text-xs text-slate-400">{task.description}</p>}</div>
          <div className="flex items-center gap-2">
            <select aria-label={`Status for ${task.title}`} disabled={busy} className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs" value={task.status} onChange={event => void updateTask(task, event.target.value as Task["status"])}>
              <option value="todo">To do</option><option value="in_progress">In progress</option><option value="done">Done</option>
            </select>
            <button type="button" onClick={() => setExpandedTaskId(current => current === task.id ? null : task.id)} className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-300">
              {expandedTaskId === task.id ? "Hide details" : "Comments & checklist"}
            </button>
          </div>
        </article>
        {expandedTaskId === task.id && <TaskCollaborationPanel apiBase={apiBase} token={token} workspaceId={workspaceId} taskId={task.id} />}
      </React.Fragment>)}</div>}
    </section>
  </div>;
}
