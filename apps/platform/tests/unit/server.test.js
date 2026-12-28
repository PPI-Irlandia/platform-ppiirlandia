// Routes, security headers and the access-token check (SEC-10, SEC-19).
// Uses keys and tokens made for this run; no real Logto, no real members.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { SignJWT, createLocalJWKSet, errors, exportJWK, generateKeyPair } from 'jose';

import { checkApps } from '../../server/apps.js';
import { FONT_FILES, ICON_FILES, LOGO_CSP, LOGO_PATH, loadAssets } from '../../server/assets.js';
import { loadBrand } from '../../server/brand.js';
import { KEY_WAIT_MS, createVerifier, remoteKeySet, waitForKeys } from '../../server/auth.js';
import { startServer } from '../../server/server.js';
import { loadSettings } from '../../server/settings.js';

const settings = loadSettings({
  LOGTO_ENDPOINT: 'https://sso.example.com',
  LOGTO_APP_ID: 'fakeplatformapp0001',
  ACCOUNT_APP_ID: 'fakeakunapp0001',
  APPS_RESOURCE: 'https://platform.example.com/apps',
  PUBLIC_URL: 'https://platform.example.com',
});
const ICON = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>');
const apps = checkApps({
  apps: [
    // Listed out of alphabetical order: tiles keep this order, scopes are sorted.
    { id: 'fake-b', name: 'Fake B', description: 'Second fake app', url: 'https://b.example.com/' },
    { id: 'fake-a', name: 'Fake A', url: 'https://a.example.com/' },
  ],
}, () => ICON);
const files = {
  html: Buffer.from('<!doctype html><title>fake page</title>'),
  css: Buffer.from('body{}'),
  js: Buffer.from('console.log(1)'),
  accountHtml: Buffer.from('<!doctype html><title>fake account page</title>'),
  accountJs: Buffer.from('console.log(2)'),
};

// The real logo files from assets/brand/ (no member data in them).
const brand = loadBrand(new URL('../../../../assets/brand/', import.meta.url));
// The real design foundation files from assets/ui/ and the official logo.
const assets = loadAssets(new URL('../../../../assets/ui/', import.meta.url), new URL('../../../../assets/brand/', import.meta.url));

const keys = {};
const logged = [];
let server;
let base;

async function makeKey(alg, kid) {
  const { privateKey, publicKey } = await generateKeyPair(alg);
  return { privateKey, jwk: { ...(await exportJWK(publicKey)), kid, alg, use: 'sig' } };
}

function token(claims = {}, { key = keys.es, alg = 'ES384', kid = 'k-es', typ = 'at+jwt', exp = '10m' } = {}) {
  const payload = {
    iss: settings.issuer,
    aud: settings.resource,
    sub: 'fakeuser0001',
    client_id: settings.appId,
    scope: '',
    ...claims,
  };
  for (const [name, value] of Object.entries(payload)) {
    if (value === undefined) delete payload[name];
  }
  let jwt = new SignJWT(payload).setProtectedHeader({ alg, kid, typ }).setIssuedAt();
  if (exp) jwt = jwt.setExpirationTime(exp);
  return jwt.sign(key);
}

async function get(path, { method = 'GET', headers = {} } = {}) {
  const res = await fetch(`${base}${path}`, { method, headers, redirect: 'manual' });
  const body = await res.text();
  return { status: res.status, headers: res.headers, body };
}

async function appsFor(bearer) {
  const res = await get('/api/apps', { headers: { Authorization: `Bearer ${bearer}` } });
  return { ...res, json: res.status === 200 ? JSON.parse(res.body) : null };
}

