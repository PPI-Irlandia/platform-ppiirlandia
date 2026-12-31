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
    assert.deepEqual(whatToAsk(empty), {
      firstTime: true, acknowledge: true, details: true, programme: true, programmeName: true, items: ['phone', 'county'],
    });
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
  // The programme length is required: still missing, so still asked.
  assert.deepEqual(whatToAsk(data), { firstTime: false, acknowledge: false, details: false, programme: true, programmeName: true, items: [] });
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
  // A yes without a version is asked again (v1.2 widened the phone purpose).
  assert.deepEqual(choices.phone, { asked: false, given: false, value: null });
  // A value without a consent does not count.
  assert.deepEqual(choices.county, { asked: true, given: false, value: null });
  const odd = readChoices({ consents: { phone: { given: 'true' } }, noticeRead: { version: 1 } });
  assert.equal(odd.phone.asked, false);
  assert.equal(odd.noticeVersion, null);
});

test('a later notice version shows only what is new (MEM-01)', () => {
  const older = {
    schema: 1,
    noticeRead: { version: '1.0', at: T1 },
    consents: { county: { given: true, version: '1.0', at: T1 } },
    county: 'Cork',
  };
  assert.deepEqual(whatToAsk(older), { firstTime: false, acknowledge: true, details: true, programme: true, programmeName: true, items: ['phone'] });
  const done = applyChanges(older, {
    acknowledge: true,
    choices: { phone: { given: false } },
    study: { university: 'Fake University Dublin', studyLevel: 'master', programmeName: 'Computer Science', expectedGraduation: '2027-09', programmeLength: '1_year_or_more' },
  }, T2);
  assert.deepEqual(whatToAsk(done), { firstTime: false, acknowledge: false, details: false, programme: false, programmeName: false, items: [] });
  // The earlier county consent and value stay as they were.
  assert.deepEqual(done.consents.county, older.consents.county);
  assert.equal(done.county, older.county);
});

// As a v1.2 to v1.4 reader's customData looks: study details in the display copy.
const readBefore = (version) => ({
  schema: 1,
  noticeRead: { version, at: T1 },
  consents: { phone: { given: true, version, at: T1 }, county: { given: false, version, at: T1 } },
  phone: '+353870000000',
  display: { campusEmail: 'fake.member@tcd.ie', university: 'Fake University Dublin', studyLevel: 'master', expectedGraduation: '2027-09', at: T1 },
});

test('v1.5 added the programme length: a v1.2 to v1.4 reader is asked it, the programme name (v1.14) and the acknowledgement, nothing else', () => {
  for (const version of ['1.2', '1.3', '1.4']) {
    const before = readBefore(version);
    assert.deepEqual(whatToAsk(before), { firstTime: false, acknowledge: true, details: false, programme: true, programmeName: true, items: [] }, version);
    const done = applyChanges(before, { acknowledge: true, study: { programmeName: 'Computer Science', programmeLength: 'under_1_year' } }, T2);
    assert.deepEqual(done.noticeRead, { version: NOTICE_VERSION, at: T2 });
    assert.deepEqual(whatToAsk(done), { firstTime: false, acknowledge: false, details: false, programme: false, programmeName: false, items: [] }, version);
    // A first answer goes straight into the display copy; nothing else changes.
    assert.deepEqual(done.display, { ...before.display, programmeName: 'Computer Science', programmeLength: 'under_1_year', at: T2 });
    assert.ok(!('requests' in done));
    // Consents given under the earlier version keep their own version and time.
    assert.deepEqual(done.consents, before.consents);
    assert.equal(done.phone, before.phone);
  }
  // Acknowledging without answering leaves the question open (it is required).
  const skipped = applyChanges(readBefore('1.4'), { acknowledge: true }, T2);
  assert.equal(whatToAsk(skipped).programme, true);
});

