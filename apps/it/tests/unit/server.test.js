// Routes, security headers and the request rules of the IT panel's server.
// Fake Logto and Neon (fakes.js); made-up people only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';

import { FONT_FILES, ICON_FILES, LOADER_COLOURS, LOGO_CSP, LOGO_PATH, loadAssets } from '../../server/assets.js';
import { startServer } from '../../server/server.js';
import { pendataan, SETTINGS, setup, token } from './fakes.js';

const files = {
  html: Buffer.from('<!doctype html><title>fake panel</title>'),
  css: Buffer.from('body{}'),
  js: Buffer.from('console.log(1)'),
  favicon: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>'),
};
// The real design foundation files from assets/ui/ and the official logo.
const assets = loadAssets(new URL('../../../../assets/ui/', import.meta.url), new URL('../../../../assets/brand/', import.meta.url));

let server;
let base;
let fake;
const logged = [];

before(async () => {
  fake = setup();
  fake.logto.add('newbie000001', { customData: pendataan() });
  fake.store.member('newbie000001');
  fake.logto.add('creator00001', { name: 'Fake Sari', email: 'sari@example.com' });
  fake.store.link('rapat-umum', { creatorId: 'creator00001', target: 'https://example.com/agenda-rapat' });
  fake.logto.add('fake-owner01', { name: 'Fake Dewi', email: 'dewi@example.com', roles: ['alumni'] });
  fake.store.member('fake-owner01');
  fake.store.treePage('fake-dewi', { kind: 'personal', ownerId: 'fake-owner01', displayName: 'Dewi Fiktif' });
  fake.store.treeName('fake-ppi');
  fake.store.treeName('admin', { kind: 'system' });
  server = startServer({ settings: SETTINGS, panel: fake.panel, files, assets, log: (event, fields) => logged.push({ event, ...fields }) });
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
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'/, path);
    assert.match(csp, /font-src 'self'(;|$)/, path);
    assert.ok(!csp.includes('unsafe'), path);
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
  assert.equal((await fetch(`${base}${LOGO_PATH}`, { method: 'POST' })).status, 405);
});

test('pages allow fonts from this site only; no inline styles', async () => {
  for (const path of ['/', '/callback']) {
    const csp = (await fetch(base + path)).headers.get('content-security-policy');
    assert.match(csp, /font-src 'self'(;|$)/, path);
    assert.match(csp, /style-src 'self'(;|$)/, path);
    assert.doesNotMatch(csp, /https:\/\/fonts|data:|unsafe/, path);
  }
});

test('only the listed foundation files: anything else under /ui/ is 404', async () => {
  for (const path of [
    '/ui/', '/ui', '/ui/README.md', '/ui/fonts/SHA256SUMS', '/ui/fonts/OFL-inter.txt', '/ui/fonts/inter-500.woff2',
    '/ui/fonts/..%2fppi.css', '/ui/fonts%2finter-400.woff2', '/ui/%2e%2e/ppi.css', '/ui/icons/nope.svg', '/ui/icons/LICENSE-lucide.txt',
    '/ui/PPI.CSS', '/ui/ppi.css/', '/assets/ui/ppi.css', '/brand/ppi-logo-main.svg/', '/ui/ppi-logo-main.svg', '/brand/PPI-LOGO-MAIN.svg',
    '/assets/brand/ppi-logo-main.svg', '/brand/ppi-logo-white.svg',
  ]) {
    assert.equal((await fetch(base + path)).status, 404, path);
  }
});

test('config.json has only public Logto settings', async () => {
  const body = await (await fetch(`${base}/config.json`)).json();
  assert.deepEqual(body, { endpoint: SETTINGS.logtoEndpoint, appId: SETTINGS.appId, resource: SETTINGS.resource, platformUrl: SETTINGS.platformUrl });
});

