// Routes, security headers, the token check, the public pages and the page
// API of the tree app's server. Made-up accounts, names and links only; a
// local signing key stands in for Logto and an in-memory store for the
// database.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';

import { FONT_FILES, ICON_FILES, loadAssets } from '../../server/assets.js';
import { createVerifier, waitForKeys } from '../../server/auth.js';
import { createPages } from '../../server/pages.js';
import { createCache, startServer } from '../../server/server.js';
import { LOGOS } from '../../web/rules.js';
import { fakeStore, SETTINGS, token, verify } from './fakes.js';

// The real design foundation files from the repo (assets/ui, assets/brand).
const assets = loadAssets(new URL('../../../../assets/ui/', import.meta.url), new URL('../../../../assets/brand/', import.meta.url));
const PRODUCTION_HOME = '<a class="ppi-home" href="https://platform.ppiirlandia.com/">';
const files = {
  html: Buffer.from('<!doctype html><title>fake tree editor</title>'),
  notFound: Buffer.from(`<!doctype html><title>fake not found</title>${PRODUCTION_HOME}`),
  css: Buffer.from('body{}'),
  pageCss: Buffer.from('main{}'),
  js: Buffer.from('console.log(1)'),
  logos: Object.fromEntries(['sky-blue', ...LOGOS].map((c) => [c, Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><title>${c}</title></svg>`)])),
};

let server;
let base;
let store;
let cache;
const logged = [];

async function start(options = {}) {
  const s = options.store ?? store;
  const c = options.cache ?? cache;
  const srv = startServer({
    settings: SETTINGS,
    verify,
    store: s,
    cache: c,
    pages: createPages({ store: s, ownHost: SETTINGS.publicHost, changed: (names) => c.forget(names) }),
    files,
    assets,
    log: (event, fields) => logged.push({ event, ...fields }),
    ...options,
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  return [srv, `http://127.0.0.1:${srv.address().port}`];
}

const close = (s) => new Promise((resolve) => s.close(resolve));

before(async () => {
  store = fakeStore();
  cache = createCache();
  [server, base] = await start();
});

beforeEach(() => {
  store.clear();
  cache.clear();
  logged.length = 0;
});

after(() => close(server));

const auth = async (sub = 'fakemember01', claims = {}) => ({ authorization: `Bearer ${await token(sub, claims)}` });
const send = async (method, path, body, { sub = 'fakemember01', headers = {} } = {}) => fetch(base + path, {
  method,
  headers: { ...(await auth(sub)), 'content-type': 'application/json', origin: SETTINGS.publicUrl, ...headers },
  body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
});
const PAGE = Object.freeze({
  displayName: 'Contoh Anggota',
  bio: 'Mahasiswa contoh.\nDublin.',
  logo: 'teal',
  links: [{ title: 'Situs contoh', url: 'https://example.test/a' }, { title: 'Blog', url: 'https://Example.TEST/blog' }],
});
const put = (name, body = PAGE, options = {}) => send('PUT', `/api/pages/${name}`, body, options);

// ------------------------------------------------------------ public pages --

test('a page shows to anyone (no sign-in), built on the server, without scripts', async () => {
  const page = store.addPage('budi-contoh', 'fakemember01', {
    displayName: 'Budi <Contoh>', bio: 'Baris satu\nbaris "dua"', logo: 'mint', links: [{ title: 'Tugas & <b>', url: 'https://example.test/t' }],
  });
  const res = await fetch(`${base}/budi-contoh`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(res.headers.get('cache-control'), 'no-cache');
  assert.equal(res.headers.get('set-cookie'), null);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /font-src 'self'(;|$)/);
  assert.doesNotMatch(csp, /script-src|connect-src|unsafe/);
  const html = await res.text();
  // The design foundation, following the device theme; the official logo
  // links to PLATFORM_URL.
  assert.ok(html.includes('<html lang="id" data-theme="auto">'));
  assert.ok(html.includes('<link rel="stylesheet" href="/ui/ppi.css">'));
  assert.ok(html.includes(`<a class="ppi-home" href="${SETTINGS.platformUrl}/"><img src="/brand/ppi-logo-main.svg" alt="PPI Irlandia"`));
  assert.ok(html.includes('<h1>Budi &lt;Contoh&gt;</h1>'));
  assert.ok(html.includes('Baris satu<br>baris &quot;dua&quot;'));
  assert.ok(html.includes(`<a href="/go/${page.links[0].id}" rel="nofollow noopener noreferrer">Tugas &amp; &lt;b&gt;</a>`));
  assert.ok(html.includes('/brand/ppi-8bit-mint.svg'));
  assert.ok(!html.includes('https://example.test/t'), 'the link itself is not on the page, only /go/<id>');
  assert.doesNotMatch(html, /<script/i);
  // Any case in the address.
  assert.equal((await fetch(`${base}/BUDI-Contoh`)).status, 200);
});

test('a link forwards with 302 and counts one click; HEAD does not count', async () => {
  const page = store.addPage('budi-contoh', 'fakemember01', { links: [{ title: 'A', url: 'https://example.test/agenda?x=1' }] });
  const id = page.links[0].id;
  const res = await fetch(`${base}/go/${id}`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), 'https://example.test/agenda?x=1');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(page.links[0].clicks, 1);
  assert.equal((await fetch(`${base}/go/${id}`, { method: 'HEAD', redirect: 'manual' })).status, 302);
  assert.equal(page.links[0].clicks, 1);
  for (const path of ['/go/999999', '/go/0', '/go/abc', '/go/12345678901234567']) {
    assert.equal((await fetch(base + path, { redirect: 'manual' })).status, 404, path);
  }
});

test('unknown, hidden and system names get the 404 page, with no scripts allowed', async () => {
  store.addPage('disembunyikan', 'fakemember01', { hiddenAt: new Date(), hiddenReason: 'contoh', links: [{ title: 'A', url: 'https://example.test/' }] });
  const hiddenLink = store.pages.get('disembunyikan').links[0].id;
  for (const path of ['/disembunyikan', '/tidakada', '/admin', '/api-x/y', '/ab', '/x.php', '/a/b', `/go/${hiddenLink}`]) {
    const res = await fetch(base + path, { redirect: 'manual' });
    assert.equal(res.status, 404, path);
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.doesNotMatch(res.headers.get('content-security-policy'), /script-src/);
    assert.match(res.headers.get('content-security-policy'), /font-src 'self'(;|$)/);
    // The footer logo points at PLATFORM_URL, not the production platform.
    assert.equal(await res.text(), `<!doctype html><title>fake not found</title><a class="ppi-home" href="${SETTINGS.platformUrl}/">`);
  }
  assert.equal(store.pages.get('disembunyikan').links[0].clicks, 0);
});

test('an old handle in its 90 days forwards to the current handle (302)', async () => {
  store.addPage('nama-lama', 'fakemember01');
  await store.changeHandle('fakemember01', 'nama-baru');
  const res = await fetch(`${base}/nama-lama`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/nama-baru');
});

test('a visit logs nothing: no name, link or address', async () => {
  const page = store.addPage('rahasia', 'fakemember01', { links: [{ title: 'A', url: 'https://example.test/secret-target' }] });
  await fetch(`${base}/rahasia`, { headers: { 'x-forwarded-for': '203.0.113.7' } });
  await fetch(`${base}/go/${page.links[0].id}`, { redirect: 'manual' });
  await fetch(`${base}/tidakada`);
  assert.deepEqual(logged, []);
});

test('a stored link that is not http(s) is never followed', async () => {
  const page = store.addPage('aneh-contoh', 'fakemember01', { links: [{ title: 'A', url: 'javascript:alert(1)' }] });
  assert.equal((await fetch(`${base}/go/${page.links[0].id}`, { redirect: 'manual' })).status, 404);
});

test('pages are kept for a minute; a save through the API shows at once', async () => {
  store.addPage('budi-contoh', 'fakemember01', { displayName: 'Lama' });
  assert.ok((await (await fetch(`${base}/budi-contoh`)).text()).includes('Lama'));
  // Changed behind the app's back (IT panel): still the kept copy.
  store.pages.get('budi-contoh').displayName = 'Diubah IT';
  assert.ok((await (await fetch(`${base}/budi-contoh`)).text()).includes('Lama'));
  assert.equal((await put('budi-contoh', { ...PAGE, displayName: 'Baru' })).status, 200);
  assert.ok((await (await fetch(`${base}/budi-contoh`)).text()).includes('Baru'));
});

test('the cache drops the oldest entry and expires after its time', () => {
  let t = 0;
  const c = createCache({ now: () => t, ms: 1000, size: 2 });
  c.set('a', 1);
  c.set('b', 2);
  c.set('c', 3);
  assert.equal(c.get('a'), undefined);
  assert.equal(c.get('b'), 2);
  t = 1000;
  assert.equal(c.get('c'), undefined);
  c.set('d', null);
  assert.equal(c.get('d'), null);
  c.forget(['d']);
  assert.equal(c.get('d'), undefined);
});

// ------------------------------------------------------- editor and headers --

test('the editor and its files carry the strict headers, no cookies', async () => {
  for (const path of ['/', '/callback', '/app.js', '/style.css', '/page.css', '/config.json', '/brand/ppi-8bit-sky-blue.svg', '/brand/ppi-8bit-coral.svg', '/ui/ppi.css', '/ui/theme.js', '/ui/fonts/inter-400.woff2', '/ui/icons/sun.svg']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'self'(;|$)/);
    assert.match(csp, /font-src 'self'(;|$)/);
    assert.match(csp, /form-action 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.ok(csp.includes(`connect-src 'self' ${SETTINGS.logtoEndpoint};`));
    assert.doesNotMatch(csp, /unsafe|blob:|data:/);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('set-cookie'), null);
  }
  assert.equal((await fetch(`${base}/brand/ppi-8bit-transparent.svg`)).status, 404);
});

test('the design foundation and the official logo: fixed URLs, right types, nothing else', async () => {
  const expect = [
    ['/ui/ppi.css', 'text/css; charset=utf-8', 'no-cache'],
    ['/ui/theme.js', 'text/javascript; charset=utf-8', 'no-cache'],
    ...FONT_FILES.map((f) => [`/ui/fonts/${f}.woff2`, 'font/woff2', 'public, max-age=3600']),
    ...ICON_FILES.map((i) => [`/ui/icons/${i}.svg`, 'image/svg+xml', 'public, max-age=3600']),
  ];
  for (const [path, type, cacheControl] of expect) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('content-type'), type, path);
    assert.equal(res.headers.get('cache-control'), cacheControl, path);
    assert.equal((await res.arrayBuffer()).byteLength, assets.get(path).body.length, path);
  }
  const logo = await fetch(`${base}/brand/ppi-logo-main.svg`);
  assert.equal(logo.status, 200);
  assert.equal(logo.headers.get('content-type'), 'image/svg+xml');
  // Its own CSP: the board's file styles itself inline and runs nothing.
  assert.equal(logo.headers.get('content-security-policy'), "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  assert.equal(logo.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await fetch(`${base}/brand/ppi-logo-main.svg`, { method: 'HEAD' })).status, 200);
  // Only the listed files: never a path made from the request (SEC-04).
  for (const path of ['/ui/README.md', '/ui/fonts/SHA256SUMS', '/ui/fonts/OFL-inter.txt', '/ui/icons/LICENSE-lucide.txt', '/ui/../server/index.js', '/ui/%2e%2e/server/index.js', '/assets/ui/ppi.css', '/ui/fonts/inter-400.woff', '/brand/ppi-logo-main.png', '/ui/']) {
    assert.equal((await fetch(base + path, { redirect: 'manual' })).status, 404, path);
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
  const me = await fetch(`${base}/api/me`, { method: 'POST', headers: await auth() });
  assert.equal(me.status, 405);
  assert.equal(me.headers.get('allow'), 'GET, HEAD');
  assert.equal((await fetch(`${base}/api/pages/abc`, { method: 'GET' })).headers.get('allow'), 'PUT, DELETE');
  assert.equal((await fetch(`${base}/api/handle`, { method: 'GET' })).headers.get('allow'), 'POST');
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
  ];
  for (const header of bad) {
    const headers = header === undefined ? {} : { authorization: header };
    for (const [method, path] of [['GET', '/api/me'], ['GET', '/api/export'], ['PUT', '/api/pages/budi-contoh'], ['DELETE', '/api/pages/budi-contoh'], ['POST', '/api/handle']]) {
      const res = await fetch(base + path, { method, headers: { ...headers, 'content-type': 'application/json' }, body: ['PUT', 'POST'].includes(method) ? JSON.stringify(PAGE) : undefined });
      assert.equal(res.status, 401, `${method} ${path} ${String(header).slice(0, 50)}`);
      assert.equal(res.headers.get('www-authenticate'), 'Bearer');
    }
  }
  assert.equal(store.pages.size, 0);
});

test('a signed-in account without app:tree (waiting for verification) gets 403', async () => {
  for (const scope of ['', 'app:qr', 'app:treex', 'app:shortlink it:panel']) {
    const res = await fetch(`${base}/api/me`, { headers: await auth('fakenewbie01', { scope }) });
    assert.equal(res.status, 403, scope);
  }
});

test('before TREE_APP_ID is set: the API says not ready, public pages still work', async () => {
  const [s, url] = await start({ verify: null, settings: { ...SETTINGS, appId: null } });
  try {
    store.addPage('budi-contoh', 'fakemember01');
    assert.equal((await fetch(`${url}/budi-contoh`)).status, 200);
    const res = await fetch(`${url}/api/me`, { headers: await auth() });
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
    const res = await fetch(`${url}/api/me`, { headers: await auth() });
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('retry-after'), '5');
  } finally {
    await close(s);
  }
});

