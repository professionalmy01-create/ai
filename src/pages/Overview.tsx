import { Link, useNavigate } from 'react-router-dom';
import { modeLabel, repo, supabaseConfigured } from '@/lib/client';
import { computeMetrics, dailyCounts, countBy } from '@/lib/analytics';
import { formatDate, timeAgo, useAsync } from '@/lib/hooks';
import { useApp } from '@/state/AppContext';
import { Alert, Badge, Button, Card, EmptyState, PageHeader, Spinner, StatusBadge } from '@/components/ui';
import { BarChart, ChartCard, Donut, KpiCard } from '@/components/charts';
import { Icon } from '@/components/icons';

export function OverviewPage() {
  const { session } = useApp();
  const navigate = useNavigate();

  const query = useAsync(async () => {
    const [
      businesses,
      integrations,
      workflows,
      executions,
      incidents,
      recoveries,
      verifications,
      approvals,
      notifications,
    ] = await Promise.all([
      repo.list('businesses'),
      repo.list('integrations'),
      repo.list('workflows'),
      repo.list('workflow_executions'),
      repo.list('incidents'),
      repo.list('recovery_actions'),
      repo.list('verifications'),
      repo.list('approvals', { decision: 'pending' }),
      repo.list('notifications'),
    ]);
    return { businesses, integrations, workflows, executions, incidents, recoveries, verifications, approvals, notifications };
  }, []);

  if (query.loading) return <Spinner label="Reading workspace data…" />;
  if (query.error) {
    return <Alert tone="danger" title="Cannot read the workspace">{query.error}</Alert>;
  }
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
  const recentIncidents = data.incidents.slice(0, 5);
  const recentExecutions = data.executions.slice(0, 5);
  const executionSeries = dailyCounts(data.executions, (e) => e.started_at, 7);
  const categories = countBy(data.incidents, (i) => i.category).slice(0, 4);
  const palette = ['var(--accent)', 'var(--danger)', 'var(--warning)', 'var(--success)'];

  return (
    <div>
      <PageHeader
        title={`Welcome back, ${session?.user.full_name.split(' ')[0] ?? 'operator'}`}
        description="Create business infrastructure, connect systems, automate hand-offs and prove that every operation landed."
        actions={
          <>
            <Button icon="plus" variant="primary" onClick={() => navigate('/businesses/new')}>
              Create business
            </Button>
            <Button icon="templates" onClick={() => navigate('/templates')}>Templates</Button>
          </>
        }
      />

      {!supabaseConfigured && (
        <div className="mb-4">
          <Alert tone="warning" title="Local mode">
            {modeLabel}. Accounts and records are stored in this browser. External provider calls
            are simulated, except a live reachability check on a public website with authentication
            “None”. Add the two Supabase environment variables, apply the migrations and deploy the
            Edge Functions to use real integrations (see Settings → Deployment).
          </Alert>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard label="Businesses" value={metrics.totalBusinesses} hint={`${metrics.activeBusinesses} active`} icon={<Icon name="business" size={15} />} />
        <KpiCard label="Connected integrations" value={metrics.connectedIntegrations} hint={`${metrics.failedIntegrations} failing · ${data.integrations.length} total`} icon={<Icon name="plug" size={15} />} tone={metrics.failedIntegrations ? 'var(--danger)' : undefined} />
        <KpiCard label="Active workflows" value={metrics.activeWorkflows} hint={`${metrics.executions} executions recorded`} icon={<Icon name="workflow" size={15} />} />
        <KpiCard label="Open incidents" value={metrics.activeIncidents} hint={`${metrics.resolvedIncidents} resolved`} icon={<Icon name="incident" size={15} />} tone={metrics.activeIncidents ? 'var(--danger)' : undefined} />
      </div>

      {data.businesses.length === 0 ? (
        <Card className="mt-4">
          <EmptyState
            icon="business"
            title="Your workspace is ready for its first business"
            description="Create a business from a template, enable the modules it needs, then connect a system and run a workflow."
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <Button variant="primary" icon="plus" onClick={() => navigate('/businesses/new')}>Create your first business</Button>
                <Button icon="bolt" onClick={() => navigate('/settings')}>Load sandbox data</Button>
              </div>
            }
          />
        </Card>
      ) : (
        <>
          <div className="mt-4 grid gap-4 lg:grid-cols-[1.6fr_1fr]">
            <ChartCard
              title="Workflow executions"
              description="Runs recorded in the last 7 days"
              action={<Badge tone="neutral">{metrics.executions} total</Badge>}
            >
              <BarChart data={executionSeries} />
            </ChartCard>
            <ChartCard title="Incidents by failure class" description="All incidents in this workspace">
              {categories.length === 0 ? (
                <div className="muted flex h-[132px] flex-col items-center justify-center gap-1 text-center text-xs">
                  <Icon name="check" size={18} />
                  <span>No incidents recorded yet.</span>
                </div>
              ) : (
                <Donut
                  segments={categories.map((c, index) => ({
                    label: c.key.replace(/_/g, ' '),
                    value: c.value,
                    color: palette[index % palette.length],
                  }))}
                  centerValue={String(data.incidents.length)}
                  centerLabel="incidents"
                />
              )}
            </ChartCard>
          </div>

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <Card>
              <div className="flex items-center justify-between px-5 pt-4 pb-2">
                <h3 className="text-[0.9375rem] font-semibold">Recent incidents</h3>
                <Link to="/incidents" className="muted text-xs hover:underline">View all</Link>
              </div>
              {recentIncidents.length === 0 ? (
                <p className="muted px-5 pb-5 text-xs">No incidents. Run a workflow to test the reliability pipeline.</p>
              ) : (
                <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
                  {recentIncidents.map((incident) => (
                    <Link
                      key={incident.id}
                      to={`/incidents/${incident.id}`}
                      className="flex items-center justify-between gap-3 px-5 py-2.5 hover:bg-[var(--panel-2)]"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium">{incident.title}</div>
                        <div className="muted mt-0.5 text-[0.68rem]">
                          {incident.category.replace(/_/g, ' ')} · {timeAgo(incident.created_at)}
                          {incident.risk ? ` · ${incident.risk} risk` : ''}
                        </div>
                      </div>
                      <StatusBadge value={incident.status} />
                    </Link>
                  ))}
                </div>
              )}
            </Card>

            <Card>
              <div className="flex items-center justify-between px-5 pt-4 pb-2">
                <h3 className="text-[0.9375rem] font-semibold">Latest workflow runs</h3>
                <Link to="/monitoring" className="muted text-xs hover:underline">Monitoring</Link>
              </div>
              {recentExecutions.length === 0 ? (
                <p className="muted px-5 pb-5 text-xs">No workflow has run yet.</p>
              ) : (
                <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
                  {recentExecutions.map((execution) => {
                    const workflow = data.workflows.find((w) => w.id === execution.workflow_id);
                    return (
                      <Link
                        key={execution.id}
                        to={`/workflows/${execution.workflow_id}`}
                        className="flex items-center justify-between gap-3 px-5 py-2.5 hover:bg-[var(--panel-2)]"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium">{workflow?.name ?? 'Workflow'}</div>
                          <div className="muted mt-0.5 text-[0.68rem]">
                            {execution.trigger_source} · {formatDate(execution.started_at)} · {execution.steps.length} steps
                          </div>
                        </div>
                        <StatusBadge value={execution.status} />
                      </Link>
                    );
                  })}
                </div>
              )}
            </Card>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <Card className="p-4">
              <div className="muted text-[0.7rem] font-medium uppercase tracking-[0.05em]">Recovery success</div>
              <div className="mt-1 flex items-end justify-between">
                <span className="kpi-value">{metrics.recoverySuccessRate}%</span>
                <span className="muted text-[0.68rem]">{metrics.recoveriesSucceeded}/{metrics.recoveriesSucceeded + metrics.recoveriesFailed} actions</span>
              </div>
              <p className="muted mt-1.5 text-[0.68rem] leading-relaxed">Share of executed recovery actions that reached verification.</p>
            </Card>
            <Card className="p-4">
              <div className="muted text-[0.7rem] font-medium uppercase tracking-[0.05em]">Verification success</div>
              <div className="mt-1 flex items-end justify-between">
                <span className="kpi-value">{metrics.verificationSuccessRate}%</span>
                <span className="muted text-[0.68rem]">{metrics.verificationsPassed}/{metrics.verificationsTotal} checks</span>
              </div>
              <p className="muted mt-1.5 text-[0.68rem] leading-relaxed">Business outcomes proven against the authoritative record.</p>
            </Card>
            <Card className="p-4">
              <div className="muted text-[0.7rem] font-medium uppercase tracking-[0.05em]">Approvals waiting</div>
              <div className="mt-1 flex items-end justify-between">
                <span className="kpi-value">{metrics.pendingApprovals}</span>
                <Link to="/recovery" className="badge badge-warning">Review</Link>
              </div>
              <p className="muted mt-1.5 text-[0.68rem] leading-relaxed">Medium risk needs approval. High risk needs explicit authorization.</p>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
