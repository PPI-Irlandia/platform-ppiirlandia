// The tree app's web server. Plain Node.js (no framework): a fixed list of
// routes, everything else is a public page name or 404.
//
//   GET /<name>                  the public page, for anyone (no sign-in),
//                                built on the server without JavaScript;
//                                an old handle in its 90 days: 302 to the
//                                current one; unknown or hidden: 404 page
//   GET /go/<id>                 302 to a link on a page, one more click
//   GET /, /callback             the editor
//   GET /app.js, /style.css      the editor's script (built from web/main.js), styles
//   GET /page.css                the public pages' styles
//   GET /config.json             Logto settings for the editor (no secrets)
//   GET /brand/ppi-8bit-<colour>.svg   the 10 page logos and the favicon
//   GET /brand/ppi-logo-main.svg  the official PPI logo (editor header,
//                                public pages' footer)
//   GET /ui/ppi.css, /ui/theme.js, /ui/fonts/<name>.woff2, /ui/icons/<name>.svg
//                                the design foundation (server/assets.js)
//   GET /api/me                  the account's personal page, the
//                                organisation names assigned to it and its
//                                old handles
//   PUT /api/pages/<name>        saves a page {displayName, bio, logo, links, consent?}
//   DELETE /api/pages/<name>     deletes the personal page (or the content
//                                of an assigned organisation page)
//   POST /api/handle             changes the personal page's handle {name}
//   GET /api/export              "Unduh data (JSON)" (GDPR-10)
//
// A visit only raises a link's click count: no IP address, user agent,
// referrer or time of the visit is kept, and nothing about the visit is
// logged (the service's request logs are excluded in Cloud Logging, see
// docs/setup.md). The API takes the token in the Authorization header (never
// a cookie, so other sites cannot make the browser send it). The server sets
// no cookies.

import { createServer } from 'node:http';

import { LOGOS } from '../web/rules.js';
import { AuthError, bearerToken } from './auth.js';
import { PageError, pathLink, pathName } from './pages.js';
import { escapeHtml, renderPage } from './render.js';

const PAGE_ROUTES = new Set(['/', '/callback']);
const FAVICON = 'sky-blue';
const LOGO_ROUTE = /^\/brand\/ppi-8bit-([a-z-]+)\.svg$/;
const PAGE_API = /^\/api\/pages\/([^/]{1,64})$/;
// web/not-found.html links its footer logo to the production platform; the
// server points it at PLATFORM_URL (the same as the public pages).
const NOT_FOUND_HOME = 'href="https://platform.ppiirlandia.com/"';
const MAX_URL_LENGTH = 2048;
const MAX_BODY = 32 * 1024;
/** Public pages are kept this long per instance, so a busy page does not
 * wake the database at every visit. IT's "hide" shows within this time. */
export const CACHE_MS = 60_000;
const CACHE_ENTRIES = 500;

export function securityHeaders(settings) {
  return {
    // Scripts, styles, images and fonts only from this site. The editor
    // talks to Logto only for tokens (connect-src). No inline code, no
    // frames, no form submissions.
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
    // Also on /go/ redirects: the linked site is not told which page sent
    // the visitor.
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  };
}