test('v1.6 only changed section 9 and the information bar: a v1.5 reader is asked the acknowledgement (and the programme name of v1.14), nothing else', () => {
  const before = {
    ...readBefore('1.5'),
    display: { ...readBefore('1.5').display, programmeName: 'Computer Science', programmeLength: '1_year_or_more' },
  };
  assert.deepEqual(whatToAsk(before), { firstTime: false, acknowledge: true, details: false, programme: false, programmeName: true, items: [] });
  const done = applyChanges(before, { acknowledge: true }, T2);
  assert.deepEqual(done.noticeRead, { version: NOTICE_VERSION, at: T2 });
  assert.deepEqual(whatToAsk(done), { firstTime: false, acknowledge: false, details: false, programme: false, programmeName: false, items: [] });
  // No consent box: earlier answers keep their own version and time.
  assert.deepEqual(done.consents, before.consents);
  assert.deepEqual(done.display, before.display);
});

test('v1.7 added the short links (sections 3, 5 and 6, no new choice): a v1.6 reader is asked the acknowledgement (and the programme name of v1.14), nothing else', () => {
  const before = {
    ...readBefore('1.6'),
    display: { ...readBefore('1.6').display, programmeName: 'Computer Science', programmeLength: 'under_1_year' },
  };
  assert.deepEqual(whatToAsk(before), { firstTime: false, acknowledge: true, details: false, programme: false, programmeName: true, items: [] });
  const done = applyChanges(before, { acknowledge: true }, T2);
  assert.deepEqual(done.noticeRead, { version: NOTICE_VERSION, at: T2 });
  assert.deepEqual(whatToAsk(done), { firstTime: false, acknowledge: false, details: false, programme: false, programmeName: false, items: [] });
  // No consent box: earlier answers keep their own version and time.
  assert.deepEqual(done.consents, before.consents);
  assert.equal(done.phone, before.phone);
  assert.deepEqual(done.display, before.display);
  assert.ok(!('requests' in done));
});

test('v1.8 added the link pages (sections 3, 5 and 6; their consent is asked in the tree app, not here): a v1.7 reader is asked the acknowledgement (and the programme name of v1.14), nothing else', () => {
  const before = {
    ...readBefore('1.7'),
    display: { ...readBefore('1.7').display, programmeName: 'Computer Science', programmeLength: 'under_1_year' },
  };
  assert.deepEqual(whatToAsk(before), { firstTime: false, acknowledge: true, details: false, programme: false, programmeName: true, items: [] });
  const done = applyChanges(before, { acknowledge: true }, T2);
  assert.deepEqual(done.noticeRead, { version: NOTICE_VERSION, at: T2 });
  assert.deepEqual(whatToAsk(done), { firstTime: false, acknowledge: false, details: false, programme: false, programmeName: false, items: [] });
  // No consent box here: earlier answers keep their own version and time.
  assert.deepEqual(done.consents, before.consents);
  assert.equal(done.phone, before.phone);
  assert.deepEqual(done.display, before.display);
  assert.ok(!('requests' in done));
});

test('v1.9 added Blast Mail and the Brevo email note (sections 3, 5, 6 and 9, no new choice): a v1.8 reader is asked the acknowledgement (and the programme name of v1.14), nothing else', () => {
  const before = {
    ...readBefore('1.8'),
    display: { ...readBefore('1.8').display, programmeName: 'Computer Science', programmeLength: 'under_1_year' },
  };
  assert.deepEqual(whatToAsk(before), { firstTime: false, acknowledge: true, details: false, programme: false, programmeName: true, items: [] });
  const done = applyChanges(before, { acknowledge: true }, T2);
  assert.deepEqual(done.noticeRead, { version: NOTICE_VERSION, at: T2 });
  assert.deepEqual(whatToAsk(done), { firstTime: false, acknowledge: false, details: false, programme: false, programmeName: false, items: [] });
  // No consent box: earlier answers keep their own version and time.
  assert.deepEqual(done.consents, before.consents);
  assert.equal(done.phone, before.phone);
  assert.deepEqual(done.display, before.display);
  assert.ok(!('requests' in done));
});

