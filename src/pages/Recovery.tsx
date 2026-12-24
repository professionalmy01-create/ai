import { Link, useNavigate } from 'react-router-dom';
import { repo } from '@/lib/client';
import { formatDate, timeAgo, useAsync } from '@/lib/hooks';
import { useApp } from '@/state/AppContext';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorNote,
  PageHeader,
  Spinner,
  StatusBadge,
} from '@/components/ui';
import { Icon } from '@/components/icons';

const STAGES = ['Detect', 'Diagnose', 'Assess risk', 'Decide', 'Execute', 'Verify'];

const POLICIES = [
  {
    level: 'LOW',
    tone: 'success' as const,
    text: 'Predefined safe recovery may run automatically: replay with an idempotency key, wait and retry, refresh a credential.',
    rule: 'No irreversible action. No billing mutation.',
  },
  {
    level: 'MEDIUM',
    tone: 'warning' as const,
    text: 'A human must approve the planned recovery. Approval is stored with the approver and the note.',
    rule: 'Schema repairs, resends and reconciliations.',
  },
  {
    level: 'HIGH',
    tone: 'danger' as const,
    text: 'Explicit authorization from an owner or admin is required, with a reference. Additional validation must pass.',
    rule: 'Voiding financial records, duplicates, destructive fixes.',
  },
];

