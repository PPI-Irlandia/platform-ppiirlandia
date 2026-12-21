// Unit tests for runtime/run.js helpers. Plain Node, no packages, no Docker.
// Run: node apps/sso/tests/test_runjs.js
'use strict';

const assert = require('node:assert');
const path = require('node:path');

Object.assign(process.env, {
  PPI_RUN_TEST: '1',
  PPI_ROLE: 'core',
  PPI_LOGTO_VERSION: '1.47.0',
  ADMIN_DISABLE_LOCALHOST: '1',
  ADMIN_ENDPOINT: 'https://super-sso.example.test',
  ENDPOINT: 'https://sso.example.test',
  PPI_PRIVACY_V1_0: '<html><body>\n<p>old one</p></body></html>',
  PPI_PRIVACY_V1_1: '<html><body>\n<p>new one</p></body></html>',
  PPI_PRIVACY_X: 'not a version',
});
const run = require(path.join(__dirname, '..', 'runtime', 'run.js'));

// Calls run.handle like the HTTP server does; returns status, headers, body.
const call = (url, method = 'GET', host = 'sso.example.test') => {
  const out = { status: 0, headers: {}, body: '' };
  const res = {
    writeHead: (status, headers) => Object.assign(out, { status, headers }),
    end: (body) => { out.body = body === undefined ? '' : String(body); },
  };
  run.handle({ headers: { host }, url, method }, res);
  return out;
};

