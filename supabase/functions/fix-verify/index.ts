import { audit, handleError, HttpError, json, preflight, requireMember } from '../_shared/http.ts';
import { fetchPublicPage, type PublicPageRead } from '../_shared/siteScan.ts';
import { evaluateFixVerification } from '../_shared/fixes.ts';
import {
  blockedFix,
  fixOutcome,
  gateFix,
  loadFixContext,
  replayFixRequest,
  writeFixLog,
} from '../_shared/fixServer.ts';

/**
 * Verify a fix on the live website. The result comes from a fresh server-side
 * read of the page, never from the fact that a change was applied or published.
 * A run is recorded as passed, failed or inconclusive.
 */
Deno.serve(async (req) => {
  const options = preflight(req);
  if (options) return options;
  try {
    const ctx = await requireMember(req, { write: true });
    const body = (await req.json()) as { proposal_id?: string; idempotency_key?: string | null };
    const proposalId = String(body.proposal_id ?? '');
    if (!proposalId) throw new HttpError(400, 'proposal_id is required.');
    const idempotencyKey = body.idempotency_key ? String(body.idempotency_key).slice(0, 200) : null;
    const admin = ctx.admin;

    const replay = await replayFixRequest(admin, ctx, proposalId, 'verify', idempotencyKey);
    if (replay) return json(replay);

    const context = await loadFixContext(admin, ctx.workspaceId, proposalId);
    if (!context) throw new HttpError(404, 'Proposal not found in this workspace.');
    const { proposal, finding } = context;

    const gate = gateFix(ctx, context, {
      action: 'verify',
      confirm: false,
      adapter: 'react_vite',
      connection: null,
      serverWriteAvailable: false,
    });
    if (!gate.allowed) {
      return json(
        await blockedFix(admin, ctx, context, {
          adapter: 'none',
          action: 'verify',
          idempotencyKey,
          reason: gate.reason,
          status: gate.status,
        }),
      );
    }

    let live: PublicPageRead;
    try {
      live = await fetchPublicPage(finding.page_url, 15_000);
    } catch (error) {
      live = {
        url: finding.page_url,
        finalUrl: finding.page_url,
        status: 0,
        ok: false,
        html: '',
        contentType: '',
        bytes: 0,
        durationMs: 0,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    const result = evaluateFixVerification(finding, proposal, live);
    const checkedUrl = live.finalUrl || live.url || finding.page_url;
    const now = new Date().toISOString();

    const { data: runRow, error: runError } = await admin
      .from('verification_runs')
      .insert({
        workspace_id: ctx.workspaceId,
        finding_id: finding.id,
        proposal_id: proposal.id,
        checked_url: checkedUrl,
        status: result.status,
        evidence: result.evidence,
        checks: result.checks,
        verified_at: now,
        created_by: ctx.email,
      })
      .select('*')
      .single();
    if (runError) throw new HttpError(500, runError.message);
    const run = runRow as { id: string };

    const message =
      result.status === 'passed'
        ? 'Verification passed: the live page matches the proposal checks.'
        : result.status === 'failed'
          ? 'Verification failed: the live page does not match the proposal checks.'
          : 'Verification is inconclusive: no rule could be evaluated on the live page.';
    const log = await writeFixLog(admin, ctx, {
      proposalId: proposal.id,
      findingId: finding.id,
      adapter: 'none',
      action: 'verify',
      status: 'succeeded',
      idempotencyKey,
      detail: {
        verification_status: result.status,
        verification_run_id: run.id,
        checked_url: checkedUrl,
        message,
        evidence: result.evidence,
      },
      error: null,
    });
    await admin.from('verification_runs').update({ execution_log_id: log.id }).eq('id', run.id);

    if (result.status === 'passed') {
      await admin
        .from('fix_proposals')
        .update({ status: 'verified', updated_at: now })
        .eq('id', proposal.id)
        .eq('workspace_id', ctx.workspaceId);
      await admin
        .from('website_findings')
        .update({ status: 'verified', updated_at: now })
        .eq('id', finding.id)
        .eq('workspace_id', ctx.workspaceId);
    } else if (result.status === 'failed') {
      await admin
        .from('fix_proposals')
        .update({ status: 'failed', updated_at: now })
        .eq('id', proposal.id)
        .eq('workspace_id', ctx.workspaceId);
      await admin
        .from('website_findings')
        .update({ status: 'failed', updated_at: now })
        .eq('id', finding.id)
        .eq('workspace_id', ctx.workspaceId);
    }

    await audit(
      admin,
      ctx,
      result.status === 'passed'
        ? 'fix.verified'
        : result.status === 'failed'
          ? 'fix.verification_failed'
          : 'fix.verification_inconclusive',
      'fix_proposal',
      proposal.id,
      {
        verification_run_id: run.id,
        status: result.status,
        checked_url: checkedUrl,
        checks_total: result.checks.length,
        checks_failed: result.checks.filter((check) => !check.passed).length,
        evidence: result.evidence,
      },
    );

    const { data: storedRun } = await admin.from('verification_runs').select('*').eq('id', run.id).maybeSingle();
    return json(
      await fixOutcome(admin, ctx.workspaceId, proposal.id, {
        ok: result.status === 'passed',
        message,
        status: 200,
        executionLog: log,
        verificationRun: (storedRun as never) ?? null,
      }),
    );
  } catch (error) {
    return handleError(error);
  }
});
