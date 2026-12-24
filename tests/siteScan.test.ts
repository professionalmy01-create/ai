import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertPublicHost, normaliseTargetUrl, scanPage, scanRemoteSite, visibleText } from '@shared/siteScan';

const page = (body: string, head = ''): string =>
  `<!DOCTYPE html><html><head><title>Test Travel</title>${head}</head><body>${body}</body></html>`;

describe('website page reader', () => {
  it('finds the real problems in the HTML the server sends', () => {
    const html = page(
      `
      <h1>Travel with confidence</h1>
      <p>Trusted by 0+ travellers and 0+ years of service.</p>
      <p>Support available 0 ×7.</p>
      <p>Call +977 000 000 0000 for a booking.</p>
      <a href="tel:+9770000000000">Call us</a>
      <a href="#" aria-label="Social link">f</a>
      <a href="#" aria-label="Social link">x</a>
      <a href="#">Privacy</a>
      <img src="/hero.jpg">
      <p>This is a long testimonial sentence that appears twice on the page.</p>
      <p>This is a long testimonial sentence that appears twice on the page.</p>
      `,
      '<meta name="description" content="Travel agency"><link rel="canonical" href="/"><meta property="og:url" content="/">',
    );
    const result = scanPage(html, 'https://site.test/');
    const keys = result.issues.map((issue) => issue.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        'counter_zero',
        'hours_reversed',
        'placeholder_phone',
        'placeholder_tel_link',
        'dead_links',
        'social_labels',
        'missing_og_image',
        'relative_og_url',
        'relative_canonical',
        'images_missing_alt',
        'repeated_text',
      ]),
    );
    expect(result.title).toBe('Test Travel');
    expect(result.textLength).toBeGreaterThan(200);
    expect(result.linkCount).toBe(4);
    expect(result.issues[0].severity).toBe('critical');
    expect(result.issues[0].evidence.length).toBeGreaterThan(0);
  });

  it('leaves a clean page without high or critical issues', () => {
    const html = page(
      '<h1>Clean site</h1><p>We plan travel for families and small teams all year, with flights, hotels and transfers handled by one specialist.</p><p>Every booking is confirmed in writing before payment, and support answers within one working day.</p><a href="/contact">Contact</a>',
      '<meta name="description" content="Clean"><meta property="og:image" content="https://site.test/og.png"><meta property="og:url" content="https://site.test/"><link rel="canonical" href="https://site.test/">',
    );
    const result = scanPage(html, 'https://site.test/');
    expect(result.issues.filter((issue) => issue.severity === 'critical' || issue.severity === 'high')).toEqual([]);
  });

  it('says when the server sends almost no text instead of guessing', () => {
    const result = scanPage(page('<div id="root"></div>'), 'https://site.test/');
    expect(result.issues.map((issue) => issue.key)).toContain('javascript_shell');
    expect(result.textLength).toBeLessThan(200);
  });

  it('reads text and strips scripts', () => {
    expect(visibleText('<p>Hello &amp; welcome</p><script>var secret = 1;</script>')).toBe('Hello & welcome');
  });

  it('accepts a bare host and refuses local or private addresses', () => {
    expect(normaliseTargetUrl('example.com').toString()).toBe('https://example.com/');
    expect(() => normaliseTargetUrl('not a url')).toThrow();
    expect(() => assertPublicHost(normaliseTargetUrl('http://localhost:3000'))).toThrow();
    expect(() => assertPublicHost(normaliseTargetUrl('http://192.168.1.10'))).toThrow();
    expect(() => assertPublicHost(normaliseTargetUrl('http://10.0.0.5'))).toThrow();
    expect(() => assertPublicHost(normaliseTargetUrl('https://premium-getaway-pro.lovable.app/'))).not.toThrow();
    expect(() => assertPublicHost(normaliseTargetUrl('http://[::1]/'))).toThrow();
    expect(() => assertPublicHost(normaliseTargetUrl('http://[fd00::1]/'))).toThrow();
  });

  describe('redirects', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('refuses a redirect to a private address', async () => {
      const fetchMock = vi.fn(async () =>
        new Response('', { status: 302, headers: { location: 'http://127.0.0.1/admin' } }),
      );
      vi.stubGlobal('fetch', fetchMock);
      const result = await scanRemoteSite('https://example.com/', 2_000);
      expect(result.ok).toBe(false);
      expect(result.status).toBe(0);
      expect(result.error).toMatch(/local or private/i);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('reads the page at the end of a public redirect', async () => {
      const html = page('<h1>Moved</h1>').replace('</body>', `<p>${'Real text about travel plans. '.repeat(12)}</p></body>`);
      const fetchMock = vi.fn(async (url: string) =>
        url === 'https://example.com/'
          ? new Response('', { status: 301, headers: { location: 'https://www.example.com/' } })
          : new Response(html, { status: 200, headers: { 'content-type': 'text/html' } }),
      );
      vi.stubGlobal('fetch', fetchMock);
      const result = await scanRemoteSite('https://example.com/', 2_000);
      expect(result.error).toBeUndefined();
      expect(result.finalUrl).toBe('https://www.example.com/');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });
});
