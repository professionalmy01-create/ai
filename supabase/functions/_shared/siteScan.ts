/**
 * Server-side website reader.
 *
 * The same module runs in the Vite dev/preview server and in the `site-scan`
 * Edge Function. It fetches the HTML that the server sends and applies plain,
 * deterministic checks. No AI, no guessing, no simulated answers.
 *
 * Limits, stated in the UI and the README:
 * - it does not run JavaScript, so text added after scripts load is not read;
 * - it does not resolve DNS, test mail delivery, or open links.
 */

export type ScanSeverity = 'critical' | 'high' | 'medium' | 'low';

export interface SiteScanIssue {
  /** Stable id. A re-scan of the same problem keeps the same key. */
  key: string;
  title: string;
  detail: string;
  severity: ScanSeverity;
  evidence: string[];
}

export interface SiteScanCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface SiteScanResult {
  url: string;
  finalUrl: string;
  status: number;
  ok: boolean;
  durationMs: number;
  bytes: number;
  contentType: string;
  mode: 'server_html';
  simulated: boolean;
  title: string;
  textLength: number;
  issues: SiteScanIssue[];
  checks: SiteScanCheck[];
  error?: string;
}

export interface ScannedPage {
  title: string;
  textLength: number;
  linkCount: number;
  issues: SiteScanIssue[];
}

const MAX_CHARS = 2_000_000;
const ISSUE_LIMIT = 14;
const RANK: Record<ScanSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

/* ----------------------------- helpers ----------------------------- */

const decodeEntities = (value: string): string =>
  value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');

/** Text a reader sees, with scripts, styles, JSON-LD and tags removed. */
export function visibleText(html: string): string {
  return decodeEntities(
    html
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function attr(source: string, name: string): string | null {
  const match = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(source);
  if (!match) return null;
  return decodeEntities((match[2] ?? match[3] ?? '').trim());
}

interface Anchor {
  href: string;
  label: string;
}

function anchors(html: string): Anchor[] {
  const out: Anchor[] = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const attrs = match[1];
    const aria = attr(attrs, 'aria-label') ?? attr(attrs, 'title') ?? '';
    const label = aria.trim() || visibleText(match[2]).slice(0, 60);
    out.push({ href: attr(attrs, 'href') ?? '', label });
  }
  return out;
}

function metaTags(html: string): { prop: string; content: string }[] {
  const out: { prop: string; content: string }[] = [];
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const prop = (attr(tag, 'property') ?? attr(tag, 'name') ?? '').toLowerCase();
    const content = attr(tag, 'content') ?? '';
    if (prop) out.push({ prop, content });
  }
  return out;
}

function occurrences(text: string, pattern: RegExp): number[] {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const re = new RegExp(pattern.source, flags);
  const out: number[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    out.push(match.index);
    if (match[0].length === 0) re.lastIndex += 1;
  }
  return out;
}

const snippet = (text: string, index: number, span = 40): string =>
  `…${text.slice(Math.max(0, index - span), index + span).trim()}…`;

const list = (items: string[], max = 4): string =>
  items.slice(0, max).map((item) => `“${item}”`).join(', ') + (items.length > max ? ` and ${items.length - max} more` : '');

const absolute = (value: string): boolean => /^https?:\/\//i.test(value.trim());

const formatBytes = (bytes: number): string =>
  bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/* ----------------------------- the checks ----------------------------- */

/** Find phone-like text whose digits are mostly zeros. */
function placeholderPhones(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.match(/\+?\(?\d[\d\s\-().]{6,}\d/g) ?? []) {
    const digits = match.replace(/\D/g, '');
    if (digits.length < 8) continue;
    if (/0{6,}/.test(digits)) found.add(match.trim());
  }
  return [...found].slice(0, 3);
}

/** Find text that appears more than once: paragraph blocks first, then sentences. */
function repeatedText(html: string): string[] {
  const blocks: string[] = [];
  const blockRe = /<(p|blockquote|li|figcaption|h2|h3|h4)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(html))) {
    const value = visibleText(match[2]);
    if (value.length >= 60) blocks.push(value);
  }
  const candidates =
    blocks.length > 0
      ? blocks
      : visibleText(html)
          .split(/(?<=[.!?])\s+/)
          .map((sentence) => sentence.trim())
          .filter((sentence) => sentence.length >= 60);
  const counts = new Map<string, number>();
  for (const candidate of candidates) counts.set(candidate, (counts.get(candidate) ?? 0) + 1);
  return [...counts.entries()].filter(([, count]) => count > 1).map(([value]) => value);
}

