// The lifecycle job's parts. Made-up data only.

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  LifecycleError, Logto, Neon, addMonths, alumniCheckSql, applySql, changeToAlumni, fixCustomData, isMonth, jsonLiteral, parseCounts, pgEnv, plan,
  logAlumniSql, readMemberData, runPsql, SNAPSHOT_SQL, sameStudyParts,
} from '../lib.mjs';
import { FAKE_INSTITUTIONS, FakeLogto, FakeNeon, TODAY, account, daysAgo } from './fakes.mjs';

const OFFICIAL = new Set(FAKE_INSTITUTIONS.institutions.map((i) => i.name));
const AT = '2026-12-20T10:00:00.000Z';

function member(user_id, fields = {}) {
  return {
    user_id, source: 'self_signup', verified: true, eligible: true, membership_type: null, university: null,
    study_level: null, programme_name: null, expected_graduation: null, programme_length: null, status: 'active', status_override: false,
    ireland_due: false, ...fields,
  };
}

function planOf(users, neon = {}) {
  return plan({
    users,
    neon: { members: [], emails: [], corrections: [], consents: [], old_corrections: 0, ...neon },
    institutions: FAKE_INSTITUTIONS,
    today: TODAY,
    now: TODAY,
  });
}

test('IT change log: old rows counted, null before sql/it-panel.sql', () => {
  assert.equal(planOf([]).counts.changesCleaned, null);
  assert.equal(planOf([], { old_changes: null }).counts.changesCleaned, null);
  assert.equal(planOf([], { old_changes: 4 }).counts.changesCleaned, 4);
});

test('months: the window of the account pages; addMonths in UTC', () => {
  assert.ok(isMonth('2027-09', TODAY));
  for (const v of ['2027-9', '2027-13', '1990-01', '2040-01', 202709, null]) assert.ok(!isMonth(v, TODAY), String(v));
  assert.equal(new Date(addMonths(Date.UTC(2026, 8, 22), 3)).toISOString(), '2026-12-22T00:00:00.000Z');
});

test('customData is checked again: bad values are left out and counted', () => {
  const cd = readMemberData({
    noticeRead: { version: '1.2', at: AT },
    consents: { phone: { given: true, version: '1.2', at: AT }, county: { given: 'yes', version: '1.2' }, other: { given: true } },
    phone: '+3531234', // too short
    county: 'Dublin',
    alternativeEmail: { address: 'Fake-Alt@Example.com' }, // not lowercased
    display: { university: 'Fake University', studyLevel: 'master', programmeName: 'mail me: fake@example.com', expectedGraduation: '2027-09', programmeLength: '1_year_or_more', at: AT },
    requests: {
      studyLevel: { value: 'phd', at: AT }, expectedGraduation: { value: 'soon' },
      programmeLength: { value: 12, at: AT }, // months are not a choice
    },
    extra: 1,
  }, { officialNames: OFFICIAL, today: TODAY });
  assert.deepEqual(Object.keys(cd.consents).sort(), ['notice', 'phone']);
  assert.equal(cd.phone, null);
  assert.equal(cd.county, 'Dublin');
  assert.equal(cd.alternative, null);
  assert.deepEqual(cd.display, { university: null, studyLevel: 'master', programmeName: null, expectedGraduation: '2027-09', programmeLength: '1_year_or_more' });
  assert.deepEqual(cd.requests, { studyLevel: { value: 'phd', at: Date.parse(AT) } });
  assert.equal(cd.unknownKeys, 1);
  // county consent, phone, alternativeEmail, display.university, display.programmeName,
  // requests.expectedGraduation, requests.programmeLength
  assert.equal(cd.invalid, 7);
  assert.equal(readMemberData({ display: { programmeLength: 'two_years' } }, { officialNames: OFFICIAL, today: TODAY }).invalid, 1);
});

test('fixCustomData: unknown keys and phone or county without consent go, the rest stays', () => {
  const before = {
    noticeRead: { version: '1.2', at: AT },
    consents: { phone: { given: false, version: '1.2', at: AT }, county: { given: true, version: '1.2', at: AT } },
    phone: '+353871234567',
    county: 'Cork',
    requests: { studyLevel: { value: 'phd', at: AT }, expectedGraduation: { value: '2028-01', at: AT } },
    extra: 'x',
  };
  const r = fixCustomData(before, { dropRequests: ['studyLevel'] });
  assert.equal(r.changed, true);
  assert.equal(r.removedOptional, 1);
  assert.equal(r.removedUnknown, 1);
  assert.deepEqual(r.data, {
    noticeRead: before.noticeRead, consents: before.consents, county: 'Cork',
    requests: { expectedGraduation: { value: '2028-01', at: AT } },
  });
  assert.ok('extra' in before, 'the input is not changed');

  const shown = fixCustomData({ noticeRead: before.noticeRead }, { display: { university: 'Trinity College Dublin', at: AT } });
  assert.deepEqual(shown.data, { noticeRead: before.noticeRead, schema: 1, display: { university: 'Trinity College Dublin', at: AT } });
  assert.deepEqual(fixCustomData({ display: { at: AT }, schema: 1 }, { display: null }).data, { schema: 1 });
  assert.equal(fixCustomData({ noticeRead: before.noticeRead }).changed, false);
});

