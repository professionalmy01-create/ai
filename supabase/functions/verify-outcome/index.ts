import { handleError, HttpError, json, preflight, requireMember } from '../_shared/http.ts';
import { lookupRecord } from '../_shared/target.ts';

/**
 * VERIFY stage data. A provider that answered HTTP 200 is not proof; this reads
 * the authoritative record and returns it so the caller can compare outcomes.
 */
Deno.serve(async (req) => {
  const options = preflight(req);
  if (options) return options;
  try {
    const ctx = await requireMember(req);
    const body = (await req.json()) as {
      incident_id?: string;
      reference?: string | null;
      business_id?: string;
      system_id?: string;
    };

    let businessId = body.business_id ?? '';
    let reference = body.reference ?? '';
    let systemId = body.system_id ?? null;

    if (body.incident_id) {
      const { data: incident } = await ctx.admin
        .from('incidents')
        .select('*')
        .eq('id', body.incident_id)
        .maybeSingle();
      if (!incident || incident.workspace_id !== ctx.workspaceId) {
        throw new HttpError(404, 'Incident not found in this workspace.');
      }
      businessId = incident.business_id;
      reference = incident.affected_record ?? '';
      systemId = incident.context?.system_id ?? incident.integration_id ?? null;
    }

    if (!businessId || !reference) throw new HttpError(400, 'A business and a reference are required.');

    const { data: business } = await ctx.admin
      .from('businesses')
      .select('workspace_id')
      .eq('id', businessId)
      .maybeSingle();
    if (!business || business.workspace_id !== ctx.workspaceId) {
      throw new HttpError(404, 'Business not found in this workspace.');
    }

    const record = await lookupRecord(ctx.admin, businessId, reference, systemId);
    return json({ record });
  } catch (error) {
    return handleError(error);
  }
});