/**
 * Read one HTML document. `pageUrl` is used only to judge relative meta values.
 * Every check is a fixed rule on the text the server sent.
 */
export function scanPage(html: string, pageUrl: string): ScannedPage {
  const text = visibleText(html);
  const title = decodeEntities(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').trim();
  const h1 = visibleText(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? '');
  const metas = metaTags(html);
  const metaOf = (name: string) => metas.find((meta) => meta.prop === name)?.content ?? null;
  const description = metaOf('description');
  const ogImage = metaOf('og:image');
  const ogUrl = metaOf('og:url');
  const canonicalTag = html.match(/<link\b[^>]*rel\s*=\s*["']canonical["'][^>]*>/i)?.[0] ?? '';
  const canonical = canonicalTag ? attr(canonicalTag, 'href') : null;
  const links = anchors(html);
  const images = html.match(/<img\b[^>]*>/gi) ?? [];
  const issues: SiteScanIssue[] = [];

  // Placeholder counters, e.g. "0+ Years" where a real number should be.
  const zeroPlus = occurrences(text, /0\s*\+/g).filter(
    (index) => index === 0 || !/[\d.,]/.test(text[index - 1]),
  );
  if (zeroPlus.length > 0) {
    issues.push({
      key: 'counter_zero',
      title: 'Counter boxes show 0+',
      detail: `${zeroPlus.length} place${zeroPlus.length === 1 ? '' : 's'} on the page show a figure that never loaded. Put the real number in each box, or remove that row.`,
      severity: 'critical',
      evidence: zeroPlus.slice(0, 3).map((index) => snippet(text, index, 30)),
    });
  }

  // Reversed support hours, e.g. "0 ×7" instead of "24×7".
  const badHours = occurrences(text, /0\s*[×x]\s*7/gi);
  if (badHours.length > 0) {
    issues.push({
      key: 'hours_reversed',
      title: 'Support hours read 0 ×7',
      detail: 'The support line says "0 ×7" where it should say "24×7". Fix the text in the header and the footer.',
      severity: 'high',
      evidence: badHours.slice(0, 2).map((index) => snippet(text, index, 30)),
    });
  }

  // Phone numbers made of zeros.
  const phones = placeholderPhones(text);
  if (phones.length > 0) {
    issues.push({
      key: 'placeholder_phone',
      title: 'Placeholder phone numbers',
      detail: 'The page shows phone numbers that are all zeros. Replace them with the real number everywhere, including the contact and footer blocks.',
      severity: 'critical',
      evidence: phones,
    });
  }

  const telLinks = links.filter((link) => /^tel:/i.test(link.href) && /0{6,}/.test(link.href.replace(/\D/g, '')));
  if (telLinks.length > 0) {
    issues.push({
      key: 'placeholder_tel_link',
      title: 'Phone link dials a placeholder number',
      detail: `${telLinks.length} phone link${telLinks.length === 1 ? ' points' : 's point'} to a number made of zeros. Update every tel: link with the real number.`,
      severity: 'high',
      evidence: telLinks.slice(0, 3).map((link) => link.href),
    });
  }

  // Links that go nowhere.
  const deadLinks = links.filter(
    (link) => link.href.trim() === '' || link.href.trim() === '#' || /^javascript:/i.test(link.href),
  );
  if (deadLinks.length > 0) {
    const labels = [...new Set(deadLinks.map((link) => link.label).filter(Boolean))];
    issues.push({
      key: 'dead_links',
      title: 'Links go nowhere',
      detail: `${deadLinks.length} link${deadLinks.length === 1 ? '' : 's'} use href="#" or an empty address. Point each one at a real page, or remove it.`,
      severity: 'high',
      evidence: labels.length ? [list(labels)] : ['href="#" without a name'],
    });
  }

  const socialLabels = links.filter((link) => /^(social link|link|icon)$/i.test(link.label.trim()));
  if (socialLabels.length > 1) {
    issues.push({
      key: 'social_labels',
      title: 'Social icons share one generic name',
      detail: `${socialLabels.length} links are all named “Social link”. Screen readers cannot tell them apart. Give each icon the name of its network.`,
      severity: 'medium',
      evidence: [list(socialLabels.map((link) => link.href || 'href="#"'))],
    });
  }

  if (!title) {
    issues.push({
      key: 'missing_title',
      title: 'The page has no title',
      detail: 'Search results and the browser tab need a title. Add one title tag with the brand and the main service.',
      severity: 'medium',
      evidence: ['<title> is missing or empty'],
    });
  }

  if (!description || !description.trim()) {
    issues.push({
      key: 'missing_description',
      title: 'The page has no meta description',
      detail: 'Search results show a description under the title. Add a meta description of about 150 characters.',
      severity: 'low',
      evidence: ['<meta name="description"> is missing or empty'],
    });
  }

  if (!h1) {
    issues.push({
      key: 'missing_h1',
      title: 'The page has no main heading',
      detail: 'Each page needs one h1 that says what the page offers. Add it near the top.',
      severity: 'low',
      evidence: ['<h1> is missing or empty'],
    });
  }

  if (!ogImage || !ogImage.trim()) {
    issues.push({
      key: 'missing_og_image',
      title: 'No social share image',
      detail: 'A shared link shows no picture. Add <meta property="og:image"> with a full https address.',
      severity: 'medium',
      evidence: ['og:image is missing'],
    });
  }

  if (ogUrl !== null && ogUrl.trim() !== '' && !absolute(ogUrl)) {
    issues.push({
      key: 'relative_og_url',
      title: 'Social share URL is relative',
      detail: 'og:url holds a path such as "/", not the full address. Write the full https address.',
      severity: 'medium',
      evidence: [`og:url is “${ogUrl}”`],
    });
  }

  if (canonical !== null && canonical.trim() !== '' && !absolute(canonical)) {
    issues.push({
      key: 'relative_canonical',
      title: 'Canonical link is relative',
      detail: 'The canonical link holds a path, not the full address. Write the full https address so search engines index the right page.',
      severity: 'medium',
      evidence: [`rel="canonical" is “${canonical}”`],
    });
  }

  const withoutAlt = images.filter((tag) => {
    const alt = attr(tag, 'alt');
    return alt === null || !alt.trim();
  });
  if (withoutAlt.length > 0) {
    issues.push({
      key: 'images_missing_alt',
      title: 'Images without alt text',
      detail: `${withoutAlt.length} image${withoutAlt.length === 1 ? '' : 's'} have no alt text. Describe each picture in a few words.`,
      severity: 'low',
      evidence: withoutAlt.slice(0, 2).map((tag) => tag.slice(0, 120)),
    });
  }

  const repeats = repeatedText(html);
  if (repeats.length > 0) {
    issues.push({
      key: 'repeated_text',
      title: 'The same text appears more than once',
      detail: 'Identical lines repeat on the page. Keep one copy of each testimonial or fact.',
      severity: 'low',
      evidence: repeats.slice(0, 2).map((sentence) => `“${sentence.slice(0, 100)}…”`),
    });
  }

  const emails = (text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? []).filter((email) =>
    /@(example\.(com|org|net)|email\.com|yourdomain\.|domain\.com)$/i.test(email) ||
    /^(your|name|email|user)@/i.test(email),
  );
  if (emails.length > 0) {
    issues.push({
      key: 'placeholder_email',
      title: 'Placeholder email address',
      detail: 'The page shows a sample email address. Replace it with a mailbox you read.',
      severity: 'medium',
      evidence: [...new Set(emails)].slice(0, 3),
    });
  }

  if (/^http:\/\//i.test(pageUrl)) {
    issues.push({
      key: 'not_https',
      title: 'The site loads over http, not https',
      detail: 'Browsers mark an http page as not secure. Serve the site over https and redirect http to it.',
      severity: 'medium',
      evidence: [pageUrl],
    });
  }

  if (text.length < 200) {
    issues.push({
      key: 'javascript_shell',
      title: 'The page sends almost no text',
      detail: `The server sent ${text.length} characters of text. The content arrives only after scripts run, so AIRE cannot read it. Prerender the page, or check it by hand.`,
      severity: 'high',
      evidence: [title ? `Title: ${title}` : 'No title found'],
    });
  }

  issues.sort((a, b) => RANK[a.severity] - RANK[b.severity]);
  return {
    title,
    textLength: text.length,
    linkCount: links.length,
    issues: issues.slice(0, ISSUE_LIMIT),
  };
}

/* ------------------------------ the fetch ------------------------------ */

/**
 * Accept "example.com" and "https://example.com". Reject anything else.
 */
export function normaliseTargetUrl(input: string): URL {
  const raw = input.trim();
  if (!raw) throw new Error('Enter a website address.');
  const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(withProtocol);
  } catch {
    throw new Error('Enter a full website address, such as https://example.com/.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only http and https addresses can be read.');
  }
  if (!url.hostname || !url.hostname.includes('.')) {
    throw new Error('Enter a full website address, such as https://example.com/.');
  }
  return url;
}

/** Block local and private hosts so the reader cannot probe the server itself. */
export function assertPublicHost(url: URL): void {
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '::1' ||
    host === '0.0.0.0'
  ) {
    throw new Error('AIRE does not read local or private addresses. Use a public website.');
  }
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      throw new Error('AIRE does not read local or private addresses. Use a public website.');
    }
  }
  if (host.includes(':')) {
    const privateV6 =
      host === '::' ||
      host === '::1' ||
      /^f[cd][0-9a-f]{2}:/.test(host) ||
      /^fe[89ab][0-9a-f]:/.test(host) ||
      host.startsWith('::ffff:');
    if (privateV6) {
      throw new Error('AIRE does not read local or private addresses. Use a public website.');
    }
  }
}

