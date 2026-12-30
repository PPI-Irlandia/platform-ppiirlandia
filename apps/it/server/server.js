// The IT panel's web server. Plain Node.js (no framework): a fixed list of
// routes, everything else is 404.
//
//   GET /, /callback            the panel page (Logto sets up the authenticator app)
//   GET /app.js, /style.css     the page's script (built from web/main.js), styles
//   GET /config.json            Logto settings for the page (no secrets)
//   GET /brand/ppi-8bit-sky-blue.svg  the favicon (assets/brand/ at the repo root)
//   GET /brand/ppi-logo-main.svg  the official logo in the page header
//   GET /ui/ppi.css, /ui/theme.js, /ui/fonts/<name>.woff2, /ui/icons/<name>.svg
//                               the shared design foundation (assets/ui,
//                               server/assets.js)
//   GET /api/session            who is signed in, after the gate
//   GET /api/pending            self sign-ups waiting for verification
//   GET /api/members?q=         members, filtered by name or email
//   GET /api/corrections        corrections waiting for IT
//   GET /api/changes?user=&actor=  the change log
//   GET /api/links?q=           short links, filtered by code or target
//   GET /api/tree-pages?q=      tree pages, filtered by name or display name
//   GET /api/tree-names?q=      reserved and system tree names, by name
//   GET /api/assignees?q=       accounts with a member role (for a reserved name)
//   POST /api/approve, /api/role, /api/type, /api/decide, /api/link-status,
//        /api/page-status, /api/reserve-name, /api/assign-name,
//        /api/unreserve-name     changes (JSON)
//   POST /api/resend-email      the email after an approval, once more
//   POST /hooks/logto           Logto's webhook for the sign-up alert
//                               (signup-alert.js; signed, no gate; 404 when
//                               the alert is not set up)
//
// Every /api route passes the gate (panel.js): token, live role it,
// authenticator app. Tokens come only in the Authorization header, never in
// a cookie, so other sites cannot make the browser send them (no CSRF). The
// server sets no cookies and keeps nothing between requests.

import { createServer } from 'node:http';

import { PanelError } from './panel.js';

const PAGE_ROUTES = new Set(['/', '/callback']);
const FAVICON_ROUTE = '/brand/ppi-8bit-sky-blue.svg';
const MAX_URL_LENGTH = 2048;
const MAX_BODY = 16 * 1024;
const HOOK_ROUTE = '/hooks/logto';
// Logto's request carries the whole account (custom data included).
const MAX_HOOK_BODY = 64 * 1024;
const POSTS = Object.freeze({
  '/api/approve': 'approve', '/api/role': 'setRole', '/api/type': 'setType', '/api/decide': 'decide', '/api/link-status': 'linkStatus',
  '/api/page-status': 'pageStatus', '/api/reserve-name': 'reserveName', '/api/assign-name': 'assignName', '/api/unreserve-name': 'unreserveName',
  '/api/resend-email': 'resendEmail',
});

