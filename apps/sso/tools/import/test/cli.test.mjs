// The KPU import tool as a whole, with a fake Logto and fake ppi tables.
// Made-up data only (test/fake-kpu.csv).

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { main } from '../kpu-import.mjs';
import { FAKE_INSTITUTIONS, FakeLogto, FakeNeon } from './fakes.mjs';

const TODAY = new Date('2026-12-21T10:00:00Z');
const FILE = fileURLToPath(new URL('./fake-kpu.csv', import.meta.url));
const ENV = {
  PPI_IMPORT_APP_ID: 'fake-app',
  PPI_IMPORT_APP_SECRET: 'fake-secret',
  PPI_IMPORT_DB_URL: 'postgresql://ppi_member_data:FAKE-DB-PASS@ep-fake.neon.tech/logto',
};

async function run(args, { logto = new FakeLogto(), neon = new FakeNeon(), answer, env = ENV } = {}) {
  const lines = [];
  const code = await main(args, {
    env,
    logto,
    neon,
    institutions: FAKE_INSTITUTIONS,
    today: TODAY,
    now: () => TODAY,
    log: (s) => lines.push(s),
    stdin: Readable.from(answer === undefined ? [] : [`${answer}\n`]),
  });
  const out = lines.join('\n');
  // Nothing from the file, and no secret, is ever printed.
  for (const value of ['Fake Member', 'fake-ppi-test', 'FAKE-PPI', 'Trinity', 'fake-secret', 'FAKE-DB-PASS', 'fakeuser', 'u-old']) {
    assert.ok(!out.includes(value), `printed ${value}:\n${out}`);
  }
  return { code, out, logto, neon };
}

test('dry run by default: reads only, prints counts', async () => {
  const { code, out, logto, neon } = await run(['--file', FILE]);
  assert.equal(code, 0, out);
  assert.match(out, /KPU import \(dry run\): 3 row\(s\) in the file/);
  assert.match(out, /New accounts: +3/);
  assert.match(out, /Role given: student 2, alumni 1/);
  assert.match(out, /Campus email on no domain in docs\/institutions\.json .*: 1\n +lines 4/);
  assert.match(out, /University not in docs\/institutions\.json \(imported with the university empty\): 1\n +lines 4/);
  assert.match(out, /Dry run: nothing was changed/);
  assert.deepEqual(logto.calls, ['signIn']);
  assert.equal(neon.members.size, 0);
});

test('apply needs the typed confirmation', async () => {
  for (const answer of [undefined, '', 'yes', 'IMPORT 2', 'import 3']) {
    const { code, out, logto, neon } = await run(['--file', FILE, '--apply'], { answer });
    assert.equal(code, 1, out);
    assert.match(out, /Type "IMPORT 3"/);
    assert.match(out, /Stopped: nothing was changed/);
    assert.deepEqual(logto.calls, ['signIn']);
    assert.equal(neon.members.size, 0);
  }
});

