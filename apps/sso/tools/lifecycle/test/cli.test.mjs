// The lifecycle job as a whole, with a fake Logto and fake ppi tables.
// Made-up data only.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { main } from '../lifecycle.mjs';
import { FAKE_INSTITUTIONS, FakeLogto, FakeNeon, TODAY, account, daysAgo } from './fakes.mjs';

const AT = '2026-12-20T10:00:00.000Z';
const ENV = {
  PPI_LIFECYCLE_APP_ID: 'fake-app',
  PPI_LIFECYCLE_APP_SECRET: 'fake-secret',
  PPI_LIFECYCLE_DB_URL: 'postgresql://ppi_lifecycle:FAKE-DB-PASS@ep-fake.neon.tech/neondb?sslmode=verify-full&sslrootcert=system',
};

async function run({ logto = new FakeLogto(), neon = new FakeNeon(), env = {}, args = [] } = {}) {
  const lines = [];
  const code = await main(args, {
    env: { ...ENV, ...env },
    logto,
    neon,
    institutions: FAKE_INSTITUTIONS,
    today: TODAY,
    now: () => TODAY,
    log: (s) => lines.push(s),
  });
  const out = lines.join('\n');
  // Counts only: no ID, email, name, study detail or secret is ever printed.
  for (const value of ['fakeuser', 'fake-ppi', '@', 'Trinity', 'Galway', 'fake-secret', 'FAKE-DB-PASS', 'master', '+353']) {
    assert.ok(!out.includes(value), `printed ${value}:\n${out}`);
  }
  return { code, out, logto, neon };
}

/** A small made-up world: one member who just signed up and got a role, one
 * sign-up older than 3 months that IT never verified. */
function world() {
  const logto = new FakeLogto([
    account('fakeuser-1', {
      roleNames: ['student'],
      primaryEmail: 'fake-ppi-test-40@tcd.ie',
      customData: {
        noticeRead: { version: '1.2', at: AT },
        consents: { phone: { given: false, version: '1.2', at: AT } },
        phone: '+353871234567',
        display: { university: 'Trinity College Dublin', studyLevel: 'master', expectedGraduation: '2027-09', at: AT },
      },
    }),
    account('fakeuser-old', {
      createdAt: daysAgo(120),
      primaryEmail: 'fake-ppi-test-41@example.com',
      customData: {
        consents: { county: { given: true, version: '1.2', at: AT } },
        county: 'Galway',
        display: { expectedGraduation: '2027-06', at: AT },
      },
    }),
  ]);
  return { logto, neon: new FakeNeon() };
}

test('dry run by default: prints counts, checks Neon in a rolled-back transaction, changes nothing', async () => {
  const { logto, neon } = world();
  const before = structuredClone(neon.state);
  const { code, out } = await run({ logto, neon });
  assert.equal(code, 0, out);
  assert.match(out, /PPI lifecycle job \(dry run\), 2026-12-22/);
  assert.match(out, /Read: 2 account\(s\) in Logto, 0 member row\(s\) in Neon/);
  assert.match(out, /Member rows added \(accounts new to Neon\): +1/);
  assert.match(out, /Unverified sign-ups older than 3 months: +1/);
  assert.match(out, /Anonymous statistics rows: +1/);
  assert.match(out, /Phone or county removed \(no consent\): +1/);
  assert.match(out, /checked inside a transaction and rolled back/);
  assert.match(out, /Dry run: nothing was changed/);
  assert.deepEqual(neon.applied.map((a) => a.commit), [false]);
  assert.deepEqual(neon.state, before);
  assert.deepEqual(logto.writes, []);
  assert.equal(logto.users.size, 2);
});

