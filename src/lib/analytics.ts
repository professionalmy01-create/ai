import type {
  Business,
  Incident,
  Integration,
  RecoveryAction,
  VerificationRecord,
  Workflow,
  WorkflowExecution,
} from '@shared/types';

/**
 * All metrics are derived from persisted rows. Nothing here invents a number:
 * an empty workspace returns zeros.
 */
export interface Metrics {
  totalBusinesses: number;
  activeBusinesses: number;
  connectedIntegrations: number;
  healthyIntegrations: number;
  failedIntegrations: number;
  activeWorkflows: number;
  executions: number;
  activeIncidents: number;
  resolvedIncidents: number;
  recoveriesSucceeded: number;
  recoveriesFailed: number;
  recoverySuccessRate: number;
  verificationsPassed: number;
  verificationsTotal: number;
  verificationSuccessRate: number;
  pendingApprovals: number;
}

const rate = (part: number, total: number) => (total === 0 ? 0 : Math.round((part / total) * 100));

export function computeMetrics(input: {
  businesses: Business[];
  integrations: Integration[];
  workflows: Workflow[];
  executions: WorkflowExecution[];
  incidents: Incident[];
  recoveries: RecoveryAction[];
  verifications: VerificationRecord[];
  pendingApprovals: number;
}): Metrics {
  const recoveriesSucceeded = input.recoveries.filter((a) => a.status === 'succeeded').length;
  const recoveriesFailed = input.recoveries.filter((a) => a.status === 'failed').length;
  const verificationsPassed = input.verifications.filter((v) => v.status === 'passed').length;
  return {
    totalBusinesses: input.businesses.length,
    activeBusinesses: input.businesses.filter((b) => b.status === 'active').length,
    connectedIntegrations: input.integrations.filter((i) => i.status === 'connected').length,
    healthyIntegrations: input.integrations.filter((i) => i.status === 'connected').length,
    failedIntegrations: input.integrations.filter((i) => i.status === 'error').length,
    activeWorkflows: input.workflows.filter((w) => w.status === 'active').length,
    executions: input.executions.length,
    activeIncidents: input.incidents.filter((i) => i.status !== 'resolved').length,
    resolvedIncidents: input.incidents.filter((i) => i.status === 'resolved').length,
    recoveriesSucceeded,
    recoveriesFailed,
    recoverySuccessRate: rate(recoveriesSucceeded, recoveriesSucceeded + recoveriesFailed),
    verificationsPassed,
    verificationsTotal: input.verifications.length,
    verificationSuccessRate: rate(verificationsPassed, input.verifications.length),
    pendingApprovals: input.pendingApprovals,
  };
}

export function dailyCounts<T>(
  rows: T[],
  getDate: (row: T) => string | null | undefined,
  days = 7,
  now: Date = new Date(),
): { label: string; value: number }[] {
  const buckets = new Map<string, number>();
  const labels: string[] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const date = new Date(now);
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() - i);
    const key = date.toISOString().slice(0, 10);
    labels.push(key);
    buckets.set(key, 0);
  }
  for (const row of rows) {
    const raw = getDate(row);
    if (!raw) continue;
    const key = new Date(raw).toISOString().slice(0, 10);
    if (buckets.has(key)) buckets.set(key, (buckets.get(key) ?? 0) + 1);
  }
  return labels.map((key) => ({
    label: new Date(`${key}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: '2-digit' }),
    value: buckets.get(key) ?? 0,
    hint: key,
  }));
}

export function countBy<T>(rows: T[], key: (row: T) => string): { key: string; value: number }[] {
  const map = new Map<string, number>();
  for (const row of rows) {
    const k = key(row) || 'unknown';
    map.set(k, (map.get(k) ?? 0) + 1);
  }
  return [...map.entries()]
    .map(([k, value]) => ({ key: k, value }))
    .sort((a, b) => b.value - a.value);
}

export function executionDuration(execution: WorkflowExecution): number | null {
  if (!execution.finished_at) return null;
  const ms = new Date(execution.finished_at).getTime() - new Date(execution.started_at).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function averageDuration(executions: WorkflowExecution[]): number | null {
  const values = executions
    .map((e) => executionDuration(e))
    .filter((v): v is number => v !== null && v >= 0);
  if (!values.length) return null;
  return Math.round(values.reduce((a, b) => a + b, 0) / values.length);
}
