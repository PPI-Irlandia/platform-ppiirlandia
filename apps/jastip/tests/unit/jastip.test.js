// What the server does between the API and the database (server/jastip.js):
// every input is checked again with the page's rules, cities come from the
// list, saves are throttled, SQL errors become API answers, the board's
// alert never blocks an action, and the logs carry post numbers only.
// A stand-in replaces the database (tests/db checks the real SQL).
import assert from 'node:assert/strict';
import test from 'node:test';

import { createJastip, JastipError, SAVE_BURST, SAVE_EVERY_MS, checkId, sqlError } from '../../server/jastip.js';
import { SQL_ERRORS } from '../../server/store.js';
import { MESSAGES } from '../../web/rules.js';
import { cities, CITY, day, FIELDS, logs, ownPost, stubStore } from './fakes.js';

function make({ store = stubStore(), notify = async () => true, clock = { t: Date.now() } } = {}) {
  const log = logs();
  const alerts = [];
  const jastip = createJastip({
    store, cities, errors: SQL_ERRORS, log, now: () => clock.t,
    notify: async (kind) => { alerts.push(kind); return notify(kind); },
  });
  return { jastip, store, log, alerts, clock };
}

const fails = async (promise, status, code, extra) => {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof JastipError, error.message);
    assert.deepEqual([error.status, error.code], [status, code]);
    if (extra) assert.deepEqual(error.extra, extra);
    return true;
  });
};

test('post numbers: 1 to 16 digits, else 404', () => {
  assert.equal(checkId('42'), 42);
  for (const bad of ['0', '01', 'abc', '1.5', '-1', '1'.repeat(17), '']) {
    assert.throws(() => checkId(bad), (e) => e.status === 404, bad);
  }
});

test('SQL errors become API answers; other errors stay', () => {
  for (const [code, status, name] of [['JA001', 404, 'not_found'], ['JA002', 409, 'changed'], ['JA006', 429, 'open_limit'], ['JA007', 429, 'contact_limit'],
    ['JA010', 403, 'own_post'], ['JA011', 409, 'no_name'], ['JA012', 409, 'already_reported'], ['23514', 400, 'bad_request']]) {
    const mapped = sqlError(Object.assign(new Error('x'), { code }), SQL_ERRORS);
    assert.deepEqual([mapped.status, mapped.code], [status, name], code);
  }
  const other = Object.assign(new Error('x'), { code: '57P01' });
  assert.equal(sqlError(other, SQL_ERRORS), other);
});

test('create: checked fields in the database shape, cities from the list', async () => {
  const { jastip, store, log } = make();
  assert.deepEqual(await jastip.create('fake-member-1', { fields: FIELDS }), { id: 7 });
  const [[, account, value]] = store.called('createPost');
  assert.equal(account, 'fake-member-1');
  assert.deepEqual(value.from, { id: CITY.dublin, name: 'Dublin', country: 'IE' });
  assert.deepEqual(value.fee, { amount: 12.5, currency: 'EUR', unit: 'kg' });
  assert.equal(value.whatsapp, '+353870000001');
  // A draft may be incomplete, never wrong.
  assert.deepEqual(await jastip.create('fake-member-1', { fields: { receiveBy: day(1), handover: day(2) } }), { id: 7 });
  await fails(jastip.create('fake-member-1', { fields: { ...FIELDS, to: CITY.cork } }), 400, 'invalid', { fields: { to: MESSAGES.route } });
  await fails(jastip.create('fake-member-1', { fields: { ...FIELDS, from: 123 } }), 400, 'invalid');
  await fails(jastip.create('fake-member-1', null), 400, 'invalid');
  assert.equal(store.called('createPost').length, 2);
  assert.deepEqual(log.lines.map((l) => l.event), ['created', 'created']);
});

