/**
 * AIRE reliability engine.
 *
 * Deterministic rules only: no models, no external inference. Every function is
 * pure so the browser runtime and the Edge Functions run identical logic and the
 * unit tests exercise the shipped code.
 */
import type {
  ApiCallRequest,
  ApiCallResult,
  ApiCaller,
  ApiObservation,
  Diagnosis,
  ExecutionStep,
  FailureCategory,
  Finding,
  Incident,
  MappingRule,
  RecoveryDecision,
  RecoveryPlan,
  RecoveryStrategy,
  RiskAssessment,
  Role,
  SchemaField,
  VerificationCheck,
  VerificationResult,
  WorkflowNode,
  WorkflowRunResult,
} from './types.ts';

const now = () => new Date().toISOString();

export function newId(prefix = 'id'): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') return `${prefix}_${c.randomUUID()}`;
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

/* ------------------------------------------------------------------ */
/* Data mapping                                                        */
/* ------------------------------------------------------------------ */

export function readPath(source: unknown, path: string): unknown {
  if (!path) return source;
  return path.split('.').reduce<unknown>((acc, part) => {
    if (acc === null || acc === undefined) return undefined;
    if (Array.isArray(acc) && /^\d+$/.test(part)) return acc[Number(part)];
    if (typeof acc !== 'object') return undefined;
    return (acc as Record<string, unknown>)[part];
  }, source);
}

export function applyMapping(
  source: Record<string, unknown>,
  rules: MappingRule[],
): Record<string, unknown> {
  if (!rules.length) return { ...source };
  const result: Record<string, unknown> = {};
  for (const rule of rules) {
    const raw = readPath(source, rule.source);
    result[rule.target] = transformValue(raw, rule.transform);
  }
  return result;
}

export function transformValue(value: unknown, transform: MappingRule['transform'] = 'none'): unknown {
  if (value === undefined || value === null) return value;
  switch (transform) {
    case 'trim':
      return typeof value === 'string' ? value.trim() : value;
    case 'number': {
      const n = Number(value);
      return Number.isNaN(n) ? value : n;
    }
    case 'lower':
      return typeof value === 'string' ? value.toLowerCase() : value;
    case 'upper':
      return typeof value === 'string' ? value.toUpperCase() : value;
    case 'boolean':
      return value === true || value === 'true' || value === 1 || value === '1';
    default:
      return value;
  }
}

/* ------------------------------------------------------------------ */
/* Detection                                                           */
/* ------------------------------------------------------------------ */

export interface DetectionContext {
  expectedSchema?: SchemaField[];
  timeoutMs?: number;
  readOnly?: boolean;
  knownIdempotencyKeys?: string[];
}

export function validateSchema(body: unknown, schema: SchemaField[]): string[] {
  if (!schema || schema.length === 0) return [];
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return ['response body is not a JSON object'];
  }
  const obj = body as Record<string, unknown>;
  const issues: string[] = [];
  for (const field of schema) {
    const value = obj[field.name];
    if (value === undefined || value === null) {
      if (field.required !== false) issues.push(`missing required field "${field.name}"`);
      continue;
    }
    const actual = Array.isArray(value) ? 'array' : typeof value;
    if (actual !== field.type) {
      issues.push(`field "${field.name}" expected ${field.type}, received ${actual}`);
    }
  }
  return issues;
}

