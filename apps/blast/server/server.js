// Blast Mail's web server. Plain Node.js (no framework): a fixed list of
// routes, everything else is 404.
//
//   GET /, /callback              the page
//   GET /app.js, /style.css       the page's script (built from web/main.js), styles
//   GET /config.json              Logto settings for the page (no secrets)
//   GET /brand/<name>.svg, /ui/*  the favicon, the official logo, the loading
//                                 animation's logos and the shared design
//                                 foundation (server/assets.js)
//   GET /email/ppi-logo.png       the logo in the emails (server/assets.js)
//   GET /icons/<name>.svg         the editor toolbar's icons (server/assets.js)
//   GET /preview/<id>             an email preview made by POST /api/preview,
//                                 for 5 minutes (server/preview.js)
//
//   API (the token in the Authorization header; the permission app:blast,
//   which only the roles board and it have, is checked on every request):
//   GET    /api/me                   name, today's limit, stop list size
//   GET    /api/blasts               every blast (drafts, sending, finished)
//   POST   /api/blasts               a new draft {subject, template, content, recipients}
//   GET    /api/blasts/<id>          one blast (a draft with its people)
//   PUT    /api/blasts/<id>          saves a draft {version, ...}
//   DELETE /api/blasts/<id>          deletes a draft {version}
//   POST   /api/blasts/<id>/confirm  {version, count, agree}: starts sending
//   POST   /api/blasts/<id>/batch    sends the next 10 at most
//   POST   /api/blasts/<id>/retry    failed people wait again
//   POST   /api/blasts/<id>/skip     {status}: failed or uncertain people are skipped
//   POST   /api/members              the active members to pick from (name,
//                                    sign-in email, student or alumni); POST,
//                                    because every call is written to the log
//                                    of the member list
//   POST   /api/preview              {subject, template, content, dark?, name?}: a preview
//   POST   /api/test                 {subject, template, content}: an email to the
//                                    account's own sign-in address
//   GET    /api/stop                 the stop list's size
//   POST   /api/stop                 {address, action: add | remove | check}
//
// No names, addresses, subjects or content in the logs: blast numbers, counts and
// error codes only (GDPR-07). The server sets no cookies.

import { createServer } from 'node:http';

import { AuthError, bearerToken } from './auth.js';
import { BlastError, checkId } from './blasts.js';
import { PREVIEW_CSP } from './preview.js';

const PAGE_ROUTES = new Set(['/', '/callback']);
const MAX_URL_LENGTH = 2048;
/** A draft: up to 2000 addresses of up to 254 characters, each with a name of
 * up to 128 characters, and the content. */
const MAX_DRAFT_BODY = 2 * 1024 * 1024;
const MAX_BODY = 160 * 1024;
const BLAST_API = /^\/api\/blasts\/([^/]{1,20})(?:\/(confirm|batch|retry|skip))?$/;
const PREVIEW_ROUTE = /^\/preview\/([^/]{1,40})$/;

