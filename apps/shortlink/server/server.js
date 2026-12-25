// The link shortener's web server. Plain Node.js (no framework): a fixed
// list of routes, everything else is 404.
//
//   GET /<code>                 302 to the link's target, for anyone (no
//                               sign-in); unknown, deleted or disabled: 404
//   GET /, /callback            the page (create, list and delete links)
//   GET /app.js, /style.css     the page's script (built from web/main.js), styles
//   GET /config.json            Logto settings for the page (no secrets)
//   GET /brand/ppi-8bit-sky-blue.svg   the favicon
//   GET /brand/ppi-logo-main.svg       the official logo (own CSP)
//   GET /ui/...                 the shared design files (exact paths only,
//                               server/assets.js)
//   GET /api/links              the signed-in account's own links
//   POST /api/links             a new link {target, code?}
//   DELETE /api/links/<code>    deletes one of the account's own links
//
// A visit to a short link only raises its click count: no IP address, user
// agent, referrer or time of the visit is kept, and nothing about the visit
// is logged (the service's request logs are excluded in Cloud Logging, see
// docs/setup.md). The API takes the token in the Authorization header (never
// a cookie, so other sites cannot make the browser send it). The server sets
// no cookies.

import { createServer } from 'node:http';

import { AuthError, bearerToken } from './auth.js';
import { LinkError, pathCode } from './links.js';

const PAGE_ROUTES = new Set(['/', '/callback']);
const FAVICON = '/brand/ppi-8bit-sky-blue.svg';
const LINK_ROUTE = /^\/api\/links\/([^/]{1,64})$/;
const MAX_URL_LENGTH = 2048;
const MAX_BODY = 16 * 1024;

export function securityHeaders(settings) {
  return {
    // Scripts, styles, images and fonts only from this site. The page talks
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
    // Also on redirects: the target site is not told the short link.
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  };
}

/** Default logger: one JSON line on stderr, read by Cloud Logging. Never
 * a token, account ID, code, link, name or IP address (GDPR-07). */
export function logEvent(event, fields = {}) {
  process.stderr.write(`${JSON.stringify({ severity: 'NOTICE', event, ...fields })}\n`);
}

// A body over MAX_BODY is refused with 413. The rest of it is read and
// dropped (not kept), so the client gets the answer instead of a cut
// connection.
function readBody(req, max = MAX_BODY) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length'] ?? 0) > max) {
      reject(new LinkError(413, 'too_large'));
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
        reject(new LinkError(413, 'too_large'));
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
 * @param {((token: string) => Promise<object>) | null} options.verify from createVerifier(); null until SHORTLINK_APP_ID is set
 * @param {ReturnType<import('./store.js').createStore>} options.store
 * @param {ReturnType<import('./links.js').createLinks>} options.links
 * @param {{ html: Buffer, notFound: Buffer, css: Buffer, js: Buffer, favicon: Buffer }} options.files
 * @param {Map<string, {type: string, body: Buffer, cache: string, headers?: object}>} [options.assets] from loadAssets() (server/assets.js)
 * @param {(event: string, fields?: object) => void} [options.log]
 */