/** Redirect status codes the reader follows, one step at a time. */
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

function buildChecks(
  status: number,
  contentType: string,
  bytes: number,
  page: ScannedPage,
): SiteScanCheck[] {
  return [
    {
      name: 'Page answered',
      passed: status > 0 && status < 400,
      detail: `HTTP ${status || 'no response'}`,
    },
    {
      name: 'HTML received',
      passed: /html/i.test(contentType),
      detail: `${formatBytes(bytes)} · ${contentType || 'no content type'}`,
    },
    {
      name: 'Text is readable',
      passed: page.textLength >= 200,
      detail: `${page.textLength.toLocaleString('en-US')} characters of text before scripts run`,
    },
    {
      name: 'No problems found',
      passed: page.issues.length === 0,
      detail:
        page.issues.length === 0
          ? 'No problem matched the checks'
          : `${page.issues.length} problem${page.issues.length === 1 ? '' : 's'} matched the checks`,
    },
  ];
}

export interface PublicPageRead {
  url: string;
  finalUrl: string;
  status: number;
  ok: boolean;
  html: string;
  contentType: string;
  bytes: number;
  durationMs: number;
  error?: string;
}

/**
 * Fetch a public page and return its HTML. It uses the same public-host guard
 * and redirect checks as scanRemoteSite. Used by the fix audit reader and the
 * fix verification reader.
 */
