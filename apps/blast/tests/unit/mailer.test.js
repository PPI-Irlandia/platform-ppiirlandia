// server/mailer.js against the fake SMTP relay (tests/e2e/fake-smtp.mjs):
// one message per person, and exactly where a batch stopped: sent, failed
// (a reply code: safe to try again), uncertain (no reply: never again
// automatically) or released (not handed over). Made-up addresses only.
import assert from 'node:assert/strict';
import net from 'node:net';
import { after, before, test } from 'node:test';

import { compose, createMailer, FROM_ADDRESS, REPLY_TO, STOP_CODES, TIMEOUTS } from '../../server/mailer.js';
import { startFakeSmtp } from '../e2e/fake-smtp.mjs';

const FAST = Object.freeze({ connectionTimeout: 1_000, greetingTimeout: 1_000, socketTimeout: 400 });
const LOGIN = { user: 'fake-login@example.test', pass: 'fake-smtp-key' };
let smtp;

before(async () => { smtp = await startFakeSmtp(LOGIN); });
after(() => smtp.close());

const mailer = (change = {}, options = {}) => createMailer({ host: '127.0.0.1', port: smtp.port, requireTLS: false, ...LOGIN, ...change }, { timeouts: FAST, ...options });
const messages = async (...to) => Promise.all(to.map(async (address) => ({ to: address, raw: await compose({ to: address, subject: 'Halo', html: '<p>Halo</p>', text: 'Halo' }) })));
const later = () => Date.now() + 30_000;
const statuses = (result) => result.results.map((r) => [r.to, r.status, r.error]);

test('production timeouts and stop codes', () => {
  assert.deepEqual({ ...TIMEOUTS }, { connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000 });
  assert.deepEqual([...STOP_CODES], [421, 454, 535]);
});

test('the message: from noreply, reply-to the PPI inbox, one To, no CC or BCC, BERHENTI header, text and HTML', async () => {
  const raw = (await compose({ to: 'budi@example.test', subject: 'Undangan [TES] ✓', html: '<p>Halo</p>', text: 'Halo' })).toString('utf8');
  const head = raw.slice(0, raw.indexOf('\r\n\r\n'));
  assert.match(head, /^From: PPI Irlandia <noreply@ppiirlandia\.com>$/m);
  assert.match(head, /^To: budi@example\.test$/m);
  assert.match(head, /^Reply-To: ppi\.irlandia@ppi\.id$/m);
  assert.match(head, /^List-Unsubscribe: <mailto:ppi\.irlandia@ppi\.id\?subject=BERHENTI>$/m);
  assert.match(head, /^Content-Type: multipart\/alternative;/m);
  assert.doesNotMatch(head, /^(Cc|Bcc):/im);
  assert.match(raw, /Content-Type: text\/plain/);
  assert.match(raw, /Content-Type: text\/html/);
  assert.equal(FROM_ADDRESS, 'noreply@ppiirlandia.com');
  assert.equal(REPLY_TO, 'ppi.irlandia@ppi.id');
});

test('everyone accepted: sent, one envelope recipient per message, over one connection', async () => {
  smtp.messages.length = 0;
  const before = smtp.connections();
  const result = await mailer().sendAll(await messages('a@example.test', 'b@example.test', 'c@example.test'), later());
  assert.equal(result.unavailable, false);
  assert.deepEqual(statuses(result), [['a@example.test', 'sent', null], ['b@example.test', 'sent', null], ['c@example.test', 'sent', null]]);
  assert.deepEqual(smtp.messages.map((m) => m.to), [['a@example.test'], ['b@example.test'], ['c@example.test']]);
  assert.ok(smtp.messages.every((m) => m.from === FROM_ADDRESS));
  assert.equal(smtp.connections() - before, 1);
});

test('a refusal (550): failed with its code, the session resets and the next person is sent', async () => {
  const result = await mailer().sendAll(await messages('a@example.test', 'refuse550x@example.test', 'c@example.test'), later());
  assert.deepEqual(statuses(result), [['a@example.test', 'sent', null], ['refuse550x@example.test', 'failed', 'smtp-550'], ['c@example.test', 'sent', null]]);
});

test('421 (the server stops for now): failed, the rest released', async () => {
  const result = await mailer().sendAll(await messages('a@example.test', 'refuse421x@example.test', 'c@example.test', 'd@example.test'), later());
  assert.equal(result.unavailable, false);
  assert.deepEqual(statuses(result), [['a@example.test', 'sent', null], ['refuse421x@example.test', 'failed', 'smtp-421'], ['c@example.test', 'release', null], ['d@example.test', 'release', null]]);
});

test('no reply after the message: uncertain (never sent again), the rest released', async () => {
  const result = await mailer().sendAll(await messages('a@example.test', 'silentx@example.test', 'c@example.test'), later());
  assert.equal(result.unavailable, false);
  assert.deepEqual(statuses(result), [['a@example.test', 'sent', null], ['silentx@example.test', 'uncertain', 'timeout'], ['c@example.test', 'release', null]]);
});

test('a wrong SMTP key: unavailable, the whole batch released', async () => {
  const result = await mailer({ pass: 'wrong' }).sendAll(await messages('a@example.test', 'b@example.test'), later());
  assert.equal(result.unavailable, true);
  assert.deepEqual(statuses(result), [['a@example.test', 'release', null], ['b@example.test', 'release', null]]);
});

test('nobody listening, or a server that never greets: unavailable, released', async () => {
  const closed = net.createServer();
  await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const port = closed.address().port;
  await new Promise((resolve) => closed.close(resolve));
  let result = await mailer({ port }).sendAll(await messages('a@example.test'), later());
  assert.deepEqual([result.unavailable, statuses(result)], [true, [['a@example.test', 'release', null]]]);

  const mute = await startFakeSmtp({ ...LOGIN, greeting: false });
  try {
    result = await mailer({ port: mute.port }).sendAll(await messages('a@example.test'), later());
    assert.deepEqual([result.unavailable, statuses(result)], [true, [['a@example.test', 'release', null]]]);
  } finally {
    await mute.close();
  }
});

test('out of time: a person is only started if a full socket timeout still fits', async () => {
  let clock = 0;
  const now = () => clock;
  const fakeNow = mailer({}, { now });
  // 1 000 ms left and a 400 ms socket timeout: the first two fit, then the clock jumps.
  const list = await messages('a@example.test', 'b@example.test', 'c@example.test');
  const original = list[1].raw;
  list[1] = { ...list[1], get raw() { clock = 700; return original; } };
  const result = await fakeNow.sendAll(list, 1_000);
  assert.deepEqual(statuses(result), [['a@example.test', 'sent', null], ['b@example.test', 'sent', null], ['c@example.test', 'release', null]]);
  const none = await fakeNow.sendAll(await messages('d@example.test'), 0);
  assert.deepEqual(statuses(none), [['d@example.test', 'release', null]]);
});

test('an empty batch opens no connection', async () => {
  const before = smtp.connections();
  assert.deepEqual(await mailer().sendAll([], later()), { unavailable: false, results: [] });
  assert.equal(smtp.connections(), before);
});
