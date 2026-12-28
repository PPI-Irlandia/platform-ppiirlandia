// Routes, security headers and the token check on every API request of
// Jastip Market's server: the market and one's own posts need a member token
// (app:jastip), the review a board token (jastip:review). Made-up accounts
// only; a local signing key stands in for Logto and a stand-in database for
// Neon.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { loadAssets } from '../../server/assets.js';
import { createVerifiers, waitForKeys } from '../../server/auth.js';
import { createJastip } from '../../server/jastip.js';
import { startServer } from '../../server/server.js';
import { SQL_ERRORS } from '../../server/store.js';
import { cities, FIELDS, reviewToken, SETTINGS, stubStore, token, verify } from './fakes.js';

const files = {
  html: Buffer.from('<!doctype html><title>fake jastip</title>'),
  css: Buffer.from('body{}'),
  js: Buffer.from('console.log(1)'),
};
const assets = loadAssets(new URL('../../../../assets/ui/', import.meta.url), new URL('../../../../assets/brand/', import.meta.url), new URL('../../web/icons/', import.meta.url));

const PAGE_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; "
  + `connect-src 'self' ${SETTINGS.logtoEndpoint}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

let server;
let base;
let store;
let alerts = 0;
const logged = [];
const log = (event, fields) => logged.push({ event, ...fields });

async function start(options = {}) {
  store = options.store ?? stubStore();
  const jastip = createJastip({
    store, cities, errors: SQL_ERRORS, log,
    notify: async () => { alerts += 1; return true; },
  });
  const s = startServer({ settings: SETTINGS, verify, jastip, files, assets, log, ...options });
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

const WRITE_ROUTES = [['GET', '/api/me'], ['GET', '/api/cities?q=cork'], ['GET', '/api/market'], ['GET', '/api/market/1'], ['POST', '/api/market/1/contact'],
  ['POST', '/api/market/1/report'], ['GET', '/api/posts'], ['POST', '/api/posts'], ['GET', '/api/posts/1'], ['PUT', '/api/posts/1'], ['DELETE', '/api/posts/1'],
  ['POST', '/api/posts/1/submit'], ['POST', '/api/posts/1/withdraw'], ['POST', '/api/posts/1/left'], ['POST', '/api/posts/1/close']];
const REVIEW_ROUTES = [['GET', '/api/review'], ['GET', '/api/review/1'], ['POST', '/api/review/1/decide'], ['POST', '/api/review/1/takedown'],
  ['POST', '/api/review/1/handled'], ['POST', '/api/review/1/seen']];
const hasBody = (method) => method === 'POST' || method === 'PUT';

test('pages and files carry the strict headers, no cookies', async () => {
  for (const path of ['/', '/callback', '/jastip/1', '/saya', '/saya/42', '/buka', '/tinjauan', '/tinjauan/42', '/app.js', '/style.css', '/config.json',
    '/brand/ppi-8bit-sky-blue.svg', '/ui/ppi.css', '/ui/theme.js', '/ui/fonts/inter-400.woff2', '/icons/plane.svg', '/icons/luggage.svg', '/icons/trash-2.svg']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    const csp = res.headers.get('content-security-policy');
    assert.equal(csp, PAGE_CSP, path);
    assert.doesNotMatch(csp, /unsafe|data:|blob:|frame-src/);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.match(res.headers.get('permissions-policy'), /geolocation=\(\)/);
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
    platformUrl: SETTINGS.platformUrl,
  });
  const text = JSON.stringify(body);
  for (const secret of ['made-up', 'fake-token', 'webhooks', 'ppi_jastip']) assert.ok(!text.includes(secret), secret);
});

test('unknown paths 404, wrong methods 405 with Allow, http redirects', async () => {
  for (const path of ['/admin', '/server/index.js', '/web/main.js', '/web/rules.js', '/data/cities.tsv', '/node_modules/jose/package.json', '/APP.JS', '/app.js/',
    '/jastip', '/jastip/', '/jastip/0', '/jastip/abc', '/saya/', '/saya/01', '/buka/1', '/tinjauan/', '/icons/', '/icons/x.svg', '/icons/../server/index.js']) {
    assert.equal((await fetch(base + path)).status, 404, path);
  }
  for (const path of ['/api', '/api/', '/api/users', '/api/posts/1/', '/api/posts/1/decide', '/api/market/1/close', '/api/review/1/submit',
    `/api/posts/${'1'.repeat(21)}`, '/api/cities/1', '/api/market/']) {
    assert.equal((await api(path)).status, 404, path);
  }
  for (const [method, path, allow] of [['POST', '/', 'GET, HEAD'], ['PUT', '/app.js', 'GET, HEAD'], ['DELETE', '/api/me', 'GET, HEAD'],
    ['POST', '/api/market', 'GET, HEAD'], ['GET', '/api/market/1/contact', 'POST'], ['PUT', '/api/market/1', 'GET, HEAD'],
    ['GET', '/api/posts/1/submit', 'POST'], ['POST', '/api/posts/1', 'GET, HEAD, PUT, DELETE'], ['DELETE', '/api/posts', 'GET, HEAD, POST'],
    ['POST', '/api/review', 'GET, HEAD'], ['PUT', '/api/review/1', 'GET, HEAD'], ['GET', '/api/review/1/decide', 'POST']]) {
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
  const bad = [null, 'Basic abc', 'Bearer not-a-jwt', `Bearer ${await token('x', { client_id: 'artikelapp01' })}`];
  for (const [method, path] of [...WRITE_ROUTES, ...REVIEW_ROUTES]) {
    for (const bearer of bad) {
      const { res, status, body } = await api(path, { method, bearer, body: hasBody(method) ? {} : undefined });
      assert.equal(status, 401, `${method} ${path} ${bearer}`);
      assert.deepEqual(body, { error: 'unauthorized' });
      assert.equal(res.headers.get('www-authenticate'), 'Bearer');
    }
  }
  assert.equal(store.calls.length, 0, 'nothing reached the database');
});

test('the right token for each side: a member token cannot review, a review token cannot use the market', async () => {
  for (const [method, path] of REVIEW_ROUTES) {
    const body = hasBody(method) ? {} : undefined;
    // A member token, even with jastip:review in its scope, is for another audience.
    const { status } = await api(path, { method, bearer: `Bearer ${await token('fake-member-1', { scope: 'app:jastip jastip:review' })}`, body });
    assert.equal(status, 401, `${method} ${path}`);
    // A review token without the permission (any role but the board).
    const forbidden = await api(path, { method, bearer: `Bearer ${await reviewToken('fake-member-1', { scope: '' })}`, body });
    assert.deepEqual([forbidden.status, forbidden.body], [403, { error: 'forbidden' }], `${method} ${path}`);
  }
  for (const [method, path] of WRITE_ROUTES) {
    const body = hasBody(method) ? {} : undefined;
    const { status } = await api(path, { method, review: true, body });
    assert.equal(status, 401, `${method} ${path}`);
    const forbidden = await api(path, { method, bearer: `Bearer ${await token('x', { scope: 'app:pdf app:qr' })}`, body });
    assert.deepEqual([forbidden.status, forbidden.body], [403, { error: 'forbidden' }], `${method} ${path}`);
  }
  assert.equal(store.calls.length, 0);
});

test('a change from another site is refused before the token is read', async () => {
  for (const [path, review] of [['/api/posts', false], ['/api/market/1/contact', false], ['/api/review/1/decide', true]]) {
    const { status, body } = await api(path, { method: 'POST', review, body: {}, headers: { origin: 'http://evil.example.test' } });
    assert.deepEqual([status, body], [403, { error: 'wrong_origin' }]);
  }
  assert.equal(store.calls.length, 0);
});

test('bodies: JSON only, 16 KB at most, broken JSON', async () => {
  const auth = { authorization: `Bearer ${await token()}`, origin: SETTINGS.publicUrl };
  let res = await fetch(`${base}/api/posts`, { method: 'POST', headers: { ...auth, 'content-type': 'text/plain' }, body: '{}' });
  assert.deepEqual([res.status, await res.json()], [415, { error: 'json_only' }]);
  res = await fetch(`${base}/api/posts`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{"fields":' });
  assert.deepEqual([res.status, await res.json()], [400, { error: 'bad_request' }]);
  res = await fetch(`${base}/api/posts/1`, { method: 'PUT', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ rev: 1, x: 'a'.repeat(17 * 1024) }) });
  assert.equal(res.status, 413);
  assert.equal(res.headers.get('connection'), 'close');
});

test('a whole post through the API: draft, save, submit, market, contact, report, board decision', async () => {
  const [s, url] = await start();
  try {
    assert.deepEqual((await api('/api/me', { url })).body, { name: 'Anggota Contoh' });
    assert.equal((await api('/api/cities?q=dubl', { url })).body.cities[0].name, 'Dublin');
    assert.equal((await api(`/api/cities?q=${'a'.repeat(61)}`, { url })).status, 400);
    const made = await api('/api/posts', { url, method: 'POST', body: { fields: FIELDS } });
    assert.deepEqual([made.status, made.body], [201, { id: 7 }]);
    const wrong = await api('/api/posts', { url, method: 'POST', body: { fields: { ...FIELDS, whatsapp: '0870000001' } } });
    assert.deepEqual([wrong.status, wrong.body.error, Object.keys(wrong.body.fields)], [400, 'invalid', ['whatsapp']]);
    assert.deepEqual((await api('/api/posts/7', { url, method: 'PUT', body: { rev: 2, fields: FIELDS } })).body, { rev: 3 });
    assert.equal((await api('/api/posts/7', { url })).body.id, 7);
    assert.deepEqual((await api('/api/posts', { url })).body, { posts: [] });

    const before = alerts;
    const sent = await api('/api/posts/7/submit', { url, method: 'POST', body: { rev: 3, customs: true, consent: true } });
    assert.deepEqual([sent.status, sent.body], [200, { rev: 4 }]);
    assert.equal(alerts, before + 1);
    const ticks = await api('/api/posts/7/submit', { url, method: 'POST', body: { rev: 3, customs: true } });
    assert.deepEqual([ticks.status, ticks.body.error], [400, 'invalid']);
    assert.deepEqual((await api('/api/posts/7/withdraw', { url, method: 'POST' })).body, { rev: 4 });
    assert.deepEqual((await api('/api/posts/7/left', { url, method: 'POST', body: { leftKg: '2,5' } })).body, { rev: 3 });

    assert.deepEqual((await api('/api/market', { url })).body, { posts: [] });
    assert.equal((await api('/api/market/7', { url })).body.id, 7);
    assert.equal((await api('/api/market/7/contact', { url, method: 'POST' })).body.whatsapp, '+353870000001');
    assert.deepEqual((await api('/api/market/7/report', { url, method: 'POST', body: { reason: 'scam' } })).body, { ok: true });
    assert.equal(alerts, before + 2);

    assert.equal((await api('/api/review', { url, review: true })).status, 200);
    assert.equal((await api('/api/review/7', { url, review: true })).body.id, 7);
    assert.deepEqual((await api('/api/review/7/decide', { url, review: true, method: 'POST', body: { decision: 'approved' } })).body, { ok: true });
    assert.deepEqual((await api('/api/review/7/handled', { url, review: true, method: 'POST' })).body, { handled: 1 });
    assert.deepEqual((await api('/api/review/7/seen', { url, review: true, method: 'POST' })).body, { ok: true });
    assert.deepEqual((await api('/api/review/7/takedown', { url, review: true, method: 'POST', body: { reason: 'Barang terlarang menurut laporan.' } })).body, { ok: true });
    assert.deepEqual((await api('/api/posts/7/close', { url, method: 'POST' })).body, { ok: true });
    assert.equal((await api('/api/posts/7', { url, method: 'DELETE' })).status, 200);
    assert.equal((await api('/api/posts/abc', { url })).status, 404);
    // The account is the token's subject, never something from the body.
    assert.ok(store.calls.every((c) => typeof c[1] !== 'string' || c[1] === 'fake-member-1' || c[1] === 'fake-board-1'));
  } finally {
    await stop(s);
  }
});

test('database limits reach the page as error codes', async () => {
  const limited = stubStore({
    createPost: async () => { throw Object.assign(new Error('x'), { code: 'JA005' }); },
    reveal: async () => { throw Object.assign(new Error('x'), { code: 'JA007' }); },
    marketPost: async () => { throw Object.assign(new Error('x'), { code: 'JA001' }); },
  });
  const [s, url] = await start({ store: limited });
  try {
    assert.deepEqual(await api('/api/posts', { url, method: 'POST', body: { fields: FIELDS } }).then((r) => [r.status, r.body]), [429, { error: 'draft_limit' }]);
    assert.deepEqual(await api('/api/market/7/contact', { url, method: 'POST' }).then((r) => [r.status, r.body]), [429, { error: 'contact_limit' }]);
    assert.deepEqual(await api('/api/market/7', { url }).then((r) => [r.status, r.body]), [404, { error: 'not_found' }]);
  } finally {
    await stop(s);
  }
});

test('saving too fast: 429 with Retry-After', async () => {
  const [s, url] = await start();
  try {
    let last;
    for (let i = 0; i < 4; i += 1) last = await api('/api/posts/1', { url, method: 'PUT', body: { rev: 1, fields: FIELDS } });
    assert.deepEqual([last.status, last.body], [429, { error: 'too_fast' }]);
    assert.equal(last.res.headers.get('retry-after'), '3');
  } finally {
    await stop(s);
  }
});

test('logs carry codes and post numbers only: no token, account, route, name or contact', async () => {
  await api('/api/me', { bearer: `Bearer ${await token('fake-secret-id1', { scope: '' })}` });
  await api('/api/posts/1', { method: 'PUT', sub: 'fake-secret-id2', body: { rev: 1, fields: { ...FIELDS, email: 'rahasia@example', whatsapp: '' } } });
  await api('/api/market/1/contact', { method: 'POST', sub: 'fake-secret-id3' });
  const text = JSON.stringify(logged);
  assert.ok(logged.some((l) => l.event === 'token_rejected' && /app:jastip/.test(l.reason)));
  assert.ok(logged.some((l) => l.event === 'refused' && l.error === 'invalid' && l.fields.includes('email')));
  assert.ok(logged.some((l) => l.event === 'contact' && l.post === 1));
  for (const secret of ['fake-secret-id', 'fake-member', 'fake-board', 'eyJ', 'rahasia', 'Dublin', 'Jakarta', '+353', 'Anggota Contoh', 'webhooks']) {
    assert.ok(!text.includes(secret), secret);
  }
});

test('before JASTIP_APP_ID is set: the page works, the API says not_ready', async () => {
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
