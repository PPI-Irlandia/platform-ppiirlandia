// The IT panel's rules (MEM-15) against a fake Logto and Neon. Made-up data.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { correctionValue, isUniversityEmail, linkReason, managedRole, MAX_CHANGES, PanelError, signupStatus, SYSTEM_ACTOR } from '../../server/panel.js';
import { setup, token } from './fakes.js';

const ME = 'itadmin00001';
const bearer = async (...args) => `Bearer ${await token(...args)}`;

async function refused(promise, status, code) {
  await assert.rejects(promise, (e) => e instanceof PanelError && e.status === status && e.code === code);
}

describe('gate: every request', () => {
  test('an IT member with an authenticator app used at sign-in gets in', async () => {
    const { panel } = setup();
    assert.equal(await panel.gate(await bearer(ME)), ME);
  });

  test('no token or a bad one: sign in again', async () => {
    const { panel, events } = setup();
    await refused(panel.gate(undefined), 401, 'sign_in_required');
    await refused(panel.gate('Bearer abc.def.ghi'), 401, 'sign_in_required');
    await refused(panel.gate(await bearer(ME, { client_id: 'otherapp0001' })), 401, 'sign_in_required');
    assert.ok(events.every((e) => !JSON.stringify(e).includes(ME)), 'no account ID in the log');
  });

  test('a token without it:panel is refused', async () => {
    const { panel } = setup();
    await refused(panel.gate(await bearer(ME, { scope: 'app:2fauth' })), 403, 'not_it');
  });

  test('the role it is checked in Logto on every request', async () => {
    const { panel, logto, events } = setup();
    logto.roles.get(ME).delete('it');
    await refused(panel.gate(await bearer(ME)), 403, 'not_it');
    assert.deepEqual(events.at(-1), { event: 'panel_refused', reason: 'no_it_role' });
    logto.people.delete(ME);
    await refused(panel.gate(await bearer(ME)), 403, 'not_it');
  });

  test('no authenticator app: refused, the page offers the setup', async () => {
    const { panel, logto } = setup();
    logto.totp.delete(ME);
    await assert.rejects(panel.gate(await bearer(ME)), (e) => e.code === 'mfa_required' && e.extra.enrolled === false);
  });

  test('authenticator app not used at this sign-in: refused, sign in again', async () => {
    const { panel } = setup();
    for (const acr of [undefined, 'urn:logto:acr:1fa', 'mfa']) {
      await assert.rejects(panel.gate(await bearer(ME, { acr })), (e) => e.code === 'mfa_required' && e.extra.enrolled === true, String(acr));
    }
  });
});

describe('lists', () => {
  test('waiting sign-ups: flagged outside the university list, with the deletion date', async () => {
    const { panel, logto, store } = setup();
    logto.add('newbie000001', { email: 'fake.one@tcd.ie', createdAt: Date.UTC(2026, 10, 30) });
    logto.add('newbie000002', { email: 'fake.two@example.com' });
    logto.add('newbie000003', { roles: ['student'] }); // got a role in the console meanwhile
    for (const id of ['newbie000001', 'newbie000002', 'newbie000003']) store.member(id);
    const list = await panel.pending();
    assert.deepEqual(list.map((p) => [p.userId, p.outsideList]), [['newbie000001', false], ['newbie000002', true]]);
    assert.equal(list[0].deadline, '2027-03-02T00:00:00.000Z');
  });

  test('waiting sign-ups: Mahasiswa or Alumni from the graduation month, no flag for alumni', async () => {
    const { panel, logto, store } = setup({ today: () => new Date('2026-12-29T12:00:00Z') });
    const cases = [
      // id, email, month, status, flagged
      ['newbie000001', 'fake.one@tcd.ie', '2027-09', 'student', false],
      ['newbie000002', 'fake.two@example.com', '2027-09', 'student', true],
      ['newbie000003', 'fake.three@example.com', '2025-06', 'alumni', false],
      ['newbie000004', 'fake.four@tcd.ie', '2026-11', 'alumni', false],
      // The graduation month itself: the email decides, the flag stays.
      ['newbie000005', 'fake.five@tcd.ie', '2026-12', 'student', false],
      ['newbie000006', 'fake.six@example.com', '2026-12', 'alumni', true],
      // No form saved yet.
      ['newbie000007', 'fake.seven@example.com', null, null, true],
    ];
    for (const [id, email, expectedGraduation] of cases) {
      logto.add(id, { email });
      store.member(id, { expectedGraduation });
    }
    const list = await panel.pending();
    assert.deepEqual(list.map((p) => [p.userId, p.email, p.status, p.outsideList]), cases.map(([id, email, , status, flag]) => [id, email, status, flag]));
    assert.ok(list.every((p) => !('expectedGraduation' in p)), 'the month itself is not sent');
  });

  test('signupStatus: only a real month', () => {
    const today = new Date('2026-01-01T00:00:00Z');
    assert.equal(signupStatus('2025-12', true, today), 'alumni');
    assert.equal(signupStatus('2026-02', false, today), 'student');
    for (const month of [null, undefined, '', '2026', '2026-13', 202601]) assert.equal(signupStatus(month, true, today), null, String(month));
  });

  test('members: search by name or email, no phone, county or customData', async () => {
    const { panel, logto, store } = setup();
    logto.add('member000001', { name: 'Fake Budi', email: 'budi@ucd.ie', roles: ['student'] });
    store.member('member000001', { verifiedAt: '2026-02-01', eligible: true });
    const all = await panel.members('');
    assert.equal(all.length, 2);
    const [budi] = await panel.members('BUDI@');
    assert.equal(budi.userId, 'member000001');
    assert.equal(budi.role, 'student');
    for (const key of ['phone', 'county', 'customData']) assert.ok(!(key in budi), key);
  });

  test('managedRole: one of student, alumni, alumni-network, or mixed', () => {
    assert.equal(managedRole(['it', 'board']), null);
    assert.equal(managedRole(['alumni', 'it']), 'alumni');
    assert.equal(managedRole(['alumni', 'student']), 'mixed');
  });

  test('university emails follow institutions.json, subdomains too', () => {
    assert.ok(isUniversityEmail('a@tcd.ie', ['tcd.ie']));
    assert.ok(isUniversityEmail('a@mail.tcd.ie', ['tcd.ie']));
    assert.ok(!isUniversityEmail('a@nottcd.ie', ['tcd.ie']));
    assert.ok(!isUniversityEmail('a@tcd.ie.example.com', ['tcd.ie']));
    assert.ok(!isUniversityEmail(null, ['tcd.ie']));
  });
});

