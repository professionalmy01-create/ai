import { useEffect, useState, type FormEvent, type ReactNode } from "react";

type Workspace = { id: string; name: string };
type Business = { id: string; name: string };
type Props = {
  section: string;
  apiBase: string;
  token: string;
  workspace: Workspace | undefined;
  businesses: Business[];
};

async function request<T>(url: string, token: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...(init?.headers ?? {}),
    },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.detail || `Request failed (${response.status})`);
  }
  return response.json() as Promise<T>;
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <section className="rounded-xl border border-slate-800 bg-slate-900/50 p-5">
    <h3 className="mb-4 text-base font-semibold">{title}</h3>{children}
  </section>;
}

export function FeaturePanel({ section, apiBase, token, workspace, businesses }: Props) {
  const [items, setItems] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>(null);
  const [name, setName] = useState("");
  const [businessId, setBusinessId] = useState("");
  const [baseUrl, setBaseUrl] = useState("https://example.com");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const workspaceId = workspace?.id ?? "";

  async function load() {
    if (!workspaceId) return;
    setError("");
    try {
      if (section === "Analytics" || section === "Overview") {
        setSummary(await request(`${apiBase}/dashboard/summary?workspace_id=${encodeURIComponent(workspaceId)}`, token));
      } else if (section === "Integrations" || section === "Monitoring") {
        setItems(await request(`${apiBase}/integrations?workspace_id=${encodeURIComponent(workspaceId)}`, token));
      } else if (section === "Workflows" || section === "Automation") {
        setItems(await request(`${apiBase}/workflows?workspace_id=${encodeURIComponent(workspaceId)}`, token));
      } else {
        setItems(await request(`${apiBase}/reliability/incidents?workspace_id=${encodeURIComponent(workspaceId)}`, token));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load this section.");
    }
  }

  useEffect(() => { void load(); }, [section, workspaceId, token]);

  async function createIntegration(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId || !businessId || !name.trim()) return;
    setBusy(true); setError(""); setMessage("");
    try {
      await request(`${apiBase}/integrations`, token, {
        method: "POST",
        body: JSON.stringify({
          workspace_id: workspaceId, business_id: businessId, name: name.trim(),
          integration_type: "rest_api", base_url: baseUrl.trim(), is_demo: true,
          auth_config: { auth_type: "none" },
        }),
      });
      setName(""); setMessage("Demo integration created."); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to create integration."); }
    finally { setBusy(false); }
  }

  async function createWorkflow(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId || !businessId || !name.trim()) return;
    setBusy(true); setError(""); setMessage("");
    try {
      await request(`${apiBase}/workflows`, token, {
        method: "POST",
        body: JSON.stringify({
          workspace_id: workspaceId, business_id: businessId, name: name.trim(),
          trigger_type: "manual",
          nodes: [{ id: "manual-trigger", name: "Manual trigger", node_type: "trigger" }],
        }),
      });
      setName(""); setMessage("Workflow created."); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to create workflow."); }
    finally { setBusy(false); }
  }

  async function testIntegration(id: string) {
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await request<any>(`${apiBase}/integrations/${id}/test`, token, { method: "POST" });
      setMessage(result.message); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Connection test failed."); }
    finally { setBusy(false); }
  }

  async function executeWorkflow(id: string) {
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await request<any>(`${apiBase}/workflows/${id}/execute`, token, {
        method: "POST", body: JSON.stringify({ payload: {} }),
      });
      setMessage(`Execution ${result.status}.`); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Workflow execution failed."); }
    finally { setBusy(false); }
  }

  async function reportIncident(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId || !name.trim()) return;
    setBusy(true); setError(""); setMessage("");
    try {
      await request(`${apiBase}/reliability/incidents`, token, {
        method: "POST",
        body: JSON.stringify({
          workspace_id: workspaceId, integration_id: businessId || "manual-review",
          incident_type: "api_failure", error_detail: name.trim(),
        }),
      });
      setName(""); setMessage("Incident recorded."); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to record incident."); }
    finally { setBusy(false); }
  }

  async function recoverIncident(id: string) {
    setBusy(true); setError(""); setMessage("");
    try {
      await request(`${apiBase}/reliability/incidents/${id}/recover`, token, {
        method: "POST",
        body: JSON.stringify({ approved_by_human: true, expected_business_outcome: "manually_verified" }),
      });
      setMessage("Recovery action recorded."); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Recovery was not permitted."); }
    finally { setBusy(false); }
  }

  if (!workspace) return <Panel title={section}><p className="text-sm text-slate-400">Create or select a workspace to use this module.</p></Panel>;

  return <div className="max-w-4xl space-y-5">
    {error && <p role="alert" className="rounded-lg border border-rose-800 bg-rose-950/40 p-3 text-sm text-rose-300">{error}</p>}
    {message && <p role="status" className="rounded-lg border border-emerald-800 bg-emerald-950/40 p-3 text-sm text-emerald-300">{message}</p>}

    {(section === "Analytics" || section === "Overview") && summary && <Panel title="Workspace health">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Metric label="Businesses" value={summary.businesses_count} />
        <Metric label="Integrations" value={summary.integrations.total} />
        <Metric label="Workflows" value={summary.workflows.total} />
        <Metric label="Incidents" value={summary.reliability.incidents_total} />
      </div>
      <p className="mt-4 text-xs text-slate-500">Metrics reflect records currently available to the API.</p>
    </Panel>}

    {(section === "Integrations" || section === "Monitoring") && <>
      {section === "Integrations" && <Panel title="Register demo integration">
        <form onSubmit={createIntegration} className="grid gap-3 md:grid-cols-2">
          <input required value={name} onChange={e => setName(e.target.value)} placeholder="Integration name" className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm" />
          <select required value={businessId} onChange={e => setBusinessId(e.target.value)} className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm">
            <option value="">Select business</option>{businesses.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <input required type="url" value={baseUrl} onChange={e => setBaseUrl(e.target.value)} placeholder="Base URL" className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm md:col-span-2" />
          <button disabled={busy || !businesses.length} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium disabled:opacity-50">Create demo integration</button>
        </form>
        <p className="mt-2 text-xs text-slate-500">Demo mode does not send credentials or perform live business transactions.</p>
      </Panel>}
      <Panel title={section === "Monitoring" ? "Integration status" : "Integrations"}>
        {items.length ? <div className="space-y-2">{items.map(item => <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 p-3">
          <div><p className="text-sm font-medium">{item.name}</p><p className="text-xs text-slate-500">{item.base_url} · {item.health_status}</p></div>
          <button disabled={busy} onClick={() => void testIntegration(item.id)} className="rounded-md border border-indigo-700 px-3 py-1.5 text-xs text-indigo-300">Test connection</button>
        </div>)}</div> : <p className="text-sm text-slate-400">No integrations registered yet.</p>}
      </Panel>
    </>}

    {(section === "Workflows" || section === "Automation") && <>
      {section === "Workflows" && <Panel title="Create deterministic workflow">
        <form onSubmit={createWorkflow} className="grid gap-3 md:grid-cols-2">
          <input required value={name} onChange={e => setName(e.target.value)} placeholder="Workflow name" className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm" />
          <select required value={businessId} onChange={e => setBusinessId(e.target.value)} className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm">
            <option value="">Select business</option>{businesses.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <button disabled={busy || !businesses.length} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium disabled:opacity-50">Create workflow</button>
        </form>
      </Panel>}
      <Panel title="Workflow automation">
        {items.length ? <div className="space-y-2">{items.map(item => <div key={item.id} className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 p-3">
          <div><p className="text-sm font-medium">{item.name}</p><p className="text-xs text-slate-500">{item.trigger_type} · v{item.version}</p></div>
          <button disabled={busy} onClick={() => void executeWorkflow(item.id)} className="rounded-md border border-indigo-700 px-3 py-1.5 text-xs text-indigo-300">Run once</button>
        </div>)}</div> : <p className="text-sm text-slate-400">No workflows created yet.</p>}
      </Panel>
    </>}

    {(section === "Incidents" || section === "Recovery") && <>
      {section === "Incidents" && <Panel title="Record incident">
        <form onSubmit={reportIncident} className="space-y-3">
          <textarea required value={name} onChange={e => setName(e.target.value)} placeholder="Describe the incident…" rows={3} className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm" />
          <button disabled={busy} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium">Record incident</button>
        </form>
      </Panel>}
      <Panel title="Reliability incidents">
        {items.length ? <div className="space-y-2">{items.map(item => <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 p-3">
          <div><p className="text-sm font-medium">{item.incident_type} · {item.risk_level}</p><p className="text-xs text-slate-400">{item.diagnosis}</p><p className="mt-1 text-xs text-slate-500">Status: {item.status}</p></div>
          {item.status !== "resolved" && <button disabled={busy} onClick={() => void recoverIncident(item.id)} className="rounded-md border border-amber-700 px-3 py-1.5 text-xs text-amber-300">Attempt approved recovery</button>}
        </div>)}</div> : <p className="text-sm text-slate-400">No incidents recorded.</p>}
        <p className="mt-3 text-xs text-slate-500">Medium/high-risk actions remain subject to server-side approval checks.</p>
      </Panel>
    </>}
  </div>;
}

function Metric({ label, value }: { label: string; value: number }) {
  return <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
    <p className="text-xs text-slate-500">{label}</p><p className="mt-1 text-xl font-semibold tabular-nums">{value}</p>
  </div>;
}