const tests = {
  'drops request log lines'() {
    assert.strictEqual(run.cleanLine('  <-- GET /sign-in?login_hint=a@b.test'), undefined);
    assert.strictEqual(run.cleanLine('  --> POST /api/experience 200 12ms 1kb'), undefined);
    assert.strictEqual(run.cleanLine('  xxx GET /oidc/auth 500 3ms'), undefined);
    assert.strictEqual(run.cleanLine('id \x1b[90m<--\x1b[39m \x1b[1mGET\x1b[22m \x1b[90m/sign-in\x1b[39m'), undefined);
  },
  'masks email addresses'() {
    assert.strictEqual(run.cleanLine('send code to fake.user+x@example.test now'), 'send code to [email] now');
    assert.strictEqual(run.cleanLine('{"email":"a@b.example.ie"}'), '{"email":"[email]"}');
  },
  'hides the base role password'() {
    assert.strictEqual(run.cleanLine('base role password: Ab1Cd2Ef3Gh4'), 'base role password: [hidden]');
    assert.strictEqual(run.cleanLine('[info] Base role password AbC'), '[info] Base role password [hidden]');
    assert.strictEqual(run.cleanLine('\x1b[36m[info]\x1b[39m base role password: \x1b[1mXyZ\x1b[22m'), '[info] base role password: [hidden]');
  },
  'keeps ordinary lines'() {
    assert.strictEqual(run.cleanLine('Seeding skipped'), 'Seeding skipped');
    assert.strictEqual(run.cleanLine(''), '');
  },
  'removes host-changing and hop-by-hop request headers'() {
    const out = run.requestHeaders({
      headers: {
        host: 'sso.example.test',
        'x-forwarded-host': 'super-sso.example.test',
        forwarded: 'host=super-sso.example.test',
        'x-forwarded-server': 'a',
        'x-original-host': 'a',
        'x-host': 'a',
        'x-forwarded-proto': 'https',
        connection: 'keep-alive, x-custom',
        'x-custom': '1',
        'keep-alive': 'timeout=5',
        upgrade: 'websocket',
        accept: 'text/html',
      },
    });
    assert.deepStrictEqual(out, { host: 'sso.example.test', 'x-forwarded-proto': 'https', accept: 'text/html' });
    const proto = run.requestHeaders({ headers: { 'x-forwarded-proto': 'http' } });
    assert.strictEqual(proto['x-forwarded-proto'], 'https', 'https ENDPOINT forces https');
  },
  'keeps only the X-Forwarded-For entry Cloud Run added'() {
    const one = run.requestHeaders({ headers: { 'x-forwarded-for': '203.0.113.9, 198.51.100.7' } });
    assert.strictEqual(one['x-forwarded-for'], '198.51.100.7');
    const plain = run.requestHeaders({ headers: { 'x-forwarded-for': '198.51.100.7' } });
    assert.strictEqual(plain['x-forwarded-for'], '198.51.100.7');
    const empty = run.requestHeaders({ headers: { 'x-forwarded-for': ' , ' } });
    assert.strictEqual('x-forwarded-for' in empty, false);
    const none = run.requestHeaders({ headers: {} });
    assert.strictEqual('x-forwarded-for' in none, false);
  },
  'removes hop-by-hop response headers'() {
    const out = run.responseHeaders(['Content-Type', 'text/html', 'Connection', 'close, X-Drop', 'X-Drop', '1', 'Set-Cookie', 'a=1', 'Set-Cookie', 'b=2']);
    assert.deepStrictEqual(out, ['Content-Type', 'text/html', 'Set-Cookie', 'a=1', 'Set-Cookie', 'b=2']);
  },
  'normalises host names'() {
    assert.strictEqual(run.hostName('Super-SSO.Example.Test:443'), 'super-sso.example.test');
    assert.strictEqual(run.hostName('super-sso.example.test.'), 'super-sso.example.test');
    assert.strictEqual(run.hostName(''), '');
    assert.strictEqual(run.hostName('bad host/'), '');
  },
  'core refuses the admin host, any spelling'() {
    for (const host of ['super-sso.example.test', 'SUPER-SSO.example.test:443', 'super-sso.example.test.:8080']) {
      let status;
      const res = { writeHead: (s) => { status = s; }, end: () => {} };
      run.handle({ headers: { host }, url: '/', method: 'GET' }, res);
      assert.strictEqual(status, 421, host);
    }
  },
  '/ppi/privacy shows the newest version without a banner'() {
    for (const url of ['/ppi/privacy', '/ppi/privacy?x=1', '/ppi/privacy/v1.1']) {
      const out = call(url);
      assert.strictEqual(out.status, 200, url);
      assert.strictEqual(out.body, process.env.PPI_PRIVACY_V1_1, url);
      assert.strictEqual(out.headers['content-type'], 'text/html; charset=utf-8');
      assert.match(out.headers['content-security-policy'], /^default-src 'none'; style-src 'unsafe-inline';/);
    }
  },
  'older versions are served as published, with the old-version banner'() {
    const out = call('/ppi/privacy/v1.0');
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body.replace(`\n${run.PRIVACY_BANNER}`, ''), process.env.PPI_PRIVACY_V1_0);
    assert.ok(out.body.startsWith(`<html><body>\n${run.PRIVACY_BANNER}`));
    assert.match(run.PRIVACY_BANNER, /^<p role="note" style="[^"]*">Ini versi lama Pemberitahuan Privasi\. <a href="\/ppi\/privacy">Lihat versi terbaru<\/a><\/p>$/);
  },
  'unknown privacy paths are 404, other methods 405, HEAD has no body'() {
    for (const url of ['/ppi/privacy/', '/ppi/privacy/v1.2', '/ppi/privacy/v01.0', '/ppi/privacy/v1.0/', '/ppi/privacy/X', '/ppi/privacy/v1.0.html']) {
      assert.strictEqual(call(url).status, 404, url);
    }
    assert.strictEqual(call('/ppi/privacy', 'POST').status, 405);
    assert.strictEqual(call('/ppi/privacy/v1.0', 'DELETE').status, 405);
    const head = call('/ppi/privacy/v1.0', 'HEAD');
    assert.strictEqual(head.status, 200);
    assert.strictEqual(head.body, '');
  },
  'the newest version is chosen by number, not text'() {
    assert.strictEqual(run.newestVersion(['1.0', '1.9', '1.10', '1.2']), '1.10');
    assert.strictEqual(run.newestVersion(['2.0', '10.0', '9.9']), '10.0');
    assert.strictEqual(run.newestVersion([]), '');
    const pages = run.privacyPages({ PPI_PRIVACY_V1_9: 'a', PPI_PRIVACY_V1_10: 'b', PPI_PRIVACY_V01_0: 'c', PPI_PRIVACY_V1_01: 'd', PPI_PRIVACY_V2_0: '' });
    assert.deepStrictEqual([...pages.keys()].sort(), ['/ppi/privacy', '/ppi/privacy/v1.10', '/ppi/privacy/v1.9']);
    assert.strictEqual(pages.get('/ppi/privacy'), 'b');
    assert.strictEqual(run.privacyPages({}).size, 0);
  },
};

let failed = 0;
for (const [name, test] of Object.entries(tests)) {
  try {
    test();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n${error.message}`);
  }
}
if (failed) process.exit(1);
console.log(`${Object.keys(tests).length} passed`);
