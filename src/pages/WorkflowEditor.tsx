import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { MappingRule, NodeType, Workflow, WorkflowNode } from '@shared/types';
import { repo } from '@/lib/client';
import { formatDate, useAsync } from '@/lib/hooks';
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
  cn,
} from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';

const NODE_META: Record<NodeType, { label: string; icon: IconName; color: string }> = {
  trigger: { label: 'Trigger', icon: 'bolt', color: 'var(--accent)' },
  condition: { label: 'Condition', icon: 'workflow', color: 'var(--warning)' },
  action: { label: 'Business action', icon: 'business', color: 'var(--success)' },
  api_request: { label: 'API request', icon: 'globe', color: 'var(--accent)' },
  webhook: { label: 'Webhook', icon: 'plug', color: '#a855f7' },
  delay: { label: 'Delay', icon: 'clock', color: 'var(--muted)' },
};

const ACTION_OPTIONS = [
  { value: 'create_order', label: 'Create order' },
  { value: 'create_booking', label: 'Create booking' },
  { value: 'record_payment', label: 'Record payment' },
  { value: 'update_inventory', label: 'Update inventory' },
  { value: 'create_invoice', label: 'Create invoice' },
  { value: 'send_notification', label: 'Send notification' },
];

const NODE_WIDTH = 196;

