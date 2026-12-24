import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import {
  buildVerificationChecks,
  detectFailure,
  hashString,
  runWorkflowGraph,
} from './engine.ts';
import type {
  Business,
  Incident,
  Integration,
  Severity,
  SimulatedRecord,
  Workflow,
  WorkflowExecution,
  WorkflowNode,
} from './types.ts';
import { callTarget, lookupRecord } from './target.ts';
import { audit, notify } from './http.ts';

const recordKindForAction = (action: string): SimulatedRecord['kind'] => {
  if (/booking/i.test(action)) return 'booking';
  if (/invoice/i.test(action)) return 'invoice';
  if (/payment/i.test(action)) return 'payment';
  if (/inventory|stock/i.test(action)) return 'inventory';
  if (/customer/i.test(action)) return 'customer';
  return 'order';
};

const sensitivityForKind = (kind: string | undefined): 'low' | 'medium' | 'high' => {
  if (kind === 'invoice' || kind === 'payment') return 'high';
  if (kind === 'order' || kind === 'booking' || kind === 'inventory') return 'medium';
  return 'low';
};

export async function executeWorkflow(
  admin: SupabaseClient,
  options: {
    workflowId: string;
    triggerSource: string;
    payload: Record<string, unknown>;
    actorId: string | null;
    allowDraft?: boolean;
  },
): Promise<WorkflowExecution> {
  const { data: workflow, error } = await admin
    .from('workflows')
    .select('*')
    .eq('id', options.workflowId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!workflow) throw new Error('Workflow not found.');
  const wf = workflow as Workflow;
  if (wf.status === 'paused') throw new Error('This workflow is paused.');
  if (options.triggerSource !== 'manual' && wf.status !== 'active' && !options.allowDraft) {
    throw new Error('Only active workflows run from events.');
  }

  const { data: nodeRows, error: nodeError } = await admin
    .from('workflow_nodes')
    .select('*')
    .eq('workflow_id', wf.id);
  if (nodeError) throw new Error(nodeError.message);
  const nodes = (nodeRows ?? []) as WorkflowNode[];
  const ordered = [...nodes].sort((a, b) => (a.position?.x ?? 0) - (b.position?.x ?? 0));

  const run = await runWorkflowGraph(
    wf,
    ordered,
    { trigger: options.triggerSource, payload: options.payload, variables: {} },
    async (request) => {
      const { result } = await callTarget(admin, request);
      return result;
    },
  );

  const { data: businessRow } = await admin
    .from('businesses')
    .select('*')
    .eq('id', wf.business_id)
    .maybeSingle();
  const business = businessRow as Business | null;

  const idempotencyKey = `aire-${hashString(`${wf.id}:${run.startedAt}:${JSON.stringify(options.payload)}`)}`;
  const { data: executionRow, error: execError } = await admin
    .from('workflow_executions')
    .insert({
      workflow_id: wf.id,
      workspace_id: wf.workspace_id,
      business_id: wf.business_id,
      status: run.status,
      trigger_source: options.triggerSource,
      started_at: run.startedAt,
      finished_at: run.finishedAt,
      steps: run.steps,
      idempotency_key: idempotencyKey,
      error: run.error,
    })
    .select('*')
    .single();
  if (execError) throw new Error(execError.message);
  const execution = executionRow as WorkflowExecution;

  await audit(
    admin,
    {
      userId: options.actorId ?? business?.created_by ?? '',
      email: 'system@aire',
      workspaceId: wf.workspace_id,
    },
    'workflow.executed',
    'workflow',
    wf.id,
    { execution_id: execution.id, status: run.status, trigger: options.triggerSource },
  );

  if (run.status === 'failed') {
    await openIncident(admin, { workflow: wf, nodes: ordered, execution, business });
  } else {
    const failures = await verifyExecution(admin, { workflow: wf, execution, nodes: ordered });
    if (failures.length > 0) {
      const failure = failures[0];
      const triggerPayload =
        (execution.steps[0]?.output as { payload?: Record<string, unknown> } | undefined)?.payload ?? {};
      const reference =
        failure.reference ??
        String(triggerPayload.reference ?? triggerPayload.order_id ?? triggerPayload.booking_id ?? '') ??
        null;
      await admin
        .from('workflow_executions')
        .update({ status: 'failed', error: failure.reason })
        .eq('id', execution.id);
      const { data: incidentRow } = await admin
        .from('incidents')
        .insert({
          workspace_id: wf.workspace_id,
          business_id: wf.business_id,
          integration_id: failure.systemId || null,
          workflow_id: wf.id,
          category: 'verification_failed',
          severity: 'high',
          title: `Unverified outcome in ${wf.name}`,
          evidence: [
            failure.reason,
            `execution ${execution.id} reported success at the transport layer`,
            `expected record: ${reference ?? 'not provided'}`,
          ],
          business_impact:
            'The provider accepted the request but the business record cannot be proven. Treat the operation as incomplete until a human verifies it.',
          status: 'open',
          affected_record: reference,
          context: {
            kind: failure.kind,
            expected: {
              reference: reference ?? undefined,
              total: triggerPayload.total,
              quantity: triggerPayload.travellers ?? triggerPayload.quantity,
              status: failure.kind === 'payment' ? 'settled' : 'confirmed',
            },
            sensitivity: 'high',
            system_id: failure.systemId,
            node_id: failure.nodeId,
          },
          attempts: 0,
        })
        .select('id')
        .single();
      if (business?.created_by) {
        await notify(
          admin,
          business.created_by,
          wf.workspace_id,
          'Verification failed',
          `${wf.name}: ${failure.reason}`,
          'error',
        );
      }
      if (incidentRow) {
        await audit(
          admin,
          { userId: business?.created_by ?? '', email: 'system@aire', workspaceId: wf.workspace_id },
          'incident.opened',
          'incident',
          incidentRow.id,
          { category: 'verification_failed', execution_id: execution.id },
        );
      }
    }
  }
  return execution;
}