describe('approve sign-ups', () => {
  function waiting() {
    const s = setup();
    s.logto.add('newbie000001');
    s.store.member('newbie000001');
    return s;
  }

  test('gives the role in Logto, verifies and makes eligible in Neon, logs it', async () => {
    const { panel, logto, store } = waiting();
    const res = await panel.approve(ME, { role: 'alumni', items: [{ userId: 'newbie000001', version: 'v0' }] });
    assert.deepEqual(res, [{ userId: 'newbie000001', result: 'ok' }]);
    assert.deepEqual([...logto.roles.get('newbie000001')], ['alumni']);
    const m = store.tables.members.get('newbie000001');
    assert.equal(m.eligible, true);
    assert.notEqual(m.verifiedAt, null);
    assert.deepEqual(store.tables.changes.map(({ actorId, userId, action, field, oldValue, newValue }) => [actorId, userId, action, field, oldValue, newValue]),
      [[ME, 'newbie000001', 'approve_signup', 'role', null, 'alumni']]);
  });

  test('only student or alumni', async () => {
    const { panel } = waiting();
    for (const role of ['alumni-network', 'it', 'board', 'admin', undefined]) {
      await refused(panel.approve(ME, { role, items: [{ userId: 'newbie000001', version: 'v0' }] }), 400, 'bad_request');
    }
  });

  test('Logto fails: nothing saved, nothing logged', async () => {
    const { panel, logto, store } = waiting();
    logto.failOn = 'addRole';
    const res = await panel.approve(ME, { role: 'student', items: [{ userId: 'newbie000001', version: 'v0' }] });
    assert.equal(res[0].result, 'failed');
    assert.equal(store.tables.members.get('newbie000001').verifiedAt, null);
    assert.equal(store.tables.changes.length, 0);
  });

  test('Neon cannot commit after Logto said yes: the role is taken back', async () => {
    const { panel, logto, store, events } = waiting();
    store.commitFails = true;
    const res = await panel.approve(ME, { role: 'student', items: [{ userId: 'newbie000001', version: 'v0' }] });
    assert.equal(res[0].result, 'failed');
    assert.deepEqual([...logto.roles.get('newbie000001')], []);
    assert.ok(events.some((e) => e.event === 'change_undone'));
  });

  test('changed since the page loaded, or already has a role: refused', async () => {
    const { panel, logto } = waiting();
    let res = await panel.approve(ME, { role: 'student', items: [{ userId: 'newbie000001', version: 'old' }] });
    assert.equal(res[0].result, 'changed');
    logto.roles.get('newbie000001').add('alumni');
    res = await panel.approve(ME, { role: 'student', items: [{ userId: 'newbie000001', version: 'v0' }] });
    assert.equal(res[0].result, 'changed');
    assert.deepEqual(logto.calls, []);
  });

  test('never the own account', async () => {
    const { panel, store } = waiting();
    store.member(ME, { verifiedAt: null });
    const res = await panel.approve(ME, { role: 'student', items: [{ userId: ME, version: 'v0' }] });
    assert.equal(res[0].result, 'own_account');
  });

  test(`at most ${MAX_CHANGES} per action`, async () => {
    const { panel } = waiting();
    const many = Array.from({ length: MAX_CHANGES + 1 }, (_, i) => ({ userId: `newbie${String(i).padStart(6, '0')}`, version: 'v0' }));
    await refused(panel.approve(ME, { role: 'student', items: many }), 400, 'too_many');
    await refused(panel.approve(ME, { role: 'student', items: [] }), 400, 'bad_request');
  });
});

