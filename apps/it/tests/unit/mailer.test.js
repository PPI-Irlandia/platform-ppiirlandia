// server/mailer.js is a copy of Blast Mail's (apps/blast/server/mailer.js):
// this fails when the two differ in more than the client name and the
// List-Unsubscribe header. Then the copy against Blast Mail's fake SMTP
// relay; every way a batch can stop is tested there.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';

import { compose, createMailer } from '../../server/mailer.js';
import { startFakeSmtp } from '../../../blast/tests/e2e/fake-smtp.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const LOGIN = { user: 'fake-login@example.test', pass: 'fake-smtp-key' };
const FAST = Object.freeze({ connectionTimeout: 1_000, greetingTimeout: 1_000, socketTimeout: 400 });
let smtp;

before(async () => { smtp = await startFakeSmtp(LOGIN); });
after(() => smtp.close());

test('the same code as Blast Mail', () => {
  const once = (text, from, to) => {
    assert.equal(text.split(from).length, 2, `Blast Mail's mailer has once: ${from}`);
    return text.replace(from, () => to);
  };
  let blast = read('../../../blast/server/mailer.js');
  blast = once(blast, "CLIENT_NAME = 'blast.ppiirlandia.com'", "CLIENT_NAME = 'it.ppiirlandia.com'");
  const header = /    headers: \{\n(?:      .*\n)+    \},\n/.exec(blast)?.[0] ?? '';
  assert.match(header, /List-Unsubscribe/);
  assert.equal(header.split('\n').filter((l) => l.includes("': `")).length, 1, 'that header only');
  blast = once(blast, header, '');
  const own = read('../../server/mailer.js');
  const at = own.indexOf('//\n') + 3;
  assert.match(own.slice(0, at), /^(?:\/\/.*\n)+$/);
  assert.equal(own.slice(at), blast);
  const version = (app) => JSON.parse(read(`../../../${app}/package.json`)).dependencies.nodemailer;
  assert.equal(version('it'), version('blast'));
});

test('the message: from noreply, reply-to the PPI inbox, one To, no list header, text and HTML', async () => {
  const raw = (await compose({ to: 'budi@example.test', subject: 'Halo', html: '<p>Halo</p>', text: 'Halo' })).toString('utf8');
  const head = raw.slice(0, raw.indexOf('\r\n\r\n'));
  assert.match(head, /^From: PPI Irlandia <noreply@ppiirlandia\.com>$/m);
  assert.match(head, /^To: budi@example\.test$/m);
  assert.match(head, /^Reply-To: ppi\.irlandia@ppi\.id$/m);
  assert.match(head, /^Content-Type: multipart\/alternative;/m);
  assert.doesNotMatch(head, /^(?:Cc|Bcc|List-Unsubscribe):/im);
  assert.match(raw, /Content-Type: text\/plain/);
  assert.match(raw, /Content-Type: text\/html/);
});

test('sent, refused, no reply, and a wrong key', async () => {
  const list = async (...to) => Promise.all(to.map(async (address) => ({ to: address, raw: await compose({ to: address, subject: 'Halo', html: '<p>Halo</p>', text: 'Halo' }) })));
  const send = async (pass, ...to) => {
    const mailer = createMailer({ host: '127.0.0.1', port: smtp.port, requireTLS: false, ...LOGIN, pass }, { timeouts: FAST });
    const batch = await mailer.sendAll(await list(...to), Date.now() + 30_000);
    return [batch.unavailable, batch.results.map((r) => [r.status, r.error])];
  };
  assert.deepEqual(await send(LOGIN.pass, 'a@example.test', 'refuse550x@example.test', 'silentx@example.test', 'd@example.test'),
    [false, [['sent', null], ['failed', 'smtp-550'], ['uncertain', 'timeout'], ['release', null]]]);
  assert.deepEqual(smtp.messages.map((m) => m.to), [['a@example.test']]);
  assert.deepEqual(await send('wrong', 'a@example.test'), [true, [['release', null]]]);
});