export function createApp({ settings, verify, store, links, files, assets = new Map(), log = logEvent }) {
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
  const notFound = (req, res) => send(req, res, 404, 'text/html; charset=utf-8', files.notFound);

  /** The signed-in account (the token's subject), or an API answer. */
  async function signedIn(req, res) {
    try {
      const payload = await verify(bearerToken(req.headers.authorization));
      return payload.sub;
    } catch (error) {
      if (!(error instanceof AuthError)) throw error;
      if (error.kind === 'unavailable') {
        log('logto_unavailable');
        json(req, res, 503, { error: 'sign_in_unavailable' }, { 'Retry-After': '5' });
        return null;
      }
      // The reason only (for example "ERR_JWT_EXPIRED"), never the token.
      log('token_rejected', { reason: error.reason });
      if (error.kind === 'forbidden') json(req, res, 403, { error: 'forbidden' });
      else json(req, res, 401, { error: 'unauthorized' }, { 'WWW-Authenticate': 'Bearer' });
      return null;
    }
  }

  async function api(req, res, path) {
    const one = LINK_ROUTE.exec(path);
    if (path !== '/api/links' && !one) return json(req, res, 404, { error: 'not_found' });
    const allowed = one ? ['DELETE'] : ['GET', 'HEAD', 'POST'];
    if (!allowed.includes(req.method)) {
      return json(req, res, 405, { error: 'method_not_allowed' }, { Allow: allowed.join(', ') });
    }
    // Not set up yet (SHORTLINK_APP_ID, docs/setup.md): redirects work, the
    // sign-in part waits.
    if (!verify) return json(req, res, 503, { error: 'not_ready' });
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      // A browser always sends Origin on POST and DELETE; another site's
      // page is refused.
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== settings.publicUrl) return json(req, res, 403, { error: 'wrong_origin' });
    }
    const sub = await signedIn(req, res);
    if (sub === null) return undefined;
    try {
      if (req.method === 'POST') {
        const type = (req.headers['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase();
        if (type !== 'application/json') throw new LinkError(415, 'json_only');
        let body;
        try {
          body = JSON.parse((await readBody(req)).toString('utf8'));
        } catch (error) {
          if (error instanceof LinkError) throw error;
          throw new LinkError(400, 'bad_request');
        }
        const link = await links.create(sub, body);
        log('link_created');
        return json(req, res, 201, { link });
      }
      if (req.method === 'DELETE') {
        await links.remove(sub, decodeURIComponent(one[1]));
        log('link_deleted');
        res.writeHead(204, { ...headers, 'Cache-Control': 'no-store' });
        return res.end();
      }
      return json(req, res, 200, { links: await links.list(sub) });
    } catch (error) {
      if (!(error instanceof LinkError)) throw error;
      // The error name only; never the code, link or account.
      log('link_refused', { error: error.code, ...(error.reason ? { reason: error.reason } : {}) });
      const extra = error.status === 413 ? { Connection: 'close' } : {};
      return json(req, res, error.status, error.reason ? { error: error.code, reason: error.reason } : { error: error.code }, extra);
    }
  }

  /** GET /<code>: to the target, or the 404 page. */
  async function redirect(req, res, code) {
    const target = req.method === 'HEAD' ? await store.peek(code) : await store.follow(code);
    // The app only ever stores http(s) links (web/link.js); check again
    // before sending a visitor anywhere.
    if (target === null || !/^https?:\/\//.test(target)) return notFound(req, res);
    res.writeHead(302, { ...headers, Location: target, 'Cache-Control': 'no-store', 'Content-Length': 0 });
    return res.end();
  }

  async function handle(req, res) {
    if (req.headers['x-forwarded-proto'] === 'http') {
      return text(req, res, 301, 'Moved', { Location: `${settings.publicUrl}/` });
    }
    if (typeof req.url !== 'string' || req.url.length > MAX_URL_LENGTH || !req.url.startsWith('/')) {
      return text(req, res, 400, 'Bad request');
    }
    let path;
    try {
      path = new URL(req.url, 'http://shortlink.invalid').pathname;
    } catch {
      return text(req, res, 400, 'Bad request');
    }
    if (path === '/api' || path.startsWith('/api/')) return api(req, res, path);
    if (!['GET', 'HEAD'].includes(req.method)) {
      return text(req, res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
    }
    if (PAGE_ROUTES.has(path)) return send(req, res, 200, 'text/html; charset=utf-8', files.html);
    if (path === '/app.js') return send(req, res, 200, 'text/javascript; charset=utf-8', files.js, 'no-cache');
    if (path === '/style.css') return send(req, res, 200, 'text/css; charset=utf-8', files.css, 'no-cache');
    if (path === '/config.json') return send(req, res, 200, 'application/json; charset=utf-8', pageConfig);
    if (path === FAVICON) return send(req, res, 200, 'image/svg+xml', files.favicon, 'public, max-age=3600');
    // Exact paths only (server/assets.js), before short codes: every asset
    // path has a slash, so no code can take it. The logo has its own CSP.
    const asset = assets.get(path);
    if (asset) return send(req, res, 200, asset.type, asset.body, asset.cache, asset.headers);
    const code = pathCode(path);
    if (code) return redirect(req, res, code);
    return notFound(req, res);
  }

  return function handler(req, res) {
    handle(req, res).catch((error) => {
      // SEC-16: generic message only, no stack trace or error text. A
      // database error code (SQLSTATE, for example "57P01") says what broke
      // without any value.
      log('server_error', typeof error?.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code) ? { sqlstate: error.code } : {});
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
