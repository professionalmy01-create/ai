import React, { useEffect, useState } from "react";

type NavItem =
  | "Overview"
  | "My Businesses"
  | "Create Business"
  | "Business Templates"
  | "Integrations"
  | "Workflows"
  | "Automation"
  | "Monitoring"
  | "Incidents"
  | "Recovery"
  | "Analytics"
  | "Settings";

const NAV_ITEMS: NavItem[] = [
  "Overview",
  "My Businesses",
  "Create Business",
  "Business Templates",
  "Integrations",
  "Workflows",
  "Automation",
  "Monitoring",
  "Incidents",
  "Recovery",
  "Analytics",
  "Settings",
];

interface Template {
  id: string;
  name: string;
  industry: string;
  business_type: string;
  description: string;
  suggested_modules: Record<string, boolean>;
  suggested_departments: string[];
}

interface Business {
  id: string;
  workspace_id: string;
  name: string;
  description: string;
  industry: string;
  business_type: string;
  template_id: string | null;
  configuration: {
    departments: string[];
    modules: Record<string, boolean>;
  };
}

export function App() {
  const [darkMode, setDarkMode] = useState(true);
  const [activeNav, setActiveNav] = useState<NavItem>("Overview");
  const [token, setToken] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [isRegister, setIsRegister] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [workspaces, setWorkspaces] = useState<Array<{ id: string; name: string; slug: string; role: string }>>([]);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>("");
  const [newWorkspaceName, setNewWorkspaceName] = useState("");

  const [templates, setTemplates] = useState<Template[]>([]);
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [bizName, setBizName] = useState("");
  const [bizDesc, setBizDesc] = useState("");
  const [bizIndustry, setBizIndustry] = useState("E-commerce");
  const [bizType, setBizType] = useState("Online Retail");
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("ecommerce");

  const apiBase = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000/api/v1";

  useEffect(() => {
    fetch(`${apiBase}/templates`)
      .then((r) => (r.ok ? r.json() : []))
      .then((data) => setTemplates(data))
      .catch(() => {});
  }, [apiBase]);

  async function handleAuth(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    const endpoint = isRegister ? "/auth/register" : "/auth/login";
    const body = isRegister ? { email, password, full_name: fullName } : { email, password };

    try {
      const res = await fetch(`${apiBase}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.detail || "Authentication failed");
        return;
      }
      setToken(data.access_token);
      await fetchWorkspaces(data.access_token);
    } catch {
      setAuthError("Unable to reach backend API. Ensure FastAPI is running on port 8000.");
    }
  }

  async function fetchWorkspaces(authToken: string) {
    const res = await fetch(`${apiBase}/workspaces`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    if (res.ok) {
      const data = await res.json();
      setWorkspaces(data);
      if (data.length > 0 && !selectedWorkspaceId) {
        setSelectedWorkspaceId(data[0].id);
        await fetchBusinesses(authToken, data[0].id);
      }
    }
  }

  async function fetchBusinesses(authToken: string, wsId: string) {
    if (!wsId) return;
    const res = await fetch(`${apiBase}/businesses?workspace_id=${encodeURIComponent(wsId)}`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    if (res.ok) {
      setBusinesses(await res.json());
    }
  }

  async function handleCreateWorkspace(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !newWorkspaceName.trim()) return;
    const res = await fetch(`${apiBase}/workspaces`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ name: newWorkspaceName.trim() }),
    });
    if (res.ok) {
      const created = await res.json();
      setNewWorkspaceName("");
      await fetchWorkspaces(token);
      setSelectedWorkspaceId(created.id);
    }
  }

  async function handleCreateBusiness(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !selectedWorkspaceId || !bizName.trim()) return;
    const res = await fetch(`${apiBase}/businesses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        workspace_id: selectedWorkspaceId,
        name: bizName.trim(),
        description: bizDesc,
        industry: bizIndustry,
        business_type: bizType,
        template_id: selectedTemplateId || null,
      }),
    });
    if (res.ok) {
      setBizName("");
      setBizDesc("");
      await fetchBusinesses(token, selectedWorkspaceId);
      setActiveNav("My Businesses");
    }
  }

  const themeClasses = darkMode
    ? "bg-slate-950 text-slate-100"
    : "bg-slate-50 text-slate-900";

  if (!token) {
    return (
      <div className={`min-h-screen flex items-center justify-center p-6 ${themeClasses}`}>
        <div className="w-full max-w-md rounded-xl border border-slate-800 bg-slate-900/80 p-8 shadow-2xl">
          <div className="flex items-center justify-between mb-6">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight text-white">AIRE v1.5</h1>
              <p className="text-xs text-slate-400 mt-1">Business Creation & Integration Platform</p>
            </div>
            <button
              type="button"
              onClick={() => setDarkMode(!darkMode)}
              className="text-xs px-2.5 py-1 rounded border border-slate-700 text-slate-300 hover:bg-slate-800"
            >
              {darkMode ? "Light" : "Dark"}
            </button>
          </div>

          <form onSubmit={handleAuth} className="space-y-4">
            {isRegister && (
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  placeholder="Jane Doe"
                />
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                placeholder="you@company.com"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">Password</label>
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                placeholder="••••••••"
              />
            </div>
            {authError && (
              <div className="text-xs text-rose-400 bg-rose-950/50 border border-rose-800 rounded p-2">
                {authError}
              </div>
            )}
            <button
              type="submit"
              className="w-full rounded-lg bg-indigo-600 hover:bg-indigo-500 py-2 text-sm font-medium text-white transition"
            >
              {isRegister ? "Create Account" : "Sign In"}
            </button>
          </form>

          <div className="mt-4 text-center">
            <button
              type="button"
              onClick={() => setIsRegister(!isRegister)}
              className="text-xs text-indigo-400 hover:underline"
            >
              {isRegister ? "Already have an account? Sign in" : "Need an account? Register"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`min-h-screen flex ${themeClasses}`}>
      <aside className="w-64 border-r border-slate-800 p-4 flex flex-col justify-between">
        <div>
          <div className="px-2 py-2 mb-4">
            <div className="text-lg font-semibold tracking-tight">AIRE v1.5</div>
            <div className="text-xs text-slate-400">Zero-AI Deterministic Platform</div>
          </div>
          <nav className="space-y-1">
            {NAV_ITEMS.map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => setActiveNav(item)}
                className={`w-full text-left px-3 py-2 rounded-lg text-sm transition ${
                  activeNav === item
                    ? "bg-indigo-600 text-white font-medium"
                    : "text-slate-400 hover:bg-slate-800/60 hover:text-slate-200"
                }`}
              >
                {item}
              </button>
            ))}
          </nav>
        </div>

        <div className="pt-4 border-t border-slate-800 flex items-center justify-between">
          <button
            type="button"
            onClick={() => setDarkMode(!darkMode)}
            className="text-xs px-2.5 py-1.5 rounded border border-slate-700 hover:bg-slate-800"
          >
            {darkMode ? "Light Mode" : "Dark Mode"}
          </button>
          <button
            type="button"
            onClick={() => setToken(null)}
            className="text-xs text-rose-400 hover:underline"
          >
            Sign Out
          </button>
        </div>
      </aside>

      <main className="flex-1 p-8">
        <header className="mb-8 flex items-center justify-between">
          <div>
            <h2 className="text-2xl font-semibold">{activeNav}</h2>
            <p className="text-sm text-slate-400 mt-1">
              Create → Configure → Connect → Automate → Monitor → Recover → Verify
            </p>
          </div>
          {workspaces.length > 0 && (
            <select
              value={selectedWorkspaceId}
              onChange={(e) => {
                setSelectedWorkspaceId(e.target.value);
                if (token) fetchBusinesses(token, e.target.value);
              }}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm"
            >
              {workspaces.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name} ({ws.role})
                </option>
              ))}
            </select>
          )}
        </header>

        {activeNav === "Overview" && (
          <section className="max-w-2xl rounded-xl border border-slate-800 bg-slate-900/40 p-6">
            <h3 className="text-base font-medium mb-3">Workspaces</h3>
            <form onSubmit={handleCreateWorkspace} className="flex gap-2 mb-4">
              <input
                type="text"
                value={newWorkspaceName}
                onChange={(e) => setNewWorkspaceName(e.target.value)}
                placeholder="New workspace name..."
                className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
              />
              <button
                type="submit"
                className="rounded-lg bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-sm font-medium text-white"
              >
                Create
              </button>
            </form>
            {workspaces.length === 0 ? (
              <p className="text-sm text-slate-400">No workspaces yet. Create your first workspace above.</p>
            ) : (
              <ul className="space-y-2">
                {workspaces.map((ws) => (
                  <li
                    key={ws.id}
                    className="flex items-center justify-between rounded-lg border border-slate-800 px-4 py-2.5 text-sm"
                  >
                    <div>
                      <span className="font-medium">{ws.name}</span>
                      <span className="ml-2 text-xs text-slate-400">/{ws.slug}</span>
                    </div>
                    <span className="text-xs uppercase tracking-wider px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                      {ws.role}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {activeNav === "Business Templates" && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {templates.map((tpl) => (
              <div key={tpl.id} className="rounded-xl border border-slate-800 bg-slate-900/40 p-5 flex flex-col justify-between">
                <div>
                  <div className="text-xs text-indigo-400 font-medium uppercase">{tpl.industry}</div>
                  <h3 className="text-base font-semibold mt-1">{tpl.name}</h3>
                  <p className="text-xs text-slate-400 mt-2">{tpl.description}</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedTemplateId(tpl.id);
                    setBizIndustry(tpl.industry);
                    setBizType(tpl.business_type);
                    setActiveNav("Create Business");
                  }}
                  className="mt-4 w-full rounded-lg border border-indigo-500/40 bg-indigo-600/20 hover:bg-indigo-600/40 py-1.5 text-xs font-medium text-indigo-300"
                >
                  Use Template
                </button>
              </div>
            ))}
          </div>
        )}

        {activeNav === "Create Business" && (
          <section className="max-w-xl rounded-xl border border-slate-800 bg-slate-900/40 p-6">
            <h3 className="text-base font-medium mb-4">Create New Business</h3>
            <form onSubmit={handleCreateBusiness} className="space-y-4">
              <div>
                <label className="block text-xs text-slate-400 mb-1">Template</label>
                <select
                  value={selectedTemplateId}
                  onChange={(e) => setSelectedTemplateId(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
                >
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Business Name</label>
                <input
                  type="text"
                  required
                  value={bizName}
                  onChange={(e) => setBizName(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
                  placeholder="Acme Commerce"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Description</label>
                <textarea
                  value={bizDesc}
                  onChange={(e) => setBizDesc(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
                  rows={3}
                />
              </div>
              <button
                type="submit"
                disabled={!selectedWorkspaceId}
                className="rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2 text-sm font-medium text-white"
              >
                Create Business
              </button>
            </form>
          </section>
        )}

        {activeNav === "My Businesses" && (
          <div className="space-y-3 max-w-3xl">
            {businesses.length === 0 ? (
              <p className="text-sm text-slate-400">No businesses in this workspace yet.</p>
            ) : (
              businesses.map((b) => (
                <div key={b.id} className="rounded-xl border border-slate-800 bg-slate-900/40 p-5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-base font-semibold">{b.name}</h3>
                    <span className="text-xs px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                      {b.industry} · {b.business_type}
                    </span>
                  </div>
                  {b.description && <p className="text-xs text-slate-400 mt-1">{b.description}</p>}
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {Object.entries(b.configuration.modules)
                      .filter(([, enabled]) => enabled)
                      .map(([mod]) => (
                        <span key={mod} className="text-[11px] px-2 py-0.5 rounded bg-indigo-950 text-indigo-300 border border-indigo-800/60">
                          {mod.replace("_", " ")}
                        </span>
                      ))}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </main>
    </div>
  );
}

export default App;
