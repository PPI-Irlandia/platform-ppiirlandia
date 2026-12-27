// Routes, security headers and the token check on every API request of
// Tulis Artikel's server: writing needs a member token (app:artikel),
// reviewing a board token (artikel:review), the clean-up job a GitHub token.
// Made-up accounts only; local signing keys stand in for Logto and GitHub, a
// stand-in database for Neon and an in-memory bucket for Cloud Storage.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { createArticles } from '../../server/articles.js';
import { loadAssets } from '../../server/assets.js';
import { createVerifiers, waitForKeys } from '../../server/auth.js';
import { IMAGE_CSP, startServer } from '../../server/server.js';
import { SQL_ERRORS } from '../../server/store.js';
import {
  DRAFT, fakeStorage, IMG, jobToken, makePng, reviewToken, SETTINGS, stubStore, token, verify, verifyJob,
} from './fakes.js';

const files = {
  html: Buffer.from('<!doctype html><title>fake artikel</title>'),
  css: Buffer.from('body{}'),
  js: Buffer.from('console.log(1)'),
};
const assets = loadAssets(new URL('../../../../assets/ui/', import.meta.url), new URL('../../../../assets/brand/', import.meta.url), new URL('../../web/icons/', import.meta.url));

const PAGE_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; font-src 'self'; "
  + `connect-src 'self' ${SETTINGS.logtoEndpoint}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

let server;
let base;
let store;
let storage;
let alerts = 0;
const logged = [];
const log = (event, fields) => logged.push({ event, ...fields });

async function start(options = {}) {
  store = options.store ?? stubStore();
  storage = fakeStorage();
  const articles = createArticles({
    store, storage, websiteLive: false, errors: SQL_ERRORS, log, newImageId: () => IMG,
    notify: async () => { alerts += 1; return true; },
  });
  const s = startServer({ settings: SETTINGS, verify, verifyJob, articles, files, assets, log, ...options });
  await new Promise((resolve) => { s.listen(0, '127.0.0.1', resolve); });
  return [s, `http://127.0.0.1:${s.address().port}`];
}
const stop = (s) => new Promise((resolve) => { s.close(resolve); });

before(async () => { [server, base] = await start(); });
after(() => stop(server));

