import { assessRisk, buildVerificationChecks, decideRecovery, diagnose, planRecovery } from '@shared/engine';
import type {
  Incident,
  Integration,
  RecoveryAction,
  RecoveryDecision,
  RecoveryPlan,
  RiskAssessment,
  RiskLevel,
  VerificationCheck,
  VerificationResult,
} from '@shared/types';
import { canApprove, canWrite, type Repo } from './repo';

export interface DiagnoseResult {
  incident: Incident;
  plan: RecoveryPlan;
  risk: RiskAssessment;
  decision: RecoveryDecision;
  action: RecoveryAction;
}

async function latestAction(repo: Repo, incidentId: string): Promise<RecoveryAction | null> {
  const rows = await repo.list('recovery_actions', { incident_id: incidentId });
  return rows[0] ?? null;
}

async function integrationFor(repo: Repo, incident: Incident): Promise<Integration | null> {
  if (!incident.integration_id) return null;
  const found = await repo.get('integrations', incident.integration_id);
  return found ?? null;
}

/** DETECT → DIAGNOSE → ASSESS RISK → DECIDE. Persists every stage. */
export async function diagnoseIncident(repo: Repo, incidentId: string): Promise<DiagnoseResult> {
  const incident = await repo.get('incidents', incidentId);
  if (!incident) throw new Error('Incident not found.');
  if (incident.status === 'resolved') throw new Error('This incident is already resolved.');
  const history = (await repo.list('incidents', { business_id: incident.business_id })).filter(
    (i) => i.id !== incident.id,
  );
  const integration = await integrationFor(repo, incident);
  const integrationName = integration?.name;
  const finding = {
    category: incident.category,
    severity: incident.severity,
    evidence: incident.evidence,
    retryable: true,
    detectedAt: incident.created_at,
  };
  const diagnosis = diagnose(finding, {
    integrationName,
    integrationId: incident.integration_id,
    history,
    affectedModule: incident.context?.kind,
  });
  const plan = planRecovery({
    diagnosis,
    integrationName,
    reference: incident.affected_record,
    idempotencySeed: incident.id,
  });
  const risk = assessRisk({
    diagnosis,
    recovery: plan,
    priorAttempts: incident.attempts,
    dataSensitivity: incident.context?.sensitivity ?? 'medium',
    integrationStatus: integration?.status,
  });
  const decision = decideRecovery(risk);

  const needsApproval = decision.mode !== 'auto';
  const updated = await repo.update('incidents', incident.id, {
    diagnosis,
    risk: risk.level,
    status: needsApproval ? 'awaiting_approval' : 'diagnosed',
    evidence: diagnosis.evidence,
  });

  let action = await latestAction(repo, incident.id);
  if (!action || action.status === 'succeeded') {
    action = await repo.insert('recovery_actions', {
      incident_id: incident.id,
      workspace_id: incident.workspace_id,
      strategy: plan.strategy,
      status: 'planned',
      idempotency_key: plan.idempotencyKey,
      plan: plan.steps,
      risk: risk.level,
      result: null,
      created_at: new Date().toISOString(),
      executed_at: null,
    });
  } else {
    action = await repo.update('recovery_actions', action.id, {
      strategy: plan.strategy,
      plan: plan.steps,
      risk: risk.level,
      idempotency_key: plan.idempotencyKey,
      status: 'planned',
    });
  }

  if (needsApproval) {
    const approvals = await repo.list('approvals', { incident_id: incident.id });
    if (!approvals.some((a) => a.decision === 'pending')) {
      const actor = await repo.currentActor();
      await repo.insert('approvals', {
        incident_id: incident.id,
        recovery_action_id: action.id,
        workspace_id: incident.workspace_id,
        requested_by: actor.email,
        decided_by: null,
        decision: 'pending',
        note: risk.level === 'HIGH' ? 'HIGH risk: explicit authorization with a reference is required.' : 'MEDIUM risk: human approval is required.',
        created_at: new Date().toISOString(),
        decided_at: null,
      });
    }
  }

  await repo.log('incident.diagnosed', 'incident', incident.id, {
    category: diagnosis.category,
    strategy: plan.strategy,
    risk: risk.level,
    score: risk.score,
    decision: decision.mode,
  });
  await repo.notify(
    'Incident diagnosed',
    `${incident.title}: ${risk.level} risk, ${plan.strategy.replace(/_/g, ' ')} planned.`,
    needsApproval ? 'warning' : 'info',
  );

  return { incident: updated, plan, risk, decision, action };
}

