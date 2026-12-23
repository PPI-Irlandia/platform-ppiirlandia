// The pendataan rules in customData (apps/sso/docs/member-data.md, sections
// 1a, 1b and 2): display copy, changes that wait for IT (MEM-02), the
// alternative email, the graduation reminder and the switcher (notice v1.2,
// parts B1 and D). Made-up values only.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  applyChanges, campusEmailOf, canSwitchSignIn, compareVersions, isMonth, normalizeEmail,
  normalizeName, normalizeUniversity, readAlternativeEmail, readStudy, showGraduationReminder,
  splitStudyChange,
} from '../../web/notice.js';

const T1 = '2026-12-21T10:00:00.000Z';
const T2 = '2026-12-22T11:00:00.000Z';
const TODAY = new Date(T1);

/** As the import tool writes it (tools/import/lib.mjs withDisplay). */
const imported = Object.freeze({
  schema: 1,
  display: Object.freeze({
    campusEmail: 'fake.member@tcd.ie',
    university: 'Fake University Dublin',
    studyLevel: 'master',
    expectedGraduation: '2027-09',
    at: T1,
  }),
});
const study = (change = {}) => ({
  university: 'Fake University Dublin', studyLevel: 'master', expectedGraduation: '2027-09', ...change,
});

test('versions compare as numbers', () => {
  assert.ok(compareVersions('1.0', '1.2') < 0);
  assert.ok(compareVersions('1.10', '1.2') > 0);
  assert.equal(compareVersions('1.2', '1.2'), 0);
  assert.equal(compareVersions('1', '1.0'), 0);
});

test('field checks: name, university, email, month', () => {
  assert.equal(normalizeName('  Fake   Member '), 'Fake Member');
  for (const bad of ['', '   ', 'a'.repeat(129), 'x\u0007y', null, 7]) assert.equal(normalizeName(bad), null, String(bad));
  assert.equal(normalizeUniversity(' Fake  University '), 'Fake University');
  assert.equal(normalizeUniversity('u'.repeat(201)), null);
  assert.equal(normalizeEmail(' Fake.Member@Example.COM '), 'fake.member@example.com');
  for (const bad of ['fake', 'fake@', '@example.com', 'a b@example.com', `${'a'.repeat(250)}@x.ie`, null]) {
    assert.equal(normalizeEmail(bad), null, String(bad));
  }
  assert.ok(isMonth('2027-09', TODAY));
  for (const bad of ['2027-13', '2027-00', '2027-9', '27-09', '2027-09-01', '1990-01', '2040-01', null]) {
    assert.ok(!isMonth(bad, TODAY), String(bad));
  }
});

test('readStudy checks the display copy and the requests again (SEC-03)', () => {
  assert.deepEqual(readStudy(imported, TODAY), {
    display: {
      campusEmail: 'fake.member@tcd.ie',
      university: 'Fake University Dublin',
      studyLevel: 'master',
      expectedGraduation: '2027-09',
      programmeLength: null,
    },
    requests: {},
  });
  const odd = readStudy({
    display: { campusEmail: 'Fake@TCD.ie', university: '', studyLevel: 'professor', expectedGraduation: '2027-9', programmeLength: 12 },
    requests: {
      studyLevel: { value: 'phd', at: T1 },
      expectedGraduation: { value: 'soon', at: T1 },
      programmeLength: { value: '1_year_or_more', at: T1 },
    },
  }, TODAY);
  assert.deepEqual(odd.display, {
    campusEmail: null, university: null, studyLevel: null, expectedGraduation: null, programmeLength: null,
  });
  assert.deepEqual(odd.requests, { studyLevel: 'phd', programmeLength: '1_year_or_more' });
  // Months are never a programme length; the same length is not a request.
  const months = readStudy({
    display: { programmeLength: '1_year_or_more' },
    requests: { programmeLength: { value: '1_year_or_more', at: T1 } },
  }, TODAY);
  assert.equal(months.display.programmeLength, '1_year_or_more');
  assert.deepEqual(months.requests, {});
  assert.equal(readStudy({ display: { programmeLength: '9' } }, TODAY).display.programmeLength, null);
  // An "earlier" graduation is never a request; the same level is not either.
  const notRequests = readStudy({
    ...imported,
    requests: { expectedGraduation: { value: '2027-06', at: T1 }, studyLevel: { value: 'master', at: T1 } },
  }, TODAY);
  assert.deepEqual(notRequests.requests, {});
  for (const empty of [undefined, null, [], 'x', { display: [] }]) {
    assert.deepEqual(readStudy(empty, TODAY).requests, {});
    assert.equal(readStudy(empty, TODAY).display.university, null);
  }
});