// ---------------------------------------------------------- personal page --

test('a new account has no page; the first save needs the consent box', async () => {
  const me = await (await fetch(`${base}/api/me`, { headers: await auth() })).json();
  assert.deepEqual(me, { personal: null, org: [], oldHandles: [] });
  for (const body of [PAGE, { ...PAGE, consent: false }]) {
    const res = await put('budi-contoh', body);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'consent_missing' });
  }
  assert.equal(store.pages.size, 0);
  const res = await put('budi-contoh', { ...PAGE, consent: true });
  assert.equal(res.status, 200);
  const { personal } = await res.json();
  assert.equal(personal.name, 'budi-contoh');
  assert.equal(personal.kind, 'personal');
  assert.equal(personal.consentVersion, '1.8');
  assert.equal(personal.bio, 'Mahasiswa contoh.\nDublin.');
  assert.deepEqual(personal.links.map((l) => [l.title, l.url, l.clicks]), [['Situs contoh', 'https://example.test/a', 0], ['Blog', 'https://example.test/blog', 0]]);
});

test('edit the page: links keep their ids and clicks, reorder, add and remove', async () => {
  const page = store.addPage('budi-contoh', 'fakemember01', { links: [{ title: 'A', url: 'https://example.test/a', clicks: 5 }, { title: 'B', url: 'https://example.test/b', clicks: 2 }] });
  const [a, b] = page.links;
  const res = await put('budi-contoh', { ...PAGE, links: [{ id: b.id, title: 'B2', url: b.url }, { title: 'C', url: 'https://example.test/c' }, { id: a.id, title: 'A', url: a.url }] });
  assert.equal(res.status, 200);
  const { personal } = await res.json();
  assert.deepEqual(personal.links.map((l) => [l.title, l.clicks]), [['B2', 2], ['C', 0], ['A', 5]]);
  assert.equal(personal.links[0].id, b.id);
});