before(async () => {
  const es = await makeKey('ES384', 'k-es');
  const rs = await makeKey('RS256', 'k-rs');
  const other = await makeKey('ES384', 'k-es');
  keys.es = es.privateKey;
  keys.esJwk = es.jwk;
  keys.rs = rs.privateKey;
  keys.other = other.privateKey; // same kid, not in the key set
  const keySet = createLocalJWKSet({ keys: [es.jwk, rs.jwk] });
  server = startServer({
    settings,
    apps,
    verify: createVerifier(settings, keySet),
    files,
    brand,
    assets,
    log: (event, fields) => logged.push(JSON.stringify({ event, ...fields })),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

// ------------------------------------------------------------ apps list --
test('a token with app:fake-a shows only Fake A', async () => {
  const res = await appsFor(await token({ scope: 'app:fake-a' }));
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, {
    apps: [{ id: 'fake-a', name: 'Fake A', description: '', url: 'https://a.example.com/', icon: '/icons/fake-a.svg' }],
  });
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('both permissions show both apps; RS256 keys work too', async () => {
  const res = await appsFor(await token({ scope: 'app:fake-a app:fake-b' }, { key: keys.rs, alg: 'RS256', kid: 'k-rs' }));
  assert.deepEqual(res.json.apps.map((a) => a.id), ['fake-b', 'fake-a'], 'in apps.json order');
});

test('deny by default: no, unknown or look-alike permissions show nothing', async () => {
  for (const scope of [undefined, '', 'openid profile', 'app:nope', 'app:fake-a2', 'APP:FAKE-A', 'app:fake', 'all']) {
    const res = await appsFor(await token({ scope }));
    assert.equal(res.status, 200, String(scope));
    assert.deepEqual(res.json.apps, [], String(scope));
  }
});

// -------------------------------------------------------- token refused --
test('no token: 401 with WWW-Authenticate, nothing logged', async () => {
  const before = logged.length;
  const res = await get('/api/apps');
  assert.equal(res.status, 401);
  assert.equal(res.headers.get('www-authenticate'), 'Bearer');
  assert.deepEqual(JSON.parse(res.body), { error: 'sign_in_required' });
  assert.equal(logged.length, before);
});

test('tokens that are not ours are refused (401)', async () => {
  const cases = {
    'wrong issuer': await token({ iss: 'https://evil.example.com/oidc' }),
    'wrong audience': await token({ aud: 'https://default.logto.app/api', scope: 'app:fake-a' }),
    'no audience (ID token-like)': await token({ aud: undefined, scope: 'app:fake-a' }),
    'other Logto app': await token({ client_id: 'someotherapp0001', scope: 'app:fake-a' }),
    'no client_id': await token({ client_id: undefined, scope: 'app:fake-a' }),
    'no subject (machine token)': await token({ sub: undefined, scope: 'app:fake-a' }),
    'empty subject': await token({ sub: '', scope: 'app:fake-a' }),
    'expired': await token({ scope: 'app:fake-a' }, { exp: Math.floor(Date.now() / 1000) - 60 }),
    'no expiry': await token({ scope: 'app:fake-a' }, { exp: null }),
    'ID token type': await token({ scope: 'app:fake-a' }, { typ: 'JWT' }),
    'unknown key': await token({ scope: 'app:fake-a' }, { key: keys.other }),
    'symmetric HS256': await new SignJWT({ iss: settings.issuer, aud: settings.resource, sub: 'x', client_id: settings.appId, scope: 'app:fake-a' })
      .setProtectedHeader({ alg: 'HS256', kid: 'k-es', typ: 'at+jwt' }).setIssuedAt().setExpirationTime('10m')
      .sign(new TextEncoder().encode('fake-shared-secret-for-tests-only-0000')),
  };
  const unsigned = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'at+jwt' })).toString('base64url')}.${Buffer.from(JSON.stringify({ iss: settings.issuer, aud: settings.resource, sub: 'x', client_id: settings.appId, scope: 'app:fake-a', exp: 9999999999 })).toString('base64url')}.`;
  cases['alg none'] = unsigned;
  const good = await token({ scope: 'app:fake-a' });
  const [h, p, s] = good.split('.');
  const forged = JSON.parse(Buffer.from(p, 'base64url'));
  forged.scope = 'app:fake-a app:fake-b';
  cases['changed payload'] = `${h}.${Buffer.from(JSON.stringify(forged)).toString('base64url')}.${s}`;

  for (const [name, bad] of Object.entries(cases)) {
    const res = await appsFor(bad);
    assert.equal(res.status, 401, name);
    assert.equal(res.body, '{"error":"sign_in_required"}', name);
  }
});

test('malformed Authorization headers are refused (401)', async () => {
  const good = await token({ scope: 'app:fake-a' });
  for (const header of [`Basic ${good}`, `bearer ${good}`, `Bearer  ${good}`, `Bearer ${good} extra`, 'Bearer abc', `Bearer ${'a'.repeat(9000)}.b.c`, 'Bearer a.b.c$']) {
    const res = await get('/api/apps', { headers: { Authorization: header } });
    assert.equal(res.status, 401, header.slice(0, 30));
  }
});

test('refusals are logged with a reason only: no token, no member ID', async () => {
  logged.length = 0;
  const bad = await token({ iss: 'https://evil.example.com/oidc', sub: 'fakeuser-secret-id' });
  await appsFor(bad);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /"event":"token_rejected"/);
  assert.ok(!logged[0].includes(bad.split('.')[1]), 'token logged');
  assert.ok(!logged[0].includes('fakeuser-secret-id'), 'member ID logged');
});

test('Logto unreachable for the whole wait: 503, still no apps', async () => {
  const unreachable = createVerifier(settings, remoteKeySet('http://127.0.0.1:9/oidc/jwks', { waitMs: 600, retryMs: 100 }));
  const local = startServer({ settings, apps, verify: unreachable, files, log: () => {} });
  await new Promise((resolve) => local.listen(0, '127.0.0.1', resolve));
  try {
    const started = Date.now();
    const res = await fetch(`http://127.0.0.1:${local.address().port}/api/apps`, {
      headers: { Authorization: `Bearer ${await token({ scope: 'app:fake-a' })}` },
    });
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('retry-after'), '5');
    assert.deepEqual(await res.json(), { error: 'sign_in_unavailable' });
    assert.ok(Date.now() - started >= 450, 'gave up without waiting');
  } finally {
    await new Promise((resolve) => local.close(resolve));
  }
});