export function detectFailure(obs: ApiObservation, ctx: DetectionContext = {}): Finding | null {
  const timeoutMs = ctx.timeoutMs ?? 10_000;
  const status = obs.status ?? 0;
  const evidence: string[] = [];
  const base = { detectedAt: now() };

  if (obs.durationMs > timeoutMs) {
    evidence.push(`request took ${obs.durationMs} ms, limit is ${timeoutMs} ms`);
    if (obs.path) evidence.push(`${obs.method ?? 'GET'} ${obs.path} did not answer in time`);
    return { ...base, category: 'timeout', severity: 'medium', evidence, retryable: true };
  }
  if (obs.error && /timeout|abort|ETIMEDOUT|timed out/i.test(obs.error)) {
    evidence.push(`transport error: ${obs.error}`);
    return { ...base, category: 'timeout', severity: 'medium', evidence, retryable: true };
  }
  if (status === 401 || status === 403) {
    evidence.push(`authorization rejected with HTTP ${status}`);
    if (obs.error) evidence.push(obs.error);
    return { ...base, category: 'authorization', severity: 'high', evidence, retryable: false };
  }
  if (status === 429) {
    evidence.push('provider reported rate limiting (HTTP 429)');
    return { ...base, category: 'rate_limit', severity: 'low', evidence, retryable: true };
  }
  if (status === 409) {
    evidence.push('provider reported a conflicting record (HTTP 409)');
    return { ...base, category: 'duplicate_transaction', severity: 'high', evidence, retryable: false };
  }
  if (status === 404) {
    evidence.push('resource not found (HTTP 404)');
    return { ...base, category: 'not_found', severity: 'medium', evidence, retryable: false };
  }
  if (!obs.ok || status >= 500 || status === 0) {
    evidence.push(`request failed with HTTP ${status || 'n/a'}`);
    if (obs.error) evidence.push(obs.error);
    return {
      ...base,
      category: 'api_error',
      severity: status >= 500 || status === 0 ? 'high' : 'medium',
      evidence,
      retryable: !ctx.readOnly ? true : true,
    };
  }
  const schemaIssues = validateSchema(obs.body, ctx.expectedSchema ?? []);
  if (schemaIssues.length) {
    evidence.push(...schemaIssues);
    return { ...base, category: 'schema_mismatch', severity: 'medium', evidence, retryable: false };
  }
  return null;
}

/** Duplicate detection compares business references, not just HTTP status. */
export interface TransactionRecordLike {
  id: string;
  reference: string;
  amount?: number;
  createdAt: string;
  status?: string;
}

export function findDuplicates(
  records: TransactionRecordLike[],
  candidate: { reference: string; amount?: number; at?: string },
  windowMinutes = 15,
): TransactionRecordLike[] {
  const at = new Date(candidate.at ?? now()).getTime();
  const windowMs = windowMinutes * 60_000;
  return records.filter((record) => {
    if (record.reference !== candidate.reference) return false;
    if (
      candidate.amount !== undefined &&
      record.amount !== undefined &&
      Math.abs(record.amount - candidate.amount) > 0.009
    ) {
      return false;
    }
    return Math.abs(at - new Date(record.createdAt).getTime()) <= windowMs;
  });
}

/* ------------------------------------------------------------------ */
/* Diagnosis                                                           */
/* ------------------------------------------------------------------ */

const CATEGORY_RULES: Record<
  FailureCategory,
  { cause: string; strategy: RecoveryStrategy; reversible: boolean; confidence: number; title: string }
> = {
  api_error: {
    cause: 'The provider returned a server error before the operation completed.',
    strategy: 'retry_with_idempotency',
    reversible: true,
    confidence: 0.82,
    title: 'Provider server error',
  },
  timeout: {
    cause: 'The provider did not answer inside the timeout window. The write may have landed.',
    strategy: 'wait_and_retry',
    reversible: true,
    confidence: 0.74,
    title: 'Provider timeout',
  },
  schema_mismatch: {
    cause: 'The provider answered with a payload that does not match the agreed schema.',
    strategy: 'reconcile_state',
    reversible: true,
    confidence: 0.9,
    title: 'Schema mismatch',
  },
  duplicate_transaction: {
    cause: 'A record with the same business reference already exists in the target system.',
    strategy: 'reconcile_state',
    reversible: false,
    confidence: 0.93,
    title: 'Duplicate transaction',
  },
  not_found: {
    cause: 'The referenced record is missing in the target system.',
    strategy: 'resend_payload',
    reversible: true,
    confidence: 0.8,
    title: 'Missing record',
  },
  authorization: {
    cause: 'The stored credential was rejected. The provider requires new authorization.',
    strategy: 'refresh_credentials',
    reversible: true,
    confidence: 0.88,
    title: 'Authorization failure',
  },
  rate_limit: {
    cause: 'The provider quota is exhausted for the current window.',
    strategy: 'wait_and_retry',
    reversible: true,
    confidence: 0.95,
    title: 'Rate limit reached',
  },
  verification_failed: {
    cause: 'The provider accepted the call but the business outcome does not match the request.',
    strategy: 'manual_review',
    reversible: false,
    confidence: 0.85,
    title: 'Business outcome mismatch',
  },
};

