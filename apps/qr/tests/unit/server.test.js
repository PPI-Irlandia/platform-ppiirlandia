// Routes, security headers and the token check of the QR app's server.
// Made-up accounts only; a local signing key stands in for Logto.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { FONT_FILES, ICON_FILES, LOGO_CSP, LOGO_PATH, loadAssets } from '../../server/assets.js';
import { createVerifier } from '../../server/auth.js';
import { startServer } from '../../server/server.js';
import { keySet, SETTINGS, token, verify } from './fakes.js';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="0" y="0" width="64" height="64" fill="#ffffff"/></svg>';
const files = {
  html: Buffer.from('<!doctype html><title>fake qr</title>'),
  css: Buffer.from('body{}'),
  js: Buffer.from('console.log(1)'),
  brand: new Map([['ppi-8bit-sky-blue', Buffer.from(SVG)], ['ppi-8bit-coral', Buffer.from(SVG)]]),
};

// The real design foundation files from assets/ui/ and the official logo.
const assets = loadAssets(new URL('../../../../assets/ui/', import.meta.url), new URL('../../../../assets/brand/', import.meta.url));

let server;
let base;
const logged = [];

async function start(options) {
  const s = startServer({ settings: SETTINGS, files, assets, log: (event, fields) => logged.push({ event, ...fields }), ...options });
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  return [s, `http://127.0.0.1:${s.address().port}`];
}

before(async () => {
  [server, base] = await start({ verify });
});

after(() => new Promise((resolve) => server.close(resolve)));

const access = async (bearer) => fetch(`${base}/api/access`, { headers: bearer === undefined ? {} : { authorization: bearer } });

test('pages and files carry the strict headers, no cookies', async () => {
  for (const path of ['/', '/callback', '/app.js', '/style.css', '/config.json', '/brand/ppi-8bit-sky-blue.svg', '/brand/ppi-8bit-coral.svg',
    '/ui/ppi.css', '/ui/theme.js', '/ui/fonts/inter-400.woff2', '/ui/icons/sun.svg']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'self'(;|$)/);
    assert.match(csp, /img-src 'self'(;|$)/);
    assert.match(csp, /font-src 'self'(;|$)/);
    assert.match(csp, /form-action 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.ok(csp.includes(`connect-src 'self' ${SETTINGS.logtoEndpoint};`));
    assert.doesNotMatch(csp, /unsafe|blob:|data:/);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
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
    const res = await fetch(base + path);
    const body = Buffer.from(await res.arrayBuffer());
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('content-type'), type, path);
    assert.equal(res.headers.get('cache-control'), cache, path);
    assert.ok(body.equals(assets.get(path).body), path);
  }
});

