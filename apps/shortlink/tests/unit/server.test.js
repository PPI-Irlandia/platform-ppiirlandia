// Routes, security headers, the token check and the link API of the link
// shortener's server. Made-up accounts and links only; a local signing key
// stands in for Logto and an in-memory store for the database.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';

import { FONT_FILES, ICON_FILES, LOADER_COLOURS, LOGO_CSP, LOGO_PATH, loadAssets } from '../../server/assets.js';
import { createVerifier, waitForKeys } from '../../server/auth.js';
import { createLinks } from '../../server/links.js';
import { startServer } from '../../server/server.js';
import { DAILY_LIMIT } from '../../server/store.js';
import { fakeStore, SETTINGS, token, verify } from './fakes.js';

const files = {
  html: Buffer.from('<!doctype html><title>fake shortlink</title>'),
  notFound: Buffer.from('<!doctype html><title>fake not found</title>'),
  css: Buffer.from('body{}'),
  js: Buffer.from('console.log(1)'),
  favicon: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
};

// The real design foundation files from assets/ui/ and the official logo
// from assets/brand/ (no member data in them).
const assets = loadAssets(new URL('../../../../assets/ui/', import.meta.url), new URL('../../../../assets/brand/', import.meta.url));

let server;
let base;
let store;
const logged = [];

async function start(options = {}) {
  const s = startServer({
    settings: SETTINGS,
    verify,
    store,
    links: createLinks({ store: options.store ?? store, ownHost: SETTINGS.publicHost, ...(options.random ? { random: options.random } : {}) }),
    files,
    assets,
    log: (event, fields) => logged.push({ event, ...fields }),
    ...options,
  });
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  return [s, `http://127.0.0.1:${s.address().port}`];
}

const close = (s) => new Promise((resolve) => s.close(resolve));

before(async () => {
  store = fakeStore();
  [server, base] = await start();
});

beforeEach(() => {
  store.rows.clear();
  logged.length = 0;
});

after(() => close(server));

const auth = async (sub = 'fakemember01', claims = {}) => ({ authorization: `Bearer ${await token(sub, claims)}` });
const post = async (body, headers = {}, sub = 'fakemember01') => fetch(`${base}/api/links`, {
  method: 'POST',
  headers: { ...(await auth(sub)), 'content-type': 'application/json', origin: SETTINGS.publicUrl, ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
const del = async (code, sub = 'fakemember01', headers = {}) => fetch(`${base}/api/links/${code}`, { method: 'DELETE', headers: { ...(await auth(sub)), ...headers } });

// --------------------------------------------------------------- redirects --

test('a short link redirects anyone (no sign-in) with 302 and counts one click', async () => {
  store.add('rapat', 'https://example.test/agenda?x=1', 'fakemember01');
  const res = await fetch(`${base}/rapat`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), 'https://example.test/agenda?x=1');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal(store.rows.get('rapat').clicks, 1);
  // Any case in the address; HEAD answers without a click.
  assert.equal((await fetch(`${base}/RAPAT`, { redirect: 'manual' })).status, 302);
  const head = await fetch(`${base}/rapat`, { method: 'HEAD', redirect: 'manual' });
  assert.equal(head.status, 302);
  assert.equal(store.rows.get('rapat').clicks, 2);
});

test('unknown, deleted and disabled codes get the 404 page', async () => {
  store.add('aktif1', 'https://example.test/', 'fakemember01');
  store.add('mati01', 'https://example.test/', 'fakemember01', { disabledAt: Date.now() });
  await store.remove('fakemember01', 'aktif1');
  for (const path of ['/aktif1', '/mati01', '/tidakada', '/admin', '/a/b', '/ab', '/x.php']) {
    const res = await fetch(base + path, { redirect: 'manual' });
    assert.equal(res.status, 404, path);
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(await res.text(), files.notFound.toString());
  }
  assert.equal(store.rows.get('mati01').clicks, 0);
});

test('a visit logs nothing: no code, target or address', async () => {
  store.add('rahasia', 'https://example.test/secret-target', 'fakemember01');
  await fetch(`${base}/rahasia`, { redirect: 'manual', headers: { 'x-forwarded-for': '203.0.113.7' } });
  await fetch(`${base}/tidakada`, { redirect: 'manual' });
  assert.deepEqual(logged, []);
});

test('a stored target that is not http(s) is never followed', async () => {
  store.add('aneh01', 'javascript:alert(1)', 'fakemember01');
  assert.equal((await fetch(`${base}/aneh01`, { redirect: 'manual' })).status, 404);
});

// ------------------------------------------------------- pages and headers --

test('pages and files carry the strict headers, no cookies', async () => {
  for (const path of ['/', '/callback', '/app.js', '/style.css', '/config.json', '/brand/ppi-8bit-sky-blue.svg']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'self'(;|$)/);
    assert.match(csp, /form-action 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.ok(csp.includes(`connect-src 'self' ${SETTINGS.logtoEndpoint};`));
    assert.doesNotMatch(csp, /unsafe|blob:|data:/);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('set-cookie'), null);
  }
});

test('design foundation: styles, theme script, fonts and icons from fixed lists', async () => {
  const expect = [
    ['/ui/ppi.css', 'text/css; charset=utf-8', 'no-cache'],
    ['/ui/theme.js', 'text/javascript; charset=utf-8', 'no-cache'],
    ...FONT_FILES.map((name) => [`/ui/fonts/${name}.woff2`, 'font/woff2', 'public, max-age=3600']),
    ...ICON_FILES.map((name) => [`/ui/icons/${name}.svg`, 'image/svg+xml', 'public, max-age=3600']),
  ];
  for (const [path, type, cache] of expect) {
    const res = await fetch(`${base}${path}`);
    const body = Buffer.from(await res.arrayBuffer());
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('content-type'), type, path);
    assert.equal(res.headers.get('cache-control'), cache, path);
    assert.ok(body.equals(assets.get(path).body), path);
    assert.match(res.headers.get('content-security-policy'), /font-src 'self'/, path);
    assert.equal(res.headers.get('set-cookie'), null, path);
  }
});

