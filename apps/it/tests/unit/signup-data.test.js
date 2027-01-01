// The panel checks what a new member typed exactly as the daily lifecycle job
// does (SEC-03): both run over the same made-up accounts here, so a change in
// one without the other fails.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { normalizeProgrammeName as jobRule, plan } from '../../../sso/tools/lifecycle/lib.mjs';
import { universityNames } from '../../server/panel.js';
import { normalizeProgrammeName as pageRule } from '../../../platform/web/notice.js';
import { finishedPendataan, normalizeProgrammeName, signupVersion, studyDetails } from '../../server/signup-data.js';

const institutions = JSON.parse(readFileSync(new URL('../../../sso/docs/institutions.json', import.meta.url), 'utf8'));
const officialNames = universityNames(institutions);
const NAME = institutions.institutions[0].name;
const today = new Date('2026-12-30T12:00:00Z');
const NONE = { university: null, studyLevel: null, programmeName: null, expectedGraduation: null, programmeLength: null };

/** What the job would save for a new account with this customData. */
function byTheJob(customData) {
  const { neon } = plan({
    users: [{ id: 'fakeuser0001', primaryEmail: 'fake@example.com', customData, createdAt: today.getTime(), updatedAt: today.getTime(), lastSignInAt: null, roleNames: [] }],
    neon: { members: [], emails: [], corrections: [], consents: [], old_corrections: 0, old_changes: 0 },
    institutions, today, now: today,
  });
  assert.equal(neon.addMembers.length, 1);
  const [row = {}] = neon.study;
  return {
    university: row.university ?? null,
    studyLevel: row.study_level ?? null,
    programmeName: row.programme_name ?? null,
    expectedGraduation: row.expected_graduation?.slice(0, 7) ?? null,
    programmeLength: row.programme_length ?? null,
  };
}

const universities = [undefined, null, '', NAME, NAME.toLowerCase(), ` ${NAME}`, 'Fake University', 7, [NAME]];
const levels = [undefined, null, 'master', 'phd', 'Master', 'wizard', ['master'], 1];
const months = [undefined, null, '2027-09', '2026-12', '2020-06', '1996-01', '1995-12', '2036-12', '2037-01', '2027-13', '2027-9', '2027-09-01', ' 2027-09', 202709, ['2027-09']];
const lengths = [undefined, null, 'under_1_year', '1_year_or_more', '12', 12, {}];
const at = '2026-12-01T10:00:00.000Z';
/** Typed program names: [typed, saved] (null: refused). */
const LONG = 'a'.repeat(100);
const typed = [
  ['Computer Science', 'Computer Science'], ['  Computer   Science ', 'Computer Science'], ['Computer\tScience', null], ['B.Sc. Nursing', 'B.Sc. Nursing'], ['B.Com', 'B.Com'], ['M.Sc/B.Sc', 'M.Sc/B.Sc'],
  ['Law & <b>Politics</b>', 'Law & <b>Politics</b>'], ['Gaeilge agus Béaloideas', 'Gaeilge agus Béaloideas'], ['AI', 'AI'], ['🎓🎓', '🎓🎓'],
  [LONG, LONG], [`${LONG}a`, null], ['🎓'.repeat(100), '🎓'.repeat(100)], ['🎓'.repeat(101), null], ['A', null], ['🎓', null], ['', null], ['   ', null],
  ['https://example.com', null], ['see www.example.org now', null], ['example.com', null], ['Law (example.ie)', null], ['t.me/fake', null], ['HTTP://X', null],
  ['fake@example.com', null], ['a @ b', null], ['Law\u0000', null], ['La\u0007w', null], ['Law\nPolitics', null], ['La\u200bw', null], ['\u202ewaL', null], ['La\ud800w', null], ['Law\u0085x', null],
  [undefined, null], [null, null], [7, null], [['Law'], null], [{}, null],
];