test('the official logo has its own policy: inline styles only, nothing else', async () => {
  // Checked before the /brand/<name>.svg route, which knows only the 8-bit files.
  const res = await fetch(base + LOGO_PATH);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/svg+xml');
  assert.equal(res.headers.get('cache-control'), 'public, max-age=3600');
  assert.equal(res.headers.get('content-security-policy'), LOGO_CSP);
  assert.equal(LOGO_CSP, "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('set-cookie'), null);
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(assets.get(LOGO_PATH).body));
  const head = await fetch(base + LOGO_PATH, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('without the design files the server serves none of them', async () => {
  const [bare, bareBase] = await start({ verify, assets: undefined });
  try {
    for (const path of ['/ui/ppi.css', LOGO_PATH]) assert.equal((await fetch(bareBase + path)).status, 404, path);
  } finally {
    await new Promise((resolve) => bare.close(resolve));
  }
});

test('config.json has only public Logto settings', async () => {
  const body = await (await fetch(`${base}/config.json`)).json();
  assert.deepEqual(body, { endpoint: SETTINGS.logtoEndpoint, appId: SETTINGS.appId, resource: SETTINGS.resource, platformUrl: SETTINGS.platformUrl });
});

test('only the listed logo files; unknown paths 404, wrong methods 405, http redirects', async () => {
  for (const path of ['/brand/ppi-8bit-teal.svg', '/brand/ppi-8bit-transparent.svg', '/brand/../server/index.js', '/brand/ppi-8bit-coral.svg/', '/admin', '/api/history',
    '/ui/', '/ui', '/ui/README.md', '/ui/fonts/SHA256SUMS', '/ui/fonts/OFL-inter.txt', '/ui/fonts/inter-500.woff2',
    '/ui/fonts/..%2fppi.css', '/ui/fonts%2finter-400.woff2', '/ui/%2e%2e/ppi.css', '/ui/icons/nope.svg', '/ui/icons/LICENSE-lucide.txt', '/ui/PPI.CSS',
    '/ui/ppi.css/', '/assets/ui/ppi.css', '/brand/ppi-logo-main.svg/', '/ui/ppi-logo-main.svg', '/brand/PPI-LOGO-MAIN.svg']) {
    assert.equal((await fetch(base + path)).status, 404, path);
  }
  const logo = await fetch(`${base}/brand/ppi-8bit-coral.svg`);
  assert.equal(logo.headers.get('content-type'), 'image/svg+xml');
  assert.equal(await logo.text(), SVG);
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const res = await fetch(`${base}/api/access`, { method });
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get('allow'), 'GET, HEAD');
  }
  const res = await fetch(`${base}/`, { headers: { 'x-forwarded-proto': 'http' }, redirect: 'manual' });
  assert.equal(res.status, 301);
  assert.equal(res.headers.get('location'), `${SETTINGS.publicUrl}/`);
  assert.equal((await fetch(`${base}/?${'x'.repeat(3000)}`)).status, 400);
});

test('a token with app:qr from the QR app gets 204', async () => {
  const res = await access(`Bearer ${await token()}`);
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('no token or a bad one: 401 with WWW-Authenticate', async () => {
  const bad = [
    undefined,
    '',
    'Basic abc',
    `Bearer ${await token()} extra`,
    'Bearer not-a-jwt',
    `Bearer ${await token('fakemember01', { client_id: 'platformapp01' })}`, // the dashboard's token
    `Bearer ${await token('fakemember01', { exp: Math.floor(Date.now() / 1000) - 60 })}`,
    `Bearer ${await token('fakemember01', { aud: 'http://it.example.test/api' })}`,
    `Bearer ${await token('fakemember01', { iss: 'http://evil.example.test/oidc' })}`,
    `Bearer ${await token('fakemember01', {}, { typ: 'JWT' })}`,
    `Bearer ${'a'.repeat(9000)}.b.c`,
  ];
  for (const header of bad) {
    const res = await access(header);
    assert.equal(res.status, 401, String(header).slice(0, 60));
    assert.equal(res.headers.get('www-authenticate'), 'Bearer');
  }
});

test('a signed-in account without app:qr (waiting for verification) gets 403', async () => {
  for (const scope of ['', 'app:2fauth', 'app:qrx', 'app:it it:panel']) {
    const res = await access(`Bearer ${await token('fakenewbie01', { scope })}`);
    assert.equal(res.status, 403, scope);
  }
});

test('logs carry the reason only, never the token or account ID', async () => {
  const bearer = await token('fakesecretid1', { scope: '' });
  await access(`Bearer ${bearer}`);
  const text = JSON.stringify(logged);
  assert.ok(logged.some((l) => l.event === 'token_rejected' && l.reason === 'no app:qr permission'));
  assert.ok(!text.includes('fakesecretid1'));
  assert.ok(!text.includes('eyJ'));
});

test('Logto unreachable: 503 with Retry-After, not a denial of the member', async () => {
  const down = async () => { throw new TypeError('fetch failed'); };
  const [s, url] = await start({ verify: createVerifier(SETTINGS, (await import('../../server/auth.js')).waitForKeys(down, { waitMs: 50, retryMs: 10 })) });
  try {
    const res = await fetch(`${url}/api/access`, { headers: { authorization: `Bearer ${await token()}` } });
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('retry-after'), '5');
  } finally {
    await new Promise((resolve) => s.close(resolve));
  }
  assert.ok(keySet);
});

test('an unexpected error is a generic 500 without details', async () => {
  const [s, url] = await start({ verify: async () => { throw new Error('secret detail'); } });
  try {
    const res = await fetch(`${url}/api/access`, { headers: { authorization: `Bearer ${await token()}` } });
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: 'server_error' });
  } finally {
    await new Promise((resolve) => s.close(resolve));
  }
  assert.ok(!JSON.stringify(logged).includes('secret detail'));
});