export function matchHistoricalIncidents(
  category: FailureCategory,
  history: Pick<Incident, 'id' | 'category' | 'status' | 'diagnosis' | 'integration_id'>[],
  integrationId?: string | null,
): { matches: number; resolved: number; matchedIncidentId?: string } {
  const same = history.filter((i) => i.category === category);
  const sameIntegration = integrationId
    ? same.filter((i) => i.integration_id === integrationId)
    : same;
  const pool = sameIntegration.length ? sameIntegration : same;
  const resolved = pool.filter((i) => i.status === 'resolved').length;
  return { matches: pool.length, resolved, matchedIncidentId: pool[0]?.id };
}

export function diagnose(
  finding: Finding,
  context: {
    integrationName?: string;
    history?: Pick<Incident, 'id' | 'category' | 'status' | 'diagnosis' | 'integration_id'>[];
    integrationId?: string | null;
    affectedModule?: string;
  } = {},
): Diagnosis {
  const rule = CATEGORY_RULES[finding.category];
  const history = matchHistoricalIncidents(
    finding.category,
    context.history ?? [],
    context.integrationId,
  );
  const repeated = history.matches > 0;
  const confidence = Math.min(0.98, rule.confidence + (history.resolved > 0 ? 0.05 : 0));
  const target = context.integrationName ? `integration "${context.integrationName}"` : 'the provider';
  return {
    summary: `${rule.title}: ${rule.cause}`,
    cause: `${rule.title} on ${target}. ${rule.cause}`,
    category: finding.category,
    confidence: Number(confidence.toFixed(2)),
    evidence: [...finding.evidence, ...(repeated ? [`${history.matches} similar incident(s) on record`] : [])],
    strategy: rule.strategy,
    reversible: rule.reversible,
    historicalMatches: history.matches,
    matchedIncidentId: history.matchedIncidentId,
    affectedModule: context.affectedModule,
  };
}

/* ------------------------------------------------------------------ */
/* Risk and decision                                                   */
/* ------------------------------------------------------------------ */

const CATEGORY_WEIGHT: Record<FailureCategory, number> = {
  api_error: 15,
  timeout: 12,
  schema_mismatch: 40,
  duplicate_transaction: 55,
  not_found: 22,
  authorization: 35,
  rate_limit: 5,
  verification_failed: 48,
};

const STRATEGY_WEIGHT: Record<RecoveryStrategy, number> = {
  retry_with_idempotency: 2,
  wait_and_retry: 0,
  refresh_credentials: 6,
  resend_payload: 18,
  reconcile_state: 28,
  void_and_recreate: 62,
  manual_review: 36,
};