describe('switch roles', () => {
  function members() {
    const s = setup();
    s.logto.add('member000001', { roles: ['student'] });
    s.store.member('member000001', { verifiedAt: '2026-02-01', eligible: true });
    s.logto.add('member000002', { roles: ['alumni', 'board'] });
    s.store.member('member000002', { verifiedAt: '2026-02-01', eligible: true });
    return s;
  }

  test('student to alumni: one role swapped, logged with old and new', async () => {
    const { panel, logto, store } = members();
    const res = await panel.setRole(ME, { role: 'alumni', items: [{ userId: 'member000001', from: 'student' }] });
    assert.equal(res[0].result, 'ok');
    assert.deepEqual([...logto.roles.get('member000001')], ['alumni']);
    assert.deepEqual(store.tables.changes.map((r) => [r.action, r.oldValue, r.newValue]), [['set_role', 'student', 'alumni']]);
  });

  test('it and board are never given or taken (MEM-15)', async () => {
    const { panel, logto } = members();
    for (const role of ['it', 'board']) {
      await refused(panel.setRole(ME, { role, items: [{ userId: 'member000001', from: 'student' }] }), 400, 'bad_request');
    }
    await panel.setRole(ME, { role: 'student', items: [{ userId: 'member000002', from: 'alumni' }] });
    assert.deepEqual([...logto.roles.get('member000002')].sort(), ['board', 'student'], 'board stays');
  });

  test('alumni-network only with a recorded consent (MEM-08)', async () => {
    const { panel, logto, store } = members();
    let res = await panel.setRole(ME, { role: 'alumni-network', items: [{ userId: 'member000002', from: 'alumni' }] });
    assert.equal(res[0].result, 'no_consent');
    store.consent('member000002', true);
    store.consent('member000002', false); // took it back
    res = await panel.setRole(ME, { role: 'alumni-network', items: [{ userId: 'member000002', from: 'alumni' }] });
    assert.equal(res[0].result, 'no_consent');
    store.consent('member000002', true);
    res = await panel.setRole(ME, { role: 'alumni-network', items: [{ userId: 'member000002', from: 'alumni' }] });
    assert.equal(res[0].result, 'ok');
    assert.deepEqual([...logto.roles.get('member000002')].sort(), ['alumni-network', 'board']);
  });

  test('the role changed in the meantime: refused', async () => {
    const { panel } = members();
    const res = await panel.setRole(ME, { role: 'alumni', items: [{ userId: 'member000001', from: 'alumni' }] });
    assert.equal(res[0].result, 'changed');
  });

  test('removing the old role fails: the new one is taken back, nothing logged', async () => {
    const { panel, logto, store } = members();
    logto.failOn = 'removeRole';
    logto.failOnce = true;
    const res = await panel.setRole(ME, { role: 'alumni', items: [{ userId: 'member000001', from: 'student' }] });
    assert.equal(res[0].result, 'failed');
    assert.deepEqual([...logto.roles.get('member000001')], ['student']);
    assert.equal(store.tables.changes.length, 0);
  });

  test('never the own account', async () => {
    const { panel } = members();
    const res = await panel.setRole(ME, { role: 'alumni', items: [{ userId: ME, from: 'student' }] });
    assert.equal(res[0].result, 'own_account');
  });
});

describe('membership type', () => {
  function member() {
    const s = setup();
    s.logto.add('member000001', { roles: ['student'] });
    s.store.member('member000001', { verifiedAt: '2026-02-01', eligible: true, membershipType: 'biasa' });
    return s;
  }

  test('set by hand turns the override on; "auto" turns it off', async () => {
    const { panel, store } = member();
    let res = await panel.setType(ME, { type: 'luar_biasa', items: [{ userId: 'member000001', version: 'v0' }] });
    assert.equal(res[0].result, 'ok');
    let m = store.tables.members.get('member000001');
    assert.deepEqual([m.membershipType, m.override], ['luar_biasa', true]);
    res = await panel.setType(ME, { type: 'auto', items: [{ userId: 'member000001', version: m.version }] });
    assert.equal(res[0].result, 'ok');
    m = store.tables.members.get('member000001');
    assert.equal(m.override, false);
    assert.deepEqual(store.tables.changes.map((r) => [r.action, r.oldValue, r.newValue]),
      [['set_membership_type', 'biasa', 'luar_biasa'], ['set_automatic', 'luar_biasa', null]]);
  });

  test('stale page or bad type: refused', async () => {
    const { panel } = member();
    const res = await panel.setType(ME, { type: 'biasa', items: [{ userId: 'member000001', version: 'old' }] });
    assert.equal(res[0].result, 'changed');
    await refused(panel.setType(ME, { type: 'kehormatan', items: [{ userId: 'member000001', version: 'v0' }] }), 400, 'bad_request');
  });
});

describe('corrections', () => {
  function waiting() {
    const s = setup();
    s.logto.add('member000001', { roles: ['student'] });
    s.store.member('member000001', { verifiedAt: '2026-02-01', eligible: true });
    s.store.correction(1, 'member000001', 'expected_graduation', '2028-06');
    s.store.correction(2, 'member000001', 'campus_email', 'fake@ucd.ie');
    s.store.correction(3, 'member000001', 'study_level', 'wizard');
    return s;
  }

  test('accept: the official value changes, logged with old and new', async () => {
    const { panel, store } = waiting();
    const res = await panel.decide(ME, { accept: true, items: [{ id: 1 }] });
    assert.deepEqual(res, [{ id: 1, result: 'ok' }]);
    assert.equal(store.tables.members.get('member000001').expectedGraduation, '2028-06');
    assert.equal(store.tables.corrections.get(1).accepted, true);
    assert.deepEqual(store.tables.changes.map((r) => [r.action, r.field, r.oldValue, r.newValue]), [['accept_correction', 'expected_graduation', '2027-09', '2028-06']]);
  });

  test('refuse: the official value stays', async () => {
    const { panel, store } = waiting();
    await panel.decide(ME, { accept: false, items: [{ id: 1 }] });
    assert.equal(store.tables.members.get('member000001').expectedGraduation, '2027-09');
    assert.equal(store.tables.corrections.get(1).accepted, false);
  });

  test('campus email stays in the admin session; bad values are not applied; decided ones are gone', async () => {
    const { panel } = waiting();
    const res = await panel.decide(ME, { accept: true, items: [{ id: 2 }, { id: 3 }, { id: 99 }] });
    assert.deepEqual(res.map((r) => r.result), ['admin_session', 'invalid_value', 'changed']);
  });

  test('never the own account', async () => {
    const { panel, store } = waiting();
    store.correction(4, ME, 'study_level', 'phd');
    const res = await panel.decide(ME, { accept: true, items: [{ id: 4 }] });
    assert.equal(res[0].result, 'own_account');
  });

  test('programme length (notice v1.5): accepted or refused like the other fields', async () => {
    const { panel, store } = waiting();
    store.correction(5, 'member000001', 'programme_length', 'under_1_year');
    store.correction(6, 'member000001', 'programme_length', 'two_years');
    assert.deepEqual((await panel.decide(ME, { accept: false, items: [{ id: 5 }] })).map((r) => r.result), ['ok']);
    assert.equal(store.tables.members.get('member000001').programmeLength, '1_year_or_more');
    store.correction(7, 'member000001', 'programme_length', 'under_1_year');
    assert.deepEqual((await panel.decide(ME, { accept: true, items: [{ id: 7 }, { id: 6 }] })).map((r) => r.result), ['ok', 'invalid_value']);
    assert.equal(store.tables.members.get('member000001').programmeLength, 'under_1_year');
    assert.deepEqual(store.tables.changes.map((r) => [r.action, r.field, r.oldValue, r.newValue]), [
      ['refuse_correction', 'programme_length', '1_year_or_more', 'under_1_year'],
      ['accept_correction', 'programme_length', '1_year_or_more', 'under_1_year'],
    ]);
  });

  test('values are checked before they become official', () => {
    assert.equal(correctionValue('study_level', 'phd'), 'phd');
    assert.equal(correctionValue('study_level', 'PhD'), null);
    assert.equal(correctionValue('expected_graduation', '2027-13'), null);
    assert.equal(correctionValue('programme_length', 'under_1_year'), 'under_1_year');
    assert.equal(correctionValue('programme_length', '1_year_or_more'), '1_year_or_more');
    assert.equal(correctionValue('programme_length', '12'), null, 'months are not a programme length');
    assert.equal(correctionValue('programme_months', '12'), null, 'removed in privacy notice v1.5');
    assert.equal(correctionValue('university', ' padded'), null);
    assert.equal(correctionValue('campus_email', 'a@tcd.ie'), null);
  });
});

