import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { ApiCallResult, SimBehaviour, SimulatedSystem } from '@shared/types';
import { repo, supabaseConfigured } from '@/lib/client';
import { timeAgo, useAsync } from '@/lib/hooks';
import { canWrite } from '@/lib/repo';
import { useApp } from '@/state/AppContext';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorNote,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
  Spinner,
  StatusBadge,
} from '@/components/ui';
import { Icon } from '@/components/icons';

const BEHAVIOURS: { value: SimBehaviour; label: string; description: string }[] = [
  { value: 'healthy', label: 'Healthy', description: 'Accepts the operation and stores the record.' },
  { value: 'server_error', label: 'Server error', description: 'Returns HTTP 503 before committing.' },
  { value: 'timeout', label: 'Timeout', description: 'Answers after the integration timeout, so the write is uncertain.' },
  { value: 'schema_mismatch', label: 'Schema mismatch', description: 'Returns HTTP 200 with a payload that breaks the agreed schema.' },
  { value: 'duplicate', label: 'Duplicate reference', description: 'Rejects writes with HTTP 409 for an existing reference.' },
  { value: 'auth_error', label: 'Authorization error', description: 'Rejects the credential with HTTP 401.' },
];

export function AutomationPage() {
  const { session, toast } = useApp();
  const navigate = useNavigate();
  const writable = canWrite(session?.role ?? null);
  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({
    business_id: '',
    name: '',
    module: 'orders',
    behaviour: 'healthy' as SimBehaviour,
    latency_ms: 120,
    base_url: 'https://sandbox.aire.local/system',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [probe, setProbe] = useState<{ name: string; result: ApiCallResult } | null>(null);

  const query = useAsync(async () => {
    const [systems, integrations, businesses, workflows, executions] = await Promise.all([
      repo.list('simulated_systems'),
      repo.list('integrations'),
      repo.list('businesses'),
      repo.list('workflows'),
      repo.list('workflow_executions'),
    ]);
    return { systems, integrations, businesses, workflows, executions };
  }, []);

  useEffect(() => {
    if (query.data?.businesses.length && !form.business_id) {
      setForm((current) => ({ ...current, business_id: query.data?.businesses[0]?.id ?? '' }));
    }
  }, [query.data?.businesses, form.business_id]);

  const updateBehaviour = async (system: SimulatedSystem, behaviour: SimBehaviour) => {
    try {
      await repo.update('simulated_systems', system.id, { behaviour });
      await repo.log('simulator.behaviour_changed', 'simulated_system', system.id, { behaviour });
      toast(`${system.name} now behaves as: ${behaviour.replace(/_/g, ' ')}.`, 'success');
      query.reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const updateLatency = async (system: SimulatedSystem, latency: number) => {
    try {
      await repo.update('simulated_systems', system.id, { latency_ms: latency });
      query.reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const test = async (system: SimulatedSystem) => {
    try {
      const result = await repo.callIntegration({ integrationId: system.id, method: 'POST', path: '/create_order', body: { action: 'create_order', payload: { reference: `TEST-${Date.now().toString(36)}` } } });
      setProbe({ name: system.name, result });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const createSystem = async () => {
    if (!form.name.trim()) return setError('Give the simulated system a name.');
    if (!form.business_id) return setError('Select a business.');
    setBusy(true);
    setError(null);
    try {
      const integration = await repo.insert('integrations', {
        business_id: form.business_id,
        name: form.name.trim(),
        provider: 'aire-sandbox',
        kind: 'rest',
        base_url: form.base_url,
        auth_type: 'bearer',
        auth_config: { header_name: 'Authorization' },
        mapping: [],
        expected_schema: [{ name: 'status', type: 'string' }],
        timeout_ms: 5000,
        status: 'untested',
        last_tested_at: null,
        last_error: null,
      });
      await repo.insert('simulated_systems', {
        id: integration.id,
        business_id: form.business_id,
        name: form.name.trim(),
        module: form.module,
        behaviour: form.behaviour,
        latency_ms: form.latency_ms,
      });
      await repo.log('simulator.created', 'simulated_system', integration.id, {
        behaviour: form.behaviour,
      });
      toast('Simulated system created and registered as an integration.', 'success');
      setCreateOpen(false);
      setForm((current) => ({ ...current, name: '' }));
      query.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (query.loading) return <Spinner label="Loading automation…" />;
  const data = query.data;
  if (!data) return null;
  const busiest = [...data.workflows]
    .map((workflow) => ({
      workflow,
      runs: data.executions.filter((e) => e.workflow_id === workflow.id).length,
    }))
    .sort((a, b) => b.runs - a.runs)
    .slice(0, 5);

  return (
    <div>
      <PageHeader
        title="Automation"
        description="Control what runs automatically, how retries behave, and how the simulated systems react when you test the reliability pipeline."
        actions={
          <>
            <Button icon="workflow" onClick={() => navigate('/workflows')}>Workflows</Button>
            <Button variant="primary" icon="plus" disabled={!writable || data.businesses.length === 0} onClick={() => setCreateOpen(true)}>
              Add simulated system
            </Button>
          </>
        }
      />

      {query.error && <div className="mb-3"><ErrorNote message={query.error} onRetry={query.reload} /></div>}

      <div className="mb-4">
        <Alert tone="accent" title="Simulation is labelled, never disguised">
          Simulated systems are test doubles inside {supabaseConfigured ? 'your database' : 'this browser'}. They return
          predictable responses so you can exercise detection, diagnosis, recovery and verification. Live REST calls
          happen only through server functions, and every result states whether it was simulated.
        </Alert>
      </div>

      {data.businesses.length === 0 ? (
        <Card><EmptyState icon="business" title="No business yet" description="Create a business to configure automation." /></Card>
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
            <Card>
              <CardHeader
                title="Simulated systems"
                description="Set the behaviour, then test or run a workflow against it."
                action={<Badge tone="neutral">{data.systems.length} systems</Badge>}
              />
              <div className="px-5 pb-4">
                {data.systems.length === 0 ? (
                  <EmptyState
                    icon="bolt"
                    title="No simulated system"
                    description="Add one to practise failure detection before you connect a live provider."
                    action={<Button size="sm" variant="primary" icon="plus" onClick={() => setCreateOpen(true)}>Add simulated system</Button>}
                  />
                ) : (
                  <div className="space-y-2.5">
                    {data.systems.map((system) => {
                      const business = data.businesses.find((b) => b.id === system.business_id);
                      return (
                        <div key={system.id} className="rounded-lg border p-3" style={{ borderColor: 'var(--border)' }}>
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div>
                              <div className="text-xs font-semibold">{system.name}</div>
                              <div className="muted text-[0.65rem]">
                                {business?.name} · {system.module} · {system.latency_ms} ms
                              </div>
                            </div>
                            <Badge tone={system.behaviour === 'healthy' ? 'success' : system.behaviour === 'auth_error' ? 'danger' : 'warning'}>
                              {system.behaviour.replace(/_/g, ' ')}
                            </Badge>
                          </div>
                          <div className="mt-2 flex flex-wrap items-end gap-2">
                            <Field label="Behaviour" className="min-w-[150px] flex-1">
                              <Select value={system.behaviour} onChange={(e) => void updateBehaviour(system, e.target.value as SimBehaviour)} disabled={!writable}>
                                {BEHAVIOURS.map((behaviour) => (
                                  <option key={behaviour.value} value={behaviour.value}>{behaviour.label}</option>
                                ))}
                              </Select>
                            </Field>
                            <Field label="Latency (ms)" className="w-28">
                              <Input type="number" min={0} max={30000} defaultValue={system.latency_ms} onBlur={(e) => void updateLatency(system, Number(e.target.value))} disabled={!writable} />
                            </Field>
                            <Button size="sm" icon="play" onClick={() => void test(system)}>Probe</Button>
                          </div>
                          <p className="muted mt-1 text-[0.65rem] leading-relaxed">
                            {BEHAVIOURS.find((b) => b.value === system.behaviour)?.description}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </Card>

            <div className="space-y-4">
              <Card>
                <CardHeader title="Automation rules" description="Applies to event triggers only. Manual runs are always allowed." />
                <div className="space-y-2 px-5 pb-4 text-xs">
                  <div className="flex items-start gap-2 rounded-lg p-2.5" style={{ background: 'var(--panel-2)' }}>
                    <Icon name="shield" size={14} className="mt-0.5" />
                    <span>Draft workflows never run from events. Activate them first.</span>
                  </div>
                  <div className="flex items-start gap-2 rounded-lg p-2.5" style={{ background: 'var(--panel-2)' }}>
                    <Icon name="clock" size={14} className="mt-0.5" />
                    <span>Every retry reuses a stored idempotency key, so a replay cannot create a second record.</span>
                  </div>
                  <div className="flex items-start gap-2 rounded-lg p-2.5" style={{ background: 'var(--panel-2)' }}>
                    <Icon name="incident" size={14} className="mt-0.5" />
                    <span>A failed step opens an incident and starts the reliability pipeline.</span>
                  </div>
                </div>
              </Card>

              <Card>
                <CardHeader title="Most executed workflows" />
                <div className="px-5 pb-4">
                  {busiest.length === 0 ? (
                    <p className="muted text-xs">No workflow yet.</p>
                  ) : (
                    <div className="space-y-2">
                      {busiest.map(({ workflow, runs }) => (
                        <Link key={workflow.id} to={`/workflows/${workflow.id}`} className="flex items-center justify-between gap-2 text-xs hover:underline">
                          <span className="min-w-0">
                            <span className="block truncate font-medium">{workflow.name}</span>
                            <span className="muted text-[0.65rem]">{workflow.trigger_type} · {workflow.trigger_event}</span>
                          </span>
                          <span className="muted">{runs} runs</span>
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
              </Card>
            </div>
          </div>

          <Card className="mt-4">
            <CardHeader title="Workflow triggers" description="Trigger type, status and retry policy for each workflow." action={<Link to="/workflows" className="muted text-xs hover:underline">Manage</Link>} />
            <div className="overflow-x-auto pb-2">
              {data.workflows.length === 0 ? (
                <p className="muted px-5 pb-3 text-xs">No workflow yet.</p>
              ) : (
                <table className="table">
                  <thead><tr><th>Workflow</th><th>Trigger</th><th>Event</th><th>Status</th><th>Retries</th><th>Last run</th></tr></thead>
                  <tbody>
                    {data.workflows.map((workflow) => {
                      const last = data.executions.find((e) => e.workflow_id === workflow.id);
                      return (
                        <tr key={workflow.id}>
                          <td><Link to={`/workflows/${workflow.id}`} className="font-medium hover:underline">{workflow.name}</Link></td>
                          <td className="muted">{workflow.trigger_type}</td>
                          <td className="mono">{workflow.trigger_event}</td>
                          <td><StatusBadge value={workflow.status} /></td>
                          <td className="muted">×{workflow.retry_max_attempts} / {workflow.retry_backoff_seconds}s</td>
                          <td className="muted">{last ? timeAgo(last.started_at) : 'never'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </Card>
        </>
      )}

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Add simulated system"
        description="Creates a registered integration and a test double with the same id, so workflows can target it."
        footer={
          <>
            <Button onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={() => void createSystem()}>Create</Button>
          </>
        }
      >
        <div className="space-y-3">
          {error && <Alert tone="danger">{error}</Alert>}
          <Field label="Name">
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Warehouse system (simulated)" />
          </Field>
          <Field label="Business">
            <Select value={form.business_id} onChange={(e) => setForm({ ...form, business_id: e.target.value })}>
              {data?.businesses.map((business) => <option key={business.id} value={business.id}>{business.name}</option>)}
            </Select>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Module">
              <Select value={form.module} onChange={(e) => setForm({ ...form, module: e.target.value })}>
                {['orders', 'products', 'billing', 'inventory', 'bookings', 'customers', 'notifications'].map((module) => (
                  <option key={module} value={module}>{module}</option>
                ))}
              </Select>
            </Field>
            <Field label="Behaviour">
              <Select value={form.behaviour} onChange={(e) => setForm({ ...form, behaviour: e.target.value as SimBehaviour })}>
                {BEHAVIOURS.map((behaviour) => <option key={behaviour.value} value={behaviour.value}>{behaviour.label}</option>)}
              </Select>
            </Field>
          </div>
          <Field label="Base URL (label only)" hint="Nothing is called. The URL documents what the system would be.">
            <Input value={form.base_url} onChange={(e) => setForm({ ...form, base_url: e.target.value })} />
          </Field>
        </div>
      </Modal>

      <Modal
        open={Boolean(probe)}
        onClose={() => setProbe(null)}
        title={`Probe: ${probe?.name ?? ''}`}
        footer={<Button onClick={() => setProbe(null)}>Close</Button>}
      >
        {probe && (
          <div className="space-y-2 text-xs">
            <div className="flex items-center gap-2">
              <Badge tone={probe.result.ok ? 'success' : 'danger'}>{probe.result.ok ? 'Accepted' : 'Rejected'}</Badge>
              <span className="muted">HTTP {probe.result.status} · {probe.result.durationMs} ms</span>
              <Badge tone="warning">Simulated</Badge>
            </div>
            {probe.result.error && <Alert tone="danger">{probe.result.error}</Alert>}
            <div className="code-block">{JSON.stringify(probe.result.body, null, 2)}</div>
          </div>
        )}
      </Modal>
    </div>
  );
}