test('unknown paths 404, wrong methods 405, plain http redirects', async () => {
  assert.equal((await fetch(`${base}/admin`)).status, 404);
  assert.equal((await fetch(`${base}/pasang`)).status, 404, 'no setup page: Logto sets up the authenticator at sign-in');
  for (const path of ['/brand/ppi-8bit-transparent.svg', '/brand/ppi-8bit-red.svg', '/brand/../server/index.js', '/assets/brand/ppi-8bit-sky-blue.svg', '/brand/ppi-8bit-sky-blue.svg/']) {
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
  for (const path of ['/api/session', '/api/pending', '/api/members', '/api/corrections', '/api/changes', '/api/links', '/api/tree-pages', '/api/tree-names', '/api/assignees', '/api/nothing']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 401, path);
    assert.equal(res.headers.get('www-authenticate'), 'Bearer');
  }
  const res = await fetch(`${base}/api/approve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 401);
  const link = await fetch(`${base}/api/link-status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(link.status, 401);
  for (const path of ['/api/page-status', '/api/reserve-name', '/api/assign-name', '/api/unreserve-name']) {
    const tree = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(tree.status, 401, path);
  }
});

test('short links: IT only, GET for the list, POST for changes', async () => {
  fake.logto.add('student00001', { roles: ['student'], totp: true });
  const notIt = { authorization: `Bearer ${await token('student00001')}` };
  assert.equal((await fetch(`${base}/api/links`, { headers: notIt })).status, 403);
  const refusedChange = await fetch(`${base}/api/link-status`, {
    method: 'POST',
    headers: { ...notIt, 'content-type': 'application/json', origin: SETTINGS.publicUrl },
    body: JSON.stringify({ disable: true, reason: 'Spam', items: [{ code: 'rapat-umum' }] }),
  });
  assert.equal(refusedChange.status, 403);
  assert.equal(fake.store.tables.links.get('rapat-umum').disabledAt, null);
  assert.equal((await fetch(`${base}/api/link-status`, { headers: await auth() })).status, 405);
  assert.equal((await fetch(`${base}/api/links`, { method: 'POST', headers: await auth() })).status, 405);
});

test('short links through the API: list, disable, enable; the log has no code, target or reason', async () => {
  const headers = await auth();
  const { links } = await (await fetch(`${base}/api/links?q=AGENDA`, { headers })).json();
  assert.deepEqual(links.map((l) => [l.code, l.creatorName, l.creatorEmail]), [['rapat-umum', 'Fake Sari', 'sari@example.com']]);
  assert.equal((await post('/api/link-status', { disable: true, reason: 'Spam', items: [{ code: 'rapat-umum' }] }, { origin: 'https://evil.example.com' })).status, 403);
  assert.equal((await post('/api/link-status', '{}', { 'content-type': 'text/plain' })).status, 415);
  const bad = await post('/api/link-status', { disable: true, reason: '', items: [{ code: 'rapat-umum' }] });
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { error: 'bad_reason' });
  const off = await post('/api/link-status', { disable: true, reason: 'Penipuan berhadiah', items: [{ code: 'rapat-umum' }] });
  assert.deepEqual(await off.json(), { results: [{ code: 'rapat-umum', result: 'ok' }] });
  const [listed] = (await (await fetch(`${base}/api/links`, { headers })).json()).links;
  assert.equal(listed.disabled, true);
  assert.equal(listed.disabledReason, 'Penipuan berhadiah');
  const on = await post('/api/link-status', { disable: false, items: [{ code: 'rapat-umum' }] });
  assert.deepEqual(await on.json(), { results: [{ code: 'rapat-umum', result: 'ok' }] });
  const { changes } = await (await fetch(`${base}/api/changes`, { headers })).json();
  assert.deepEqual(changes.slice(0, 2).map((r) => [r.action, r.linkCode, r.userId]), [['enable_link', 'rapat-umum', null], ['disable_link', 'rapat-umum', null]]);
  assert.deepEqual(logged.filter((e) => e.event === 'panel_change' && e.action === 'linkStatus'),
    [{ event: 'panel_change', action: 'linkStatus', items: 1, ok: 1 }, { event: 'panel_change', action: 'linkStatus', items: 1, ok: 1 }]);
  for (const secret of ['rapat-umum', 'agenda-rapat', 'Penipuan', 'creator00001', 'sari@example.com']) {
    assert.ok(!JSON.stringify(logged).includes(secret), `no ${secret} in the log`);
  }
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
  assert.deepEqual(await res.json(), { results: [{ userId: 'newbie000001', result: 'ok', email: 'sent' }] });
  const entry = logged.find((e) => e.event === 'panel_change' && e.action === 'approve');
  assert.deepEqual(entry, { event: 'panel_change', action: 'approve', items: 1, ok: 1 });
  assert.ok(!JSON.stringify(logged).includes('newbie000001'));
});

test('more than 10 at once is refused', async () => {
  const items = Array.from({ length: 11 }, (_, i) => ({ userId: `newbie${String(i).padStart(6, '0')}`, version: 'v0' }));
  const res = await post('/api/approve', { role: 'student', items });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'too_many' });
});