/** Public pages and the 404 page: no script may run at all. */
export const PUBLIC_CSP = [
  "default-src 'none'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** Default logger: one JSON line on stderr, read by Cloud Logging. Never
 * a token, account ID, page name, link, text or IP address (GDPR-07). */
export function logEvent(event, fields = {}) {
  process.stderr.write(`${JSON.stringify({ severity: 'NOTICE', event, ...fields })}\n`);
}

// A body over MAX_BODY is refused with 413. The rest of it is read and
// dropped (not kept), so the client gets the answer instead of a cut
// connection.
function readBody(req, max = MAX_BODY) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length'] ?? 0) > max) {
      reject(new PageError(413, 'too_large'));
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
        reject(new PageError(413, 'too_large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** The public pages kept in memory (CACHE_MS), oldest dropped first. */
export function createCache({ now = Date.now, ms = CACHE_MS, size = CACHE_ENTRIES } = {}) {
  const entries = new Map();
  return {
    get(name) {
      const hit = entries.get(name);
      if (!hit) return undefined;
      if (now() - hit.at >= ms) {
        entries.delete(name);
        return undefined;
      }
      return hit.value;
    },
    set(name, value) {
      entries.delete(name);
      entries.set(name, { at: now(), value });
      while (entries.size > size) entries.delete(entries.keys().next().value);
    },
    forget(names) {
      for (const name of names) entries.delete(name);
    },
    clear: () => entries.clear(),
  };
}

/**
 * @param {object} options
 * @param {object} options.settings from loadSettings()
 * @param {((token: string) => Promise<object>) | null} options.verify from createVerifier(); null until TREE_APP_ID is set
 * @param {ReturnType<import('./store.js').createStore>} options.store
 * @param {ReturnType<import('./pages.js').createPages>} options.pages
 * @param {ReturnType<typeof createCache>} options.cache the same cache pages.js empties
 * @param {{ html: Buffer, notFound: Buffer, css: Buffer, pageCss: Buffer, js: Buffer, logos: Record<string, Buffer> }} options.files
 * @param {Map<string, {type: string, body: Buffer, cache: string, headers: object}>} [options.assets] from loadAssets(): /ui/… and the official logo
 * @param {(event: string, fields?: object) => void} [options.log]
 */
export function createApp({ settings, verify, store, pages, cache, files, assets = new Map(), log = logEvent }) {
  const headers = securityHeaders(settings);
  const notFoundPage = Buffer.from(files.notFound.toString('utf8').replaceAll(NOT_FOUND_HOME, `href="${escapeHtml(settings.platformUrl)}/"`));
  const publicHeaders = { ...headers, 'Content-Security-Policy': PUBLIC_CSP };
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
  const notFound = (req, res) => send(req, res, 404, 'text/html; charset=utf-8', notFoundPage, 'no-store', publicHeaders);
  const moved = (req, res, location) => {
    res.writeHead(302, { ...headers, Location: location, 'Cache-Control': 'no-store', 'Content-Length': 0 });
    res.end();
  };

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

  async function jsonBody(req) {
    const type = (req.headers['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase();
    if (type !== 'application/json') throw new PageError(415, 'json_only');
    try {
      return JSON.parse((await readBody(req)).toString('utf8'));
    } catch (error) {
      if (error instanceof PageError) throw error;
      throw new PageError(400, 'bad_request');
    }
  }

  async function api(req, res, path) {
    const one = PAGE_API.exec(path);
    let allowed;
    if (path === '/api/me' || path === '/api/export') allowed = ['GET', 'HEAD'];
    else if (path === '/api/handle') allowed = ['POST'];
    else if (one) allowed = ['PUT', 'DELETE'];
    else return json(req, res, 404, { error: 'not_found' });
    if (!allowed.includes(req.method)) {
      return json(req, res, 405, { error: 'method_not_allowed' }, { Allow: allowed.join(', ') });
    }
    // Not set up yet (TREE_APP_ID, docs/setup.md): public pages work, the
    // editor waits.
    if (!verify) return json(req, res, 503, { error: 'not_ready' });
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      // A browser always sends Origin on PUT, POST and DELETE; another
      // site's page is refused.
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== settings.publicUrl) return json(req, res, 403, { error: 'wrong_origin' });
    }
    const sub = await signedIn(req, res);
    if (sub === null) return undefined;
    try {
      if (path === '/api/me') return json(req, res, 200, await pages.mine(sub));
      if (path === '/api/export') {
        return json(req, res, 200, await pages.exportData(sub), { 'Content-Disposition': 'attachment; filename="ppi-tree-data.json"' });
      }
      if (path === '/api/handle') {
        const result = await pages.changeHandle(sub, await jsonBody(req));
        log('handle_changed');
        return json(req, res, 200, result);
      }
      // Not decoded: a valid name is plain ASCII, anything else fails the name check.
      const name = one[1];
      if (req.method === 'PUT') {
        const result = await pages.save(sub, name, await jsonBody(req));
        log('page_saved');
        return json(req, res, 200, result);
      }
      const result = await pages.remove(sub, name);
      log('page_deleted');
      return json(req, res, 200, result);
    } catch (error) {
      if (!(error instanceof PageError)) throw error;
      // The error name only; never the name, text, link or account.
      log('page_refused', { error: error.code, ...(error.extra.reason ? { reason: error.extra.reason } : {}) });
      const extra = error.status === 413 ? { Connection: 'close' } : {};
      return json(req, res, error.status, { error: error.code, ...error.extra }, extra);
    }
  }

  /** GET /<name>: the page, the current handle, or the 404 page. */
  async function visit(req, res, name) {
    let found = cache.get(name);
    if (found === undefined) {
      found = await store.visit(name);
      cache.set(name, found);
    }
    if (found === null) return notFound(req, res);
    if (found.handle) return moved(req, res, `/${found.handle}`);
    if (!found.html) found.html = renderPage(found.page, settings.publicUrl, settings.platformUrl);
    return send(req, res, 200, 'text/html; charset=utf-8', found.html, 'no-cache', publicHeaders);
  }

  /** GET /go/<id>: to the link, or the 404 page. */
  async function go(req, res, id) {
    const url = req.method === 'HEAD' ? await store.peek(id) : await store.follow(id);
    // The app only ever stores http(s) links (web/rules.js, and tree.sql
    // checks it); check again before sending a visitor anywhere.
    if (url === null || !/^https?:\/\//.test(url)) return notFound(req, res);
    return moved(req, res, url);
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
      path = new URL(req.url, 'http://tree.invalid').pathname;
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
    if (path === '/page.css') return send(req, res, 200, 'text/css; charset=utf-8', files.pageCss, 'no-cache');
    if (path === '/config.json') return send(req, res, 200, 'application/json; charset=utf-8', pageConfig);
    // Exact URLs from a fixed list, read at start (SEC-04).
    const asset = assets.get(path);
    if (asset) return send(req, res, 200, asset.type, asset.body, asset.cache, asset.headers);
    const logo = LOGO_ROUTE.exec(path);
    if (logo && (logo[1] === FAVICON || LOGOS.includes(logo[1])) && files.logos[logo[1]]) {
      return send(req, res, 200, 'image/svg+xml', files.logos[logo[1]], 'public, max-age=3600');
    }
    const link = pathLink(path);
    if (link) return go(req, res, link);
    const name = pathName(path);
    if (name) return visit(req, res, name);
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
