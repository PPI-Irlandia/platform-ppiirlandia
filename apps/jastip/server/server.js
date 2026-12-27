// Jastip Market's web server. Plain Node.js (no framework): a fixed list of
// routes, everything else is 404.
//
//   GET /, /callback, /jastip/<id>, /saya, /saya/<id>, /buka,
//       /tinjauan, /tinjauan/<id>  the page
//   GET /app.js, /style.css       the page's script (built from web/main.js), styles
//   GET /config.json              Logto settings for the page (no secrets)
//   GET /brand/<name>.svg, /ui/*  the favicon, the official logo, the loading
//                                 animation's logos and the shared design
//                                 foundation (server/assets.js)
//   GET /icons/<name>.svg         the page's own icons (server/assets.js)
//
//   Members (a token for APPS_RESOURCE with app:jastip, all member roles):
//   GET    /api/me                         the account's name
//   GET    /api/cities?q=                  up to 10 cities (GeoNames list)
//   GET    /api/market                     every live post (no name, no contact)
//   GET    /api/market/<id>                one, with the name and details
//   POST   /api/market/<id>/contact        "Hubungi": name and contact, counted
//   POST   /api/market/<id>/report         {reason, note}: "Laporkan"
//   GET    /api/posts                      the member's own posts and history
//   POST   /api/posts                      a new draft {fields}
//   GET    /api/posts/<id>                 one, with its contact and reasons
//   PUT    /api/posts/<id>                 {rev, fields}: save
//   DELETE /api/posts/<id>                 a draft or a past post
//   POST   /api/posts/<id>/submit          {rev, customs, consent}
//   POST   /api/posts/<id>/withdraw        "Tarik kembali"
//   POST   /api/posts/<id>/left            {leftKg}: "Sisa berat"
//   POST   /api/posts/<id>/close           "Tutup jastip" (final)
//
//   Review (a token for REVIEW_RESOURCE with jastip:review, board only):
//   GET    /api/review                     waiting, reported and changed posts
//   GET    /api/review/<id>                one, with the log, changes and reports
//   POST   /api/review/<id>/decide         {decision, reason}
//   POST   /api/review/<id>/takedown       {reason}: "Turunkan" (final)
//   POST   /api/review/<id>/handled        "Tandai selesai" (the reports)
//   POST   /api/review/<id>/seen           "Tandai sudah dilihat" (the changes)
//
// No names, routes, contacts or account IDs in the logs: post numbers and
// error codes only (GDPR-07). The server sets no cookies.

import { createServer } from 'node:http';

import { AuthError, bearerToken } from './auth.js';
import { JastipError, checkId } from './jastip.js';

const PAGE = /^\/(?:callback|saya|buka|tinjauan|(?:jastip|saya|tinjauan)\/[1-9][0-9]{0,15})?$/;
const MAX_URL_LENGTH = 2048;
/** A post is small: 1000 characters of details at most. */
const MAX_BODY = 16 * 1024;
const POST_API = /^\/api\/posts\/([^/]{1,20})(?:\/(submit|withdraw|left|close))?$/;
const MARKET_API = /^\/api\/market\/([^/]{1,20})(?:\/(contact|report))?$/;
const REVIEW_API = /^\/api\/review\/([^/]{1,20})(?:\/(decide|takedown|handled|seen))?$/;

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
 * a token, account ID, name, route, contact or IP address (GDPR-07). */
export function logEvent(event, fields = {}) {
  process.stderr.write(`${JSON.stringify({ severity: 'NOTICE', event, ...fields })}\n`);
}