test('tree: IT only, GET for the lists, POST for changes', async () => {
  fake.logto.add('student00002', { roles: ['student'], totp: true });
  const notIt = { authorization: `Bearer ${await token('student00002')}` };
  for (const path of ['/api/tree-pages', '/api/tree-names', '/api/assignees']) {
    assert.equal((await fetch(base + path, { headers: notIt })).status, 403, path);
    assert.equal((await fetch(base + path, { method: 'POST', headers: await auth() })).status, 405, path);
  }
  const refusedChange = await fetch(`${base}/api/page-status`, {
    method: 'POST',
    headers: { ...notIt, 'content-type': 'application/json', origin: SETTINGS.publicUrl },
    body: JSON.stringify({ hide: true, reason: 'Spam', items: [{ name: 'fake-dewi' }] }),
  });
  assert.equal(refusedChange.status, 403);
  assert.equal(fake.store.tables.pages.get('fake-dewi').hiddenAt, null);
  assert.equal((await fetch(`${base}/api/reserve-name`, { headers: await auth() })).status, 405);
  assert.equal((await post('/api/reserve-name', { items: [{ name: 'fake-jahat' }] }, { origin: 'https://evil.example.com' })).status, 403);
  assert.equal(fake.store.tables.names.has('fake-jahat'), false);
});

test('tree through the API: hide, show, reserve, assign, unreserve; the log has no names, IDs or reasons', async () => {
  const headers = await auth();
  const { pages } = await (await fetch(`${base}/api/tree-pages?q=FIKTIF`, { headers })).json();
  assert.deepEqual(pages.map((p) => [p.name, p.kind, p.personName, p.personEmail, p.links]), [['fake-dewi', 'personal', 'Fake Dewi', 'dewi@example.com', 0]]);
  const bad = await post('/api/page-status', { hide: true, reason: '', items: [{ name: 'fake-dewi' }] });
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { error: 'bad_reason' });
  assert.deepEqual(await (await post('/api/page-status', { hide: true, reason: 'Penipuan berhadiah', items: [{ name: 'fake-dewi' }] })).json(),
    { results: [{ name: 'fake-dewi', result: 'ok' }] });
  const [hidden] = (await (await fetch(`${base}/api/tree-pages`, { headers })).json()).pages;
  assert.deepEqual([hidden.hidden, hidden.hiddenReason], [true, 'Penipuan berhadiah']);
  assert.deepEqual(await (await post('/api/page-status', { hide: false, items: [{ name: 'fake-dewi' }] })).json(), { results: [{ name: 'fake-dewi', result: 'ok' }] });

  const { assignees } = await (await fetch(`${base}/api/assignees?q=dewi`, { headers })).json();
  assert.deepEqual(assignees, [{ userId: 'fake-owner01', name: 'Fake Dewi', email: 'dewi@example.com', roles: ['alumni'] }]);
  assert.deepEqual(await (await post('/api/reserve-name', { items: [{ name: 'fake-ppi-baru', assigneeId: 'fake-owner01' }, { name: 'admin' }] })).json(),
    { results: [{ name: 'fake-ppi-baru', result: 'ok' }, { name: 'admin', result: 'system_name' }] });
  assert.deepEqual(await (await post('/api/assign-name', { items: [{ name: 'fake-ppi', assigneeId: 'fake-owner01' }] })).json(), { results: [{ name: 'fake-ppi', result: 'ok' }] });
  assert.deepEqual(await (await post('/api/unreserve-name', { items: [{ name: 'fake-ppi-baru' }] })).json(), { results: [{ name: 'fake-ppi-baru', result: 'ok' }] });
  const { names } = await (await fetch(`${base}/api/tree-names`, { headers })).json();
  assert.deepEqual(names.map((n) => [n.name, n.system, n.assigneeName]), [['fake-ppi', false, 'Fake Dewi'], ['admin', true, null]]);

  const { changes } = await (await fetch(`${base}/api/changes`, { headers })).json();
  assert.deepEqual(changes.slice(0, 5).map((r) => [r.action, r.treeName, r.userId]), [
    ['unreserve_name', 'fake-ppi-baru', null],
    ['assign_name', 'fake-ppi', 'fake-owner01'],
    ['reserve_name', 'fake-ppi-baru', 'fake-owner01'],
    ['unhide_page', 'fake-dewi', 'fake-owner01'],
    ['hide_page', 'fake-dewi', 'fake-owner01'],
  ]);
  for (const action of ['pageStatus', 'reserveName', 'assignName', 'unreserveName']) {
    assert.ok(logged.some((e) => e.event === 'panel_change' && e.action === action), action);
  }
  for (const secret of ['fake-dewi', 'fake-ppi', 'Penipuan', 'fake-owner01', 'dewi@example.com', 'Dewi']) {
    assert.ok(!JSON.stringify(logged).includes(secret), `no ${secret} in the log`);
  }
});