test('apply: creates accounts with a role, records them verified; a second run makes no duplicates', async () => {
  const logto = new FakeLogto();
  const neon = new FakeNeon();
  const first = await run(['--file', FILE, '--apply'], { logto, neon, answer: 'IMPORT 3' });
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /Logto: 3 account\(s\) created, 0 updated/);
  assert.match(first.out, /Neon: 3 member row\(s\) added, 0 updated; 3 campus email\(s\) added/);
  const users = [...logto.users.values()];
  assert.deepEqual(users.map((u) => [u.primaryEmail, u.name, u.roleNames]), [
    ['fake-ppi-test-01@tcd.ie', 'Fake Member Satu', ['student']],
    ['fake-ppi-test-02@ucdconnect.ie', 'Fake Member, Dua', ['student']],
    ['fake-ppi-test-03@example.com', 'Fake Member Tiga', ['alumni']],
  ]);
  assert.deepEqual([...neon.members.values()].map((m) => [m.source, m.verified, m.eligible, m.study_level, m.expected_graduation]), [
    ['imported', true, true, 'master', '2027-09-01'],
    ['imported', true, true, 'bachelor', '2028-05-01'],
    ['imported', true, true, 'phd', '2026-06-01'],
  ]);
  // The member's display copy (member-data.md section 2), the same values as Neon.
  assert.match(first.out, /Display copy written for 3 account\(s\)/);
  assert.deepEqual(users[1].customData, {
    schema: 1,
    display: {
      campusEmail: 'fake-ppi-test-02@ucdconnect.ie', university: 'University College Dublin',
      studyLevel: 'bachelor', expectedGraduation: '2028-05', at: '2026-12-21T10:00:00.000Z',
    },
  });
  // Never phone or county, in Logto or Neon.
  for (const u of users) {
    assert.deepEqual(Object.keys(u).sort(), ['customData', 'id', 'name', 'primaryEmail', 'roleNames']);
    assert.deepEqual(Object.keys(u.customData).sort(), ['display', 'schema']);
  }
  for (const m of neon.members.values()) assert.ok(!('phone' in m) && !('county' in m));

  const again = await run(['--file', FILE, '--apply'], { logto, neon, answer: 'IMPORT 3' });
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /New accounts: +0/);
  assert.match(again.out, /member role kept as it is: +3/);
  assert.match(again.out, /Neon: 0 member row\(s\) added, 3 updated; 0 campus email\(s\) added, 0 marked verified/);
  assert.equal(logto.users.size, 3);
  assert.equal(neon.emails.size, 3);
});

test('a waiting self sign-up with the same email is updated and verified, not duplicated (MEM-14)', async () => {
  const logto = new FakeLogto({ users: [{ id: 'u-old', primaryEmail: 'Fake-PPI-Test-01@tcd.ie', name: 'fake' }] });
  const neon = new FakeNeon({
    members: [{ user_id: 'u-old', source: 'self_signup', verified: false, eligible: false }],
    emails: [{ email: 'fake-ppi-test-01@tcd.ie', user_id: 'u-old', kind: 'campus', source: 'self_signup', verified: false }],
  });
  const { code, out } = await run(['--file', FILE, '--apply'], { logto, neon, answer: 'IMPORT 3' });
  assert.equal(code, 0, out);
  assert.match(out, /New accounts: +2/);
  assert.match(out, /Existing accounts updated: +1\n +name changed: +1/);
  assert.match(out, /1 marked verified/);
  const u = logto.users.get('u-old');
  assert.deepEqual([u.name, u.roleNames], ['Fake Member Satu', ['student']]);
  assert.deepEqual(neon.members.get('u-old'), {
    user_id: 'u-old', source: 'self_signup', verified: true, eligible: true,
    university: 'Trinity College Dublin', study_level: 'master', expected_graduation: '2027-09-01',
  });
});

test("the display copy keeps the member's own answers and replaces an old copy", async () => {
  const mine = {
    schema: 1,
    noticeRead: { version: '1.2', at: '2027-01-10T09:00:00Z' },
    consents: { phone: { given: true, version: '1.2', at: '2027-01-10T09:00:00Z' } },
    phone: '+353870000000',
    display: { campusEmail: 'fake-ppi-test-01@tcd.ie', university: 'Old Fake', studyLevel: 'other', expectedGraduation: '2026-01', at: 'x' },
    requests: { studyLevel: { value: 'phd', at: '2027-01-10T09:00:00Z' } },
  };
  const logto = new FakeLogto({ users: [{ id: 'u-old', primaryEmail: 'fake-ppi-test-01@tcd.ie', name: 'Fake Member Satu', roleNames: ['student'], customData: mine }] });
  const { code, out } = await run(['--file', FILE, '--apply'], { logto, answer: 'IMPORT 3' });
  assert.equal(code, 0, out);
  const after = logto.users.get('u-old').customData;
  assert.deepEqual(after.display, {
    campusEmail: 'fake-ppi-test-01@tcd.ie', university: 'Trinity College Dublin', studyLevel: 'master',
    expectedGraduation: '2027-09', at: '2026-12-21T10:00:00.000Z',
  });
  for (const k of ['noticeRead', 'consents', 'phone', 'requests']) assert.deepEqual(after[k], mine[k], k);
});

