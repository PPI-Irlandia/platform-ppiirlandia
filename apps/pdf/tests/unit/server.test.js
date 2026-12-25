// Routes, security headers and the token check of the PDF Tool's server.
// Made-up accounts only; a local signing key stands in for Logto.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';

import { checkAssets, FAVICON, FONT_FILES, ICON_FILES, LOADER_COLOURS, LOGO_CSP, LOGO_PATH, loadAssets } from '../../server/assets.js';
import { createVerifier, waitForKeys } from '../../server/auth.js';
import { checkDist, DECODERS, WORKER } from '../../server/dist.js';
import { startServer } from '../../server/server.js';
import { SETTINGS, token, verify } from './fakes.js';

const files = {
  html: Buffer.from('<!doctype html><title>fake pdf</title>'),
  css: Buffer.from('body{}'),
};

// The real design foundation and logo files, plus a made-up dist/.
const assets = new Map([
  ...loadAssets(new URL('../../../../assets/ui/', import.meta.url), new URL('../../../../assets/brand/', import.meta.url)),
  ...checkDist(
    (dir) => ({
      chunks: ['render-ABCD1234.js', 'chunk-ZZZZ9999.js', 'notes.txt', 'evil.js'],
      'pdfjs/standard_fonts': ['FoxitSerif.pfb', 'LiberationSans-Regular.ttf', 'LICENSE_FOXIT'],
      'pdfjs/cmaps': ['UniJIS-UCS2-H.bcmap', 'LICENSE'],
    })[dir] ?? [],
    (path) => Buffer.from(`fake ${path}`),
  ),
]);

let server;
let base;
const logged = [];

async function start(options) {
  const s = startServer({ settings: SETTINGS, files, assets, log: (event, fields) => logged.push({ event, ...fields }), ...options });
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  return [s, `http://127.0.0.1:${s.address().port}`];
}

const stop = (s) => new Promise((resolve) => s.close(resolve));

before(async () => {
  [server, base] = await start({ verify });
});

after(() => stop(server));

const access = async (bearer, url = base) => fetch(`${url}/api/access`, { headers: bearer === undefined ? {} : { authorization: bearer } });

test('pages and files carry the strict headers, no cookies', async () => {
  for (const path of ['/', '/callback', '/app.js', '/chunks/render-ABCD1234.js', `/pdfjs/${WORKER}`, '/pdfjs/wasm/openjpeg_nowasm_fallback.js',
    '/pdfjs/standard_fonts/FoxitSerif.pfb', '/pdfjs/cmaps/UniJIS-UCS2-H.bcmap', '/style.css', '/config.json',
    '/brand/ppi-8bit-sky-blue.svg', '/brand/ppi-8bit-coral.svg', '/ui/ppi.css', '/ui/theme.js', '/ui/fonts/inter-400.woff2', '/ui/icons/sun.svg']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    const csp = res.headers.get('content-security-policy');
    assert.equal(csp, "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; "
      + `connect-src 'self' ${SETTINGS.logtoEndpoint}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`, path);
    assert.doesNotMatch(csp, /unsafe|blob:|data:|wasm/);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.match(res.headers.get('permissions-policy'), /camera=\(\)/);
    assert.equal(res.headers.get('set-cookie'), null);
  }
});

test('the built files: types and caching', async () => {
  const expect = [
    ['/app.js', 'text/javascript; charset=utf-8', 'no-cache'],
    ['/chunks/render-ABCD1234.js', 'text/javascript; charset=utf-8', 'public, max-age=31536000, immutable'],
    [`/pdfjs/${WORKER}`, 'text/javascript; charset=utf-8', 'no-cache'],
    ...DECODERS.map((name) => [`/pdfjs/wasm/${name}`, 'text/javascript; charset=utf-8', 'no-cache']),
    ['/pdfjs/standard_fonts/LiberationSans-Regular.ttf', 'application/octet-stream', 'public, max-age=86400'],
    ['/pdfjs/cmaps/UniJIS-UCS2-H.bcmap', 'application/octet-stream', 'public, max-age=86400'],
  ];
  for (const [path, type, cache] of expect) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('content-type'), type, path);
    assert.equal(res.headers.get('cache-control'), cache, path);
    assert.equal(await res.text(), `fake ${path.slice(1)}`, path);
  }
});