export function RecoveryPage() {
  const navigate = useNavigate();
  const { session } = useApp();

  const query = useAsync(async () => {
    const [incidents, recoveries, approvals, verifications, businesses] = await Promise.all([
      repo.list('incidents'),
      repo.list('recovery_actions'),
      repo.list('approvals'),
      repo.list('verifications'),
      repo.list('businesses'),
    ]);
    return { incidents, recoveries, approvals, verifications, businesses };
  }, []);

  if (query.loading) return <Spinner label="Loading recovery data…" />;
  const data = query.data;
  if (!data) return null;

  const pending = data.approvals.filter((a) => a.decision === 'pending');
  const succeeded = data.recoveries.filter((a) => a.status === 'succeeded').length;
  const failed = data.recoveries.filter((a) => a.status === 'failed').length;
  const verified = data.verifications.filter((v) => v.status === 'passed').length;
  const businessName = (id: string) => data.businesses.find((b) => b.id === id)?.name ?? '—';
  const incidentTitle = (id: string) => data.incidents.find((i) => i.id === id)?.title ?? 'Incident';
  const stageCounts = [
    data.incidents.length,
    data.incidents.filter((i) => i.diagnosis).length,
    data.incidents.filter((i) => i.risk).length,
    data.incidents.filter((i) => i.status === 'awaiting_approval' || i.status === 'diagnosed' || i.status === 'resolved').length,
    data.recoveries.length,
    data.verifications.length,
  ];

  return (
    <div>
      <PageHeader
        title="Recovery"
        description="The reliability control room: what is waiting for a decision, what ran, and what verification proved."
        actions={<Button variant="primary" icon="incident" onClick={() => navigate('/incidents')}>Incident queue</Button>}
      />

      {query.error && <div className="mb-3"><ErrorNote message={query.error} onRetry={query.reload} /></div>}

      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="p-4">
          <div className="muted text-[0.7rem] uppercase tracking-[0.05em]">Recovery succeeded</div>
          <div className="kpi-value mt-1">{succeeded}</div>
          <div className="muted text-[0.68rem]">{failed} failed</div>
        </Card>
        <Card className="p-4">
          <div className="muted text-[0.7rem] uppercase tracking-[0.05em]">Awaiting decision</div>
          <div className="kpi-value mt-1" style={{ color: pending.length ? 'var(--warning)' : undefined }}>{pending.length}</div>
          <div className="muted text-[0.68rem]">Medium and high risk</div>
        </Card>
        <Card className="p-4">
          <div className="muted text-[0.7rem] uppercase tracking-[0.05em]">Verified outcomes</div>
          <div className="kpi-value mt-1">{verified}</div>
          <div className="muted text-[0.68rem]">{data.verifications.length} verification records</div>
        </Card>
        <Card className="p-4">
          <div className="muted text-[0.7rem] uppercase tracking-[0.05em]">Open incidents</div>
          <div className="kpi-value mt-1" style={{ color: data.incidents.some((i) => i.status !== 'resolved') ? 'var(--danger)' : undefined }}>
            {data.incidents.filter((i) => i.status !== 'resolved').length}
          </div>
          <div className="muted text-[0.68rem]">{data.incidents.length} total</div>
        </Card>
      </div>

      <Card className="mb-4">
        <CardHeader title="Pipeline coverage" description="How far each incident has travelled through the reliability pipeline." />
        <div className="grid grid-cols-2 gap-2 px-5 pb-4 sm:grid-cols-3 lg:grid-cols-6">
          {STAGES.map((stage, index) => (
            <div key={stage} className="rounded-lg border p-2.5" style={{ borderColor: 'var(--border)' }}>
              <div className="muted flex items-center gap-1 text-[0.62rem] uppercase tracking-[0.05em]">
                <span>{index + 1}</span>
                {stage}
              </div>
              <div className="mt-1 text-lg font-semibold">{stageCounts[index]}</div>
            </div>
          ))}
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
        <Card>
          <CardHeader title="Approval queue" description="A human decision unblocks the planned action." action={<Badge tone={pending.length ? 'warning' : 'success'}>{pending.length} pending</Badge>} />
          <div className="px-5 pb-4">
            {pending.length === 0 ? (
              <EmptyState icon="shield" title="Nothing waiting" description="When a medium or high risk recovery is planned, it appears here for a decision." />
            ) : (
              <div className="space-y-2">
                {pending.map((approval) => {
                  const incident = data.incidents.find((i) => i.id === approval.incident_id);
                  return (
                    <div key={approval.id} className="rounded-lg border p-3" style={{ borderColor: 'var(--border)' }}>
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium">{incidentTitle(approval.incident_id)}</div>
                          <div className="muted text-[0.65rem]">
                            {incident ? businessName(incident.business_id) : '—'} · requested by {approval.requested_by} · {timeAgo(approval.created_at)}
                          </div>
                        </div>
                        {incident?.risk && <Badge tone={incident.risk === 'HIGH' ? 'danger' : 'warning'}>{incident.risk} risk</Badge>}
                      </div>
                      <p className="muted mt-1 text-[0.68rem]">{approval.note}</p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        <Button size="sm" variant="primary" icon="check" onClick={() => navigate(`/incidents/${approval.incident_id}`)}>
                          Review and decide
                        </Button>
                        {incident?.risk === 'HIGH' && <Badge tone="danger">explicit authorization</Badge>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Card>

        <div className="space-y-4">
          {POLICIES.map((policy) => (
            <Card key={policy.level} className="p-4">
              <div className="flex items-center justify-between">
                <Badge tone={policy.tone}>{policy.level} risk</Badge>
                <Icon name="shield" size={14} className="opacity-50" />
              </div>
              <p className="mt-2 text-xs leading-relaxed">{policy.text}</p>
              <p className="muted mt-1 text-[0.68rem]">{policy.rule}</p>
            </Card>
          ))}
        </div>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Recovery actions" description="Every plan, whether blocked, failed or verified." />
          <div className="overflow-x-auto pb-2">
            {data.recoveries.length === 0 ? (
              <p className="muted px-5 pb-3 text-xs">No recovery action yet.</p>
            ) : (
              <table className="table">
                <thead><tr><th>Incident</th><th>Strategy</th><th>Risk</th><th>Status</th><th>Executed</th></tr></thead>
                <tbody>
                  {data.recoveries.slice(0, 12).map((action) => (
                    <tr key={action.id}>
                      <td><Link to={`/incidents/${action.incident_id}`} className="hover:underline">{incidentTitle(action.incident_id)}</Link></td>
                      <td className="muted">{action.strategy.replace(/_/g, ' ')}</td>
                      <td>{action.risk}</td>
                      <td><StatusBadge value={action.status} /></td>
                      <td className="muted whitespace-nowrap">{action.executed_at ? formatDate(action.executed_at) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </Card>

        <Card>
          <CardHeader title="Verification records" description="Proof against the authoritative record." />
          <div className="overflow-x-auto pb-2">
            {data.verifications.length === 0 ? (
              <p className="muted px-5 pb-3 text-xs">No verification yet.</p>
            ) : (
              <table className="table">
                <thead><tr><th>Scope</th><th>Status</th><th>Checks</th><th>Verified</th></tr></thead>
                <tbody>
                  {data.verifications.slice(0, 12).map((verification) => (
                    <tr key={verification.id}>
                      <td>
                        {verification.incident_id ? (
                          <Link to={`/incidents/${verification.incident_id}`} className="hover:underline">{incidentTitle(verification.incident_id)}</Link>
                        ) : (
                          <span className="muted">workflow run {verification.execution_id?.slice(0, 8) ?? ''}</span>
                        )}
                        <div className="muted text-[0.65rem]">{businessName(verification.business_id)}</div>
                      </td>
                      <td><StatusBadge value={verification.status} /></td>
                      <td className="muted">{verification.checks.filter((c) => c.passed).length}/{verification.checks.length}</td>
                      <td className="muted whitespace-nowrap">{formatDate(verification.verified_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </Card>
      </div>

      <div className="mt-4">
        <Alert tone="neutral" title="Guardrails">
          Idempotency keys are stored with every plan. Recovery replays reuse the key. Irreversible strategies are never
          auto-approved, and success is recorded only after verification against the authoritative record
          {session?.role === 'viewer' ? '. Your current role can review but not execute recovery.' : '.'}
        </Alert>
      </div>
    </div>
  );
}