export function securityHeaders(settings) {
  return {
    // Scripts, styles, fonts and images only from this site. The page talks
    // to Logto only for tokens (connect-src). The email preview is a frame
    // from this site (frame-src), itself sandboxed (PREVIEW_CSP). No inline
    // code, no form submissions.
    'Content-Security-Policy': [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self'",
      "font-src 'self'",
      "frame-src 'self'",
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
 * a token, account ID, name, address, subject, content or IP address (GDPR-07). */
export function logEvent(event, fields = {}) {
  process.stderr.write(`${JSON.stringify({ severity: 'NOTICE', event, ...fields })}\n`);
}

// A body over `max` is refused with 413. The rest of it is read and dropped
// (not kept), so the client gets the answer instead of a cut connection.
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length'] ?? 0) > max) {
      reject(new BlastError(413, 'too_large'));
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
        reject(new BlastError(413, 'too_large'));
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
 * @param {((token: string) => Promise<object>) | null} options.verify from createVerifier(); null until BLAST_APP_ID is set
 * @param {ReturnType<import('./blasts.js').createBlasts>} options.blasts
 * @param {ReturnType<import('./preview.js').createPreviews>} options.previews
 * @param {{ html: Buffer, css: Buffer, js: Buffer }} options.files
 * @param {Map<string, { type: string, body: Buffer, cache: string, headers: object }>} [options.assets] from loadAssets()
 * @param {(event: string, fields?: object) => void} [options.log]
 */
export function createApp({ settings, verify, blasts, previews, files, assets = new Map(), log = logEvent }) {
  const headers = securityHeaders(settings);
  const previewHeaders = { ...headers, 'Content-Security-Policy': PREVIEW_CSP, 'X-Frame-Options': 'SAMEORIGIN' };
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

  /** The signed-in account (the token's subject), or null after an answer. */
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

  async function jsonBody(req, max = MAX_BODY) {
    const type = (req.headers['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase();
    if (type !== 'application/json') throw new BlastError(415, 'json_only');
    try {
      return JSON.parse((await readBody(req, max)).toString('utf8'));
    } catch (error) {
      if (error instanceof BlastError) throw error;
      throw new BlastError(400, 'bad_request');
    }
  }

  /** Which methods a path allows, or null (404). */
  function allowedMethods(path) {
    if (path === '/api/me') return ['GET', 'HEAD'];
    if (path === '/api/blasts') return ['GET', 'HEAD', 'POST'];
    if (['/api/members', '/api/preview', '/api/test'].includes(path)) return ['POST'];
    if (path === '/api/stop') return ['GET', 'HEAD', 'POST'];
    const match = BLAST_API.exec(path);
    if (!match) return null;
    return match[2] ? ['POST'] : ['GET', 'HEAD', 'PUT', 'DELETE'];
  }

  async function route(req, res, path, sub) {
    const read = req.method === 'GET' || req.method === 'HEAD';
    if (path === '/api/me') return json(req, res, 200, await blasts.me(sub));
    if (path === '/api/blasts') {
      if (read) return json(req, res, 200, { blasts: await blasts.list() });
      const saved = await blasts.save(sub, null, await jsonBody(req, MAX_DRAFT_BODY));
      log('draft_saved', { blast: saved.id });
      return json(req, res, 201, saved);
    }
    if (path === '/api/members') return json(req, res, 200, await blasts.members(sub));
    if (path === '/api/preview') {
      const body = await jsonBody(req);
      const email = blasts.preview(body);
      const id = previews.put(email.html);
      return json(req, res, 200, { url: `/preview/${id}`, text: email.text });
    }
    if (path === '/api/test') return json(req, res, 200, await blasts.test(sub, await jsonBody(req)));
    if (path === '/api/stop') {
      if (read) return json(req, res, 200, await blasts.stopCount());
      return json(req, res, 200, await blasts.stop(sub, await jsonBody(req)));
    }
    const [, rawId, action] = BLAST_API.exec(path);
    const id = checkId(rawId);
    if (action === 'confirm') return json(req, res, 200, await blasts.confirm(sub, id, await jsonBody(req)));
    if (action === 'batch') return json(req, res, 200, await blasts.batch(sub, id));
    if (action === 'retry') return json(req, res, 200, await blasts.retry(sub, id));
    if (action === 'skip') return json(req, res, 200, await blasts.skip(sub, id, await jsonBody(req)));
    if (read) return json(req, res, 200, await blasts.get(sub, id));
    if (req.method === 'PUT') {
      const saved = await blasts.save(sub, id, await jsonBody(req, MAX_DRAFT_BODY));
      log('draft_saved', { blast: id });
      return json(req, res, 200, saved);
    }
    const result = await blasts.remove(sub, id, await jsonBody(req));
    log('draft_deleted', { blast: id });
    return json(req, res, 200, result);
  }

  async function api(req, res, path) {
    const allowed = allowedMethods(path);
    if (!allowed) return json(req, res, 404, { error: 'not_found' });
    if (!allowed.includes(req.method)) {
      return json(req, res, 405, { error: 'method_not_allowed' }, { Allow: allowed.join(', ') });
    }
    // Not set up yet (BLAST_APP_ID, docs/setup.md).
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
      return await route(req, res, path, sub);
    } catch (error) {
      if (!(error instanceof BlastError)) throw error;
      // The error name only; never an address, subject or account.
      log('refused', { error: error.code, ...(error.extra.reason ? { reason: error.extra.reason } : {}) });
      const extra = error.status === 413 ? { Connection: 'close' } : {};
      return json(req, res, error.status, { error: error.code, ...error.extra }, extra);
    }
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
      path = new URL(req.url, 'http://blast.invalid').pathname;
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
    const preview = PREVIEW_ROUTE.exec(path);
    if (preview) {
      // The name is the only key (128 random bits, 5 minutes); the page
      // holds no address, only what the editor shows anyway.
      const body = previews.get(preview[1]);
      if (!body) return text(req, res, 404, 'Not found');
      return send(req, res, 200, 'text/html; charset=utf-8', body, 'no-store', previewHeaders);
    }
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
