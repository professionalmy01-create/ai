import {
  audit,
  handleError,
  HttpError,
  json,
  notify,
  preflight,
  requireMember,
} from '../_shared/http.ts';
import { decideRecovery } from '../_shared/engine.ts';
import { callTarget, lookupRecord } from '../_shared/target.ts';
import type { Incident, RecoveryAction } from '../_shared/types.ts';

/**
 * EXECUTE stage. The database decides nothing on its own: the policy decision is
 * recomputed here from the stored risk level and the recorded approvals.
 */
Deno.serve(async (req) => {
  const options = preflight(req);
  if (options) return options;
  try {
    const ctx = await requireMember(req, { write: true });
    const body = (await req.json()) as { incident_id?: string };
    if (!body.incident_id) throw new HttpError(400, 'incident_id is required.');

    const { data: incidentRow, error } = await ctx.admin
      .from('incidents')
      .select('*')
      .eq('id', body.incident_id)
      .maybeSingle();
    if (error) throw new HttpError(500, error.message);
    const incident = incidentRow as Incident | null;
    if (!incident || incident.workspace_id !== ctx.workspaceId) {
      throw new HttpError(404, 'Incident not found in this workspace.');
    }
    if (!incident.risk) throw new HttpError(409, 'Diagnose the incident before running recovery.');

    const { data: actions } = await ctx.admin
      .from('recovery_actions')
      .select('*')
      .eq('incident_id', incident.id)
      .order('created_at', { ascending: false })
      .limit(1);
    const action = (actions?.[0] ?? null) as RecoveryAction | null;
    if (!action) throw new HttpError(409, 'No recovery plan exists for this incident.');

    const { data: approvals } = await ctx.admin
      .from('approvals')
      .select('decision, note')
      .eq('incident_id', incident.id);
    const approved = (approvals ?? []).some((a) => a.decision === 'approved');
    const authorized = (approvals ?? []).some(
      (a) => a.decision === 'approved' && String(a.note).startsWith('AUTHORIZED:'),
    );
    const decision = decideRecovery(
      { level: incident.risk, score: 0, reasons: [] },
      { approved, authorized, actorRole: ctx.role },
    );
    if (!decision.allowed) {
      await ctx.admin
        .from('recovery_actions')
        .update({ status: 'blocked', result: decision.reasons.at(-1) })
        .eq('id', action.id);
      await ctx.admin.from('incidents').update({ status: 'awaiting_approval' }).eq('id', incident.id);
      await audit(ctx.admin, ctx, 'recovery.blocked', 'incident', incident.id, {
        risk: incident.risk,
        mode: decision.mode,
      });
      return json({ ok: false, status: 0, detail: decision.reasons.at(-1), simulated: false }, 409);
    }

    await ctx.admin
      .from('recovery_actions')
      .update({ status: 'running', executed_at: new Date().toISOString() })
      .eq('id', action.id);
    await ctx.admin.from('incidents').update({ status: 'recovering' }).eq('id', incident.id);

    const systemId = String(incident.context?.system_id ?? incident.integration_id ?? '');
    const reference = incident.affected_record ?? `rec-${incident.id.slice(0, 6)}`;
    let ok = false;
    let status = 0;
    let detail = '';
    let simulated = false;

    const { data: credential } = systemId
      ? await ctx.admin
          .from('integration_credentials')
          .select('id')
          .eq('integration_id', systemId)
          .maybeSingle()
      : { data: null };

    if (action.strategy === 'manual_review') {
      detail = 'Automation is frozen. A human operator must decide this case.';
    } else if (action.strategy === 'refresh_credentials') {
      if (!credential) {
        detail = 'Save a new credential, then run the connection test before retrying.';
      } else {
        const { result } = await callTarget(ctx.admin, {
          integrationId: systemId,
          method: 'GET',
          path: '/__test',
        });
        ok = result.ok;
        status = result.status;
        simulated = result.simulated;
        detail = ok ? 'Credential accepted after rotation.' : (result.error ?? `HTTP ${result.status}`);
      }
    } else if (action.strategy === 'reconcile_state') {
      const record = await lookupRecord(ctx.admin, incident.business_id, reference, systemId);
      ok = Boolean(record);
      status = record ? 200 : 404;
      simulated = record?.source === 'simulated';
      detail = record
        ? `Authoritative record ${reference} read back and matched.`
        : `No single authoritative record exists for ${reference}.`;
    } else {
      const { result } = await callTarget(ctx.admin, {
        integrationId: systemId,
        method: 'POST',
        path: String(incident.context?.replay_path ?? '/__recover'),
        body: { action: 'recover', payload: incident.context?.expected ?? { reference } },
        idempotencyKey: action.idempotency_key,
      });
      ok = result.ok;
      status = result.status;
      simulated = result.simulated;
      detail = ok
        ? `Replayed with idempotency ${action.idempotency_key}.`
        : (result.error ?? `Provider rejected the replay with HTTP ${result.status}.`);
    }

    await ctx.admin
      .from('recovery_actions')
      .update({ status: ok ? 'succeeded' : 'failed', result: detail })
      .eq('id', action.id);
    await ctx.admin
      .from('incidents')
      .update({
        attempts: (incident.attempts ?? 0) + 1,
        status: ok ? 'recovering' : 'failed',
        evidence: [...(incident.evidence ?? []), `Recovery attempt: ${detail}`],
        updated_at: new Date().toISOString(),
      })
      .eq('id', incident.id);
    await audit(ctx.admin, ctx, 'recovery.executed', 'incident', incident.id, {
      strategy: action.strategy,
      ok,
      simulated,
      idempotency_key: action.idempotency_key,
    });
    await notify(
      ctx.admin,
      ctx.userId,
      ctx.workspaceId,
      ok ? 'Recovery executed' : 'Recovery failed',
      `${incident.title}: ${detail}`,
      ok ? 'info' : 'error',
    );

    return json({ ok, status, detail, simulated });
  } catch (error) {
    return handleError(error);
  }
});
