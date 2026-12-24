/**
 * Server-side helpers for the Website Fixes Edge Functions.
 * Attached to no HTTP route. Every helper runs with the service-role client
 * after requireMember() has confirmed workspace membership.
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { audit, type CallerContext } from './http.ts';
import {
  evaluateFixActionGate,
  type AdapterConnection,
  type FixActionGateResult,
} from './fixes.ts';
import type {
  FixAction,
  FixApproval,
  FixExecutionLog,
  FixExecutionStatus,
  FixProposal,
  FixPublication,
  VerificationRun,
  WebsiteAdapterId,
  WebsiteFinding,
} from './types.ts';

export interface FixContext {
  proposal: FixProposal;
  finding: WebsiteFinding;
  approval: FixApproval | null;
  publication: FixPublication | null;
}

export interface FixActionOutcome {
  ok: boolean;
  message: string;
  status: number;
  executionLog: FixExecutionLog | null;
  publication: FixPublication | null;
  verificationRun: VerificationRun | null;
  proposal: FixProposal | null;
  finding: WebsiteFinding | null;
}

export async function loadFixContext(
  admin: SupabaseClient,
  workspaceId: string,
  proposalId: string,
): Promise<FixContext | null> {
  const { data: proposal, error } = await admin
    .from('fix_proposals')
    .select('*')
    .eq('id', proposalId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!proposal) return null;
  const typedProposal = proposal as FixProposal;
  const { data: finding } = await admin
    .from('website_findings')
    .select('*')
    .eq('id', typedProposal.finding_id)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (!finding) return null;
  const { data: approvals } = await admin
    .from('fix_approvals')
    .select('*')
    .eq('proposal_id', proposalId)
    .eq('approval_status', 'approved')
    .order('decided_at', { ascending: false })
    .limit(1);
  const { data: publication } = await admin
    .from('fix_publications')
    .select('*')
    .eq('proposal_id', proposalId)
    .maybeSingle();
  return {
    proposal: typedProposal,
    finding: finding as WebsiteFinding,
    approval: ((approvals ?? [])[0] as FixApproval | undefined) ?? null,
    publication: (publication as FixPublication | null) ?? null,
  };
}

export async function fixOutcome(
  admin: SupabaseClient,
  workspaceId: string,
  proposalId: string,
  base: {
    ok: boolean;
    message: string;
    status: number;
    executionLog?: FixExecutionLog | null;
    publication?: FixPublication | null;
    verificationRun?: VerificationRun | null;
  },
): Promise<FixActionOutcome> {
  const { data: proposal } = await admin
    .from('fix_proposals')
    .select('*')
    .eq('id', proposalId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  let finding: WebsiteFinding | null = null;
  if (proposal) {
    const { data } = await admin
      .from('website_findings')
      .select('*')
      .eq('id', (proposal as FixProposal).finding_id)
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    finding = (data as WebsiteFinding | null) ?? null;
  }
  return {
    ok: base.ok,
    message: base.message,
    status: base.status,
    executionLog: base.executionLog ?? null,
    publication: base.publication ?? null,
    verificationRun: base.verificationRun ?? null,
    proposal: (proposal as FixProposal | null) ?? null,
    finding,
  };
}

export async function writeFixLog(
  admin: SupabaseClient,
  ctx: CallerContext,
  args: {
    proposalId: string;
    findingId: string;
    adapter: WebsiteAdapterId | 'none';
    action: FixAction;
    status: FixExecutionStatus;
    idempotencyKey: string | null;
    detail: Record<string, unknown>;
    error: string | null;
  },
): Promise<FixExecutionLog> {
  const { data, error } = await admin
    .from('fix_execution_logs')
    .insert({
      workspace_id: ctx.workspaceId,
      proposal_id: args.proposalId,
      finding_id: args.findingId,
      adapter: args.adapter,
      action: args.action,
      status: args.status,
      authorized_by: ctx.userId,
      authorized_by_email: ctx.email,
      idempotency_key: args.idempotencyKey,
      detail: args.detail,
      error: args.error,
    })
    .select('*')
    .single();
  if (error) throw new Error(error.message);
  return data as FixExecutionLog;
}

/** Return the first result when the client repeats an idempotency key. */
export async function replayFixRequest(
  admin: SupabaseClient,
  ctx: CallerContext,
  proposalId: string,
  action: FixAction,
  idempotencyKey: string | null,
): Promise<FixActionOutcome | null> {
  if (!idempotencyKey) return null;
  const { data: existing } = await admin
    .from('fix_execution_logs')
    .select('*')
    .eq('workspace_id', ctx.workspaceId)
    .eq('idempotency_key', idempotencyKey)
    .maybeSingle();
  if (!existing) return null;
  const log = existing as FixExecutionLog;
  if (log.proposal_id !== proposalId || log.action !== action) {
    return fixOutcome(admin, ctx.workspaceId, proposalId, {
      ok: false,
      message: 'This idempotency key was used for a different request.',
      status: 409,
    });
  }
  const detail = (log.detail ?? {}) as Record<string, unknown>;
  let publication: FixPublication | null = null;
  let verificationRun: VerificationRun | null = null;
  if (typeof detail.publication_id === 'string') {
    const { data } = await admin.from('fix_publications').select('*').eq('id', detail.publication_id).maybeSingle();
    publication = (data as FixPublication | null) ?? null;
  }
  if (typeof detail.verification_run_id === 'string') {
    const { data } = await admin.from('verification_runs').select('*').eq('id', detail.verification_run_id).maybeSingle();
    verificationRun = (data as VerificationRun | null) ?? null;
  }
  const ok = log.status === 'succeeded';
  const message = String(
    detail.message ?? (ok ? 'This request already completed.' : log.error ?? 'This request was blocked.'),
  );
  return fixOutcome(admin, ctx.workspaceId, proposalId, {
    ok,
    message,
    status: log.status === 'blocked' ? 409 : 200,
    executionLog: log,
    publication,
    verificationRun,
  });
}

