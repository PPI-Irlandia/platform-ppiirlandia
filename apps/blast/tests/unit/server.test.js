// Routes, security headers, the token check on every API request and the
// email previews of Blast Mail's server. Made-up accounts and addresses only;
// a local signing key stands in for Logto, an in-memory store for the
// database and a fake mailer for Brevo.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { EMAIL_LOGO_FILE, loadAssets } from '../../server/assets.js';
import { AuthError, bearerToken, createVerifier, PERMISSION, waitForKeys } from '../../server/auth.js';
import { createBlasts } from '../../server/blasts.js';
import { createPreviews, PREVIEW_CSP, PREVIEW_ID } from '../../server/preview.js';
import { startServer } from '../../server/server.js';
import { SQL_ERRORS } from '../../server/store.js';
import { EMAIL, fakeMailer, fakeStore, SETTINGS, STOP_KEY, token, verify } from './fakes.js';

const files = {
  html: Buffer.from('<!doctype html><title>fake blast</title>'),
  css: Buffer.from('body{}'),
  js: Buffer.from('console.log(1)'),
};
const assets = loadAssets(new URL('../../../../assets/ui/', import.meta.url), new URL('../../../../assets/brand/', import.meta.url), new URL('../../web/icons/', import.meta.url));

const PAGE_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; frame-src 'self'; "
  + `connect-src 'self' ${SETTINGS.logtoEndpoint}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

let server;
let base;
let store;
let mailer;
const logged = [];

async function start(options = {}) {
  store = options.store ?? fakeStore();
  mailer = fakeMailer();
  const blasts = createBlasts({ store, mailer, stopKey: STOP_KEY, publicUrl: SETTINGS.publicUrl, errors: SQL_ERRORS, log: (event, fields) => logged.push({ event, ...fields }) });
  const s = startServer({ settings: SETTINGS, verify, blasts, previews: createPreviews(), files, assets, log: (event, fields) => logged.push({ event, ...fields }), ...options });
  await new Promise((resolve) => { s.listen(0, '127.0.0.1', resolve); });
  return [s, `http://127.0.0.1:${s.address().port}`];
}
const stop = (s) => new Promise((resolve) => { s.close(resolve); });

before(async () => { [server, base] = await start(); });
after(() => stop(server));

