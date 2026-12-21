import React, { useEffect, useMemo, useState } from "react";
import { Route, Routes } from "react-router-dom";
import { useAuth } from "./auth/AuthContext";
import { LoginPage } from "./auth/LoginPage";
import { ProtectedRoute } from "./auth/ProtectedRoute";
import { FeaturePanel } from "./FeaturePanel";
import { ProjectsTasksPanel } from "./ProjectsTasksPanel";

type Section = "Home" | "My Tasks" | "Projects" | "Team" | "AI Assistant" | "Knowledge Base" | "Automations" | "Integrations" | "Activity" | "Settings" | "Business tools";
type NavItem = { label: Section; glyph: string; group: "workspace" | "intelligence" | "manage" };
const NAV_ITEMS: NavItem[] = [
  { label: "Home", glyph: "⌂", group: "workspace" }, { label: "My Tasks", glyph: "✓", group: "workspace" },
  { label: "Projects", glyph: "▦", group: "workspace" }, { label: "Team", glyph: "♧", group: "workspace" },
  { label: "AI Assistant", glyph: "✳", group: "intelligence" }, { label: "Knowledge Base", glyph: "▤", group: "intelligence" },
  { label: "Automations", glyph: "⌘", group: "intelligence" }, { label: "Integrations", glyph: "⤢", group: "manage" },
  { label: "Activity", glyph: "◷", group: "manage" }, { label: "Settings", glyph: "⚙", group: "manage" },
  { label: "Business tools", glyph: "◇", group: "manage" },
];
type Workspace = { id: string; name: string; slug: string; role: string };
interface Template { id: string; name: string; industry: string; business_type: string; description: string; suggested_modules: Record<string, boolean>; suggested_departments: string[] }
interface Business { id: string; workspace_id: string; name: string; description: string; industry: string; business_type: string; template_id: string | null; configuration: { departments: string[]; modules: Record<string, boolean> } }

