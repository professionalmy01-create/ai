import { defineConfig } from 'vitest/config';
import type { Connect, Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fetchPublicPage, scanRemoteSite } from './supabase/functions/_shared/siteScan';
import { analyzeWebsiteForFixes, pageBaselineHash } from './supabase/functions/_shared/fixes';

/**
 * Server-side page reader for local mode.
 *
 * A browser cannot read another site's page. This endpoint runs in the dev and
 * preview server, fetches the HTML, and applies the same checks the `site-scan`
 * Edge Function uses. It is a real read of the public page, not a simulation.
 */
function siteScanReader(): Plugin {
  // Node request/response types are not installed in this project, so the
  // middleware uses the small surface it needs.
  const readBody = (req: any): Promise<string> =>
    new Promise((resolve, reject) => {
      let data = '';
      req.on('data', (chunk: any) => {
        data += String(chunk);
        if (data.length > 10_000) {
          reject(new Error('Request is too large.'));
          req.destroy();
        }
      });
      req.on('end', () => resolve(data));
      req.on('error', reject);
    });

  const handle = ((req: any, res: any) => {
    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Use POST.' }));
      return;
    }
    void (async () => {
      try {
        const raw = await readBody(req);
        const body = (raw ? JSON.parse(raw) : {}) as { url?: string; timeout_ms?: number };
        const result = await scanRemoteSite(String(body.url ?? ''), Number(body.timeout_ms) || 15_000);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(result));
      } catch (error) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      }
    })();
  }) as Connect.NextHandleFunction;

  return {
    name: 'aire-site-scan-reader',
    configureServer(server) {
      server.middlewares.use('/api/site-scan', handle);
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/site-scan', handle);
    },
  };
}

/**
 * Server-side reader for the Website Fixes workflow in local mode.
 *
 * `mode: 'page'` returns the raw page read (used to recheck the page before
 * editing, and to verify a change). Any other mode returns the fix audit
 * findings. Both use the same public-host guards as site-scan.
 */
function websiteAuditReader(): Plugin {
  const readBody = (req: any): Promise<string> =>
    new Promise((resolve, reject) => {
      let data = '';
      req.on('data', (chunk: any) => {
        data += String(chunk);
        if (data.length > 10_000) {
          reject(new Error('Request is too large.'));
          req.destroy();
        }
      });
      req.on('end', () => resolve(data));
      req.on('error', reject);
    });

  const handle = ((req: any, res: any) => {
    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Use POST.' }));
      return;
    }
    void (async () => {
      try {
        const raw = await readBody(req);
        const body = (raw ? JSON.parse(raw) : {}) as { url?: string; timeout_ms?: number; mode?: string };
        const url = String(body.url ?? '').trim();
        if (!url) {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: 'url is required.' }));
          return;
        }
        const timeout = Number(body.timeout_ms) || 15_000;
        const page = await fetchPublicPage(url, timeout);
        res.setHeader('Content-Type', 'application/json');
        if (body.mode === 'page') {
          res.end(JSON.stringify(page));
          return;
        }
        if (!page.ok || !page.html) {
          res.end(
            JSON.stringify({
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
            }),
          );
          return;
        }
        const result = analyzeWebsiteForFixes(page.html, page.finalUrl || url, url);
        res.end(
          JSON.stringify({
            ...result,
            status: page.status,
            ok: page.ok,
            contentType: page.contentType,
            bytes: page.bytes,
            page_hash: pageBaselineHash(page.html),
          }),
        );
      } catch (error) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      }
    })();
  }) as Connect.NextHandleFunction;

  return {
    name: 'aire-website-audit-reader',
    configureServer(server) {
      server.middlewares.use('/api/website-audit', handle);
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/website-audit', handle);
    },
  };
}

export default defineConfig({
  plugins: [react(), siteScanReader(), websiteAuditReader()],
  resolve: {
    alias: {
      '@': new URL('./src', import.meta.url).pathname,
      '@shared': new URL('./supabase/functions/_shared', import.meta.url).pathname,
    },
  },
  server: { host: '0.0.0.0', port: 3000, strictPort: true },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