test('save: a live post needs every field; a draft does not', async () => {
  const live = stubStore({ myPost: async (a, id) => ownPost({ id, status: 'approved' }) });
  const { jastip } = make({ store: live });
  await fails(jastip.save('fake-member-1', 7, { rev: 2, fields: { receiveBy: day(1), handover: day(2) } }), 400, 'invalid');
  assert.deepEqual(await jastip.save('fake-member-1', 7, { rev: 2, fields: FIELDS }), { rev: 3 });
  const draft = make();
  assert.deepEqual(await draft.jastip.save('fake-member-1', 7, { rev: 2, fields: { receiveBy: day(1), handover: day(2) } }), { rev: 3 });
  for (const rev of [0, -1, '2', 1.5, null]) {
    await fails(draft.jastip.save('fake-member-1', 7, { rev, fields: FIELDS }), 400, 'bad_request', { reason: 'rev' });
  }
  const gone = make({ store: stubStore({ myPost: async () => null }) });
  await fails(gone.jastip.save('fake-member-1', 7, { rev: 2, fields: FIELDS }), 404, 'not_found');
});

test('saving too fast: 3 at once, then one every 3 seconds per account', async () => {
  const { jastip, clock } = make();
  const save = (account = 'fake-member-1') => jastip.save(account, 7, { rev: 2, fields: FIELDS });
  for (let i = 0; i < SAVE_BURST; i += 1) await save();
  await fails(save(), 429, 'too_fast');
  await save('fake-member-2');
  clock.t += SAVE_EVERY_MS;
  await save();
  await fails(save(), 429, 'too_fast');
});

test('weight left: 0 to the maximum, in steps of 0.5', async () => {
  const { jastip, store } = make();
  assert.deepEqual(await jastip.setLeft('fake-member-1', 7, { leftKg: '2,5' }), { rev: 3 });
  assert.deepEqual(store.called('setLeft')[0].slice(1), ['fake-member-1', 7, 2.5]);
  for (const leftKg of ['10,5', '1,3', '', null, 'x']) {
    await fails(jastip.setLeft('fake-member-1', 7, { leftKg }), 400, 'invalid', { fields: { leftKg: MESSAGES.leftKg } });
  }
});

test('submit: both ticks, a complete saved copy, the notice version; the board is told', async () => {
  const { jastip, store, alerts } = make();
  assert.deepEqual(await jastip.submit('fake-member-1', 7, { rev: 2, customs: true, consent: true }), { rev: 3 });
  assert.deepEqual(store.called('submit')[0].slice(1), ['fake-member-1', 7, 2, { customs: true, consent: true, noticeVersion: '1.11' }]);
  assert.deepEqual(alerts, ['submitted']);
  for (const ticks of [{ customs: true }, { consent: true }, { customs: 'true', consent: true }, {}]) {
    await fails(jastip.submit('fake-member-1', 7, { rev: 2, ...ticks }), 400, 'invalid', { fields: { ticks: MESSAGES.ticks } });
  }
  const incomplete = make({ store: stubStore({ myPost: async (a, id) => ownPost({ id, fee: null, whatsapp: null }) }) });
  await fails(incomplete.jastip.submit('fake-member-1', 7, { rev: 2, customs: true, consent: true }), 400, 'invalid', { fields: { fee: MESSAGES.fee, contact: MESSAGES.contact } });
  const past = make({ store: stubStore({ myPost: async (a, id) => ownPost({ id, receiveBy: day(-1) }) }) });
  await fails(past.jastip.submit('fake-member-1', 7, { rev: 2, customs: true, consent: true }), 400, 'invalid', { fields: { receiveBy: MESSAGES.past } });
  const live = make({ store: stubStore({ myPost: async (a, id) => ownPost({ id, status: 'approved' }) }) });
  await fails(live.jastip.submit('fake-member-1', 7, { rev: 2, customs: true, consent: true }), 409, 'wrong_state');
  assert.equal(incomplete.store.called('submit').length + past.store.called('submit').length + live.store.called('submit').length, 0);
});

