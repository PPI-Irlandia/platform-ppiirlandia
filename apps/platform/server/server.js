// The dashboard's web server. Plain Node.js (no framework): a fixed list of
// routes, everything else is 404.
//
//   GET /, /callback     the dashboard page (web/index.html)
//   GET /app.js          the page's script (built from web/main.js)
//   GET /akun/, /akun/pengaturan, /akun/callback (/akun redirects to /akun/)
//                        the account pages: pendataan form and settings
//                        (web/akun.html, its own Logto app "PPI Akun")
//   GET /akun.js         their script (built from web/akun.js)
//   GET /style.css       styles
//   GET /icons/<id>.svg  icon of an app in config/apps.json
//   GET /brand/<name>.svg  PPI logo files: favicon and placeholder tiles
//                        (BRAND_FILES in web/tiles.js, server/brand.js)
//   GET /brand/ppi-logo-main.svg  the official logo in the page header
//   GET /ui/ppi.css, /ui/theme.js, /ui/fonts/<name>.woff2, /ui/icons/<name>.svg
//                        the shared design foundation (assets/ui,
//                        server/assets.js)
//   GET /config.json     Logto settings for the page (no secrets)
//   GET /api/apps        the apps the member's access token allows
//
// Only GET and HEAD are accepted, so there is nothing to protect from CSRF.
// /api/apps reads the token from the Authorization header, never a cookie.
// The server sets no cookies and keeps nothing about members. The account
// pages save the member's choices straight at Logto (Account API) with the
// member's own sign-in; nothing of it passes through this server.

import { createServer } from 'node:http';

import { AuthError, allowedApps, bearerToken } from './auth.js';

const PAGE_ROUTES = new Set(['/', '/callback']);
const ACCOUNT_ROUTES = new Set(['/akun/', '/akun/pengaturan', '/akun/callback']);
const ICON_ROUTE = /^\/icons\/([a-z0-9][a-z0-9-]{1,30})\.svg$/;
const BRAND_ROUTE = /^\/brand\/([a-z0-9][a-z0-9-]{1,40})\.svg$/;
const MAX_URL_LENGTH = 2048;

export function securityHeaders(settings) {
  return {
    // Scripts, styles, fonts and images only from this site. The page talks
    // to Logto for tokens (connect-src). No inline code, no frames, no forms.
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
    // The sign-in callback URL carries a one-time code: never send it to
    // the apps the member opens next.
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  };
}

/** Default logger: one JSON line on stderr, read by Cloud Logging. */
export function logEvent(event, fields = {}) {
  process.stderr.write(`${JSON.stringify({ severity: 'NOTICE', event, ...fields })}\n`);
}

/**
 * @param {object} options
 * @param {object} options.settings from loadSettings()
 * @param {readonly object[]} options.apps from loadApps()
 * @param {(token: string) => Promise<object>} options.verify from createVerifier()
 * @param {{ html: Buffer, css: Buffer, js: Buffer, accountHtml: Buffer, accountJs: Buffer }} options.files
 * @param {Map<string, Buffer>} options.brand from loadBrand()
 * @param {Map<string, { type: string, body: Buffer, cache: string, headers: object }>} options.assets from loadAssets()
 * @param {(event: string, fields?: object) => void} [options.log]
 */