test('plan: a new member with a role gets a verified row, the campus email, consents and the study details', () => {
  const p = planOf([account('fakeuser-1', {
    roleNames: ['student'],
    primaryEmail: 'fake-ppi-test-10@tcd.ie',
    customData: {
      noticeRead: { version: '1.2', at: AT },
      display: { university: 'Trinity College Dublin', studyLevel: 'master', expectedGraduation: '2027-09', at: AT },
      extra: true,
    },
  })]);
  assert.deepEqual(p.neon.addMembers, [{ user_id: 'fakeuser-1', verified: true }]);
  assert.deepEqual(p.neon.addEmails, [{ email: 'fake-ppi-test-10@tcd.ie', user_id: 'fakeuser-1', kind: 'campus', source: 'self_signup', verified: true }]);
  assert.deepEqual(p.neon.consents, [{
    user_id: 'fakeuser-1', choice: 'notice', given: true, version: '1.2', device_at: AT, recorded_at: new Date(daysAgo(1)).toISOString(),
  }]);
  assert.deepEqual(p.neon.study, [{ user_id: 'fakeuser-1', university: 'Trinity College Dublin', study_level: 'master', expected_graduation: '2027-09-01' }]);
  assert.deepEqual(p.neon.membershipType, [], 'not eligible yet: IT decides');
  assert.equal(p.fixes.length, 1);
  assert.deepEqual(p.fixes[0].display, {
    campusEmail: 'fake-ppi-test-10@tcd.ie', university: 'Trinity College Dublin', studyLevel: 'master', expectedGraduation: '2027-09', at: TODAY.toISOString(),
  });
  assert.deepEqual(p.deletes, []);
  const c = p.counts;
  assert.deepEqual([c.membersAdded, c.verified, c.emailsAdded, c.consentsRecorded, c.studyApplied, c.customDataFixed, c.unknownKeysRemoved, c.waiting],
    [1, 1, 1, 1, 1, 1, 1, 0]);
});

test('plan: unverified sign-ups are deleted after 3 months, with an anonymous statistics row when the year is known', () => {
  const p = planOf([
    account('fakeuser-old', {
      createdAt: daysAgo(100),
      customData: {
        consents: { county: { given: true, version: '1.2', at: AT } },
        county: 'Galway',
        display: { studyLevel: 'bachelor', programmeName: 'Very Rare Studies', expectedGraduation: '2027-06', at: AT },
      },
    }),
    account('fakeuser-old-2', { createdAt: daysAgo(100), customData: { county: 'Cork' } }),
    account('fakeuser-young', { createdAt: daysAgo(80), primaryEmail: 'fake-ppi-test-11@example.com' }),
    account('fakeuser-role', { createdAt: daysAgo(400), roleNames: ['student'] }),
    account('fakeuser-kept', { createdAt: daysAgo(400) }),
    account('fakeuser-imp', { createdAt: daysAgo(400) }),
  ], {
    members: [
      member('fakeuser-kept', { verified: false, status_override: true }),
      member('fakeuser-imp', { source: 'imported', verified: false }),
    ],
  });
  assert.deepEqual(p.deletes.sort(), ['fakeuser-old', 'fakeuser-old-2']);
  assert.deepEqual(p.neon.markDeleting.sort(), ['fakeuser-old', 'fakeuser-old-2']);
  assert.deepEqual(p.neon.addMembers.filter((m) => m.user_id.startsWith('fakeuser-old')).map((m) => m.verified), [false, false]);
  // fakeuser-old-2 gave no graduation year: its row has an empty year, and
  // no county (no consent).
  assert.deepEqual(p.neon.stats.sort((a, b) => (b.year ?? 0) - (a.year ?? 0)), [
    { university: null, study_level: 'bachelor', year: 2027, county: 'Galway' },
    { university: null, study_level: null, year: null, county: null },
  ]);
  // The programme name is never in the anonymous record (notice v1.14): a
  // rare one could identify someone.
  assert.doesNotMatch(JSON.stringify(p.neon.stats), /Rare|programme/);
  const c = p.counts;
  assert.deepEqual([c.unverifiedDeleted, c.statsRows, c.statsNoYear, c.waiting, c.waitingOutsideList], [2, 2, 1, 3, 1]);
});

test('plan: a deletion that did not finish is retried, unless IT gave a role since', () => {
  const p = planOf([account('fakeuser-d1'), account('fakeuser-d2', { roleNames: ['student'] })], {
    members: [member('fakeuser-d1', { verified: false, status: 'deleting' }), member('fakeuser-d2', { verified: false, status: 'deleting' })],
  });
  assert.deepEqual(p.deletes, ['fakeuser-d1']);
  assert.deepEqual(p.neon.markDeleting, [], 'already marked');
  assert.deepEqual(p.neon.undelete, ['fakeuser-d2']);
  assert.deepEqual([p.counts.deleteRetry, p.counts.deletingHasRole], [1, 1]);
});

test('plan: study changes: direct, queued for IT, and answered requests', () => {
  const official = { university: 'University College Dublin', study_level: 'master', expected_graduation: '2027-09', programme_length: '1_year_or_more' };
  const p = planOf([
    // A later graduation and another level wait for IT; the display copy shows Neon's values again.
    account('fakeuser-q', { customData: { display: { university: 'University College Dublin', studyLevel: 'phd', expectedGraduation: '2028-01', at: AT } } }),
    // An earlier graduation is applied at once.
    account('fakeuser-e', { customData: { requests: { expectedGraduation: { value: '2027-06', at: AT } } } }),
    // IT refused the request after it was made: it leaves customData.
    account('fakeuser-a', { customData: { requests: { studyLevel: { value: 'phd', at: AT } } } }),
    // Already waiting: not queued twice.
    account('fakeuser-w', { customData: { requests: { expectedGraduation: { value: '2028-01', at: AT } } } }),
  ], {
    members: ['fakeuser-q', 'fakeuser-e', 'fakeuser-a', 'fakeuser-w'].map((id) => member(id, official)),
    corrections: [
      { user_id: 'fakeuser-a', field: 'study_level', proposed: 'phd', decided_at: '2026-12-21T09:00:00+00:00' },
      { user_id: 'fakeuser-w', field: 'expected_graduation', proposed: '2028-01', decided_at: null },
    ],
  });
  assert.deepEqual(p.neon.corrections, [
    { user_id: 'fakeuser-q', field: 'study_level', proposed: 'phd' },
    { user_id: 'fakeuser-q', field: 'expected_graduation', proposed: '2028-01' },
  ]);
  assert.deepEqual(p.neon.study, [{ user_id: 'fakeuser-e', expected_graduation: '2027-06-01' }]);
  const fix = Object.fromEntries(p.fixes.map((f) => [f.userId, f]));
  assert.deepEqual(fix['fakeuser-q'].display, {
    university: 'University College Dublin', studyLevel: 'master', expectedGraduation: '2027-09', programmeLength: '1_year_or_more',
    at: TODAY.toISOString(),
  });
  assert.deepEqual(fix['fakeuser-e'].dropRequests, ['expectedGraduation']);
  assert.equal(fix['fakeuser-e'].display.expectedGraduation, '2027-06');
  assert.deepEqual(fix['fakeuser-a'].dropRequests, ['studyLevel']);
  assert.deepEqual(fix['fakeuser-w'].dropRequests, []);
  const c = p.counts;
  assert.deepEqual([c.correctionsQueued, c.correctionsWaiting, c.requestsAnswered, c.studyApplied], [2, 3, 1, 1]);
});

