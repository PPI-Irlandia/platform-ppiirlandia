// Routes, security headers and the request rules of the IT panel's server.
// Fake Logto and Neon (fakes.js); made-up people only.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { startServer } from '../../server/server.js';
import { SETTINGS, setup, token } from './fakes.js';

const files = {
  html: Buffer.from('<!doctype html><title>fake panel</title>'),
  css: Buffer.from('body{}'),
  js: Buffer.from('console.log(1)'),
  favicon: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>'),
};

let server;
let base;
let fake;
const logged = [];

before(async () => {
  fake = setup();
  fake.logto.add('newbie000001');
  fake.store.member('newbie000001');
  server = startServer({ settings: SETTINGS, panel: fake.panel, files, log: (event, fields) => logged.push({ event, ...fields }) });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

const auth = async (claims) => ({ authorization: `Bearer ${await token('itadmin00001', claims)}` });

async function post(path, body, headers = {}) {
  return fetch(base + path, {
    method: 'POST',
    headers: { ...(await auth()), 'content-type': 'application/json', origin: SETTINGS.publicUrl, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

test('pages and files carry the strict headers, no cookies', async () => {
  for (const path of ['/', '/callback', '/app.js', '/style.css', '/config.json', '/brand/ppi-8bit-sky-blue.svg']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'self'(;|$)/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /img-src 'self'(;|$)/);
    assert.ok(csp.includes(`connect-src 'self' ${SETTINGS.logtoEndpoint}`));
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('set-cookie'), null);
  }
});

test('config.json has only public Logto settings', async () => {
  const body = await (await fetch(`${base}/config.json`)).json();
  assert.deepEqual(body, { endpoint: SETTINGS.logtoEndpoint, appId: SETTINGS.appId, resource: SETTINGS.resource, platformUrl: SETTINGS.platformUrl });
});

test('unknown paths 404, wrong methods 405, plain http redirects', async () => {
  assert.equal((await fetch(`${base}/admin`)).status, 404);
  assert.equal((await fetch(`${base}/pasang`)).status, 404, 'no setup page: Logto sets up the authenticator at sign-in');
  for (const path of ['/brand/ppi-8bit-coral.svg', '/brand/../server/index.js', '/assets/brand/ppi-8bit-sky-blue.svg', '/brand/ppi-8bit-sky-blue.svg/']) {
    assert.equal((await fetch(`${base}${path}`)).status, 404, path);
  }
  const favicon = await fetch(`${base}/brand/ppi-8bit-sky-blue.svg`);
  assert.equal(favicon.headers.get('content-type'), 'image/svg+xml');
  assert.equal(await favicon.text(), files.favicon.toString());
  assert.equal((await fetch(`${base}/api/approve`)).status, 405);
  assert.equal((await fetch(`${base}/`, { method: 'POST' })).status, 405);
  const res = await fetch(`${base}/`, { headers: { 'x-forwarded-proto': 'http' }, redirect: 'manual' });
  assert.equal(res.status, 301);
  assert.equal(res.headers.get('location'), `${SETTINGS.publicUrl}/`);
});

test('every /api route needs a token, even unknown ones', async () => {
  for (const path of ['/api/session', '/api/pending', '/api/members', '/api/corrections', '/api/changes', '/api/nothing']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 401, path);
    assert.equal(res.headers.get('www-authenticate'), 'Bearer');
  }
  const res = await fetch(`${base}/api/approve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 401);
});

test('a token from a sign-in without the authenticator app is refused', async () => {
  const res = await fetch(`${base}/api/session`, { headers: await auth({ acr: 'urn:logto:acr:1fa' }) });
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'mfa_required', enrolled: true });
});

test('lists for a signed-in IT member', async () => {
  const headers = await auth();
  const pending = await (await fetch(`${base}/api/pending`, { headers })).json();
  assert.deepEqual(pending.pending.map((p) => p.userId), ['newbie000001']);
  const members = await (await fetch(`${base}/api/members?q=newbie`, { headers })).json();
  assert.equal(members.members.length, 1);
  assert.equal((await fetch(`${base}/api/changes?user=bad%20id`, { headers })).status, 400);
});

test('changes: JSON only, same origin only, small bodies only', async () => {
  assert.equal((await post('/api/approve', '{}', { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await post('/api/approve', '{}', { origin: 'https://evil.example.com' })).status, 403);
  assert.equal((await post('/api/approve', '{not json')).status, 400);
  const big = JSON.stringify({ role: 'student', items: [], pad: 'x'.repeat(20_000) });
  const res = await post('/api/approve', big);
  assert.equal(res.status, 413);
  assert.deepEqual(await res.json(), { error: 'too_large' });
  // Without Content-Length (chunked), the limit is counted while reading.
  const chunks = new ReadableStream({
    start(controller) {
      for (let i = 0; i < 5; i += 1) controller.enqueue(new TextEncoder().encode('x'.repeat(5000)));
      controller.close();
    },
  });
  const streamed = await fetch(`${base}/api/approve`, {
    method: 'POST',
    headers: { ...(await auth()), 'content-type': 'application/json', origin: SETTINGS.publicUrl },
    body: chunks,
    duplex: 'half',
  });
  assert.equal(streamed.status, 413);
});

test('approve through the API: result per item, log without IDs', async () => {
  const pending = await (await fetch(`${base}/api/pending`, { headers: await auth() })).json();
  const res = await post('/api/approve', { role: 'student', items: [{ userId: 'newbie000001', version: pending.pending[0].version }] });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { results: [{ userId: 'newbie000001', result: 'ok' }] });
  const entry = logged.find((e) => e.event === 'panel_change');
  assert.deepEqual(entry, { event: 'panel_change', action: 'approve', items: 1, ok: 1 });
  assert.ok(!JSON.stringify(logged).includes('newbie000001'));
});

test('more than 10 at once is refused', async () => {
  const items = Array.from({ length: 11 }, (_, i) => ({ userId: `newbie${String(i).padStart(6, '0')}`, version: 'v0' }));
  const res = await post('/api/approve', { role: 'student', items });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'too_many' });
});
