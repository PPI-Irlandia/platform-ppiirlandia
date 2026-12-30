// The sign-up alert to Discord: signed Logto requests only, one message per
// account, only for accounts waiting for verification, no personal data in
// the message or the log, never a second try. Fake Logto, Neon and Discord;
// made-up people only.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';

import { startServer } from '../../server/server.js';
import { alertMessage, createSignupAlert, signatureOk, verifierRoleId } from '../../server/signup-alert.js';
import { FakeLogto, FakeStore, SETTINGS, setup } from './fakes.js';

const KEY = 'fakeHookSigningKey0123456789abcd';
const DISCORD = 'https://discord.com/api/webhooks/123456789012345678/fake-token-abcdefghijklmnopqrstuvwxyz0123';
const ROLE = '1585396008182091857';

const sign = (body, key = KEY) => createHmac('sha256', key).update(body).digest('hex');

/** A User.Data.Updated request as Logto 1.47 sends it (made-up account). */
function payload(id, customData = { noticeRead: { version: 'v1.5', at: '2026-12-01T10:00:00.000Z' } }, over = {}) {
  return Buffer.from(JSON.stringify({
    event: 'User.Data.Updated',
    createdAt: '2026-12-01T10:00:00.000Z',
    hookId: 'fakehook0001',
    deliveryId: 'fakedelivery0001',
    path: '/my-account',
    method: 'PATCH',
    status: 200,
    params: {},
    data: { id, username: null, primaryEmail: `${id}@tcd.ie`, primaryPhone: null, name: `Fake ${id}`, avatar: null, customData, identities: {}, profile: {} },
    ...over,
  }));
}

function harness({ discordStatus = 204, discordThrows = false } = {}) {
  const logto = new FakeLogto();
  const store = new FakeStore();
  const logged = [];
  const posts = [];
  const fetchImpl = async (url, init) => {
    posts.push({ url, init });
    if (discordThrows) throw new Error(`connect failed to ${url}`);
    return new Response(null, { status: discordStatus });
  };
  const alert = createSignupAlert({
    signingKey: KEY, discordUrl: DISCORD, roleId: ROLE, panelUrl: 'https://it.example.com',
    logto, store, log: (event, fields) => logged.push({ event, ...fields }), fetchImpl,
  });
  const send = (body, signature = sign(body)) => alert.handle(body, signature);
  return { logto, store, logged, posts, send };
}

test('the role ID in discord.json is the verifiers\' role', () => {
  const config = JSON.parse(readFileSync(new URL('../../server/discord.json', import.meta.url), 'utf8'));
  assert.deepEqual(config, { verifierRoleId: ROLE });
  assert.equal(verifierRoleId(config), ROLE);
  for (const bad of [{}, { verifierRoleId: 1585396008182091857 }, { verifierRoleId: '123' }, { verifierRoleId: '<@&1585396008182091857>' }, null]) {
    assert.throws(() => verifierRoleId(bad), /verifierRoleId/);
  }
});

test('the message: only the role, fixed text and the panel link', () => {
  assert.deepEqual(alertMessage(ROLE, 'https://it.ppiirlandia.com'), {
    content: '<@&1585396008182091857> 🆕 **Pendaftar baru menunggu verifikasi**\nLihat di Panel IT: https://it.ppiirlandia.com',
    allowed_mentions: { parse: [], roles: ['1585396008182091857'] },
  });
});

test('signature: HMAC-SHA256 hex of the raw body', () => {
  const body = payload('newbie000001');
  assert.equal(signatureOk(KEY, body, sign(body)), true);
  assert.equal(signatureOk(KEY, body, sign(body).toUpperCase()), false);
  assert.equal(signatureOk(KEY, body, sign(body, 'another-key-0123456789')), false);
  assert.equal(signatureOk(KEY, Buffer.concat([body, Buffer.from(' ')]), sign(body)), false);
  assert.equal(signatureOk(KEY, body, undefined), false);
  assert.equal(signatureOk(KEY, body, 'abc'), false);
  assert.equal(signatureOk(KEY, body, ['x']), false);
});