test('one personal page per account; a taken or system name is refused', async () => {
  store.addPage('budi-contoh', 'fakemember01');
  store.addPage('orang-lain', 'fakeother001');
  store.reserve('ppi-dublin');
  const second = await put('nama-kedua', { ...PAGE, consent: true });
  assert.equal(second.status, 409);
  assert.deepEqual(await second.json(), { error: 'has_page' });
  for (const name of ['orang-lain', 'ppi-dublin']) {
    const res = await put(name, { ...PAGE, consent: true }, { sub: 'fakenew00001' });
    assert.equal(res.status, 409, name);
    assert.deepEqual(await res.json(), { error: 'name_taken' }, name);
  }
  const system = await put('admin', { ...PAGE, consent: true }, { sub: 'fakenew00001' });
  assert.equal(system.status, 409);
  assert.deepEqual(await system.json(), { error: 'name_system' });
  assert.equal(store.pages.get('orang-lain').ownerId, 'fakeother001');
});

test('invalid names and pages: 400 with the field and reason, nothing stored', async () => {
  for (const [name, body, error] of [
    ['AB', PAGE, { error: 'invalid_name' }],
    ['-abc', PAGE, { error: 'invalid_name' }],
    ['a'.repeat(31), PAGE, { error: 'invalid_name' }],
    ['budi%20x', PAGE, { error: 'invalid_name' }],
    ['budi-contoh', { ...PAGE, displayName: ' ' }, { error: 'invalid_page', field: 'displayName', reason: 'displayNameEmpty' }],
    ['budi-contoh', { ...PAGE, bio: 'x'.repeat(161) }, { error: 'invalid_page', field: 'bio', reason: 'bioTooLong' }],
    ['budi-contoh', { ...PAGE, logo: 'sky-blue' }, { error: 'invalid_page', field: 'logo', reason: 'logo' }],
    ['budi-contoh', { ...PAGE, links: [{ title: 'A', url: 'javascript:alert(1)' }] }, { error: 'invalid_page', field: 'link-0-url', reason: 'scheme' }],
    ['budi-contoh', { ...PAGE, links: [{ title: 'A', url: 'https://tree.example.test/x' }] }, { error: 'invalid_page', field: 'link-0-url', reason: 'ownDomain' }],
    ['budi-contoh', { ...PAGE, links: [{ title: '', url: 'https://example.test/' }] }, { error: 'invalid_page', field: 'link-0-title', reason: 'titleEmpty' }],
    ['budi-contoh', { ...PAGE, links: Array.from({ length: 21 }, () => ({ title: 'A', url: 'https://example.test/' })) }, { error: 'invalid_page', field: 'links', reason: 'tooManyLinks' }],
    ['budi-contoh', { ...PAGE, extra: 1 }, { error: 'bad_request' }],
    ['budi-contoh', { ...PAGE, consent: 'yes' }, { error: 'bad_request' }],
    ['budi-contoh', [PAGE], { error: 'bad_request' }],
    ['budi-contoh', 'not json', { error: 'bad_request' }],
    ['budi-contoh', 'null', { error: 'bad_request' }],
  ]) {
    const res = await put(name, typeof body === 'string' ? body : { ...body, consent: body.consent ?? true });
    assert.equal(res.status, 400, `${name} ${JSON.stringify(body).slice(0, 80)}`);
    assert.deepEqual(await res.json(), error, name);
  }
  assert.equal(store.pages.size, 0);
});