describe('change log', () => {
  test('shows names, and a deleted member as null', async () => {
    const { panel, store } = setup();
    store.tables.changes.push({ id: 1, at: 'x', actorId: ME, userId: null, action: 'set_role', field: 'role', oldValue: null, newValue: null });
    const [row] = await panel.changes();
    assert.equal(row.actor, 'Fake IT Admin');
    assert.equal(row.member, null);
    await refused(panel.changes({ userId: "x' or 1=1" }), 400, 'bad_request');
  });

  test('a change by the daily job shows as "sistem" and can be filtered', async () => {
    const { panel, logto, store } = setup();
    logto.add('member000001', { name: 'Fake Budi', roles: ['alumni'] });
    store.tables.changes.push(
      { id: 1, at: 'x', actorId: SYSTEM_ACTOR, userId: 'member000001', action: 'set_role', field: 'role', oldValue: 'student', newValue: 'alumni' },
      { id: 2, at: 'x', actorId: ME, userId: 'member000001', action: 'set_role', field: 'role', oldValue: 'alumni', newValue: 'student' },
      { id: 3, at: 'x', actorId: 'deleted00001', userId: 'member000001', action: 'set_role', field: 'role', oldValue: 'student', newValue: 'alumni' },
    );
    assert.deepEqual((await panel.changes()).map((r) => [r.id, r.actor, r.member]), [[3, null, 'Fake Budi'], [2, 'Fake IT Admin', 'Fake Budi'], [1, 'sistem', 'Fake Budi']]);
    assert.deepEqual((await panel.changes({ actorId: SYSTEM_ACTOR })).map((r) => r.id), [1]);
  });
});