test('plan: membership type from the programme length and the graduation month (AD Pasal 18)', () => {
  const p = planOf(['long', 'short', 'passed', 'over5', 'unknown', 'nograd', 'override', 'same'].map((id) => account(`fakeuser-${id}`, { roleNames: ['student'] })), {
    members: [
      member('fakeuser-long', { expected_graduation: '2027-09', programme_length: '1_year_or_more' }),
      member('fakeuser-short', { expected_graduation: '2027-09', programme_length: 'under_1_year' }),
      member('fakeuser-passed', { expected_graduation: '2026-06', programme_length: '1_year_or_more', membership_type: 'biasa' }),
      member('fakeuser-over5', { expected_graduation: '2021-06', programme_length: '1_year_or_more', membership_type: 'luar_biasa' }),
      member('fakeuser-unknown', { expected_graduation: '2027-09' }),
      member('fakeuser-nograd', { programme_length: '1_year_or_more' }),
      member('fakeuser-override', { expected_graduation: '2026-06', status_override: true, membership_type: 'biasa' }),
      member('fakeuser-same', { expected_graduation: '2027-09', programme_length: '1_year_or_more', membership_type: 'biasa', ireland_due: true }),
    ],
  });
  assert.deepEqual(p.neon.membershipType, [
    { user_id: 'fakeuser-long', membership_type: 'biasa' },
    { user_id: 'fakeuser-short', membership_type: 'luar_biasa' },
    { user_id: 'fakeuser-passed', membership_type: 'luar_biasa' },
  ]);
  assert.deepEqual([p.counts.typeSet, p.counts.endedDue, p.counts.typeUnknown, p.counts.irelandDue], [3, 1, 2, 1]);
});

test('plan: programme length (notice v1.5): a first answer applies and sets the type, a different one waits for IT', () => {
  const p = planOf([
    // First answer, on the display copy: applied, and the type follows in the same run.
    account('fakeuser-first', { roleNames: ['student'], customData: { display: { programmeLength: 'under_1_year', at: AT } } }),
    // First answer as a request: applied, the request leaves customData.
    account('fakeuser-req', { roleNames: ['student'], customData: { requests: { programmeLength: { value: '1_year_or_more', at: AT } } } }),
    // A different length: waits for IT (MEM-02), the type stays.
    account('fakeuser-change', { roleNames: ['student'], customData: { requests: { programmeLength: { value: 'under_1_year', at: AT } } } }),
    // IT refused it after it was asked: the request leaves customData.
    account('fakeuser-refused', { roleNames: ['student'], customData: { requests: { programmeLength: { value: 'under_1_year', at: AT } } } }),
    // Asking for the official value again: the request is dropped.
    account('fakeuser-same', { roleNames: ['student'], customData: { requests: { programmeLength: { value: '1_year_or_more', at: AT } } } }),
  ], {
    members: [
      member('fakeuser-first', { expected_graduation: '2027-09' }),
      member('fakeuser-req', { expected_graduation: '2027-09' }),
      member('fakeuser-change', { expected_graduation: '2027-09', programme_length: '1_year_or_more', membership_type: 'biasa' }),
      member('fakeuser-refused', { expected_graduation: '2027-09', programme_length: '1_year_or_more', membership_type: 'biasa' }),
      member('fakeuser-same', { expected_graduation: '2027-09', programme_length: '1_year_or_more', membership_type: 'biasa' }),
    ],
    corrections: [{ user_id: 'fakeuser-refused', field: 'programme_length', proposed: 'under_1_year', decided_at: '2026-12-21T09:00:00+00:00' }],
  });
  assert.deepEqual(p.neon.study, [
    { user_id: 'fakeuser-first', programme_length: 'under_1_year' },
    { user_id: 'fakeuser-req', programme_length: '1_year_or_more' },
  ]);
  assert.deepEqual(p.neon.corrections, [{ user_id: 'fakeuser-change', field: 'programme_length', proposed: 'under_1_year' }]);
  assert.deepEqual(p.neon.membershipType, [
    { user_id: 'fakeuser-first', membership_type: 'luar_biasa' },
    { user_id: 'fakeuser-req', membership_type: 'biasa' },
  ]);
  const fix = Object.fromEntries(p.fixes.map((f) => [f.userId, f]));
  assert.equal(fix['fakeuser-first'].display.programmeLength, 'under_1_year');
  assert.deepEqual(fix['fakeuser-req'].dropRequests, ['programmeLength']);
  assert.equal(fix['fakeuser-req'].display.programmeLength, '1_year_or_more');
  assert.deepEqual(fix['fakeuser-change'].dropRequests, []);
  assert.equal(fix['fakeuser-change'].display.programmeLength, '1_year_or_more', 'the display copy shows the official value');
  assert.deepEqual(fix['fakeuser-refused'].dropRequests, ['programmeLength']);
  assert.deepEqual(fix['fakeuser-same'].dropRequests, ['programmeLength']);
  assert.equal(p.counts.requestsAnswered, 1);
});