test('PUT, POST and DELETE need JSON from this site, at most 32 KB', async () => {
  assert.equal((await put('budi-contoh', { ...PAGE, consent: true }, { headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await put('budi-contoh', { ...PAGE, consent: true }, { headers: { origin: 'https://evil.example.test' } })).status, 403);
  assert.equal((await send('DELETE', '/api/pages/budi-contoh', undefined, { headers: { origin: 'https://evil.example.test' } })).status, 403);
  assert.equal((await send('POST', '/api/handle', { name: 'baru-contoh' }, { headers: { origin: 'https://evil.example.test' } })).status, 403);
  assert.equal((await put('budi-contoh', { ...PAGE, bio: 'x'.repeat(40_000), consent: true })).status, 413);
  assert.equal(store.pages.size, 0);
});

test('change the handle: once in 30 days; the old one forwards and stays the owner\'s', async () => {
  store.addPage('nama-lama', 'fakemember01');
  const res = await send('POST', '/api/handle', { name: 'nama-baru' });
  assert.equal(res.status, 200);
  const me = await res.json();
  assert.equal(me.personal.name, 'nama-baru');
  assert.deepEqual(me.oldHandles.map((o) => o.name), ['nama-lama']);
  // Someone else cannot take the old handle.
  const taken = await put('nama-lama', { ...PAGE, consent: true }, { sub: 'fakeother001' });
  assert.deepEqual(await taken.json(), { error: 'name_taken' });
  const soon = await send('POST', '/api/handle', { name: 'nama-ketiga' });
  assert.equal(soon.status, 409);
  assert.deepEqual(await soon.json(), { error: 'too_soon' });
  for (const [body, error] of [[{ name: 'AB' }, 'invalid_name'], [{ name: 'login' }, 'name_system'], [{ name: 'x', extra: 1 }, 'bad_request'], [[], 'bad_request']]) {
    const r = await send('POST', '/api/handle', body);
    assert.deepEqual(await r.json(), { error }, JSON.stringify(body));
  }
});

test('change the handle without a page: 404 no_page', async () => {
  const res = await send('POST', '/api/handle', { name: 'nama-baru' });
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: 'no_page' });
});