describe('short links (#shortlink)', () => {
  function withLinks() {
    const ctx = setup();
    ctx.logto.add('creator00001', { name: 'Fake Sari', email: 'sari@example.com' });
    ctx.store.link('rapat-umum', { creatorId: 'creator00001', target: 'https://example.com/Agenda', clicks: 7 });
    ctx.store.link('abc123', { creatorId: 'gone00000001' }); // account deleted in Logto, row not yet set null
    ctx.store.link('orphan', { creatorId: null }); // creator_id set null after the account was deleted
    ctx.store.link('dihapus', { target: null, createdAt: null, clicks: null }); // deleted: only the code is kept
    return ctx;
  }

  test('list: links that are not deleted, newest first, with the creator\'s name and email', async () => {
    const { panel } = withLinks();
    const list = await panel.links('');
    assert.deepEqual(list.map((l) => l.code), ['orphan', 'abc123', 'rapat-umum']);
    const rapat = list.find((l) => l.code === 'rapat-umum');
    assert.deepEqual(rapat, {
      code: 'rapat-umum',
      target: 'https://example.com/Agenda',
      createdAt: '2026-12-01T10:00:00.000Z',
      clicks: 7,
      disabled: false,
      disabledAt: null,
      disabledReason: null,
      creatorName: 'Fake Sari',
      creatorEmail: 'sari@example.com',
      creatorDeleted: false,
    });
    for (const code of ['abc123', 'orphan']) {
      const l = list.find((x) => x.code === code);
      assert.equal(l.creatorDeleted, true, code);
      assert.equal(l.creatorName, null);
      assert.equal(l.creatorEmail, null);
      assert.ok(!('creatorId' in l), 'the page never gets the creator ID');
    }
  });

  test('search by part of the code or the target, any case', async () => {
    const { panel } = withLinks();
    assert.deepEqual((await panel.links('RAPAT')).map((l) => l.code), ['rapat-umum']);
    assert.deepEqual((await panel.links('agenda')).map((l) => l.code), ['rapat-umum']);
    assert.deepEqual((await panel.links('dihapus')).map((l) => l.code), []);
  });

  test('disable with a reason, then enable again: both logged with the code only', async () => {
    const { panel, store } = withLinks();
    assert.deepEqual(await panel.linkStatus(ME, { disable: true, reason: '  Spam penipuan  ', items: [{ code: 'rapat-umum' }] }),
      [{ code: 'rapat-umum', result: 'ok' }]);
    const l = store.tables.links.get('rapat-umum');
    assert.equal(l.disabledReason, 'Spam penipuan');
    assert.notEqual(l.disabledAt, null);
    assert.equal(l.target, 'https://example.com/Agenda', 'the target never changes');
    assert.deepEqual(await panel.linkStatus(ME, { disable: false, items: [{ code: 'rapat-umum' }] }), [{ code: 'rapat-umum', result: 'ok' }]);
    assert.equal(store.tables.links.get('rapat-umum').disabledAt, null);
    assert.equal(store.tables.links.get('rapat-umum').disabledReason, null);
    const rows = store.tables.changes.map(({ id, at, ...rest }) => rest);
    assert.deepEqual(rows, [
      { actorId: ME, userId: null, action: 'disable_link', field: null, oldValue: null, newValue: null, linkCode: 'rapat-umum', treeName: null },
      { actorId: ME, userId: null, action: 'enable_link', field: null, oldValue: null, newValue: null, linkCode: 'rapat-umum', treeName: null },
    ]);
    assert.ok(!JSON.stringify(store.tables.changes).includes('Spam'), 'the reason is not in the change log');
    const [newest] = await panel.changes();
    assert.equal(newest.linkCode, 'rapat-umum');
    assert.equal(newest.member, null);
  });

  test('already as asked: unchanged, nothing logged', async () => {
    const { panel, store } = withLinks();
    assert.deepEqual(await panel.linkStatus(ME, { disable: false, items: [{ code: 'rapat-umum' }] }), [{ code: 'rapat-umum', result: 'unchanged' }]);
    store.link('mati', { disabledAt: '2026-12-02', disabledReason: 'Spam' });
    assert.deepEqual(await panel.linkStatus(ME, { disable: true, reason: 'Lagi', items: [{ code: 'mati' }] }), [{ code: 'mati', result: 'unchanged' }]);
    assert.equal(store.tables.links.get('mati').disabledReason, 'Spam');
    assert.equal(store.tables.changes.length, 0);
  });

  test('a deleted or unknown link: not found, nothing logged', async () => {
    const { panel, store } = withLinks();
    const results = await panel.linkStatus(ME, { disable: true, reason: 'Spam', items: [{ code: 'dihapus' }, { code: 'tidak-ada' }] });
    assert.deepEqual(results, [{ code: 'dihapus', result: 'not_found' }, { code: 'tidak-ada', result: 'not_found' }]);
    assert.equal(store.tables.links.get('dihapus').target, null, 'a deleted link stays deleted');
    assert.equal(store.tables.changes.length, 0);
  });

  test('bad codes, reasons and bodies are refused', async () => {
    const { panel, store } = withLinks();
    for (const code of ['Rapat-Umum', 'ab', '-abc', 'abc-', 'a'.repeat(31), "x' or 1=1", 42, null]) {
      assert.deepEqual(await panel.linkStatus(ME, { disable: true, reason: 'Spam', items: [{ code }] }), [{ code: null, result: 'bad_request' }], String(code));
    }
    for (const reason of [undefined, null, '', '   ', 'x'.repeat(201), 'baris\nkedua', 'tab\there', 5]) {
      await refused(panel.linkStatus(ME, { disable: true, reason, items: [{ code: 'rapat-umum' }] }), 400, 'bad_reason');
    }
    await refused(panel.linkStatus(ME, { disable: false, reason: 'Spam', items: [{ code: 'rapat-umum' }] }), 400, 'bad_request');
    await refused(panel.linkStatus(ME, { disable: 'yes', items: [{ code: 'rapat-umum' }] }), 400, 'bad_request');
    await refused(panel.linkStatus(ME, { disable: true, reason: 'Spam', items: [] }), 400, 'bad_request');
    const many = Array.from({ length: MAX_CHANGES + 1 }, (_, i) => ({ code: `kode${i}` }));
    await refused(panel.linkStatus(ME, { disable: true, reason: 'Spam', items: many }), 400, 'too_many');
    assert.equal(store.tables.changes.length, 0);
    assert.equal(store.tables.links.get('rapat-umum').disabledAt, null);
  });

  test('reasons: trimmed, 1 to 200 characters (emoji count as one), one line', () => {
    assert.equal(linkReason(' Spam '), 'Spam');
    assert.equal(linkReason('🙂'.repeat(200)), '🙂'.repeat(200));
    assert.equal(linkReason('🙂'.repeat(201)), null);
    assert.equal(linkReason('x'.repeat(200)), 'x'.repeat(200));
    assert.equal(linkReason('a\u007fb'), null);
  });

  test('Neon cannot commit: nothing saved, the result says failed', async () => {
    const { panel, store } = withLinks();
    store.commitFails = true;
    assert.deepEqual(await panel.linkStatus(ME, { disable: true, reason: 'Spam', items: [{ code: 'rapat-umum' }] }), [{ code: 'rapat-umum', result: 'failed' }]);
    assert.equal(store.tables.links.get('rapat-umum').disabledAt, null);
    assert.equal(store.tables.changes.length, 0);
  });
});

