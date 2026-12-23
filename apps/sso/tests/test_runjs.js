// Unit tests for runtime/run.js helpers. Plain Node, no packages, no Docker.
// Run: node apps/sso/tests/test_runjs.js
'use strict';

const assert = require('node:assert');
const http = require('node:http');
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
  PPI_BRAND_LOGO: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1" fill="#19c3f0"/></svg>\n',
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
  '/ppi/brand/ppi-8bit-sky-blue.svg serves the logo for the sign-in page'() {
    const out = call('/ppi/brand/ppi-8bit-sky-blue.svg');
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body, process.env.PPI_BRAND_LOGO);
    assert.strictEqual(out.headers['content-type'], 'image/svg+xml');
    assert.strictEqual(out.headers['x-content-type-options'], 'nosniff');
    assert.match(out.headers['content-security-policy'], /^default-src 'none';/);
    assert.strictEqual(call('/ppi/brand/ppi-8bit-sky-blue.svg?v=1').status, 200);
    assert.strictEqual(call('/ppi/brand/ppi-8bit-sky-blue.svg', 'HEAD').body, '');
    assert.strictEqual(call('/ppi/brand/ppi-8bit-sky-blue.svg', 'POST').status, 405);
    assert.strictEqual(call('/ppi/brand/ppi-8bit-sky-blue.svg', 'GET', 'super-sso.example.test').status, 421);
    assert.strictEqual(run.BRAND_PATH, '/ppi/brand/ppi-8bit-sky-blue.svg');
  },
  'only a plain SVG logo is served'() {
    assert.strictEqual(run.brandLogo({}), '');
    for (const svg of [
      '<html><body>x</body></html>',
      '<svg><script>alert(1)</script></svg>',
      '<svg onload="alert(1)"></svg>',
      '<svg><image href="https://logto.io/logo.svg"/></svg>',
      '<svg><style>@import url(https://example.test/x.css);</style></svg>',
      '<svg><rect fill="url(https://example.test/#x)"/></svg>',
    ]) {
      assert.strictEqual(run.brandLogo({ PPI_BRAND_LOGO: svg }), '', svg);
    }
    const real = require('node:fs').readFileSync(path.join(__dirname, '..', '..', '..', 'assets', 'brand', 'ppi-8bit-sky-blue.svg'), 'utf8');
    assert.strictEqual(run.brandLogo({ PPI_BRAND_LOGO: real }), real);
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

// ------------------------------------------------------------ request guard
// A made-up Logto on 127.0.0.1:3001 that records what reaches it, and the real
// front (run.handle) on a free port, so bodies go over real sockets.
const seen = [];
const logs = [];
let frontPort;
let currentHandle = run.handle;

const startServers = async () => {
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('from logto');
    });
  });
  const front = http.createServer((req, res) => currentHandle(req, res));
  await new Promise((resolve) => upstream.listen(run.LOGTO_PORT, '127.0.0.1', resolve));
  await new Promise((resolve) => front.listen(0, '127.0.0.1', resolve));
  frontPort = front.address().port;
  const write = process.stderr.write.bind(process.stderr);
  process.stderr.write = (text, ...rest) => {
    if (String(text).startsWith('ppi-run:')) logs.push(String(text));
    else write(text, ...rest);
    return true;
  };
  return () => {
    process.stderr.write = write;
    upstream.close();
    front.close();
    upstream.closeAllConnections();
    front.closeAllConnections();
  };
};

// body: string or Buffer; chunked sends it without a Content-Length.
const send = (url, { method = 'POST', type, body, chunked = false, headers = {}, host = 'sso.example.test' } = {}) =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: frontPort, method, path: url, headers: { host, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    if (type) req.setHeader('content-type', type);
    if (body === undefined) return req.end();
    const bytes = Buffer.from(body);
    if (chunked) {
      // In pieces, so the limit is hit while reading.
      for (let i = 0; i < bytes.length; i += 64 * 1024) req.write(bytes.subarray(i, i + 64 * 1024));
      return req.end();
    }
    req.setHeader('content-length', bytes.length);
    return req.end(bytes);
  });

// Sends, and checks that Logto did or did not get it.
const expectRefused = async (status, url, options, label) => {
  const before = seen.length;
  const out = await send(url, options);
  assert.strictEqual(out.status, status, label);
  assert.strictEqual(out.body, status === 413 ? 'Payload too large\n' : 'Bad request\n', label);
  assert.strictEqual(seen.length, before, `${label}: must not reach Logto`);
};
const expectForwarded = async (url, options, label) => {
  const before = seen.length;
  const out = await send(url, options);
  assert.strictEqual(out.status, 200, label);
  assert.strictEqual(out.body, 'from logto', label);
  assert.strictEqual(seen.length, before + 1, label);
  return seen[seen.length - 1];
};