test('MEM-02: which changes wait for IT', () => {
  const shown = readStudy(imported, TODAY).display;
  assert.deepEqual(splitStudyChange(shown, study()), { direct: {}, requests: {} });
  // Straight away: university, an earlier or the same graduation.
  assert.deepEqual(splitStudyChange(shown, study({ university: 'Fake Institute Cork', expectedGraduation: '2027-06' })), {
    direct: { university: 'Fake Institute Cork', expectedGraduation: '2027-06' },
    requests: {},
  });
  // Wait for IT: a later graduation, a different study level (up or down).
  assert.deepEqual(splitStudyChange(shown, study({ expectedGraduation: '2028-06', studyLevel: 'phd' })), {
    direct: {},
    requests: { expectedGraduation: '2028-06', studyLevel: 'phd' },
  });
  assert.deepEqual(splitStudyChange(shown, study({ studyLevel: 'bachelor' })).requests, { studyLevel: 'bachelor' });
  // University null: not chosen (the campus is not on the list yet), the
  // shown one stays.
  assert.deepEqual(splitStudyChange(shown, study({ university: null })), { direct: {}, requests: {} });
  // A first value is not a change (self sign-up's first B1).
  const none = readStudy({}, TODAY).display;
  assert.deepEqual(splitStudyChange(none, study()), {
    direct: { university: 'Fake University Dublin', studyLevel: 'master', expectedGraduation: '2027-09' },
    requests: {},
  });
});

test('MEM-02, notice v1.5: a first programme length applies, a different one waits for IT', () => {
  const shown = readStudy(imported, TODAY).display;
  assert.deepEqual(splitStudyChange(shown, study({ programmeLength: 'under_1_year' })), {
    direct: { programmeLength: 'under_1_year' },
    requests: {},
  });
  const withLength = { ...shown, programmeLength: 'under_1_year' };
  assert.deepEqual(splitStudyChange(withLength, study({ programmeLength: 'under_1_year' })), { direct: {}, requests: {} });
  // Either way (longer or shorter) waits: it decides Biasa or Luar Biasa.
  assert.deepEqual(splitStudyChange(withLength, study({ programmeLength: '1_year_or_more' })), {
    direct: {},
    requests: { programmeLength: '1_year_or_more' },
  });
  assert.deepEqual(
    splitStudyChange({ ...shown, programmeLength: '1_year_or_more' }, { programmeLength: 'under_1_year' }).requests,
    { programmeLength: 'under_1_year' },
  );
  // Only the programme length on the form (a v1.4 reader): nothing else moves.
  assert.deepEqual(splitStudyChange(shown, { programmeLength: '1_year_or_more' }), {
    direct: { programmeLength: '1_year_or_more' },
    requests: {},
  });
});

test('saving the programme length: display first, then a request; other open requests stay', () => {
  const first = applyChanges(imported, { study: { programmeLength: '1_year_or_more' } }, T2);
  assert.deepEqual(first.display, { ...imported.display, programmeLength: '1_year_or_more', at: T2 });
  assert.ok(!('requests' in first));
  const waiting = applyChanges(first, { study: study({ expectedGraduation: '2028-06', programmeLength: 'under_1_year' }) }, T2);
  assert.equal(waiting.display.programmeLength, '1_year_or_more');
  assert.deepEqual(waiting.requests, {
    expectedGraduation: { value: '2028-06', at: T2 },
    programmeLength: { value: 'under_1_year', at: T2 },
  });
  // Answering only the programme length keeps the open graduation request.
  const back = applyChanges(waiting, { study: { programmeLength: '1_year_or_more' } }, '2027-01-05T00:00:00.000Z');
  assert.deepEqual(back.requests, { expectedGraduation: { value: '2028-06', at: T2 } });
  assert.throws(() => applyChanges({}, { study: { programmeLength: 12 } }, T1), /programmeLength/);
  assert.throws(() => applyChanges({}, { study: { programmeLength: 'satu tahun' } }, T1), /programmeLength/);
});