test('delete the personal page: its handles are free at once; others 404', async () => {
  store.addPage('nama-lama', 'fakemember01');
  await store.changeHandle('fakemember01', 'nama-baru');
  store.addPage('orang-lain', 'fakeother001');
  assert.equal((await send('DELETE', '/api/pages/orang-lain')).status, 404);
  assert.equal((await send('DELETE', '/api/pages/tidakada')).status, 404);
  assert.equal((await send('DELETE', '/api/pages/BAD%2Fname')).status, 404);
  const res = await send('DELETE', '/api/pages/nama-baru');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { personal: null, org: [], oldHandles: [] });
  assert.equal((await fetch(`${base}/nama-baru`)).status, 404);
  assert.equal((await fetch(`${base}/nama-lama`, { redirect: 'manual' })).status, 404);
  assert.equal((await put('nama-lama', { ...PAGE, consent: true }, { sub: 'fakeother002' })).status, 200);
  assert.ok(store.pages.has('orang-lain'));
});

// ---------------------------------------------------------- organisation ---

test('organisation pages: only the assignee edits; no consent needed; the name stays reserved', async () => {
  store.reserve('ppi-dublin', 'fakemember01');
  store.reserve('ppi-cork', 'fakeother001');
  const me = await (await fetch(`${base}/api/me`, { headers: await auth() })).json();
  assert.deepEqual(me.org, [{ name: 'ppi-dublin', page: null }]);
  const res = await put('ppi-dublin', PAGE);
  assert.equal(res.status, 200);
  const after1 = await res.json();
  assert.equal(after1.org[0].page.kind, 'org');
  assert.equal(after1.org[0].page.consentVersion, null);
  assert.equal(after1.personal, null);
  const html = await (await fetch(`${base}/ppi-dublin`)).text();
  assert.ok(html.includes('<p class="official">'));
  assert.equal((await put('ppi-cork', PAGE)).status, 409);
  assert.equal((await send('DELETE', '/api/pages/ppi-cork')).status, 404);
  assert.equal((await send('DELETE', '/api/pages/ppi-dublin')).status, 200);
  assert.equal(store.names.get('ppi-dublin').kind, 'reserved');
  assert.equal((await fetch(`${base}/ppi-dublin`)).status, 404);
});