export function securityHeaders(settings) {
  return {
    // Scripts, styles, fonts and images only from this site. The page talks
    // to Logto only for tokens (connect-src). No inline code, no frames, no
    // form submissions.
    'Content-Security-Policy': [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self'",
      "font-src 'self'",
      `connect-src 'self' ${settings.logtoEndpoint}`,
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join('; '),
    'Strict-Transport-Security': 'max-age=31536000',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  };
}

/** Default logger: one JSON line on stderr, read by Cloud Logging. Never
 * a token, account ID, name, email or IP address (GDPR-07). */
export function logEvent(event, fields = {}) {
  process.stderr.write(`${JSON.stringify({ severity: 'NOTICE', event, ...fields })}\n`);
}

// A body over MAX_BODY is refused with 413. The rest of it is read and
// dropped (not kept), and the 413 closes the connection, so the client gets
// the answer instead of a cut connection.
function readBody(req, max = MAX_BODY) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length'] ?? 0) > max) {
      reject(new PanelError(413, 'too_large'));
      req.resume();
      return;
    }
    const chunks = [];
    let size = 0;
    let refused = false;
    req.on('data', (chunk) => {
      if (refused) return;
      size += chunk.length;
      if (size > max) {
        refused = true;
        chunks.length = 0;
        reject(new PanelError(413, 'too_large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * @param {object} options
 * @param {object} options.settings from loadSettings()
 * @param {ReturnType<import('./panel.js').createPanel>} options.panel
 * @param {{ html: Buffer, css: Buffer, js: Buffer, favicon?: Buffer }} options.files
 * @param {Map<string, { type: string, body: Buffer, cache: string, headers: object }>} [options.assets] from loadAssets()
 * @param {ReturnType<import('./signup-alert.js').createSignupAlert>|null} [options.signupAlert]
 * @param {(event: string, fields?: object) => void} [options.log]
 */
export function createApp({ settings, panel, files, assets = new Map(), signupAlert = null, log = logEvent }) {
  const headers = securityHeaders(settings);
  const pageConfig = Buffer.from(JSON.stringify({
    endpoint: settings.logtoEndpoint,
    appId: settings.appId,
    resource: settings.resource,
    platformUrl: settings.platformUrl,
  }));

  function send(req, res, status, type, body, cache = 'no-store', extra = {}) {
    res.writeHead(status, {
      ...headers,
      'Content-Type': type,
      'Content-Length': body.length,
      'Cache-Control': cache,
      ...extra,
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  const text = (req, res, status, message, extra) => send(req, res, status, 'text/plain; charset=utf-8', Buffer.from(`${message}\n`), 'no-store', extra);
  const json = (req, res, status, value, extra) => send(req, res, status, 'application/json; charset=utf-8', Buffer.from(JSON.stringify(value)), 'no-store', extra);

  async function api(req, res, path, query) {
    const actorId = await panel.gate(req.headers.authorization);
    if (req.method === 'POST') {
      const type = (req.headers['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase();
      if (type !== 'application/json') throw new PanelError(415, 'json_only');
      // A browser always sends Origin on POST; another site's page is refused.
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== settings.publicUrl) throw new PanelError(403, 'wrong_origin');
      let body;
      try {
        body = JSON.parse((await readBody(req)).toString('utf8'));
      } catch (error) {
        if (error instanceof PanelError) throw error;
        throw new PanelError(400, 'bad_request');
      }
      const results = await panel[POSTS[path]](actorId, body);
      const ok = results.filter((r) => r.result === 'ok').length;
      log('panel_change', { action: POSTS[path], items: results.length, ok });
      return json(req, res, 200, { results });
    }
    switch (path) {
      case '/api/session': return json(req, res, 200, await panel.session(actorId));
      case '/api/pending': return json(req, res, 200, { pending: await panel.pending() });
      case '/api/members': return json(req, res, 200, { members: await panel.members(query.get('q') ?? '') });
      case '/api/corrections': return json(req, res, 200, { corrections: await panel.corrections() });
      case '/api/links': return json(req, res, 200, { links: await panel.links(query.get('q') ?? '') });
      case '/api/tree-pages': return json(req, res, 200, { pages: await panel.treePages(query.get('q') ?? '') });
      case '/api/tree-names': return json(req, res, 200, { names: await panel.reservedNames(query.get('q') ?? '') });
      case '/api/assignees': return json(req, res, 200, { assignees: await panel.assignees(query.get('q') ?? '') });
      case '/api/changes': return json(req, res, 200, { changes: await panel.changes({ userId: query.get('user') || null, actorId: query.get('actor') || null }) });
      default: return text(req, res, 404, 'Not found');
    }
  }

  async function hook(req, res) {
    let body;
    try {
      body = await readBody(req, MAX_HOOK_BODY);
    } catch (error) {
      if (error instanceof PanelError) return text(req, res, error.status, 'Too large', { Connection: 'close' });
      throw error;
    }
    const status = await signupAlert.handle(body, req.headers['logto-signature-sha-256']);
    if (status === 204) {
      res.writeHead(204, { ...headers, 'Cache-Control': 'no-store' });
      return res.end();
    }
    return text(req, res, status, status === 401 ? 'Unauthorized' : status === 400 ? 'Bad request' : 'Unavailable');
  }

  async function handle(req, res) {
    if (req.headers['x-forwarded-proto'] === 'http') {
      return text(req, res, 301, 'Moved', { Location: `${settings.publicUrl}/` });
    }
    if (typeof req.url !== 'string' || req.url.length > MAX_URL_LENGTH || !req.url.startsWith('/')) {
      return text(req, res, 400, 'Bad request');
    }
    const url = new URL(req.url, 'http://panel.invalid');
    const path = url.pathname;
    if (path === HOOK_ROUTE && signupAlert) {
      if (req.method !== 'POST') return text(req, res, 405, 'Method not allowed', { Allow: 'POST' });
      return hook(req, res);
    }
    const isApi = path.startsWith('/api/');
    const allowed = isApi && Object.hasOwn(POSTS, path) ? ['POST'] : ['GET', 'HEAD'];
    if (!allowed.includes(req.method)) {
      return text(req, res, 405, 'Method not allowed', { Allow: allowed.join(', ') });
    }
    if (isApi) {
      try {
        return await api(req, res, path, url.searchParams);
      } catch (error) {
        if (error instanceof PanelError) {
          const extra = error.status === 401 ? { 'WWW-Authenticate': 'Bearer' } : error.status === 503 ? { 'Retry-After': '5' } : error.status === 413 ? { Connection: 'close' } : {};
          return json(req, res, error.status, { error: error.code, ...error.extra }, extra);
        }
        if (error?.kind === 'unavailable') {
          log('logto_unavailable');
          return json(req, res, 503, { error: 'sign_in_unavailable' }, { 'Retry-After': '5' });
        }
        throw error;
      }
    }
    if (PAGE_ROUTES.has(path)) return send(req, res, 200, 'text/html; charset=utf-8', files.html);
    if (path === '/app.js') return send(req, res, 200, 'text/javascript; charset=utf-8', files.js, 'no-cache');
    if (path === '/style.css') return send(req, res, 200, 'text/css; charset=utf-8', files.css, 'no-cache');
    if (path === '/config.json') return send(req, res, 200, 'application/json; charset=utf-8', pageConfig);
    if (path === FAVICON_ROUTE && files.favicon) return send(req, res, 200, 'image/svg+xml', files.favicon, 'public, max-age=3600');
    // Exact paths only (server/assets.js); the logo response has its own CSP.
    const asset = assets.get(path);
    if (asset) return send(req, res, 200, asset.type, asset.body, asset.cache, asset.headers);
    return text(req, res, 404, 'Not found');
  }

  return function handler(req, res) {
    handle(req, res).catch((error) => {
      // SEC-16: generic message only, no stack trace. The log gets only a
      // database error code (SQLSTATE, e.g. 42501), never the message.
      const code = typeof error?.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code) ? error.code : undefined;
      log('server_error', code ? { sqlstate: code } : {});
      if (!res.headersSent) {
        json(req, res, 500, { error: 'server_error' });
      } else {
        res.destroy();
      }
    });
  };
}

export function startServer(options) {
  return createServer({ requestTimeout: 60_000, headersTimeout: 20_000 }, createApp(options));
}