test('saving: direct changes go into display, the rest into requests', () => {
  const data = applyChanges(imported, {
    study: study({ university: 'Fake Institute Cork', expectedGraduation: '2028-06', studyLevel: 'phd' }),
  }, T2);
  assert.deepEqual(data.display, {
    campusEmail: 'fake.member@tcd.ie',
    university: 'Fake Institute Cork',
    studyLevel: 'master',
    expectedGraduation: '2027-09',
    at: T2,
  });
  assert.deepEqual(data.requests, {
    studyLevel: { value: 'phd', at: T2 },
    expectedGraduation: { value: '2028-06', at: T2 },
  });
  // The input is not changed.
  assert.equal(imported.display.university, 'Fake University Dublin');
  // Saving the same request again keeps its time; nothing else changes.
  const again = applyChanges(data, { study: study({ university: 'Fake Institute Cork', expectedGraduation: '2028-06', studyLevel: 'phd' }) }, '2027-01-05T00:00:00.000Z');
  assert.deepEqual(again.requests, data.requests);
  assert.deepEqual(again.display, data.display);
  // Taking a request back (the shown value again) removes it; an earlier
  // graduation instead changes straight away and drops the request.
  const back = applyChanges(data, { study: study({ university: 'Fake Institute Cork', expectedGraduation: '2027-06' }) }, T2);
  assert.ok(!('requests' in back));
  assert.equal(back.display.expectedGraduation, '2027-06');
  assert.equal(back.display.studyLevel, 'master');
});

test('a self sign-up\'s first save records everything, the campus email once', () => {
  const first = applyChanges({}, { acknowledge: true, study: study(), campusEmail: 'fake.new@ucd.ie' }, T1);
  assert.deepEqual(first.display, {
    campusEmail: 'fake.new@ucd.ie',
    university: 'Fake University Dublin',
    studyLevel: 'master',
    expectedGraduation: '2027-09',
    at: T1,
  });
  assert.ok(!('requests' in first));
  const later = applyChanges(first, { campusEmail: 'fake.other@gmail.example' }, T2);
  assert.equal(later.display.campusEmail, 'fake.new@ucd.ie');
  assert.equal(later.display.at, T1);
});

test('a campus not on the list yet: the university is left as it was', () => {
  const kept = applyChanges(imported, { study: study({ university: null, expectedGraduation: '2027-06' }) }, T2);
  assert.equal(kept.display.university, 'Fake University Dublin');
  assert.equal(kept.display.expectedGraduation, '2027-06');
  const none = applyChanges({}, { study: study({ university: null }) }, T1);
  assert.ok(!('university' in none.display));
  assert.deepEqual(Object.keys(none.display).sort(), ['at', 'expectedGraduation', 'studyLevel']);
});

test('invalid study details or emails are never saved', () => {
  assert.throws(() => applyChanges({}, { study: study({ university: '' }) }, T1), /university/);
  assert.throws(() => applyChanges({}, { study: study({ studyLevel: 'professor' }) }, T1), /studyLevel/);
  assert.throws(() => applyChanges({}, { study: study({ expectedGraduation: '2027-13' }) }, T1), /expectedGraduation/);
  assert.throws(() => applyChanges({}, { campusEmail: 'Fake@TCD.ie' }, T1), /campusEmail/);
  assert.throws(() => applyChanges({}, { alternativeEmail: 'not an email' }, T1), /alternativeEmail/);
  // Never phone or county in the display copy, and nothing kept that failed the checks.
  const odd = applyChanges({ display: { university: '', phone: '+353870000000' } }, { study: study() }, T1);
  assert.deepEqual(Object.keys(odd.display).sort(), ['at', 'expectedGraduation', 'studyLevel', 'university']);
});