test('a hidden page: the editor shows it with the reason, the public does not', async () => {
  store.addPage('budi-contoh', 'fakemember01', { hiddenAt: new Date(), hiddenReason: 'Alasan contoh' });
  const me = await (await fetch(`${base}/api/me`, { headers: await auth() })).json();
  assert.equal(me.personal.hidden, true);
  assert.equal(me.personal.hiddenReason, 'Alasan contoh');
  assert.equal((await fetch(`${base}/budi-contoh`)).status, 404);
});

// --------------------------------------------------------------- export ----

test('"Unduh data (JSON)": everything about the account, as a download', async () => {
  store.addPage('budi-contoh', 'fakemember01', { links: [{ title: 'A', url: 'https://example.test/a', clicks: 3 }] });
  store.reserve('ppi-dublin', 'fakemember01');
  store.addPage('orang-lain', 'fakeother001');
  const res = await fetch(`${base}/api/export`, { headers: await auth() });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="ppi-tree-data.json"');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const data = await res.json();
  assert.equal(data.service, 'tree.ppiirlandia.com');
  assert.equal(data.accountId, 'fakemember01');
  assert.equal(data.personalPage.name, 'budi-contoh');
  assert.equal(data.personalPage.links[0].clicks, 3);
  assert.deepEqual(data.organisationPages, [{ name: 'ppi-dublin', page: null }]);
  assert.deepEqual(data.oldHandles, []);
  assert.ok(!JSON.stringify(data).includes('fakeother001'));
});

