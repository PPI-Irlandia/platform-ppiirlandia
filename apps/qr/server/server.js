// The QR app's web server. Plain Node.js (no framework): a fixed list of
// routes, everything else is 404.
//
//   GET /, /callback            the page
//   GET /app.js, /style.css     the page's script (built from web/main.js), styles
//   GET /config.json            Logto settings for the page (no secrets)
//   GET /brand/<name>.svg       the favicon and the 10 logo colours (brand.js)
//   GET /brand/ppi-logo-main.svg  the official logo in the page header
//   GET /ui/ppi.css, /ui/theme.js, /ui/fonts/<name>.woff2, /ui/icons/<name>.svg
//                               the shared design foundation (assets/ui,
//                               server/assets.js)
//   GET /api/access             204 if the token carries app:qr, else 401/403
//
// The QR code is made in the browser: no link, name or history ever reaches
// this server. /api/access only answers yes or no for the token in the
// Authorization header (never a cookie, so other sites cannot make the
// browser send it). The server sets no cookies and keeps nothing.

import { createServer } from 'node:http';

import { AuthError, bearerToken } from './auth.js';

const PAGE_ROUTES = new Set(['/', '/callback']);
const BRAND_ROUTE = /^\/brand\/([a-z0-9-]{1,40})\.svg$/;
const MAX_URL_LENGTH = 2048;

export function securityHeaders(settings) {
  return {
    // Scripts, styles, fonts and images only from this site. The page talks to
    // Logto only for tokens (connect-src) and fetches the logo files from
    // this site. No inline code, no frames, no form submissions. The QR
    // preview is a canvas; downloads are made in the browser (no blob: or
    // data: image sources needed).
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
 * a token, account ID, link, name or IP address (GDPR-07). */
export function logEvent(event, fields = {}) {
  process.stderr.write(`${JSON.stringify({ severity: 'NOTICE', event, ...fields })}\n`);
}

/**
 * @param {object} options
 * @param {object} options.settings from loadSettings()
 * @param {(token: string) => Promise<object>} options.verify from createVerifier()
 * @param {{ html: Buffer, css: Buffer, js: Buffer, brand: Map<string, Buffer> }} options.files
 * @param {Map<string, { type: string, body: Buffer, cache: string, headers: object }>} [options.assets] from loadAssets()
 * @param {(event: string, fields?: object) => void} [options.log]
 */
export function createApp({ settings, verify, files, assets = new Map(), log = logEvent }) {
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

  async function access(req, res) {
    try {
      await verify(bearerToken(req.headers.authorization));
    } catch (error) {
      if (!(error instanceof AuthError)) throw error;
      if (error.kind === 'unavailable') {
        log('logto_unavailable');
        return json(req, res, 503, { error: 'sign_in_unavailable' }, { 'Retry-After': '5' });
      }
      // The reason only (for example "ERR_JWT_EXPIRED"), never the token.
      log('token_rejected', { reason: error.reason });
      if (error.kind === 'forbidden') return json(req, res, 403, { error: 'forbidden' });
      return json(req, res, 401, { error: 'unauthorized' }, { 'WWW-Authenticate': 'Bearer' });
    }
    res.writeHead(204, { ...headers, 'Cache-Control': 'no-store' });
    return res.end();
  }

  async function handle(req, res) {
    if (req.headers['x-forwarded-proto'] === 'http') {
      return text(req, res, 301, 'Moved', { Location: `${settings.publicUrl}/` });
    }
    if (typeof req.url !== 'string' || req.url.length > MAX_URL_LENGTH || !req.url.startsWith('/')) {
      return text(req, res, 400, 'Bad request');
    }
    if (!['GET', 'HEAD'].includes(req.method)) {
      return text(req, res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
    }
    const path = new URL(req.url, 'http://qr.invalid').pathname;
    if (path === '/api/access') return access(req, res);
    if (PAGE_ROUTES.has(path)) return send(req, res, 200, 'text/html; charset=utf-8', files.html);
    if (path === '/app.js') return send(req, res, 200, 'text/javascript; charset=utf-8', files.js, 'no-cache');
    if (path === '/style.css') return send(req, res, 200, 'text/css; charset=utf-8', files.css, 'no-cache');
    if (path === '/config.json') return send(req, res, 200, 'application/json; charset=utf-8', pageConfig);
    // Exact paths only (server/assets.js); the logo response has its own CSP.
    const asset = assets.get(path);
    if (asset) return send(req, res, 200, asset.type, asset.body, asset.cache, asset.headers);
    const brand = BRAND_ROUTE.exec(path);
    if (brand && files.brand.has(brand[1])) {
      return send(req, res, 200, 'image/svg+xml', files.brand.get(brand[1]), 'public, max-age=3600');
    }
    return text(req, res, 404, 'Not found');
  }

  return function handler(req, res) {
    handle(req, res).catch(() => {
      // SEC-16: generic message only, no stack trace or error text.
      log('server_error');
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
