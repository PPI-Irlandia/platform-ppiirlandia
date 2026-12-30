// The email after the first approval, from click to status: the panel's rules
// (server/panel.js), who may send (server/approval-email.js) and what IT
// sees, against a fake Logto, Neon and Brevo. Made-up people only.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { addressOk, BATCH_MS } from '../../server/approval-email.js';
import { FakeMailer, pendataan, setup } from './fakes.js';

const ME = 'itadmin00001';
const OTHER = 'itadmin00002';
const ID = 'newbie000001';

/** Waiting sign-ups: { id: Logto account }. */
function waiting(people = { [ID]: {} }, options = {}) {
  const s = setup(options);
  s.logto.add(OTHER, { name: 'Fake IT Two', roles: ['it', 'alumni'], totp: true });
  for (const [id, person] of Object.entries(people)) {
    s.logto.add(id, { customData: pendataan(), ...person });
    s.store.member(id);
  }
  s.approve = async (role = 'student', ids = Object.keys(people), actor = ME) => {
    const seen = new Map((await s.panel.pending()).map((p) => [p.userId, p.version]));
    return s.panel.approve(actor, { role, items: ids.map((userId) => ({ userId, version: seen.get(userId) })) });
  };
  s.resend = async (more = {}, actor = ME, userId = ID) => (await s.panel.resendEmail(actor, { items: [{ userId, ...more }] }))[0];
  s.shown = async (id = ID) => (await s.panel.members('')).find((m) => m.userId === id).approvalEmail;
  s.approved = (id = ID) => [[...s.logto.roles.get(id)], s.store.tables.members.get(id).verifiedAt !== null, s.store.tables.changes.filter((c) => c.userId === id).length];
  return s;
}
const APPROVED = [['student'], true, 1];

describe('who gets it', () => {
  for (const role of ['student', 'alumni']) {
    test(`approved as ${role}: one email to the sign-in address`, async () => {
      const s = waiting({ [ID]: { name: 'Fake Budi', email: 'budi@example.test' } });
      assert.deepEqual(await s.approve(role), [{ userId: ID, result: 'ok', email: 'sent' }]);
      assert.deepEqual(s.mailer.sent.map((m) => m.to), ['budi@example.test']);
      assert.match(s.mailer.sent[0].raw, /Halo Fake Budi,/);
      assert.equal(await s.shown(), 'sent');
    });
  }

  test('only accounts whose approval was saved', async () => {
    const s = waiting({ [ID]: {}, newbie000002: {} });
    const seen = await s.panel.pending();
    const results = await s.panel.approve(ME, { role: 'student', items: [
      { userId: ID, version: seen.find((p) => p.userId === ID).version }, { userId: 'newbie000002', version: 'old' }, { userId: ME, version: 'v0' },
    ] });
    assert.deepEqual(results, [{ userId: ID, result: 'ok', email: 'sent' }, { userId: 'newbie000002', result: 'changed' }, { userId: ME, result: 'own_account' }]);
    assert.equal(s.mailer.sent.length, 1);
    assert.deepEqual([...s.store.tables.emails.keys()], [ID]);
  });

  test('Logto or Neon fails: no approval, so no email and no trace of one', async () => {
    for (const breakIt of [(s) => { s.logto.failOn = 'addRole'; }, (s) => { s.store.commitFails = true; }]) {
      const s = waiting();
      breakIt(s);
      assert.deepEqual(await s.approve(), [{ userId: ID, result: 'failed' }]);
      assert.equal(s.mailer.sent.length, 0);
      assert.equal(s.store.tables.emails.size, 0);
    }
  });

  test('sent only after the approval is saved', async () => {
    const s = waiting();
    let atSending = null;
    const { sendAll } = FakeMailer.prototype;
    s.mailer.sendAll = function check(...args) { atSending = [s.approved(), s.store.tables.emails.get(ID).status]; return sendAll.apply(this, args); };
    await s.approve();
    assert.deepEqual(atSending, [APPROVED, 'sending']);
  });

  test('not for a member verified before who gets a role again, a role change, or a type change', async () => {
    const s = waiting();
    s.store.member(ID, { verifiedAt: '2026-02-01', eligible: true });
    assert.deepEqual(await s.approve(), [{ userId: ID, result: 'ok' }]);
    await s.panel.setRole(ME, { role: 'alumni', items: [{ userId: ID, from: 'student' }] });
    const { version } = s.store.tables.members.get(ID);
    await s.panel.setType(ME, { type: 'biasa', items: [{ userId: ID, version }] });
    assert.equal(s.mailer.sent.length, 0);
    assert.equal(await s.shown(), null, 'no status and no button');
    assert.deepEqual(await s.resend(), { userId: ID, result: 'changed' }, 'nothing to send again');
    assert.equal(s.mailer.sent.length, 0);
  });
});

