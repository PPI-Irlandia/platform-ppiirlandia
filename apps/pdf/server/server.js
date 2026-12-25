// The PDF Tool's web server. Plain Node.js (no framework): a fixed list of
// routes, everything else is 404.
//
//   GET /, /callback            the page
//   GET /style.css              the page's styles
//   GET /app.js, /chunks/*, /pdfjs/*
//                               the page's scripts, pdf.js's worker, fonts
//                               and decoders (server/dist.js)
//   GET /config.json            Logto settings for the page (no secrets)
//   GET /brand/<name>.svg, /ui/*
//                               the favicon, the official logo, the loading
//                               animation's logos and the shared design
//                               foundation (server/assets.js)
//   GET /api/access             204 if the token carries app:pdf, else
//                               401/403; 503 until PDF_APP_ID is set
//
// Every PDF and image is read and made in the browser: no file, file name
// or page content ever reaches this server. /api/access only answers yes or
// no for the token in the Authorization header (never a cookie, so other
// sites cannot make the browser send it). The server sets no cookies and
// keeps nothing.

import { createServer } from 'node:http';

import { AuthError, bearerToken } from './auth.js';

const PAGE_ROUTES = new Set(['/', '/callback']);
const MAX_URL_LENGTH = 2048;

export function securityHeaders(settings) {
  return {
    // Scripts, styles, fonts and images only from this site. The page talks
    // to Logto only for tokens (connect-src). pdf.js reads PDFs in a web
    // worker from this site (worker-src), which fetches its fonts and
    // decoders from this site. No inline code, no eval, no WebAssembly, no
    // frames, no form submissions. Previews are canvases; downloads are
    // made in the browser.
    'Content-Security-Policy': [
      "default-src 'none'",
      "script-src 'self'",
      "worker-src 'self'",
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
 * a token, account ID, file name or IP address (GDPR-07). */
export function logEvent(event, fields = {}) {
  process.stderr.write(`${JSON.stringify({ severity: 'NOTICE', event, ...fields })}\n`);
}

/**
 * @param {object} options
 * @param {object} options.settings from loadSettings()
 * @param {((token: string) => Promise<object>) | null} options.verify from createVerifier(); null until PDF_APP_ID is set
 * @param {{ html: Buffer, css: Buffer }} options.files
 * @param {Map<string, { type: string, body: Buffer, cache: string, headers: object }>} [options.assets] from loadAssets() and loadDist()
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
    // Sign-in is off until the admin sets PDF_APP_ID (docs/setup.md).
    if (!verify) return json(req, res, 503, { error: 'not_ready' });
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
    const path = new URL(req.url, 'http://pdf.invalid').pathname;
    if (path === '/api/access') return access(req, res);
    if (PAGE_ROUTES.has(path)) return send(req, res, 200, 'text/html; charset=utf-8', files.html);
    if (path === '/style.css') return send(req, res, 200, 'text/css; charset=utf-8', files.css, 'no-cache');
    if (path === '/config.json') return send(req, res, 200, 'application/json; charset=utf-8', pageConfig);
    // Exact paths only (server/assets.js, server/dist.js); the logo
    // response has its own CSP.
    const asset = assets.get(path);
    if (asset) return send(req, res, 200, asset.type, asset.body, asset.cache, asset.headers);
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