// ------------------------------------------------- cold SSO (scale to 0) --
test('production waits 45 s for the key set', () => {
  assert.equal(KEY_WAIT_MS, 45_000);
});

test('cold SSO: the key set arrives after a few failed tries, the member gets the apps', async () => {
  let calls = 0;
  const local = createLocalJWKSet({ keys: [keys.esJwk] });
  const starting = async (...args) => {
    calls += 1;
    if (calls === 1) throw new TypeError('fetch failed'); // not listening yet
    if (calls === 2) throw new errors.JOSEError('Expected 200 OK from the JSON Web Key Set HTTP response'); // 503
    return local(...args);
  };
  const verify = createVerifier(settings, waitForKeys(starting, { waitMs: 2000, retryMs: 50 }));
  const payload = await verify(await token({ scope: 'app:fake-a' }));
  assert.equal(payload.scope, 'app:fake-a');
  assert.equal(calls, 3);
});

test('cold SSO: a stuck download stops at the wait limit', async () => {
  const stuck = () => new Promise(() => {});
  const verify = createVerifier(settings, waitForKeys(stuck, { waitMs: 300, retryMs: 50 }));
  const started = Date.now();
  await assert.rejects(verify(await token()), (error) => error.kind === 'unavailable');
  const took = Date.now() - started;
  assert.ok(took >= 250 && took < 2000, `took ${took} ms`);
});

test('a wrong key fails at once, without waiting', async () => {
  let calls = 0;
  const local = createLocalJWKSet({ keys: [keys.esJwk] });
  const counting = (...args) => { calls += 1; return local(...args); };
  const verify = createVerifier(settings, waitForKeys(counting, { waitMs: 5000, retryMs: 50 }));
  const started = Date.now();
  await assert.rejects(verify(await token({}, { key: keys.other })), (error) => error.kind === 'invalid');
  assert.equal(calls, 1);
  assert.ok(Date.now() - started < 1000);
});

