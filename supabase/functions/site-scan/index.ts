import { audit, handleError, HttpError, json, preflight, requireMember } from '../_shared/http.ts';
import { scanRemoteSite } from '../_shared/siteScan.ts';

/**
 * Read a public page from the server and return what the fixed checks found.
 * The browser writes the problems to site_findings through RLS, so one code
 * path records findings in both local and Supabase mode.
 */
Deno.serve(async (req) => {
  const options = preflight(req);
  if (options) return options;
  try {
    const ctx = await requireMember(req, { write: true });
    const body = (await req.json()) as { url?: string; timeout_ms?: number };
    const url = String(body.url ?? '').trim();
    if (!url) throw new HttpError(400, 'url is required.');

    const result = await scanRemoteSite(url, Number(body.timeout_ms) || 15_000);
    await audit(ctx.admin, ctx, 'site.scanned', 'website', result.finalUrl || url, {
      status: result.status,
      bytes: result.bytes,
      text_length: result.textLength,
      issues: result.issues.length,
      mode: result.mode,
    });
    return json(result);
  } catch (error) {
    return handleError(error);
  }
});
