import { audit, handleError, HttpError, json, preflight, requireMember } from '../_shared/http.ts';
import { fetchPublicPage } from '../_shared/siteScan.ts';
import { analyzeWebsiteForFixes, pageBaselineHash } from '../_shared/fixes.ts';

/**
 * Read a public page from the server for the Website Fixes workflow.
 * `mode: 'page'` returns the raw page read (freshness recheck and verification).
 * Any other mode returns deterministic fix findings grounded in the HTML.
 * The browser records findings through RLS, so one code path serves local and
 * Supabase mode. Nothing in the scanned HTML is executed or trusted.
 */
Deno.serve(async (req) => {
  const options = preflight(req);
  if (options) return options;
  try {
    const ctx = await requireMember(req, { write: true });
    const body = (await req.json()) as { url?: string; timeout_ms?: number; mode?: string };
    const url = String(body.url ?? '').trim();
    if (!url) throw new HttpError(400, 'url is required.');

    let page;
    try {
      page = await fetchPublicPage(url, Number(body.timeout_ms) || 15_000);
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : String(error));
    }
    if (body.mode === 'page') return json(page);

    if (!page.ok || !page.html) {
      return json({
        url: page.url,
        finalUrl: page.finalUrl,
        status: page.status,
        ok: false,
        title: '',
        bytes: page.bytes,
        textLength: 0,
        contentType: page.contentType,
        page_hash: '',
        error: page.error ?? `The page answered HTTP ${page.status}.`,
        findings: [],
      });
    }

    const result = analyzeWebsiteForFixes(page.html, page.finalUrl || url, url);
    const pageHash = pageBaselineHash(page.html);
    await audit(ctx.admin, ctx, 'website.audited', 'website', page.finalUrl || url, {
      status: page.status,
      ok: page.ok,
      findings: result.findings.length,
      page_hash: pageHash,
      mode: 'fix_audit',
    });
    return json({
      ...result,
      status: page.status,
      ok: page.ok,
      contentType: page.contentType,
      bytes: page.bytes,
      page_hash: pageHash,
    });
  } catch (error) {
    return handleError(error);
  }
});