test('an unexpected error gives a generic 500', async () => {
  const broken = startServer({
    settings,
    apps,
    verify: async () => ({ get scope() { throw new Error('internal detail /srv/secret/path'); } }),
    files,
    log: () => {},
  });
  await new Promise((resolve) => broken.listen(0, '127.0.0.1', resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${broken.address().port}/api/apps`, {
      headers: { Authorization: `Bearer ${await token()}` },
    });
    assert.equal(res.status, 500);
    const body = await res.text();
    assert.equal(body, 'Something went wrong\n');
  } finally {
    await new Promise((resolve) => broken.close(resolve));
  }
});

// --------------------------------------------------------------- routes --
test('page, callback, script, styles, config and icons', async () => {
  for (const path of ['/', '/callback', '/callback?code=fake&state=fake']) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.equal(res.body, files.html.toString(), path);
    assert.match(res.headers.get('content-type'), /^text\/html/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }
  assert.equal((await get('/app.js')).body, files.js.toString());
  assert.match((await get('/app.js')).headers.get('content-type'), /^text\/javascript/);
  assert.equal((await get('/style.css')).body, files.css.toString());
  for (const path of ['/akun/', '/akun/pengaturan', '/akun/callback', '/akun/callback?code=fake&state=fake']) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.equal(res.body, files.accountHtml.toString(), path);
    assert.match(res.headers.get('content-type'), /^text\/html/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }
  const bare = await get('/akun');
  assert.equal(bare.status, 301);
  assert.equal(bare.headers.get('location'), '/akun/');
  assert.equal((await get('/akun.js')).body, files.accountJs.toString());
  assert.match((await get('/akun.js')).headers.get('content-type'), /^text\/javascript/);
  const icon = await get('/icons/fake-a.svg');
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get('content-type'), 'image/svg+xml');
  for (const name of ['ppi-8bit-sky-blue', 'ppi-8bit-coral', 'ppi-8bit-pink']) {
    const logo = await get(`/brand/${name}.svg`);
    assert.equal(logo.status, 200, name);
    assert.equal(logo.headers.get('content-type'), 'image/svg+xml', name);
    assert.equal(logo.body, brand.get(name).toString(), name);
  }
  const config = JSON.parse((await get('/config.json')).body);
  assert.deepEqual(config, {
    endpoint: 'https://sso.example.com',
    appId: 'fakeplatformapp0001',
    accountAppId: 'fakeakunapp0001',
    resource: 'https://platform.example.com/apps',
    scopes: ['app:fake-a', 'app:fake-b'],
  });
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
  }
});

test('the official logo has its own policy: inline styles only, nothing else', async () => {
  const res = await get(LOGO_PATH);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/svg+xml');
  assert.equal(res.headers.get('cache-control'), 'public, max-age=3600');
  assert.equal(res.headers.get('content-security-policy'), LOGO_CSP);
  assert.equal(LOGO_CSP, "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.body, assets.get(LOGO_PATH).body.toString());
  const head = await get(LOGO_PATH, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
});

test('pages allow fonts from this site only', async () => {
  for (const path of ['/', '/akun/']) {
    const csp = (await get(path)).headers.get('content-security-policy');
    assert.match(csp, /font-src 'self'(;|$)/, path);
    assert.doesNotMatch(csp, /https:\/\/fonts|data:/, path);
  }
});

test('security headers on every response', async () => {
  for (const path of ['/', '/akun/', '/akun.js', '/api/apps', '/nope', '/icons/fake-a.svg', '/brand/ppi-8bit-sky-blue.svg', '/config.json', '/ui/ppi.css', '/ui/theme.js', '/ui/fonts/inter-400.woff2', '/ui/icons/sun.svg']) {
    const { headers } = await get(path);
    const csp = headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'/, path);
    assert.match(csp, /script-src 'self'(;|$)/, path);
    assert.match(csp, /connect-src 'self' https:\/\/sso\.example\.com(;|$)/, path);
    assert.match(csp, /frame-ancestors 'none'/, path);
    assert.match(csp, /img-src 'self'(;|$)/, path);
    assert.ok(!csp.includes('unsafe'), path);
    assert.equal(headers.get('strict-transport-security'), 'max-age=31536000', path);
    assert.equal(headers.get('x-content-type-options'), 'nosniff', path);
    assert.equal(headers.get('referrer-policy'), 'no-referrer', path);
    assert.equal(headers.get('x-frame-options'), 'DENY', path);
    assert.equal(headers.get('access-control-allow-origin'), null, path);
    assert.equal(headers.get('set-cookie'), null, path);
  }
});

test('anything else is 404; no path reaches a file', async () => {
  for (const path of [
    '/index.html', '/web/index.html', '/server/index.js', '/package.json', '/config/apps.json',
    '/icons/nope.svg', '/icons/../server/index.js', '/icons/%2e%2e/server/index.js', '/icons/fake-a.svg/',
    '/icons/FAKE-A.svg', '/%2e%2e/%2e%2e/etc/passwd', '/config.json/', '/api/apps/', '/api', '/dist/app.js',
    '/akun.html', '/web/akun.html', '/dist/akun.js', '/akun/pengaturan/', '/akun/index.html', '/akun//', '/akun/akun.js',
    '/brand/ppi-8bit-transparent.svg', '/brand/nope.svg', '/brand/../server/index.js', '/brand/%2e%2e/web/tiles.js',
    '/brand/ppi-8bit-sky-blue.svg/', '/brand/PPI-8BIT-SKY-BLUE.svg', '/assets/brand/ppi-8bit-sky-blue.svg', '/web/tiles.js',
    '/ui/', '/ui', '/ui/README.md', '/ui/fonts/SHA256SUMS', '/ui/fonts/OFL-inter.txt', '/ui/fonts/inter-500.woff2',
    '/ui/fonts/..%2fppi.css', '/ui/fonts%2finter-400.woff2', '/ui/%2e%2e/ppi.css', '/ui/icons/nope.svg', '/ui/icons/LICENSE-lucide.txt', '/ui/PPI.CSS',
    '/ui/ppi.css/', '/assets/ui/ppi.css', '/brand/ppi-logo-main.svg/', '/ui/ppi-logo-main.svg',
  ]) {
    assert.equal((await get(path)).status, 404, path);
  }
});

test('only GET and HEAD', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    for (const path of ['/', '/api/apps']) {
      const res = await get(path, { method });
      assert.equal(res.status, 405, `${method} ${path}`);
      assert.equal(res.headers.get('allow'), 'GET, HEAD');
    }
  }
  const head = await get('/', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
});

test('plain http goes to the fixed public address (no open redirect)', async () => {
  for (const path of ['/', '//evil.example.com/', '/callback?code=x']) {
    const res = await get(path, { headers: { 'X-Forwarded-Proto': 'http' } });
    assert.equal(res.status, 301, path);
    assert.equal(res.headers.get('location'), 'https://platform.example.com/', path);
  }
});