export async function decideIncident(
  repo: Repo,
  incidentId: string,
  options: { approve: boolean; note: string },
): Promise<void> {
  const actor = await repo.currentActor();
  if (!canApprove(actor.role)) throw new Error('Only operators, admins and owners can decide an approval.');
  const incident = await repo.get('incidents', incidentId);
  if (!incident) throw new Error('Incident not found.');
  const approvals = await repo.list('approvals', { incident_id: incidentId });
  const pending = approvals.find((a) => a.decision === 'pending');
  if (!pending) throw new Error('There is no pending approval for this incident.');
  if (options.approve && incident.risk === 'HIGH' && !options.note.trim()) {
    throw new Error('Add an authorization reference before authorizing a HIGH risk recovery.');
  }
  const note = options.approve
    ? incident.risk === 'HIGH'
      ? `AUTHORIZED: ${options.note.trim()}`
      : `APPROVED: ${options.note.trim() || 'approved by ' + actor.email}`
    : `REJECTED: ${options.note.trim() || 'rejected by ' + actor.email}`;
  await repo.update('approvals', pending.id, {
    decision: options.approve ? 'approved' : 'rejected',
    decided_by: actor.email,
    note,
    decided_at: new Date().toISOString(),
  });
  await repo.update('incidents', incidentId, {
    status: options.approve ? 'diagnosed' : 'failed',
    evidence: [...incident.evidence, `${options.approve ? 'Approved' : 'Rejected'} by ${actor.email}`],
  });
  await repo.log('incident.approval_decided', 'incident', incidentId, {
    decision: options.approve ? 'approved' : 'rejected',
    actor: actor.email,
  });
}

/** EXECUTE → VERIFY. Blocked unless policy allows the action. */
export async function executeIncidentRecovery(
  repo: Repo,
  incidentId: string,
): Promise<{ executed: boolean; reason: string; verification: VerificationResult | null }> {
  const actor = await repo.currentActor();
  if (!canWrite(actor.role)) throw new Error('Your role cannot run recovery actions.');
  const incident = await repo.get('incidents', incidentId);
  if (!incident) throw new Error('Incident not found.');
  if (!incident.risk) throw new Error('Diagnose the incident before running recovery.');
  const action = await latestAction(repo, incidentId);
  if (!action) throw new Error('No recovery plan exists for this incident.');
  const approvals = await repo.list('approvals', { incident_id: incidentId });
  const approved = approvals.some((a) => a.decision === 'approved');
  const authorized = approvals.some(
    (a) => a.decision === 'approved' && a.note.startsWith('AUTHORIZED:'),
  );
  const risk: RiskAssessment = {
    level: incident.risk as RiskLevel,
    score: 0,
    reasons: incident.diagnosis?.evidence ?? [],
  };
  const decision = decideRecovery(risk, { approved, authorized, actorRole: actor.role });
  if (!decision.allowed) {
    await repo.update('recovery_actions', action.id, { status: 'blocked', result: decision.reasons.at(-1) });
    await repo.update('incidents', incidentId, {
      status: 'awaiting_approval',
      evidence: [...new Set([...incident.evidence, 'Recovery blocked by policy'])],
    });
    await repo.log('recovery.blocked', 'incident', incidentId, {
      risk: incident.risk,
      mode: decision.mode,
      reasons: decision.reasons,
    });
    return { executed: false, reason: decision.reasons.at(-1) ?? 'Blocked by policy.', verification: null };
  }

  await repo.update('recovery_actions', action.id, {
    status: 'running',
    executed_at: new Date().toISOString(),
  });
  await repo.update('incidents', incidentId, { status: 'recovering' });

  const plan: RecoveryPlan = {
    strategy: action.strategy,
    description: '',
    steps: action.plan,
    maxAttempts: 1,
    backoffSeconds: 0,
    idempotencyKey: action.idempotency_key,
    reversible: action.risk !== 'HIGH',
  };
  const integration = await integrationFor(repo, incident);
  const result = await repo.executeRecovery(incident, plan, integration);

  await repo.update('incidents', incidentId, {
    attempts: incident.attempts + 1,
    evidence: [
      ...incident.evidence,
      `Recovery attempt ${incident.attempts + 1}: ${result.detail}`,
    ],
  });
  await repo.log('recovery.executed', 'incident', incidentId, {
    strategy: plan.strategy,
    ok: result.ok,
    simulated: result.simulated,
    idempotency_key: plan.idempotencyKey,
  });

  if (!result.ok) {
    await repo.update('recovery_actions', action.id, { status: 'failed', result: result.detail });
    await repo.update('incidents', incidentId, { status: 'failed' });
    await repo.notify('Recovery failed', `${incident.title}: ${result.detail}`, 'error');
    return { executed: true, reason: result.detail, verification: null };
  }

  await repo.update('recovery_actions', action.id, { status: 'succeeded', result: result.detail });
  const verification = await verifyIncidentOutcome(repo, incidentId);
  if (verification.status === 'passed') {
    await repo.update('recovery_actions', action.id, {
      status: 'succeeded',
      result: `${result.detail} Verification passed.`,
    });
    await repo.notify('Incident resolved', `${incident.title} was verified and closed.`, 'success');
  } else {
    await repo.update('incidents', incidentId, { status: 'failed' });
    await repo.notify(
      'Verification failed',
      `${incident.title}: the provider accepted the call but the business outcome does not match.`,
      'error',
    );
  }
  return { executed: true, reason: result.detail, verification };
}

