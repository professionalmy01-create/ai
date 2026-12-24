import { useState } from 'react';
import { Link } from 'react-router-dom';
import { repo } from '@/lib/client';
import { averageDuration, countBy, dailyCounts } from '@/lib/analytics';
import { formatDate, timeAgo, useAsync } from '@/lib/hooks';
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
  PageHeader,
  Spinner,
  StatusBadge,
  Tabs,
} from '@/components/ui';
import { BarChart, KpiCard } from '@/components/charts';
import { Icon } from '@/components/icons';

export function MonitoringPage() {
  const { session, toast } = useApp();
  const [tab, setTab] = useState<'overview' | 'executions' | 'integrations'>('overview');
  const [testingAll, setTestingAll] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const writable = canWrite(session?.role ?? null);

  const query = useAsync(async () => {
    const [integrations, businesses, executions, workflows, incidents] = await Promise.all([
      repo.list('integrations'),
      repo.list('businesses'),
      repo.list('workflow_executions'),
      repo.list('workflows'),
      repo.list('incidents'),
    ]);
    return { integrations, businesses, executions, workflows, incidents };
  }, []);

  const testAll = async () => {
    setTestingAll(true);
    let passed = 0;
    let failed = 0;
    try {
      for (const integration of query.data?.integrations ?? []) {
        try {
          const result = await repo.testIntegration(integration.id);
          if (result.ok) passed += 1;
          else failed += 1;
        } catch {
          failed += 1;
        }
      }
      toast(`Connection tests finished: ${passed} passed, ${failed} failed.`, failed ? 'error' : 'success');
      query.reload();
    } finally {
      setTestingAll(false);
    }
  };

  if (query.loading) return <Spinner label="Reading monitoring data…" />;
  const data = query.data;
  if (!data) return null;

  const last7 = data.executions.filter(
    (execution) => Date.parse(execution.started_at) > Date.now() - 7 * 86_400_000,
  );
  const failures = data.executions.filter((e) => e.status === 'failed');
  const successRate = last7.length
    ? Math.round(((last7.length - last7.filter((e) => e.status === 'failed').length) / last7.length) * 100)
    : 0;
  const avg = averageDuration(last7);
  const failureCategories = countBy(data.incidents, (i) => i.category);
  const businessName = (id: string) => data.businesses.find((b) => b.id === id)?.name ?? '—';
  const series = dailyCounts(data.executions, (e) => e.started_at, 14);

  return (
    <div>
      <PageHeader
        title="Monitoring"
        description="Watch connection health, workflow runs and the failure classes that feed the reliability engine."
        actions={
          <>
            <Button icon="refresh" onClick={query.reload}>Refresh</Button>
            <Button variant="primary" icon="bolt" loading={testingAll} disabled={!writable || data.integrations.length === 0} onClick={() => void testAll()}>
              Test all connections
            </Button>
          </>
        }
      />

      {query.error && <div className="mb-3"><ErrorNote message={query.error} onRetry={query.reload} /></div>}

      <div className="mb-4">
        <Tabs
          tabs={[
            { value: 'overview', label: 'Overview' },
            { value: 'executions', label: 'Executions', count: data.executions.length },
            { value: 'integrations', label: 'Integrations', count: data.integrations.length },
          ]}
          value={tab}
          onChange={setTab}
        />
      </div>

      {tab === 'overview' && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <KpiCard label="Execution success (7d)" value={`${successRate}%`} hint={`${last7.length} runs`} tone={successRate < 90 && last7.length ? 'var(--warning)' : undefined} />
            <KpiCard label="Failed runs" value={failures.length} hint="all time" tone={failures.length ? 'var(--danger)' : undefined} />
            <KpiCard label="Average duration" value={avg === null ? '—' : `${avg} ms`} hint="completed runs, last 7 days" />
            <KpiCard label="Unhealthy integrations" value={data.integrations.filter((i) => i.status === 'error').length} hint={`${data.integrations.filter((i) => i.status === 'untested').length} untested`} tone={data.integrations.some((i) => i.status === 'error') ? 'var(--danger)' : undefined} />
          </div>

          <div className="mt-4 grid gap-4 lg:grid-cols-[1.5fr_1fr]">
            <Card>
              <CardHeader title="Executions per day" description="Last 14 days" action={<Badge tone="neutral">{data.executions.length} total</Badge>} />
              <div className="px-5 pb-4"><BarChart data={series} /></div>
            </Card>
            <Card>
              <CardHeader title="Failure classes" description="From incident records, not guesses" />
              <div className="space-y-2 px-5 pb-4">
                {failureCategories.length === 0 ? (
                  <p className="muted text-xs">No incidents recorded yet.</p>
                ) : (
                  failureCategories.map((category) => (
                    <div key={category.key} className="flex items-center justify-between gap-2 text-xs">
                      <span className="capitalize">{category.key.replace(/_/g, ' ')}</span>
                      <span className="flex items-center gap-2">
                        <span className="muted">{category.value}</span>
                        <span className="h-1.5 w-24 overflow-hidden rounded-full" style={{ background: 'var(--border)' }}>
                          <span className="block h-full rounded-full" style={{ width: `${Math.min(100, (category.value / Math.max(...failureCategories.map((c) => c.value))) * 100)}%`, background: 'var(--danger)' }} />
                        </span>
                      </span>
                    </div>
                  ))
                )}
                <div className="mt-2 border-t pt-2" style={{ borderColor: 'var(--border)' }}>
                  <Link to="/incidents" className="text-xs hover:underline" style={{ color: 'var(--accent)' }}>Open incident queue →</Link>
                </div>
              </div>
            </Card>
          </div>

          <Card className="mt-4">
            <CardHeader title="Recent runs" action={<Button size="sm" variant="ghost" icon="arrow" onClick={() => setTab('executions')}>All executions</Button>} />
            <div className="overflow-x-auto pb-2">
              {data.executions.length === 0 ? (
                <p className="muted px-5 pb-3 text-xs">No execution recorded. Run a workflow to start monitoring.</p>
              ) : (
                <table className="table">
                  <thead><tr><th>Workflow</th><th>Business</th><th>Status</th><th>Steps</th><th>Started</th><th>Duration</th></tr></thead>
                  <tbody>
                    {data.executions.slice(0, 6).map((execution) => {
                      const workflow = data.workflows.find((w) => w.id === execution.workflow_id);
                      const duration = execution.finished_at
                        ? Math.max(0, Date.parse(execution.finished_at) - Date.parse(execution.started_at))
                        : null;
                      return (
                        <tr key={execution.id}>
                          <td><Link to={`/workflows/${execution.workflow_id}`} className="font-medium hover:underline">{workflow?.name ?? 'Workflow'}</Link></td>
                          <td className="muted">{businessName(execution.business_id)}</td>
                          <td><StatusBadge value={execution.status} /></td>
                          <td>{execution.steps.length}</td>
                          <td className="muted whitespace-nowrap">{formatDate(execution.started_at)}</td>
                          <td className="muted">{duration === null ? '—' : `${duration} ms`}</td>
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

      {tab === 'executions' && (
        <Card>
          <CardHeader title="Execution log" description="Steps show exactly what each run did, and where it stopped." />
          <div className="px-5 pb-4">
            {data.executions.length === 0 ? (
              <EmptyState icon="monitor" title="No executions" description="Run a workflow to create the first execution record." />
            ) : (
              <div className="space-y-2">
                {data.executions.slice(0, 25).map((execution) => {
                  const workflow = data.workflows.find((w) => w.id === execution.workflow_id);
                  const isOpen = expanded === execution.id;
                  return (
                    <div key={execution.id} className="rounded-lg border" style={{ borderColor: 'var(--border)' }}>
                      <button
                        className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left"
                        onClick={() => setExpanded(isOpen ? null : execution.id)}
                      >
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium">{workflow?.name ?? 'Workflow'}</div>
                          <div className="muted text-[0.65rem]">
                            {execution.trigger_source} · {timeAgo(execution.started_at)} · {execution.steps.length} steps
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <StatusBadge value={execution.status} />
                          <Icon name="chevron" size={14} style={{ transform: isOpen ? 'rotate(180deg)' : undefined }} />
                        </div>
                      </button>
                      {isOpen && (
                        <div className="border-t px-3 py-2" style={{ borderColor: 'var(--border)' }}>
                          {execution.error && <Alert tone="danger" title="Run error">{execution.error}</Alert>}
                          <div className="mt-2 space-y-1.5">
                            {execution.steps.map((step) => (
                              <div key={`${step.nodeId}-${step.startedAt}`} className="flex items-start justify-between gap-2 text-xs">
                                <span className="min-w-0">
                                  <span className="flex items-center gap-1.5">
                                    <Icon name={step.status === 'success' ? 'check' : 'incident'} size={11} />
                                    <span className="font-medium">{step.nodeName}</span>
                                    <span className="muted text-[0.62rem]">{step.type}</span>
                                  </span>
                                  {step.error && <span className="mt-0.5 block text-[0.65rem]" style={{ color: 'var(--danger)' }}>{step.error}</span>}
                                </span>
                                <Badge tone={step.status === 'success' ? 'success' : 'danger'}>{step.status}</Badge>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Card>
      )}

      {tab === 'integrations' && (
        <Card>
          <CardHeader title="Connection health" description="Test an integration to refresh its status and open an incident on failure." />
          <div className="overflow-x-auto pb-2">
            {data.integrations.length === 0 ? (
              <EmptyState icon="plug" title="No integrations" description="Register a system in Integrations to monitor it." />
            ) : (
              <table className="table">
                <thead><tr><th>Integration</th><th>Business</th><th>Status</th><th>Last test</th><th>Timeout</th><th>Last error</th><th /></tr></thead>
                <tbody>
                  {data.integrations.map((integration) => (
                    <tr key={integration.id}>
                      <td>
                        <div className="font-medium">{integration.name}</div>
                        <div className="muted max-w-[240px] truncate text-[0.65rem]">{integration.base_url || 'no endpoint'}</div>
                      </td>
                      <td className="muted">{businessName(integration.business_id)}</td>
                      <td><StatusBadge value={integration.status} /></td>
                      <td className="muted whitespace-nowrap">{integration.last_tested_at ? timeAgo(integration.last_tested_at) : 'never'}</td>
                      <td className="muted">{integration.timeout_ms} ms</td>
                      <td className="muted max-w-[240px] truncate text-[0.68rem]" title={integration.last_error ?? ''}>{integration.last_error ?? '—'}</td>
                      <td className="text-right">
                        <Button
                          size="sm"
                          variant="ghost"
                          icon="bolt"
                          disabled={!writable}
                          onClick={async () => {
                            try {
                              const result = await repo.testIntegration(integration.id);
                              toast(`${integration.name}: ${result.ok ? 'passed' : 'failed'} — ${result.detail}`, result.ok ? 'success' : 'error');
                              query.reload();
                            } catch (e) {
                              toast(e instanceof Error ? e.message : String(e), 'error');
                            }
                          }}
                        >
                          Test
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </Card>
      )}

      <p className="muted mt-4 text-[0.68rem]">
        Success rate counts completed executions only. It is not an uptime claim. Every number on this
        page is read from stored runs.
      </p>
    </div>
  );
}