const nest = (n, open = '[', close = ']') => open.repeat(n) + close.repeat(n);
const b64 = (text) => Buffer.from(text).toString('base64url');
const jwt = (header, payload) => `${b64(header)}.${b64(payload)}.c2lnbmF0dXJl`;
const D = run.MAX_DEPTH;

const scan = (text) => run.scanJson(Buffer.from(text));

Object.assign(tests, {
  'JSON scan: ordinary bodies pass'() {
    for (const text of [
      '', '  \n', '{}', '[]', '1', '"x"', 'null',
      '{"interactionEvent":"SignIn"}',
      '{"identifier":{"type":"username","value":"fake_user"},"password":"p[a]{s}s\\"w\\\\"}',
      '{"a":[1,2,{"b":["c",{"d":null}]}],"e":"\\u00e9\\n\\/"}',
      '{"a":"]]]}}}"}', // closing brackets in a string are not nesting
      '{"a":"x\\"]]]"}', // nor after an escaped quote
      nest(D), nest(D, '{"a":', '}'),
      '{"emoji":"\u{1F600} é"}',
    ]) assert.strictEqual(scan(text), '', text.slice(0, 80));
  },
  'JSON scan: too deep is refused, even when malformed or in a string'() {
    assert.strictEqual(scan(nest(D + 1)), 'deep');
    assert.strictEqual(scan('{"a":'.repeat(D + 1) + '1' + '}'.repeat(D + 1)), 'deep');
    assert.strictEqual(scan('['.repeat(100000)), 'deep', 'malformed and deep: deep first');
    assert.strictEqual(scan('[{"a":' + '['.repeat(D + 5) + 'x'), 'deep');
    // A string that is JSON parsed again later (oidc-provider's `claims`).
    assert.strictEqual(scan(`{"claims":"${'['.repeat(D + 1)}"}`), 'deep');
    assert.strictEqual(scan(`{"claims":"${'\\u005B'.repeat(D + 1)}"}`), 'deep', 'escaped brackets count');
    assert.strictEqual(scan(`{"claims":"${'['.repeat(D)}"}`), '');
    // A JWT whose header is deep (jose parses it).
    assert.strictEqual(scan(`{"id_token_hint":"${jwt(nest(D + 1), '{}')}"}`), 'deep');
  },
  'JSON scan: malformed is refused'() {
    for (const text of [
      '[1,2', '{"a":1', '[1}', '{]', ']', '{"a":1}}', '"abc', '{"a":"b}',
      '"\\x"', '"\\u12G4"', '"\\u12"', '"a\nb"', '"a\tb"', '"\\', 'a\u0000b', '{"a":"\u0000"}',
    ]) assert.strictEqual(scan(text), 'malformed', JSON.stringify(text));
  },
  'bracket depth of values, and JWTs inside them'() {
    assert.strictEqual(run.bracketDepth(''), 0);
    assert.strictEqual(run.bracketDepth('a]]][[b]'), 2);
    assert.strictEqual(run.bracketDepth('{"id_token":{"email":null}}'), 2);
    assert.strictEqual(run.valueTooDeep(nest(D)), false);
    assert.strictEqual(run.valueTooDeep(nest(D + 1)), true);
    assert.strictEqual(run.valueTooDeep(jwt('{"alg":"RS256","typ":"JWT"}', '{"sub":"fake","aud":["a","b"]}')), false);
    assert.strictEqual(run.valueTooDeep(jwt(nest(D + 1), '{}')), true, 'deep header');
    assert.strictEqual(run.valueTooDeep(jwt('{"alg":"RS256"}', nest(D + 1))), true, 'deep payload');
    const inner = jwt(nest(D + 1), '{}');
    assert.strictEqual(run.valueTooDeep(jwt('{"alg":"RS256"}', `{"id_token_hint":"${inner}"}`)), true, 'JWT in a request object');
    const jwe = [b64('{"alg":"RSA-OAEP","enc":"A256GCM"}'), b64('key'), b64('iv'), b64(nest(D + 1)), b64('tag')].join('.');
    assert.strictEqual(run.valueTooDeep(jwe), false, 'JWE ciphertext is not JSON text');
    assert.strictEqual(run.valueTooDeep('sso.example.test'), false);
  },
  'query, form and header values'() {
    assert.strictEqual(run.paramsTooDeep('client_id=x&scope=openid+profile&claims=%7B%22id_token%22%3A%7B%7D%7D'), false);
    assert.strictEqual(run.paramsTooDeep(`claims=${encodeURIComponent(nest(D + 1))}`), true);
    assert.strictEqual(run.paramsTooDeep(`a=1&a=${'%5B'.repeat(D + 1)}`), true, 'repeated names');
    assert.strictEqual(run.paramsTooDeep(`${'%7B'.repeat(D + 1)}=1`), true, 'names too');
    assert.strictEqual(run.paramsTooDeep(`id_token_hint=${jwt(nest(D + 1), '{}')}`), true);
    assert.strictEqual(run.headersTooDeep({ authorization: `Bearer ${jwt('{"alg":"ES256"}', '{"sub":"x"}')}` }), false);
    assert.strictEqual(run.headersTooDeep({ authorization: `Bearer ${jwt(nest(D + 1), '{}')}` }), true);
    assert.strictEqual(run.headersTooDeep({ authorization: `DPoP ${jwt('{}', '{}')}`, dpop: jwt('{}', nest(D + 1)) }), true);
    assert.strictEqual(run.headersTooDeep({ authorization: 'Basic ZmFrZTpzZWNyZXQ=' }), false);
  },
  'body kinds, encodings and charsets'() {
    const h = (type, more = {}) => ({ 'content-type': type, 'content-length': '5', ...more });
    assert.strictEqual(run.bodyKind(h('application/json; charset=utf-8')), 'json');
    assert.strictEqual(run.bodyKind(h('Application/Merge-Patch+JSON')), 'json');
    assert.strictEqual(run.bodyKind(h('application/csp-report')), 'json');
    assert.strictEqual(run.bodyKind(h('application/x-www-form-urlencoded')), 'form');
    assert.strictEqual(run.bodyKind(h('multipart/form-data; boundary=x')), '');
    assert.strictEqual(run.bodyKind({ 'content-length': '5' }), '');
    assert.strictEqual(run.bodyKind({ 'content-type': 'application/json' }), '', 'no body');
    assert.strictEqual(run.bodyKind({ 'content-type': 'application/json', 'content-length': '0' }), '');
    assert.strictEqual(run.bodyKind({ 'content-type': 'application/json', 'transfer-encoding': 'chunked' }), 'json');
    assert.strictEqual(run.plainBytes(h('application/json')), true);
    assert.strictEqual(run.plainBytes(h('application/json; charset="UTF-8"')), true);
    assert.strictEqual(run.plainBytes(h('application/json; charset=utf8', { 'content-encoding': 'identity' })), true);
    assert.strictEqual(run.plainBytes(h('application/json; charset=utf-16le')), false);
    assert.strictEqual(run.plainBytes(h('application/json; charset=utf-8; charset=utf-16')), false);
    assert.strictEqual(run.plainBytes(h('application/json', { 'content-encoding': 'gzip' })), false);
  },
  async 'normal requests reach Logto unchanged'() {
    const json = JSON.stringify({ identifier: { type: 'username', value: 'fake_user' }, password: 'not-a-real-one' });
    let got = await expectForwarded('/api/experience/verification/password', { type: 'application/json', body: json }, 'json');
    assert.strictEqual(got.body.toString(), json);
    assert.strictEqual(got.headers['content-length'], String(Buffer.byteLength(json)));
    got = await expectForwarded('/api/experience', { method: 'PUT', type: 'application/json', body: json, chunked: true }, 'chunked json');
    assert.strictEqual(got.body.toString(), json);
    assert.strictEqual(got.headers['content-length'], String(Buffer.byteLength(json)));
    assert.strictEqual(got.headers['transfer-encoding'], undefined);
    const form = 'grant_type=authorization_code&code=abc&code_verifier=xyz&claims=%7B%22id_token%22%3A%7B%7D%7D';
    got = await expectForwarded('/oidc/token', { type: 'application/x-www-form-urlencoded', body: form }, 'form');
    assert.strictEqual(got.body.toString(), form);
    got = await expectForwarded(`/oidc/auth?client_id=x&scope=openid&state=s&id_token_hint=${jwt('{"alg":"RS256"}', '{"sub":"x"}')}`, { method: 'GET' }, 'GET');
    assert.strictEqual(got.body.length, 0);
    const big = `{"customCss":"${'a'.repeat(run.JSON_LIMIT - 16)}"}`;
    assert.strictEqual(Buffer.byteLength(big), run.JSON_LIMIT);
    got = await expectForwarded('/api/sign-in-exp', { method: 'PATCH', type: 'application/json', body: big }, 'JSON at the limit');
    assert.strictEqual(got.body.length, run.JSON_LIMIT);
    const upload = Buffer.alloc(run.JSON_LIMIT * 2, 0x5b); // '[' bytes, but multipart: Logto does not JSON-parse it
    got = await expectForwarded('/api/user-assets', { type: 'multipart/form-data; boundary=x', body: upload }, 'multipart streams');
    assert.ok(got.body.equals(upload));
  },
  async 'deep, huge and malformed requests are refused before Logto'() {
    const json = { type: 'application/json' };
    await expectRefused(400, '/api/experience', { ...json, method: 'PUT', body: nest(D + 1) }, 'deep');
    await expectRefused(400, '/api/experience', { ...json, method: 'PUT', body: '['.repeat(200000) }, 'deep and malformed');
    await expectRefused(400, '/api/experience', { ...json, method: 'PUT', body: '{"interactionEvent":"SignIn"' }, 'malformed');
    await expectRefused(400, '/api/experience', { type: 'application/vnd.api+json', body: nest(D + 1) }, '+json type');
    await expectRefused(413, '/api/experience', { ...json, body: `"${'a'.repeat(run.JSON_LIMIT)}"` }, 'huge, by Content-Length');
    await expectRefused(413, '/api/experience', { ...json, body: `"${'a'.repeat(run.JSON_LIMIT * 4)}"`, chunked: true }, 'huge, streamed');
    await expectRefused(400, '/api/experience', { ...json, body: '{}', headers: { 'content-encoding': 'gzip' } }, 'compressed');
    await expectRefused(400, '/api/experience', { type: 'application/json; charset=utf-16le', body: '{}' }, 'other charset');
    const formType = { type: 'application/x-www-form-urlencoded' };
    await expectRefused(400, '/oidc/token', { ...formType, body: `grant_type=x&claims=${encodeURIComponent(nest(D + 1))}` }, 'deep form value');
    await expectRefused(413, '/oidc/token', { ...formType, body: `a=${'b'.repeat(run.FORM_LIMIT)}` }, 'huge form');
    await expectRefused(400, `/oidc/auth?client_id=x&claims=${encodeURIComponent(nest(D + 1))}`, { method: 'GET' }, 'deep query value');
    await expectRefused(400, `/oidc/auth?client_id=x&request=${jwt('{"alg":"none"}', nest(D + 1))}`, { method: 'GET' }, 'deep request object');
    await expectRefused(400, '/oidc/me', { method: 'GET', headers: { authorization: `Bearer ${jwt(nest(D + 1), '{}')}` } }, 'deep Bearer token');
  },
  async 'refusals log the reason only'() {
    logs.length = 0;
    await expectRefused(400, '/api/experience?login_hint=fake%40example.com', { type: 'application/json', body: `{"marker-xyz":${nest(D + 1)}}` }, 'deep');
    await expectRefused(413, '/api/experience', { type: 'application/json', body: `"marker-xyz${'a'.repeat(run.JSON_LIMIT)}"`, chunked: true }, 'huge');
    assert.deepStrictEqual(logs, ['ppi-run: request refused (deep)\n', 'ppi-run: request refused (large)\n']);
  },
  async 'the admin service is guarded too'() {
    const keys = Object.keys(require.cache).filter((k) => k.endsWith(path.join('runtime', 'run.js')));
    for (const k of keys) delete require.cache[k];
    process.env.PPI_ROLE = 'admin';
    const admin = require(path.join(__dirname, '..', 'runtime', 'run.js'));
    currentHandle = admin.handle;
    try {
      await expectRefused(400, '/api/configs', { method: 'PATCH', type: 'application/json', body: nest(D + 1), host: 'super-sso.example.test' }, 'admin deep');
      await expectForwarded('/api/configs', { method: 'PATCH', type: 'application/json', body: '{"a":[1]}', host: 'super-sso.example.test' }, 'admin normal');
    } finally {
      currentHandle = run.handle;
      process.env.PPI_ROLE = 'core';
    }
  },
});

const main = async () => {
  const stopServers = await startServers();
  let failed = 0;
  for (const [name, test] of Object.entries(tests)) {
    try {
      await test();
      console.log(`ok   ${name}`);
    } catch (error) {
      failed += 1;
      console.log(`FAIL ${name}\n${error.message}`);
    }
  }
  stopServers();
  if (failed) process.exit(1);
  console.log(`${Object.keys(tests).length} passed`);
};
main();