function NavButton({ item, active, onClick }: { item: NavItem; active: boolean; onClick: () => void }) {
  return <button type="button" onClick={onClick} aria-current={active ? "page" : undefined} className={"aire-nav-item " + (active ? "aire-nav-item-active" : "")}>
    <span className="aire-nav-glyph" aria-hidden="true">{item.glyph}</span><span>{item.label}</span>
    {item.label === "AI Assistant" && <span className="aire-nav-spark">AI</span>}
  </button>;
}
function SectionHeading({ eyebrow, title, description }: { eyebrow: string; title: string; description: string }) {
  return <div className="mb-7"><p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-indigo-400">{eyebrow}</p><h1 className="text-2xl font-semibold tracking-tight text-slate-50 sm:text-[28px]">{title}</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">{description}</p></div>;
}
function HomePage({ workspace, onNavigate, projectCount, taskCount }: { workspace?: Workspace; onNavigate: (section: Section) => void; projectCount: number; taskCount: number }) {
  const shortcuts: Array<{ title: string; description: string; glyph: string; target: Section }> = [
    { title: "Projects", description: "Plan work and track progress", glyph: "▦", target: "Projects" },
    { title: "My tasks", description: "See what needs your attention", glyph: "✓", target: "My Tasks" },
    { title: "Team", description: "Bring people into your workspace", glyph: "♧", target: "Team" },
    { title: "Knowledge", description: "Keep useful information together", glyph: "▤", target: "Knowledge Base" },
  ];
  return <div className="max-w-6xl">
    <SectionHeading eyebrow="YOUR WORKSPACE" title="Make room for great work." description={workspace ? "Welcome to " + workspace.name + ". Here's your workspace at a glance." : "Create a workspace to bring your projects, people and knowledge together."} />
    <section className="aire-hero mb-6 overflow-hidden rounded-2xl p-5 sm:p-7"><div className="relative z-10 max-w-2xl">
      <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-indigo-400/20 bg-indigo-400/10 px-3 py-1 text-[11px] font-medium tracking-wide text-indigo-200"><span className="h-1.5 w-1.5 rounded-full bg-indigo-300" /> THE AIRE WORKSPACE</div>
      <h2 className="max-w-xl text-2xl font-semibold leading-tight tracking-tight text-white sm:text-3xl">Think clearly.<br className="hidden sm:block" /> Move work forward.</h2>
      <p className="mt-3 max-w-lg text-sm leading-6 text-slate-300">A focused place for your projects, tasks and team — with intelligent assistance built into the experience.</p>
      <div className="mt-5 flex flex-wrap gap-2"><button type="button" onClick={() => onNavigate("Projects")} className="aire-button-primary">Explore projects <span>↗</span></button><button type="button" onClick={() => onNavigate("AI Assistant")} className="aire-button-quiet">Meet AIRE AI <span>✳</span></button></div>
    </div><div className="aire-hero-orb" aria-hidden="true"><span>✳</span></div></section>
    <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      <article className="aire-stat-card"><div className="flex items-center justify-between"><span className="aire-stat-label">Active workspace</span><span className="aire-stat-icon">⌂</span></div><p className="mt-4 truncate text-lg font-semibold text-slate-100">{workspace?.name ?? "Not selected"}</p><p className="mt-1 text-xs text-slate-500">{workspace ? "Your role: " + workspace.role : "Choose or create a workspace"}</p></article>
      <article className="aire-stat-card"><div className="flex items-center justify-between"><span className="aire-stat-label">Projects</span><span className="aire-stat-icon">▦</span></div><p className="mt-4 text-3xl font-semibold tracking-tight text-slate-100">{projectCount}</p><p className="mt-1 text-xs text-slate-500">In this workspace</p></article>
      <article className="aire-stat-card"><div className="flex items-center justify-between"><span className="aire-stat-label">Tasks</span><span className="aire-stat-icon">✓</span></div><p className="mt-4 text-3xl font-semibold tracking-tight text-slate-100">{taskCount}</p><p className="mt-1 text-xs text-slate-500">Across workspace projects</p></article>
    </div>
    <div className="mb-3"><h2 className="text-sm font-semibold text-slate-100">Your workspace, your way</h2><p className="mt-1 text-xs text-slate-500">Jump into the area you need.</p></div>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{shortcuts.map(card => <button key={card.title} type="button" onClick={() => onNavigate(card.target)} className="aire-shortcut-card text-left"><span className="aire-shortcut-glyph">{card.glyph}</span><span className="mt-4 block text-sm font-semibold text-slate-100">{card.title}</span><span className="mt-1 block text-xs leading-5 text-slate-500">{card.description}</span><span className="mt-4 block text-xs font-medium text-indigo-300">Open section ↗</span></button>)}</div>
  </div>;
}
function ComingSoonPage({ section }: { section: "Team" | "Knowledge Base" | "Activity" }) {
  const content = {
    Team: { eyebrow: "COLLABORATION", title: "A better way to work together.", body: "Team invitations, member roles and shared workspace collaboration are part of the next implementation milestone.", glyph: "♧", items: ["Workspace member directory", "Invitations and role management", "Shared project collaboration"] },
    "Knowledge Base": { eyebrow: "WORKSPACE KNOWLEDGE", title: "Give your knowledge a home.", body: "A searchable knowledge space for documents, useful references and shared context is planned for the next milestone.", glyph: "▤", items: ["Folders and document uploads", "Workspace-aware search", "Sharing and access controls"] },
    Activity: { eyebrow: "WORKSPACE HISTORY", title: "See the work taking shape.", body: "A persistent activity feed will bring project, task, file and team updates together here.", glyph: "◷", items: ["Project and task events", "Team activity", "Notification history"] },
  }[section];
  return <div className="max-w-4xl"><SectionHeading eyebrow={content.eyebrow} title={content.title} description={content.body} /><div className="aire-feature-placeholder"><div className="aire-placeholder-mark">{content.glyph}</div><p className="mt-4 text-sm font-semibold text-slate-100">{section} is on the AIRE roadmap</p><p className="mx-auto mt-2 max-w-md text-xs leading-6 text-slate-500">This area is not connected to a complete workflow yet. AIRE will only show it as ready once the underlying functionality is implemented.</p><div className="mx-auto mt-6 grid max-w-xl gap-2 text-left sm:grid-cols-3">{content.items.map(item => <div key={item} className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 text-xs leading-5 text-slate-400">{item}</div>)}</div></div></div>;
}
function AIAssistantPage() {
  return <div className="mx-auto max-w-4xl"><SectionHeading eyebrow="AIRE INTELLIGENCE" title="A thinking space for your work." description="A future workspace-aware assistant for exploring ideas, understanding projects and working with your knowledge." /><div className="aire-ai-stage"><div className="aire-ai-symbol">✳</div><h2 className="mt-5 text-xl font-semibold tracking-tight text-slate-100">Your work deserves a little more clarity.</h2><p className="mx-auto mt-2 max-w-lg text-sm leading-6 text-slate-400">The assistant interface is being prepared. AI provider execution and workspace-grounded answers are not connected yet, so this screen does not send prompts or pretend to generate responses.</p><span className="mt-5 inline-flex rounded-full border border-indigo-400/20 bg-indigo-400/10 px-3 py-1.5 text-[11px] font-medium text-indigo-300">AI execution not configured</span></div></div>;
}

function Dashboard() {
  const [activeNav, setActiveNav] = useState<Section>("Home");
  const [darkMode, setDarkMode] = useState(true);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState("");
  const [newWorkspaceName, setNewWorkspaceName] = useState("");
  const [templates, setTemplates] = useState<Template[]>([]);
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [bizName, setBizName] = useState("");
  const [bizDesc, setBizDesc] = useState("");
  const [bizIndustry, setBizIndustry] = useState("E-commerce");
  const [bizType, setBizType] = useState("Online Retail");
  const [selectedTemplateId, setSelectedTemplateId] = useState("ecommerce");
  const [legacySection, setLegacySection] = useState("My Businesses");
  const [projectCount, setProjectCount] = useState(0);
  const [taskCount, setTaskCount] = useState(0);
  const [workspaceError, setWorkspaceError] = useState("");
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const { accessToken: token, signOut } = useAuth();
  const apiBase = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000/api/v1";
  const workspace = useMemo(() => workspaces.find(ws => ws.id === selectedWorkspaceId), [workspaces, selectedWorkspaceId]);

  useEffect(() => { fetch(apiBase + "/templates").then(r => r.ok ? r.json() : []).then(data => setTemplates(data)).catch(() => {}); }, [apiBase]);
  async function fetchBusinesses(authToken: string, wsId: string) {
    if (!wsId) { setBusinesses([]); return; }
    const res = await fetch(apiBase + "/businesses?workspace_id=" + encodeURIComponent(wsId), { headers: { Authorization: "Bearer " + authToken } });
    if (res.ok) setBusinesses(await res.json());
  }
  async function fetchWorkspaces(authToken: string) {
    const res = await fetch(apiBase + "/workspaces", { headers: { Authorization: "Bearer " + authToken } });
    if (!res.ok) throw new Error("Could not load your workspaces.");
    const data: Workspace[] = await res.json(); setWorkspaces(data);
    const next = data.find(item => item.id === selectedWorkspaceId) ?? data[0];
    setSelectedWorkspaceId(next?.id ?? "");
    if (next) await fetchBusinesses(authToken, next.id); else setBusinesses([]);
  }
  useEffect(() => {
    if (!token) { setWorkspaces([]); setSelectedWorkspaceId(""); setBusinesses([]); return; }
    void fetchWorkspaces(token).catch(() => { setWorkspaces([]); setSelectedWorkspaceId(""); setBusinesses([]); });
  }, [token, apiBase]);
  useEffect(() => {
    if (!token || !selectedWorkspaceId) { setProjectCount(0); setTaskCount(0); return; }
    let cancelled = false; const query = "workspace_id=" + encodeURIComponent(selectedWorkspaceId);
    Promise.all([fetch(apiBase + "/projects?" + query, { headers: { Authorization: "Bearer " + token } }), fetch(apiBase + "/tasks?" + query, { headers: { Authorization: "Bearer " + token } })])
      .then(async ([projects, tasks]) => { if (!projects.ok || !tasks.ok) return; const rows = await Promise.all([projects.json(), tasks.json()]); if (!cancelled) { setProjectCount(rows[0].length); setTaskCount(rows[1].length); } }).catch(() => {});
    return () => { cancelled = true; };
  }, [apiBase, token, selectedWorkspaceId, activeNav]);
  async function handleCreateWorkspace(event: React.FormEvent) {
    event.preventDefault(); if (!token || !newWorkspaceName.trim()) return;
    setWorkspaceBusy(true); setWorkspaceError("");
    try {
      const res = await fetch(apiBase + "/workspaces", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body: JSON.stringify({ name: newWorkspaceName.trim() }) });
      if (!res.ok) throw new Error("Workspace could not be created.");
      const created = await res.json(); setNewWorkspaceName(""); await fetchWorkspaces(token); setSelectedWorkspaceId(created.id);
    } catch (cause) { setWorkspaceError(cause instanceof Error ? cause.message : "Workspace could not be created."); }
    finally { setWorkspaceBusy(false); }
  }
  async function handleCreateBusiness(event: React.FormEvent) {
    event.preventDefault(); if (!token || !selectedWorkspaceId || !bizName.trim()) return;
    const res = await fetch(apiBase + "/businesses", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body: JSON.stringify({ workspace_id: selectedWorkspaceId, name: bizName.trim(), description: bizDesc, industry: bizIndustry, business_type: bizType, template_id: selectedTemplateId || null }) });
    if (res.ok) { setBizName(""); setBizDesc(""); await fetchBusinesses(token, selectedWorkspaceId); setLegacySection("My Businesses"); }
  }
  const groups = [{ id: "workspace", title: "WORKSPACE" }, { id: "intelligence", title: "AI & KNOWLEDGE" }, { id: "manage", title: "MANAGE" }] as const;
  const legacyTools = ["My Businesses", "Create Business", "Business Templates", "Monitoring", "Incidents", "Recovery", "Analytics", "Workflows"];

  return <div className={"aire-app " + (darkMode ? "aire-dark" : "aire-light")}>
    <aside className="aire-sidebar">
      <div className="aire-brand"><div className="aire-brand-mark">A</div><div className="min-w-0"><p className="text-[17px] font-bold tracking-tight text-slate-100">AIRE</p><p className="text-[10px] tracking-[0.12em] text-slate-500">WORKSPACE · V1.5</p></div></div>
      <div className="aire-workspace-picker"><span className="aire-workspace-avatar">{workspace?.name?.slice(0, 1).toUpperCase() ?? "W"}</span><div className="min-w-0 flex-1"><p className="truncate text-xs font-semibold text-slate-200">{workspace?.name ?? "Select workspace"}</p><p className="text-[10px] text-slate-500">{workspace?.role ?? "Workspace"}</p></div><span className="text-xs text-slate-500">⌄</span><select aria-label="Select workspace" value={selectedWorkspaceId} onChange={event => { setSelectedWorkspaceId(event.target.value); if (token) void fetchBusinesses(token, event.target.value); }} className="aire-workspace-select"><option value="">Select workspace</option>{workspaces.map(ws => <option key={ws.id} value={ws.id}>{ws.name} ({ws.role})</option>)}</select></div>
      <nav className="aire-navigation" aria-label="Main navigation">{groups.map(group => <div key={group.id} className="mb-5"><p className="aire-nav-heading">{group.title}</p>{NAV_ITEMS.filter(item => item.group === group.id).map(item => <NavButton key={item.label} item={item} active={activeNav === item.label} onClick={() => setActiveNav(item.label)} />)}</div>)}</nav>
      <div className="aire-sidebar-bottom"><button type="button" className="aire-bottom-action" onClick={() => setDarkMode(value => !value)}><span>{darkMode ? "☼" : "◐"}</span>{darkMode ? "Light appearance" : "Dark appearance"}</button><button type="button" className="aire-bottom-action" onClick={() => { void signOut(); }}><span>↪</span>Sign out</button><div className="aire-user-chip"><span className="aire-user-avatar">U</span><div className="min-w-0"><p className="truncate text-xs font-semibold text-slate-200">Your account</p><p className="text-[10px] text-slate-500">Personal workspace</p></div><span className="ml-auto text-slate-500">···</span></div></div>
    </aside>
    <main className="aire-main">
      <header className="aire-topbar"><div className="flex min-w-0 items-center gap-2 text-xs text-slate-500"><span>Workspace</span><span>/</span><span className="truncate font-medium text-slate-300">{activeNav}</span></div><div className="flex items-center gap-2 sm:gap-3"><label className="aire-search"><span aria-hidden="true">⌕</span><input aria-label="Search AIRE (coming soon)" placeholder="Search coming soon" disabled /><kbd>⌘ K</kbd></label><button type="button" className="aire-icon-button" aria-label="Notifications coming soon" title="Notifications coming soon" disabled>♧</button><span className="aire-top-avatar">U</span></div></header>
      <div className="aire-content">
        {activeNav === "Home" && <HomePage workspace={workspace} onNavigate={setActiveNav} projectCount={projectCount} taskCount={taskCount} />}
        {(activeNav === "Projects" || activeNav === "My Tasks") && <div className="max-w-6xl"><SectionHeading eyebrow="GET THINGS DONE" title={activeNav === "Projects" ? "Projects" : "My tasks"} description={activeNav === "Projects" ? "Organize initiatives, coordinate tasks and keep progress visible." : "Your work, priorities and next steps in one focused view."} /><ProjectsTasksPanel section={activeNav} apiBase={apiBase} token={token ?? ""} workspace={workspace} /></div>}
        {activeNav === "AI Assistant" && <AIAssistantPage />}
        {(activeNav === "Team" || activeNav === "Knowledge Base" || activeNav === "Activity") && <ComingSoonPage section={activeNav} />}
        {activeNav === "Integrations" && <div className="max-w-6xl"><SectionHeading eyebrow="CONNECTED WORKSPACE" title="Integrations" description="Manage the demo integrations currently supported by this workspace." /><FeaturePanel section="Integrations" apiBase={apiBase} token={token ?? ""} workspace={workspace} businesses={businesses} /></div>}
        {activeNav === "Automations" && <div className="max-w-6xl"><SectionHeading eyebrow="WORKFLOW TOOLS" title="Automations" description="Create and inspect the deterministic workflows currently supported by AIRE." /><FeaturePanel section="Automation" apiBase={apiBase} token={token ?? ""} workspace={workspace} businesses={businesses} /></div>}
        {activeNav === "Settings" && <div className="max-w-4xl"><SectionHeading eyebrow="PREFERENCES" title="Workspace settings" description="Manage your workspace selection and basic appearance preferences." /><section className="aire-settings-card"><h2 className="text-sm font-semibold text-slate-100">Create a workspace</h2><p className="mt-1 text-xs text-slate-500">A workspace keeps projects and team activity together.</p>{workspaceError && <p role="alert" className="mt-3 text-xs text-rose-400">{workspaceError}</p>}<form onSubmit={handleCreateWorkspace} className="mt-4 flex flex-col gap-2 sm:flex-row"><input aria-label="Workspace name" value={newWorkspaceName} onChange={event => setNewWorkspaceName(event.target.value)} placeholder="e.g. Product team" className="aire-field flex-1" /><button disabled={workspaceBusy || !newWorkspaceName.trim()} className="aire-button-primary">{workspaceBusy ? "Creating..." : "Create workspace"}</button></form></section><section className="aire-settings-card mt-3"><h2 className="text-sm font-semibold text-slate-100">Appearance</h2><p className="mt-1 text-xs text-slate-500">Choose a comfortable workspace theme.</p><div className="mt-4 flex gap-2"><button type="button" onClick={() => setDarkMode(true)} className={"aire-theme-option " + (darkMode ? "aire-theme-selected" : "")}>◐ Dark</button><button type="button" onClick={() => setDarkMode(false)} className={"aire-theme-option " + (!darkMode ? "aire-theme-selected" : "")}>☼ Light</button></div></section></div>}
        {activeNav === "Business tools" && <div className="max-w-6xl"><SectionHeading eyebrow="LEGACY WORKSPACE MODULES" title="Business tools" description="Existing business configuration features are preserved here while AIRE's main experience focuses on projects, people and knowledge." /><div className="mb-5 flex flex-wrap gap-2">{legacyTools.map(item => <button key={item} type="button" onClick={() => setLegacySection(item)} className={"aire-chip " + (legacySection === item ? "aire-chip-active" : "")}>{item}</button>)}</div>
          {legacySection === "My Businesses" && <div className="grid gap-3 md:grid-cols-2">{businesses.length ? businesses.map(b => <article key={b.id} className="aire-settings-card"><h3 className="text-sm font-semibold text-slate-100">{b.name}</h3><p className="mt-1 text-xs text-slate-500">{b.industry} · {b.business_type}</p>{b.description && <p className="mt-3 text-xs text-slate-400">{b.description}</p>}</article>) : <p className="text-sm text-slate-500">No businesses in this workspace yet.</p>}</div>}
          {legacySection === "Create Business" && <section className="aire-settings-card max-w-xl"><form onSubmit={handleCreateBusiness} className="space-y-3"><input required value={bizName} onChange={e => setBizName(e.target.value)} placeholder="Business name" className="aire-field w-full" /><textarea value={bizDesc} onChange={e => setBizDesc(e.target.value)} placeholder="Description" className="aire-field w-full" rows={3} /><div className="grid gap-3 sm:grid-cols-2"><input value={bizIndustry} onChange={e => setBizIndustry(e.target.value)} placeholder="Industry" className="aire-field" /><input value={bizType} onChange={e => setBizType(e.target.value)} placeholder="Business type" className="aire-field" /></div><select value={selectedTemplateId} onChange={e => setSelectedTemplateId(e.target.value)} className="aire-field w-full"><option value="">No template</option>{templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select><button disabled={!selectedWorkspaceId || !bizName.trim()} className="aire-button-primary">Create business</button></form></section>}
          {legacySection === "Business Templates" && <div className="grid gap-3 md:grid-cols-2">{templates.map(t => <article key={t.id} className="aire-settings-card"><p className="text-[10px] uppercase tracking-wider text-indigo-400">{t.industry}</p><h3 className="mt-2 text-sm font-semibold text-slate-100">{t.name}</h3><p className="mt-2 text-xs leading-5 text-slate-500">{t.description}</p><button type="button" onClick={() => { setSelectedTemplateId(t.id); setBizIndustry(t.industry); setBizType(t.business_type); setLegacySection("Create Business"); }} className="mt-4 text-xs font-medium text-indigo-300">Use template ↗</button></article>)}</div>}
          {["Monitoring", "Incidents", "Recovery", "Analytics", "Workflows"].includes(legacySection) && <FeaturePanel section={legacySection} apiBase={apiBase} token={token ?? ""} workspace={workspace} businesses={businesses} />}
        </div>}
      </div>
    </main>
  </div>;
}
export function App() { return <Routes><Route path="/login" element={<LoginPage />} /><Route path="/*" element={<ProtectedRoute><Dashboard /></ProtectedRoute>} /></Routes>; }
export default App;
