import { useEffect, useState } from 'react';
import { repo, supabaseConfigured } from '@/lib/client';
import { formatDate, useAsync } from '@/lib/hooks';
import { canAdmin } from '@/lib/repo';
import type { Role } from '@shared/types';
import { useApp } from '@/state/AppContext';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  ErrorNote,
  Field,
  Input,
  PageHeader,
  Select,
  Spinner,
  Tabs,
} from '@/components/ui';
import { Icon } from '@/components/icons';

type TabKey = 'general' | 'members' | 'deployment' | 'audit' | 'sandbox';

const ROLE_HELP: Record<Role, string> = {
  owner: 'Full control, including membership and workspace deletion.',
  admin: 'Manage members, integrations, workflows and high-risk approvals.',
  operator: 'Create and run operations. Approve medium-risk recovery. No membership changes.',
  viewer: 'Read-only access to every module. Cannot execute or approve.',
};

export function SettingsPage() {
  const { session, toast, theme, toggleTheme, signOut } = useApp();
  const [tab, setTab] = useState<TabKey>('general');
  const [workspaceName, setWorkspaceName] = useState(session?.workspace.name ?? '');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Role>('operator');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const query = useAsync(async () => {
    const [members, logs, systems, integrations, businesses] = await Promise.all([
      repo.listMembers(),
      repo.list('audit_logs'),
      repo.list('simulated_systems'),
      repo.list('integrations'),
      repo.list('businesses'),
    ]);
    return { members, logs, systems, integrations, businesses };
  }, [tab]);

  useEffect(() => {
    if (session) setWorkspaceName(session.workspace.name);
  }, [session]);

  const admin = canAdmin(session?.role ?? null);

  const renameWorkspace = async () => {
    if (!session || !workspaceName.trim()) return;
    setBusy('workspace');
    try {
      await repo.update('workspaces', session.workspace.id, { name: workspaceName.trim() });
      await repo.log('workspace.renamed', 'workspace', session.workspace.id, { name: workspaceName });
      toast('Workspace name saved. Reload to see it everywhere.', 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setBusy(null);
    }
  };

  const invite = async () => {
    setBusy('invite');
    setError(null);
    try {
      await repo.inviteMember(inviteEmail, inviteRole);
      toast('Member invited. They join on their next sign in.', 'success');
      setInviteEmail('');
      query.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const changeRole = async (id: string, role: Role) => {
    try {
      await repo.changeMemberRole(id, role);
      toast('Role updated.', 'success');
      query.reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const removeMember = async (id: string) => {
    if (!window.confirm('Remove this member from the workspace?')) return;
    try {
      await repo.removeMember(id);
      query.reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const seed = async () => {
    setBusy('seed');
    try {
      await repo.seedSandbox();
      toast('Sandbox business created with simulated systems and workflows.', 'success');
      query.reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      <PageHeader title="Settings" description="Workspace identity, access control, deployment readiness and the audit trail." />
      <div className="mb-4">
        <Tabs
          tabs={[
            { value: 'general', label: 'General' },
            { value: 'members', label: 'Members', count: query.data?.members.length },
            { value: 'deployment', label: 'Deployment' },
            { value: 'audit', label: 'Audit log' },
            { value: 'sandbox', label: 'Sandbox' },
          ]}
          value={tab}
          onChange={setTab}
        />
      </div>

      {query.error && <div className="mb-3"><ErrorNote message={query.error} onRetry={query.reload} /></div>}
      {query.loading && <Spinner label="Loading settings…" />}

      {tab === 'general' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader title="Workspace" description="Every business, integration and incident is isolated to this workspace." />
            <div className="space-y-3 px-5 pb-5">
              <Field label="Workspace name">
                <Input value={workspaceName} onChange={(e) => setWorkspaceName(e.target.value)} disabled={!admin} />
              </Field>
              <div className="flex items-center gap-2">
                <Button variant="primary" size="sm" loading={busy === 'workspace'} disabled={!admin} onClick={() => void renameWorkspace()}>Save name</Button>
                <span className="muted mono">{session?.workspace.id}</span>
              </div>
              <div className="grid grid-cols-2 gap-2 border-t pt-3 text-xs" style={{ borderColor: 'var(--border)' }}>
                <div><span className="muted block text-[0.65rem]">Your role</span><span className="capitalize">{session?.role}</span></div>
                <div><span className="muted block text-[0.65rem]">Created</span><span>{formatDate(session?.workspace.created_at)}</span></div>
              </div>
              <Alert tone="neutral" title={`Role: ${session?.role}`}>{ROLE_HELP[(session?.role ?? 'viewer') as Role]}</Alert>
            </div>
          </Card>

          <Card>
            <CardHeader title="Your profile" description="Identity used in approvals and audit records." />
            <div className="space-y-2 px-5 pb-5 text-xs">
              <div className="flex justify-between"><span className="muted">Name</span><span>{session?.user.full_name}</span></div>
              <div className="flex justify-between"><span className="muted">Email</span><span>{session?.user.email}</span></div>
              <div className="flex justify-between"><span className="muted">Member since</span><span>{formatDate(session?.user.created_at)}</span></div>
              <div className="flex items-center justify-between border-t pt-3" style={{ borderColor: 'var(--border)' }}>
                <div>
                  <div className="font-medium">Appearance</div>
                  <div className="muted text-[0.68rem]">Light and dark modes are both supported.</div>
                </div>
                <Button size="sm" icon={theme === 'dark' ? 'sun' : 'moon'} onClick={toggleTheme}>
                  {theme === 'dark' ? 'Light mode' : 'Dark mode'}
                </Button>
              </div>
              <div className="flex items-center justify-between border-t pt-3" style={{ borderColor: 'var(--border)' }}>
                <div>
                  <div className="font-medium">Session</div>
                  <div className="muted text-[0.68rem]">Sign out of this browser.</div>
                </div>
                <Button size="sm" variant="danger" icon="logout" onClick={() => void signOut()}>Sign out</Button>
              </div>
            </div>
          </Card>
        </div>
      )}

      {tab === 'members' && (
        <div className="space-y-4">
          <Card>
            <CardHeader
              title="Members"
              description="Roles are enforced by the database, not only by the interface."
              action={<Badge tone="neutral">{query.data?.members.length ?? 0} people</Badge>}
            />
            <div className="overflow-x-auto pb-2">
              <table className="table">
                <thead><tr><th>Email</th><th>Status</th><th>Role</th><th>Joined</th><th /></tr></thead>
                <tbody>
                  {(query.data?.members ?? []).map((member) => (
                    <tr key={member.id}>
                      <td className="font-medium">{member.email}{member.user_id === session?.user.id && <span className="muted ml-1 text-[0.65rem]">(you)</span>}</td>
                      <td>{member.user_id ? <Badge tone="success">active</Badge> : <Badge tone="warning">invited</Badge>}</td>
                      <td>
                        <Select value={member.role} onChange={(e) => void changeRole(member.id, e.target.value as Role)} disabled={!admin || member.role === 'owner'} className="w-auto">
                          <option value="owner">owner</option>
                          <option value="admin">admin</option>
                          <option value="operator">operator</option>
                          <option value="viewer">viewer</option>
                        </Select>
                      </td>
                      <td className="muted">{formatDate(member.created_at)}</td>
                      <td className="text-right">
                        <Button size="sm" variant="ghost" icon="close" disabled={!admin || member.role === 'owner'} onClick={() => void removeMember(member.id)}>Remove</Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card>
            <CardHeader title="Invite a member" description="The invite is stored in the database. The person joins when they sign up or sign in with this email." />
            <div className="flex flex-wrap items-end gap-2 px-5 pb-5">
              {error && <div className="w-full"><Alert tone="danger">{error}</Alert></div>}
              <Field label="Work email" className="min-w-[220px] flex-1">
                <Input type="email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="colleague@company.com" />
              </Field>
              <Field label="Role" className="w-36">
                <Select value={inviteRole} onChange={(e) => setInviteRole(e.target.value as Role)}>
                  <option value="operator">operator</option>
                  <option value="viewer">viewer</option>
                  <option value="admin">admin</option>
                </Select>
              </Field>
              <Button variant="primary" icon="plus" loading={busy === 'invite'} disabled={!admin} onClick={() => void invite()}>Invite</Button>
            </div>
          </Card>
        </div>
      )}

      {tab === 'deployment' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader title="Runtime mode" description="The app selects the data layer at build time." />
            <div className="space-y-3 px-5 pb-5">
              <div className="flex items-center gap-2">
                <Badge tone={supabaseConfigured ? 'success' : 'warning'}>{supabaseConfigured ? 'Supabase connected' : 'Local mode'}</Badge>
                {supabaseConfigured ? <span className="muted text-xs">Rows protected by Row Level Security.</span> : <span className="muted text-xs">Browser storage only.</span>}
              </div>
              <Field label="Required public variables" hint="Safe for the browser. Add them to the build environment.">
                <pre className="code-block">{`VITE_SUPABASE_URL=https://<project>.supabase.co\nVITE_SUPABASE_ANON_KEY=<anon key>`}</pre>
              </Field>
              <Field label="Server-only secrets" hint="Set in Supabase Edge Function secrets. Never in Vite variables.">
                <pre className="code-block">{`supabase secrets set AIRE_CREDENTIAL_KEY=<32-byte base64>\nsupabase secrets set AIRE_ALLOWED_ORIGIN=<your app origin>`}</pre>
              </Field>
              <Alert tone="warning" title="Key rules">
                The service role key stays in Supabase. AIRE never stores it, logs it or sends it to the browser.
                Integration credentials are encrypted with AES-256-GCM before storage.
              </Alert>
            </div>
          </Card>

          <Card>
            <CardHeader title="Deployment checklist" description="A complete path from this repository to a running online app." />
            <div className="px-5 pb-5">
              <ol className="space-y-2 text-xs">
                {[
                  'Create the Supabase project, then copy the project URL and anon key.',
                  'Run supabase link --project-ref <ref> and supabase db push to apply all migrations (0001 to 0003).',
                  'Deploy functions: supabase functions deploy integration-test site-scan save-credential call-integration workflow-run recover-incident verify-outcome seed-sandbox webhook-receive.',
                  'Set AIRE_CREDENTIAL_KEY and AIRE_ALLOWED_ORIGIN with supabase secrets set.',
                  'Add the two VITE_ variables to the host environment and build with npm run build.',
                  'Push the repository to GitHub and connect it to your hosting provider (vercel.json is included).',
                ].map((step, index) => (
                  <li key={step} className="flex gap-2">
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[0.6rem] font-semibold" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>{index + 1}</span>
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
              <div className="muted mt-3 border-t pt-3 text-[0.7rem] leading-relaxed" style={{ borderColor: 'var(--border)' }}>
                README.md contains the same steps, the database model and the honest list of limitations.
              </div>
            </div>
          </Card>

          <Card className="lg:col-span-2">
            <CardHeader title="Environment and secret handling" />
            <div className="grid gap-3 px-5 pb-5 text-xs sm:grid-cols-3">
              <div className="rounded-lg border p-3" style={{ borderColor: 'var(--border)' }}>
                <div className="font-semibold">Browser</div>
                <p className="muted mt-1 text-[0.7rem]">Only the Supabase URL and anon key. No integration secret is ever serialised to the client.</p>
              </div>
              <div className="rounded-lg border p-3" style={{ borderColor: 'var(--border)' }}>
                <div className="font-semibold">Database</div>
                <p className="muted mt-1 text-[0.7rem]">Ciphertext and IV in integration_credentials. No RLS policy exposes this table; only the service role reads it.</p>
              </div>
              <div className="rounded-lg border p-3" style={{ borderColor: 'var(--border)' }}>
                <div className="font-semibold">Edge Functions</div>
                <p className="muted mt-1 text-[0.7rem]">Verify the caller's JWT, check workspace membership, decrypt the credential, call the provider, write an audit record.</p>
              </div>
            </div>
          </Card>
        </div>
      )}

      {tab === 'audit' && (
        <Card>
          <CardHeader title="Audit log" description="Authentication-adjacent and business actions recorded for this workspace." action={<Badge tone="neutral">{query.data?.logs.length ?? 0} entries</Badge>} />
          <div className="overflow-x-auto pb-2">
            {(query.data?.logs ?? []).length === 0 ? (
              <p className="muted px-5 pb-4 text-xs">No audit entries yet.</p>
            ) : (
              <table className="table">
                <thead><tr><th>Action</th><th>Actor</th><th>Resource</th><th>Detail</th><th>When</th></tr></thead>
                <tbody>
                  {(query.data?.logs ?? []).slice(0, 60).map((log) => (
                    <tr key={log.id}>
                      <td className="font-medium">{log.action}</td>
                      <td className="muted">{log.actor_email}</td>
                      <td className="muted">{log.resource_type}</td>
                      <td className="mono muted max-w-[280px] truncate" title={JSON.stringify(log.detail)}>{JSON.stringify(log.detail)}</td>
                      <td className="muted whitespace-nowrap">{formatDate(log.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </Card>
      )}

      {tab === 'sandbox' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader title="Sandbox business" description="Creates a clearly labelled business with simulated systems and two workflows." />
            <div className="space-y-3 px-5 pb-5">
              <div className="grid grid-cols-3 gap-2 text-center text-xs">
                <div className="rounded-lg p-2" style={{ background: 'var(--panel-2)' }}>
                  <div className="text-base font-semibold">{query.data?.businesses.length ?? 0}</div>
                  <div className="muted text-[0.62rem]">businesses</div>
                </div>
                <div className="rounded-lg p-2" style={{ background: 'var(--panel-2)' }}>
                  <div className="text-base font-semibold">{query.data?.integrations.length ?? 0}</div>
                  <div className="muted text-[0.62rem]">integrations</div>
                </div>
                <div className="rounded-lg p-2" style={{ background: 'var(--panel-2)' }}>
                  <div className="text-base font-semibold">{query.data?.systems.length ?? 0}</div>
                  <div className="muted text-[0.62rem]">simulated systems</div>
                </div>
              </div>
              <Button variant="primary" icon="bolt" loading={busy === 'seed'} disabled={!canAdmin(session?.role ?? null)} onClick={() => void seed()}>
                Create sandbox business
              </Button>
              <Alert tone="neutral" title="What gets created">
                Northwind Travel (sandbox) · travel template · booking engine and payment ledger test doubles · one working
                booking workflow and one workflow that fails on purpose so you can exercise recovery and verification.
              </Alert>
            </div>
          </Card>

          <Card>
            <CardHeader title="Data ownership" />
            <div className="space-y-2 px-5 pb-5 text-xs leading-relaxed">
              <p>
                {supabaseConfigured
                  ? 'Your rows live in your Supabase project. Row Level Security restricts every table to workspace members.'
                  : 'Local mode keeps all rows in this browser. Clearing site data removes them. Connect Supabase for durable, shared storage.'}
              </p>
              <p className="muted">
                The sandbox is data you can delete. It is never presented as a live integration: every simulated endpoint is
                marked in the interface, and its responses are labelled “Simulated”.
              </p>
              <div className="flex items-center gap-2">
                <Icon name="shield" size={14} />
                <span>Credentials are encrypted. Nothing sensitive is written to audit logs.</span>
              </div>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
