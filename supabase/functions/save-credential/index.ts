import { corsHeaders, handleError, HttpError, json, preflight, requireMember, audit } from '../_shared/http.ts';
import { encryptSecret } from '../_shared/crypto.ts';

Deno.serve(async (req) => {
  const options = preflight(req);
  if (options) return options;
  try {
    const ctx = await requireMember(req, { write: true });
    const body = (await req.json()) as { integration_id?: string; secret?: string };
    if (!body.integration_id) throw new HttpError(400, 'integration_id is required.');
    if (!body.secret || body.secret.trim().length < 3) throw new HttpError(400, 'Enter a credential value.');

    const { data: integration } = await ctx.admin
      .from('integrations')
      .select('id, workspace_id, auth_type')
      .eq('id', body.integration_id)
      .maybeSingle();
    if (!integration || integration.workspace_id !== ctx.workspaceId) {
      throw new HttpError(404, 'Integration not found in this workspace.');
    }

    const sealed = await encryptSecret(body.secret.trim());
    const { error } = await ctx.admin.from('integration_credentials').upsert(
      {
        integration_id: integration.id,
        workspace_id: ctx.workspaceId,
        cipher: sealed.cipher,
        iv: sealed.iv,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'integration_id' },
    );
    if (error) throw new HttpError(500, error.message);

    await audit(ctx.admin, ctx, 'integration.credential_saved', 'integration', integration.id, {
      encryption: 'AES-256-GCM',
    });
    return json({ ok: true });
  } catch (error) {
    return handleError(error);
  }
});