/** INFORMS the truth: probe the authoritative record and compare. */
export async function verifyIncidentOutcome(
  repo: Repo,
  incidentId: string,
): Promise<VerificationResult> {
  const incident = await repo.get('incidents', incidentId);
  if (!incident) throw new Error('Incident not found.');
  const kind = incident.context?.kind ?? 'order';
  const expected = (incident.context?.expected ?? {}) as Record<string, unknown>;
  let checks: VerificationCheck[] = [];

  if (kind === 'connection') {
    const integration = await integrationFor(repo, incident);
    const testedAt = integration?.last_tested_at ?? null;
    const fresh = testedAt ? Date.parse(testedAt) > Date.parse(incident.created_at) : false;
    checks = [
      {
        name: 'integration status is connected',
        expected: 'connected',
        actual: integration?.status ?? 'missing',
        passed: integration?.status === 'connected',
      },
      {
        name: 'connection tested after the incident',
        expected: true,
        actual: fresh,
        passed: fresh,
        detail: fresh ? undefined : 'run the connection test again to prove the fix',
      },
    ];
  } else {
    const record = await repo.probeRecord(incident);
    checks = buildVerificationChecks(
      (kind as 'order' | 'invoice' | 'payment' | 'inventory' | 'booking') ?? 'order',
      {
        reference: String(expected.reference ?? incident.affected_record ?? ''),
        total: expected.total === undefined ? undefined : Number(expected.total),
        quantity: expected.quantity === undefined ? undefined : Number(expected.quantity),
        status: expected.status === undefined ? undefined : String(expected.status),
      },
      record
        ? {
            reference: record.reference,
            total: record.total,
            quantity: record.quantity,
            status: record.status,
          }
        : null,
    );
  }

  const passed = checks.length > 0 && checks.every((c) => c.passed);
  const result: VerificationResult = {
    status: passed ? 'passed' : 'failed',
    checks,
    expectedOutcome: checks.map((c) => `${c.name}: ${String(c.expected)}`).join('; '),
    actualOutcome: checks.map((c) => `${c.name}: ${String(c.actual)}`).join('; '),
  };
  await repo.insert('verifications', {
    workspace_id: incident.workspace_id,
    business_id: incident.business_id,
    incident_id: incident.id,
    execution_id: null,
    expected_outcome: result.expectedOutcome,
    actual_outcome: result.actualOutcome,
    checks: result.checks,
    status: result.status,
    verified_at: new Date().toISOString(),
  });
  if (passed) {
    await repo.update('incidents', incidentId, {
      status: 'resolved',
      resolved_at: new Date().toISOString(),
    });
  }
  await repo.log('incident.verified', 'incident', incidentId, {
    status: result.status,
    checks: result.checks.length,
  });
  return result;
}

export function sensitivityFor(module: string | undefined): 'low' | 'medium' | 'high' {
  if (module === 'billing') return 'high';
  if (module === 'customers') return 'medium';
  return 'low';
}