test('a Discord failure never stops the action; it is logged without details', async () => {
  const { jastip, log } = make({ notify: async () => false });
  assert.deepEqual(await jastip.submit('fake-member-1', 7, { rev: 2, customs: true, consent: true }), { rev: 3 });
  assert.deepEqual(await jastip.report('fake-member-2', 7, { reason: 'scam' }), { ok: true });
  assert.deepEqual(log.lines.filter((l) => l.event === 'alert_failed'), [{ event: 'alert_failed', kind: 'submitted', post: 7 }, { event: 'alert_failed', kind: 'report', post: 7 }]);
  const broken = make({ notify: async () => { throw new Error('down'); } });
  assert.deepEqual(await broken.jastip.report('fake-member-2', 7, { reason: 'other', note: 'Catatan rekaan' }), { ok: true });
});

test('reports and reveals: checked, counted by the database, SQL limits as answers', async () => {
  const { jastip, store } = make();
  await fails(jastip.report('fake-member-2', 7, { reason: 'spam' }), 400, 'invalid');
  await fails(jastip.report('fake-member-2', 7, 'x'), 400, 'invalid');
  assert.equal(store.called('report').length, 0);
  const limited = make({ store: stubStore({ reveal: async () => { throw Object.assign(new Error('limit'), { code: 'JA007' }); } }) });
  await fails(limited.jastip.reveal('fake-member-2', 7), 429, 'contact_limit');
  assert.deepEqual((await jastip.reveal('fake-member-2', 7)).whatsapp, '+353870000001');
});

test('city search: up to 60 characters', () => {
  const { jastip } = make();
  assert.equal(jastip.cities('cork').cities[0].id, CITY.cork);
  assert.deepEqual(jastip.cities('c'), { cities: [] });
  assert.throws(() => jastip.cities('a'.repeat(61)), (e) => e.code === 'bad_request');
  assert.throws(() => jastip.cities(['cork']), (e) => e.code === 'bad_request');
});

test('board decisions: approve without a reason, revision and reject with 10-1000 characters', async () => {
  const { jastip, store } = make();
  assert.deepEqual(await jastip.decide('fake-board-1', 7, { decision: 'approved' }), { ok: true });
  assert.deepEqual(store.called('decide')[0].slice(1), ['fake-board-1', 7, 'approved', null]);
  assert.deepEqual(await jastip.decide('fake-board-1', 7, { decision: 'revision', reason: ' Tanggal belum jelas. ' }), { ok: true });
  assert.equal(store.called('decide')[1][4], 'Tanggal belum jelas.');
  await fails(jastip.decide('fake-board-1', 7, { decision: 'rejected', reason: 'pendek' }), 400, 'invalid', { fields: { reason: MESSAGES.reason } });
  await fails(jastip.decide('fake-board-1', 7, { decision: 'removed', reason: 'Alasan cukup panjang.' }), 400, 'bad_request', { reason: 'decision' });
  await fails(jastip.takedown('fake-board-1', 7, { reason: 'x' }), 400, 'invalid', { fields: { reason: MESSAGES.reason } });
  assert.deepEqual(await jastip.takedown('fake-board-1', 7, { reason: 'Barang terlarang menurut laporan.' }), { ok: true });
  const own = make({ store: stubStore({ decide: async () => { throw Object.assign(new Error('own'), { code: 'JA010' }); } }) });
  await fails(own.jastip.decide('fake-board-1', 7, { decision: 'approved' }), 403, 'own_post');
});

test('logs: event names, post numbers and decisions only', async () => {
  const { jastip, log } = make();
  await jastip.create('fake-secret-account', { fields: FIELDS });
  await jastip.reveal('fake-secret-account', 7);
  await jastip.report('fake-secret-account', 7, { reason: 'other', note: 'Rahasia catatan' });
  await jastip.decide('fake-secret-account', 7, { decision: 'rejected', reason: 'Rahasia alasan panjang' });
  await jastip.close('fake-secret-account', 7);
  await jastip.remove('fake-secret-account', 7);
  const text = JSON.stringify(log.lines);
  for (const secret of ['fake-secret', 'Rahasia', 'Dublin', '+353', 'Anggota Contoh']) assert.ok(!text.includes(secret), secret);
  assert.deepEqual(log.lines.map((l) => l.event), ['created', 'contact', 'reported', 'decided', 'closed', 'deleted']);
});