test('plan: Program studi (notice v1.14): every change applies at once, a bad value is put back, never queued for IT', () => {
  const p = planOf([
    account('fakeuser-first', { customData: { display: { programmeName: 'Computer Science', at: AT } } }),
    account('fakeuser-other', { customData: { display: { programmeName: 'Law', at: AT } } }),
    account('fakeuser-same', { customData: { display: { programmeName: 'Nursing', at: AT } } }),
    // A link, and an old open page that saved without the field: Neon's value comes back.
    account('fakeuser-bad', { customData: { display: { programmeName: 'www.example.com', at: AT } } }),
    account('fakeuser-gone', { customData: { display: { studyLevel: 'master', at: AT } } }),
    // A bad first value leaves customData, so the member is asked again.
    account('fakeuser-new', { customData: { display: { programmeName: 'x', at: AT } } }),
  ], {
    members: [
      member('fakeuser-first'),
      ...['other', 'same', 'bad', 'gone'].map((n) => member(`fakeuser-${n}`, { study_level: 'master', programme_name: 'Nursing' })),
      member('fakeuser-new'),
    ],
  });
  assert.deepEqual(p.neon.study, [
    { user_id: 'fakeuser-first', programme_name: 'Computer Science' },
    { user_id: 'fakeuser-other', programme_name: 'Law' },
  ]);
  assert.deepEqual(p.neon.corrections, []);
  assert.deepEqual(p.neon.membershipType, [], 'no effect on Jenis keanggotaan');
  assert.deepEqual(p.toAlumni, [], 'no effect on roles');
  const fix = Object.fromEntries(p.fixes.map((f) => [f.userId, f.display?.programmeName]));
  assert.deepEqual([fix['fakeuser-other'], fix['fakeuser-bad'], fix['fakeuser-gone'], fix['fakeuser-new']], ['Law', 'Nursing', 'Nursing', undefined]);
  assert.ok('fakeuser-new' in fix, 'the bad value is removed');
  assert.equal(p.counts.invalid, 2);
});

test('plan: emails: a taken-back alternative goes, one address never goes to two accounts', () => {
  const p = planOf([
    account('fakeuser-1', { roleNames: ['student'], primaryEmail: 'fake-ppi-test-20@tcd.ie', customData: { alternativeEmail: { address: 'fake-ppi-test-21@example.com', at: AT } } }),
    account('fakeuser-2', { roleNames: ['student'], primaryEmail: 'fake-ppi-test-21@example.com' }),
    account('fakeuser-3', { roleNames: ['student'], primaryEmail: 'fake-ppi-test-22@tcd.ie' }),
  ], {
    members: ['fakeuser-1', 'fakeuser-2', 'fakeuser-3'].map((id) => member(id)),
    emails: [
      { email: 'fake-ppi-test-20@tcd.ie', user_id: 'fakeuser-1', kind: 'campus', verified: true },
      { email: 'fake-ppi-test-29@example.com', user_id: 'fakeuser-1', kind: 'alternative', verified: false },
      { email: 'fake-ppi-test-22@tcd.ie', user_id: 'fakeuser-3', kind: 'campus', verified: false },
    ],
  });
  assert.deepEqual(p.neon.deleteEmails, [{ email: 'fake-ppi-test-29@example.com', user_id: 'fakeuser-1' }]);
  assert.deepEqual(p.neon.addEmails, [
    { email: 'fake-ppi-test-21@example.com', user_id: 'fakeuser-1', kind: 'alternative', source: 'member', verified: false },
  ]);
  assert.deepEqual(p.neon.verifyEmails, [{ email: 'fake-ppi-test-22@tcd.ie', user_id: 'fakeuser-3' }]);
  assert.deepEqual([p.counts.emailsRemoved, p.counts.emailsAdded, p.counts.emailsTaken, p.counts.emailsVerified], [1, 1, 1, 1]);
});

test('plan: a consent is recorded when new or changed, not again; phone without consent leaves customData', () => {
  const p = planOf([account('fakeuser-1', {
    roleNames: ['student'],
    customData: {
      noticeRead: { version: '1.2', at: AT },
      consents: { phone: { given: false, version: '1.2', at: AT }, alumniNetwork: { given: true, version: '1.2', at: AT } },
      phone: '+353871234567',
    },
  })], {
    members: [member('fakeuser-1')],
    consents: [
      { user_id: 'fakeuser-1', choice: 'notice', given: true, version: '1.2', device_at: '2026-12-20T10:00:00+00:00' },
      { user_id: 'fakeuser-1', choice: 'phone', given: true, version: '1.2', device_at: '2026-12-01T10:00:00+00:00' },
    ],
  });
  assert.deepEqual(p.neon.consents.map((c) => [c.choice, c.given]), [['phone', false], ['alumniNetwork', true]]);
  assert.equal(p.counts.optionalRemoved, 1);
});

// The kinds after the plan's email changes: [email, kind, verified].
function emailsAfter(neonEmails, user) {
  const p = planOf([user], { members: [member(user.id)], emails: neonEmails.map((e) => ({ user_id: user.id, ...e })) });
  const gone = new Set(p.neon.deleteEmails.map((e) => e.email));
  const verified = new Set(p.neon.verifyEmails.map((e) => e.email));
  const rows = [...neonEmails.filter((e) => !gone.has(e.email)), ...p.neon.addEmails];
  assert.equal(new Set(rows.map((e) => e.kind)).size, rows.length, 'one row per kind');
  assert.equal(new Set(rows.map((e) => e.email)).size, rows.length, 'one row per address');
  return rows.map((e) => [e.email, e.kind, e.verified || verified.has(e.email)]).sort((a, b) => (a[1] < b[1] ? -1 : 1));
}