export async function fetchPublicPage(input: string, timeoutMs = 15_000): Promise<PublicPageRead> {
  const target = normaliseTargetUrl(input);
  assertPublicHost(target);
  const started = Date.now();
  const timeout = Math.min(Math.max(Number(timeoutMs) || 15_000, 2_000), 60_000);
  const controller = new AbortController();
  const timer: ReturnType<typeof setTimeout> = setTimeout(() => controller.abort(), timeout);
  const fail = (error: string): PublicPageRead => ({
    url: target.toString(),
    finalUrl: target.toString(),
    status: 0,
    ok: false,
    html: '',
    contentType: '',
    bytes: 0,
    durationMs: Date.now() - started,
    error,
  });
  try {
    let current = target;
    let response: Response | undefined;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      response = await fetch(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        cache: 'no-store',
        headers: {
          'User-Agent': 'AIRE-WebsiteReview/1.0 (read-only page check)',
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
          'Accept-Language': 'en',
        },
        signal: controller.signal,
      });
      const location = response.headers.get('location');
      if (!REDIRECT_STATUS.has(response.status) || !location) break;
      if (hop === MAX_REDIRECTS) {
        await response.body?.cancel();
        return fail(`The page redirects more than ${MAX_REDIRECTS} times. AIRE stopped.`);
      }
      const next = new URL(location, current);
      if (next.protocol !== 'http:' && next.protocol !== 'https:') {
        await response.body?.cancel();
        return fail('The page redirects to an address AIRE cannot read.');
      }
      assertPublicHost(next);
      await response.body?.cancel();
      current = next;
    }
    if (!response) return fail('The page did not answer.');
    const raw = await response.text();
    const html = raw.length > MAX_CHARS ? raw.slice(0, MAX_CHARS) : raw;
    const contentType = response.headers.get('content-type') ?? '';
    const finalUrl = response.url || current.toString();
    const result: PublicPageRead = {
      url: target.toString(),
      finalUrl,
      status: response.status,
      ok: response.ok,
      html,
      contentType,
      bytes: raw.length,
      durationMs: Date.now() - started,
    };
    if (!/html|xml/i.test(contentType) && !/^\s*</.test(html)) {
      result.ok = false;
      result.error = `The address returned ${contentType || 'an unknown content type'}, not a web page.`;
    }
    return result;
  } catch (error) {
    const aborted = error instanceof Error && /abort|timeout/i.test(error.message);
    const message = aborted
      ? `No answer within ${timeout} ms.`
      : error instanceof Error
        ? error.message
        : String(error);
    return fail(message);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch a public page and read it. Network failures come back as a result with
 * `error` set, so the caller can show what happened instead of a fake success.
 */
export async function scanRemoteSite(input: string, timeoutMs = 15_000): Promise<SiteScanResult> {
  const target = normaliseTargetUrl(input);
  assertPublicHost(target);
  const started = Date.now();
  const timeout = Math.min(Math.max(Number(timeoutMs) || 15_000, 2_000), 60_000);
  const controller = new AbortController();
  const timer: ReturnType<typeof setTimeout> = setTimeout(() => controller.abort(), timeout);

  const empty = (error: string): SiteScanResult => ({
    url: target.toString(),
    finalUrl: target.toString(),
    status: 0,
    ok: false,
    durationMs: Date.now() - started,
    bytes: 0,
    contentType: '',
    mode: 'server_html',
    simulated: false,
    title: '',
    textLength: 0,
    issues: [],
    checks: [{ name: 'Page answered', passed: false, detail: error }],
    error,
  });

  try {
    // Follow redirects here, not inside fetch, so every hop is checked again.
    // A public address must not bounce the reader to a private one.
    let current = target;
    let response: Response | undefined;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      response = await fetch(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        cache: 'no-store',
        headers: {
          'User-Agent': 'AIRE-WebsiteReview/1.0 (read-only page check)',
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
          'Accept-Language': 'en',
        },
        signal: controller.signal,
      });
      const location = response.headers.get('location');
      if (!REDIRECT_STATUS.has(response.status) || !location) break;
      if (hop === MAX_REDIRECTS) {
        await response.body?.cancel();
        return empty(`The page redirects more than ${MAX_REDIRECTS} times. AIRE stopped.`);
      }
      const next = new URL(location, current);
      if (next.protocol !== 'http:' && next.protocol !== 'https:') {
        await response.body?.cancel();
        return empty('The page redirects to an address AIRE cannot read.');
      }
      assertPublicHost(next);
      await response.body?.cancel();
      current = next;
    }
    if (!response) return empty('The page did not answer.');
    const raw = await response.text();
    const html = raw.length > MAX_CHARS ? raw.slice(0, MAX_CHARS) : raw;
    const contentType = response.headers.get('content-type') ?? '';
    const finalUrl = response.url || current.toString();
    if (!/html|xml/i.test(contentType) && !/^\s*</.test(html)) {
      return {
        ...empty(`The address returned ${contentType || 'an unknown content type'}, not a web page.`),
        status: response.status,
        bytes: raw.length,
        contentType,
      };
    }
    const page = scanPage(html, finalUrl);
    return {
      url: target.toString(),
      finalUrl,
      status: response.status,
      ok: response.ok,
      durationMs: Date.now() - started,
      bytes: raw.length,
      contentType,
      mode: 'server_html',
      simulated: false,
      title: page.title,
      textLength: page.textLength,
      issues: page.issues,
      checks: buildChecks(response.status, contentType, raw.length, page),
    };
  } catch (error) {
    const aborted = error instanceof Error && /abort|timeout/i.test(error.message);
    const message = aborted
      ? `No answer within ${timeout} ms.`
      : error instanceof Error
        ? error.message
        : String(error);
    return empty(message);
  } finally {
    clearTimeout(timer);
  }
}