// ----------------------------------------------------------- logs, errors --

test('logs carry event names and reasons only: never a token, account, name, text or link', async () => {
  await put('nama-rahasia', { ...PAGE, displayName: 'Teks Rahasia', links: [{ title: 'A', url: 'https://example.test/secret-target' }], consent: true }, { sub: 'fakesecretid1' });
  await put('nama-rahasia', { ...PAGE, bio: 'x'.repeat(200), consent: true }, { sub: 'fakesecretid1' });
  await send('POST', '/api/handle', { name: 'nama-rahasia2' }, { sub: 'fakesecretid1' });
  await send('DELETE', '/api/pages/nama-rahasia2', undefined, { sub: 'fakesecretid1' });
  await fetch(`${base}/api/me`, { headers: await auth('fakesecretid1', { scope: '' }) });
  const text = JSON.stringify(logged);
  assert.deepEqual(logged.map((l) => l.event), ['page_saved', 'page_refused', 'handle_changed', 'page_deleted', 'token_rejected']);
  assert.deepEqual(logged[1], { event: 'page_refused', error: 'invalid_page', reason: 'bioTooLong' });
  for (const value of ['fakesecretid1', 'nama-rahasia', 'Teks Rahasia', 'secret-target', 'eyJ']) assert.ok(!text.includes(value), value);
});

test('an unexpected error is a generic 500 without details; a database code is logged alone', async () => {
  const broken = { ...fakeStore(), visit: async () => { throw Object.assign(new Error('password=made-up detail'), { code: '57P01' }); } };
  const [s, url] = await start({ store: broken, cache: createCache() });
  try {
    const res = await fetch(`${url}/budi-contoh`);
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: 'server_error' });
  } finally {
    await close(s);
  }
  assert.deepEqual(logged.at(-1), { event: 'server_error', sqlstate: '57P01' });
  assert.ok(!JSON.stringify(logged).includes('made-up detail'));
});
