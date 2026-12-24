import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { Incident, IncidentStatus } from '@shared/types';
import { repo } from '@/lib/client';
import { formatDate, timeAgo, useAsync } from '@/lib/hooks';
import { canApprove, canWrite } from '@/lib/repo';
import { decideIncident, diagnoseIncident, executeIncidentRecovery, verifyIncidentOutcome } from '@/lib/pipeline';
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
  Kv,
  Modal,
  PageHeader,
  Select,
  Spinner,
  StatusBadge,
  Tabs,
  Textarea,
  cn,
} from '@/components/ui';
import { Icon } from '@/components/icons';

const STAGE_LABELS = ['Detect', 'Diagnose', 'Assess risk', 'Decide', 'Execute', 'Verify'];

export function IncidentsPage() {
  const { id } = useParams();
  if (id) return <IncidentDetail incidentId={id} />;
  return <IncidentList />;
}

function IncidentList() {
  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'resolved'>('all');
  const [businessFilter, setBusinessFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');

  const query = useAsync(async () => {
    const [incidents, businesses] = await Promise.all([repo.list('incidents'), repo.list('businesses')]);
    return { incidents, businesses };
  }, []);

  if (query.loading) return <Spinner label="Loading incidents…" />;
  const data = query.data;
  if (!data) return null;
  const categories = [...new Set(data.incidents.map((i) => i.category))];
  const rows = data.incidents.filter((incident) => {
    if (statusFilter === 'open' && incident.status === 'resolved') return false;
    if (statusFilter === 'resolved' && incident.status !== 'resolved') return false;
    if (businessFilter !== 'all' && incident.business_id !== businessFilter) return false;
    if (categoryFilter !== 'all' && incident.category !== categoryFilter) return false;
    return true;
  });
  const businessName = (businessId: string) => data.businesses.find((b) => b.id === businessId)?.name ?? '—';

  return (
    <div>
      <PageHeader
        title="Incidents"
        description="Every failure keeps its evidence and moves through DETECT → DIAGNOSE → ASSESS RISK → DECIDE → EXECUTE → VERIFY."
        actions={<Button icon="refresh" onClick={query.reload}>Refresh</Button>}
      />
      {query.error && <div className="mb-3"><ErrorNote message={query.error} onRetry={query.reload} /></div>}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Tabs
          tabs={[
            { value: 'all', label: 'All', count: data.incidents.length },
            { value: 'open', label: 'Active', count: data.incidents.filter((i) => i.status !== 'resolved').length },
            { value: 'resolved', label: 'Resolved', count: data.incidents.filter((i) => i.status === 'resolved').length },
          ]}
          value={statusFilter}
          onChange={setStatusFilter}
        />
        <div className="ml-auto flex flex-wrap gap-2">
          <Select value={businessFilter} onChange={(e) => setBusinessFilter(e.target.value)} className="w-auto">
            <option value="all">All businesses</option>
            {data.businesses.map((business) => <option key={business.id} value={business.id}>{business.name}</option>)}
          </Select>
          <Select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className="w-auto">
            <option value="all">All failure classes</option>
            {categories.map((category) => <option key={category} value={category}>{category.replace(/_/g, ' ')}</option>)}
          </Select>
        </div>
      </div>

      {data.incidents.length === 0 ? (
        <Card>
          <EmptyState
            icon="check"
            title="No incidents recorded"
            description="AIRE opens an incident when an integration test fails or a workflow step stops. Run a workflow against a simulated failing system to see the full reliability pipeline."
            action={<Link to="/automation"><Button icon="bolt">Open automation</Button></Link>}
          />
        </Card>
      ) : (
        <Card>
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr><th>Incident</th><th>Business</th><th>Failure class</th><th>Severity</th><th>Risk</th><th>Status</th><th>Attempts</th><th>Opened</th><th /></tr>
              </thead>
              <tbody>
                {rows.map((incident) => (
                  <tr key={incident.id}>
                    <td>
                      <Link to={`/incidents/${incident.id}`} className="font-medium hover:underline">{incident.title}</Link>
                      <div className="muted mono mt-0.5">{incident.id.slice(0, 16)}…</div>
                    </td>
                    <td className="muted">{businessName(incident.business_id)}</td>
                    <td><Badge tone="neutral">{incident.category.replace(/_/g, ' ')}</Badge></td>
                    <td><StatusBadge value={incident.severity} /></td>
                    <td>{incident.risk ? <Badge tone={incident.risk === 'HIGH' ? 'danger' : incident.risk === 'MEDIUM' ? 'warning' : 'success'}>{incident.risk}</Badge> : <span className="muted">—</span>}</td>
                    <td><StatusBadge value={incident.status} /></td>
                    <td className="muted">{incident.attempts}</td>
                    <td className="muted whitespace-nowrap">{timeAgo(incident.created_at)}</td>
                    <td className="text-right"><Link to={`/incidents/${incident.id}`} className="text-xs" style={{ color: 'var(--accent)' }}>Open →</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length === 0 && <p className="muted px-5 py-6 text-center text-xs">No incident matches these filters.</p>}
        </Card>
      )}
    </div>
  );
}

function IncidentDetail({ incidentId }: { incidentId: string }) {
  const navigate = useNavigate();
  const { session, toast } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [approval, setApproval] = useState<{ open: boolean; approve: boolean; note: string }>({ open: false, approve: true, note: '' });

  const query = useAsync(async () => {
    const incident = await repo.get('incidents', incidentId);
    if (!incident) return null;
    const [business, integration, workflow, recoveries, approvals, verifications] = await Promise.all([
      repo.get('businesses', incident.business_id),
      incident.integration_id ? repo.get('integrations', incident.integration_id) : Promise.resolve(null),
      incident.workflow_id ? repo.get('workflows', incident.workflow_id) : Promise.resolve(null),
      repo.list('recovery_actions', { incident_id: incidentId }),
      repo.list('approvals', { incident_id: incidentId }),
      repo.list('verifications', { incident_id: incidentId }),
    ]);
    return { incident, business, integration, workflow, recoveries, approvals, verifications };
  }, [incidentId]);

  const run = async (label: string, task: () => Promise<unknown>, success: string) => {
    setBusy(label);
    setError(null);
    try {
      await task();
      toast(success, 'success');
      query.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  if (query.loading) return <Spinner label="Loading incident…" />;
  if (query.error) return <ErrorNote message={query.error} onRetry={query.reload} />;
  if (!query.data) {
    return <Card><EmptyState icon="incident" title="Incident not found" description="It may belong to another workspace." action={<Button onClick={() => navigate('/incidents')}>Back</Button>} /></Card>;
  }

  const { incident, business, integration, workflow, recoveries, approvals, verifications } = query.data;
  const latestAction = recoveries[0] ?? null;
  const pendingApproval = approvals.find((a) => a.decision === 'pending') ?? null;
  const approved = approvals.some((a) => a.decision === 'approved');
  const authorized = approvals.some((a) => a.decision === 'approved' && a.note.startsWith('AUTHORIZED:'));
  const decided = incident.risk === 'LOW' ? true : approved || approvals.some((a) => a.decision === 'rejected');
  const verified = verifications.length > 0;
  const executed = latestAction ? ['succeeded', 'failed'].includes(latestAction.status) : false;
  const stageDone = [
    true,
    Boolean(incident.diagnosis),
    Boolean(incident.risk),
    decided,
    executed,
    verified,
  ];
  const writable = canWrite(session?.role ?? null);
  const approver = canApprove(session?.role ?? null);

  return (
    <div>
      <div className="mb-3">
        <Link to="/incidents" className="muted text-xs hover:underline">← Incident queue</Link>
      </div>
      <PageHeader
        title={incident.title}
        description={`${business?.name ?? 'Business'} · opened ${formatDate(incident.created_at)} · ${incident.category.replace(/_/g, ' ')}`}
        actions={
          <>
            <StatusBadge value={incident.status} />
            {incident.risk && <Badge tone={incident.risk === 'HIGH' ? 'danger' : incident.risk === 'MEDIUM' ? 'warning' : 'success'}>{incident.risk} risk</Badge>}
            <Button icon="refresh" onClick={query.reload}>Refresh</Button>
          </>
        }
      />

      {error && <div className="mb-3"><Alert tone="danger">{error}</Alert></div>}

      <Card className="mb-4 overflow-x-auto">
        <div className="flex min-w-[640px] items-center gap-1 px-4 py-3">
          {STAGE_LABELS.map((stage, index) => (
            <div key={stage} className="flex flex-1 items-center gap-1">
              <div className="flex items-center gap-1.5">
                <span
                  className="flex h-5 w-5 items-center justify-center rounded-full text-[0.6rem] font-semibold"
                  style={{
                    background: stageDone[index] ? 'var(--success)' : 'var(--panel-2)',
                    color: stageDone[index] ? '#fff' : 'var(--muted)',
                    border: stageDone[index] ? 'none' : '1px solid var(--border-strong)',
                  }}
                >
                  {stageDone[index] ? <Icon name="check" size={11} /> : index + 1}
                </span>
                <span className="text-[0.68rem] font-medium" style={{ color: stageDone[index] ? 'var(--text)' : 'var(--muted)' }}>{stage}</span>
              </div>
              {index < STAGE_LABELS.length - 1 && <span className="h-px flex-1" style={{ background: stageDone[index] ? 'var(--success)' : 'var(--border)' }} />}
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-2 border-t px-4 py-3" style={{ borderColor: 'var(--border)' }}>
          {!incident.diagnosis && (
            <Button size="sm" variant="primary" icon="bolt" loading={busy === 'diagnose'} disabled={!writable || incident.status === 'resolved'} onClick={() => void run('diagnose', () => diagnoseIncident(repo, incident.id), 'Diagnosis saved. Risk assessed.')}>
              Diagnose incident
            </Button>
          )}
          {pendingApproval && approver && (
            <>
              <Button size="sm" variant="primary" icon="check" onClick={() => setApproval({ open: true, approve: true, note: '' })}>Approve / authorize</Button>
              <Button size="sm" variant="danger" icon="close" onClick={() => setApproval({ open: true, approve: false, note: '' })}>Reject</Button>
            </>
          )}
          {incident.diagnosis && incident.status !== 'resolved' && (
            <Button
              size="sm"
              variant="primary"
              icon="recovery"
              loading={busy === 'execute'}
              disabled={!writable || !latestAction || latestAction.status === 'succeeded'}
              onClick={() => void run('execute', async () => {
                const result = await executeIncidentRecovery(repo, incident.id);
                if (!result.executed) throw new Error(result.reason);
                toast(result.reason, 'info');
              }, 'Recovery executed. Verification requested.')}
            >
              Execute recovery
            </Button>
          )}
          <Button size="sm" icon="shield" loading={busy === 'verify'} disabled={!writable} onClick={() => void run('verify', () => verifyIncidentOutcome(repo, incident.id), 'Verification recorded.')}>
            Verify outcome
          </Button>
          {incident.risk && !approved && incident.risk !== 'LOW' && (
            <span className="badge badge-warning self-center">
              {authorized ? 'authorized' : 'waiting for approval'} · {incident.risk} policy
            </span>
          )}
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-[1.35fr_1fr]">
        <div className="space-y-4">
          <Card>
            <CardHeader title="Evidence" description="Raw observations captured at detection time." />
            <div className="px-5 pb-4">
              {incident.evidence.length === 0 ? <p className="muted text-xs">No evidence recorded.</p> : (
                <ul className="space-y-1.5 text-xs">
                  {incident.evidence.map((item, index) => (
                    <li key={index} className="flex gap-2">
                      <span className="mono muted shrink-0">{String(index + 1).padStart(2, '0')}</span>
                      <span className="break-words">{item}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Card>

          <Card>
            <CardHeader title="Diagnosis" description="Rule-based classification and the matching recovery strategy." />
            <div className="px-5 pb-4">
              {!incident.diagnosis ? (
                <div className="space-y-2">
                  <p className="muted text-xs">Not diagnosed yet. Run the diagnosis to classify the failure and assess risk.</p>
                  <Alert tone="neutral" title="Failure class">{incident.category.replace(/_/g, ' ')} · severity {incident.severity}</Alert>
                </div>
              ) : (
                <div className="space-y-2">
                  <p className="text-xs leading-relaxed">{incident.diagnosis.cause}</p>
                  <div className="grid grid-cols-2 gap-2">
                    <Kv label="Strategy">{incident.diagnosis.strategy.replace(/_/g, ' ')}</Kv>
                    <Kv label="Confidence">{Math.round(incident.diagnosis.confidence * 100)}%</Kv>
                    <Kv label="Reversible">{incident.diagnosis.reversible ? 'yes' : 'no'}</Kv>
                    <Kv label="Historical matches">{incident.diagnosis.historicalMatches}</Kv>
                  </div>
                  {incident.diagnosis.matchedIncidentId && (
                    <Link to={`/incidents/${incident.diagnosis.matchedIncidentId}`} className="text-[0.7rem] hover:underline" style={{ color: 'var(--accent)' }}>
                      Matching past incident →
                    </Link>
                  )}
                  {incident.diagnosis.evidence.length > 0 && (
                    <div className="mt-2">
                      <div className="muted mb-1 text-[0.65rem] font-semibold uppercase tracking-[0.05em]">Diagnosis evidence</div>
                      <ul className="space-y-1 text-[0.7rem]">
                        {incident.diagnosis.evidence.map((item, index) => <li key={index}>• {item}</li>)}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          </Card>

          <Card>
            <CardHeader title="Recovery plan" description="Executed by deterministic code with an idempotency key." />
            <div className="px-5 pb-4">
              {!latestAction ? (
                <p className="muted text-xs">No recovery planned yet.</p>
              ) : (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="accent">{latestAction.strategy.replace(/_/g, ' ')}</Badge>
                    <StatusBadge value={latestAction.status} />
                    <span className="muted mono">{latestAction.idempotency_key}</span>
                  </div>
                  <ol className="stage space-y-1.5 text-xs">
                    {latestAction.plan.map((step, index) => (
                      <li key={index} className={cn('relative', latestAction.status === 'succeeded' && 'stage-done')}>{step}</li>
                    ))}
                  </ol>
                  {latestAction.result && <Alert tone={latestAction.status === 'failed' ? 'danger' : 'success'}>{latestAction.result}</Alert>}
                  <Kv label="Risk">{latestAction.risk}</Kv>
                  <Kv label="Executed">{latestAction.executed_at ? formatDate(latestAction.executed_at) : 'not yet'}</Kv>
                </div>
              )}
            </div>
          </Card>

          <Card>
            <CardHeader title="Verification records" description="Expected result versus the authoritative record." />
            <div className="px-5 pb-4">
              {verifications.length === 0 ? (
                <p className="muted text-xs">No verification yet. An HTTP 200 does not prove the outcome.</p>
              ) : (
                <div className="space-y-3">
                  {verifications.map((verification) => (
                    <div key={verification.id} className="rounded-lg border p-3" style={{ borderColor: 'var(--border)' }}>
                      <div className="flex items-center justify-between gap-2">
                        <StatusBadge value={verification.status} />
                        <span className="muted text-[0.68rem]">{formatDate(verification.verified_at)}</span>
                      </div>
                      <div className="mt-2 space-y-1">
                        {verification.checks.map((check, index) => (
                          <div key={`${verification.id}-${index}`} className="flex items-start justify-between gap-2 text-[0.7rem]">
                            <span>
                              <span className="font-medium">{check.name}</span>
                              <span className="muted block">
                                expected {String(check.expected)} · actual {String(check.actual)}
                              </span>
                            </span>
                            <Badge tone={check.passed ? 'success' : 'danger'}>{check.passed ? 'pass' : 'fail'}</Badge>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </Card>
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader title="Context" />
            <div className="px-5 pb-4">
              <Kv label="Incident ID"><span className="mono">{incident.id}</span></Kv>
              <Kv label="Business">{business ? <Link to={`/businesses/${business.id}`} className="hover:underline">{business.name}</Link> : '—'}</Kv>
              <Kv label="Integration">{integration ? integration.name : 'none'}</Kv>
              {integration && <Kv label="Integration status"><StatusBadge value={integration.status} /></Kv>}
              <Kv label="Workflow">{workflow ? <Link to={`/workflows/${workflow.id}`} className="hover:underline">{workflow.name}</Link> : 'none'}</Kv>
              <Kv label="Affected record"><span className="mono">{incident.affected_record ?? '—'}</span></Kv>
              <Kv label="Risk level">{incident.risk ?? 'not assessed'}</Kv>
              <Kv label="Attempts">{incident.attempts}</Kv>
              <Kv label="Severity"><StatusBadge value={incident.severity} /></Kv>
              <Kv label="Resolved">{incident.resolved_at ? formatDate(incident.resolved_at) : 'no'}</Kv>
            </div>
          </Card>

          <Card>
            <CardHeader title="Business impact" />
            <p className="px-5 pb-4 text-xs leading-relaxed">{incident.business_impact}</p>
          </Card>

          <Card>
            <CardHeader title="Approval records" description="MEDIUM needs approval. HIGH needs explicit authorization." />
            <div className="space-y-2 px-5 pb-4">
              {approvals.length === 0 ? (
                <p className="muted text-xs">No approval required or requested yet.</p>
              ) : (
                approvals.map((record) => (
                  <div key={record.id} className="rounded-lg border p-2.5 text-[0.7rem]" style={{ borderColor: 'var(--border)' }}>
                    <div className="flex items-center justify-between gap-2">
                      <StatusBadge value={record.decision} />
                      <span className="muted">{formatDate(record.created_at)}</span>
                    </div>
                    <div className="muted mt-1">requested by {record.requested_by}</div>
                    {record.decided_by && <div className="muted">decided by {record.decided_by}</div>}
                    <div className="mt-1 break-words">{record.note}</div>
                  </div>
                ))
              )}
            </div>
          </Card>

          <Card>
            <CardHeader title="Recovery attempts" />
            <div className="space-y-2 px-5 pb-4">
              {recoveries.length === 0 ? (
                <p className="muted text-xs">No attempt yet.</p>
              ) : (
                recoveries.map((action) => (
                  <div key={action.id} className="flex items-start justify-between gap-2 text-[0.7rem]">
                    <div>
                      <div className="font-medium">{action.strategy.replace(/_/g, ' ')}</div>
                      <div className="muted">{action.executed_at ? formatDate(action.executed_at) : 'not executed'}</div>
                      {action.result && <div className="muted mt-0.5 break-words">{action.result}</div>}
                    </div>
                    <StatusBadge value={action.status} />
                  </div>
                ))
              )}
            </div>
          </Card>

          <Alert tone="neutral" title="Policy">
            LOW risk may use a predefined safe recovery automatically. MEDIUM requires human approval. HIGH requires
            explicit authorization from an owner or admin. Irreversible actions never run automatically.
          </Alert>
        </div>
      </div>

      <Modal
        open={approval.open}
        onClose={() => setApproval({ ...approval, open: false })}
        title={approval.approve ? 'Approve recovery' : 'Reject recovery'}
        description={
          incident.risk === 'HIGH'
            ? 'HIGH risk: add an authorization reference. It is stored in the approval record.'
            : 'Add a short note for the audit record.'
        }
        footer={
          <>
            <Button onClick={() => setApproval({ ...approval, open: false })}>Cancel</Button>
            <Button
              variant={approval.approve ? 'primary' : 'danger'}
              loading={busy === 'approval'}
              onClick={() => void run('approval', () => decideIncident(repo, incident.id, { approve: approval.approve, note: approval.note }), approval.approve ? 'Decision recorded. Recovery is allowed by policy.' : 'Recovery rejected.').then(() => setApproval({ ...approval, open: false }))}
            >
              {approval.approve ? 'Approve' : 'Reject'}
            </Button>
          </>
        }
      >
        <Field label={approval.approve ? 'Approval note / authorization reference' : 'Reason for rejection'} hint={incident.risk === 'HIGH' && approval.approve ? 'Required for HIGH risk.' : undefined}>
          <Textarea value={approval.note} onChange={(e) => setApproval({ ...approval, note: e.target.value })} placeholder={incident.risk === 'HIGH' ? 'Change request CHG-2026-014, approved by CFO' : 'Checked provider state; safe to replay.'} />
        </Field>
        <div className="mt-3">
          <Alert tone={approval.approve ? 'warning' : 'neutral'}>
            The decision is recorded with your email and timestamp. It cannot be edited, only followed by a new decision.
          </Alert>
        </div>
      </Modal>
    </div>
  );
}

export function incidentStatusLabel(status: IncidentStatus): string {
  return status.replace(/_/g, ' ');
}

export function incidentRiskTone(incident: Incident): 'danger' | 'warning' | 'success' | 'neutral' {
  if (incident.risk === 'HIGH') return 'danger';
  if (incident.risk === 'MEDIUM') return 'warning';
  if (incident.risk === 'LOW') return 'success';
  return 'neutral';
}