test('the 10 loading logos are served as they are in assets/brand', async () => {
  assert.deepEqual(LOADER_COLOURS, ['coral', 'tangerine', 'sunshine', 'lime', 'mint', 'teal', 'indigo', 'violet', 'magenta', 'pink']);
  for (const colour of LOADER_COLOURS) {
    const path = `/brand/ppi-8bit-${colour}.svg`;
    const res = await fetch(`${base}${path}`);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('content-type'), 'image/svg+xml', path);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=3600', path);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', path);
    assert.equal(await res.text(), readFileSync(new URL(`../../../../assets/brand/ppi-8bit-${colour}.svg`, import.meta.url), 'utf8'), path);
  }
});

test('the official logo has its own policy: inline styles only, nothing else', async () => {
  const res = await fetch(`${base}${LOGO_PATH}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/svg+xml');
  assert.equal(res.headers.get('cache-control'), 'public, max-age=3600');
  assert.equal(res.headers.get('content-security-policy'), LOGO_CSP);
  assert.equal(LOGO_CSP, "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await res.text(), assets.get(LOGO_PATH).body.toString());
  const head = await fetch(`${base}${LOGO_PATH}`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('pages, the 404 page and redirects allow fonts from this site only', async () => {
  store.add('rapat', 'https://example.test/', 'fakemember01');
  for (const path of ['/', '/callback', '/tidakada', '/rapat']) {
    const csp = (await fetch(base + path, { redirect: 'manual' })).headers.get('content-security-policy');
    assert.match(csp, /font-src 'self'(;|$)/, path);
    assert.doesNotMatch(csp, /https:\/\/fonts|data:/, path);
  }
});

test('only the listed design files: anything else under /ui or /brand is the 404 page, never a file', async () => {
  for (const path of [
    '/ui/', '/ui', '/ui/README.md', '/ui/fonts/SHA256SUMS', '/ui/fonts/OFL-inter.txt', '/ui/fonts/inter-500.woff2',
    '/ui/fonts/..%2fppi.css', '/ui/fonts%2finter-400.woff2', '/ui/%2e%2e/ppi.css', '/ui/icons/nope.svg', '/ui/icons/LICENSE-lucide.txt',
    '/ui/PPI.CSS', '/ui/ppi.css/', '/assets/ui/ppi.css', '/brand/ppi-logo-main.svg/', '/ui/ppi-logo-main.svg', '/brand/ppi-8bit-transparent.svg', '/brand/ppi-8bit-red.svg', '/brand/ppi-8bit-coral.svg/',
    '/brand/../server/index.js', '/web/style.css', '/web/index.html',
  ]) {
    const res = await fetch(base + path, { redirect: 'manual' });
    assert.equal(res.status, 404, path);
    assert.equal(await res.text(), files.notFound.toString(), path);
  }
  for (const method of ['POST', 'PUT', 'DELETE']) {
    assert.equal((await fetch(`${base}/ui/ppi.css`, { method })).status, 405, method);
  }
});

test('config.json has only public Logto settings', async () => {
  const body = await (await fetch(`${base}/config.json`)).json();
  assert.deepEqual(body, { endpoint: SETTINGS.logtoEndpoint, appId: SETTINGS.appId, resource: SETTINGS.resource, platformUrl: SETTINGS.platformUrl });
});

test('wrong methods 405, http redirects to https, long URLs 400', async () => {
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const res = await fetch(`${base}/`, { method });
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get('allow'), 'GET, HEAD');
  }
  const put = await fetch(`${base}/api/links`, { method: 'PUT', headers: await auth() });
  assert.equal(put.status, 405);
  assert.equal(put.headers.get('allow'), 'GET, HEAD, POST');
  assert.equal((await fetch(`${base}/api/links/abc`, { method: 'GET' })).headers.get('allow'), 'DELETE');
  assert.equal((await fetch(`${base}/api/other`)).status, 404);
  const res = await fetch(`${base}/abc`, { headers: { 'x-forwarded-proto': 'http' }, redirect: 'manual' });
  assert.equal(res.status, 301);
  assert.equal(res.headers.get('location'), `${SETTINGS.publicUrl}/`);
  assert.equal((await fetch(`${base}/?${'x'.repeat(3000)}`)).status, 400);
});

// ------------------------------------------------------------------ auth ---

test('no token or a bad one: 401 with WWW-Authenticate, on every API route', async () => {
  const bad = [
    undefined,
    'Basic abc',
    'Bearer not-a-jwt',
    `Bearer ${await token('fakemember01', { client_id: 'platformapp01' })}`, // the dashboard's token
    `Bearer ${await token('fakemember01', { exp: Math.floor(Date.now() / 1000) - 60 })}`,
    `Bearer ${await token('fakemember01', { aud: 'http://it.example.test/api' })}`,
    `Bearer ${await token('fakemember01', { iss: 'http://evil.example.test/oidc' })}`,
    `Bearer ${await token('fakemember01', {}, { typ: 'JWT' })}`,
    `Bearer ${'a'.repeat(9000)}.b.c`,
  ];
  for (const header of bad) {
    const headers = header === undefined ? {} : { authorization: header };
    for (const [method, path] of [['GET', '/api/links'], ['POST', '/api/links'], ['DELETE', '/api/links/abcdef']]) {
      const res = await fetch(base + path, { method, headers: { ...headers, 'content-type': 'application/json' }, body: method === 'POST' ? '{"target":"https://example.test/"}' : undefined });
      assert.equal(res.status, 401, `${method} ${String(header).slice(0, 50)}`);
      assert.equal(res.headers.get('www-authenticate'), 'Bearer');
    }
  }
  assert.equal(store.rows.size, 0);
});

test('a signed-in account without app:shortlink (waiting for verification) gets 403', async () => {
  for (const scope of ['', 'app:qr', 'app:shortlinkx', 'app:it it:panel']) {
    const res = await fetch(`${base}/api/links`, { headers: await auth('fakenewbie01', { scope }) });
    assert.equal(res.status, 403, scope);
  }
});

test('before SHORTLINK_APP_ID is set: the API says not ready, redirects still work', async () => {
  const [s, url] = await start({ verify: null, settings: { ...SETTINGS, appId: null } });
  try {
    store.add('rapat', 'https://example.test/', 'fakemember01');
    assert.equal((await fetch(`${url}/rapat`, { redirect: 'manual' })).status, 302);
    const res = await fetch(`${url}/api/links`, { headers: await auth() });
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: 'not_ready' });
    assert.equal((await (await fetch(`${url}/config.json`)).json()).appId, null);
  } finally {
    await close(s);
  }
});

test('Logto unreachable: 503 with Retry-After, not a denial of the member', async () => {
  const down = async () => { throw new TypeError('fetch failed'); };
  const [s, url] = await start({ verify: createVerifier(SETTINGS, waitForKeys(down, { waitMs: 50, retryMs: 10 })) });
  try {
    const res = await fetch(`${url}/api/links`, { headers: await auth() });
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('retry-after'), '5');
  } finally {
    await close(s);
  }
});

// ---------------------------------------------------------------- the API --

test('create with a random code, then list: only the account\'s own links', async () => {
  const res = await post({ target: ' https://Example.TEST/form ' });
  assert.equal(res.status, 201);
  const { link } = await res.json();
  assert.match(link.code, /^[a-z0-9]{6}$/);
  assert.equal(link.target, 'https://example.test/form');
  assert.equal(link.clicks, 0);
  assert.equal(link.disabled, false);
  assert.equal(store.rows.get(link.code).creatorId, 'fakemember01');
  store.add('orang-lain', 'https://example.test/other', 'fakeother001');
  store.add('mati01', 'https://example.test/off', 'fakemember01', { disabledAt: Date.now() });
  const list = await (await fetch(`${base}/api/links`, { headers: await auth() })).json();
  assert.deepEqual(list.links.map((l) => l.code).sort(), [link.code, 'mati01'].sort());
  assert.equal(list.links.find((l) => l.code === 'mati01').disabled, true);
  assert.ok(!JSON.stringify(list).includes('fakeother001'));
  assert.ok(!JSON.stringify(list).includes('creator'));
});

test('create with a custom code; taken (also a deleted code) is 409, first come first served', async () => {
  assert.equal((await post({ target: 'https://example.test/a', code: 'rapat-2027' })).status, 201);
  const again = await post({ target: 'https://example.test/b', code: 'rapat-2027' }, {}, 'fakeother001');
  assert.equal(again.status, 409);
  assert.deepEqual(await again.json(), { error: 'taken' });
  assert.equal(store.rows.get('rapat-2027').target, 'https://example.test/a');
  assert.equal((await del('rapat-2027')).status, 204);
  assert.equal((await post({ target: 'https://example.test/c', code: 'rapat-2027' })).status, 409);
});

test('invalid links and codes: 400 with the reason, nothing stored', async () => {
  for (const [body, error] of [
    [{ target: 'javascript:alert(1)' }, { error: 'invalid_link', reason: 'scheme' }],
    [{ target: 'https://user:pw@example.test/' }, { error: 'invalid_link', reason: 'credentials' }],
    [{ target: 'https://s.example.test/abc' }, { error: 'invalid_link', reason: 'ownDomain' }],
    [{ target: `https://example.test/${'a'.repeat(500)}` }, { error: 'invalid_link', reason: 'tooLong' }],
    [{ target: '' }, { error: 'invalid_link', reason: 'empty' }],
    [{}, { error: 'invalid_link', reason: 'empty' }],
    [{ target: 'https://example.test/', code: 'AB' }, { error: 'invalid_code' }],
    [{ target: 'https://example.test/', code: 'Rapat' }, { error: 'invalid_code' }],
    [{ target: 'https://example.test/', code: '-abc' }, { error: 'invalid_code' }],
    [{ target: 'https://example.test/', code: 123 }, { error: 'invalid_code' }],
    [{ target: 'https://example.test/', code: 'admin' }, { error: 'reserved' }],
    [{ target: 'https://example.test/', extra: 1 }, { error: 'bad_request' }],
    [['https://example.test/'], { error: 'bad_request' }],
    ['not json', { error: 'bad_request' }],
    ['null', { error: 'bad_request' }],
  ]) {
    const res = await post(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.deepEqual(await res.json(), error, JSON.stringify(body));
  }
  assert.equal(store.rows.size, 0);
});