async function openIncident(
  admin: SupabaseClient,
  ctx: {
    workflow: Workflow;
    nodes: WorkflowNode[];
    execution: WorkflowExecution;
    business: Business | null;
  },
): Promise<void> {
  const failed = ctx.execution.steps.find((step) => step.status === 'failed');
  if (!failed) return;
  const node = ctx.nodes.find((n) => n.id === failed.nodeId);
  const systemId = String(node?.config?.system_id ?? node?.config?.integration_id ?? '');
  const { data: integrationRow } = systemId
    ? await admin.from('integrations').select('*').eq('id', systemId).maybeSingle()
    : { data: null };
  const integration = integrationRow as Integration | null;
  const statusMatch = /HTTP (\d{3})/.exec(failed.error ?? '');
  const finding = detectFailure(
    {
      ok: false,
      status: statusMatch ? Number(statusMatch[1]) : 0,
      durationMs: 0,
      error: failed.error,
      method: String(node?.config?.method ?? 'POST'),
      path: String(node?.config?.path ?? '/'),
    },
    { expectedSchema: integration?.expected_schema ?? [], timeoutMs: integration?.timeout_ms ?? 10_000 },
  );
  const category = finding?.category ?? 'api_error';
  const severity: Severity = finding?.severity ?? 'high';
  const triggerPayload = (ctx.execution.steps[0]?.output as { payload?: Record<string, unknown> } | undefined)?.payload ?? {};
  const reference =
    String(
      triggerPayload.reference ??
        triggerPayload.order_id ??
        triggerPayload.booking_id ??
        triggerPayload.invoice_id ??
        '',
    ) || null;
  const kind = recordKindForAction(String(node?.config?.action ?? 'create_order'));
  const module = kind === 'invoice' || kind === 'payment' ? 'billing' : kind === 'customer' ? 'customers' : 'orders';

  const { data: incidentRow, error } = await admin
    .from('incidents')
    .insert({
      workspace_id: ctx.workflow.workspace_id,
      business_id: ctx.workflow.business_id,
      integration_id: integration?.id ?? null,
      workflow_id: ctx.workflow.id,
      category,
      severity,
      title: `${category.replace(/_/g, ' ')} in ${ctx.workflow.name}`,
      evidence: [
        ...(finding?.evidence ?? []),
        `execution ${ctx.execution.id} stopped at node "${failed.nodeName}"`,
        `payload reference: ${reference ?? 'not provided'}`,
      ],
      business_impact: `${kind} flow for ${ctx.business?.name ?? 'the business'} is incomplete. Dependent ${module} operations cannot be reconciled until the outcome is verified.`,
      status: 'open',
      affected_record: reference,
      context: {
        kind,
        expected: {
          reference: reference ?? undefined,
          total: triggerPayload.total,
          quantity: triggerPayload.travellers ?? triggerPayload.quantity,
          status: kind === 'payment' ? 'settled' : 'confirmed',
        },
        sensitivity: sensitivityForKind(kind),
        node_id: node?.id,
        system_id: systemId,
      },
    })
    .select('*')
    .single();
  if (error) throw new Error(error.message);
  const incident = incidentRow as Incident;

  if (ctx.business?.created_by) {
    await notify(
      admin,
      ctx.business.created_by,
      ctx.workflow.workspace_id,
      'Incident opened',
      `${incident.title} — ${finding?.evidence[0] ?? 'workflow step failed'}`,
      'error',
    );
  }
  await audit(
    admin,
    {
      userId: ctx.business?.created_by ?? '',
      email: 'system@aire',
      workspaceId: ctx.workflow.workspace_id,
    },
    'incident.opened',
    'incident',
    incident.id,
    { execution_id: ctx.execution.id, category },
  );
}