export function WorkflowEditorPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { session, toast } = useApp();
  const writable = canWrite(session?.role ?? null);
  const [workflow, setWorkflow] = useState<Workflow | null>(null);
  const [nodes, setNodes] = useState<WorkflowNode[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [addType, setAddType] = useState<NodeType>('action');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runOpen, setRunOpen] = useState(false);
  const [payload, setPayload] = useState('{\n  "booking_id": "BK-1042",\n  "travellers": 2,\n  "total": 480,\n  "traveller": { "email": "ana@example.com" }\n}');
  const [running, setRunning] = useState(false);
  const [runResult, setRunResult] = useState<Awaited<ReturnType<typeof repo.runWorkflow>> | null>(null);
  const [mappingText, setMappingText] = useState('');
  const [mappingError, setMappingError] = useState<string | null>(null);
  const dragRef = useRef<{ id: string; startX: number; startY: number; originX: number; originY: number } | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);

  const query = useAsync(async () => {
    if (!id) return null;
    const [row, allNodes, integrations, executions, business] = await Promise.all([
      repo.get('workflows', id),
      repo.list('workflow_nodes', { workflow_id: id }),
      repo.list('integrations'),
      repo.list('workflow_executions', { workflow_id: id }),
      repo.list('businesses'),
    ]);
    return { row, nodes: allNodes, integrations, executions, business };
  }, [id]);

  useEffect(() => {
    if (query.data?.row) {
      setWorkflow(query.data.row);
      setNodes([...query.data.nodes].sort((a, b) => a.position.x - b.position.x));
    }
  }, [query.data]);

  const selected = nodes.find((node) => node.id === selectedId) ?? null;
  const integrations = useMemo(
    () => (query.data?.integrations ?? []).filter((i) => i.business_id === workflow?.business_id),
    [query.data?.integrations, workflow?.business_id],
  );
  const businessName = query.data?.business.find((b) => b.id === workflow?.business_id)?.name;

  useEffect(() => {
    if (selected) {
      const mapping = selected.config.mapping;
      setMappingText(mapping ? JSON.stringify(mapping, null, 2) : '');
      setMappingError(null);
    }
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  const updateNode = (nodeId: string, patch: Partial<WorkflowNode>) => {
    setNodes((current) => current.map((node) => (node.id === nodeId ? { ...node, ...patch } : node)));
    setDirty(true);
  };

  const updateConfig = (key: string, value: unknown) => {
    if (!selected) return;
    updateNode(selected.id, { config: { ...selected.config, [key]: value } });
  };

  const commitMapping = () => {
    if (!selected) return;
    if (!mappingText.trim()) {
      updateNode(selected.id, { config: { ...selected.config, mapping: [] } });
      setMappingError(null);
      return;
    }
    try {
      const parsed = JSON.parse(mappingText) as MappingRule[];
      if (!Array.isArray(parsed)) throw new Error('Mapping must be a JSON array.');
      updateNode(selected.id, { config: { ...selected.config, mapping: parsed } });
      setMappingError(null);
    } catch (e) {
      setMappingError(e instanceof Error ? e.message : String(e));
    }
  };

  const addNode = () => {
    if (!workflow) return;
    const maxX = nodes.reduce((max, node) => Math.max(max, node.position.x), 0);
    const node: WorkflowNode = {
      id: `new_${Date.now()}`,
      workflow_id: workflow.id,
      type: addType,
      name: NODE_META[addType].label,
      config:
        addType === 'condition'
          ? { field: 'payload.travellers', operator: 'gt', value: '0', onTrue: null, onFalse: null }
          : addType === 'action'
            ? { system_id: integrations[0]?.id ?? '', action: 'create_order', mapping: [] }
            : addType === 'delay'
              ? { seconds: 1 }
              : { integration_id: integrations[0]?.id ?? '', path: '/', event: 'aire.event' },
      position: { x: maxX + 240, y: 80 },
      next: null,
    };
    setNodes((current) => [...current, node]);
    setSelectedId(node.id);
    setDirty(true);
  };

  const deleteNode = (nodeId: string) => {
    setNodes((current) =>
      current
        .filter((node) => node.id !== nodeId)
        .map((node) => ({
          ...node,
          next: node.next === nodeId ? null : node.next,
          config:
            node.type === 'condition'
              ? {
                  ...node.config,
                  onTrue: node.config.onTrue === nodeId ? null : node.config.onTrue,
                  onFalse: node.config.onFalse === nodeId ? null : node.config.onFalse,
                }
              : node.config,
        })),
    );
    setSelectedId(null);
    setDirty(true);
  };

  const save = useCallback(async () => {
    if (!workflow) return;
    if (mappingError) {
      setError('Fix the mapping JSON before saving.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const original = query.data?.nodes ?? [];
      const currentIds = new Set(nodes.map((node) => node.id));
      for (const node of original) {
        if (!currentIds.has(node.id)) await repo.remove('workflow_nodes', node.id);
      }
      for (const node of nodes) {
        const exists = original.some((o) => o.id === node.id);
        const payload = {
          name: node.name,
          type: node.type,
          config: node.config,
          position: node.position,
          next: node.next,
        };
        if (exists) await repo.update('workflow_nodes', node.id, payload);
        else await repo.insert('workflow_nodes', { ...payload, workflow_id: workflow.id });
      }
      await repo.update('workflows', workflow.id, {
        name: workflow.name,
        description: workflow.description,
        trigger_type: workflow.trigger_type,
        trigger_event: workflow.trigger_event,
        retry_max_attempts: workflow.retry_max_attempts,
        retry_backoff_seconds: workflow.retry_backoff_seconds,
        status: workflow.status,
        updated_at: new Date().toISOString(),
      });
      await repo.log('workflow.saved', 'workflow', workflow.id, { nodes: nodes.length });
      setDirty(false);
      toast('Workflow saved.', 'success');
      query.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }, [workflow, nodes, mappingError, query, toast]);

  const run = async () => {
    if (!workflow) return;
    setRunning(true);
    setError(null);
    setRunResult(null);
    try {
      if (dirty) await save();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(payload || '{}') as Record<string, unknown>;
      } catch {
        throw new Error('The payload is not valid JSON.');
      }
      const execution = await repo.runWorkflow(workflow.id, 'manual', parsed);
      setRunResult(execution);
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

  const onPointerDown = (event: React.MouseEvent, node: WorkflowNode) => {
    if (!writable) return;
    if ((event.target as HTMLElement).closest('button,input,select,textarea')) return;
    setSelectedId(node.id);
    dragRef.current = {
      id: node.id,
      startX: event.clientX,
      startY: event.clientY,
      originX: node.position.x,
      originY: node.position.y,
    };
    const move = (moveEvent: MouseEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const x = Math.max(0, drag.originX + (moveEvent.clientX - drag.startX));
      const y = Math.max(0, drag.originY + (moveEvent.clientY - drag.startY));
      setNodes((current) =>
        current.map((item) =>
          item.id === drag.id ? { ...item, position: { x: Math.round(x / 10) * 10, y: Math.round(y / 10) * 10 } } : item,
        ),
      );
      setDirty(true);
    };
    const up = () => {
      dragRef.current = null;
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  if (query.loading) return <Spinner label="Loading workflow…" />;
  if (query.error) return <ErrorNote message={query.error} onRetry={query.reload} />;
  if (!query.data || !workflow) {
    return (
      <Card>
        <EmptyState icon="workflow" title="Workflow not found" description="It may belong to another workspace." action={<Button onClick={() => navigate('/workflows')}>Back</Button>} />
      </Card>
    );
  }

  const canvasWidth = Math.max(760, ...nodes.map((node) => node.position.x + NODE_WIDTH + 80));
  const canvasHeight = Math.max(420, ...nodes.map((node) => node.position.y + 180));
  const executions = query.data.executions;

  const edges: { from: WorkflowNode; to: string; label?: string }[] = [];
  for (const node of nodes) {
    if (node.type === 'condition') {
      if (node.config.onTrue) edges.push({ from: node, to: String(node.config.onTrue), label: 'true' });
      if (node.config.onFalse) edges.push({ from: node, to: String(node.config.onFalse), label: 'false' });
    } else if (node.next) {
      edges.push({ from: node, to: node.next });
    }
  }

  return (
    <div>
      <div className="mb-3">
        <Link to="/workflows" className="muted text-xs hover:underline">← All workflows</Link>
      </div>
      <PageHeader
        title={workflow.name}
        description={`${businessName ?? 'Business'} · ${workflow.trigger_type} trigger · retry ×${workflow.retry_max_attempts} with ${workflow.retry_backoff_seconds}s backoff`}
        actions={
          <>
            <StatusBadge value={workflow.status} />
            {dirty && <Badge tone="warning">Unsaved changes</Badge>}
            <Button icon="play" onClick={() => { setRunOpen(true); setRunResult(null); }} disabled={!writable || workflow.status === 'paused'}>Run</Button>
            <Button variant="primary" icon="check" onClick={() => void save()} loading={saving} disabled={!writable || !dirty}>Save</Button>
          </>
        }
      />

      {error && <div className="mb-3"><Alert tone="danger">{error}</Alert></div>}

      <div className="grid gap-4 xl:grid-cols-[1fr_330px]">
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5" style={{ borderColor: 'var(--border)' }}>
            <Select value={addType} onChange={(e) => setAddType(e.target.value as NodeType)} className="w-auto">
              {(Object.keys(NODE_META) as NodeType[]).filter((t) => t !== 'trigger').map((type) => (
                <option key={type} value={type}>{NODE_META[type].label}</option>
              ))}
            </Select>
            <Button size="sm" icon="plus" onClick={addNode} disabled={!writable}>Add node</Button>
            <span className="muted ml-auto text-[0.65rem]">Drag nodes to arrange. Connect with the “next step” field.</span>
          </div>
          <div ref={canvasRef} className="canvas-grid relative overflow-auto" style={{ minHeight: 420 }}>
            <div className="relative" style={{ width: canvasWidth, height: canvasHeight }}>
              <svg className="pointer-events-none absolute inset-0" width={canvasWidth} height={canvasHeight}>
                <defs>
                  <marker id="arrowhead" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                    <path d="M0,0 L8,4 L0,8 z" fill="var(--border-strong)" />
                  </marker>
                </defs>
                {edges.map((edge, index) => {
                  const target = nodes.find((node) => node.id === edge.to);
                  if (!target) return null;
                  const x1 = edge.from.position.x + NODE_WIDTH;
                  const y1 = edge.from.position.y + 34;
                  const x2 = target.position.x;
                  const y2 = target.position.y + 34;
                  const mid = (x1 + x2) / 2;
                  return (
                    <g key={`${edge.from.id}-${edge.to}-${index}`}>
                      <path
                        d={`M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`}
                        stroke="var(--border-strong)"
                        strokeWidth={1.5}
                        fill="none"
                        markerEnd="url(#arrowhead)"
                      />
                      {edge.label && (
                        <text x={mid} y={(y1 + y2) / 2 - 6} textAnchor="middle" fontSize={9} fill="var(--muted)">
                          {edge.label}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>

              {nodes.map((node) => {
                const meta = NODE_META[node.type];
                return (
                  <div
                    key={node.id}
                    className={cn('node-card absolute px-3 py-2.5', selectedId === node.id && 'selected')}
                    style={{ left: node.position.x, top: node.position.y, width: NODE_WIDTH }}
                    onMouseDown={(event) => onPointerDown(event, node)}
                  >
                    <div className="flex items-center gap-1.5">
                      <span style={{ color: meta.color }}><Icon name={meta.icon} size={13} /></span>
                      <span className="text-[0.6rem] font-semibold uppercase tracking-[0.06em]" style={{ color: meta.color }}>
                        {meta.label}
                      </span>
                    </div>
                    <div className="mt-1 truncate text-[0.78rem] font-medium">{node.name}</div>
                    <div className="muted mt-0.5 truncate text-[0.62rem]">
                      {node.type === 'condition'
                        ? `${String(node.config.field)} ${String(node.config.operator)} ${String(node.config.value)}`
                        : node.type === 'action'
                          ? String(node.config.action ?? '').replace(/_/g, ' ')
                          : node.type === 'api_request'
                            ? `${String(node.config.method)} ${String(node.config.path)}`
                            : node.type === 'webhook'
                              ? String(node.config.path ?? '')
                              : node.type === 'delay'
                                ? `${String(node.config.seconds)}s`
                                : String(node.config.event ?? '')}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </Card>

        <div className="space-y-4">
          <Card>
            <div className="border-b px-4 py-2.5" style={{ borderColor: 'var(--border)' }}>
              <h3 className="text-xs font-semibold">{selected ? 'Node settings' : 'Workflow settings'}</h3>
            </div>
            <div className="space-y-3 p-4">
              {!selected && (
                <p className="muted text-xs">Select a node to edit it, or change the workflow settings below.</p>
              )}
              {selected && (
                <>
                  <Field label="Node name">
                    <Input value={selected.name} onChange={(e) => updateNode(selected.id, { name: e.target.value })} disabled={!writable} />
                  </Field>

                  {selected.type === 'condition' && (
                    <>
                      <Field label="Field path" hint="Read from the trigger payload, e.g. payload.total">
                        <Input value={String(selected.config.field ?? '')} onChange={(e) => updateConfig('field', e.target.value)} disabled={!writable} />
                      </Field>
                      <div className="grid grid-cols-2 gap-2">
                        <Field label="Operator">
                          <Select value={String(selected.config.operator ?? 'eq')} onChange={(e) => updateConfig('operator', e.target.value)} disabled={!writable}>
                            <option value="eq">equals</option>
                            <option value="neq">not equals</option>
                            <option value="gt">greater than</option>
                            <option value="lt">less than</option>
                            <option value="contains">contains</option>
                            <option value="exists">exists</option>
                          </Select>
                        </Field>
                        <Field label="Value">
                          <Input value={String(selected.config.value ?? '')} onChange={(e) => updateConfig('value', e.target.value)} disabled={!writable} />
                        </Field>
                      </div>
                      <Field label="When true → next node">
                        <Select value={String(selected.config.onTrue ?? '')} onChange={(e) => updateConfig('onTrue', e.target.value || null)} disabled={!writable}>
                          <option value="">Stop</option>
                          {nodes.filter((n) => n.id !== selected.id).map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
                        </Select>
                      </Field>
                      <Field label="When false → next node">
                        <Select value={String(selected.config.onFalse ?? '')} onChange={(e) => updateConfig('onFalse', e.target.value || null)} disabled={!writable}>
                          <option value="">Stop</option>
                          {nodes.filter((n) => n.id !== selected.id).map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
                        </Select>
                      </Field>
                    </>
                  )}

                  {selected.type === 'action' && (
                    <>
                      <Field label="Target system" hint="Only integrations of this business are listed.">
                        <Select value={String(selected.config.system_id ?? '')} onChange={(e) => updateConfig('system_id', e.target.value)} disabled={!writable}>
                          <option value="">Select system</option>
                          {integrations.map((integration) => (
                            <option key={integration.id} value={integration.id}>{integration.name}</option>
                          ))}
                        </Select>
                      </Field>
                      <Field label="Operation">
                        <Select value={String(selected.config.action ?? 'create_order')} onChange={(e) => updateConfig('action', e.target.value)} disabled={!writable}>
                          {ACTION_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                        </Select>
                      </Field>
                      <Field label="Field mapping (JSON)" hint="Array of { source, target, transform }.">
                        <Textarea
                          className="font-mono text-[0.7rem]"
                          value={mappingText}
                          onChange={(e) => setMappingText(e.target.value)}
                          onBlur={commitMapping}
                          disabled={!writable}
                          placeholder='[{"source":"booking_id","target":"reference"}]'
                        />
                      </Field>
                      {mappingError && <p className="text-[0.7rem]" style={{ color: 'var(--danger)' }}>{mappingError}</p>}
                    </>
                  )}

                  {selected.type === 'api_request' && (
                    <>
                      <Field label="Integration">
                        <Select value={String(selected.config.integration_id ?? '')} onChange={(e) => updateConfig('integration_id', e.target.value)} disabled={!writable}>
                          <option value="">Select integration</option>
                          {integrations.map((integration) => <option key={integration.id} value={integration.id}>{integration.name}</option>)}
                        </Select>
                      </Field>
                      <div className="grid grid-cols-[90px_1fr] gap-2">
                        <Field label="Method">
                          <Select value={String(selected.config.method ?? 'GET')} onChange={(e) => updateConfig('method', e.target.value)} disabled={!writable}>
                            <option>GET</option>
                            <option>POST</option>
                            <option>PUT</option>
                            <option>PATCH</option>
                          </Select>
                        </Field>
                        <Field label="Path">
                          <Input value={String(selected.config.path ?? '/')} onChange={(e) => updateConfig('path', e.target.value)} disabled={!writable} />
                        </Field>
                      </div>
                      <Field label="Idempotency key" hint="Prevents a replay from creating a second record.">
                        <Input value={String(selected.config.idempotency_key ?? '')} onChange={(e) => updateConfig('idempotency_key', e.target.value)} placeholder="aire-order-{reference}" disabled={!writable} />
                      </Field>
                    </>
                  )}

                  {selected.type === 'webhook' && (
                    <>
                      <Field label="Integration">
                        <Select value={String(selected.config.integration_id ?? '')} onChange={(e) => updateConfig('integration_id', e.target.value)} disabled={!writable}>
                          <option value="">Select integration</option>
                          {integrations.map((integration) => <option key={integration.id} value={integration.id}>{integration.name}</option>)}
                        </Select>
                      </Field>
                      <Field label="Path">
                        <Input value={String(selected.config.path ?? '/webhooks/aire')} onChange={(e) => updateConfig('path', e.target.value)} disabled={!writable} />
                      </Field>
                      <Field label="Event name">
                        <Input value={String(selected.config.event ?? '')} onChange={(e) => updateConfig('event', e.target.value)} disabled={!writable} />
                      </Field>
                    </>
                  )}

                  {selected.type === 'delay' && (
                    <Field label="Delay (seconds)" hint="Capped at 5 seconds in a run to keep the loop safe.">
                      <Input type="number" min={0} max={5} value={Number(selected.config.seconds ?? 0)} onChange={(e) => updateConfig('seconds', Number(e.target.value))} disabled={!writable} />
                    </Field>
                  )}

                  {selected.type !== 'condition' && selected.type !== 'trigger' && (
                    <Field label="Next step">
                      <Select value={selected.next ?? ''} onChange={(e) => updateNode(selected.id, { next: e.target.value || null })} disabled={!writable}>
                        <option value="">Stop</option>
                        {nodes.filter((n) => n.id !== selected.id).map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
                      </Select>
                    </Field>
                  )}

                  <Button size="sm" variant="danger" icon="trash" onClick={() => deleteNode(selected.id)} disabled={!writable || selected.type === 'trigger'}>
                    Delete node
                  </Button>
                </>
              )}
            </div>
          </Card>

          <Card className="p-4">
            <h3 className="text-xs font-semibold">Workflow settings</h3>
            <div className="mt-3 space-y-2">
              <Field label="Name">
                <Input value={workflow.name} onChange={(e) => { setWorkflow({ ...workflow, name: e.target.value }); setDirty(true); }} disabled={!writable} />
              </Field>
              <Field label="Status">
                <Select value={workflow.status} onChange={(e) => { setWorkflow({ ...workflow, status: e.target.value as Workflow['status'] }); setDirty(true); }} disabled={!writable}>
                  <option value="draft">Draft</option>
                  <option value="active">Active</option>
                  <option value="paused">Paused</option>
                </Select>
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Retry attempts">
                  <Input type="number" min={1} max={10} value={workflow.retry_max_attempts} onChange={(e) => { setWorkflow({ ...workflow, retry_max_attempts: Number(e.target.value) }); setDirty(true); }} disabled={!writable} />
                </Field>
                <Field label="Backoff (s)">
                  <Input type="number" min={0} max={3600} value={workflow.retry_backoff_seconds} onChange={(e) => { setWorkflow({ ...workflow, retry_backoff_seconds: Number(e.target.value) }); setDirty(true); }} disabled={!writable} />
                </Field>
              </div>
            </div>
          </Card>
        </div>
      </div>

      <Card className="mt-4">
        <div className="px-5 pt-4 pb-2">
          <h3 className="text-[0.9375rem] font-semibold">Execution history</h3>
          <p className="muted mt-0.5 text-xs">Last {Math.min(executions.length, 8)} runs of this workflow.</p>
        </div>
        <div className="overflow-x-auto pb-3">
          {executions.length === 0 ? (
            <p className="muted px-5 pb-3 text-xs">No execution yet. Use Run to create a real execution record.</p>
          ) : (
            <table className="table">
              <thead><tr><th>Run</th><th>Trigger</th><th>Status</th><th>Steps</th><th>Started</th><th>Error</th></tr></thead>
              <tbody>
                {executions.slice(0, 8).map((execution) => (
                  <tr key={execution.id}>
                    <td className="mono">{execution.id.slice(0, 10)}…</td>
                    <td className="muted">{execution.trigger_source}</td>
                    <td><StatusBadge value={execution.status} /></td>
                    <td>{execution.steps.length}</td>
                    <td className="muted whitespace-nowrap">{formatDate(execution.started_at)}</td>
                    <td className="muted max-w-[260px] truncate text-[0.68rem]" title={execution.error ?? ''}>{execution.error ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>

      <Modal
        open={runOpen}
        onClose={() => { setRunOpen(false); setRunResult(null); }}
        title="Run workflow"
        description="Unsaved changes are saved first. A failed step creates an incident."
        width="max-w-2xl"
        footer={
          <>
            <Button onClick={() => { setRunOpen(false); setRunResult(null); }}>Close</Button>
            <Button variant="primary" icon="play" loading={running} onClick={() => void run()}>Execute</Button>
          </>
        }
      >
        <div className="space-y-3">
          {error && <Alert tone="danger">{error}</Alert>}
          <Field label="Trigger payload (JSON)">
            <Textarea className="min-h-[150px] font-mono text-[0.72rem]" value={payload} onChange={(e) => setPayload(e.target.value)} />
          </Field>
          {runResult && (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <Badge tone={runResult.status === 'success' ? 'success' : 'danger'}>{runResult.status}</Badge>
                <span className="muted text-xs">{runResult.steps.length} steps</span>
                {runResult.status === 'failed' && <Link to="/incidents" className="text-xs underline" style={{ color: 'var(--danger)' }}>Open incident</Link>}
              </div>
              {runResult.steps.map((step) => (
                <div key={`${step.nodeId}-${step.startedAt}`} className="rounded-lg border px-3 py-2 text-xs" style={{ borderColor: 'var(--border)' }}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-medium">
                      <Icon name={step.status === 'success' ? 'check' : 'incident'} size={12} />
                      {step.nodeName}
                    </span>
                    <Badge tone={step.status === 'success' ? 'success' : 'danger'}>{step.status}</Badge>
                  </div>
                  {step.error && <div className="mt-1 text-[0.68rem]" style={{ color: 'var(--danger)' }}>{step.error}</div>}
                  {!step.error && step.output !== undefined && (
                    <div className="muted mono mt-1 max-h-28 overflow-auto">{JSON.stringify(step.output)}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}