test('v1.10 added Tulis Artikel (sections 3, 5 and 6; the name consent is asked in the artikel app, not here): a v1.9 reader is asked the acknowledgement (and the programme name of v1.14), nothing else', () => {
  const before = {
    ...readBefore('1.9'),
    display: { ...readBefore('1.9').display, programmeName: 'Computer Science', programmeLength: 'under_1_year' },
  };
  assert.deepEqual(whatToAsk(before), { firstTime: false, acknowledge: true, details: false, programme: false, programmeName: true, items: [] });
  const done = applyChanges(before, { acknowledge: true }, T2);
  assert.deepEqual(done.noticeRead, { version: NOTICE_VERSION, at: T2 });
  assert.deepEqual(whatToAsk(done), { firstTime: false, acknowledge: false, details: false, programme: false, programmeName: false, items: [] });
  // Versions compare as numbers: "1.10" is newer than "1.9", so a v1.9
  // reader is asked once, and nothing else comes back.
  assert.equal(whatToAsk({ ...done, noticeRead: { version: '1.9', at: T1 } }).acknowledge, true);
  // No consent box: earlier answers keep their own version and time.
  assert.deepEqual(done.consents, before.consents);
  assert.equal(done.phone, before.phone);
  assert.deepEqual(done.display, before.display);
  assert.ok(!('requests' in done));
});

test('v1.11 added Jastip Market (sections 3, 5 and 6; the contact consent is asked in the jastip app, not here): a v1.10 reader is asked the acknowledgement (and the programme name of v1.14), nothing else', () => {
  const before = {
    ...readBefore('1.10'),
    display: { ...readBefore('1.10').display, programmeName: 'Computer Science', programmeLength: 'under_1_year' },
  };
  assert.deepEqual(whatToAsk(before), { firstTime: false, acknowledge: true, details: false, programme: false, programmeName: true, items: [] });
  const done = applyChanges(before, { acknowledge: true }, T2);
  assert.deepEqual(done.noticeRead, { version: NOTICE_VERSION, at: T2 });
  assert.deepEqual(whatToAsk(done), { firstTime: false, acknowledge: false, details: false, programme: false, programmeName: false, items: [] });
  // Versions compare as numbers: "1.11" is newer than "1.10" and "1.9".
  assert.equal(whatToAsk({ ...done, noticeRead: { version: '1.10', at: T1 } }).acknowledge, true);
  assert.equal(whatToAsk({ ...done, noticeRead: { version: '1.9', at: T1 } }).acknowledge, true);
  // No consent box: earlier answers keep their own version and time.
  assert.deepEqual(done.consents, before.consents);
  assert.equal(done.phone, before.phone);
  assert.deepEqual(done.display, before.display);
  assert.ok(!('requests' in done));
});

test('v1.12 added alumni sign-up (B1 and section 4, no new choice): a v1.11 reader is asked the acknowledgement (and the programme name of v1.14), nothing else', () => {
  // A member whose graduation month is already over too: "Status Anda" is
  // only in the first pendataan, nobody fills it in again.
  for (const expectedGraduation of [readBefore('1.11').display.expectedGraduation, '2026-01']) {
    const before = {
      ...readBefore('1.11'),
      display: { ...readBefore('1.11').display, expectedGraduation, programmeName: 'Computer Science', programmeLength: 'under_1_year' },
    };
    assert.deepEqual(whatToAsk(before), { firstTime: false, acknowledge: true, details: false, programme: false, programmeName: true, items: [] });
    const done = applyChanges(before, { acknowledge: true }, T2);
    assert.deepEqual(done.noticeRead, { version: NOTICE_VERSION, at: T2 });
    assert.deepEqual(whatToAsk(done), { firstTime: false, acknowledge: false, details: false, programme: false, programmeName: false, items: [] });
    assert.equal(whatToAsk({ ...done, noticeRead: { version: '1.11', at: T1 } }).acknowledge, true);
    // No consent box: earlier answers keep their own version and time.
    assert.deepEqual(done.consents, before.consents);
    assert.equal(done.phone, before.phone);
    assert.deepEqual(done.display, before.display);
    assert.ok(!('requests' in done));
  }
});