/** An API call as the page makes it. */
async function api(path, { method = 'GET', body, bearer, sub = 'fakeboard01', url = base, headers = {} } = {}) {
  const auth = bearer === undefined ? `Bearer ${await token(sub)}` : bearer;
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

test('bearerToken: only "Bearer <a JWT>"', () => {
  assert.equal(bearerToken('Bearer a.b.c'), 'a.b.c');
  for (const [header, kind] of [[undefined, 'missing'], ['', 'missing'], ['Basic a.b.c', 'invalid'], ['Bearer a.b', 'invalid'], ['Bearer  a.b.c', 'invalid'], ['bearer a.b.c', 'invalid'], [`Bearer ${'a'.repeat(9000)}.b.c`, 'invalid']]) {
    assert.throws(() => bearerToken(header), (error) => error instanceof AuthError && error.kind === kind, String(header).slice(0, 30));
  }
  assert.equal(PERMISSION, 'app:blast');
});

test('verify: the board and it token is accepted; everything else is refused', async () => {
  assert.equal((await verify(await token())).sub, 'fakeboard01');
  const kinds = async (t) => verify(t).then(() => 'ok', (error) => error.kind);
  const now = Math.floor(Date.now() / 1000);
  assert.equal(await kinds(await token('x', { client_id: 'pdfapp000001' })), 'invalid', 'another app');
  assert.equal(await kinds(await token('x', { exp: now - 60 })), 'invalid', 'expired');
  assert.equal(await kinds(await token('x', { aud: 'http://it.example.test/api' })), 'invalid', 'audience');
  assert.equal(await kinds(await token('x', { iss: 'http://evil.example.test/oidc' })), 'invalid', 'issuer');
  assert.equal(await kinds(await token('x', {}, { typ: 'JWT' })), 'invalid', 'an ID token');
  assert.equal(await kinds(await token('', {})), 'invalid', 'no subject');
  const [header, payload] = (await token()).split('.');
  const hs = `${Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'at+jwt', kid: 'k1' })).toString('base64url')}.${payload}.c2ln`;
  assert.equal(await kinds(hs), 'invalid', 'HS256');
  assert.equal(await kinds(`${Buffer.from(JSON.stringify({ alg: 'none', typ: 'at+jwt' })).toString('base64url')}.${payload}.`), 'invalid', 'none');
  assert.ok(header);
  for (const scope of ['', 'app:pdf', 'app:blastx', 'xapp:blast', 'app:it it:panel']) {
    assert.equal(await kinds(await token('x', { scope })), 'forbidden', scope);
  }
});

test('waitForKeys: tries again while Logto starts, fails at once on a real error', async () => {
  let calls = 0;
  const later = waitForKeys(async () => {
    calls += 1;
    if (calls < 3) throw new TypeError('fetch failed');
    return 'key';
  }, { waitMs: 1000, retryMs: 10 });
  assert.equal(await later({}, {}), 'key');
  assert.equal(calls, 3);
  let wrong = 0;
  const bad = waitForKeys(async () => { wrong += 1; throw new Error('no matching key'); }, { waitMs: 1000, retryMs: 10 });
  await assert.rejects(bad({}, {}), /no matching key/);
  assert.equal(wrong, 1);
});

test('previews: random 22-character names, gone after 5 minutes, at most 100', () => {
  let clock = 0;
  const previews = createPreviews({ now: () => clock, size: 3 });
  const id = previews.put('<p>Halo</p>');
  assert.match(id, PREVIEW_ID);
  assert.equal(previews.get(id).toString(), '<p>Halo</p>');
  assert.equal(previews.get('../../etc/passwd'), null);
  assert.equal(previews.get('A'.repeat(22)), null);
  clock = 5 * 60_000;
  assert.equal(previews.get(id), null);
  for (let i = 0; i < 5; i += 1) previews.put(`<p>${i}</p>`);
  assert.equal(previews.size, 3);
  assert.equal(createPreviews().size, 0);
});

test('pages and files carry the strict headers, no cookies', async () => {
  for (const path of ['/', '/callback', '/app.js', '/style.css', '/config.json', '/brand/ppi-8bit-sky-blue.svg', '/ui/ppi.css', '/ui/theme.js', '/ui/fonts/inter-400.woff2']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    const csp = res.headers.get('content-security-policy');
    assert.equal(csp, PAGE_CSP, path);
    assert.doesNotMatch(csp, /unsafe|blob:|data:/);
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

test('the email logo PNG may be loaded by mail apps (cross-origin), nothing else may', async () => {
  const res = await fetch(`${base}/email/ppi-logo.png`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(res.headers.get('cross-origin-resource-policy'), 'cross-origin');
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(assets.get('/email/ppi-logo.png').body));
  assert.equal((await fetch(`${base}/brand/${EMAIL_LOGO_FILE}`)).status, 404);
});

test('config.json has only public Logto settings', async () => {
  const body = await (await fetch(`${base}/config.json`)).json();
  assert.deepEqual(body, { endpoint: SETTINGS.logtoEndpoint, appId: SETTINGS.appId, resource: SETTINGS.resource, platformUrl: SETTINGS.platformUrl });
  assert.ok(!JSON.stringify(body).includes('fake-smtp-key'));
});

test('unknown paths 404, wrong methods 405 with Allow, http redirects', async () => {
  for (const path of ['/admin', '/server/index.js', '/web/main.js', '/node_modules/jose/package.json', '/APP.JS', '/app.js/', '/preview/', '/preview/..%2fapp.js',
    '/email/', '/email/ppi-logo.svg', '/brand/ppi-logo-main-email.png']) {
    assert.equal((await fetch(base + path)).status, 404, path);
  }
  for (const path of ['/api', '/api/', '/api/blasts/1/send', '/api/blasts/1/batch/x', '/api/users', '/api/blasts/1/', `/api/blasts/${'1'.repeat(21)}`]) {
    assert.equal((await api(path)).status, 404, path);
  }
  for (const [method, path, allow] of [['POST', '/', 'GET, HEAD'], ['PUT', '/app.js', 'GET, HEAD'], ['DELETE', '/api/me', 'GET, HEAD'], ['GET', '/api/test', 'POST'], ['GET', '/api/members', 'POST'],
    ['GET', '/api/blasts/1/batch', 'POST'], ['POST', '/api/blasts/1', 'GET, HEAD, PUT, DELETE'], ['DELETE', '/api/blasts', 'GET, HEAD, POST'], ['PATCH', '/api/stop', 'GET, HEAD, POST']]) {
    const res = await fetch(base + path, { method });
    assert.equal(res.status, 405, `${method} ${path}`);
    assert.equal(res.headers.get('allow'), allow, `${method} ${path}`);
  }
  const res = await fetch(`${base}/`, { headers: { 'x-forwarded-proto': 'http' }, redirect: 'manual' });
  assert.equal(res.status, 301);
  assert.equal(res.headers.get('location'), `${SETTINGS.publicUrl}/`);
  assert.equal((await fetch(`${base}/?${'x'.repeat(3000)}`)).status, 400);
});

test('every API route needs the token: 401 with WWW-Authenticate', async () => {
  const routes = [['GET', '/api/me'], ['GET', '/api/blasts'], ['POST', '/api/blasts'], ['GET', '/api/blasts/1'], ['PUT', '/api/blasts/1'], ['DELETE', '/api/blasts/1'],
    ['POST', '/api/blasts/1/confirm'], ['POST', '/api/blasts/1/batch'], ['POST', '/api/blasts/1/retry'], ['POST', '/api/blasts/1/skip'],
    ['POST', '/api/members'], ['POST', '/api/preview'], ['POST', '/api/test'], ['GET', '/api/stop'], ['POST', '/api/stop']];
  const bad = [null, 'Basic abc', 'Bearer not-a-jwt', `Bearer ${await token('x', { client_id: 'pdfapp000001' })}`];
  for (const [method, path] of routes) {
    for (const bearer of bad) {
      const { res, status, body } = await api(path, { method, bearer, body: method === 'GET' ? undefined : {} });
      assert.equal(status, 401, `${method} ${path} ${bearer}`);
      assert.deepEqual(body, { error: 'unauthorized' });
      assert.equal(res.headers.get('www-authenticate'), 'Bearer');
    }
  }
  assert.equal(store.calls.length, 0, 'nothing reached the store');
  assert.equal(mailer.sent.length, 0);
});

test('a member without app:blast (any other role) gets 403 on every route', async () => {
  for (const scope of ['', 'app:pdf app:qr app:tree app:shortlink', 'app:it']) {
    for (const [method, path] of [['GET', '/api/me'], ['POST', '/api/test'], ['POST', '/api/stop'], ['POST', '/api/blasts/1/batch']]) {
      const { status, body } = await api(path, { method, bearer: `Bearer ${await token('fakemember01', { scope })}`, body: method === 'GET' ? undefined : EMAIL });
      assert.equal(status, 403, `${scope} ${path}`);
      assert.deepEqual(body, { error: 'forbidden' });
    }
  }
  assert.equal(mailer.sent.length, 0);
});

test('a write from another site is refused before the token is read', async () => {
  const { status, body } = await api('/api/test', { method: 'POST', body: EMAIL, headers: { origin: 'http://evil.example.test' } });
  assert.deepEqual([status, body], [403, { error: 'wrong_origin' }]);
  assert.equal(mailer.sent.length, 0);
});

test('bodies: JSON only, size limits, broken JSON', async () => {
  const auth = { authorization: `Bearer ${await token()}`, origin: SETTINGS.publicUrl };
  let res = await fetch(`${base}/api/stop`, { method: 'POST', headers: { ...auth, 'content-type': 'text/plain' }, body: '{}' });
  assert.deepEqual([res.status, await res.json()], [415, { error: 'json_only' }]);
  res = await fetch(`${base}/api/stop`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{"address":' });
  assert.deepEqual([res.status, await res.json()], [400, { error: 'bad_request' }]);
  res = await fetch(`${base}/api/preview`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ x: 'a'.repeat(170 * 1024) }) });
  assert.equal(res.status, 413);
  assert.equal(res.headers.get('connection'), 'close');
  // A draft may be larger (2000 people with their names), up to 2 MB.
  const recipients = Array.from({ length: 2000 }, (_, i) => ({ address: `${'orang'.padEnd(60, 'x')}${i}@example.test`, name: '陈'.repeat(128) }));
  const big = await api('/api/blasts', { method: 'POST', body: { ...EMAIL, recipients } });
  assert.equal(big.status, 201);
  const huge = await api('/api/blasts', { method: 'POST', body: { ...EMAIL, recipients: [], x: 'a'.repeat(2100 * 1024) } });
  assert.equal(huge.status, 413);
});

test('a whole blast through the API: draft, preview, test, confirm, batches', async () => {
  const [s, url] = await start();
  try {
    const me = await api('/api/me', { url });
    assert.deepEqual(me.body, { name: 'Pengurus Contoh', hasEmail: true, quota: { day: '2026-12-26', used: 0, limit: 200 }, stopCount: 0 });
    const saved = await api('/api/blasts', { url, method: 'POST', body: { ...EMAIL, recipients: ['a@example.test', 'b@example.test'] } });
    assert.deepEqual([saved.status, saved.body], [201, { id: 1, version: 1, stopped: 0 }]);
    const preview = await api('/api/preview', { url, method: 'POST', body: EMAIL });
    assert.match(preview.body.url, /^\/preview\/[A-Za-z0-9_-]{22}$/);
    assert.match(preview.body.text, /Undangan Contoh/);
    const page = await fetch(url + preview.body.url);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('content-security-policy'), PREVIEW_CSP);
    assert.equal(page.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.match(await page.text(), /Halo semua, ini email contoh\./);
    assert.equal((await fetch(`${url}/preview/${'A'.repeat(22)}`)).status, 404);

    const sent = await api('/api/test', { url, method: 'POST', body: EMAIL });
    assert.deepEqual(sent.body, { sent: true, to: 'pengurus@example.test', quotaLeft: 199 });
    const noEmail = await api('/api/test', { url, method: 'POST', body: EMAIL, sub: 'fakeit00001' });
    assert.deepEqual([noEmail.status, noEmail.body], [409, { error: 'no_email' }]);

    const wrong = await api('/api/blasts/1/confirm', { url, method: 'POST', body: { version: 1, count: 3, agree: true } });
    assert.deepEqual([wrong.status, wrong.body], [409, { error: 'count_mismatch' }]);
    const confirmed = await api('/api/blasts/1/confirm', { url, method: 'POST', body: { version: 1, count: 2, agree: true } });
    assert.equal(confirmed.body.counts.waiting, 2);
    const batch = await api('/api/blasts/1/batch', { url, method: 'POST', sub: 'fakeit00001' });
    assert.deepEqual([batch.body.sent, batch.body.counts.finished, batch.body.quotaLeft], [2, true, 197]);
    const again = await api('/api/blasts/1/batch', { url, method: 'POST' });
    assert.deepEqual([again.status, again.body], [409, { error: 'wrong_state' }]);
    const list = await api('/api/blasts', { url });
    assert.equal(list.body.blasts.length, 1);
    assert.equal((await api('/api/blasts/99', { url })).status, 404);
    assert.equal((await api('/api/blasts/abc', { url })).status, 404);
    assert.deepEqual((await api('/api/stop', { url, method: 'POST', body: { action: 'add', address: 'c@example.test' } })).body, { listed: true, changed: true, count: 1 });
    assert.deepEqual((await api('/api/stop', { url })).body, { count: 1 });
  } finally {
    await stop(s);
  }
});

test('logs carry codes and counts only: no token, account, address or subject', async () => {
  await api('/api/me', { bearer: `Bearer ${await token('fakesecretid1', { scope: '' })}` });
  await api('/api/blasts', { method: 'POST', body: { ...EMAIL, subject: 'Rahasia Contoh', recipients: ['rahasia@example.test', 'nope'] } });
  const text = JSON.stringify(logged);
  assert.ok(logged.some((l) => l.event === 'token_rejected' && /app:blast/.test(l.reason)));
  assert.ok(logged.some((l) => l.event === 'refused' && l.error === 'bad_recipients'));
  for (const secret of ['fakesecretid1', 'fakeboard01', 'eyJ', 'example.test', 'Rahasia', 'Undangan', 'Pengurus']) assert.ok(!text.includes(secret), secret);
});

test('before BLAST_APP_ID is set: the page works, the API says not_ready', async () => {
  const [s, url] = await start({ verify: null, settings: { ...SETTINGS, appId: null } });
  try {
    assert.equal((await fetch(`${url}/`)).status, 200);
    assert.equal((await (await fetch(`${url}/config.json`)).json()).appId, null);
    const { res, status, body } = await api('/api/me', { url });
    assert.deepEqual([status, body], [503, { error: 'not_ready' }]);
    assert.equal(res.headers.get('www-authenticate'), null);
  } finally {
    await stop(s);
  }
});

test('Logto unreachable: 503 with Retry-After, not a denial of the member', async () => {
  const down = async () => { throw new TypeError('fetch failed'); };
  const [s, url] = await start({ verify: createVerifier(SETTINGS, waitForKeys(down, { waitMs: 50, retryMs: 10 })) });
  try {
    const { res, status, body } = await api('/api/me', { url });
    assert.deepEqual([status, body], [503, { error: 'sign_in_unavailable' }]);
    assert.equal(res.headers.get('retry-after'), '5');
  } finally {
    await stop(s);
  }
});

test('a database failure is a generic 500 with the SQLSTATE in the log only', async () => {
  const broken = fakeStore();
  broken.whoami = async () => { throw Object.assign(new Error('connection to db.example.test lost'), { code: '57P01' }); };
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
