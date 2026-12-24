import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import type { Workflow, WorkflowExecution } from '@shared/types';
import { repo } from '@/lib/client';
import { formatDate, timeAgo, useAsync } from '@/lib/hooks';
import { canWrite } from '@/lib/repo';
import { useApp } from '@/state/AppContext';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
  Spinner,
  StatusBadge,
  Textarea,
} from '@/components/ui';
import { Icon } from '@/components/icons';

const SAMPLE_PAYLOAD = `{
  "booking_id": "BK-1042",
  "travellers": 2,
  "total": 480,
  "traveller": { "email": "ana@example.com" },
  "invoice_id": "INV-2041",
  "amount": 480,
  "status": "settled"
}`;

export function WorkflowsPage() {
  const { session, toast } = useApp();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const writable = canWrite(session?.role ?? null);
  const [businessFilter, setBusinessFilter] = useState(params.get('business') ?? 'all');
  const [createOpen, setCreateOpen] = useState(params.get('new') === '1');
  const [runTarget, setRunTarget] = useState<Workflow | null>(null);
  const [payload, setPayload] = useState(SAMPLE_PAYLOAD);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<WorkflowExecution | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    business_id: '',
    name: '',
    description: '',
    trigger_type: 'manual' as Workflow['trigger_type'],
    trigger_event: 'booking.created',
    retry_max_attempts: 2,
    retry_backoff_seconds: 30,
    status: 'draft' as Workflow['status'],
  });

  const query = useAsync(async () => {
    const [workflows, businesses, nodes, executions, incidents] = await Promise.all([
      repo.list('workflows'),
      repo.list('businesses'),
      repo.list('workflow_nodes'),
      repo.list('workflow_executions'),
      repo.list('incidents'),
    ]);
    return { workflows, businesses, nodes, executions, incidents };
  }, []);

  useEffect(() => {
    if (query.data?.businesses.length && !form.business_id) {
      setForm((current) => ({
        ...current,
        business_id: businessFilter !== 'all' ? businessFilter : query.data?.businesses[0]?.id ?? '',
      }));
    }
  }, [query.data?.businesses, businessFilter, form.business_id]);

  const create = async () => {
    if (!form.name.trim()) return setError('Give the workflow a name.');
    if (!form.business_id) return setError('Select a business.');
    setBusy(true);
    setError(null);
    try {
      const workflow = await repo.insert('workflows', {
        business_id: form.business_id,
        name: form.name.trim(),
        description: form.description.trim(),
        trigger_type: form.trigger_type,
        trigger_event: form.trigger_event.trim() || 'manual.trigger',
        status: form.status,
        retry_max_attempts: Math.max(1, Number(form.retry_max_attempts) || 1),
        retry_backoff_seconds: Math.max(0, Number(form.retry_backoff_seconds) || 0),
        updated_at: new Date().toISOString(),
      });
      await repo.insert('workflow_nodes', {
        workflow_id: workflow.id,
        type: 'trigger',
        name: 'Start',
        config: { event: form.trigger_event },
        position: { x: 40, y: 80 },
        next: null,
      });
      await repo.log('workflow.created', 'workflow', workflow.id, { name: form.name });
      toast('Workflow created. Add the steps in the builder.', 'success');
      setCreateOpen(false);
      navigate(`/workflows/${workflow.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const setStatus = async (workflow: Workflow, status: Workflow['status']) => {
    try {
      await repo.update('workflows', workflow.id, { status, updated_at: new Date().toISOString() });
      await repo.log(`workflow.${status}`, 'workflow', workflow.id, { status });
      toast(`Workflow ${status}.`, 'success');
      query.reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const run = async () => {
    if (!runTarget) return;
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(payload || '{}') as Record<string, unknown>;
      } catch {
        throw new Error('The payload is not valid JSON.');
      }
      const execution = await repo.runWorkflow(runTarget.id, 'manual', parsed);
      setResult(execution);
      toast(
        execution.status === 'success' ? 'Workflow executed.' : 'Workflow failed. An incident was opened.',
        execution.status === 'success' ? 'success' : 'error',
      );
      query.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  const remove = async (workflow: Workflow) => {
    if (!window.confirm(`Delete "${workflow.name}" and its nodes?`)) return;
    try {
      const nodes = query.data?.nodes.filter((n) => n.workflow_id === workflow.id) ?? [];
      for (const node of nodes) await repo.remove('workflow_nodes', node.id);
      await repo.remove('workflows', workflow.id);
      await repo.log('workflow.deleted', 'workflow', workflow.id, { name: workflow.name });
      toast('Workflow deleted.', 'success');
      query.reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  if (query.loading) return <Spinner label="Loading workflows…" />;
  const data = query.data;
  if (!data) return null;
  const workflows = data.workflows.filter(
    (workflow) => businessFilter === 'all' || workflow.business_id === businessFilter,
  );

  return (
    <div>
      <PageHeader
        title="Workflows"
        description="Automate hand-offs between your systems with triggers, conditions, actions and retries. Execution is deterministic code."
        actions={
          <>
            <Select value={businessFilter} onChange={(e) => setBusinessFilter(e.target.value)} className="w-auto">
              <option value="all">All businesses</option>
              {data.businesses.map((business) => (
                <option key={business.id} value={business.id}>{business.name}</option>
              ))}
            </Select>
            <Button variant="primary" icon="plus" disabled={!writable || data.businesses.length === 0} onClick={() => setCreateOpen(true)}>
              New workflow
            </Button>
          </>
        }
      />

      {query.error && <div className="mb-3"><ErrorNote message={query.error} onRetry={query.reload} /></div>}

      {data.businesses.length === 0 ? (
        <Card><EmptyState icon="business" title="Create a business first" description="Workflows run inside a business. Create one to start automating." /></Card>
      ) : workflows.length === 0 ? (
        <Card>
          <EmptyState
            icon="workflow"
            title="No workflows yet"
            description="Create a workflow, add a trigger and connect actions to the systems you registered."
            action={<Button variant="primary" icon="plus" onClick={() => setCreateOpen(true)}>New workflow</Button>}
          />
        </Card>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {workflows.map((workflow) => {
            const nodes = data.nodes.filter((n) => n.workflow_id === workflow.id);
            const executions = data.executions.filter((e) => e.workflow_id === workflow.id);
            const last = executions[0];
            const incidents = data.incidents.filter((i) => i.workflow_id === workflow.id && i.status !== 'resolved');
            const business = data.businesses.find((b) => b.id === workflow.business_id);
            return (
              <Card key={workflow.id} className="p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link to={`/workflows/${workflow.id}`} className="text-sm font-semibold hover:underline">{workflow.name}</Link>
                    <p className="muted mt-0.5 text-[0.7rem]">{business?.name} · {workflow.description || 'No description'}</p>
                  </div>
                  <StatusBadge value={workflow.status} />
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[0.65rem]">
                  <Badge tone="neutral">{workflow.trigger_type}</Badge>
                  <Badge tone="neutral">{nodes.length} nodes</Badge>
                  <Badge tone="neutral">retry ×{workflow.retry_max_attempts}</Badge>
                  <Badge tone={last?.status === 'success' ? 'success' : last ? 'danger' : 'neutral'}>
                    {last ? `last run ${timeAgo(last.started_at)}` : 'never run'}
                  </Badge>
                  {incidents.length > 0 && <Link to="/incidents" className="badge badge-danger">{incidents.length} incident(s)</Link>}
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t pt-3" style={{ borderColor: 'var(--border)' }}>
                  <Button size="sm" icon="workflow" onClick={() => navigate(`/workflows/${workflow.id}`)}>Open builder</Button>
                  <Button
                    size="sm"
                    icon="play"
                    disabled={!writable || workflow.status === 'paused'}
                    onClick={() => { setRunTarget(workflow); setResult(null); setError(null); }}
                  >
                    Run
                  </Button>
                  {workflow.status === 'active' ? (
                    <Button size="sm" variant="ghost" icon="close" disabled={!writable} onClick={() => void setStatus(workflow, 'paused')}>Pause</Button>
                  ) : (
                    <Button size="sm" variant="ghost" icon="check" disabled={!writable} onClick={() => void setStatus(workflow, 'active')}>Activate</Button>
                  )}
                  <Button size="sm" variant="ghost" icon="close" disabled={!writable} onClick={() => void remove(workflow)}>Delete</Button>
                  <span className="muted ml-auto text-[0.65rem]">{executions.length} runs</span>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="New workflow"
        description="The trigger starts the run. You add conditions and actions in the visual builder."
        footer={
          <>
            <Button onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={() => void create()}>Create workflow</Button>
          </>
        }
      >
        <div className="space-y-3">
          {error && <Alert tone="danger">{error}</Alert>}
          <Field label="Workflow name">
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Booking created → supplier confirmation" />
          </Field>
          <Field label="Business">
            <Select value={form.business_id} onChange={(e) => setForm({ ...form, business_id: e.target.value })}>
              {data?.businesses.map((business) => (
                <option key={business.id} value={business.id}>{business.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Description">
            <Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Trigger type">
              <Select value={form.trigger_type} onChange={(e) => setForm({ ...form, trigger_type: e.target.value as Workflow['trigger_type'] })}>
                <option value="manual">Manual</option>
                <option value="webhook">Webhook</option>
                <option value="event">Business event</option>
                <option value="schedule">Schedule</option>
              </Select>
            </Field>
            <Field label="Trigger event" hint="For example booking.created">
              <Input value={form.trigger_event} onChange={(e) => setForm({ ...form, trigger_event: e.target.value })} />
            </Field>
            <Field label="Retry attempts">
              <Input type="number" min={1} max={10} value={form.retry_max_attempts} onChange={(e) => setForm({ ...form, retry_max_attempts: Number(e.target.value) })} />
            </Field>
            <Field label="Backoff (seconds)">
              <Input type="number" min={0} max={3600} value={form.retry_backoff_seconds} onChange={(e) => setForm({ ...form, retry_backoff_seconds: Number(e.target.value) })} />
            </Field>
          </div>
          <Field label="Initial status">
            <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as Workflow['status'] })}>
              <option value="draft">Draft</option>
              <option value="active">Active</option>
            </Select>
          </Field>
        </div>
      </Modal>

      <Modal
        open={Boolean(runTarget)}
        onClose={() => { setRunTarget(null); setResult(null); }}
        title={`Run ${runTarget?.name ?? ''}`}
        description="This creates a real execution record. A failed step opens an incident."
        width="max-w-2xl"
        footer={
          <>
            <Button onClick={() => { setRunTarget(null); setResult(null); }}>Close</Button>
            <Button variant="primary" icon="play" loading={running} onClick={() => void run()}>Execute workflow</Button>
          </>
        }
      >
        <div className="space-y-3">
          {error && <Alert tone="danger">{error}</Alert>}
          <Field label="Trigger payload (JSON)" hint="The payload an external system would send with the event.">
            <Textarea className="min-h-[160px] font-mono text-[0.72rem]" value={payload} onChange={(e) => setPayload(e.target.value)} />
          </Field>
          {result && (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <Badge tone={result.status === 'success' ? 'success' : 'danger'}>{result.status}</Badge>
                <span className="muted text-xs">{result.steps.length} steps · {formatDate(result.started_at)}</span>
                {result.status === 'failed' && <Link to="/incidents" className="text-xs underline" style={{ color: 'var(--danger)' }}>Open incident</Link>}
              </div>
              {result.steps.map((step) => (
                <div key={`${step.nodeId}-${step.startedAt}`} className="flex items-start justify-between gap-2 rounded-lg border px-3 py-2 text-xs" style={{ borderColor: 'var(--border)' }}>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 font-medium">
                      <Icon name={step.status === 'success' ? 'check' : 'incident'} size={12} />
                      {step.nodeName}
                      <span className="muted text-[0.65rem]">{step.type}</span>
                    </div>
                    {step.error && <div className="mt-0.5 break-words text-[0.68rem]" style={{ color: 'var(--danger)' }}>{step.error}</div>}
                    {!step.error && step.output !== undefined && (
                      <div className="muted mono mt-1 max-h-24 overflow-auto">{JSON.stringify(step.output)}</div>
                    )}
                  </div>
                  <Badge tone={step.status === 'success' ? 'success' : 'danger'}>{step.status}</Badge>
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}