test('the same study details as the lifecycle job, for every mix of good and bad values', () => {
  let cases = 0;
  const same = (customData) => {
    const mine = studyDetails(customData, { officialNames, today });
    assert.deepEqual(mine, byTheJob(customData), JSON.stringify(customData));
    cases += 1;
  };
  for (const customData of [undefined, null, 'x', 7, [], {}, { display: null }, { display: [] }, { display: 'x' }, { requests: null }, { requests: [] }, { requests: 'x' }]) same(customData);
  for (const university of universities) for (const studyLevel of levels) for (const programmeLength of lengths) same({ display: { university, studyLevel, programmeLength, at } });
  for (const [programmeName] of typed) same({ display: { programmeName, at } });
  // Shown and asked for, in every pair: first value, earlier, later, invalid.
  for (const [field, values] of [['studyLevel', levels], ['programmeLength', lengths], ['expectedGraduation', months]]) {
    for (const shown of values) {
      for (const asked of values) {
        same({ display: { [field]: shown }, requests: { [field]: { value: asked, at } } });
        same({ requests: { [field]: asked } });
      }
    }
  }
  assert.ok(cases > 900, `${cases} cases`);
});

test('Program studi: one rule in the account pages, the IT panel and the lifecycle job', () => {
  for (const [value, saved] of typed) {
    for (const rule of [pageRule, normalizeProgrammeName, jobRule]) assert.equal(rule(value), saved, JSON.stringify(value));
  }
  const root = new URL('../../../../', import.meta.url);
  const copies = ['apps/platform/web/notice.js', 'apps/it/server/signup-data.js', 'apps/sso/tools/lifecycle/lib.mjs'].map((file) => {
    const text = readFileSync(new URL(file, root), 'utf8');
    return [/^const NAME_REFUSED = .*$/m, /^const NAME_LINK = .*$/m, /^export function normalizeProgrammeName\([\s\S]*?^}$/m].map((part) => part.exec(text)?.[0]);
  });
  assert.ok(copies[0].every(Boolean));
  assert.deepEqual(copies[1], copies[0]);
  assert.deepEqual(copies[2], copies[0]);
});

test('good values are kept, bad ones are left empty, the rest is never returned', () => {
  const good = { university: NAME, studyLevel: 'master', programmeName: 'Computer Science', expectedGraduation: '2027-09', programmeLength: 'under_1_year' };
  assert.deepEqual(studyDetails({ display: good, phone: '+353000000000', county: 'Dublin' }, { officialNames, today }), good);
  assert.deepEqual(studyDetails({ display: { university: '<b>x</b>', studyLevel: 'x', programmeName: 'x', expectedGraduation: 'x', programmeLength: 'x' } }, { officialNames, today }), NONE);
});

test('a later graduation the member asked for is not taken: it waits for IT (MEM-02)', () => {
  const read = (shown, asked) => studyDetails({ display: { expectedGraduation: shown }, requests: { expectedGraduation: { value: asked, at } } }, { officialNames, today }).expectedGraduation;
  assert.equal(read('2027-09', '2028-09'), '2027-09');
  assert.equal(read('2027-09', '2027-06'), '2027-06');
});

test('finished pendataan: noticeRead is an object', () => {
  for (const yes of [{ version: '1.12', at }, {}, { version: 'v1.5' }, []]) assert.equal(finishedPendataan({ noticeRead: yes }), true);
  for (const no of [undefined, null, 'yes', true, 1]) assert.equal(finishedPendataan({ noticeRead: no }), false);
  for (const no of [undefined, null, {}, 'x']) assert.equal(finishedPendataan(no), false);
});

test('signupVersion: changes with the email and each study detail, shows none of them', () => {
  const study = { university: NAME, studyLevel: 'master', programmeName: 'Computer Science', expectedGraduation: '2027-09', programmeLength: null };
  const versions = [signupVersion('a@example.com', study), signupVersion('b@example.com', study),
    ...Object.keys(study).map((k) => signupVersion('a@example.com', { ...study, [k]: 'other' }))];
  assert.equal(new Set(versions).size, versions.length);
  assert.ok(versions.every((v) => /^[0-9a-f]{64}$/.test(v)));
  assert.equal(signupVersion('a@example.com', { ...study }), versions[0]);
});
