import { handleError, json, preflight } from '../_shared/http.ts';
import { adminClient } from '../_shared/http.ts';
import { decryptSecret, hmacHex, timingSafeEqual } from '../_shared/crypto.ts';
import { executeWorkflow } from '../_shared/service.ts';

/**
 * Incoming provider webhook.
 * Signature: header `x-aire-signature: sha256=<hex>` = HMAC-SHA256(raw body, stored credential).
 * The function has verify_jwt = false; the signature and the stored delivery id
 * are the authentication and the duplicate protection.
 */
Deno.serve(async (req) => {
  const options = preflight(req);
  if (options) return options;
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405);
  try {
    const integrationId = req.headers.get('x-aire-integration') ?? '';
    const signature = (req.headers.get('x-aire-signature') ?? '').replace(/^sha256=/, '');
    if (!integrationId || !signature) {
      return json({ error: 'A webhook needs x-aire-integration and x-aire-signature.' }, 401);
    }
    const raw = await req.text();
    if (raw.length > 512_000) return json({ error: 'Payload too large.' }, 413);

    const admin = adminClient();
    const { data: integration } = await admin
      .from('integrations')
      .select('id, workspace_id, business_id, status, kind')
      .eq('id', integrationId)
      .maybeSingle();
    if (!integration || integration.status === 'disabled') {
      return json({ error: 'Unknown or disabled integration.' }, 401);
    }
    const { data: credential } = await admin
      .from('integration_credentials')
      .select('cipher, iv')
      .eq('integration_id', integration.id)
      .maybeSingle();
    if (!credential) return json({ error: 'No webhook secret is stored.' }, 401);

    const secret = await decryptSecret(credential.cipher, credential.iv);
    const expected = await hmacHex(secret, raw);
    if (!timingSafeEqual(expected, signature.toLowerCase())) {
      return json({ error: 'Signature does not match.' }, 401);
    }

    let payload: Record<string, unknown> = {};
    try {
      payload = (JSON.parse(raw) as Record<string, unknown>) ?? {};
    } catch {
      return json({ error: 'Body must be JSON.' }, 400);
    }
    const deliveryId = String(
      (payload.delivery_id as string | undefined) ??
        (payload.id as string | undefined) ??
        (await hmacHex(secret, raw)).slice(0, 24),
    );
    const { error: deliveryError } = await admin.from('webhook_deliveries').insert({
      workspace_id: integration.workspace_id,
      integration_id: integration.id,
      delivery_id: deliveryId,
      received_at: new Date().toISOString(),
    });
    if (deliveryError) {
      // Unique (integration_id, delivery_id): a duplicate delivery is acknowledged, not replayed.
      return json({ accepted: false, reason: 'duplicate delivery', delivery_id: deliveryId }, 202);
    }

    const event = typeof payload.event === 'string' ? payload.event : '';
    const { data: workflows } = await admin
      .from('workflows')
      .select('id, trigger_event')
      .eq('business_id', integration.business_id)
      .eq('trigger_type', 'webhook')
      .eq('status', 'active');
    const targets = (workflows ?? []).filter(
      (workflow) => !event || !workflow.trigger_event || workflow.trigger_event === event,
    );

    const executions = [];
    for (const workflow of targets) {
      const execution = await executeWorkflow(admin, {
        workflowId: workflow.id,
        triggerSource: 'webhook',
        payload,
        actorId: null,
      });
      executions.push({ workflow_id: workflow.id, execution_id: execution.id, status: execution.status });
    }

    return json({ accepted: true, delivery_id: deliveryId, executions }, 202);
  } catch (error) {
    return handleError(error);
  }
});