test('apply: Neon first, then customData, then the deletions; a second run changes nothing', async () => {
  const { logto, neon } = world();
  const first = await run({ logto, neon, env: { PPI_LIFECYCLE_MODE: 'apply' } });
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /Neon saved: .*members added 2,.*marked deleting 1/);
  assert.match(first.out, /customData written: 1 account\(s\)\./);
  assert.match(first.out, /Accounts deleted: 1\./);
  assert.match(first.out, /Done\.$/);
  assert.deepEqual(logto.writes, ['setCustomData', 'deleteUser']);
  assert.deepEqual([...logto.users.keys()], ['fakeuser-1']);
  assert.deepEqual(neon.state.stats, [{ university: null, study_level: null, year: 2027, county: 'Galway' }]);

  const m = neon.state.members.find((x) => x.user_id === 'fakeuser-1');
  assert.deepEqual([m.verified, m.university, m.study_level, m.expected_graduation], [true, 'Trinity College Dublin', 'master', '2027-09']);
  assert.deepEqual(neon.state.emails.map((e) => [e.email, e.kind, e.verified]), [['fake-ppi-test-40@tcd.ie', 'campus', true]]);
  assert.deepEqual(neon.state.consents.filter((c) => c.user_id === 'fakeuser-1').map((c) => c.choice), ['notice', 'phone']);
  const cd = logto.users.get('fakeuser-1').customData;
  assert.equal(cd.phone, undefined);
  assert.equal(cd.schema, 1);
  assert.deepEqual(cd.display, {
    campusEmail: 'fake-ppi-test-40@tcd.ie', university: 'Trinity College Dublin', studyLevel: 'master', expectedGraduation: '2027-09', at: TODAY.toISOString(),
  });

  neon.cascade(logto);
  logto.calls.length = 0;
  const second = await run({ logto, neon, env: { PPI_LIFECYCLE_MODE: 'apply' } });
  assert.equal(second.code, 0, second.out);
  assert.deepEqual(logto.writes, []);
  const changes = neon.applied.at(-1).changes;
  for (const [k, v] of Object.entries(changes)) assert.deepEqual(v, [], `${k} again`);
});

function oldSignUps(n) {
  return new FakeLogto(Array.from({ length: n }, (_, i) => account(`fakeuser-old-${i}`, { createdAt: daysAgo(100) })));
}

test('the brake: more than 5 deletions change nothing until a person confirms that number', async () => {
  for (const confirm of ['', '5', '7']) {
    const logto = oldSignUps(6);
    const neon = new FakeNeon();
    const { code, out } = await run({ logto, neon, env: { PPI_LIFECYCLE_MODE: 'apply', PPI_LIFECYCLE_CONFIRM_DELETIONS: confirm } });
    assert.equal(code, 3, out);
    assert.match(out, /Stopped by the brake: 6 account\(s\) would be deleted, more than 5/);
    assert.match(out, /confirm_deletions = 6/);
    assert.deepEqual(neon.applied, []);
    assert.deepEqual(logto.writes, []);
  }
  const dry = await run({ logto: oldSignUps(6) });
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /In apply mode this run would stop and change nothing/);

  const logto = oldSignUps(6);
  const ok = await run({ logto, env: { PPI_LIFECYCLE_MODE: 'apply', PPI_LIFECYCLE_CONFIRM_DELETIONS: '6' } });
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /Accounts deleted: 6\./);
  assert.equal(logto.users.size, 0);

  const five = oldSignUps(5);
  assert.equal((await run({ logto: five, env: { PPI_LIFECYCLE_MODE: 'apply' } })).code, 0);
  assert.equal(five.users.size, 0);
});

test('an account that got a role before its deletion is kept', async () => {
  const logto = oldSignUps(1);
  logto.rolesOf = async () => ['student'];
  const { code, out } = await run({ logto, env: { PPI_LIFECYCLE_MODE: 'apply' } });
  assert.equal(code, 0, out);
  assert.match(out, /Accounts deleted: 0; 1 kept \(a role was given meanwhile\)/);
  assert.equal(logto.users.size, 1);
});

test('customData changed by the member meanwhile: only the clean-up is written', async () => {
  const { logto, neon } = world();
  logto.beforeRead = (u) => {
    u.customData.requests = { expectedGraduation: { value: '2028-01', at: AT } };
  };
  const { code, out } = await run({ logto, neon, env: { PPI_LIFECYCLE_MODE: 'apply' } });
  assert.equal(code, 0, out);
  assert.match(out, /1 changed by the member meanwhile/);
  const cd = logto.users.get('fakeuser-1').customData;
  assert.equal(cd.phone, undefined, 'clean-up done');
  assert.equal(cd.display.at, AT, 'display copy left for the next run');
  assert.ok(cd.requests);
});

