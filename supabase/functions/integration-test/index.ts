import {
  audit,
  handleError,
  HttpError,
  json,
  notify,
  preflight,
  requireMember,
} from '../_shared/http.ts';
import { detectFailure } from '../_shared/engine.ts';
import { callTarget } from '../_shared/target.ts';

Deno.serve(async (req) => {
  const options = preflight(req);
  if (options) return options;
  try {
    const ctx = await requireMember(req, { write: true });
    const body = (await req.json()) as { integration_id?: string };
    if (!body.integration_id) throw new HttpError(400, 'integration_id is required.');

    const { data: integration, error } = await ctx.admin
      .from('integrations')
      .select('*')
      .eq('id', body.integration_id)
      .maybeSingle();
    if (error) throw new HttpError(500, error.message);
    if (!integration || integration.workspace_id !== ctx.workspaceId) {
      throw new HttpError(404, 'Integration not found in this workspace.');
    }

    const { result } = await callTarget(ctx.admin, {
      integrationId: integration.id,
      method: 'GET',
      path: '/__test',
    });
    const duration = result.durationMs;

    const { data: credential } = await ctx.admin
      .from('integration_credentials')
      .select('id')
      .eq('integration_id', integration.id)
      .maybeSingle();

    const finding = detectFailure(
      { ...result, durationMs: duration },
      { expectedSchema: integration.expected_schema ?? [], timeoutMs: integration.timeout_ms },
    );

    const checks = [
      {
        name: 'Endpoint reachable',
        passed: result.status > 0 && result.status < 500 && !/timeout/i.test(result.error ?? ''),
        detail: `HTTP ${result.status || 'no response'} in ${duration} ms`,
      },
      {
        name: 'Credential present',
        passed: integration.auth_type === 'none' || Boolean(credential),
        detail:
          integration.auth_type === 'none'
            ? 'No credential needed'
            : credential
              ? 'Stored and encrypted'
              : 'No credential saved for this integration',
      },
      {
        name: 'Schema matches',
        passed: finding === null || finding.category !== 'schema_mismatch',
        detail: (integration.expected_schema ?? []).map((f: { name: string }) => f.name).join(', ') || 'no schema defined',
      },
    ];
    const ok = checks.every((check) => check.passed);

    await ctx.admin
      .from('integrations')
      .update({
        status: ok ? 'connected' : 'error',
        last_tested_at: new Date().toISOString(),
        last_error: ok ? null : (finding?.evidence.join('; ') ?? result.error ?? 'Connection test failed'),
      })
      .eq('id', integration.id);

    await audit(ctx.admin, ctx, 'integration.tested', 'integration', integration.id, {
      ok,
      status: result.status,
      simulated: result.simulated,
    });

    if (!ok && finding) {
      const { data: incident } = await ctx.admin
        .from('incidents')
        .insert({
          workspace_id: integration.workspace_id,
          business_id: integration.business_id,
          integration_id: integration.id,
          workflow_id: null,
          category: finding.category,
          severity: finding.severity,
          title: `${finding.category.replace(/_/g, ' ')} on ${integration.name}`,
          evidence: finding.evidence,
          business_impact: `Connection test for ${integration.name} did not pass. Dependent operations cannot be trusted until it is fixed.`,
          status: 'open',
          affected_record: null,
          context: { kind: 'connection', system_id: integration.id },
          attempts: 0,
        })
        .select('id')
        .single();
      await notify(
        ctx.admin,
        ctx.userId,
        integration.workspace_id,
        'Integration test failed',
        `${integration.name}: ${finding.evidence[0] ?? finding.category}`,
        'error',
      );
      if (incident) {
        await audit(ctx.admin, ctx, 'incident.opened', 'incident', incident.id, {
          category: finding.category,
        });
      }
    }

    return json({
      ok,
      status: result.status,
      durationMs: duration,
      detail: ok ? 'Connection test passed.' : (finding?.evidence[0] ?? result.error ?? 'Test failed.'),
      checks,
      simulated: result.simulated,
    });
  } catch (error) {
    return handleError(error);
  }
});
