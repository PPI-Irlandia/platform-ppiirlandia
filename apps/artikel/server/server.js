// Tulis Artikel's web server. Plain Node.js (no framework): a fixed list of
// routes, everything else is 404.
//
//   GET /, /callback, /tulis/<id>, /tinjauan, /tinjauan/<id>
//                                 the page
//   GET /app.js, /style.css       the page's script (built from web/main.js), styles
//   GET /config.json              Logto settings for the page (no secrets)
//   GET /brand/<name>.svg, /ui/*  the favicon, the official logo, the loading
//                                 animation's logos and the shared design
//                                 foundation (server/assets.js)
//   GET /icons/<name>.svg         the editor toolbar's icons (server/assets.js)
//
//   Writing (a token for APPS_RESOURCE with app:artikel, all member roles):
//   GET    /api/me                         name options, website_live
//   GET    /api/articles                   the writer's articles
//   POST   /api/articles                   a new draft {language}
//   GET    /api/articles/<id>              one of them
//   PUT    /api/articles/<id>              autosave {rev, title, summary, category, language, cover, content}
//   DELETE /api/articles/<id>              deletes it (any state)
//   POST   /api/articles/<id>/submit       {rev, byline, nameConsent, ownWork, photoRights, peopleAgree}
//   POST   /api/articles/<id>/withdraw     back to Draf
//   POST   /api/articles/<id>/reopen       edit an approved (or rejected edit of a live) article
//   POST   /api/articles/<id>/byline       {byline, nameConsent}: at any time, no new review
//   POST   /api/articles/<id>/unpublish    off the website
//   POST   /api/articles/<id>/images       a photo (the body is the file; JPEG, PNG or WebP)
//   GET    /api/images/<photo>             a photo of one's own article
//
//   Review (a token for REVIEW_RESOURCE with artikel:review, board only):
//   GET    /api/review                     every article sent for review or live
//   GET    /api/review/<id>                one, with the real writer and the log
//   POST   /api/review/<id>/decide         {version, decision, reason}
//   POST   /api/review/<id>/fix            {version, title, summary, content}: a typo fix
//   POST   /api/review/<id>/publish        "Tayang" (only when WEBSITE_LIVE is true)
//   POST   /api/review/<id>/takedown       {reason}: off the website
//   GET    /api/review/images/<photo>      a photo of an article under review or live
//
//   POST   /jobs/cleanup                   the daily clean-up of deleted photos
//                                          (GitHub Actions OIDC token, server/auth.js)
//
// No titles, text, names or account IDs in the logs: article numbers and
// error codes only (GDPR-07). The server sets no cookies.

import { createServer } from 'node:http';

import { ArtikelError, checkId } from './articles.js';
import { AuthError, bearerToken } from './auth.js';
import { MAX_BYTES } from './images.js';

const PAGE = /^\/(?:callback|tinjauan|(?:tulis|tinjauan)\/[1-9][0-9]{0,15})?$/;
const MAX_URL_LENGTH = 2048;
/** A working copy: up to 200 KB of content, plus the other fields. */
const MAX_ARTICLE_BODY = 256 * 1024;
const MAX_BODY = 16 * 1024;
const ARTICLE_API = /^\/api\/articles\/([^/]{1,20})(?:\/(submit|withdraw|reopen|byline|unpublish|images))?$/;
const REVIEW_API = /^\/api\/review\/([^/]{1,20})(?:\/(decide|fix|publish|takedown))?$/;
const IMAGE_API = /^\/api\/(review\/)?images\/([^/]{1,40})$/;