test('a Neon error stops before Logto is changed', async () => {
  const { logto, neon } = world();
  neon.fail = 'Neon: ERROR: permission denied for table members';
  const { code, out } = await run({ logto, neon, env: { PPI_LIFECYCLE_MODE: 'apply' } });
  assert.equal(code, 1, out);
  assert.match(out, /Stopped: Neon: ERROR: permission denied for table members\. Neon was not changed, and nothing was changed in Logto/);
  assert.deepEqual(logto.writes, []);
  // The dry run reports the same error: that is what the 2 weeks are for.
  const dry = await run({ logto, neon });
  assert.equal(dry.code, 1, dry.out);
});

test('a Logto error during the writes: the rest goes on, the run fails', async () => {
  const { logto, neon } = world();
  logto.failOn = 'setCustomData';
  const { code, out } = await run({ logto, neon, env: { PPI_LIFECYCLE_MODE: 'apply' } });
  assert.equal(code, 1, out);
  assert.match(out, /customData: setCustomData: Logto answered 500/);
  assert.match(out, /Accounts deleted: 1\./);
  assert.match(out, /Done with 1 error\(s\)/);
});

test('settings: unknown mode, missing secrets, a bad number or arguments stop at once', async () => {
  const cases = [
    [{ PPI_LIFECYCLE_MODE: 'delete' }, [], /must be "dry-run" or "apply"/],
    [{ PPI_LIFECYCLE_APP_SECRET: '' }, [], /Set PPI_LIFECYCLE_APP_SECRET/],
    [{ PPI_LIFECYCLE_CONFIRM_DELETIONS: 'all' }, [], /must be a number/],
    [{}, ['--apply'], /takes no arguments/],
  ];
  for (const [env, args, want] of cases) {
    const logto = new FakeLogto();
    const { code, out } = await run({ logto, env, args });
    assert.equal(code, 2, out);
    assert.match(out, want);
    assert.deepEqual(logto.calls, []);
  }
  const plain = await run({ env: { LOGTO_ENDPOINT: 'http://sso.example.test' } });
  assert.equal(plain.code, 1);
  assert.match(plain.out, /must start with https/);
  const wrongRole = await run({ env: { PPI_LIFECYCLE_DB_URL: 'postgresql://ppi_member_data:X@ep-fake.neon.tech/neondb?sslmode=verify-full' } });
  assert.equal(wrongRole.code, 1);
  assert.match(wrongRole.out, /role ppi_lifecycle/);
  const secret = await run({ env: { PPI_LIFECYCLE_APP_SECRET: 'wrong' } });
  assert.equal(secret.code, 1);
  assert.match(secret.out, /Stopped: Logto refused the lifecycle app's sign-in: 401/);
  assert.equal((await run({ args: ['--help'] })).code, 0);
});

test('IT change log: rows older than 1 year deleted on apply; skipped before sql/it-panel.sql', async () => {
  // Before the admin session ran sql/it-panel.sql: the dry run works as before.
  const before = await run();
  assert.equal(before.code, 0, before.out);
  assert.match(before.out, /IT change log\n +Rows deleted \(older than 1 year\): +table not set up yet \(sql\/it-panel\.sql\)/);
  const none = await run({ env: { PPI_LIFECYCLE_MODE: 'apply' } });
  assert.equal(none.code, 0, none.out);
  assert.doesNotMatch(none.out, /changes purged/);

  const dry = await run({ neon: new FakeNeon({ oldChanges: 3 }) });
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /Rows deleted \(older than 1 year\): +3$/m);
  assert.equal(dry.neon.state.oldChanges, 3, 'the dry run rolls back');

  const applied = await run({ neon: new FakeNeon({ oldChanges: 3 }), env: { PPI_LIFECYCLE_MODE: 'apply' } });
  assert.equal(applied.code, 0, applied.out);
  assert.match(applied.out, /Neon saved: .*corrections cleaned 0, changes purged 3\./);
  assert.equal(applied.neon.state.oldChanges, 0);
});