export function createApp({ settings, apps, verify, files, brand = new Map(), assets = new Map(), log = logEvent }) {
  const headers = securityHeaders(settings);
  const icons = new Map(apps.map((app) => [app.id, app.icon]));
  const pageConfig = Buffer.from(JSON.stringify({
    endpoint: settings.logtoEndpoint,
    appId: settings.appId,
    accountAppId: settings.accountAppId,
    resource: settings.resource,
    // Sorted, not in tile order: the page compares this list with the one
    // saved at sign-in, so moving a tile in apps.json must not sign every
    // member in again (web/signin.js, needsSignIn).
    scopes: apps.map((app) => app.permission).sort(),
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

  async function appsRoute(req, res) {
    let payload;
    try {
      payload = await verify(bearerToken(req.headers.authorization));
    } catch (error) {
      if (error instanceof AuthError && error.kind === 'unavailable') {
        log('sso_unavailable', { reason: error.reason });
        return json(req, res, 503, { error: 'sign_in_unavailable' }, { 'Retry-After': '5' });
      }
      const kind = error instanceof AuthError ? error.kind : 'invalid';
      // SEC-17: a rejected token is a security event. Only the reason is
      // logged: no token, no member ID, no IP address (GDPR-07).
      if (kind !== 'missing') {
        log('token_rejected', { reason: error instanceof AuthError ? error.reason : 'error' });
      }
      return json(req, res, 401, { error: 'sign_in_required' }, { 'WWW-Authenticate': 'Bearer' });
    }
    const list = allowedApps(apps, payload).map(({ id, name, description, url }) => ({
      id, name, description, url, icon: `/icons/${id}.svg`,
    }));
    return json(req, res, 200, { apps: list });
  }

  async function handle(req, res) {
    // Cloud Run already sends http:// visitors to https://. This is a second
    // guard; it always goes to the fixed public address (no open redirect).
    if (req.headers['x-forwarded-proto'] === 'http') {
      return text(req, res, 301, 'Moved', { Location: `${settings.publicUrl}/` });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return text(req, res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
    }
    if (typeof req.url !== 'string' || req.url.length > MAX_URL_LENGTH || !req.url.startsWith('/')) {
      return text(req, res, 400, 'Bad request');
    }
    // The query string is ignored (the sign-in callback has one); the path
    // must match a route exactly. Nothing maps a path to a file name.
    const path = req.url.split('?', 1)[0];

    if (PAGE_ROUTES.has(path)) {
      return send(req, res, 200, 'text/html; charset=utf-8', files.html);
    }
    if (path === '/akun') {
      return text(req, res, 301, 'Moved', { Location: '/akun/' });
    }
    if (ACCOUNT_ROUTES.has(path)) {
      return send(req, res, 200, 'text/html; charset=utf-8', files.accountHtml);
    }
    if (path === '/app.js') {
      return send(req, res, 200, 'text/javascript; charset=utf-8', files.js, 'no-cache');
    }
    if (path === '/akun.js') {
      return send(req, res, 200, 'text/javascript; charset=utf-8', files.accountJs, 'no-cache');
    }
    if (path === '/style.css') {
      return send(req, res, 200, 'text/css; charset=utf-8', files.css, 'no-cache');
    }
    if (path === '/config.json') {
      return send(req, res, 200, 'application/json; charset=utf-8', pageConfig);
    }
    if (path === '/api/apps') {
      return appsRoute(req, res);
    }
    const icon = ICON_ROUTE.exec(path);
    if (icon && icons.has(icon[1])) {
      return send(req, res, 200, 'image/svg+xml', icons.get(icon[1]), 'public, max-age=3600');
    }
    // Exact paths only (server/assets.js); the logo response has its own CSP.
    const asset = assets.get(path);
    if (asset) {
      return send(req, res, 200, asset.type, asset.body, asset.cache, asset.headers);
    }
    const logo = BRAND_ROUTE.exec(path);
    if (logo && brand.has(logo[1])) {
      return send(req, res, 200, 'image/svg+xml', brand.get(logo[1]), 'public, max-age=3600');
    }
    return text(req, res, 404, 'Not found');
  }

  return function handler(req, res) {
    handle(req, res).catch(() => {
      // SEC-16: generic message only, no stack trace.
      log('server_error');
      if (!res.headersSent) {
        text(req, res, 500, 'Something went wrong');
      } else {
        res.destroy();
      }
    });
  };
}

export function startServer(options) {
  // Requests have no body (GET and HEAD only); 30 seconds is plenty.
  return createServer({ requestTimeout: 30_000, headersTimeout: 20_000 }, createApp(options));
}
