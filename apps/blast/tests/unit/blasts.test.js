// server/blasts.js with the in-memory store and a fake mailer: inputs are
// checked again, the stop list keeps only keyed fingerprints, a person gets
// at most one email per blast, and the daily limit holds. Made-up data only.
import assert from 'node:assert/strict';
import test from 'node:test';

import { BATCH_SIZE, BlastError, checkId, createBlasts, DAILY_LIMIT, fingerprint, sqlError } from '../../server/blasts.js';
import { SQL_ERRORS } from '../../server/store.js';
import { EMAIL, fakeMailer, fakeStore, MEMBERS, SETTINGS, STOP_KEY } from './fakes.js';

const BOARD = 'fakeboard01';
const IT = 'fakeit00001';

function setup({ decide, limit, members } = {}) {
  const store = fakeStore({ limit, members });
  const mailer = fakeMailer(decide);
  const logged = [];
  const blasts = createBlasts({ store, mailer, stopKey: STOP_KEY, publicUrl: SETTINGS.publicUrl, errors: SQL_ERRORS, log: (event, fields) => logged.push({ event, ...fields }) });
  return { store, mailer, blasts, logged };
}

const people = (n, prefix = 'orang') => Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(4, '0')}@example.test`);

async function refused(promise, status, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof BlastError, error);
    assert.deepEqual([error.status, error.code], [status, code]);
    return true;
  });
}

test('constants: 10 per batch, 200 a day', () => {
  assert.equal(BATCH_SIZE, 10);
  assert.equal(DAILY_LIMIT, 200);
});

test('ids and SQL errors', () => {
  assert.equal(checkId('42'), 42);
  for (const bad of ['0', '01', '-1', 'abc', '1e3', '12345678901234567']) assert.throws(() => checkId(bad), /not_found/, bad);
  assert.deepEqual({ ...sqlError(Object.assign(new Error('x'), { code: 'BL005' }), SQL_ERRORS) }, { status: 429, code: 'quota', extra: {} });
  const other = Object.assign(new Error('x'), { code: '57P01' });
  assert.equal(sqlError(other, SQL_ERRORS), other);
});

test('the fingerprint is HMAC-SHA256 with the stop key: the same address, the same 32 bytes', () => {
  const a = fingerprint(STOP_KEY, 'budi@example.test');
  assert.equal(a.length, 32);
  assert.deepEqual(a, fingerprint(STOP_KEY, 'budi@example.test'));
  assert.notDeepEqual(a, fingerprint(Buffer.alloc(32, 8), 'budi@example.test'), 'another key, another fingerprint');
});

test('save: content and recipients are checked again on the server', async () => {
  const { blasts, store } = setup();
  const saved = await blasts.save(BOARD, null, { ...EMAIL, recipients: ['a@example.test', 'b@example.test'] });
  assert.deepEqual(saved, { id: 1, version: 1, stopped: 0 });
  const stored = store.calls.find((c) => c[0] === 'saveDraft')[4];
  assert.deepEqual(stored.map((r) => r.a), ['a@example.test', 'b@example.test']);
  assert.equal(stored[0].f, fingerprint(STOP_KEY, 'a@example.test').toString('hex'));

  await refused(blasts.save(BOARD, null, null), 400, 'bad_request');
  await refused(blasts.save(BOARD, null, { ...EMAIL, subject: '' , recipients: [] }), 400, 'bad_content');
  await refused(blasts.save(BOARD, null, { ...EMAIL, content: [{ type: 'p', content: [{ text: 'x', href: 'javascript:alert(1)' }] }], recipients: [] }), 400, 'bad_content');
  for (const recipients of [['A@example.test'], ['a@example.test', 'a@example.test'], ['nope'], 'a@example.test', people(2001)]) {
    await refused(blasts.save(BOARD, null, { ...EMAIL, recipients }), 400, 'bad_recipients');
  }
  await refused(blasts.save(BOARD, 1, { ...EMAIL, recipients: [] }), 400, 'bad_request');
  await refused(blasts.save(BOARD, 1, { ...EMAIL, version: 7, recipients: [] }), 409, 'changed');
  assert.deepEqual(await blasts.save(IT, 1, { ...EMAIL, version: 1, recipients: [] }), { id: 1, version: 2, stopped: 0 });
  await refused(blasts.save('stranger01', null, { ...EMAIL, recipients: [] }), 403, 'no_account');
});

test('get: a draft says how many of its people are on the stop list now', async () => {
  const { blasts } = setup();
  await blasts.save(BOARD, null, { ...EMAIL, recipients: ['a@example.test', 'b@example.test'] });
  assert.equal((await blasts.get(BOARD, 1)).stopped, 0);
  await blasts.stop(BOARD, { action: 'add', address: 'B@Example.test' });
  const draft = await blasts.get(BOARD, 1);
  assert.equal(draft.stopped, 1);
  assert.deepEqual(draft.recipients, [{ address: 'a@example.test', name: null }, { address: 'b@example.test', name: null }]);
  await refused(blasts.get(BOARD, 99), 404, 'not_found');
});

test('the stop list stores fingerprints only; add, check, remove', async () => {
  const { blasts, store, logged } = setup();
  assert.deepEqual(await blasts.stop(BOARD, { action: 'add', address: ' Stop@Example.TEST ' }), { listed: true, changed: true, count: 1 });
  assert.deepEqual(await blasts.stop(BOARD, { action: 'add', address: 'stop@example.test' }), { listed: true, changed: false, count: 1 });
  assert.deepEqual([...store.stopList], [fingerprint(STOP_KEY, 'stop@example.test').toString('hex')]);
  assert.deepEqual(await blasts.stop(IT, { action: 'check', address: 'stop@example.test' }), { listed: true });
  assert.deepEqual(await blasts.stop(IT, { action: 'remove', address: 'stop@example.test' }), { listed: false, changed: true, count: 0 });
  assert.deepEqual(await blasts.stopCount(), { count: 0 });
  await refused(blasts.stop(BOARD, { action: 'add', address: 'not an address' }), 400, 'bad_address');
  await refused(blasts.stop(BOARD, { action: 'list' }), 400, 'bad_request');
  assert.ok(!JSON.stringify(logged).includes('example.test'), 'no address in the logs');
});

test('confirm: the typed count must match the people left after the stop list', async () => {
  const { blasts } = setup();
  await blasts.save(BOARD, null, { ...EMAIL, recipients: ['a@example.test', 'b@example.test', 'c@example.test'] });
  await blasts.stop(BOARD, { action: 'add', address: 'c@example.test' });
  await refused(blasts.confirm(BOARD, 1, { version: 1, count: 2 }), 400, 'bad_request');
  await refused(blasts.confirm(BOARD, 1, { version: 1, count: 3, agree: true }), 409, 'count_mismatch');
  await refused(blasts.confirm(BOARD, 1, { version: 1, count: 0, agree: true }), 409, 'count_mismatch');
  await refused(blasts.confirm(BOARD, 1, { version: 2, count: 2, agree: true }), 409, 'changed');
  const { counts } = await blasts.confirm(BOARD, 1, { version: 1, count: 2, agree: true });
  assert.deepEqual([counts.waiting, counts.stopped], [2, 1]);
  await refused(blasts.confirm(BOARD, 1, { version: 1, count: 2, agree: true }), 409, 'wrong_state');
  await refused(blasts.save(BOARD, 1, { ...EMAIL, version: 1, recipients: [] }), 409, 'wrong_state');
  await refused(blasts.remove(BOARD, 1, { version: 1 }), 409, 'wrong_state');
});

test('confirm refuses a draft without text', async () => {
  const { blasts } = setup();
  await blasts.save(BOARD, null, { ...EMAIL, content: [], recipients: ['a@example.test'] });
  await refused(blasts.confirm(BOARD, 1, { version: 1, count: 1, agree: true }), 400, 'bad_content');
});

test('batches: 10 at a time, one email per person, done when nobody is left', async () => {
  const { blasts, mailer, logged } = setup();
  const list = people(23);
  await blasts.save(BOARD, null, { ...EMAIL, recipients: list });
  await blasts.confirm(BOARD, 1, { version: 1, count: 23, agree: true });
  const sizes = [];
  for (;;) {
    const result = await blasts.batch(BOARD, 1);
    sizes.push(result.sent);
    if (result.counts.finished) break;
  }
  assert.deepEqual(sizes, [10, 10, 3], 'the last report finishes the blast');
  assert.deepEqual(mailer.sent.map((m) => m.to).sort(), list);
  for (const { to, raw } of mailer.sent) {
    assert.match(raw, new RegExp(`^To: ${to.replace('.', '\\.')}$`, 'm'));
    assert.doesNotMatch(raw, /^(Cc|Bcc):/im);
  }
  const blast = await blasts.get(BOARD, 1);
  assert.equal(blast.counts.sent, 23);
  assert.ok(blast.finishedAt);
  await refused(blasts.batch(BOARD, 1), 409, 'wrong_state');
  assert.ok(!JSON.stringify(logged).includes('example.test'), 'no address in the logs');
  assert.ok(!JSON.stringify(logged).includes(EMAIL.subject), 'no subject in the logs');
});

test('the daily limit: a larger list stops at 200 and says "quota"', async () => {
  const { blasts, store } = setup();
  store.used = 195;
  await blasts.save(BOARD, null, { ...EMAIL, recipients: people(12) });
  await blasts.confirm(BOARD, 1, { version: 1, count: 12, agree: true });
  const first = await blasts.batch(BOARD, 1);
  assert.deepEqual([first.reason, first.sent, first.quotaLeft], ['ok', 5, 0]);
  const second = await blasts.batch(BOARD, 1);
  assert.deepEqual([second.reason, second.sent, second.counts.waiting], ['quota', 0, 7]);
  await refused(blasts.test(BOARD, EMAIL), 429, 'quota');
});

test('refused, uncertain and released people: retry only the refused, skip the rest', async () => {
  const decide = (to) => (to.startsWith('gagal') ? 'failed:550' : to.startsWith('diam') ? 'uncertain' : 'sent');
  const { blasts, mailer, store } = setup({ decide });
  await blasts.save(BOARD, null, { ...EMAIL, recipients: ['aa@example.test', 'diam@example.test', 'gagal@example.test', 'zz@example.test'] });
  await blasts.confirm(BOARD, 1, { version: 1, count: 4, agree: true });
  // Sorted: aa (sent), diam (uncertain: the rest released and the limit given back).
  let result = await blasts.batch(BOARD, 1);
  assert.deepEqual([result.sent, result.counts.uncertain, result.counts.waiting, store.used], [1, 1, 2, 2]);
  result = await blasts.batch(BOARD, 1);
  assert.deepEqual([result.counts.failed, result.counts.sent, result.counts.waiting], [1, 2, 0]);
  result = await blasts.batch(BOARD, 1);
  assert.equal(result.reason, 'done');
  assert.equal(mailer.sent.filter((m) => m.to === 'diam@example.test').length, 1);

  const blast = await blasts.get(BOARD, 1);
  assert.deepEqual(blast.problems.map((p) => [p.address, p.status, p.error]).sort(), [['diam@example.test', 'uncertain', 'timeout'], ['gagal@example.test', 'failed', 'smtp-550']]);
  assert.equal((await blasts.retry(BOARD, 1)).counts.waiting, 1, 'only the refused person waits again');
  await blasts.batch(BOARD, 1);
  assert.equal(mailer.sent.filter((m) => m.to === 'gagal@example.test').length, 2);
  assert.equal(mailer.sent.filter((m) => m.to === 'diam@example.test').length, 1, 'uncertain is never sent again');
  await refused(blasts.skip(BOARD, 1, { status: 'sent' }), 400, 'bad_request');
  await blasts.skip(BOARD, 1, { status: 'failed' });
  const { counts } = await blasts.skip(BOARD, 1, { status: 'uncertain' });
  assert.deepEqual([counts.skipped, counts.finished], [2, true]);
});

test('SMTP down: everyone in the batch waits again and the limit is given back', async () => {
  const { blasts, store } = setup({ decide: () => 'down' });
  await blasts.save(BOARD, null, { ...EMAIL, recipients: people(3) });
  await blasts.confirm(BOARD, 1, { version: 1, count: 3, agree: true });
  const result = await blasts.batch(BOARD, 1);
  assert.deepEqual([result.reason, result.sent, result.counts.waiting, store.used, result.quotaLeft], ['smtp_unavailable', 0, 3, 0, 200]);
});

test('a batch that breaks before handing over releases everyone', async () => {
  const { blasts, store } = setup();
  await blasts.save(BOARD, null, { ...EMAIL, recipients: people(2) });
  await blasts.confirm(BOARD, 1, { version: 1, count: 2, agree: true });
  const broken = new Error('mailer broke');
  const mailer = { sendAll: async () => { throw broken; } };
  const other = createBlasts({ store, mailer, stopKey: STOP_KEY, publicUrl: SETTINGS.publicUrl, errors: SQL_ERRORS });
  await assert.rejects(other.batch(BOARD, 1), (error) => error === broken);
  assert.equal((await other.get(BOARD, 1)).counts.waiting, 2);
  assert.equal(store.used, 0);
});

test('two batches of one blast at the same time: the second is refused (busy)', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const store = fakeStore();
  const mailer = { sendAll: async (messages) => { await gate; return { unavailable: false, results: messages.map((m) => ({ to: m.to, status: 'sent', error: null })) }; } };
  const blasts = createBlasts({ store, mailer, stopKey: STOP_KEY, publicUrl: SETTINGS.publicUrl, errors: SQL_ERRORS });
  await blasts.save(BOARD, null, { ...EMAIL, recipients: people(3) });
  await blasts.confirm(BOARD, 1, { version: 1, count: 3, agree: true });
  const first = blasts.batch(BOARD, 1);
  await new Promise((resolve) => { setImmediate(resolve); });
  await refused(blasts.batch(IT, 1), 409, 'busy');
  release();
  assert.equal((await first).sent, 3);
});

test('a person added to the stop list after confirming is not sent', async () => {
  const { blasts, mailer } = setup();
  await blasts.save(BOARD, null, { ...EMAIL, recipients: ['a@example.test', 'b@example.test'] });
  await blasts.confirm(BOARD, 1, { version: 1, count: 2, agree: true });
  await blasts.stop(IT, { action: 'add', address: 'b@example.test' });
  const result = await blasts.batch(BOARD, 1);
  assert.deepEqual([result.sent, result.counts.stopped], [1, 1]);
  assert.deepEqual(mailer.sent.map((m) => m.to), ['a@example.test']);
});

test('the test email goes only to the account\'s own sign-in address and uses 1 of the limit', async () => {
  const { blasts, mailer, store } = setup();
  assert.deepEqual(await blasts.test(BOARD, { ...EMAIL, recipients: ['someone@example.test'] }), { sent: true, to: 'pengurus@example.test', quotaLeft: 199 });
  assert.deepEqual(mailer.sent.map((m) => m.to), ['pengurus@example.test']);
  assert.match(mailer.sent[0].raw, /^Subject: \[TES\] Undangan Contoh$/m);
  assert.equal(store.used, 1);
  await refused(blasts.test(IT, EMAIL), 409, 'no_email');
  await refused(blasts.test(BOARD, { ...EMAIL, content: [] }), 400, 'bad_content');
});

test('the test email: SMTP answers become clear errors, with what is left of the limit', async () => {
  for (const [decide, status, code] of [[() => 'down', 503, 'smtp_unavailable'], [() => 'failed:550', 502, 'smtp_refused'], [() => 'uncertain', 504, 'smtp_uncertain']]) {
    const { blasts } = setup({ decide });
    await assert.rejects(blasts.test(BOARD, EMAIL), (error) => error.status === status && error.code === code && error.extra.quotaLeft === 199);
  }
});

test('preview: the checked email; dark on request', () => {
  const { blasts } = setup();
  const light = blasts.preview(EMAIL);
  assert.match(light.html, /prefers-color-scheme:dark/);
  assert.match(light.text, /^Undangan Contoh\n/);
  assert.doesNotMatch(blasts.preview({ ...EMAIL, dark: true }).html, /prefers-color-scheme/);
  assert.throws(() => blasts.preview({ ...EMAIL, template: 'x' }), /bad_content/);
});

test('remove: a draft with its version; me: name, limit, stop list', async () => {
  const { blasts } = setup();
  await blasts.save(BOARD, null, { ...EMAIL, recipients: [] });
  await refused(blasts.remove(BOARD, 1, null), 400, 'bad_request');
  await refused(blasts.remove(BOARD, 1, { version: 2 }), 409, 'changed');
  assert.deepEqual(await blasts.remove(BOARD, 1, { version: 1 }), { deleted: true });
  assert.deepEqual(await blasts.list(), []);
  assert.deepEqual(await blasts.me(BOARD), { name: 'Pengurus Contoh', hasEmail: true, quota: { day: '2026-12-26', used: 0, limit: 200 }, stopCount: 0 });
  assert.equal((await blasts.me(IT)).hasEmail, false);
});

/** The text of a message handed to the mailer (its plain part, decoded). */
function plainPart(raw) {
  const [, encoding, body] = /Content-Type: text\/plain[^]*?Content-Transfer-Encoding: (\S+)\r?\n[^]*?\r?\n\r?\n([^]*?)\r?\n--/i.exec(raw);
  if (encoding === 'base64') return Buffer.from(body, 'base64').toString('utf8');
  if (encoding !== 'quoted-printable') return body;
  return Buffer.from(body.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, x) => String.fromCharCode(parseInt(x, 16))), 'latin1').toString('utf8');
}
const HELLO = { ...EMAIL, subject: 'Undangan {nama}', content: [{ type: 'p', content: [{ text: 'Halo {nama}, selamat datang.' }] }] };

test('save: names go with their address; wrong names and example addresses are refused', async () => {
  const { blasts, store } = setup();
  await blasts.save(BOARD, null, { ...EMAIL, recipients: [{ address: 'a@contoh.test', name: 'Contoh, Ani' }, { address: 'b@contoh.test', name: null }, 'c@contoh.test'] });
  const stored = store.calls.find((c) => c[0] === 'saveDraft')[4];
  assert.deepEqual(stored.map((r) => [r.a, r.n]), [['a@contoh.test', 'Contoh, Ani'], ['b@contoh.test', undefined], ['c@contoh.test', undefined]]);
  for (const name of ['', ' Ani', 'x'.repeat(129), 'a\nb', 'a\u202eb', 42, {}, ['Ani'], 'ani@contoh.test']) {
    await refused(blasts.save(BOARD, null, { ...EMAIL, recipients: [{ address: 'a@contoh.test', name }] }), 400, 'bad_recipients');
  }
  for (const address of ['a@example.com', 'a@example.org', 'a@example.net', 'a@x.example.com']) {
    await refused(blasts.save(BOARD, null, { ...EMAIL, recipients: [{ address, name: 'Ani' }] }), 400, 'bad_recipients');
    await refused(blasts.save(BOARD, null, { ...EMAIL, recipients: [address] }), 400, 'bad_recipients');
  }
});

test('{nama}: every person reads their own name, also after a stop and with the limit in between', async () => {
  const { blasts, mailer, store, logged } = setup();
  store.used = 195;
  const list = people(12).map((address, i) => ({ address, name: i === 3 ? null : i === 4 ? '<b>Tebal</b> & {nama}' : `Orang ${i}` }));
  await blasts.save(BOARD, null, { ...HELLO, recipients: list });
  await blasts.confirm(BOARD, 1, { version: 1, count: 12, agree: true });
  assert.equal((await blasts.batch(BOARD, 1)).sent, 5);
  assert.equal((await blasts.batch(BOARD, 1)).reason, 'quota');
  store.used = 0;
  // The next day, another person presses "Lanjutkan".
  while (!(await blasts.batch(IT, 1)).counts.finished) { /* the next batch */ }
  assert.deepEqual(mailer.sent.map((m) => m.to), list.map((r) => r.address), 'each person once');
  mailer.sent.forEach(({ to, raw }, i) => {
    assert.ok(plainPart(raw).includes(`Halo ${list[i].name ?? 'Sahabat PPI'}, selamat datang.`), to);
    assert.match(raw, /^Subject: Undangan \{nama\}$/m, 'not in the subject');
    assert.match(raw, new RegExp(`^To: ${to.replace('.', '\\.')}$`, 'm'), 'the address only');
    for (const other of list) if (other.name && other !== list[i]) assert.ok(!plainPart(raw).includes(`Halo ${other.name},`), 'nobody else\'s name');
  });
  assert.ok(!mailer.sent[4].raw.includes('<b>Tebal</b> &'.replace('&', '&amp;')), 'the name is text, not HTML');
  assert.ok(!/Orang \d|Tebal/.test(JSON.stringify(logged)), 'no names in the logs');
});

test('the test email: {nama} is the sender\'s own name', async () => {
  const { blasts, mailer } = setup();
  await blasts.test(BOARD, HELLO);
  assert.ok(plainPart(mailer.sent[0].raw).includes('Halo Pengurus Contoh, selamat datang.'));
});

test('preview: the first person\'s name, "Sahabat PPI" without one, {nama} itself for a sent email', () => {
  const { blasts } = setup();
  assert.ok(blasts.preview({ ...HELLO, name: 'Ani <i>Contoh</i>' }).html.includes('Halo Ani &lt;i&gt;Contoh&lt;/i&gt;, selamat'));
  assert.ok(blasts.preview({ ...HELLO, name: null }).text.includes('Halo Sahabat PPI, selamat'));
  assert.ok(blasts.preview(HELLO).text.includes('Halo {nama}, selamat'));
  assert.throws(() => blasts.preview({ ...HELLO, name: 'x'.repeat(129) }), /bad_recipients/);
});

test('members: name, address and kind; not who is on the stop list; the open is written down', async () => {
  const { blasts, store, logged } = setup({ members: [...MEMBERS, { name: 'Contoh', email: 'x@example.com', kind: null }, { name: 'Rusak', email: 'bukan alamat', kind: null }, { name: 'a\u202eb', email: 'fajar@example.test', kind: 'student' }] });
  await blasts.stop(IT, { action: 'add', address: 'BUDI@example.test' });
  logged.length = 0;
  assert.deepEqual(await blasts.members(BOARD), { members: [
    { address: 'ani@example.test', name: 'Ani Contoh', kind: 'student' },
    { address: 'citra@example.test', name: 'Contoh, Citra', kind: 'alumni' },
    { address: 'dewi@example.test', name: null, kind: 'student' },
    { address: 'eka@example.test', name: 'Eka Contoh', kind: null },
    { address: 'fajar@example.test', name: null, kind: 'student' },
  ] });
  assert.deepEqual(store.opens, [BOARD]);
  assert.deepEqual(logged, [{ event: 'member_list', members: 5 }], 'a number, no names, addresses or account');
  await refused(blasts.members('stranger01'), 403, 'no_account');
});

test('members: an account that is not board or IT is refused by the database too (BL007)', async () => {
  const { blasts, store } = setup();
  store.activeMembers = async () => { throw Object.assign(new Error('x'), { code: 'BL007' }); };
  await refused(blasts.members(BOARD), 403, 'forbidden');
});