export function securityHeaders(settings) {
  return {
    // Scripts, styles, fonts and images only from this site; photos are
    // fetched with the token and shown as blob: addresses. The page talks to
    // Logto only for tokens (connect-src). No inline code, no frames, no form
    // submissions.
    'Content-Security-Policy': [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' blob:",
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

/** A photo answer: nothing in it can run, even if opened on its own. */
export const IMAGE_CSP = "default-src 'none'; sandbox; frame-ancestors 'none'";

/** Default logger: one JSON line on stderr, read by Cloud Logging. Never
 * a token, account ID, title, text, name or IP address (GDPR-07). */
export function logEvent(event, fields = {}) {
  process.stderr.write(`${JSON.stringify({ severity: 'NOTICE', event, ...fields })}\n`);
}

// A body over `max` is refused with 413. The rest of it is read and dropped
// (not kept), so the client gets the answer instead of a cut connection.
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length'] ?? 0) > max) {
      reject(new ArtikelError(413, 'too_large'));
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
        reject(new ArtikelError(413, 'too_large'));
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
 * @param {{ write: Function, review: Function } | null} options.verify from createVerifiers(); null until ARTIKEL_APP_ID is set
 * @param {((token: string) => Promise<object>) | null} options.verifyJob from createJobVerifier()
 * @param {ReturnType<import('./articles.js').createArticles>} options.articles
 * @param {{ html: Buffer, css: Buffer, js: Buffer }} options.files
 * @param {Map<string, { type: string, body: Buffer, cache: string, headers: object }>} [options.assets] from loadAssets()
 * @param {(event: string, fields?: object) => void} [options.log]
 */
export function createApp({ settings, verify, verifyJob, articles, files, assets = new Map(), log = logEvent }) {
  const headers = securityHeaders(settings);
  const pageConfig = Buffer.from(JSON.stringify({
    endpoint: settings.logtoEndpoint,
    appId: settings.appId,
    resource: settings.resource,
    reviewResource: settings.reviewResource,
    platformUrl: settings.platformUrl,
    websiteLive: settings.websiteLive,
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
    if (mediaType(req) !== 'application/json') throw new ArtikelError(415, 'json_only');
    try {
      return JSON.parse((await readBody(req, max)).toString('utf8'));
    } catch (error) {
      if (error instanceof ArtikelError) throw error;
      throw new ArtikelError(400, 'bad_request');
    }
  }

  /** Which methods a path allows and which token it needs, or null (404). */
  function routeOf(path) {
    if (path === '/api/me') return { methods: ['GET', 'HEAD'], token: 'write' };
    if (path === '/api/articles') return { methods: ['GET', 'HEAD', 'POST'], token: 'write' };
    if (path === '/api/review') return { methods: ['GET', 'HEAD'], token: 'review' };
    const image = IMAGE_API.exec(path);
    if (image) return { methods: ['GET', 'HEAD'], token: image[1] ? 'review' : 'write' };
    const article = ARTICLE_API.exec(path);
    if (article) return { methods: article[2] ? ['POST'] : ['GET', 'HEAD', 'PUT', 'DELETE'], token: 'write' };
    const review = REVIEW_API.exec(path);
    if (review) return { methods: review[2] ? ['POST'] : ['GET', 'HEAD'], token: 'review' };
    return null;
  }

  function sendImage(req, res, { mime, body }) {
    send(req, res, 200, mime, body, 'private, max-age=600', { 'Content-Security-Policy': IMAGE_CSP });
  }

  async function writeRoute(req, res, path, sub) {
    const read = req.method === 'GET' || req.method === 'HEAD';
    if (path === '/api/me') return json(req, res, 200, await articles.me(sub));
    if (path === '/api/articles') {
      if (read) return json(req, res, 200, { articles: await articles.list(sub) });
      const made = await articles.create(sub, await jsonBody(req));
      log('created', { article: made.id });
      return json(req, res, 201, made);
    }
    const image = IMAGE_API.exec(path);
    if (image) return sendImage(req, res, await articles.image(sub, image[2]));
    const [, rawId, action] = ARTICLE_API.exec(path);
    const id = checkId(rawId);
    if (action === 'images') {
      const type = mediaType(req);
      if (!type.startsWith('image/')) throw new ArtikelError(415, 'image_only');
      return json(req, res, 201, await articles.upload(sub, id, type, await readBody(req, MAX_BYTES)));
    }
    if (action === 'submit') return json(req, res, 200, await articles.submit(sub, id, await jsonBody(req)));
    if (action === 'byline') return json(req, res, 200, await articles.byline(sub, id, await jsonBody(req)));
    if (action) return json(req, res, 200, await articles[action](sub, id));
    if (read) return json(req, res, 200, await articles.get(sub, id));
    if (req.method === 'PUT') return json(req, res, 200, await articles.save(sub, id, await jsonBody(req, MAX_ARTICLE_BODY)));
    const result = await articles.remove(sub, id);
    log('deleted', { article: id });
    return json(req, res, 200, result);
  }

  async function reviewRoute(req, res, path, sub) {
    if (path === '/api/review') return json(req, res, 200, { articles: await articles.reviewList(sub) });
    const image = IMAGE_API.exec(path);
    if (image) return sendImage(req, res, await articles.reviewImage(sub, image[2]));
    const [, rawId, action] = REVIEW_API.exec(path);
    const id = checkId(rawId);
    if (action === 'decide') return json(req, res, 200, await articles.decide(sub, id, await jsonBody(req)));
    if (action === 'fix') return json(req, res, 200, await articles.fix(sub, id, await jsonBody(req, MAX_ARTICLE_BODY)));
    if (action === 'publish') return json(req, res, 200, await articles.publish(sub, id));
    if (action === 'takedown') return json(req, res, 200, await articles.takedown(sub, id, await jsonBody(req)));
    return json(req, res, 200, await articles.reviewGet(sub, id));
  }

  function refused(req, res, error) {
    // The error name only; never a title, text or account.
    log('refused', { error: error.code, ...(error.extra.reason ? { reason: error.extra.reason } : {}) });
    const extra = error.status === 413 ? { Connection: 'close' } : {};
    if (error.code === 'too_fast') extra['Retry-After'] = '3';
    return json(req, res, error.status, { error: error.code, ...error.extra }, extra);
  }

  async function api(req, res, path) {
    const route = routeOf(path);
    if (!route) return json(req, res, 404, { error: 'not_found' });
    if (!route.methods.includes(req.method)) {
      return json(req, res, 405, { error: 'method_not_allowed' }, { Allow: route.methods.join(', ') });
    }
    // Not set up yet (ARTIKEL_APP_ID, docs/setup.md).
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
      return await (route.token === 'review' ? reviewRoute : writeRoute)(req, res, path, sub);
    } catch (error) {
      if (!(error instanceof ArtikelError)) throw error;
      return refused(req, res, error);
    }
  }

  async function job(req, res) {
    if (req.method !== 'POST') return json(req, res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
    if (!verifyJob) return json(req, res, 503, { error: 'not_ready' });
    if (req.headers.origin !== undefined) return json(req, res, 403, { error: 'wrong_origin' });
    if ((await signedIn(req, res, verifyJob)) === null) return undefined;
    const deleted = await articles.cleanup(10);
    log('cleanup', { deleted });
    return json(req, res, 200, { deleted });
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
      path = new URL(req.url, 'http://artikel.invalid').pathname;
    } catch {
      return text(req, res, 400, 'Bad request');
    }
    if (path === '/api' || path.startsWith('/api/')) return api(req, res, path);
    if (path === '/jobs/cleanup') return job(req, res);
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