export function assessRisk(input: {
  diagnosis: Diagnosis;
  recovery: RecoveryPlan;
  priorAttempts?: number;
  dataSensitivity?: 'low' | 'medium' | 'high';
  integrationStatus?: string;
}): RiskAssessment {
  const reasons: string[] = [];
  let score = 10 + CATEGORY_WEIGHT[input.diagnosis.category];
  reasons.push(`failure class "${input.diagnosis.category}" contributes ${CATEGORY_WEIGHT[input.diagnosis.category]}`);
  score += STRATEGY_WEIGHT[input.recovery.strategy];
  reasons.push(`recovery "${input.recovery.strategy}" contributes ${STRATEGY_WEIGHT[input.recovery.strategy]}`);
  const sensitivity = input.dataSensitivity ?? 'medium';
  const sensitivityWeight = sensitivity === 'high' ? 20 : sensitivity === 'medium' ? 10 : 0;
  score += sensitivityWeight;
  reasons.push(`data sensitivity "${sensitivity}" contributes ${sensitivityWeight}`);
  const attempts = input.priorAttempts ?? 0;
  if (attempts > 0) {
    score += Math.min(24, attempts * 8);
    reasons.push(`${attempts} previous recovery attempt(s) add ${Math.min(24, attempts * 8)}`);
  }
  if (!input.recovery.reversible) {
    score += 25;
    reasons.push('the action cannot be rolled back, +25');
  }
  if (input.integrationStatus === 'error') {
    score += 5;
    reasons.push('integration is currently unhealthy, +5');
  }
  score = Math.min(100, Math.max(0, Math.round(score)));
  let level: RiskAssessment['level'] = score >= 70 ? 'HIGH' : score >= 35 ? 'MEDIUM' : 'LOW';
  if (!input.recovery.reversible && level === 'LOW') {
    level = 'MEDIUM';
    reasons.push('irreversible actions are never auto-approved');
  }
  if (input.recovery.strategy === 'void_and_recreate') {
    level = 'HIGH';
    reasons.push('voiding a financial record always needs explicit authorization');
  }
  return { level, score, reasons };
}

export function decideRecovery(
  risk: RiskAssessment,
  opts: { approved?: boolean; authorized?: boolean; actorRole?: Role } = {},
): RecoveryDecision {
  const reasons = [...risk.reasons];
  if (risk.level === 'LOW') {
    return { mode: 'auto', allowed: true, requiredRole: null, reasons: [...reasons, 'LOW risk may use a predefined safe recovery'] };
  }
  if (risk.level === 'MEDIUM') {
    const allowed = Boolean(opts.approved);
    return {
      mode: 'approval',
      allowed,
      requiredRole: 'operator',
      reasons: [...reasons, allowed ? 'human approval recorded' : 'a human approval is required'],
    };
  }
  const role = opts.actorRole;
  const privileged = role === 'owner' || role === 'admin';
  const allowed = Boolean(opts.approved && opts.authorized && privileged);
  return {
    mode: 'authorization',
    allowed,
    requiredRole: 'admin',
    reasons: [
      ...reasons,
      allowed
        ? 'explicit authorization recorded by a privileged role'
        : 'HIGH risk needs explicit authorization from an owner or admin',
    ],
  };
}

/* ------------------------------------------------------------------ */
/* Recovery planning                                                   */
/* ------------------------------------------------------------------ */