describe('tree pages and reserved names (#tree)', () => {
  // Made-up accounts: an owner with a members row, an org assignee with a
  // member role but no members row, and an account without any role.
  function withTree() {
    const ctx = setup();
    ctx.logto.add('fake-owner01', { name: 'Fake Sari', email: 'sari@example.com', roles: ['student'] });
    ctx.store.member('fake-owner01');
    ctx.logto.add('fake-board01', { name: 'Fake Budi', email: 'budi@example.com', roles: ['board'] });
    ctx.logto.add('fake-norole1', { name: 'Fake Tanpa', email: 'tanpa@example.com' });
    ctx.store.treePage('fake-sari', { kind: 'personal', ownerId: 'fake-owner01', links: 3 });
    ctx.store.treePage('fake-ppi-tcd', { kind: 'org', assigneeId: 'fake-board01', displayName: 'PPI Trinity' });
    ctx.store.treePage('fake-ppi-ucd', { kind: 'org', assigneeId: null });
    ctx.store.treeName('fake-kosong'); // reserved, no assignee, no page
    ctx.store.treeName('fake-dipegang', { assigneeId: 'fake-owner01' });
    ctx.store.treeName('admin', { kind: 'system' });
    ctx.store.treeName('fake-lama', { kind: 'old', ownerId: 'fake-owner01', blockedUntil: '2027-03-01' });
    return ctx;
  }
  const logRows = (store) => store.tables.changes.map(({ id, at, ...rest }) => rest);

  test('pages: newest first, kind, link count, the owner (personal) or assignee (org) with name and email', async () => {
    const { panel } = withTree();
    const list = await panel.treePages('');
    assert.deepEqual(list.map((p) => p.name), ['fake-ppi-ucd', 'fake-ppi-tcd', 'fake-sari']);
    assert.deepEqual(list.find((p) => p.name === 'fake-sari'), {
      name: 'fake-sari',
      kind: 'personal',
      displayName: 'Halaman fake-sari',
      createdAt: '2026-12-01T10:00:00.000Z',
      links: 3,
      hidden: false,
      hiddenAt: null,
      hiddenReason: null,
      personName: 'Fake Sari',
      personEmail: 'sari@example.com',
      personMissing: false,
    });
    const tcd = list.find((p) => p.name === 'fake-ppi-tcd');
    assert.deepEqual([tcd.kind, tcd.personName, tcd.personEmail], ['org', 'Fake Budi', 'budi@example.com']);
    assert.equal(list.find((p) => p.name === 'fake-ppi-ucd').personMissing, true);
    for (const p of list) assert.ok(!('ownerId' in p) && !('assigneeId' in p), 'the page never gets an account ID');
  });

  test('pages: search by part of the name or the display name, any case', async () => {
    const { panel } = withTree();
    assert.deepEqual((await panel.treePages('SARI')).map((p) => p.name), ['fake-sari']);
    assert.deepEqual((await panel.treePages('trinity')).map((p) => p.name), ['fake-ppi-tcd']);
    assert.deepEqual(await panel.treePages('tidak-ada'), []);
  });

  test('hide with a reason, then show again: logged with the tree name and the owner (members row)', async () => {
    const { panel, store } = withTree();
    assert.deepEqual(await panel.pageStatus(ME, { hide: true, reason: '  Konten penipuan  ', items: [{ name: 'fake-sari' }] }),
      [{ name: 'fake-sari', result: 'ok' }]);
    const p = store.tables.pages.get('fake-sari');
    assert.equal(p.hiddenReason, 'Konten penipuan');
    assert.notEqual(p.hiddenAt, null);
    assert.equal(p.displayName, 'Halaman fake-sari', 'the content never changes');
    assert.deepEqual(await panel.pageStatus(ME, { hide: false, items: [{ name: 'fake-sari' }] }), [{ name: 'fake-sari', result: 'ok' }]);
    assert.equal(store.tables.pages.get('fake-sari').hiddenAt, null);
    assert.equal(store.tables.pages.get('fake-sari').hiddenReason, null);
    const row = (action) => ({ actorId: ME, userId: 'fake-owner01', action, field: null, oldValue: null, newValue: null, linkCode: null, treeName: 'fake-sari' });
    assert.deepEqual(logRows(store), [row('hide_page'), row('unhide_page')]);
    assert.ok(!JSON.stringify(store.tables.changes).includes('penipuan'), 'the reason is not in the change log');
    const [newest] = await panel.changes();
    assert.equal(newest.treeName, 'fake-sari');
    assert.equal(newest.member, 'Fake Sari');
  });

  test('an org page: the assignee without a members row is not named in the log', async () => {
    const { panel, store } = withTree();
    assert.deepEqual(await panel.pageStatus(ME, { hide: true, reason: 'Spam', items: [{ name: 'fake-ppi-tcd' }, { name: 'fake-ppi-ucd' }] }),
      [{ name: 'fake-ppi-tcd', result: 'ok' }, { name: 'fake-ppi-ucd', result: 'ok' }]);
    assert.deepEqual(logRows(store).map((r) => [r.action, r.treeName, r.userId]), [['hide_page', 'fake-ppi-tcd', null], ['hide_page', 'fake-ppi-ucd', null]]);
  });

  test('pages: already as asked is unchanged; unknown is not found; nothing logged', async () => {
    const { panel, store } = withTree();
    assert.deepEqual(await panel.pageStatus(ME, { hide: false, items: [{ name: 'fake-sari' }] }), [{ name: 'fake-sari', result: 'unchanged' }]);
    assert.deepEqual(await panel.pageStatus(ME, { hide: true, reason: 'Spam', items: [{ name: 'fake-kosong' }, { name: 'tidak-ada' }] }),
      [{ name: 'fake-kosong', result: 'page_not_found' }, { name: 'tidak-ada', result: 'page_not_found' }]);
    assert.equal(store.tables.changes.length, 0);
  });

  test('pages: bad names, reasons and bodies are refused; bulk limit', async () => {
    const { panel, store } = withTree();
    for (const name of ['Fake-Sari', 'ab', '-abc', 'abc-', 'a'.repeat(31), "x' or 1=1", 42, null]) {
      assert.deepEqual(await panel.pageStatus(ME, { hide: true, reason: 'Spam', items: [{ name }] }), [{ name: null, result: 'bad_request' }], String(name));
    }
    for (const reason of [undefined, null, '', '   ', 'x'.repeat(201), 'baris\nkedua', 5]) {
      await refused(panel.pageStatus(ME, { hide: true, reason, items: [{ name: 'fake-sari' }] }), 400, 'bad_reason');
    }
    await refused(panel.pageStatus(ME, { hide: false, reason: 'Spam', items: [{ name: 'fake-sari' }] }), 400, 'bad_request');
    await refused(panel.pageStatus(ME, { hide: 'yes', items: [{ name: 'fake-sari' }] }), 400, 'bad_request');
    await refused(panel.pageStatus(ME, { hide: true, reason: 'Spam', items: [] }), 400, 'bad_request');
    const many = Array.from({ length: MAX_CHANGES + 1 }, (_, i) => ({ name: `nama${i}` }));
    await refused(panel.pageStatus(ME, { hide: true, reason: 'Spam', items: many }), 400, 'too_many');
    assert.equal(store.tables.changes.length, 0);
    assert.equal(store.tables.pages.get('fake-sari').hiddenAt, null);
  });

  test('pages: Neon cannot commit: nothing saved, the result says failed', async () => {
    const { panel, store } = withTree();
    store.commitFails = true;
    assert.deepEqual(await panel.pageStatus(ME, { hide: true, reason: 'Spam', items: [{ name: 'fake-sari' }] }), [{ name: 'fake-sari', result: 'failed' }]);
    assert.equal(store.tables.pages.get('fake-sari').hiddenAt, null);
    assert.equal(store.tables.changes.length, 0);
  });

  test('names: reserved first, then system; assignee name and email; whether a page exists; never handles', async () => {
    const { panel } = withTree();
    const list = await panel.reservedNames('');
    assert.deepEqual(list.map((n) => n.name), ['fake-dipegang', 'fake-kosong', 'fake-ppi-tcd', 'fake-ppi-ucd', 'admin']);
    assert.deepEqual(list.find((n) => n.name === 'fake-dipegang'), {
      name: 'fake-dipegang', system: false, hasPage: false, createdAt: list.find((n) => n.name === 'fake-dipegang').createdAt, assigned: true, assigneeName: 'Fake Sari', assigneeEmail: 'sari@example.com',
    });
    const kosong = list.find((n) => n.name === 'fake-kosong');
    assert.deepEqual([kosong.assigned, kosong.assigneeName, kosong.hasPage], [false, null, false]);
    assert.equal(list.find((n) => n.name === 'fake-ppi-tcd').hasPage, true);
    assert.equal(list.find((n) => n.name === 'admin').system, true);
    for (const n of list) assert.ok(!('assigneeId' in n), 'the page never gets the assignee ID');
    assert.deepEqual((await panel.reservedNames('TCD')).map((n) => n.name), ['fake-ppi-tcd']);
  });

  test('assignees: only accounts with one of the five member roles, by name or email', async () => {
    const { panel } = withTree();
    const all = await panel.assignees('');
    assert.deepEqual(all.map((a) => a.userId).sort(), ['fake-board01', 'fake-owner01', 'itadmin00001']);
    assert.deepEqual(await panel.assignees('BUDI@'), [{ userId: 'fake-board01', name: 'Fake Budi', email: 'budi@example.com', roles: ['board'] }]);
    assert.deepEqual(await panel.assignees('tanpa'), [], 'an account without a member role is not offered');
  });

  test('reserve a name for nobody or for a member; logged with the assignee when they have a members row', async () => {
    const { panel, store } = withTree();
    assert.deepEqual(await panel.reserveName(ME, { items: [{ name: 'fake-baru' }, { name: 'fake-baru2', assigneeId: 'fake-owner01' }, { name: 'fake-baru3', assigneeId: 'fake-board01' }] }),
      [{ name: 'fake-baru', result: 'ok' }, { name: 'fake-baru2', result: 'ok' }, { name: 'fake-baru3', result: 'ok' }]);
    assert.deepEqual(['fake-baru', 'fake-baru2', 'fake-baru3'].map((n) => [store.tables.names.get(n).kind, store.tables.names.get(n).assigneeId]),
      [['reserved', null], ['reserved', 'fake-owner01'], ['reserved', 'fake-board01']]);
    assert.deepEqual(logRows(store).map((r) => [r.action, r.treeName, r.userId, r.field, r.oldValue, r.newValue]), [
      ['reserve_name', 'fake-baru', null, null, null, null],
      ['reserve_name', 'fake-baru2', 'fake-owner01', null, null, null],
      ['reserve_name', 'fake-baru3', null, null, null, null],
    ]);
  });

  test('reserve: a taken or system name stays as it is; an account without a member role is refused', async () => {
    const { panel, store, logto } = withTree();
    assert.deepEqual(await panel.reserveName(ME, { items: [{ name: 'admin' }, { name: 'fake-sari' }, { name: 'fake-lama' }, { name: 'fake-kosong' }] }), [
      { name: 'admin', result: 'system_name' }, { name: 'fake-sari', result: 'taken' }, { name: 'fake-lama', result: 'taken' }, { name: 'fake-kosong', result: 'taken' },
    ]);
    assert.deepEqual(await panel.reserveName(ME, { items: [{ name: 'fake-baru', assigneeId: 'fake-norole1' }, { name: 'fake-baru2', assigneeId: 'fake-tidakada' }] }),
      [{ name: 'fake-baru', result: 'no_role' }, { name: 'fake-baru2', result: 'no_role' }]);
    assert.equal(store.tables.names.has('fake-baru'), false);
    assert.equal(store.tables.names.get('fake-sari').kind, 'handle');
    assert.equal(store.tables.changes.length, 0);
    // The role is checked live in Logto, not from the page.
    logto.roles.get('fake-norole1').add('alumni');
    assert.deepEqual(await panel.reserveName(ME, { items: [{ name: 'fake-baru', assigneeId: 'fake-norole1' }] }), [{ name: 'fake-baru', result: 'ok' }]);
  });

  test('assign, change and take away an assignee; unchanged is not logged', async () => {
    const { panel, store } = withTree();
    assert.deepEqual(await panel.assignName(ME, { items: [{ name: 'fake-kosong', assigneeId: 'fake-owner01' }] }), [{ name: 'fake-kosong', result: 'ok' }]);
    assert.deepEqual(await panel.assignName(ME, { items: [{ name: 'fake-kosong', assigneeId: 'fake-owner01' }] }), [{ name: 'fake-kosong', result: 'unchanged' }]);
    assert.deepEqual(await panel.assignName(ME, { items: [{ name: 'fake-ppi-tcd', assigneeId: 'fake-owner01' }] }), [{ name: 'fake-ppi-tcd', result: 'ok' }]);
    assert.deepEqual(await panel.assignName(ME, { items: [{ name: 'fake-kosong', assigneeId: null }] }), [{ name: 'fake-kosong', result: 'ok' }]);
    assert.equal(store.tables.names.get('fake-kosong').assigneeId, null);
    assert.equal(store.tables.names.get('fake-ppi-tcd').assigneeId, 'fake-owner01');
    assert.deepEqual(logRows(store).map((r) => [r.action, r.treeName, r.userId]), [
      ['assign_name', 'fake-kosong', 'fake-owner01'], ['assign_name', 'fake-ppi-tcd', 'fake-owner01'], ['assign_name', 'fake-kosong', null],
    ]);
  });

  test('assign: system names, handles and unknown names are refused; so is an account without a member role', async () => {
    const { panel, store } = withTree();
    assert.deepEqual(await panel.assignName(ME, { items: [{ name: 'admin', assigneeId: 'fake-owner01' }, { name: 'fake-sari', assigneeId: 'fake-owner01' }, { name: 'tidak-ada', assigneeId: null }] }), [
      { name: 'admin', result: 'system_name' }, { name: 'fake-sari', result: 'name_not_found' }, { name: 'tidak-ada', result: 'name_not_found' },
    ]);
    assert.deepEqual(await panel.assignName(ME, { items: [{ name: 'fake-kosong', assigneeId: 'fake-norole1' }] }), [{ name: 'fake-kosong', result: 'no_role' }]);
    assert.equal(store.tables.names.get('fake-kosong').assigneeId, null);
    assert.equal(store.tables.changes.length, 0);
  });

  test('unreserve: only a reserved name without a page; logged without a member', async () => {
    const { panel, store } = withTree();
    assert.deepEqual(await panel.unreserveName(ME, { items: [{ name: 'fake-dipegang' }, { name: 'fake-ppi-tcd' }, { name: 'admin' }, { name: 'fake-sari' }, { name: 'tidak-ada' }] }), [
      { name: 'fake-dipegang', result: 'ok' },
      { name: 'fake-ppi-tcd', result: 'has_page' },
      { name: 'admin', result: 'system_name' },
      { name: 'fake-sari', result: 'name_not_found' },
      { name: 'tidak-ada', result: 'name_not_found' },
    ]);
    assert.equal(store.tables.names.has('fake-dipegang'), false);
    assert.ok(store.tables.names.has('fake-ppi-tcd') && store.tables.names.has('admin') && store.tables.names.has('fake-sari'));
    assert.deepEqual(logRows(store), [{ actorId: ME, userId: null, action: 'unreserve_name', field: null, oldValue: null, newValue: null, linkCode: null, treeName: 'fake-dipegang' }]);
  });

  test('names: bad items and bodies are refused; bulk limit; a failed commit saves nothing', async () => {
    const { panel, store } = withTree();
    for (const item of [{ name: 'Fake-Baru' }, { name: 'ab' }, { name: 'fake-baru', assigneeId: "x' or 1=1" }, { name: 'fake-baru', assigneeId: 5 }, null]) {
      assert.deepEqual(await panel.reserveName(ME, { items: [item] }), [{ name: null, result: 'bad_request' }], JSON.stringify(item));
    }
    assert.deepEqual(await panel.unreserveName(ME, { items: [{ name: 'fake-kosong', assigneeId: null }] }), [{ name: null, result: 'bad_request' }]);
    await refused(panel.reserveName(ME, {}), 400, 'bad_request');
    const many = Array.from({ length: MAX_CHANGES + 1 }, (_, i) => ({ name: `nama${i}` }));
    for (const action of ['reserveName', 'assignName', 'unreserveName']) await refused(panel[action](ME, { items: many }), 400, 'too_many');
    store.commitFails = true;
    assert.deepEqual(await panel.reserveName(ME, { items: [{ name: 'fake-baru' }] }), [{ name: 'fake-baru', result: 'failed' }]);
    assert.equal(store.tables.names.has('fake-baru'), false);
    assert.equal(store.tables.changes.length, 0);
  });
});