test('plan: a personal sign-in email is recorded as personal, never as campus', () => {
  const alumni = (primaryEmail, address) => account('fakeuser-1', {
    roleNames: ['alumni'], primaryEmail, customData: address ? { alternativeEmail: { address, at: AT } } : {},
  });
  const A = 'fake-ppi-test-60@example.com';
  const B = 'fake-ppi-test-61@example.com';
  const CAMPUS = 'fake-ppi-test-62@tcd.ie';
  // New alumni, then with an alternative email; a second run changes nothing.
  assert.deepEqual(emailsAfter([], alumni(A)), [[A, 'personal', true]]);
  const both = [[B, 'alternative', false], [A, 'personal', true]];
  assert.deepEqual(emailsAfter([], alumni(A, B)), both);
  const rows = both.map(([email, kind, verified]) => ({ email, kind, verified }));
  const again = planOf([alumni(A, B)], { members: [member('fakeuser-1')], emails: rows.map((e) => ({ user_id: 'fakeuser-1', ...e })) });
  assert.deepEqual([again.neon.addEmails, again.neon.deleteEmails, again.neon.verifyEmails], [[], [], []]);
  assert.equal(again.fixes.some((f) => f.want.campusEmail), false, 'not copied to the page as campus email either');
  // They sign in with B now and keep A as the other one: the two change places.
  assert.deepEqual(emailsAfter(rows, alumni(B, A)), [[A, 'alternative', true], [B, 'personal', true]]);
  // The page could not save A as the other one (B is still named there).
  assert.deepEqual(emailsAfter(rows, alumni(B, B)), [[B, 'personal', true]]);
  // A university address that signs in is a campus email, as before.
  assert.deepEqual(emailsAfter([], alumni(CAMPUS, A)), [[A, 'alternative', false], [CAMPUS, 'campus', true]]);
  assert.deepEqual(emailsAfter([{ email: A, kind: 'personal', verified: true }], alumni(CAMPUS, A)), [[A, 'alternative', true], [CAMPUS, 'campus', true]]);
  // Imported or older accounts: a recorded campus row is never changed, also
  // when it is a personal address, and the other one can sign in.
  const old = [{ email: A, kind: 'campus', verified: true }];
  assert.deepEqual(emailsAfter(old, alumni(A)), [[A, 'campus', true]]);
  assert.deepEqual(emailsAfter(old, alumni(B, B)), [[B, 'alternative', true], [A, 'campus', true]]);
});

test('plan: student to alumni once the graduation month is over, and only then', () => {
  const list = (u = {}, row = {}, neon = {}) => {
    const p = planOf([account('fakeuser-1', { roleNames: ['student'], ...u })], {
      members: [member('fakeuser-1', { expected_graduation: '2026-11', ...row })], ...neon,
    });
    assert.equal(p.counts.studentToAlumni, p.toAlumni.length);
    return p.toAlumni;
  };
  const yes = [{ userId: 'fakeuser-1', graduation: '2026-11' }];
  assert.deepEqual(list(), yes);
  // The graduation month is now (TODAY is in December 2026): not yet.
  assert.deepEqual(list({}, { expected_graduation: '2026-12' }), []);
  assert.deepEqual(list({}, { expected_graduation: '2027-01' }), []);
  assert.deepEqual(list({}, { expected_graduation: null }), []);
  // Imported accounts too.
  assert.deepEqual(list({}, { source: 'imported' }), yes);
  // IT took over (Atur manual), not verified, or being deleted.
  assert.deepEqual(list({}, { status_override: true }), []);
  assert.deepEqual(list({ roleNames: [] }, { verified: false }), []);
  // Already alumni, or only another role.
  for (const roleNames of [['alumni'], ['board'], ['it'], ['alumni-network']]) assert.deepEqual(list({ roleNames }), []);
  // Another role next to student does not stop it.
  for (const other of ['board', 'it', 'alumni-network', 'alumni']) assert.deepEqual(list({ roleNames: ['student', other] }), yes);
  // A later graduation that waits for IT, recorded or new in this run.
  const waits = { user_id: 'fakeuser-1', field: 'expected_graduation', proposed: '2027-06', decided_at: null, accepted: null };
  assert.deepEqual(list({}, {}, { corrections: [waits] }), []);
  const asks = { customData: { requests: { expectedGraduation: { value: '2027-06', at: AT } } } };
  const p = planOf([account('fakeuser-1', { roleNames: ['student'], ...asks })], { members: [member('fakeuser-1', { expected_graduation: '2026-11' })] });
  assert.equal(p.neon.corrections.length, 1);
  assert.deepEqual(p.toAlumni, []);
  // Refused by IT, or another field waiting: goes on.
  assert.deepEqual(list({}, {}, { corrections: [{ ...waits, decided_at: AT, accepted: false }] }), yes);
  assert.deepEqual(list({}, {}, { corrections: [{ ...waits, field: 'university', proposed: 'Trinity College Dublin' }] }), yes);
});

/** One student whose graduation month is over. */
function graduate(roleNames = ['student'], fields = {}, neon = {}) {
  const logto = new FakeLogto([account('fakeuser-1', { roleNames })]);
  const db = new FakeNeon({ members: [member('fakeuser-1', { expected_graduation: '2026-11', ...fields })], ...neon });
  const change = () => changeToAlumni({ userId: 'fakeuser-1', graduation: '2026-11' }, { logto, neon: db, today: TODAY });
  return { logto, db, change, roles: () => logto.users.get('fakeuser-1').roleNames };
}
const LOG_ROW = { actor_id: 'sistem', user_id: 'fakeuser-1', old_value: 'student', new_value: 'alumni' };

test('changeToAlumni: alumni first, then the log row, then student goes; other roles stay', async () => {
  for (const others of [[], ['board'], ['it'], ['alumni-network', 'board', 'it']]) {
    const g = graduate(['student', ...others]);
    assert.equal(await g.change(), 'changed');
    assert.deepEqual(g.roles(), [...others, 'alumni']);
    assert.deepEqual(g.logto.writes, ['addRole', 'removeRole']);
    assert.deepEqual(g.db.state.log, [LOG_ROW]);
    assert.equal(await g.change(), 'skipped', 'not a student any more');
    assert.equal(g.db.state.log.length, 1);
  }
});

test('changeToAlumni: stopped anywhere, the next run finishes it with one log row', async () => {
  const stops = {
    'giving alumni': [(g) => { g.logto.failOn = 'addRole'; }, ['student'], 0],
    'before the log row is saved': [(g) => { g.db.failLog = 'before'; }, ['student', 'alumni'], 0],
    'log row saved, answer lost': [(g) => { g.db.failLog = 'after'; }, ['student', 'alumni'], 1],
    'taking student away': [(g) => { g.logto.failOn = 'removeRole'; }, ['student', 'alumni'], 1],
  };
  for (const [name, [stop, roles, rows]] of Object.entries(stops)) {
    const g = graduate(['student', 'board']);
    stop(g);
    await assert.rejects(g.change(), LifecycleError, name);
    assert.deepEqual(g.roles().filter((r) => r !== 'board'), roles, name);
    assert.equal(g.db.state.log.length, rows, name);
    g.logto.failOn = null;
    g.db.failLog = null;
    // The next run still plans it.
    const p = planOf([...g.logto.users.values()], { members: g.db.state.members });
    assert.equal(p.toAlumni.length, 1, name);
    assert.equal(await g.change(), 'changed', name);
    assert.deepEqual(g.roles(), ['board', 'alumni'], name);
    assert.deepEqual(g.db.state.log, [LOG_ROW], name);
  }
});