export function planRecovery(input: {
  diagnosis: Diagnosis;
  integrationName?: string;
  reference?: string | null;
  idempotencySeed?: string;
}): RecoveryPlan {
  const key = input.idempotencySeed ?? `${input.reference ?? 'op'}:${input.diagnosis.category}`;
  const idempotencyKey = `aire-${hashString(key)}`;
  const integration = input.integrationName ?? 'the integration';
  const strategies: Record<RecoveryStrategy, Omit<RecoveryPlan, 'strategy' | 'idempotencyKey'>> = {
    retry_with_idempotency: {
      description: `Replay the failed write against ${integration} with the same idempotency key.`,
      steps: ['confirm the provider did not commit the write', 'replay the request with the stored idempotency key', 'read back the record from the provider'],
      maxAttempts: 3,
      backoffSeconds: 20,
      reversible: true,
    },
    wait_and_retry: {
      description: `Wait for the provider window, then replay with an idempotency key.`,
      steps: ['pause for the backoff window', 'query provider state before replay', 'replay with idempotency key', 'read back the record'],
      maxAttempts: 4,
      backoffSeconds: 60,
      reversible: true,
    },
    refresh_credentials: {
      description: 'Rotate the stored credential, then replay the last safe read.',
      steps: ['mark the integration unhealthy', 'require a new credential from the workspace admin', 'test the connection', 'replay the last safe read'],
      maxAttempts: 2,
      backoffSeconds: 15,
      reversible: true,
    },
    resend_payload: {
      description: 'Rebuild the missing record from stored evidence and resend it.',
      steps: ['compare the expected record with the provider state', 'rebuild the payload from the execution evidence', 'create the record once', 'read it back'],
      maxAttempts: 2,
      backoffSeconds: 20,
      reversible: true,
    },
    reconcile_state: {
      description: 'Read the authoritative record and align AIRE state with it. No blind replay.',
      steps: ['read the authoritative record', 'compare each mapped field', 'update the local projection only', 'store the diff as verification evidence'],
      maxAttempts: 1,
      backoffSeconds: 0,
      reversible: true,
    },
    void_and_recreate: {
      description: 'Void the affected record and create a replacement after confirmation.',
      steps: ['collect the original record and its references', 'void the original in the provider', 'create the replacement', 'verify totals and references'],
      maxAttempts: 1,
      backoffSeconds: 0,
      reversible: false,
    },
    manual_review: {
      description: 'Stop automation and hand the case to a human operator with the full evidence.',
      steps: ['freeze automatic retries', 'attach evidence and the expected outcome', 'request a human decision', 'record the outcome'],
      maxAttempts: 1,
      backoffSeconds: 0,
      reversible: false,
    },
  };
  const chosen = strategies[input.diagnosis.strategy];
  return { strategy: input.diagnosis.strategy, idempotencyKey, ...chosen };
}

export function hashString(value: string): string {
  let h1 = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    h1 ^= value.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193) >>> 0;
  }
  return h1.toString(16).padStart(8, '0');
}

/* ------------------------------------------------------------------ */
/* Verification                                                        */
/* ------------------------------------------------------------------ */