/** An API call as the page makes it. `review` uses a board token. */
async function api(path, { method = 'GET', body, bearer, review = false, sub, url = base, headers = {} } = {}) {
  const auth = bearer === undefined ? `Bearer ${review ? await reviewToken(sub) : await token(sub)}` : bearer;
  const res = await fetch(url + path, {
    method,
    headers: {
      ...(auth === null ? {} : { authorization: auth }),
      ...(body === undefined ? {} : { 'content-type': 'application/json', origin: SETTINGS.publicUrl }),
      ...headers,
    },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const type = res.headers.get('content-type') ?? '';
  return { res, status: res.status, body: type.startsWith('application/json') ? await res.json() : await res.text() };
}

const WRITE_ROUTES = [['GET', '/api/me'], ['GET', '/api/articles'], ['POST', '/api/articles'], ['GET', '/api/articles/1'], ['PUT', '/api/articles/1'],
  ['DELETE', '/api/articles/1'], ['POST', '/api/articles/1/submit'], ['POST', '/api/articles/1/withdraw'], ['POST', '/api/articles/1/reopen'],
  ['POST', '/api/articles/1/byline'], ['POST', '/api/articles/1/unpublish'], ['POST', '/api/articles/1/images'], ['GET', `/api/images/${IMG}`]];
const REVIEW_ROUTES = [['GET', '/api/review'], ['GET', '/api/review/1'], ['POST', '/api/review/1/decide'], ['POST', '/api/review/1/fix'],
  ['POST', '/api/review/1/publish'], ['POST', '/api/review/1/takedown'], ['GET', `/api/review/images/${IMG}`]];

test('pages and files carry the strict headers, no cookies', async () => {
  for (const path of ['/', '/callback', '/tulis/1', '/tinjauan', '/tinjauan/42', '/app.js', '/style.css', '/config.json',
    '/brand/ppi-8bit-sky-blue.svg', '/ui/ppi.css', '/ui/theme.js', '/ui/fonts/inter-400.woff2', '/icons/bold.svg', '/icons/table.svg', '/icons/align-center.svg']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    const csp = res.headers.get('content-security-policy');
    assert.equal(csp, PAGE_CSP, path);
    assert.doesNotMatch(csp, /unsafe|data:|frame-src/);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.match(res.headers.get('permissions-policy'), /camera=\(\)/);
    assert.equal(res.headers.get('set-cookie'), null);
  }
  const js = await fetch(`${base}/app.js`);
  assert.equal(js.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal(js.headers.get('cache-control'), 'no-cache');
});

test('config.json has only public settings', async () => {
  const body = await (await fetch(`${base}/config.json`)).json();
  assert.deepEqual(body, {
    endpoint: SETTINGS.logtoEndpoint, appId: SETTINGS.appId, resource: SETTINGS.resource, reviewResource: SETTINGS.reviewResource,
    platformUrl: SETTINGS.platformUrl, websiteLive: false,
  });
  const text = JSON.stringify(body);
  for (const secret of ['made-up', 'fake-token', 'webhooks', SETTINGS.bucket]) assert.ok(!text.includes(secret), secret);
});

test('unknown paths 404, wrong methods 405 with Allow, http redirects', async () => {
  for (const path of ['/admin', '/server/index.js', '/web/main.js', '/web/content.js', '/node_modules/jose/package.json', '/APP.JS', '/app.js/',
    '/tulis', '/tulis/', '/tulis/0', '/tulis/abc', '/tinjauan/', '/tinjauan/01', '/icons/', '/icons/x.svg', '/icons/../server/index.js', '/jobs', '/jobs/']) {
    assert.equal((await fetch(base + path)).status, 404, path);
  }
  for (const path of ['/api', '/api/', '/api/users', '/api/articles/1/', '/api/articles/1/publish', '/api/articles/1/decide', '/api/review/1/submit',
    `/api/articles/${'1'.repeat(21)}`, '/api/images/', '/api/review/images/', '/api/feed']) {
    assert.equal((await api(path)).status, 404, path);
  }
  for (const [method, path, allow] of [['POST', '/', 'GET, HEAD'], ['PUT', '/app.js', 'GET, HEAD'], ['DELETE', '/api/me', 'GET, HEAD'],
    ['GET', '/api/articles/1/submit', 'POST'], ['POST', '/api/articles/1', 'GET, HEAD, PUT, DELETE'], ['DELETE', '/api/articles', 'GET, HEAD, POST'],
    ['POST', '/api/review', 'GET, HEAD'], ['PUT', '/api/review/1', 'GET, HEAD'], ['GET', '/api/review/1/decide', 'POST'],
    ['POST', `/api/images/${IMG}`, 'GET, HEAD'], ['GET', '/jobs/cleanup', 'POST']]) {
    const res = await fetch(base + path, { method });
    assert.equal(res.status, 405, `${method} ${path}`);
    assert.equal(res.headers.get('allow'), allow, `${method} ${path}`);
  }
  const res = await fetch(`${base}/`, { headers: { 'x-forwarded-proto': 'http' }, redirect: 'manual' });
  assert.equal(res.status, 301);
  assert.equal(res.headers.get('location'), `${SETTINGS.publicUrl}/`);
  assert.equal((await fetch(`${base}/?${'x'.repeat(3000)}`)).status, 400);
});

test('every API route needs a valid token: 401 with WWW-Authenticate', async () => {
  const bad = [null, 'Basic abc', 'Bearer not-a-jwt', `Bearer ${await token('x', { client_id: 'blastapp0001' })}`];
  for (const [method, path] of [...WRITE_ROUTES, ...REVIEW_ROUTES]) {
    for (const bearer of bad) {
      const { res, status, body } = await api(path, { method, bearer, body: method === 'GET' || method === 'DELETE' ? undefined : {} });
      assert.equal(status, 401, `${method} ${path} ${bearer}`);
      assert.deepEqual(body, { error: 'unauthorized' });
      assert.equal(res.headers.get('www-authenticate'), 'Bearer');
    }
  }
  assert.equal(store.calls.length, 0, 'nothing reached the database');
});

test('the right token for each side: a writing token cannot review, a review token cannot write', async () => {
  for (const [method, path] of REVIEW_ROUTES) {
    // A member's writing token, even with artikel:review in its scope, is for another audience.
    const { status } = await api(path, { method, bearer: `Bearer ${await token('fake-writer-1', { scope: 'app:artikel artikel:review' })}`, body: method === 'GET' ? undefined : {} });
    assert.equal(status, 401, `${method} ${path}`);
    // A review token without the permission (any role but the board).
    const forbidden = await api(path, { method, bearer: `Bearer ${await reviewToken('fake-writer-1', { scope: '' })}`, body: method === 'GET' ? undefined : {} });
    assert.deepEqual([forbidden.status, forbidden.body], [403, { error: 'forbidden' }], `${method} ${path}`);
  }
  for (const [method, path] of WRITE_ROUTES) {
    const { status } = await api(path, { method, review: true, body: method === 'GET' || method === 'DELETE' ? undefined : {} });
    assert.equal(status, 401, `${method} ${path}`);
    const forbidden = await api(path, { method, bearer: `Bearer ${await token('x', { scope: 'app:pdf app:qr' })}`, body: method === 'GET' || method === 'DELETE' ? undefined : {} });
    assert.deepEqual([forbidden.status, forbidden.body], [403, { error: 'forbidden' }], `${method} ${path}`);
  }
  assert.equal(store.calls.length, 0);
});

test('a change from another site is refused before the token is read', async () => {
  for (const [path, review] of [['/api/articles', false], ['/api/review/1/decide', true]]) {
    const { status, body } = await api(path, { method: 'POST', review, body: { language: 'id' }, headers: { origin: 'http://evil.example.test' } });
    assert.deepEqual([status, body], [403, { error: 'wrong_origin' }]);
  }
  assert.equal(store.calls.length, 0);
});

test('bodies: JSON only, size limits, broken JSON; photos as image/* only', async () => {
  const auth = { authorization: `Bearer ${await token()}`, origin: SETTINGS.publicUrl };
  let res = await fetch(`${base}/api/articles`, { method: 'POST', headers: { ...auth, 'content-type': 'text/plain' }, body: '{}' });
  assert.deepEqual([res.status, await res.json()], [415, { error: 'json_only' }]);
  res = await fetch(`${base}/api/articles`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{"language":' });
  assert.deepEqual([res.status, await res.json()], [400, { error: 'bad_request' }]);
  res = await fetch(`${base}/api/articles/1/submit`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ x: 'a'.repeat(20 * 1024) }) });
  assert.equal(res.status, 413);
  assert.equal(res.headers.get('connection'), 'close');
  // A working copy may be larger, up to 256 KB.
  const big = { ...DRAFT, rev: 1, content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a'.repeat(29_000) }] }] } };
  assert.equal((await api('/api/articles/1', { method: 'PUT', body: big })).status, 200);
  assert.equal((await api('/api/articles/1', { method: 'PUT', body: { ...big, x: 'a'.repeat(260 * 1024) } })).status, 413);
  res = await fetch(`${base}/api/articles/1/images`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}' });
  assert.deepEqual([res.status, await res.json()], [415, { error: 'image_only' }]);
  res = await fetch(`${base}/api/articles/1/images`, { method: 'POST', headers: { ...auth, 'content-type': 'image/png' }, body: Buffer.alloc(2 * 1024 * 1024 + 1) });
  assert.equal(res.status, 413);
});

test('a whole article through the API: draft, autosave, photo, submit, board decision', async () => {
  const [s, url] = await start();
  try {
    assert.equal((await api('/api/me', { url })).body.options.full, true);
    const made = await api('/api/articles', { url, method: 'POST', body: { language: 'id' } });
    assert.deepEqual([made.status, made.body], [201, { id: 7 }]);
    assert.deepEqual((await api('/api/articles/7', { url, method: 'PUT', body: { ...DRAFT, rev: 1 } })).body, { rev: 2 });

    const auth = { authorization: `Bearer ${await token()}`, origin: SETTINGS.publicUrl };
    const png = makePng(8, 6);
    const up = await fetch(`${url}/api/articles/7/images`, { method: 'POST', headers: { ...auth, 'content-type': 'image/png' }, body: png });
    assert.deepEqual([up.status, await up.json()], [201, { id: IMG, mime: 'image/png', width: 8, height: 6 }]);
    const bad = await fetch(`${url}/api/articles/7/images`, { method: 'POST', headers: { ...auth, 'content-type': 'image/png' }, body: makePng(4, 3, [['eXIf', 'MM\0*']]) });
    assert.deepEqual([bad.status, await bad.json()], [400, { error: 'bad_image', reason: 'metadata' }]);

    const photo = await fetch(`${url}/api/images/${IMG}`, { headers: { authorization: auth.authorization } });
    assert.equal(photo.status, 200);
    assert.equal(photo.headers.get('content-type'), 'image/png');
    assert.equal(photo.headers.get('content-security-policy'), IMAGE_CSP);
    assert.equal(photo.headers.get('cache-control'), 'private, max-age=600');
    assert.ok(Buffer.from(await photo.arrayBuffer()).equals(png));
    assert.equal((await api(`/api/images/${'e'.repeat(32)}`, { url })).status, 404);

    const before = alerts;
    const sent = await api('/api/articles/7/submit', { url, method: 'POST', body: { rev: 2, byline: 'anon', ownWork: true, photoRights: true, peopleAgree: true } });
    assert.equal(sent.status, 200);
    assert.equal(alerts, before + 1);
    const ticks = await api('/api/articles/7/submit', { url, method: 'POST', body: { rev: 2, byline: 'name', nameConsent: true, ownWork: true, photoRights: true } });
    assert.deepEqual([ticks.status, ticks.body], [400, { error: 'bad_request', reason: 'ticks' }]);

    assert.equal((await api('/api/review', { url, review: true })).status, 200);
    assert.equal((await api('/api/review/7', { url, review: true })).body.id, 7);
    assert.equal((await api(`/api/review/images/${IMG}`, { url, review: true })).status, 200);
    const decided = await api('/api/review/7/decide', { url, review: true, method: 'POST', body: { version: 11, decision: 'rejected', reason: 'Tidak sesuai pedoman.' } });
    assert.equal(decided.status, 200);
    const publish = await api('/api/review/7/publish', { url, review: true, method: 'POST' });
    assert.deepEqual([publish.status, publish.body], [409, { error: 'website_not_live' }]);
    assert.equal((await api('/api/articles/7', { url, method: 'DELETE' })).status, 200);
    assert.equal((await api('/api/articles/abc', { url })).status, 404);
  } finally {
    await stop(s);
  }
});

test('saving too fast: 429 with Retry-After', async () => {
  const [s, url] = await start();
  try {
    let last;
    for (let i = 0; i < 4; i += 1) last = await api('/api/articles/1', { url, method: 'PUT', body: { ...DRAFT, rev: 1 } });
    assert.deepEqual([last.status, last.body], [429, { error: 'too_fast' }]);
    assert.equal(last.res.headers.get('retry-after'), '3');
  } finally {
    await stop(s);
  }
});

test('the clean-up job: POST with the workflow\'s GitHub token only', async () => {
  const call = async (bearer, headers = {}) => {
    const res = await fetch(`${base}/jobs/cleanup`, { method: 'POST', headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...headers } });
    return [res.status, await res.json()];
  };
  assert.deepEqual(await call(await jobToken()), [200, { deleted: 0 }]);
  assert.deepEqual(await call(null), [401, { error: 'unauthorized' }]);
  assert.deepEqual(await call(await token()), [401, { error: 'unauthorized' }]);
  assert.deepEqual(await call(await reviewToken()), [401, { error: 'unauthorized' }]);
  assert.deepEqual(await call(await jobToken({ event_name: 'pull_request' })), [403, { error: 'forbidden' }]);
  assert.deepEqual(await call(await jobToken(), { origin: SETTINGS.publicUrl }), [403, { error: 'wrong_origin' }]);
});

test('logs carry codes and article numbers only: no token, account, title or name', async () => {
  await api('/api/me', { bearer: `Bearer ${await token('fake-secret-id1', { scope: '' })}` });
  await api('/api/articles/1', { method: 'PUT', sub: 'fake-secret-id2', body: { ...DRAFT, rev: 1, title: ' Rahasia Contoh' } });
  // A typo fix that adds a line: the reason is logged, the words are not.
  const added = structuredClone(DRAFT.content);
  added.content.push({ type: 'paragraph', content: [{ type: 'text', text: 'Rahasia baris baru' }] });
  const fix = await api('/api/review/1/fix', { method: 'POST', review: true, sub: 'fake-secret-id3',
    body: { version: 4, title: DRAFT.title, summary: DRAFT.summary, content: added } });
  assert.deepEqual([fix.status, fix.body], [400, { error: 'fix_too_big', limit: 200, reason: 'structure' }]);
  const text = JSON.stringify(logged);
  assert.ok(logged.some((l) => l.event === 'token_rejected' && /app:artikel/.test(l.reason)));
  assert.ok(logged.some((l) => l.event === 'refused' && l.error === 'bad_content' && l.reason === 'title'));
  assert.ok(logged.some((l) => l.event === 'refused' && l.error === 'fix_too_big' && l.reason === 'structure'));
  for (const secret of ['fake-secret-id', 'fake-writer', 'fake-board', 'eyJ', 'Rahasia', 'Judul Artikel', 'Penulis Contoh', 'webhooks']) {
    assert.ok(!text.includes(secret), secret);
  }
});

test('before ARTIKEL_APP_ID is set: the page works, the API says not_ready', async () => {
  const [s, url] = await start({ verify: null, settings: { ...SETTINGS, appId: null } });
  try {
    assert.equal((await fetch(`${url}/`)).status, 200);
    assert.equal((await (await fetch(`${url}/config.json`)).json()).appId, null);
    for (const [path, review] of [['/api/me', false], ['/api/review', true]]) {
      const { res, status, body } = await api(path, { url, review });
      assert.deepEqual([status, body], [503, { error: 'not_ready' }]);
      assert.equal(res.headers.get('www-authenticate'), null);
    }
  } finally {
    await stop(s);
  }
});

test('Logto unreachable: 503 with Retry-After, not a denial of the member', async () => {
  const down = async () => { throw new TypeError('fetch failed'); };
  const [s, url] = await start({ verify: createVerifiers(SETTINGS, waitForKeys(down, { waitMs: 50, retryMs: 10 })) });
  try {
    const { res, status, body } = await api('/api/me', { url });
    assert.deepEqual([status, body], [503, { error: 'sign_in_unavailable' }]);
    assert.equal(res.headers.get('retry-after'), '5');
  } finally {
    await stop(s);
  }
});

test('a database failure is a generic 500 with the SQLSTATE in the log only', async () => {
  const broken = stubStore({ whoami: async () => { throw Object.assign(new Error('connection to db.example.test lost'), { code: '57P01' }); } });
  const [s, url] = await start({ store: broken });
  try {
    const { status, body } = await api('/api/me', { url });
    assert.deepEqual([status, body], [500, { error: 'server_error' }]);
  } finally {
    await stop(s);
  }
  assert.ok(logged.some((l) => l.event === 'server_error' && l.sqlstate === '57P01'));
  assert.ok(!JSON.stringify(logged).includes('connection to'));
});