test('a failure while writing the display copy says Logto and Neon are done and a re-run is safe', async () => {
  const logto = new FakeLogto();
  const neon = new FakeNeon();
  logto.failOn = 'setCustomData';
  const { code, out } = await run(['--file', FILE, '--apply'], { logto, neon, answer: 'IMPORT 3' });
  assert.equal(code, 1);
  assert.match(out, /Stopped writing the display copy after 0 of 3 account\(s\): setCustomData: Logto answered 500/);
  assert.match(out, /safe to repeat/);
  assert.equal(neon.members.size, 3);
  logto.failOn = null;
  const again = await run(['--file', FILE, '--apply'], { logto, neon, answer: 'IMPORT 3' });
  assert.equal(again.code, 0, again.out);
  assert.equal([...logto.users.values()].filter((u) => u.customData?.display).length, 3);
});

test('an account that switched its sign-in email is found through its campus email', async () => {
  const logto = new FakeLogto({ users: [{ id: 'u-old', primaryEmail: 'fake-alt@gmail.example', name: 'Fake Member Satu', roleNames: ['student', 'board'] }] });
  const neon = new FakeNeon({
    members: [{ user_id: 'u-old', source: 'imported', verified: true, eligible: true }],
    emails: [
      { email: 'fake-ppi-test-01@tcd.ie', user_id: 'u-old', kind: 'campus', source: 'imported', verified: true },
      { email: 'fake-alt@gmail.example', user_id: 'u-old', kind: 'alternative', source: 'member', verified: true },
    ],
  });
  const { code, out } = await run(['--file', FILE, '--apply'], { logto, neon, answer: 'IMPORT 3' });
  assert.equal(code, 0, out);
  assert.equal(logto.users.size, 3);
  assert.equal(logto.users.get('u-old').primaryEmail, 'fake-alt@gmail.example', 'the sign-in email stays the member\'s choice');
  assert.deepEqual(logto.users.get('u-old').roleNames, ['student', 'board']);
  assert.equal(neon.lookups.length, 2, 'looked up again with the account found through Neon');
});

test('skips are listed by line and change nothing for that row', async () => {
  const neon = new FakeNeon({
    members: [{ user_id: 'u-x', source: 'self_signup' }],
    emails: [{ email: 'fake-ppi-test-02@ucdconnect.ie', user_id: 'u-x', kind: 'alternative', source: 'member', verified: false }],
  });
  const logto = new FakeLogto({ users: [{ id: 'u-x', primaryEmail: 'x@example.org' }] });
  const { code, out } = await run(['--file', FILE, '--apply'], { logto, neon, answer: 'IMPORT 2' });
  assert.equal(code, 0, out);
  assert.match(out, /Skipped, for IT to check: 1\n +line 3: the email is an alternative email of an account/);
  assert.equal(logto.users.size, 3);
});