describe('the email fails: the approval stays', () => {
  const cases = {
    'no SMTP key': [{ mailer: null }, () => {}, 'failed', { reason: 'no_smtp_key' }],
    'Brevo cannot be reached': [{}, (s) => { s.mailer.down = true; }, 'failed', { reason: 'smtp_unavailable' }],
    'Brevo refuses the address': [{ email: 'refuse550@example.test' }, () => {}, 'failed', { codes: ['smtp-550'] }],
    'no usable address': [{ email: null }, () => {}, 'failed', {}],
    'an address with a line break': [{ email: 'a@example.test\r\nBcc: b@example.test' }, () => {}, 'failed', {}],
    'the connection breaks after the email': [{ email: 'silent@example.test' }, () => {}, 'uncertain', { codes: ['timeout'] }],
    'an error nobody planned for': [{}, (s) => { s.mailer.breaks = true; }, 'uncertain', {}],
  };
  for (const [name, [{ email, ...options }, breakIt, outcome, logged]] of Object.entries(cases)) {
    test(name, async () => {
      const s = waiting({ [ID]: email === undefined ? {} : { email } }, options);
      breakIt(s);
      assert.deepEqual(await s.approve(), [{ userId: ID, result: 'ok', email: outcome }]);
      assert.deepEqual(s.approved(), APPROVED);
      assert.equal(await s.shown(), outcome);
      assert.equal(s.mailer?.sent.length ?? 0, 0);
      assert.deepEqual(s.events, [{ event: 'approval_email', sent: 0, failed: Number(outcome === 'failed'), uncertain: Number(outcome === 'uncertain'), ...logged }]);
    });
  }

  test('one of three fails: each has its own result', async () => {
    const s = waiting({ [ID]: {}, newbie000002: { email: 'refuse550@example.test' }, newbie000003: {} });
    assert.deepEqual((await s.approve()).map((r) => [r.userId, r.result, r.email]),
      [[ID, 'ok', 'sent'], ['newbie000002', 'ok', 'failed'], ['newbie000003', 'ok', 'sent']]);
    assert.deepEqual([await s.shown(ID), await s.shown('newbie000002')], ['sent', 'failed']);
  });

  test('the status cannot be saved after sending: IT sees "sent", later "uncertain", never "failed"', async () => {
    const s = waiting();
    s.store.finishFails = true;
    assert.equal((await s.approve())[0].email, 'sent');
    assert.equal(await s.shown(), 'sending');
    s.store.tables.emails.get(ID).at -= 6 * 60_000;
    assert.equal(await s.shown(), 'uncertain');
    assert.equal(s.events.at(-1).databaseErrors, 1);
  });
});

