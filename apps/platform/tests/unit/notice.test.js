// The member's choices in Logto customData (apps/sso/docs/member-data.md):
// format checks, "only what is new", and withdrawing deletes the value
// (MEM-01, MEM-02, MEM-10). Made-up values only.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  COUNTIES, NOTICE_VERSION, applyChanges, forgetApp, isCounty, normalizePhone,
  readChoices, whatToAsk,
} from '../../web/notice.js';

const T1 = '2026-12-21T10:00:00.000Z';
const T2 = '2026-12-22T11:00:00.000Z';

test('phone numbers become E.164 or are refused', () => {
  assert.equal(normalizePhone('+353 87 000 0000'), '+353870000000');
  assert.equal(normalizePhone(' 00353 (87) 000-0000 '), '+353870000000');
  assert.equal(normalizePhone('+62.812.0000.0000'), '+6281200000000');
  for (const bad of ['', '087 000 0000', '+0 87 000 0000', '+353', 'abc', '+353 87 000 0000 ext 1',
    '+1234567890123456', null, undefined, 353870000000, `+353${'0'.repeat(40)}`]) {
    assert.equal(normalizePhone(bad), null, String(bad));
  }
});

test('counties: the 26 of Ireland, exact names', () => {
  assert.equal(COUNTIES.length, 26);
  assert.ok(isCounty('Dublin'));
  for (const bad of ['dublin', 'Belfast', 'Antrim', '', null, 'Dublin ']) assert.ok(!isCounty(bad), String(bad));
});

test('a new member is asked everything, nothing is pre-ticked', () => {
  for (const empty of [undefined, null, {}, [], 'text']) {
    assert.deepEqual(whatToAsk(empty), { firstTime: true, acknowledge: true, items: ['phone', 'county'] });
    const choices = readChoices(empty);
    assert.equal(choices.phone.given, false);
    assert.equal(choices.county.given, false);
  }
});

test('acknowledging only: optional items recorded as not given, no values', () => {
  const data = applyChanges({}, {
    acknowledge: true,
    choices: { phone: { given: false }, county: { given: false } },
  }, T1);
  assert.deepEqual(data, {
    schema: 1,
    noticeRead: { version: NOTICE_VERSION, at: T1 },
    consents: {
      phone: { given: false, version: NOTICE_VERSION, at: T1 },
      county: { given: false, version: NOTICE_VERSION, at: T1 },
    },
  });
  assert.deepEqual(whatToAsk(data), { firstTime: false, acknowledge: false, items: [] });
});

test('giving both, then changing a value keeps the original consent record', () => {
  const first = applyChanges({}, {
    acknowledge: true,
    choices: { phone: { given: true, value: '+353870000000' }, county: { given: true, value: 'Cork' } },
  }, T1);
  assert.equal(first.phone, '+353870000000');
  assert.equal(first.county, 'Cork');
  assert.deepEqual(first.consents.phone, { given: true, version: NOTICE_VERSION, at: T1 });
  const changed = applyChanges(first, { choices: { county: { given: true, value: 'Galway' } } }, T2);
  assert.equal(changed.county, 'Galway');
  assert.deepEqual(changed.consents.county, { given: true, version: NOTICE_VERSION, at: T1 });
  assert.deepEqual(changed.noticeRead, first.noticeRead);
  assert.deepEqual(readChoices(changed).county, { asked: true, given: true, value: 'Galway' });
});

test('withdrawing deletes the value in the same save (MEM-10)', () => {
  const given = applyChanges({}, {
    acknowledge: true,
    choices: { phone: { given: true, value: '+353870000000' }, county: { given: true, value: 'Cork' } },
  }, T1);
  const withdrawn = applyChanges(given, { choices: { phone: { given: false } } }, T2);
  assert.ok(!('phone' in withdrawn));
  assert.equal(withdrawn.county, 'Cork');
  assert.deepEqual(withdrawn.consents.phone, { given: false, version: NOTICE_VERSION, at: T2 });
  assert.deepEqual(readChoices(withdrawn).phone, { asked: true, given: false, value: null });
  // Saying no again changes nothing; giving again is a new consent record.
  assert.deepEqual(applyChanges(withdrawn, { choices: { phone: { given: false } } }, T1).consents.phone, withdrawn.consents.phone);
  const again = applyChanges(withdrawn, { choices: { phone: { given: true, value: '+353870000001' } } }, T1);
  assert.deepEqual(again.consents.phone, { given: true, version: NOTICE_VERSION, at: T1 });
  assert.equal(again.phone, '+353870000001');
});

test('input is not changed, unknown keys are kept', () => {
  const current = Object.freeze({ other: { kept: true }, consents: Object.freeze({}) });
  const data = applyChanges(current, { acknowledge: true, choices: { phone: { given: false } } }, T1);
  assert.deepEqual(data.other, { kept: true });
  assert.deepEqual(current.consents, {});
});

test('invalid values are never saved', () => {
  assert.throws(() => applyChanges({}, { choices: { phone: { given: true, value: '0870000000' } } }, T1), /phone/);
  assert.throws(() => applyChanges({}, { choices: { county: { given: true, value: 'Atlantis' } } }, T1), /county/);
  assert.throws(() => applyChanges({}, { choices: { county: { given: 'yes' } } }, T1), /county/);
});

test('readChoices checks what it reads again (SEC-03)', () => {
  const sneaky = {
    noticeRead: { version: NOTICE_VERSION, at: T1 },
    phone: '<script>',
    county: 'Cork',
    consents: { phone: { given: true }, county: { given: false } },
  };
  const choices = readChoices(sneaky);
  assert.deepEqual(choices.phone, { asked: true, given: false, value: null });
  // A value without a consent does not count.
  assert.deepEqual(choices.county, { asked: true, given: false, value: null });
  const odd = readChoices({ consents: { phone: { given: 'true' } }, noticeRead: { version: 1 } });
  assert.equal(odd.phone.asked, false);
  assert.equal(odd.noticeVersion, null);
});

test('a later notice version shows only what is new (MEM-01)', () => {
  const older = {
    schema: 1,
    noticeRead: { version: '0.9', at: T1 },
    consents: { phone: { given: true, version: '0.9', at: T1 } },
    phone: '+353870000000',
  };
  assert.deepEqual(whatToAsk(older), { firstTime: false, acknowledge: true, items: ['county'] });
  const done = applyChanges(older, { acknowledge: true, choices: { county: { given: false } } }, T2);
  assert.deepEqual(whatToAsk(done), { firstTime: false, acknowledge: false, items: [] });
  // The earlier phone consent and value stay as they were.
  assert.deepEqual(done.consents.phone, older.consents.phone);
  assert.equal(done.phone, older.phone);
});

test('forgetApp removes one app\'s sign-in data only', () => {
  const store = new Map([
    ['logto:fakeapp0001', 'x'], ['logto:fakeapp0001:idToken', 'x'], ['logto:fakeapp0001:refreshToken', 'x'],
    ['logto:fakeapp00012:idToken', 'keep'], ['logto:otherapp0001:idToken', 'keep'], ['ppi:infobar', '1'],
  ]);
  const storage = {
    get length() { return store.size; },
    key: (i) => [...store.keys()][i] ?? null,
    removeItem: (name) => store.delete(name),
  };
  forgetApp(storage, 'fakeapp0001');
  assert.deepEqual([...store.keys()], ['logto:fakeapp00012:idToken', 'logto:otherapp0001:idToken', 'ppi:infobar']);
});