test('first activation of an account waiting for verification: one post, exact message', async () => {
  const h = harness();
  h.logto.add('newbie000001');
  assert.equal(await h.send(payload('newbie000001')), 204);
  assert.equal(h.posts.length, 1);
  const { url, init } = h.posts[0];
  assert.equal(url, DISCORD);
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'error');
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(init.body), {
    content: '<@&1585396008182091857> 🆕 **Pendaftar baru menunggu verifikasi**\nLihat di Panel IT: https://it.example.com',
    allowed_mentions: { parse: [], roles: [ROLE] },
  });
  for (const word of ['newbie000001', 'Fake', '@tcd.ie', 'tcd']) assert.ok(!init.body.includes(word), word);
  assert.deepEqual([...h.store.signupAlerts], ['newbie000001']);
  assert.deepEqual(h.logged, [{ event: 'signup_alert_sent' }]);
});

test('later saves of the same account: no second post', async () => {
  const h = harness();
  h.logto.add('newbie000001');
  await h.send(payload('newbie000001'));
  assert.equal(await h.send(payload('newbie000001')), 204);
  assert.equal(await h.send(payload('newbie000001', { noticeRead: { version: 'v1.6', at: '2027-01-01T00:00:00.000Z' } })), 204);
  assert.equal(h.posts.length, 1);
});

test('the alert and the list "Menunggu verifikasi" agree: same accounts, whatever was saved', async () => {
  const saved = [
    {}, null, { noticeRead: null }, { noticeRead: 'yes' }, { noticeRead: true }, { noticeRead: {} }, { noticeRead: [] },
    { noticeRead: { version: 'v1.5' } }, { noticeRead: { version: '1.12' }, display: 'x' }, { noticeRead: { version: '1.12' }, display: { expectedGraduation: 'x' } },
  ];
  const h = harness();
  const { logto, panel } = setup();
  const alerted = [];
  for (const [i, customData] of saved.entries()) {
    for (const roles of [[], ['student']]) {
      const id = `newbie${String(i).padStart(5, '0')}${roles.length}`;
      logto.add(id, { customData, roles });
      h.logto.add(id, { roles });
      const before = h.posts.length;
      assert.equal(await h.send(payload(id, customData)), 204);
      if (h.posts.length > before) alerted.push(id);
    }
  }
  assert.equal(alerted.length, 5);
  assert.deepEqual((await panel.pending()).map((p) => p.userId).sort(), alerted.sort());
});

test('Logto sends the request twice: one post, listed once', async () => {
  const h = harness();
  const { logto, panel } = setup();
  const customData = { noticeRead: { version: '1.12' } };
  for (const l of [logto, h.logto]) l.add('newbie000001', { customData });
  await Promise.all([h.send(payload('newbie000001', customData)), h.send(payload('newbie000001', customData))]);
  assert.equal(h.posts.length, 1);
  assert.equal((await panel.pending()).length, 1);
});

test('no post: bad signature, other event, not activated, has a role, account gone', async () => {
  const h = harness();
  h.logto.add('newbie000001');
  h.logto.add('verified0001', { roles: ['student'] });
  const body = payload('newbie000001');
  assert.equal(await h.send(body, null), 401);
  assert.equal(await h.send(body, sign(body, 'wrong-key-0123456789')), 401);
  assert.equal(await h.send(Buffer.from('not json'), sign(Buffer.from('not json'))), 400);
  assert.equal(await h.send(payload('newbie000001', undefined, { event: 'User.Created' })), 204);
  assert.equal(await h.send(payload('newbie000001', {})), 204);
  assert.equal(await h.send(payload('newbie000001', { noticeRead: 'yes' })), 204);
  assert.equal(await h.send(payload('newbie000001', { noticeRead: null })), 204);
  assert.equal(await h.send(payload('../users/x', undefined)), 204);
  assert.equal(await h.send(payload('verified0001')), 204);
  assert.equal(await h.send(payload('deleted00001')), 204);
  assert.equal(h.posts.length, 0);
  assert.equal(h.store.signupAlerts.size, 0);
  assert.deepEqual(h.logged, [{ event: 'signup_hook_refused', reason: 'signature' }, { event: 'signup_hook_refused', reason: 'signature' }]);
});