describe('"Kirim ulang"', () => {
  test('after a failure: sent to the address as it is now, then never again', async () => {
    const s = waiting();
    s.mailer.down = true;
    await s.approve();
    s.mailer.down = false;
    s.logto.people.get(ID).email = 'new@example.test';
    assert.deepEqual(await s.resend(), { userId: ID, result: 'ok', email: 'sent' });
    assert.deepEqual(s.mailer.sent.map((m) => m.to), ['new@example.test']);
    assert.equal(await s.shown(), 'sent');
    assert.deepEqual(await s.resend(), { userId: ID, result: 'ok', email: 'already' });
    assert.deepEqual(await s.resend({ confirmed: true }), { userId: ID, result: 'ok', email: 'already' });
    assert.equal(s.mailer.sent.length, 1);
    assert.equal(s.store.tables.changes.length, 1, 'the change log has the approval only');
  });

  test('the key is added later: the same button works', async () => {
    const s = waiting({ [ID]: {} }, { mailer: null });
    await s.approve();
    assert.equal((await s.resend()).email, 'failed');
    assert.equal(await s.shown(), 'failed');
  });

  test('double click, or two IT members at once: one email', async () => {
    const s = waiting();
    s.mailer.down = true;
    await s.approve();
    s.mailer.down = false;
    let finish;
    s.mailer.wait = new Promise((resolve) => { finish = resolve; });
    const clicks = [s.resend(), s.resend(), s.resend({}, OTHER)];
    // The two that do not send answer while the first is still sending.
    const second = await Promise.race([clicks[1], clicks[2]]);
    assert.equal(second.email, 'already');
    assert.equal(await s.shown(), 'sending');
    finish();
    assert.deepEqual((await Promise.all(clicks)).map((r) => r.email).sort(), ['already', 'already', 'sent']);
    assert.equal(s.mailer.sent.length, 1);
  });

  test('double click on "Setujui", or two IT members at once: one approval, one email', async () => {
    const s = waiting();
    const results = (await Promise.all([s.approve(), s.approve(), s.approve('alumni', [ID], OTHER)])).flat();
    assert.deepEqual(results.map((r) => r.result).sort(), ['changed', 'changed', 'ok']);
    assert.equal(s.mailer.sent.length, 1);
    assert.equal(s.store.tables.changes.length, 1);
  });

  test('an uncertain email: only after IT confirms', async () => {
    const s = waiting({ [ID]: { email: 'silent@example.test' } });
    await s.approve();
    s.logto.people.get(ID).email = 'budi@example.test';
    assert.deepEqual(await s.resend(), { userId: ID, result: 'ok', email: 'uncertain' });
    assert.equal(s.mailer.sent.length, 0);
    assert.equal((await s.resend({ confirmed: true })).email, 'sent');
    assert.equal(s.mailer.sent.length, 1);
  });

  test('an uncertain email stays uncertain when the next try fails: the first may have arrived', async () => {
    const s = waiting({ [ID]: { email: 'silent@example.test' } });
    await s.approve();
    s.mailer.down = true;
    assert.equal((await s.resend({ confirmed: true })).email, 'uncertain');
    assert.equal(await s.shown(), 'uncertain');
  });

  test('the panel stopped while sending: "uncertain" after 5 minutes, with the same question', async () => {
    const s = waiting();
    await s.approve();
    s.mailer.sent.length = 0;
    s.store.approvalEmail(ID, 'sending', 4);
    assert.equal(await s.shown(), 'sending');
    assert.equal((await s.resend({ confirmed: true })).email, 'already', 'may still be going on');
    s.store.approvalEmail(ID, 'sending', 6);
    assert.equal(await s.shown(), 'uncertain');
    assert.equal((await s.resend()).email, 'uncertain');
    assert.equal(s.mailer.sent.length, 0);
    assert.equal((await s.resend({ confirmed: true })).email, 'sent');
    assert.equal(s.mailer.sent.length, 1);
    assert.ok(BATCH_MS < 5 * 60_000, 'a request that still sends is never taken for a stopped one');
  });

  test('the panel stopped between saving and sending: nothing was sent, "failed" after 5 minutes', async () => {
    const s = waiting();
    await s.approve();
    s.mailer.sent.length = 0;
    s.store.approvalEmail(ID, 'pending', 6);
    assert.equal(await s.shown(), 'failed');
    assert.equal((await s.resend()).email, 'sent');
  });

  test('a stopped request that comes back late cannot change the newer status', async () => {
    const s = waiting();
    await s.approve();
    s.store.approvalEmail(ID, 'sending', 6);
    await s.resend({ confirmed: true });
    assert.equal(await s.store.finishApprovalEmail(ID, 't0', 'failed'), false);
    assert.equal(await s.shown(), 'sent');
  });

  test('gone, without a role, the own account, bad input: refused, nothing sent', async () => {
    const s = waiting();
    s.mailer.down = true;
    await s.approve();
    s.mailer.down = false;
    s.store.approvalEmail(ME, 'failed');
    assert.equal((await s.resend({}, ME, ME)).result, 'own_account');
    assert.equal((await s.resend({ confirmed: 'yes' })).result, 'bad_request');
    assert.equal((await s.resend({}, ME, 'bad id')).result, 'bad_request');
    s.logto.roles.get(ID).clear();
    assert.equal((await s.resend()).result, 'changed');
    s.logto.remove(ID);
    assert.equal((await s.resend()).result, 'changed');
    await assert.rejects(s.panel.resendEmail(ME, { items: [] }), (e) => e.code === 'bad_request');
    await assert.rejects(s.panel.resendEmail(ME, { items: Array(11).fill({ userId: ID }) }), (e) => e.code === 'too_many');
    assert.equal(s.mailer.sent.length, 0);
  });
});

test('no name, address, account ID or error text in the log, whatever happens', async () => {
  const s = waiting({ [ID]: { name: 'Fake Rahasia', email: 'silent-rahasia@example.test' }, newbie000002: { name: 'Fake Dua', email: 'refuse550-dua@example.test' } });
  await s.approve();
  s.mailer.breaks = true;
  await s.resend({ confirmed: true });
  s.mailer.breaks = false;
  s.store.finishFails = true;
  await s.resend({ confirmed: true });
  const text = JSON.stringify(s.events);
  assert.equal(s.events.length, 3);
  for (const value of ['Fake', 'ahasia', 'dua', 'example', ID, 'newbie', ME, 'broke']) assert.ok(!text.includes(value), value);
});

test('addressOk: one plain address only', () => {
  for (const good of ['a@example.test', "o'brien+x@mail.tcd.ie"]) assert.ok(addressOk(good), good);
  for (const bad of [null, '', 'a', 'a@b@c', 'a b@example.test', 'a@example.test, b@example.test', '<a@example.test>', 'a@example.test\n', 'a@-x', `${'a'.repeat(65)}@example.test`, 'ä@example.test']) assert.ok(!addressOk(bad), String(bad));
});