test('alternative email: added, kept, changed, removed', () => {
  const added = applyChanges(imported, { alternativeEmail: 'fake.member@example.com' }, T1);
  assert.deepEqual(added.alternativeEmail, { address: 'fake.member@example.com', at: T1 });
  assert.equal(readAlternativeEmail(added), 'fake.member@example.com');
  assert.deepEqual(applyChanges(added, { alternativeEmail: 'fake.member@example.com' }, T2).alternativeEmail, added.alternativeEmail);
  assert.deepEqual(applyChanges(added, { alternativeEmail: 'fake.other@example.com' }, T2).alternativeEmail, { address: 'fake.other@example.com', at: T2 });
  assert.ok(!('alternativeEmail' in applyChanges(added, { alternativeEmail: null }, T2)));
  assert.deepEqual(applyChanges(added, {}, T2).alternativeEmail, added.alternativeEmail);
  assert.equal(readAlternativeEmail({ alternativeEmail: { address: 'Fake@Example.com' } }), null);
  assert.equal(readAlternativeEmail({ alternativeEmail: 'fake@example.com' }), null);
});

test('campus email: from the display copy, else the sign-in email unless it is the alternative', () => {
  const withAlt = { ...imported, alternativeEmail: { address: 'fake.member@example.com', at: T1 } };
  assert.equal(campusEmailOf(withAlt, 'fake.member@example.com'), 'fake.member@tcd.ie');
  assert.equal(campusEmailOf({}, 'Fake.New@UCD.ie'), 'fake.new@ucd.ie');
  assert.equal(campusEmailOf({ alternativeEmail: { address: 'fake.member@example.com', at: T1 } }, 'fake.member@example.com'), null);
});

test('graduation reminder (part D): from 6 months before, while the campus email signs in', () => {
  const at = (date) => new Date(`${date}T12:00:00Z`);
  assert.equal(showGraduationReminder(imported, 'fake.member@tcd.ie', at('2027-02-28')), false);
  assert.equal(showGraduationReminder(imported, 'fake.member@tcd.ie', at('2027-03-01')), true);
  assert.equal(showGraduationReminder(imported, 'Fake.Member@TCD.ie', at('2028-01-01')), true);
  // Not once the alternative email signs in.
  const switched = { ...imported, alternativeEmail: { address: 'fake.member@example.com', at: T1 } };
  assert.equal(showGraduationReminder(switched, 'fake.member@example.com', at('2027-08-01')), false);
  // No date: whenever the campus email signs in.
  assert.equal(showGraduationReminder({}, 'fake.new@ucd.ie', TODAY), true);
  // A request for a later graduation does not move the reminder (display only).
  const asked = applyChanges(imported, { study: study({ expectedGraduation: '2029-06' }) }, T1);
  assert.equal(showGraduationReminder(asked, 'fake.member@tcd.ie', at('2027-03-01')), true);
  // Year boundary.
  const december = { display: { ...imported.display, expectedGraduation: '2027-01' } };
  assert.equal(showGraduationReminder(december, 'fake.member@tcd.ie', at('2026-06-30')), false);
  assert.equal(showGraduationReminder(december, 'fake.member@tcd.ie', at('2026-07-01')), true);
});

test('switcher (part D): only with a role and a different alternative email', () => {
  const withAlt = { ...imported, alternativeEmail: { address: 'fake.member@example.com', at: T1 } };
  assert.equal(canSwitchSignIn(withAlt, 'fake.member@tcd.ie', ['student']), true);
  assert.equal(canSwitchSignIn(withAlt, 'fake.member@example.com', ['alumni']), true);
  // Not verified yet (no role), or roles unknown: never to the alternative.
  assert.equal(canSwitchSignIn(withAlt, 'fake.member@tcd.ie', []), false);
  assert.equal(canSwitchSignIn(withAlt, 'fake.member@tcd.ie', null), false);
  assert.equal(canSwitchSignIn(imported, 'fake.member@tcd.ie', ['student']), false);
  const same = { ...imported, alternativeEmail: { address: 'fake.member@tcd.ie', at: T1 } };
  assert.equal(canSwitchSignIn(same, 'fake.member@tcd.ie', ['student']), false);
});