// A body over `max` is refused with 413. The rest of it is read and dropped
// (not kept), so the client gets the answer instead of a cut connection.
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length'] ?? 0) > max) {
      reject(new JastipError(413, 'too_large'));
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
        reject(new JastipError(413, 'too_large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const mediaType = (req) => (req.headers['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase();

/**
 * @param {object} options
 * @param {object} options.settings from loadSettings()
 * @param {{ write: Function, review: Function } | null} options.verify from createVerifiers(); null until JASTIP_APP_ID is set
 * @param {ReturnType<import('./jastip.js').createJastip>} options.jastip
 * @param {{ html: Buffer, css: Buffer, js: Buffer }} options.files
 * @param {Map<string, { type: string, body: Buffer, cache: string, headers: object }>} [options.assets] from loadAssets()
 * @param {(event: string, fields?: object) => void} [options.log]
 */
export function createApp({ settings, verify, jastip, files, assets = new Map(), log = logEvent }) {
  const headers = securityHeaders(settings);
  const pageConfig = Buffer.from(JSON.stringify({
    endpoint: settings.logtoEndpoint,
    appId: settings.appId,
    resource: settings.resource,
    reviewResource: settings.reviewResource,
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

  /** The account (the token's subject) for `check`, or null after an answer. */
  async function signedIn(req, res, check) {
    try {
      const payload = await check(bearerToken(req.headers.authorization));
      return payload.sub;
    } catch (error) {
      if (!(error instanceof AuthError)) throw error;
      if (error.kind === 'unavailable') {
        log('sign_in_unavailable');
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

  async function jsonBody(req, max = MAX_BODY) {
    if (mediaType(req) !== 'application/json') throw new JastipError(415, 'json_only');
    try {
      return JSON.parse((await readBody(req, max)).toString('utf8'));
    } catch (error) {
      if (error instanceof JastipError) throw error;
      throw new JastipError(400, 'bad_request');
    }
  }

  /** Which methods a path allows and which token it needs, or null (404). */
  function routeOf(path) {
    if (path === '/api/me' || path === '/api/cities' || path === '/api/market') return { methods: ['GET', 'HEAD'], token: 'write' };
    if (path === '/api/posts') return { methods: ['GET', 'HEAD', 'POST'], token: 'write' };
    if (path === '/api/review') return { methods: ['GET', 'HEAD'], token: 'review' };
    const market = MARKET_API.exec(path);
    if (market) return { methods: market[2] ? ['POST'] : ['GET', 'HEAD'], token: 'write' };
    const post = POST_API.exec(path);
    if (post) return { methods: post[2] ? ['POST'] : ['GET', 'HEAD', 'PUT', 'DELETE'], token: 'write' };
    const review = REVIEW_API.exec(path);
    if (review) return { methods: review[2] ? ['POST'] : ['GET', 'HEAD'], token: 'review' };
    return null;
  }

  async function writeRoute(req, res, path, query, sub) {
    const read = req.method === 'GET' || req.method === 'HEAD';
    if (path === '/api/me') return json(req, res, 200, await jastip.me(sub));
    if (path === '/api/cities') return json(req, res, 200, jastip.cities(query.get('q') ?? ''));
    if (path === '/api/market') return json(req, res, 200, await jastip.market(sub));
    if (path === '/api/posts') {
      if (read) return json(req, res, 200, await jastip.myPosts(sub));
      return json(req, res, 201, await jastip.create(sub, await jsonBody(req)));
    }
    const market = MARKET_API.exec(path);
    if (market) {
      const id = checkId(market[1]);
      if (market[2] === 'contact') return json(req, res, 200, await jastip.reveal(sub, id));
      if (market[2] === 'report') return json(req, res, 200, await jastip.report(sub, id, await jsonBody(req)));
      return json(req, res, 200, await jastip.marketPost(sub, id));
    }
    const [, rawId, action] = POST_API.exec(path);
    const id = checkId(rawId);
    if (action === 'submit') return json(req, res, 200, await jastip.submit(sub, id, await jsonBody(req)));
    if (action === 'left') return json(req, res, 200, await jastip.setLeft(sub, id, await jsonBody(req)));
    if (action === 'withdraw') return json(req, res, 200, await jastip.withdraw(sub, id));
    if (action === 'close') return json(req, res, 200, await jastip.close(sub, id));
    if (read) return json(req, res, 200, await jastip.myPost(sub, id));
    if (req.method === 'PUT') return json(req, res, 200, await jastip.save(sub, id, await jsonBody(req)));
    return json(req, res, 200, await jastip.remove(sub, id));
  }

  async function reviewRoute(req, res, path, sub) {
    if (path === '/api/review') return json(req, res, 200, await jastip.reviewList(sub));
    const [, rawId, action] = REVIEW_API.exec(path);
    const id = checkId(rawId);
    if (action === 'decide') return json(req, res, 200, await jastip.decide(sub, id, await jsonBody(req)));
    if (action === 'takedown') return json(req, res, 200, await jastip.takedown(sub, id, await jsonBody(req)));
    if (action === 'handled') return json(req, res, 200, await jastip.handleReports(sub, id));
    if (action === 'seen') return json(req, res, 200, await jastip.seen(sub, id));
    return json(req, res, 200, await jastip.reviewPost(sub, id));
  }

  function refused(req, res, error) {
    // The error name (and which fields) only; never a value or an account.
    log('refused', {
      error: error.code,
      ...(error.extra.reason ? { reason: error.extra.reason } : {}),
      ...(error.extra.fields ? { fields: Object.keys(error.extra.fields) } : {}),
    });
    const extra = error.status === 413 ? { Connection: 'close' } : {};
    if (error.code === 'too_fast') extra['Retry-After'] = '3';
    return json(req, res, error.status, { error: error.code, ...error.extra }, extra);
  }

  async function api(req, res, path, query) {
    const route = routeOf(path);
    if (!route) return json(req, res, 404, { error: 'not_found' });
    if (!route.methods.includes(req.method)) {
      return json(req, res, 405, { error: 'method_not_allowed' }, { Allow: route.methods.join(', ') });
    }
    // Not set up yet (JASTIP_APP_ID, docs/setup.md).
    if (!verify) return json(req, res, 503, { error: 'not_ready' });
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      // A browser always sends Origin on PUT, POST and DELETE; another
      // site's page is refused.
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== settings.publicUrl) return json(req, res, 403, { error: 'wrong_origin' });
    }
    const sub = await signedIn(req, res, verify[route.token]);
    if (sub === null) return undefined;
    try {
      if (route.token === 'review') return await reviewRoute(req, res, path, sub);
      return await writeRoute(req, res, path, query, sub);
    } catch (error) {
      if (!(error instanceof JastipError)) throw error;
      return refused(req, res, error);
    }
  }

  async function handle(req, res) {
    if (req.headers['x-forwarded-proto'] === 'http') {
      return text(req, res, 301, 'Moved', { Location: `${settings.publicUrl}/` });
    }
    if (typeof req.url !== 'string' || req.url.length > MAX_URL_LENGTH || !req.url.startsWith('/')) {
      return text(req, res, 400, 'Bad request');
    }
    let url;
    try {
      url = new URL(req.url, 'http://jastip.invalid');
    } catch {
      return text(req, res, 400, 'Bad request');
    }
    const path = url.pathname;
    if (path === '/api' || path.startsWith('/api/')) return api(req, res, path, url.searchParams);
    if (!['GET', 'HEAD'].includes(req.method)) {
      return text(req, res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
    }
    if (PAGE.test(path)) return send(req, res, 200, 'text/html; charset=utf-8', files.html);
    if (path === '/app.js') return send(req, res, 200, 'text/javascript; charset=utf-8', files.js, 'no-cache');
    if (path === '/style.css') return send(req, res, 200, 'text/css; charset=utf-8', files.css, 'no-cache');
    if (path === '/config.json') return send(req, res, 200, 'application/json; charset=utf-8', pageConfig);
    // Exact URLs from a fixed list, read at start (SEC-04).
    const asset = assets.get(path);
    if (asset) return send(req, res, 200, asset.type, asset.body, asset.cache, asset.headers);
    return text(req, res, 404, 'Not found');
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