test('changeToAlumni: a new row when IT made them student again in between', async () => {
  const log = [LOG_ROW, { ...LOG_ROW, actor_id: 'fake-it-lead', old_value: 'alumni', new_value: 'student' }];
  const g = graduate(['student'], {}, { log: structuredClone(log) });
  assert.equal(await g.change(), 'changed');
  assert.deepEqual(g.db.state.log, [...log, LOG_ROW]);
  // Only student, and the last row already says alumni (IT put student back
  // in the Logto console): that is a new change too.
  const c = graduate(['student'], {}, { log: [LOG_ROW] });
  assert.equal(await c.change(), 'changed');
  assert.equal(c.db.state.log.length, 2);
});

test('changeToAlumni: what changed since the job read the account stops it', async () => {
  const kept = async (g, name) => {
    assert.equal(await g.change(), 'skipped', name);
    assert.deepEqual(g.roles(), ['student'], name);
    assert.deepEqual(g.db.state.log, [], name);
  };
  await kept(graduate(['student'], { status_override: true }), 'IT set the type by hand');
  await kept(graduate(['student'], { expected_graduation: '2027-06' }), 'IT accepted a later month');
  await kept(graduate(['student'], {}, { corrections: [{ user_id: 'fakeuser-1', field: 'expected_graduation', proposed: '2027-06', decided_at: null }] }), 'waits for IT');
  for (const customData of [{ requests: { expectedGraduation: { value: '2027-06', at: AT } } }, { display: { expectedGraduation: '2027-06', at: AT } }]) {
    const g = graduate();
    g.logto.beforeRead = (u) => { u.customData = customData; };
    await kept(g, 'the member just asked for a later month');
  }
  // IT decides in the very moment between giving alumni and the log row.
  const g = graduate();
  const add = g.logto.addRole.bind(g.logto);
  g.logto.addRole = async (...a) => { await add(...a); g.db.state.members[0].status_override = true; };
  await kept(g, 'taken back');
  assert.deepEqual(g.logto.writes, ['addRole', 'removeRole']);
  // Logto said yes but the role is not there: student stays.
  const lost = graduate();
  lost.logto.addRole = async () => {};
  await assert.rejects(lost.change(), /alumni role is missing after it was given; student was kept/);
  assert.deepEqual(lost.roles(), ['student']);
  assert.deepEqual(lost.db.state.log, []);
});

test('changeToAlumni in SQL: never names actor_id, values only as data, needs a clear answer', async () => {
  for (const sql of [alumniCheckSql("fake'user", '2026-11'), logAlumniSql("fake'user", '2026-11')]) {
    assert.ok(!sql.includes('actor_id'));
    assert.match(sql, /(\$ppi[0-9a-f]+\$)\{"user_id":"fake'user","graduation":"2026-11"\}\1::jsonb/);
    for (const rule of [/m\.verified_at is not null/, /m\.status = 'active'/, /not m\.status_override/, /c\.decided_at is null/]) assert.match(sql, rule);
  }
  const n = (out) => new Neon({}, { run: async () => out });
  assert.deepEqual(await n('{"due" : true, "logged" : false}\n').alumniCheck('fakeuser-1', '2026-11'), { due: true, logged: false });
  await assert.rejects(n('{"due" : null}\n').alumniCheck('fakeuser-1', '2026-11'), /unexpected answer/);
  await assert.rejects(n('').alumniCheck('fakeuser-1', '2026-11'), /unexpected answer/);
  assert.equal(await n('alumni_logged=1\n').logAlumni('fakeuser-1', '2026-11'), true);
  assert.equal(await n('alumni_logged=0\n').logAlumni('fakeuser-1', '2026-11'), false);
  await assert.rejects(n('').logAlumni('fakeuser-1', '2026-11'), /unexpected answer/);
});

test('statistics rows come in a random order', () => {
  const users = Array.from({ length: 12 }, (_, i) => account(`fakeuser-${i}`, {
    createdAt: daysAgo(100),
    customData: { display: { expectedGraduation: `${2020 + i}-01`, at: AT } },
  }));
  const orders = new Set();
  for (let i = 0; i < 5; i += 1) orders.add(planOf(users).neon.stats.map((s) => s.year).join());
  assert.ok(orders.size > 1);
});

test('sameStudyParts: only display and requests count', () => {
  assert.ok(sameStudyParts({ display: { at: AT }, phone: '+353871234567' }, { display: { at: AT } }));
  assert.ok(!sameStudyParts({ display: { at: AT } }, { display: { at: AT }, requests: {} }));
});

