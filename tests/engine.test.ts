import { describe, expect, it } from 'vitest';
import {
  applyMapping,
  assessRisk,
  buildVerificationChecks,
  decideRecovery,
  detectFailure,
  diagnose,
  findDuplicates,
  planRecovery,
  runWorkflowGraph,
  validateSchema,
  verifyOutcome,
} from '@shared/engine';
import type { ApiCaller, Finding, WorkflowNode } from '@shared/types';

describe('failure detection', () => {
  it('detects a timeout before other classes', () => {
    const finding = detectFailure({ ok: false, status: 0, durationMs: 12_000, error: 'abort' }, { timeoutMs: 5_000 });
    expect(finding?.category).toBe('timeout');
  });

  it('detects server errors, authorization, rate limits and duplicates', () => {
    const base = { ok: false, durationMs: 100 };
    expect(detectFailure({ ...base, status: 503 })?.category).toBe('api_error');
    expect(detectFailure({ ...base, status: 401 })?.category).toBe('authorization');
    expect(detectFailure({ ...base, status: 429 })?.category).toBe('rate_limit');
    expect(detectFailure({ ...base, status: 409 })?.category).toBe('duplicate_transaction');
    expect(detectFailure({ ...base, status: 404 })?.category).toBe('not_found');
  });

  it('detects schema mismatches on an HTTP 200 response', () => {
    const finding = detectFailure(
      { ok: true, status: 200, durationMs: 80, body: { accepted: true } },
      { expectedSchema: [{ name: 'status', type: 'string' }] },
    );
    expect(finding?.category).toBe('schema_mismatch');
    expect(finding?.evidence[0]).toContain('status');
    expect(validateSchema({ status: 5 }, [{ name: 'status', type: 'string' }])).toHaveLength(1);
  });

  it('finds duplicate business references inside the window', () => {
    const now = new Date().toISOString();
    const duplicates = findDuplicates(
      [{ id: '1', reference: 'ORD-1', amount: 120, createdAt: now, status: 'confirmed' }],
      { reference: 'ORD-1', amount: 120, at: now },
    );
    expect(duplicates).toHaveLength(1);
    expect(findDuplicates([{ id: '1', reference: 'ORD-1', amount: 99, createdAt: now }], { reference: 'ORD-1', amount: 120, at: now })).toHaveLength(0);
  });
});

describe('diagnosis, risk and decision', () => {
  const finding: Finding = {
    category: 'api_error',
    severity: 'high',
    evidence: ['request failed with HTTP 503'],
    retryable: true,
    detectedAt: new Date().toISOString(),
  };

  it('diagnoses with history and plans an idempotent recovery', () => {
    const diagnosis = diagnose(finding, {
      integrationName: 'Booking engine',
      history: [
        {
          id: 'inc_1',
          category: 'api_error',
          status: 'resolved',
          diagnosis: null,
          integration_id: 'int_1',
        },
      ],
      integrationId: 'int_1',
    });
    expect(diagnosis.strategy).toBe('retry_with_idempotency');
    expect(diagnosis.historicalMatches).toBe(1);
    const plan = planRecovery({ diagnosis, reference: 'BK-1', idempotencySeed: 'inc_2' });
    expect(plan.idempotencyKey).toBe(planRecovery({ diagnosis, reference: 'BK-1', idempotencySeed: 'inc_2' }).idempotencyKey);
    expect(plan.steps.length).toBeGreaterThan(2);
  });

  it('keeps a retry on a sensitive module at MEDIUM and demands approval', () => {
    const diagnosis = diagnose(finding);
    const plan = planRecovery({ diagnosis, idempotencySeed: 'a' });
    const risk = assessRisk({ diagnosis, recovery: plan, dataSensitivity: 'high', priorAttempts: 1 });
    expect(risk.level).toBe('MEDIUM');
    expect(decideRecovery(risk).allowed).toBe(false);
    expect(decideRecovery(risk, { approved: true }).allowed).toBe(true);
  });

  it('never auto-approves an irreversible action and requires authorization for HIGH', () => {
    const diagnosis = diagnose({ ...finding, category: 'duplicate_transaction' });
    const plan = planRecovery({ diagnosis, idempotencySeed: 'b' });
    const risk = assessRisk({ diagnosis, recovery: plan, dataSensitivity: 'high' });
    expect(risk.level).toBe('HIGH');
    expect(decideRecovery(risk).mode).toBe('authorization');
    expect(decideRecovery(risk, { approved: true, authorized: true, actorRole: 'operator' }).allowed).toBe(false);
    expect(decideRecovery(risk, { approved: true, authorized: true, actorRole: 'admin' }).allowed).toBe(true);

    const lowDiagnosis = diagnose({ ...finding, category: 'rate_limit' });
    const low = assessRisk({
      diagnosis: lowDiagnosis,
      recovery: planRecovery({ diagnosis: lowDiagnosis, idempotencySeed: 'c' }),
      dataSensitivity: 'low',
    });
    expect(low.level).toBe('LOW');
    expect(decideRecovery(low).allowed).toBe(true);
  });
});