test('Logto or Neon unreachable: 503 before claiming, so Logto\'s retry still alerts once', async () => {
  const h = harness();
  h.logto.add('newbie000001');
  h.logto.rolesOf = async () => { throw Object.assign(new Error('fake Logto down'), { kind: 'unavailable' }); };
  assert.equal(await h.send(payload('newbie000001')), 503);
  assert.equal(h.store.signupAlerts.size, 0);
  delete h.logto.rolesOf;
  h.store.claimFails = true;
  assert.equal(await h.send(payload('newbie000001')), 503);
  h.store.claimFails = false;
  assert.equal(h.posts.length, 0);
  assert.equal(await h.send(payload('newbie000001')), 204);
  assert.equal(await h.send(payload('newbie000001')), 204);
  assert.equal(h.posts.length, 1);
  assert.deepEqual(h.logged.map((l) => l.event), ['signup_hook_unavailable', 'signup_hook_unavailable', 'signup_alert_sent']);
});

test('Discord down or refusing: 204 anyway, one try only, the URL never logged', async () => {
  for (const options of [{ discordStatus: 500 }, { discordStatus: 429 }, { discordStatus: 404 }, { discordThrows: true }]) {
    const h = harness(options);
    h.logto.add('newbie000001');
    assert.equal(await h.send(payload('newbie000001')), 204);
    assert.equal(await h.send(payload('newbie000001')), 204);
    assert.equal(h.posts.length, 1, JSON.stringify(options));
    assert.deepEqual(h.logged, [options.discordThrows ? { event: 'signup_alert_failed', reason: 'no_answer' } : { event: 'signup_alert_failed', status: options.discordStatus }]);
    const text = JSON.stringify(h.logged);
    for (const secret of ['fake-token', 'discord.com', 'newbie000001', KEY]) assert.ok(!text.includes(secret), secret);
  }
});

test('a Discord that does not answer is given up after the timeout', async () => {
  const logto = new FakeLogto();
  logto.add('newbie000001');
  const logged = [];
  const alert = createSignupAlert({
    signingKey: KEY, discordUrl: DISCORD, roleId: ROLE, panelUrl: 'https://it.example.com', logto, store: new FakeStore(),
    log: (event, fields) => logged.push({ event, ...fields }),
    timeoutMs: 50,
    fetchImpl: (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))),
  });
  const body = payload('newbie000001');
  assert.equal(await alert.handle(body, sign(body)), 204);
  assert.deepEqual(logged, [{ event: 'signup_alert_failed', reason: 'no_answer' }]);
});

// ------------------------------------------------------------ the route --
let server;
let base;
let h;
const logged = [];

before(async () => {
  h = harness();
  h.logto.add('newbie000001');
  const fake = setup();
  const alert = createSignupAlert({
    signingKey: KEY, discordUrl: DISCORD, roleId: ROLE, panelUrl: SETTINGS.publicUrl, logto: h.logto, store: h.store,
    log: (event, fields) => logged.push({ event, ...fields }),
    fetchImpl: async (url, init) => { h.posts.push({ url, init }); return new Response(null, { status: 204 }); },
  });
  const files = { html: Buffer.from('<!doctype html>'), css: Buffer.from(''), js: Buffer.from('') };
  server = startServer({ settings: SETTINGS, panel: fake.panel, files, signupAlert: alert, log: (event, fields) => logged.push({ event, ...fields }) });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

const hook = (body, signature = sign(body), extra = {}) => fetch(`${base}/hooks/logto`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'logto-signature-sha-256': signature, ...extra },
  body,
});

test('POST /hooks/logto: signed request posts once, no gate, no cookies', async () => {
  const res = await hook(payload('newbie000001'));
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await hook(payload('newbie000001'))).status, 204);
  assert.equal(h.posts.length, 1);
});

test('POST /hooks/logto: wrong signature 401, other methods 405, too large 413', async () => {
  const body = payload('newbie000001');
  assert.equal((await hook(body, sign(body, 'wrong-key-0123456789'))).status, 401);
  const get = await fetch(`${base}/hooks/logto`);
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');
  const big = Buffer.alloc(70 * 1024, 'a');
  assert.equal((await hook(big)).status, 413);
});

test('without the alert set up, /hooks/logto is not there', async () => {
  const fake = setup();
  const other = startServer({ settings: SETTINGS, panel: fake.panel, files: { html: Buffer.from(''), css: Buffer.from(''), js: Buffer.from('') }, log: () => {} });
  await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${other.address().port}/hooks/logto`;
    const body = payload('newbie000001');
    assert.equal((await fetch(url)).status, 404);
    assert.notEqual((await fetch(url, { method: 'POST', body, headers: { 'logto-signature-sha-256': sign(body) } })).status, 204);
  } finally {
    await new Promise((resolve) => other.close(resolve));
  }
});
