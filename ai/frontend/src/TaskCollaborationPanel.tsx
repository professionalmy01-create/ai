import { useCallback, useEffect, useState, type FormEvent } from "react";

type Comment = { id: string; body: string; author_id: string; created_at: string };
type ChecklistItem = { id: string; title: string; is_completed: boolean; position: number };
type Props = { apiBase: string; token: string; workspaceId: string; taskId: string };

async function request<T>(url: string, token: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(init?.headers ?? {}) },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.detail || `Request failed (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export function TaskCollaborationPanel({ apiBase, token, workspaceId, taskId }: Props) {
  const query = `workspace_id=${encodeURIComponent(workspaceId)}`;
  const [comments, setComments] = useState<Comment[]>([]);
  const [items, setItems] = useState<ChecklistItem[]>([]);
  const [commentBody, setCommentBody] = useState("");
  const [itemTitle, setItemTitle] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try {
      const [commentRows, checklistRows] = await Promise.all([
        request<Comment[]>(`${apiBase}/tasks/${taskId}/comments?${query}`, token),
        request<ChecklistItem[]>(`${apiBase}/tasks/${taskId}/checklist?${query}`, token),
      ]);
      setComments(commentRows);
      setItems(checklistRows);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load task collaboration.");
    }
  }, [apiBase, token, taskId, query]);

  useEffect(() => { void load(); }, [load]);

  async function addComment(event: FormEvent) {
    event.preventDefault();
    if (!commentBody.trim()) return;
    setBusy(true); setError("");
    try {
      await request<Comment>(`${apiBase}/tasks/${taskId}/comments`, token, {
        method: "POST", body: JSON.stringify({ workspace_id: workspaceId, body: commentBody.trim() }),
      });
      setCommentBody(""); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not add comment."); }
    finally { setBusy(false); }
  }

  async function addItem(event: FormEvent) {
    event.preventDefault();
    if (!itemTitle.trim()) return;
    setBusy(true); setError("");
    try {
      await request<ChecklistItem>(`${apiBase}/tasks/${taskId}/checklist`, token, {
        method: "POST", body: JSON.stringify({ workspace_id: workspaceId, title: itemTitle.trim() }),
      });
      setItemTitle(""); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not add checklist item."); }
    finally { setBusy(false); }
  }

  async function toggleItem(item: ChecklistItem) {
    setBusy(true); setError("");
    try {
      await request<ChecklistItem>(`${apiBase}/tasks/${taskId}/checklist/${item.id}?${query}`, token, {
        method: "PATCH", body: JSON.stringify({ is_completed: !item.is_completed }),
      });
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update checklist item."); }
    finally { setBusy(false); }
  }

  async function deleteItem(item: ChecklistItem) {
    setBusy(true); setError("");
    try {
      await request<void>(`${apiBase}/tasks/${taskId}/checklist/${item.id}?${query}`, token, { method: "DELETE" });
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not delete checklist item."); }
    finally { setBusy(false); }
  }

  return <div className="mt-3 grid gap-4 rounded-lg border border-slate-800 bg-slate-950/60 p-4 md:grid-cols-2">
    {error && <p role="alert" className="md:col-span-2 text-xs text-rose-300">{error}</p>}
    <section>
      <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Checklist · {items.filter(item => item.is_completed).length}/{items.length}</h4>
      <form onSubmit={addItem} className="mb-3 flex gap-2">
        <input aria-label="Checklist item" className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs" maxLength={240} value={itemTitle} onChange={event => setItemTitle(event.target.value)} placeholder="Add checklist item" />
        <button className="rounded-lg bg-indigo-600 px-3 py-2 text-xs text-white" disabled={busy || !itemTitle.trim()}>Add</button>
      </form>
      {items.length === 0 ? <p className="text-xs text-slate-500">No checklist items.</p> : <ul className="space-y-2">
        {items.map(item => <li key={item.id} className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={item.is_completed} disabled={busy} onChange={() => void toggleItem(item)} aria-label={`Complete ${item.title}`} />
          <span className={item.is_completed ? "flex-1 text-slate-500 line-through" : "flex-1"}>{item.title}</span>
          <button type="button" disabled={busy} onClick={() => void deleteItem(item)} className="text-rose-400 hover:text-rose-300">Remove</button>
        </li>)}
      </ul>}
    </section>
    <section>
      <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Comments · {comments.length}</h4>
      <form onSubmit={addComment} className="mb-3 space-y-2">
        <textarea aria-label="Write a comment" className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs" rows={2} maxLength={5000} value={commentBody} onChange={event => setCommentBody(event.target.value)} placeholder="Write a comment for your workspace..." />
        <button className="rounded-lg bg-indigo-600 px-3 py-2 text-xs text-white" disabled={busy || !commentBody.trim()}>Post comment</button>
      </form>
      {comments.length === 0 ? <p className="text-xs text-slate-500">No comments yet.</p> : <ul className="max-h-48 space-y-2 overflow-y-auto">
        {comments.map(comment => <li key={comment.id} className="rounded-lg border border-slate-800 p-2">
          <p className="whitespace-pre-wrap text-xs">{comment.body}</p>
          <p className="mt-1 text-[10px] text-slate-500">{new Date(comment.created_at).toLocaleString()}</p>
        </li>)}
      </ul>}
    </section>
  </div>;
}