test('a bad file stops before Logto or Neon are touched', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ppi-import-'));
  try {
    const withPhone = join(dir, 'phone.csv');
    await writeFile(withPhone, 'name,campus_email,university,study_level,expected_graduation,phone\nFake Member,fake-ppi-test-01@tcd.ie,TCD,master,2027-06,+353870000000\n');
    const a = await run(['--file', withPhone, '--apply'], { answer: 'IMPORT 1' });
    assert.equal(a.code, 2);
    assert.match(a.out, /The file cannot be used: .*Remove the other 1 column/);
    assert.ok(!a.out.includes('+353'));
    assert.deepEqual(a.logto.calls, []);

    const badRow = join(dir, 'bad.csv');
    await writeFile(badRow, 'name,campus_email,university,study_level,expected_graduation\nFake Member,fake-ppi-test-01@tcd.ie,TCD,S7,2027-06\n');
    const b = await run(['--file', badRow]);
    assert.equal(b.code, 2);
    assert.match(b.out, /1 problem\(s\); nothing was changed:\n +line 2: study_level must be/);
    assert.deepEqual(b.logto.calls, []);

    const c = await run(['--file', join(dir, 'missing.csv')]);
    assert.equal(c.code, 2);
    assert.match(c.out, /The file cannot be read\./);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('settings: missing ones are named; a wrong secret stops quietly', async () => {
  const a = await run(['--file', FILE], { env: { PPI_IMPORT_APP_ID: 'x' } });
  assert.equal(a.code, 2);
  assert.match(a.out, /Set PPI_IMPORT_APP_SECRET, PPI_IMPORT_DB_URL in the environment first/);
  const b = await run(['--file', FILE], { env: { ...ENV, PPI_IMPORT_APP_SECRET: 'wrong' } });
  assert.equal(b.code, 1);
  assert.match(b.out, /Stopped: Logto refused the import app's sign-in: 401/);
  const c = await run(['--file', FILE], { env: { ...ENV, LOGTO_ENDPOINT: 'http://sso.example.org' } });
  assert.equal(c.code, 1);
  assert.match(c.out, /LOGTO_ENDPOINT must start with https:\/\//);
  const d = await run(['--file', FILE], { env: { ...ENV, PPI_IMPORT_DB_URL: `${ENV.PPI_IMPORT_DB_URL}?sslmode=require` } });
  assert.equal(d.code, 1);
  assert.match(d.out, /Stopped: PPI_IMPORT_DB_URL must end with \?sslmode=verify-full&sslrootcert=system/);
  assert.deepEqual(d.logto.calls, [], 'stops before signing in');
  assert.equal((await run([])).code, 2);
  assert.equal((await run(['--file', FILE, '--phone'])).code, 2);
});

test('missing member roles in Logto stop the run before any change', async () => {
  const { code, out, logto } = await run(['--file', FILE, '--apply'], { logto: new FakeLogto({ roles: ['student'] }), answer: 'IMPORT 3' });
  assert.equal(code, 1);
  assert.match(out, /role "alumni" is not in Logto/);
  assert.deepEqual(logto.calls, ['signIn']);
});

test('a Logto failure half-way says what was done and that a re-run is safe', async () => {
  const neon = new FakeNeon();
  const pre = new FakeLogto({ users: [{ id: 'u-old', primaryEmail: 'fake-ppi-test-03@example.com', name: 'Old Fake' }] });
  pre.failOn = 'setName';
  const { code, out } = await run(['--file', FILE, '--apply'], { logto: pre, neon, answer: 'IMPORT 3' });
  assert.equal(code, 1);
  assert.match(out, /Stopped in Logto after 2 of 3 account\(s\): setName: Logto answered 500/);
  assert.match(out, /Neon was not changed/);
  assert.equal(neon.members.size, 0);
  // Run again once Logto works: nothing is made twice.
  pre.failOn = null;
  const again = await run(['--file', FILE, '--apply'], { logto: pre, neon, answer: 'IMPORT 3' });
  assert.equal(again.code, 0, again.out);
  assert.equal(pre.users.size, 3);
  assert.equal(neon.members.size, 3);
});

test('a Neon failure after Logto says the run can be repeated', async () => {
  const neon = new FakeNeon();
  neon.fail = true;
  const { code, out } = await run(['--file', FILE, '--apply'], { neon, answer: 'IMPORT 3' });
  assert.equal(code, 1);
  assert.match(out, /Neon was not changed \(Neon: ERROR: import_verified: row 1/);
  assert.match(out, /safe to repeat/);
});