test('POST needs JSON from this site, at most 16 KB', async () => {
  assert.equal((await post({ target: 'https://example.test/' }, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await post({ target: 'https://example.test/' }, { origin: 'https://evil.example.test' })).status, 403);
  assert.equal((await del('abcdef', 'fakemember01', { origin: 'https://evil.example.test' })).status, 403);
  assert.equal((await post({ target: `https://example.test/${'a'.repeat(17_000)}` })).status, 413);
  assert.equal(store.rows.size, 0);
});

test(`at most ${DAILY_LIMIT} new links per account in 24 hours (429), others unaffected`, async () => {
  for (let i = 0; i < DAILY_LIMIT; i += 1) store.add(`kode-${i}`, 'https://example.test/', 'fakemember01');
  store.add('kemarin', 'https://example.test/', 'fakemember01', { createdAt: Date.now() - 25 * 3_600_000 });
  const res = await post({ target: 'https://example.test/' });
  assert.equal(res.status, 429);
  assert.deepEqual(await res.json(), { error: 'limit' });
  assert.equal((await post({ target: 'https://example.test/', code: 'kode-lain' })).status, 429);
  assert.equal((await post({ target: 'https://example.test/' }, {}, 'fakeother001')).status, 201);
});

test('random codes: a taken or reserved one is skipped; five failures is 503', async () => {
  store.add('aaaaaa', 'https://example.test/', 'fakeother001');
  const picks = ['aaaaaa', 'admin', 'bbbbbb'];
  const [s, url] = await start({ random: () => picks.shift() });
  try {
    const res = await fetch(`${url}/api/links`, { method: 'POST', headers: { ...(await auth()), 'content-type': 'application/json' }, body: '{"target":"https://example.test/"}' });
    assert.equal(res.status, 201);
    assert.equal((await res.json()).link.code, 'bbbbbb');
  } finally {
    await close(s);
  }
  const [s2, url2] = await start({ random: () => 'aaaaaa' });
  try {
    const res = await fetch(`${url2}/api/links`, { method: 'POST', headers: { ...(await auth()), 'content-type': 'application/json' }, body: '{"target":"https://example.test/"}' });
    assert.equal(res.status, 503);
  } finally {
    await close(s2);
  }
});

test('delete: only one\'s own live link; the code stays taken; others 404', async () => {
  store.add('punyaku', 'https://example.test/mine', 'fakemember01');
  store.add('punyamu', 'https://example.test/yours', 'fakeother001');
  assert.equal((await del('punyamu')).status, 404);
  assert.equal(store.rows.get('punyamu').target, 'https://example.test/yours');
  assert.equal((await del('tidakada')).status, 404);
  assert.equal((await del('BAD%2Fcode')).status, 404);
  const res = await del('punyaku');
  assert.equal(res.status, 204);
  assert.deepEqual(store.rows.get('punyaku'), { code: 'punyaku', target: null, creatorId: null, createdAt: null, clicks: null, disabledAt: null });
  assert.equal((await del('punyaku')).status, 404);
  assert.equal((await fetch(`${base}/punyaku`, { redirect: 'manual' })).status, 404);
});

test('logs carry event names and reasons only: never a token, account, code or link', async () => {
  await post({ target: 'https://example.test/secret-target', code: 'kode-rahasia' }, {}, 'fakesecretid1');
  await post({ target: 'https://example.test/secret-target', code: 'kode-rahasia' }, {}, 'fakesecretid1');
  await del('kode-rahasia', 'fakesecretid1');
  await fetch(`${base}/api/links`, { headers: await auth('fakesecretid1', { scope: '' }) });
  const text = JSON.stringify(logged);
  assert.deepEqual(logged.map((l) => l.event), ['link_created', 'link_refused', 'link_deleted', 'token_rejected']);
  for (const value of ['fakesecretid1', 'kode-rahasia', 'secret-target', 'eyJ']) assert.ok(!text.includes(value), value);
});

test('an unexpected error is a generic 500 without details; a database code is logged alone', async () => {
  const broken = { ...fakeStore(), follow: async () => { throw Object.assign(new Error('password=made-up detail'), { code: '57P01' }); } };
  const [s, url] = await start({ store: broken });
  try {
    const res = await fetch(`${url}/abcdef`, { redirect: 'manual' });
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: 'server_error' });
  } finally {
    await close(s);
  }
  assert.deepEqual(logged.at(-1), { event: 'server_error', sqlstate: '57P01' });
  assert.ok(!JSON.stringify(logged).includes('made-up detail'));
});