test('v1.13 added names in Blast Mail (sections 3, 5 and 6, no new choice): a v1.12 reader is asked the acknowledgement (and the programme name of v1.14), nothing else', () => {
  const before = {
    ...readBefore('1.12'),
    display: { ...readBefore('1.12').display, programmeName: 'Computer Science', programmeLength: 'under_1_year' },
  };
  assert.deepEqual(whatToAsk(before), { firstTime: false, acknowledge: true, details: false, programme: false, programmeName: true, items: [] });
  const done = applyChanges(before, { acknowledge: true }, T2);
  assert.deepEqual(done.noticeRead, { version: NOTICE_VERSION, at: T2 });
  assert.deepEqual(whatToAsk(done), { firstTime: false, acknowledge: false, details: false, programme: false, programmeName: false, items: [] });
  assert.equal(whatToAsk({ ...done, noticeRead: { version: '1.12', at: T1 } }).acknowledge, true);
  // No consent box: earlier answers keep their own version and time.
  assert.deepEqual(done.consents, before.consents);
  assert.equal(done.phone, before.phone);
  assert.deepEqual(done.display, before.display);
  assert.ok(!('requests' in done));
});

test('v1.14 added the programme name: every earlier reader is asked it once, with the acknowledgement', () => {
  assert.equal(NOTICE_VERSION, '1.14');
  const before = {
    ...readBefore('1.13'),
    display: { ...readBefore('1.13').display, programmeLength: 'under_1_year' },
  };
  assert.deepEqual(whatToAsk(before), { firstTime: false, acknowledge: true, details: false, programme: false, programmeName: true, items: [] });
  const done = applyChanges(before, { acknowledge: true, study: { programmeName: 'Computer Science' } }, T2);
  assert.deepEqual(done.noticeRead, { version: '1.14', at: T2 });
  assert.deepEqual(whatToAsk(done), { firstTime: false, acknowledge: false, details: false, programme: false, programmeName: false, items: [] });
  assert.deepEqual(done.display, { ...before.display, programmeName: 'Computer Science', at: T2 });
  assert.deepEqual([done.consents, done.phone], [before.consents, before.phone]);
  assert.ok(!('requests' in done));
  // Required: acknowledging without it, or a value the daily job took away
  // (or never accepted), leaves the question open.
  assert.equal(whatToAsk(applyChanges(before, { acknowledge: true }, T2)).programmeName, true);
  for (const bad of ['www.example.com', ' Law', 'x', 7, null]) {
    assert.equal(whatToAsk({ ...done, display: { ...done.display, programmeName: bad } }).programmeName, true, String(bad));
  }
});

test('v1.2 widened the phone purpose: a yes from v1.0 is asked again, a no is not', () => {
  const yes = {
    noticeRead: { version: '1.1', at: T1 },
    consents: { phone: { given: true, version: '1.0', at: T1 }, county: { given: false, version: '1.0', at: T1 } },
    phone: '+353870000000',
  };
  // Still given (for the earlier purpose) until the member answers again.
  assert.deepEqual(readChoices(yes).phone, { asked: false, given: true, value: '+353870000000' });
  assert.deepEqual(whatToAsk(yes).items, ['phone']);
  // Ticked again (same number): a new record for the wider purpose.
  const again = applyChanges(yes, { acknowledge: true, choices: { phone: { given: true, value: '+353870000000' } } }, T2);
  assert.deepEqual(again.consents.phone, { given: true, version: NOTICE_VERSION, at: T2 });
  assert.deepEqual(whatToAsk(again).items, []);
  // Not ticked: withdrawn, the number is deleted in the same save.
  const no = applyChanges(yes, { acknowledge: true, choices: { phone: { given: false } } }, T2);
  assert.ok(!('phone' in no));
  assert.deepEqual(no.consents.phone, { given: false, version: NOTICE_VERSION, at: T2 });
  // A "no" from v1.0 stays a no.
  const said = { consents: { phone: { given: false, version: '1.0', at: T1 } } };
  assert.equal(readChoices(said).phone.asked, true);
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
