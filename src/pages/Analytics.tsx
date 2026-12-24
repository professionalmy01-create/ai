import { Badge, Card, CardHeader, EmptyState, PageHeader, Spinner, StatusBadge } from '@/components/ui';
import { BarChart, ChartCard, Donut, KpiCard } from '@/components/charts';
import { repo } from '@/lib/client';
import { computeMetrics, countBy, dailyCounts } from '@/lib/analytics';
import { useAsync } from '@/lib/hooks';

export function AnalyticsPage() {
  const query = useAsync(async () => {
    const [businesses, integrations, workflows, executions, incidents, recoveries, verifications, approvals] =
      await Promise.all([
        repo.list('businesses'),
        repo.list('integrations'),
        repo.list('workflows'),
        repo.list('workflow_executions'),
        repo.list('incidents'),
        repo.list('recovery_actions'),
        repo.list('verifications'),
        repo.list('approvals', { decision: 'pending' }),
      ]);
    return { businesses, integrations, workflows, executions, incidents, recoveries, verifications, approvals };
  }, []);

  if (query.loading) return <Spinner label="Computing metrics from stored records…" />;
  const data = query.data;
  if (!data) return null;

  const metrics = computeMetrics({
    businesses: data.businesses,
    integrations: data.integrations,
    workflows: data.workflows,
    executions: data.executions,
    incidents: data.incidents,
    recoveries: data.recoveries,
    verifications: data.verifications,
    pendingApprovals: data.approvals.length,
  });
  const executionSeries = dailyCounts(data.executions, (e) => e.started_at, 14);
  const incidentSeries = dailyCounts(data.incidents, (i) => i.created_at, 14);
  const categories = countBy(data.incidents, (i) => i.category);
  const integrationStates = countBy(data.integrations, (i) => i.status);
  const verificationStates = countBy(data.verifications, (v) => v.status);
  const palette = ['var(--accent)', 'var(--danger)', 'var(--warning)', 'var(--success)', '#a855f7'];

  if (data.businesses.length === 0) {
    return (
      <div>
        <PageHeader title="Analytics" description="Every metric is computed from records your workspace owns. No sample numbers are injected." />
        <Card><EmptyState icon="analytics" title="Nothing to measure yet" description="Create a business, run a workflow and resolve an incident. The dashboard fills with real data." /></Card>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Analytics"
        description="Real database-derived metrics: operations, integration health, recovery and verification performance."
        actions={<Badge tone="neutral">As of {new Date().toLocaleString()}</Badge>}
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard label="Total businesses" value={metrics.totalBusinesses} hint={`${metrics.activeBusinesses} active`} />
        <KpiCard label="Healthy integrations" value={metrics.healthyIntegrations} hint={`${metrics.connectedIntegrations} connected · ${metrics.failedIntegrations} failing`} />
        <KpiCard label="Workflow executions" value={metrics.executions} hint={`${metrics.activeWorkflows} active workflows`} />
        <KpiCard label="Active incidents" value={metrics.activeIncidents} hint={`${metrics.resolvedIncidents} resolved`} />
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard label="Recovery success" value={`${metrics.recoverySuccessRate}%`} hint={`${metrics.recoveriesSucceeded} succeeded · ${metrics.recoveriesFailed} failed`} />
        <KpiCard label="Verification success" value={`${metrics.verificationSuccessRate}%`} hint={`${metrics.verificationsPassed}/${metrics.verificationsTotal} verifications passed`} />
        <KpiCard label="Approvals waiting" value={metrics.pendingApprovals} hint="Medium and high risk actions" />
        <KpiCard label="Connected systems" value={metrics.connectedIntegrations} hint={`${data.integrations.length} registered`} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <ChartCard title="Workflow executions" description="Last 14 days, from execution records">
          <BarChart data={executionSeries} />
        </ChartCard>
        <ChartCard title="Incidents opened" description="Last 14 days, from incident records">
          <BarChart data={incidentSeries} color="var(--danger)" />
        </ChartCard>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <ChartCard title="Failure classes" description="Incidents by category">
          {categories.length === 0 ? (
            <p className="muted py-8 text-center text-xs">No incidents recorded.</p>
          ) : (
            <Donut
              segments={categories.slice(0, 5).map((item, index) => ({
                label: item.key.replace(/_/g, ' '),
                value: item.value,
                color: palette[index % palette.length],
              }))}
              centerValue={String(data.incidents.length)}
              centerLabel="incidents"
            />
          )}
        </ChartCard>
        <ChartCard title="Integration status" description="Registered systems">
          {integrationStates.length === 0 ? (
            <p className="muted py-8 text-center text-xs">No integrations registered.</p>
          ) : (
            <Donut
              segments={integrationStates.map((item, index) => ({
                label: item.key,
                value: item.value,
                color:
                  item.key === 'connected'
                    ? 'var(--success)'
                    : item.key === 'error'
                      ? 'var(--danger)'
                      : palette[index % palette.length],
              }))}
              centerValue={String(data.integrations.length)}
              centerLabel="systems"
            />
          )}
        </ChartCard>
        <ChartCard title="Verification outcomes" description="Business outcomes proven">
          {verificationStates.length === 0 ? (
            <p className="muted py-8 text-center text-xs">No verification recorded.</p>
          ) : (
            <Donut
              segments={verificationStates.map((item) => ({
                label: item.key,
                value: item.value,
                color: item.key === 'passed' ? 'var(--success)' : 'var(--danger)',
              }))}
              centerValue={`${metrics.verificationSuccessRate}%`}
              centerLabel="passed"
            />
          )}
        </ChartCard>
      </div>

      <Card className="mt-4">
        <CardHeader title="Per-business operations" description="Counts are read per business; archived businesses are included." />
        <div className="overflow-x-auto pb-2">
          <table className="table">
            <thead>
              <tr>
                <th>Business</th>
                <th>Status</th>
                <th>Integrations</th>
                <th>Failing</th>
                <th>Workflows</th>
                <th>Runs</th>
                <th>Incidents</th>
                <th>Verifications</th>
              </tr>
            </thead>
            <tbody>
              {data.businesses.map((business) => {
                const integrations = data.integrations.filter((i) => i.business_id === business.id);
                const workflows = data.workflows.filter((w) => w.business_id === business.id);
                const runs = data.executions.filter((e) => e.business_id === business.id);
                const incidents = data.incidents.filter((i) => i.business_id === business.id);
                const verifications = data.verifications.filter((v) => v.business_id === business.id);
                return (
                  <tr key={business.id}>
                    <td className="font-medium">{business.name}</td>
                    <td><StatusBadge value={business.status} /></td>
                    <td>{integrations.length}</td>
                    <td style={{ color: integrations.some((i) => i.status === 'error') ? 'var(--danger)' : undefined }}>
                      {integrations.filter((i) => i.status === 'error').length}
                    </td>
                    <td>{workflows.filter((w) => w.status === 'active').length}/{workflows.length}</td>
                    <td>{runs.length}</td>
                    <td>{incidents.length}</td>
                    <td>
                      {verifications.filter((v) => v.status === 'passed').length}/{verifications.length}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="mt-3 rounded-xl border p-3 text-[0.7rem] leading-relaxed" style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}>
        Recovery success counts recovery actions that reached verification. Verification success counts checks against the
        authoritative record, not HTTP status codes. A provider that answers 200 without creating the record is counted as
        a failure.
      </div>
    </div>
  );
}