interface VerificationFailure {
  reason: string;
  reference: string | null;
  kind: SimulatedRecord['kind'];
  nodeId: string;
  systemId: string;
}

async function verifyExecution(
  admin: SupabaseClient,
  ctx: { workflow: Workflow; execution: WorkflowExecution; nodes: WorkflowNode[] },
): Promise<VerificationFailure[]> {
  const failures: VerificationFailure[] = [];
  for (const step of ctx.execution.steps) {
    if (step.type !== 'action' || step.status !== 'success') continue;
    const output = step.output as Record<string, unknown> | undefined;
    const record = output?.record as Record<string, unknown> | undefined;
    const node = ctx.nodes.find((n) => n.id === step.nodeId);
    const systemId = String(node?.config?.system_id ?? node?.config?.integration_id ?? '');
    if (!record?.reference) {
      const reason = `Provider returned HTTP 200 for "${step.nodeName}" without a business record. The outcome is unverified.`;
      await admin.from('verifications').insert({
        workspace_id: ctx.workflow.workspace_id,
        business_id: ctx.workflow.business_id,
        execution_id: ctx.execution.id,
        expected_outcome: 'a business record exists for the operation',
        actual_outcome: 'the provider returned no record',
        checks: [
          {
            name: 'business record exists',
            expected: true,
            actual: false,
            passed: false,
            detail: 'HTTP 200 is not proof of a business outcome',
          },
        ],
        status: 'failed',
        verified_at: new Date().toISOString(),
      });
      failures.push({ reason, reference: null, kind: 'order', nodeId: step.nodeId, systemId });
      continue;
    }
    const kind = (record.kind as SimulatedRecord['kind']) ?? 'order';
    const reference = String(record.reference);
    const actual = await lookupRecord(admin, ctx.workflow.business_id, reference);
    const checks = buildVerificationChecks(
      kind,
      {
        reference,
        total: record.total === undefined ? undefined : Number(record.total),
        quantity: record.quantity === undefined ? undefined : Number(record.quantity),
        status: kind === 'payment' ? 'settled' : (record.status as string | undefined),
      },
      actual
        ? {
            reference: actual.reference,
            total: actual.total,
            quantity: actual.quantity,
            status: actual.status,
          }
        : null,
    );
    const passed = checks.length > 0 && checks.every((c) => c.passed);
    await admin.from('verifications').insert({
      workspace_id: ctx.workflow.workspace_id,
      business_id: ctx.workflow.business_id,
      incident_id: null,
      execution_id: ctx.execution.id,
      expected_outcome: checks.map((c) => `${c.name}: ${String(c.expected)}`).join('; '),
      actual_outcome: checks.map((c) => `${c.name}: ${String(c.actual)}`).join('; '),
      checks,
      status: passed ? 'passed' : 'failed',
      verified_at: new Date().toISOString(),
    });
    if (!passed) {
      failures.push({
        reason: `Verification failed for "${step.nodeName}": the stored record does not match the expected outcome.`,
        reference,
        kind,
        nodeId: step.nodeId,
        systemId,
      });
    }
  }
  return failures;
}