export function gateFix(
  ctx: CallerContext,
  context: FixContext,
  args: {
    action: FixAction;
    confirm: boolean;
    adapter: WebsiteAdapterId;
    connection: AdapterConnection | null;
    serverWriteAvailable: boolean;
  },
): FixActionGateResult {
  return evaluateFixActionGate({
    action: args.action,
    role: ctx.role,
    confirm: args.confirm,
    adapter: args.adapter,
    connection: args.connection,
    serverWriteAvailable: args.serverWriteAvailable,
    proposal: context.proposal,
    approval: context.approval,
    publication: context.publication,
    now: new Date(),
  });
}

export async function blockedFix(
  admin: SupabaseClient,
  ctx: CallerContext,
  context: FixContext,
  args: {
    adapter: WebsiteAdapterId | 'none';
    action: FixAction;
    idempotencyKey: string | null;
    reason: string;
    status: number;
    detail?: Record<string, unknown>;
  },
): Promise<FixActionOutcome> {
  const log = await writeFixLog(admin, ctx, {
    proposalId: context.proposal.id,
    findingId: context.finding.id,
    adapter: args.adapter,
    action: args.action,
    status: 'blocked',
    idempotencyKey: args.idempotencyKey,
    detail: { ...(args.detail ?? {}), message: args.reason },
    error: args.reason,
  });
  await audit(admin, ctx, `fix.${args.action}_blocked`, 'fix_proposal', context.proposal.id, {
    action: args.action,
    reason: args.reason,
    adapter: args.adapter,
  });
  return fixOutcome(admin, ctx.workspaceId, context.proposal.id, {
    ok: false,
    message: args.reason,
    status: args.status,
    executionLog: log,
  });
}

export async function loadConnection(
  admin: SupabaseClient,
  workspaceId: string,
  integrationId: string | null,
): Promise<{ integration: Record<string, unknown> | null; connection: AdapterConnection | null }> {
  if (!integrationId) return { integration: null, connection: null };
  const { data: integration } = await admin
    .from('integrations')
    .select('*')
    .eq('id', integrationId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (!integration) return { integration: null, connection: null };
  const row = integration as Record<string, unknown>;
  const { data: credential } = await admin
    .from('integration_credentials')
    .select('id')
    .eq('integration_id', integrationId)
    .maybeSingle();
  return {
    integration: row,
    connection: {
      provider: String(row.provider ?? ''),
      auth_type: String(row.auth_type ?? 'none'),
      has_credential: Boolean(credential),
      status: String(row.status ?? ''),
    },
  };
}