test('design foundation, favicon and the 10 loader colours from fixed lists', async () => {
  assert.equal(LOADER_COLOURS.length, 10);
  assert.ok(!LOADER_COLOURS.includes('transparent') && !LOADER_COLOURS.includes(FAVICON));
  const expect = [
    ['/ui/ppi.css', 'text/css; charset=utf-8', 'no-cache'],
    ['/ui/theme.js', 'text/javascript; charset=utf-8', 'no-cache'],
    ...FONT_FILES.map((name) => [`/ui/fonts/${name}.woff2`, 'font/woff2', 'public, max-age=3600']),
    ...ICON_FILES.map((name) => [`/ui/icons/${name}.svg`, 'image/svg+xml', 'public, max-age=3600']),
    ...[FAVICON, ...LOADER_COLOURS].map((name) => [`/brand/ppi-8bit-${name}.svg`, 'image/svg+xml', 'public, max-age=3600']),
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
  const res = await fetch(base + LOGO_PATH);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-security-policy'), LOGO_CSP);
  assert.equal(LOGO_CSP, "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(assets.get(LOGO_PATH).body));
  const head = await fetch(base + LOGO_PATH, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('a changed or unsafe brand file stops the server at start', () => {
  const ui = (path) => loadAssetsReader('ui', path);
  const goodBrand = (name) => loadAssetsReader('brand', name);
  assert.ok(checkAssets(ui, goodBrand).size > 20);
  assert.throws(() => checkAssets(ui, (name) => (name === 'ppi-8bit-coral.svg' ? Buffer.from('<svg><script>x</script></svg>') : goodBrand(name))),
    /ppi-8bit-coral\.svg must be a plain SVG/);
  assert.throws(() => checkAssets(ui, (name) => (name === 'ppi-logo-main.svg' ? Buffer.from('<svg/>') : goodBrand(name))), /official logo/);
  assert.throws(() => checkAssets(ui, (name) => {
    if (name === 'ppi-8bit-pink.svg') throw new Error('ENOENT');
    return goodBrand(name);
  }), /assets\/brand\/ppi-8bit-pink\.svg is missing/);
});

test('config.json has only public Logto settings', async () => {
  const body = await (await fetch(`${base}/config.json`)).json();
  assert.deepEqual(body, { endpoint: SETTINGS.logtoEndpoint, appId: SETTINGS.appId, resource: SETTINGS.resource, platformUrl: SETTINGS.platformUrl });
});

test('only listed files; unknown paths 404, no upload: other methods 405, http redirects', async () => {
  for (const path of ['/brand/ppi-8bit-transparent.svg', '/brand/../server/index.js', '/admin', '/api/upload', '/api/files',
    '/chunks/notes.txt', '/chunks/evil.js', '/chunks/', '/chunks/..%2fapp.js', '/pdfjs/', '/pdfjs/LICENSE', '/pdfjs/wasm/openjpeg.wasm',
    '/pdfjs/standard_fonts/LICENSE_FOXIT', '/pdfjs/cmaps/LICENSE', '/pdfjs/build/pdf.mjs', '/pdfjs/cmaps/..%2f..%2fapp.js', '/dist/app.js',
    '/node_modules/jose/package.json', '/web/tools.js', '/tools.js', '/APP.JS', '/app.js/', '/ui/README.md', '/ui/fonts/SHA256SUMS']) {
    assert.equal((await fetch(base + path)).status, 404, path);
  }
  for (const [method, path] of [['POST', '/api/access'], ['PUT', '/'], ['POST', '/'], ['DELETE', '/app.js'], ['PATCH', '/config.json']]) {
    const res = await fetch(base + path, { method, body: method === 'DELETE' ? undefined : 'fake file bytes' });
    assert.equal(res.status, 405, `${method} ${path}`);
    assert.equal(res.headers.get('allow'), 'GET, HEAD');
  }
  const res = await fetch(`${base}/`, { headers: { 'x-forwarded-proto': 'http' }, redirect: 'manual' });
  assert.equal(res.status, 301);
  assert.equal(res.headers.get('location'), `${SETTINGS.publicUrl}/`);
  assert.equal((await fetch(`${base}/?${'x'.repeat(3000)}`)).status, 400);
});

test('a token with app:pdf from the PDF app gets 204', async () => {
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
    `Bearer ${await token('fakemember01', { client_id: 'qrapp0000001' })}`, // another app's token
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

test('a signed-in account without app:pdf (waiting for verification) gets 403', async () => {
  for (const scope of ['', 'app:qr', 'app:pdfx', 'xapp:pdf', 'app:it it:panel']) {
    const res = await access(`Bearer ${await token('fakenewbie01', { scope })}`);
    assert.equal(res.status, 403, scope);
  }
});

test('logs carry the reason only, never the token or account ID', async () => {
  const bearer = await token('fakesecretid1', { scope: '' });
  await access(`Bearer ${bearer}`);
  const text = JSON.stringify(logged);
  assert.ok(logged.some((l) => l.event === 'token_rejected' && /app:pdf/.test(l.reason)));
  assert.ok(!text.includes('fakesecretid1'));
  assert.ok(!text.includes('eyJ'));
});

test('before PDF_APP_ID is set: the page works, /api/access says not_ready', async () => {
  const [s, url] = await start({ verify: null, settings: { ...SETTINGS, appId: null } });
  try {
    assert.equal((await fetch(`${url}/`)).status, 200);
    assert.equal((await fetch(`${url}/app.js`)).status, 200);
    assert.equal((await (await fetch(`${url}/config.json`)).json()).appId, null);
    for (const bearer of [undefined, `Bearer ${await token()}`]) {
      const res = await access(bearer, url);
      assert.equal(res.status, 503);
      assert.deepEqual(await res.json(), { error: 'not_ready' });
      assert.equal(res.headers.get('www-authenticate'), null);
    }
  } finally {
    await stop(s);
  }
});

test('Logto unreachable: 503 with Retry-After, not a denial of the member', async () => {
  const down = async () => { throw new TypeError('fetch failed'); };
  const [s, url] = await start({ verify: createVerifier(SETTINGS, waitForKeys(down, { waitMs: 50, retryMs: 10 })) });
  try {
    const res = await access(`Bearer ${await token()}`, url);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('retry-after'), '5');
    assert.deepEqual(await res.json(), { error: 'sign_in_unavailable' });
  } finally {
    await stop(s);
  }
});

test('an unexpected error is a generic 500 without details', async () => {
  const [s, url] = await start({ verify: async () => { throw new Error('secret detail'); } });
  try {
    const res = await access(`Bearer ${await token()}`, url);
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: 'server_error' });
  } finally {
    await stop(s);
  }
  assert.ok(!JSON.stringify(logged).includes('secret detail'));
});

function loadAssetsReader(kind, path) {
  const dir = kind === 'ui' ? '../../../../assets/ui/' : '../../../../assets/brand/';
  return readFileSync(new URL(path, new URL(dir, import.meta.url)));
}