describe('verification', () => {
  it('fails when the provider accepted the call but the record is missing', () => {
    const checks = buildVerificationChecks('order', { reference: 'ORD-9', total: 10 }, null);
    const result = verifyOutcome(checks);
    expect(result.status).toBe('failed');
    expect(result.checks[0].passed).toBe(false);
  });

  it('passes only when every field matches the authoritative record', () => {
    const passing = verifyOutcome(
      buildVerificationChecks('order', { reference: 'ORD-9', total: 10 }, { reference: 'ORD-9', total: 10 }),
    );
    expect(passing.status).toBe('passed');
    const failing = verifyOutcome(
      buildVerificationChecks('order', { reference: 'ORD-9', total: 10 }, { reference: 'ORD-9', total: 12 }),
    );
    expect(failing.status).toBe('failed');
  });
});

describe('workflow interpreter', () => {
  const nodes: WorkflowNode[] = [
    { id: 't', workflow_id: 'w', type: 'trigger', name: 'Start', config: {}, position: { x: 0, y: 0 }, next: 'c' },
    {
      id: 'c',
      workflow_id: 'w',
      type: 'condition',
      name: 'Has travellers',
      config: { field: 'payload.travellers', operator: 'gt', value: '0', onTrue: 'a', onFalse: 'n' },
      position: { x: 1, y: 0 },
      next: null,
    },
    { id: 'a', workflow_id: 'w', type: 'action', name: 'Create booking', config: { system_id: 's1', action: 'create_booking' }, position: { x: 2, y: 0 }, next: null },
    { id: 'n', workflow_id: 'w', type: 'webhook', name: 'Notify', config: { integration_id: 's1', path: '/notify' }, position: { x: 3, y: 0 }, next: null },
  ];
  const workflow = { id: 'w', name: 'Test', retry_max_attempts: 2, retry_backoff_seconds: 1 };

  it('takes the true branch and maps data', async () => {
    const caller: ApiCaller = async (request) => ({
      status: 201,
      ok: true,
      durationMs: 10,
      simulated: true,
      body: { record: { reference: 'BK-1', kind: 'booking' }, path: request.path },
    });
    const result = await runWorkflowGraph(
      workflow,
      nodes,
      { trigger: 'manual', payload: { travellers: 2, booking_id: 'BK-1' }, variables: {} },
      caller,
    );
    expect(result.status).toBe('success');
    expect(result.steps.map((step) => step.nodeId)).toEqual(['t', 'c', 'a']);
  });

  it('takes the false branch and stops on a failed action', async () => {
    const caller: ApiCaller = async () => ({ status: 503, ok: false, durationMs: 5, simulated: true, body: null });
    const branch = await runWorkflowGraph(
      workflow,
      nodes,
      { trigger: 'manual', payload: { travellers: 0 }, variables: {} },
      caller,
    );
    expect(branch.steps.map((step) => step.nodeId)).toEqual(['t', 'c', 'n']);
    const failed = await runWorkflowGraph(
      workflow,
      nodes,
      { trigger: 'manual', payload: { travellers: 3 }, variables: {} },
      caller,
    );
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('HTTP 503');
  });

  it('maps nested fields without executing user code', () => {
    const mapped = applyMapping(
      { traveller: { email: 'ANA@Example.com' }, total: '480' },
      [
        { source: 'traveller.email', target: 'customer_email', transform: 'lower' },
        { source: 'total', target: 'total', transform: 'number' },
      ],
    );
    expect(mapped).toEqual({ customer_email: 'ana@example.com', total: 480 });
  });
});
