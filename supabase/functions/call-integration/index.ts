import { handleError, HttpError, json, preflight, requireMember } from '../_shared/http.ts';
import { callTarget } from '../_shared/target.ts';
import type { ApiCallRequest } from '../_shared/types.ts';

Deno.serve(async (req) => {
  const options = preflight(req);
  if (options) return options;
  try {
    const ctx = await requireMember(req);
    const body = (await req.json()) as { request?: ApiCallRequest };
    const request = body.request;
    if (!request?.integrationId) throw new HttpError(400, 'A request needs an integrationId.');

    const { data: integration } = await ctx.admin
      .from('integrations')
      .select('workspace_id, status')
      .eq('id', request.integrationId)
      .maybeSingle();
    if (!integration || integration.workspace_id !== ctx.workspaceId) {
      throw new HttpError(404, 'Integration not found in this workspace.');
    }
    if (integration.status === 'disabled') throw new HttpError(409, 'This integration is disabled.');

    const { result } = await callTarget(ctx.admin, {
      integrationId: request.integrationId,
      method: request.method ?? 'GET',
      path: request.path ?? '/',
      body: request.body,
      headers: request.headers,
      idempotencyKey: request.idempotencyKey,
    });
    return json(result);
  } catch (error) {
    return handleError(error);
  }
});