test('applySql: one transaction, rolled back for the dry run, deletions must all be marked', () => {
  const n = {
    deleteEmails: [], addMembers: [{ user_id: "fake'id", verified: false }], verify: [], undelete: [], study: [], membershipType: [],
    addEmails: [], verifyEmails: [], consents: [], corrections: [], stats: [{ university: null, study_level: null, year: 2027, county: null }],
    markDeleting: ["fake'id"],
  };
  const dry = applySql(n, { commit: false });
  assert.match(dry, /^begin;\n/);
  assert.match(dry, /\nrollback;\n$/);
  assert.doesNotMatch(dry, /\ncommit;/);
  assert.match(applySql(n, { commit: true }), /\ncommit;\n$/);
  assert.match(dry, /if marked <> 1 then/);
  assert.match(dry, /select 'stats_added=1';/);
  // The IT change log clean-up: inside the same transaction, after the
  // corrections, and only when the table exists (sql/it-panel.sql).
  const purge = dry.slice(dry.indexOf('corrections_cleaned'));
  assert.match(purge, /if to_regclass\('ppi\.it_changes'\) is not null then\n +delete from ppi\.it_changes where at < now\(\) - interval '1 year';/);
  assert.match(purge, /select 'changes_purged=' \|\| current_setting\('ppi\.changes_purged', true\) where current_setting\('ppi\.changes_purged', true\) <> '';\nrollback;\n$/);
  assert.match(purge, /set_config\('ppi\.changes_purged', purged::text, true\)/, 'local to the transaction');
  assert.doesNotMatch(dry.split('insert into ppi.member_stats')[1].split(';')[0], /returning/);
  assert.ok(!/'fake'id'/.test(dry), 'values only inside dollar quotes');
  assert.deepEqual(parseCounts('members_added=1\nnoise\nmarked_deleting=1\n'), { members_added: 1, marked_deleting: 1 });
  const lit = jsonLiteral(['$x$']);
  const tag = lit.slice(0, lit.indexOf('$', 1) + 1);
  assert.equal(lit.split(tag).length, 3);
});

test('Program studi in SQL: read with the member rows, written like the university, never in the statistics', () => {
  assert.match(SNAPSHOT_SQL, /'programme_name', m\.programme_name/);
  const empty = Object.fromEntries(['deleteEmails', 'addMembers', 'verify', 'undelete', 'study', 'membershipType', 'addEmails', 'verifyEmails', 'consents', 'corrections', 'stats', 'markDeleting'].map((k) => [k, []]));
  const sql = applySql(empty, { commit: true });
  assert.match(sql, /programme_name = case when x\.v \? 'programme_name' then x\.v ->> 'programme_name' else m\.programme_name end/);
  assert.doesNotMatch(sql.split('insert into ppi.member_stats')[1].split(';')[0], /programme/);
});

test('Neon settings: role ppi_lifecycle only, certificate check except on this computer', () => {
  const env = pgEnv('postgresql://ppi_lifecycle:FAKE_PASS@ep-fake.neon.tech/neondb?sslmode=verify-full&sslrootcert=system');
  assert.deepEqual(env, {
    PGHOST: 'ep-fake.neon.tech', PGPORT: '5432', PGUSER: 'ppi_lifecycle', PGPASSWORD: 'FAKE_PASS', PGDATABASE: 'neondb',
    PGSSLMODE: 'verify-full', PGAPPNAME: 'ppi-lifecycle', PGSSLROOTCERT: 'system',
  });
  assert.equal(pgEnv('postgresql://ppi_lifecycle:X@127.0.0.1:5432/logto?sslmode=disable').PGSSLMODE, 'disable');
  for (const [url, why] of [
    ['postgresql://ppi_member_data:X@ep-fake.neon.tech/neondb?sslmode=verify-full', /role ppi_lifecycle/],
    ['postgresql://ppi_lifecycle:X@ep-fake.neon.tech/neondb?sslmode=require', /verify-full/],
    ['https://ep-fake.neon.tech', /must look like/],
    ['not a url', /not a connection string/],
  ]) {
    assert.throws(() => pgEnv(url), (e) => e instanceof LifecycleError && why.test(e.message) && !e.message.includes('X@'));
  }
});

const FAKE_PSQL = fileURLToPath(new URL('../../import/test/fake-psql.mjs', import.meta.url));

test('psql: password only in the environment, SQL on stdin, no extra transaction', async () => {
  const out = JSON.parse(await runPsql('select 1;', { psql: FAKE_PSQL, env: { PGPASSWORD: 'FAKE-DB-PASS' } }));
  assert.deepEqual(out.argv, ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-f', '-']);
  assert.equal(out.sql, 'select 1;');
  assert.equal(out.env.PGPASSWORD, 'FAKE-DB-PASS');
});

test('psql errors keep the ERROR line only, never DETAIL or the role name', async () => {
  for (const [mode, want] of [['fail', /^Neon: ERROR: import_verified: row 2/], ['auth', /password authentication failed for user \(the lifecycle role\)$/]]) {
    await assert.rejects(runPsql('select 1;', { psql: FAKE_PSQL, env: { FAKE_PSQL_MODE: mode } }), (e) => {
      assert.ok(e instanceof LifecycleError);
      assert.match(e.message, want);
      assert.ok(!/fake-ppi|secret-value|ppi_member_data/.test(e.message), e.message);
      return true;
    });
  }
});

test('Neon class: the snapshot must be the four lists', async () => {
  const good = new Neon({}, { run: async () => '{"members":[],"emails":[],"corrections":[],"consents":[],"old_corrections":2}\n' });
  assert.equal((await good.snapshot()).old_corrections, 2);
  // IT change log: null while the table does not exist, else a number.
  assert.equal((await good.snapshot()).old_changes, null);
  const withLog = new Neon({}, { run: async () => '{"members":[],"emails":[],"corrections":[],"consents":[],"old_corrections":0,"old_changes":"3"}\n' });
  assert.equal((await withLog.snapshot()).old_changes, 3);
  assert.match(SNAPSHOT_SQL, /if to_regclass\('ppi\.it_changes'\) is not null then/);
  assert.match(SNAPSHOT_SQL, /'old_changes', nullif\(current_setting\('ppi\.old_changes', true\), ''\)::bigint/);
  const bad = new Neon({}, { run: async () => 'SET\n' });
  await assert.rejects(bad.snapshot(), /unexpected answer/);
  let sql;
  const n = new Neon({}, { run: async (s) => ((sql = s), 'members_added=0\nmarked_deleting=0\n') });
  const empty = Object.fromEntries(['deleteEmails', 'addMembers', 'verify', 'undelete', 'study', 'membershipType', 'addEmails', 'verifyEmails', 'consents', 'corrections', 'stats', 'markDeleting'].map((k) => [k, []]));
  assert.deepEqual(await n.apply(empty, { commit: false }), { members_added: 0, marked_deleting: 0 });
  assert.match(sql, /rollback;/);
});

// A made-up Logto for the Logto class.
function fakeFetch(routes) {
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    seen.push(`${init.method ?? 'GET'} ${u.pathname}${u.search}`);
    const handler = routes[`${init.method ?? 'GET'} ${u.pathname}`];
    const [status, body] = handler ? handler(u, init) : [404, { code: 'entity.not_found' }];
    return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  return { fetchImpl, seen };
}

test('Logto: every account in pages of 100, with role names from the roles\' member lists', async () => {
  const users = Array.from({ length: 101 }, (_, i) => ({ id: `fakeuser-${i}`, primaryEmail: null, customData: {}, createdAt: daysAgo(5), updatedAt: daysAgo(1), lastSignInAt: null }));
  const { fetchImpl, seen } = fakeFetch({
    'POST /oidc/token': () => [200, { access_token: 'fake-token' }],
    'GET /api/users': (u) => [200, u.searchParams.get('page') === '1' ? users.slice(0, 100) : users.slice(100)],
    'GET /api/roles': () => [200, [{ id: 'r1', name: 'student', type: 'User' }]],
    'GET /api/roles/r1/users': () => [200, [{ id: 'fakeuser-100' }]],
  });
  const logto = new Logto('https://sso.example.test', { fetchImpl });
  await logto.signIn('fake-app', 'fake-secret');
  const all = await logto.readAccounts();
  assert.equal(all.length, 101);
  assert.deepEqual(all[100].roleNames, ['student']);
  assert.deepEqual(all[0].roleNames, []);
  assert.deepEqual(seen.slice(1), [
    'GET /api/users?page=1&page_size=100',
    'GET /api/users?page=2&page_size=100',
    'GET /api/roles?type=User&page=1&page_size=100',
    'GET /api/roles/r1/users?page=1&page_size=100',
  ]);
});

test('Logto: customData is written through PATCH /users/:id (replaces), never /custom-data (merges)', async () => {
  let sent;
  const { fetchImpl, seen } = fakeFetch({
    'POST /oidc/token': () => [200, { access_token: 'fake-token' }],
    'PATCH /api/users/fakeuser-1': (u, init) => { sent = JSON.parse(init.body); return [200, { id: 'fakeuser-1' }]; },
  });
  const logto = new Logto('https://sso.example.test', { fetchImpl });
  await logto.signIn('fake-app', 'fake-secret');
  assert.equal(await logto.setCustomData('fakeuser-1', { schema: 1 }), undefined);
  assert.deepEqual(sent, { customData: { schema: 1 } });
  assert.ok(!seen.some((s) => s.includes('custom-data')));
});

test('Logto: roles are added and removed one by one; only student and alumni', async () => {
  let sent;
  const { fetchImpl, seen } = fakeFetch({
    'POST /oidc/token': () => [200, { access_token: 'fake-token' }],
    'GET /api/users': () => [200, []],
    'GET /api/roles': () => [200, ['student', 'alumni', 'it'].map((name, i) => ({ id: `r${i}`, name, type: 'User' }))],
    'GET /api/roles/r0/users': () => [200, []],
    'GET /api/roles/r1/users': () => [200, []],
    'GET /api/roles/r2/users': () => [200, []],
    'POST /api/users/fakeuser-1/roles': (u, init) => { sent = JSON.parse(init.body); return [201, { roleIds: ['r1'], addedRoleIds: ['r1'] }]; },
    'DELETE /api/users/fakeuser-1/roles/r0': () => [204],
  });
  const logto = new Logto('https://sso.example.test', { fetchImpl });
  await logto.signIn('fake-app', 'fake-secret');
  await assert.rejects(logto.addRole('fakeuser-1', 'alumni'), /role "alumni" does not exist/);
  await logto.readAccounts();
  await logto.addRole('fakeuser-1', 'alumni');
  assert.deepEqual(sent, { roleIds: ['r1'] });
  await logto.removeRole('fakeuser-1', 'student');
  await logto.removeRole('fakeuser-gone', 'student');
  const before = seen.length;
  for (const name of ['it', 'board', 'alumni-network']) {
    await assert.rejects(logto.addRole('fakeuser-1', name), /only the roles student and alumni/);
    await assert.rejects(logto.removeRole('fakeuser-1', name), /only the roles student and alumni/);
  }
  assert.equal(seen.length, before, 'refused before Logto is asked');
});

test('Logto: errors name the route and code, never the user ID; a gone account is no error', async () => {
  const { fetchImpl } = fakeFetch({
    'POST /oidc/token': () => [200, { access_token: 'fake-token' }],
    'PATCH /api/users/fakeuser-1': () => [400, { code: 'guard.invalid_input', message: 'fake-ppi-test-30@tcd.ie' }],
    'DELETE /api/users/fakeuser-2': () => [204],
  });
  const logto = new Logto('https://sso.example.test', { fetchImpl });
  await logto.signIn('fake-app', 'fake-secret');
  await assert.rejects(logto.setCustomData('fakeuser-1', {}), (e) => {
    assert.equal(e.message, 'PATCH /users/:id: Logto answered 400 guard.invalid_input');
    return true;
  });
  assert.equal(await logto.rolesOf('fakeuser-gone'), null);
  await logto.deleteUser('fakeuser-2');
  await logto.deleteUser('fakeuser-gone');
});

test('Logto: a wrong secret stops with the code only; a cold Logto is waited for', async () => {
  const { fetchImpl } = fakeFetch({ 'POST /oidc/token': () => [401, { error: 'invalid_client', error_description: 'fake-secret' }] });
  await assert.rejects(new Logto('https://sso.example.test', { fetchImpl }).signIn('fake-app', 'fake-secret'), (e) => {
    assert.match(e.message, /401 invalid_client \(check SSO_LIFECYCLE_APP_ID/);
    assert.ok(!e.message.includes('fake-secret'));
    return true;
  });
  let n = 0;
  const cold = fakeFetch({ 'POST /oidc/token': () => ((n += 1) < 3 ? [503, {}] : [200, { access_token: 't' }]) });
  await new Logto('https://sso.example.test', { fetchImpl: cold.fetchImpl, retryMs: 1, wakeMs: 1000 }).signIn('a', 'b');
  assert.equal(n, 3);
});
