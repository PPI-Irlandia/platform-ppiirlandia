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
});
const run = require(path.join(__dirname, '..', 'runtime', 'run.js'));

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
