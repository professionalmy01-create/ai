import { handleError, HttpError, json, preflight, requireMember } from '../_shared/http.ts';
import { executeWorkflow } from '../_shared/service.ts';

Deno.serve(async (req) => {
  const options = preflight(req);
  if (options) return options;
  try {
    const ctx = await requireMember(req, { write: true });
    const body = (await req.json()) as {
      workflow_id?: string;
      trigger_source?: string;
      payload?: Record<string, unknown>;
    };
    if (!body.workflow_id) throw new HttpError(400, 'workflow_id is required.');

    const { data: workflow } = await ctx.admin
      .from('workflows')
      .select('id, workspace_id, status')
      .eq('id', body.workflow_id)
      .maybeSingle();
    if (!workflow || workflow.workspace_id !== ctx.workspaceId) {
      throw new HttpError(404, 'Workflow not found in this workspace.');
    }

    const execution = await executeWorkflow(ctx.admin, {
      workflowId: body.workflow_id,
      triggerSource: body.trigger_source ?? 'manual',
      payload: body.payload ?? {},
      actorId: ctx.userId,
    });
    return json({ execution });
  } catch (error) {
    return handleError(error);
  }
});