export function verifyOutcome(checks: VerificationCheck[]): VerificationResult {
  const passed = checks.length > 0 && checks.every((c) => c.passed);
  const failed = checks.filter((c) => !c.passed);
  const expectedOutcome = checks.map((c) => `${c.name}: ${formatValue(c.expected)}`).join('; ');
  const actualOutcome = checks.map((c) => `${c.name}: ${formatValue(c.actual)}`).join('; ');
  return {
    status: passed ? 'passed' : 'failed',
    checks,
    expectedOutcome: expectedOutcome || 'no checks defined',
    actualOutcome: failed.length ? `${actualOutcome} (${failed.length} check(s) failed)` : actualOutcome,
  };
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return 'missing';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/**
 * A provider that returns HTTP 200 has not proven a business outcome. These
 * checks compare the authoritative record with what the operation promised.
 */
export function buildVerificationChecks(
  kind: 'order' | 'invoice' | 'payment' | 'inventory' | 'booking',
  expected: { reference: string; total?: number; status?: string; quantity?: number },
  actual: { reference?: string; total?: number; status?: string; quantity?: number } | null,
): VerificationCheck[] {
  const checks: VerificationCheck[] = [
    {
      name: `${kind} exists in the authoritative system`,
      expected: expected.reference,
      actual: actual?.reference ?? 'missing',
      passed: Boolean(actual && actual.reference === expected.reference),
      detail: actual ? undefined : 'the provider returned no record for this reference',
    },
  ];
  if (expected.total !== undefined) {
    checks.push({
      name: 'total matches',
      expected: expected.total,
      actual: actual?.total ?? 'missing',
      passed: actual?.total !== undefined && Math.abs(Number(actual.total) - expected.total) < 0.01,
    });
  }
  if (expected.status !== undefined) {
    checks.push({
      name: 'status matches',
      expected: expected.status,
      actual: actual?.status ?? 'missing',
      passed: actual?.status === expected.status,
    });
  }
  if (expected.quantity !== undefined) {
    checks.push({
      name: 'quantity matches',
      expected: expected.quantity,
      actual: actual?.quantity ?? 'missing',
      passed: Number(actual?.quantity) === expected.quantity,
    });
  }
  return checks;
}

/* ------------------------------------------------------------------ */
/* Workflow interpreter (deterministic, sandboxed)                     */
/* ------------------------------------------------------------------ */

export interface WorkflowDefinition {
  id: string;
  name: string;
  retry_max_attempts: number;
  retry_backoff_seconds: number;
}

export interface RunContext {
  trigger: string;
  payload: Record<string, unknown>;
  variables: Record<string, unknown>;
}

export function evaluateCondition(
  field: string,
  operator: string,
  expected: string,
  context: RunContext,
): boolean {
  const actual = readPath(context, field);
  switch (operator) {
    case 'exists':
      return actual !== undefined && actual !== null && actual !== '';
    case 'eq':
      return String(actual) === expected;
    case 'neq':
      return String(actual) !== expected;
    case 'gt':
      return Number(actual) > Number(expected);
    case 'lt':
      return Number(actual) < Number(expected);
    case 'contains':
      return String(actual ?? '').includes(expected);
    default:
      return false;
  }
}

const MAX_STEPS = 200;

export async function runWorkflowGraph(
  _workflow: WorkflowDefinition,
  nodes: WorkflowNode[],
  context: RunContext,
  callApi: ApiCaller,
): Promise<WorkflowRunResult> {
  const startedAt = now();
  const steps: ExecutionStep[] = [];
  const calls: ApiObservation[] = [];
  const variables: Record<string, unknown> = {};
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const start = nodes.find((n) => n.type === 'trigger');
  let error: string | null = null;

  if (!start) {
    return {
      status: 'failed',
      steps,
      startedAt,
      finishedAt: now(),
      error: 'workflow has no trigger node',
      output: {},
      calls,
    };
  }

  let current: WorkflowNode | undefined = start;
  const visited = new Map<string, number>();

  for (let i = 0; i < MAX_STEPS && current; i += 1) {
    const node: WorkflowNode = current;
    const visits = (visited.get(node.id) ?? 0) + 1;
    visited.set(node.id, visits);
    if (visits > 25) {
      error = `node "${node.name}" exceeded the loop guard`;
      steps.push({
        nodeId: node.id,
        nodeName: node.name,
        type: node.type,
        status: 'failed',
        startedAt: now(),
        finishedAt: now(),
        error,
      });
      break;
    }

    const stepStart = now();
    let nextId: string | null = node.next;
    try {
      if (node.type === 'trigger') {
        steps.push({
          nodeId: node.id,
          nodeName: node.name,
          type: node.type,
          status: 'success',
          startedAt: stepStart,
          finishedAt: now(),
          output: { trigger: context.trigger, payload: context.payload },
        });
      } else if (node.type === 'condition') {
        const field = String(node.config.field ?? 'payload');
        const operator = String(node.config.operator ?? 'exists');
        const value = String(node.config.value ?? '');
        const result = evaluateCondition(field, operator, value, { ...context, ...variables, variables });
        nextId = result
          ? ((node.config.onTrue as string) ?? null)
          : ((node.config.onFalse as string) ?? null);
        steps.push({
          nodeId: node.id,
          nodeName: node.name,
          type: node.type,
          status: 'success',
          startedAt: stepStart,
          finishedAt: now(),
          output: { condition: `${field} ${operator} ${value}`, result },
        });
      } else if (node.type === 'delay') {
        const seconds = Math.min(Number(node.config.seconds ?? 0), 5);
        if (seconds > 0) await sleep(seconds * 1000);
        steps.push({
          nodeId: node.id,
          nodeName: node.name,
          type: node.type,
          status: 'success',
          startedAt: stepStart,
          finishedAt: now(),
          output: { waitedSeconds: seconds },
        });
      } else if (node.type === 'action') {
        const systemId = String(node.config.system_id ?? '');
        const action = String(node.config.action ?? 'create_order');
        const mapping = (node.config.mapping as MappingRule[] | undefined) ?? [];
        const body = mapping.length
          ? applyMapping({ ...context.payload, ...variables }, mapping)
          : { ...context.payload };
        const result = await callApi({
          integrationId: systemId,
          method: 'POST',
          path: `/${action}`,
          body: { action, payload: body },
          idempotencyKey: node.config.idempotency_key as string | undefined,
        });
        calls.push({ ...result });
        variables[`${node.id}_result`] = result.body;
        if (!result.ok) throw new Error(`action ${action} failed: HTTP ${result.status}${result.error ? ` ${result.error}` : ''}`);
        steps.push({
          nodeId: node.id,
          nodeName: node.name,
          type: node.type,
          status: 'success',
          startedAt: stepStart,
          finishedAt: now(),
          output: result.body,
        });
      } else if (node.type === 'api_request') {
        const mapping = (node.config.mapping as MappingRule[] | undefined) ?? [];
        const body = mapping.length ? applyMapping(context.payload, mapping) : node.config.body ?? context.payload;
        const result = await callApi({
          integrationId: String(node.config.integration_id ?? ''),
          method: String(node.config.method ?? 'GET'),
          path: String(node.config.path ?? '/'),
          body: String(node.config.method ?? 'GET') === 'GET' ? undefined : body,
          idempotencyKey: node.config.idempotency_key as string | undefined,
        });
        calls.push({ ...result });
        variables[`${node.id}_result`] = result.body;
        if (!result.ok) {
          throw new Error(`request ${node.config.method} ${node.config.path} failed: HTTP ${result.status}`);
        }
        steps.push({
          nodeId: node.id,
          nodeName: node.name,
          type: node.type,
          status: 'success',
          startedAt: stepStart,
          finishedAt: now(),
          output: result.body,
        });
      } else if (node.type === 'webhook') {
        const result = await callApi({
          integrationId: String(node.config.integration_id ?? ''),
          method: 'POST',
          path: String(node.config.path ?? '/webhooks/aire'),
          body: { event: node.config.event ?? 'aire.event', payload: context.payload },
        });
        calls.push({ ...result });
        if (!result.ok) throw new Error(`webhook delivery failed: HTTP ${result.status}`);
        steps.push({
          nodeId: node.id,
          nodeName: node.name,
          type: node.type,
          status: 'success',
          startedAt: stepStart,
          finishedAt: now(),
          output: result.body,
        });
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      steps.push({
        nodeId: node.id,
        nodeName: node.name,
        type: node.type,
        status: 'failed',
        startedAt: stepStart,
        finishedAt: now(),
        error,
      });
      break;
    }

    current = nextId ? byId.get(nextId) : undefined;
    if (!current && nextId) {
      error = `next node ${nextId} not found`;
      break;
    }
  }

  return {
    status: error ? 'failed' : 'success',
    steps,
    startedAt,
    finishedAt: now(),
    error,
    output: variables,
    calls,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function callWithRetry(
  request: ApiCallRequest,
  callApi: ApiCaller,
  opts: { maxAttempts: number; backoffSeconds: number; baseDelayMs?: number },
): Promise<ApiCallResult> {
  const attempts = Math.max(1, opts.maxAttempts);
  let last: ApiCallResult | null = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    last = await callApi(request);
    const retryable = !last.ok && (last.status === 0 || last.status >= 500 || last.status === 429);
    if (last.ok || !retryable || attempt === attempts) return last;
    const wait = (opts.baseDelayMs ?? 10) * attempt;
    await sleep(wait);
  }
  return last as ApiCallResult;
}
