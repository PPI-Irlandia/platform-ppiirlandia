// The pendataan rules in customData (apps/sso/docs/member-data.md, sections
// 1a, 1b and 2): display copy, changes that wait for IT (MEM-02), the
// alternative email, the graduation reminder and the switcher (notice v1.2,
// parts B1 and D), and alumni sign-up (notice v1.12). Made-up values only.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ALUMNI_YEARS, STATUSES,
  applyChanges, campusEmailOf, canSwitchSignIn, compareVersions, emailsOf, isMonth, normalizeEmail,
  normalizeName, normalizeProgrammeName, normalizeUniversity, readAlternativeEmail, readStudy, showGraduationReminder,
  splitStudyChange, statusOf, statusProblem,
} from '../../web/notice.js';
import { isUniversityEmail } from '../../web/campus.js';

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
      programmeName: null,
      expectedGraduation: '2027-09',
      programmeLength: null,
    },
    requests: {},
  });
  const odd = readStudy({
    display: { campusEmail: 'Fake@TCD.ie', university: '', studyLevel: 'professor', programmeName: 'fake@example.com', expectedGraduation: '2027-9', programmeLength: 12 },
    requests: {
      studyLevel: { value: 'phd', at: T1 },
      expectedGraduation: { value: 'soon', at: T1 },
      programmeLength: { value: '1_year_or_more', at: T1 },
    },
  }, TODAY);
  assert.deepEqual(odd.display, {
    campusEmail: null, university: null, studyLevel: null, programmeName: null, expectedGraduation: null, programmeLength: null,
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

test('programme name (notice v1.14): free text, checked, applied at once', () => {
  assert.equal(normalizeProgrammeName('  Computer   Science '), 'Computer Science');
  for (const good of ['AI', 'B.Sc. Nursing', 'M.Sc/B.Sc', 'B.Com', 'Law & <b>Politics</b>', 'Béaloideas', 'x'.repeat(100)]) assert.equal(normalizeProgrammeName(good), good);
  for (const bad of ['', ' ', 'A', 'x'.repeat(101), 'La\u0007w', 'Law\nPolitics', 'La\u200bw', 'https://example.com', 'www.example.com', 'example.ie', 'fake@example.com', null, undefined, 7]) {
    assert.equal(normalizeProgrammeName(bad), null, String(bad));
  }
  const shown = readStudy({ display: { ...imported.display, programmeName: 'Law' } }, TODAY).display;
  assert.equal(shown.programmeName, 'Law');
  assert.deepEqual(splitStudyChange(shown, study({ programmeName: 'Nursing' })), { direct: { programmeName: 'Nursing' }, requests: {} });
  assert.deepEqual(splitStudyChange(shown, study({ programmeName: 'Law' })), { direct: {}, requests: {} });
  const saved = applyChanges(imported, { study: { programmeName: 'Law' } }, T2);
  assert.deepEqual(saved.display, { ...imported.display, programmeName: 'Law', at: T2 });
  assert.ok(!('requests' in saved));
  for (const bad of ['', null, ' Law', 'www.example.com', 7]) {
    assert.throws(() => applyChanges({}, { study: { programmeName: bad } }, T1), /programmeName/, String(bad));
  }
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
  assert.equal(campusEmailOf(withAlt, 'fake.member@example.com', isUniversityEmail), 'fake.member@tcd.ie');
  assert.equal(campusEmailOf({}, 'Fake.New@UCD.ie', isUniversityEmail), 'fake.new@ucd.ie');
  assert.equal(campusEmailOf({ alternativeEmail: { address: 'fake.member@example.com', at: T1 } }, 'fake.member@example.com', isUniversityEmail), null);
});

test('graduation reminder (part D): from 6 months before, while the campus email signs in', () => {
  const at = (date) => new Date(`${date}T12:00:00Z`);
  assert.equal(showGraduationReminder(imported, 'fake.member@tcd.ie', isUniversityEmail, at('2027-02-28')), false);
  assert.equal(showGraduationReminder(imported, 'fake.member@tcd.ie', isUniversityEmail, at('2027-03-01')), true);
  assert.equal(showGraduationReminder(imported, 'Fake.Member@TCD.ie', isUniversityEmail, at('2028-01-01')), true);
  // Not once the alternative email signs in.
  const switched = { ...imported, alternativeEmail: { address: 'fake.member@example.com', at: T1 } };
  assert.equal(showGraduationReminder(switched, 'fake.member@example.com', isUniversityEmail, at('2027-08-01')), false);
  // No date: whenever the campus email signs in.
  assert.equal(showGraduationReminder({}, 'fake.new@ucd.ie', isUniversityEmail, TODAY), true);
  // A request for a later graduation does not move the reminder (display only).
  const asked = applyChanges(imported, { study: study({ expectedGraduation: '2029-06' }) }, T1);
  assert.equal(showGraduationReminder(asked, 'fake.member@tcd.ie', isUniversityEmail, at('2027-03-01')), true);
  // Year boundary.
  const december = { display: { ...imported.display, expectedGraduation: '2027-01' } };
  assert.equal(showGraduationReminder(december, 'fake.member@tcd.ie', isUniversityEmail, at('2026-06-30')), false);
  assert.equal(showGraduationReminder(december, 'fake.member@tcd.ie', isUniversityEmail, at('2026-07-01')), true);
});

test('switcher (part D): only with a role and a different alternative email', () => {
  const withAlt = { ...imported, alternativeEmail: { address: 'fake.member@example.com', at: T1 } };
  assert.equal(canSwitchSignIn(withAlt, 'fake.member@tcd.ie', ['student'], isUniversityEmail), true);
  assert.equal(canSwitchSignIn(withAlt, 'fake.member@example.com', ['alumni'], isUniversityEmail), true);
  // Not verified yet (no role), or roles unknown: never to the alternative.
  assert.equal(canSwitchSignIn(withAlt, 'fake.member@tcd.ie', [], isUniversityEmail), false);
  assert.equal(canSwitchSignIn(withAlt, 'fake.member@tcd.ie', null, isUniversityEmail), false);
  assert.equal(canSwitchSignIn(imported, 'fake.member@tcd.ie', ['student'], isUniversityEmail), false);
  const same = { ...imported, alternativeEmail: { address: 'fake.member@tcd.ie', at: T1 } };
  assert.equal(canSwitchSignIn(same, 'fake.member@tcd.ie', ['student'], isUniversityEmail), false);
});

// Alumni sign-up (notice v1.12, MEM-02): a personal address signs in, and is
// never recorded or shown as the campus email.
const PERSONAL = 'fake.alumni@example.com';
const OTHER = 'fake.other@example.com';
const withAlternative = (customData, address) => ({ ...customData, alternativeEmail: { address, at: T1 } });

test('a personal sign-in email is never the campus email', () => {
  assert.equal(campusEmailOf({}, PERSONAL, isUniversityEmail), null);
  assert.equal(campusEmailOf(withAlternative({}, OTHER), PERSONAL, isUniversityEmail), null);
  // What the pages save: no campus email in the display copy.
  const saved = applyChanges({}, {
    acknowledge: true,
    study: study({ expectedGraduation: '2026-06', programmeLength: '1_year_or_more' }),
    campusEmail: campusEmailOf({}, PERSONAL, isUniversityEmail) ?? undefined,
  }, T1);
  assert.ok(!('campusEmail' in saved.display));
  assert.ok(!JSON.stringify(saved).includes(PERSONAL));
  // A university address (also a subdomain) still is.
  assert.equal(campusEmailOf({}, 'fake@students.ucd.ie', isUniversityEmail), 'fake@students.ucd.ie');
  // A campus email recorded before v1.12 stays as it is.
  assert.equal(campusEmailOf(imported, PERSONAL, isUniversityEmail), 'fake.member@tcd.ie');
});

test('the addresses the account pages show', () => {
  const alternative = 'fake.member@example.com';
  assert.deepEqual(emailsOf(withAlternative(imported, alternative), 'fake.member@tcd.ie', isUniversityEmail),
    { campus: 'fake.member@tcd.ie', first: 'fake.member@tcd.ie', alternative });
  // The alternative email signs in: the campus email stays first.
  assert.deepEqual(emailsOf(withAlternative(imported, alternative), alternative, isUniversityEmail),
    { campus: 'fake.member@tcd.ie', first: 'fake.member@tcd.ie', alternative });
  // An alumni without a campus email.
  assert.deepEqual(emailsOf({}, 'Fake.Alumni@Example.com', isUniversityEmail), { campus: null, first: PERSONAL, alternative: null });
  assert.deepEqual(emailsOf(withAlternative({}, OTHER), PERSONAL, isUniversityEmail), { campus: null, first: PERSONAL, alternative: OTHER });
  // Switched, but the old address could not be saved: no alternative email.
  assert.deepEqual(emailsOf(withAlternative({}, OTHER), OTHER, isUniversityEmail), { campus: null, first: OTHER, alternative: null });
  assert.deepEqual(emailsOf({}, null, isUniversityEmail), { campus: null, first: null, alternative: null });
});

test('switcher and reminder without a campus email', () => {
  const two = withAlternative({}, OTHER);
  assert.equal(canSwitchSignIn(two, PERSONAL, ['alumni'], isUniversityEmail), true);
  // Never before IT verified the account (MEM-02).
  assert.equal(canSwitchSignIn(two, PERSONAL, [], isUniversityEmail), false);
  assert.equal(canSwitchSignIn(two, PERSONAL, null, isUniversityEmail), false);
  assert.equal(canSwitchSignIn({}, PERSONAL, ['alumni'], isUniversityEmail), false);
  assert.equal(canSwitchSignIn(withAlternative({}, PERSONAL), PERSONAL, ['alumni'], isUniversityEmail), false);
  // The reminder speaks about the campus email: not for a personal one.
  assert.equal(showGraduationReminder({}, PERSONAL, isUniversityEmail, TODAY), false);
  assert.equal(showGraduationReminder({ display: { ...imported.display, campusEmail: undefined, expectedGraduation: '2026-06' } }, PERSONAL, isUniversityEmail, TODAY), false);
});

test('Mahasiswa or Alumni: the graduation month says it, no field of its own', () => {
  // TODAY is in 2026-12.
  for (const hasCampusEmail of [true, false]) {
    assert.equal(statusOf('2027-01', hasCampusEmail, TODAY), 'student');
    assert.equal(statusOf('2026-11', hasCampusEmail, TODAY), 'alumni');
    for (const none of [null, undefined, '', '2026-13', 'soon']) assert.equal(statusOf(none, hasCampusEmail, TODAY), null, String(none));
  }
  // The graduation month itself: the campus email decides.
  assert.equal(statusOf('2026-12', true, TODAY), 'student');
  assert.equal(statusOf('2026-12', false, TODAY), 'alumni');
  const saved = applyChanges({}, { acknowledge: true, study: study({ expectedGraduation: '2026-06' }) }, T1);
  assert.ok(!/alumni|student/i.test(JSON.stringify(saved)));
});

test('"Status Anda" and the month: a student\'s is not past, an alumni\'s not in the future', () => {
  const problem = (status, month, shown) => statusProblem(status, month, { shown, today: TODAY });
  assert.deepEqual(STATUSES, ['student', 'alumni']);
  for (const none of ['', undefined, null, 'other']) assert.equal(problem(none, '2027-09'), 'status', String(none));

  for (const ok of ['2026-12', '2027-01', '2030-06']) assert.equal(problem('student', ok), null, ok);
  assert.equal(problem('student', '2026-11'), 'studentPast');
  for (const bad of ['', '2027-13', null]) assert.equal(problem('student', bad), 'studentMonth', String(bad));

  for (const ok of ['2026-12', '2026-11', '2024-09']) assert.equal(problem('alumni', ok), null, ok);
  assert.equal(problem('alumni', '2027-01'), 'alumniFuture');
  assert.equal(problem('alumni', '2040-01'), 'alumniFuture');
  for (const bad of ['', '2024-13', null]) assert.equal(problem('alumni', bad), 'alumniMonth', String(bad));
});

test('alumni for 5 years after the graduation month (AD Pasal 18)', () => {
  const problem = (month, shown) => statusProblem('alumni', month, { shown, today: TODAY });
  assert.equal(ALUMNI_YEARS, 5);
  assert.equal(problem('2021-12'), null, 'exactly 5 years ago');
  assert.equal(problem('2021-11'), 'alumniEnded');
  assert.equal(problem('2001-06'), 'alumniEnded');
  // An imported member's own month never blocks the form; another one does.
  assert.equal(problem('2021-11', '2021-11'), null);
  assert.equal(problem('2021-10', '2021-11'), 'alumniEnded');
});
