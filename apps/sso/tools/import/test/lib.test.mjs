// Unit tests for the KPU import tool's parts. Made-up data only.
//   node --test apps/sso/tools/import/test/

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { FAKE_INSTITUTIONS } from './fakes.mjs';
import { ImportError, Logto, Neon, jsonLiteral, parseCsv, pgEnv, plan, readRows, roleFor, runPsql, withDisplay } from '../lib.mjs';

const TODAY = new Date('2026-12-21T10:00:00Z');
const HEADER = 'name,campus_email,university,study_level,expected_graduation\n';
const FAKE_PSQL = fileURLToPath(new URL('./fake-psql.mjs', import.meta.url));

test('CSV: quotes, doubled quotes, CRLF, BOM, semicolons, blank lines', () => {
  assert.deepEqual(parseCsv('\ufeffa,b\r\n"x, y","say ""hi"""\r\n\r\nlast,row'), [
    { line: 1, cells: ['a', 'b'] },
    { line: 2, cells: ['x, y', 'say "hi"'] },
    { line: 4, cells: ['last', 'row'] },
  ]);
  assert.deepEqual(parseCsv('a;b\n1;2\n'), [{ line: 1, cells: ['a', 'b'] }, { line: 2, cells: ['1', '2'] }]);
  assert.deepEqual(parseCsv('a,b\n"two\nlines",x\nz,y').map((r) => r.line), [1, 2, 4]);
  assert.throws(() => parseCsv('a,b\n"open,x'), /line 2: a quote is not closed/);
});

test('only the five columns: phone or county stop the whole file (MEM-13)', () => {
  for (const extra of ['phone', 'county', 'Nomor HP', 'keturunan']) {
    assert.throws(
      () => readRows(`name,campus_email,university,study_level,expected_graduation,${extra}\nA,a@tcd.ie,TCD,master,2027-06,x\n`),
      (e) => e instanceof ImportError && /exactly these columns/.test(e.message) && /Remove the other 1 column/.test(e.message) && !e.message.includes(extra),
    );
  }
  assert.throws(() => readRows('name,campus_email,university,study_level\nA,a@tcd.ie,TCD,master\n'), /Missing: expected_graduation/);
  assert.throws(() => readRows(''), /empty/);
  // Any order and spelling of the header names works.
  const { rows } = readRows('Expected Graduation;Study-Level;University;Campus Email;Name\n2027-06;S2;TCD;A@TCD.IE;Fake  Name\n', { today: TODAY });
  assert.deepEqual(rows, [{ line: 2, name: 'Fake Name', email: 'a@tcd.ie', university: 'TCD', studyLevel: 'master', graduation: '2027-06-01' }]);
});

test('row problems name the line, never the value', () => {
  const text = HEADER + [
    'Fake One,fake-ppi-test-01@tcd.ie,TCD,master,2027-06',
    ',not-an-email,TCD,S9,2027-13',
    'Fake Three,fake-ppi-test-01@TCD.ie,TCD,phd,2027-06',
    'Fake Four,fake-ppi-test-04@tcd.ie,TCD,phd',
    'Fake Five,fake-ppi-test-05@tcd.ie,TCD,phd,1980-01',
  ].join('\n');
  const { rows, errors } = readRows(text, { today: TODAY });
  assert.equal(rows.length, 1);
  assert.deepEqual(errors, [
    'line 3: name is empty or too long',
    'line 3: campus_email is not an email address',
    'line 3: study_level must be one of foundation, bachelor, master, phd, other (or S1, S2, S3)',
    'line 3: expected_graduation must be YYYY-MM (or YYYY-MM-DD), within 30 years back and 10 ahead',
    'line 4: same campus_email as line 2',
    'line 5: has 4 values, expected 5',
    'line 6: expected_graduation must be YYYY-MM (or YYYY-MM-DD), within 30 years back and 10 ahead',
  ]);
  for (const e of errors) assert.doesNotMatch(e, /fake-ppi|not-an-email|Fake/);
});

test('role: student, alumni once the graduation month is over, none after 5 years', () => {
  assert.equal(roleFor('2027-06-01', TODAY), 'student');
  assert.equal(roleFor('2026-12-01', TODAY), 'student', 'graduating this month');
  assert.equal(roleFor('2026-11-01', TODAY), 'alumni');
  assert.equal(roleFor('2022-01-01', TODAY), 'alumni');
  assert.equal(roleFor('2021-12-01', TODAY), 'alumni', 'ends at the start of 2027');
  assert.equal(roleFor('2021-11-01', TODAY), null);
});

const row = (n, email, graduation = '2027-06-01', name = `Fake ${n}`) => ({ line: n, name, email, university: 'TCD', studyLevel: 'master', graduation });

test('plan: new, matched by sign-in email, matched through ppi.member_emails, and skips', () => {
  const rows = [
    row(2, 'new@tcd.ie'),
    row(3, 'signin@tcd.ie', '2026-01-01', 'Fake Renamed'),
    row(4, 'campus@ucd.ie'),
    row(5, 'alt@gmail.example'),
    row(6, 'two@tcd.ie'),
    row(7, 'other-campus@tcd.ie'),
    row(8, 'old@tcd.ie', '2020-06-01'),
    row(9, 'gone@tcd.ie'),
    row(10, 'outside@example.com'),
    row(11, 'again@ucd.ie'),
  ];
  const logtoByEmail = new Map([
    ['signin@tcd.ie', { id: 'u-signin', name: 'Fake Old', roleNames: [] }],
    ['two@tcd.ie', { id: 'u-two-a', name: 'Fake 6', roleNames: [] }],
    ['other-campus@tcd.ie', { id: 'u-oc', name: 'Fake 7', roleNames: ['board', 'student'] }],
  ]);
  const logtoById = new Map([['u-campus', { id: 'u-campus', name: 'Fake 4', roleNames: ['alumni-network'] }]]);
  const lookup = {
    emails: [
      { email: 'campus@ucd.ie', user_id: 'u-campus', kind: 'campus' },
      { email: 'alt@gmail.example', user_id: 'u-x', kind: 'alternative' },
      { email: 'two@tcd.ie', user_id: 'u-two-b', kind: 'campus' },
      { email: 'gone@tcd.ie', user_id: 'u-gone', kind: 'campus' },
      { email: 'again@ucd.ie', user_id: 'u-campus', kind: 'campus' },
    ],
    campus: [
      { user_id: 'u-campus', email: 'campus@ucd.ie' },
      { user_id: 'u-oc', email: 'first@tcd.ie' },
    ],
  };
  const p = plan(rows, { logtoByEmail, logtoById, lookup, institutions: FAKE_INSTITUTIONS, today: TODAY });
  assert.deepEqual(p.creates.map((c) => [c.line, c.role]), [[2, 'student'], [10, 'student']]);
  assert.deepEqual(p.updates.map((u) => [u.line, u.userId, u.role, u.newName]), [
    [3, 'u-signin', 'alumni', 'Fake Renamed'],
    [4, 'u-campus', null, null],
  ]);
  assert.deepEqual(p.skips, [
    { line: 5, why: 'the email is an alternative email of an account' },
    { line: 6, why: 'the email belongs to two different accounts' },
    { line: 7, why: 'the account already has another campus email' },
    { line: 8, why: 'graduated more than 5 years ago: membership has ended' },
    { line: 9, why: 'the email is recorded for an account that is not in Logto' },
    { line: 11, why: 'the same account as line 4' },
  ]);
  assert.deepEqual(p.outsideList, [10]);
});

test('plan: KPU university names become the official name; others are empty and listed by line', () => {
  const names = ['trinity college dublin', ' TCD ', 'Trinity College Dublin, The University of Dublin', 'U.C.D.', 'Fake University', '', 'Trinity'];
  const rows = names.map((university, i) => ({ ...row(i + 2, `fake-${i}@tcd.ie`), university }));
  const p = plan(rows, { logtoByEmail: new Map(), logtoById: new Map(), lookup: { emails: [], campus: [] }, institutions: FAKE_INSTITUTIONS, today: TODAY });
  assert.deepEqual(p.creates.map((c) => c.university), [
    'Trinity College Dublin', 'Trinity College Dublin', 'Trinity College Dublin', 'University College Dublin', null, null, null,
  ]);
  assert.deepEqual(p.unmatched, [6, 7, 8]);
  assert.equal(rows[0].university, 'trinity college dublin', 'the input rows are not changed');
});

test('an empty university is read (and later imported empty); a too long one is an error', () => {
  const { rows, errors } = readRows(`${HEADER}Fake One,fake-ppi-test-01@tcd.ie,,master,2027-06\nFake Two,fake-ppi-test-02@tcd.ie,${'x'.repeat(201)},master,2027-06\n`, { today: TODAY });
  assert.deepEqual(rows.map((r) => [r.line, r.university]), [[2, '']]);
  assert.deepEqual(errors, ['line 3: university is too long']);
});

test('Neon settings come from the connection string, as variables', () => {
  assert.deepEqual(pgEnv('postgresql://ppi_member_data:' + 'p%40ss' + '@ep-fake-1.eu-west-2.aws.neon.tech/logto?sslmode=verify-full&sslrootcert=system&channel_binding=require'), {
    PGHOST: 'ep-fake-1.eu-west-2.aws.neon.tech',
    PGPORT: '5432',
    PGUSER: 'ppi_member_data',
    PGPASSWORD: 'p@ss',
    PGDATABASE: 'logto',
    PGSSLMODE: 'verify-full',
    PGSSLROOTCERT: 'system',
    PGAPPNAME: 'ppi-kpu-import',
    PGCHANNELBINDING: 'require',
  });
  const plain = pgEnv('postgres://u:PW@ep-fake.neon.tech');
  assert.equal(plain.PGSSLMODE, 'verify-full', 'the certificate is checked unless told otherwise');
  assert.equal(plain.PGSSLROOTCERT, 'system');
  assert.equal(plain.PGDATABASE, 'logto');
  assert.equal(pgEnv('postgres://u:PW@ep-fake.neon.tech/logto?sslmode=verify-full&sslrootcert=/fake/ca.pem').PGSSLROOTCERT, '/fake/ca.pem');
  for (const mode of ['disable', 'prefer', 'require', 'verify-ca']) {
    assert.throws(() => pgEnv(`postgres://u:PW@ep-fake.neon.tech/logto?sslmode=${mode}`), /must end with \?sslmode=verify-full&sslrootcert=system/, mode);
  }
  const local = pgEnv('postgres://u:PW@127.0.0.1:15432/logto?sslmode=disable');
  assert.equal(local.PGSSLMODE, 'disable', 'plain only on this computer (tests)');
  assert.equal(local.PGSSLROOTCERT, undefined);
  for (const bad of ['', 'not a url', 'https://h/x', 'postgresql://h/db']) {
    assert.throws(() => pgEnv(bad), (e) => e instanceof ImportError && !e.message.includes('not a url'));
  }
});

test('JSON goes to SQL as a dollar-quoted literal that cannot be closed early', () => {
  const lit = jsonLiteral([{ name: "O'Fake $$ $ppi$ \\ end" }]);
  const tag = lit.match(/^(\$ppi[0-9a-f]{12}\$)/)[1];
  assert.ok(lit.endsWith(`${tag}::jsonb`));
  assert.equal(lit.split(tag).length, 3);
  assert.deepEqual(JSON.parse(lit.slice(tag.length, -(tag.length + '::jsonb'.length))), [{ name: "O'Fake $$ $ppi$ \\ end" }]);
});

test('psql: password only in the environment, one transaction, SQL on stdin', async () => {
  const env = pgEnv('postgresql://ppi_member_data:FAKE-DB-PASS@ep-fake.neon.tech/logto');
  const seen = JSON.parse(await runPsql('select 1;\n', { psql: FAKE_PSQL, env }));
  assert.equal(seen.sql, 'select 1;\n');
  assert.ok(seen.argv.includes('--single-transaction') && seen.argv.includes('ON_ERROR_STOP=1'));
  assert.ok(!seen.argv.join(' ').includes('FAKE-DB-PASS'));
  assert.equal(seen.env.PGPASSWORD, 'FAKE-DB-PASS');
});

test('psql errors keep the ERROR line only, not DETAIL with values', async () => {
  const env = pgEnv('postgresql://ppi_member_data:FAKE-DB-PASS@ep-fake.neon.tech/logto');
  process.env.FAKE_PSQL_MODE = 'fail';
  try {
    await assert.rejects(runPsql('select 1;', { psql: FAKE_PSQL, env }), (e) => {
      assert.equal(e.message, 'Neon: ERROR: import_verified: row 2: the account already has another campus email');
      return true;
    });
    process.env.FAKE_PSQL_MODE = 'auth';
    await assert.rejects(runPsql('select 1;', { psql: FAKE_PSQL, env }), (e) => {
      assert.match(e.message, /password authentication failed for user \(the import role\)/);
      assert.doesNotMatch(e.message, /FAKE-DB-PASS/);
      return true;
    });
  } finally {
    delete process.env.FAKE_PSQL_MODE;
  }
  await assert.rejects(runPsql('select 1;', { psql: '/nonexistent/psql', env }), /could not start PPI_PSQL/);
});

test('Neon class: calls the two functions with the data as JSON', async () => {
  const sent = [];
  const neon = new Neon({}, {
    run: async (sql) => {
      sent.push(sql);
      return sql.includes('import_lookup') ? '{"emails":[],"campus":[]}\n' : '{"members_added":1,"members_updated":0,"emails_added":1,"emails_verified":0}\n';
    },
  });
  assert.deepEqual(await neon.lookup(['a@tcd.ie'], ['u1']), { emails: [], campus: [] });
  assert.match(sent[0], /^select ppi\.import_lookup\(\$ppi[0-9a-f]{12}\$\{"emails":\["a@tcd\.ie"\],"user_ids":\["u1"\]\}\$ppi[0-9a-f]{12}\$::jsonb\);\n$/);
  assert.equal((await neon.record([{ user_id: 'u1' }])).members_added, 1);
  assert.match(sent[1], /from ppi\.import_verified\(/);
});

// ---------------------------------------------------------- Logto client --
function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', body: init.body });
    const [status, body] = handler(String(url), init);
    return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  fn.calls = calls;
  return fn;
}

test('Logto: finds accounts by sign-in email in batches of 20, with their roles', async () => {
  const emails = Array.from({ length: 25 }, (_, i) => `fake-ppi-test-${i}@tcd.ie`);
  const fetchImpl = fakeFetch((url) => {
    if (url.endsWith('/oidc/token')) return [200, { access_token: 'fake-token' }];
    if (url.includes('/roles')) return [200, [{ id: 'r1', name: 'student', type: 'User' }]];
    const q = new URL(url).searchParams;
    assert.equal(q.get('mode.primaryEmail'), 'exact');
    const wanted = q.getAll('search.primaryEmail');
    return [200, wanted.includes('fake-ppi-test-3@tcd.ie') ? [{ id: 'u3', primaryEmail: 'Fake-PPI-Test-3@TCD.ie', name: 'Fake Three' }] : []];
  });
  const logto = new Logto('https://sso.test', { fetchImpl });
  await logto.signIn('app', 'secret');
  const found = await logto.usersByEmail(emails);
  assert.deepEqual([...found], [['fake-ppi-test-3@tcd.ie', { id: 'u3', name: 'Fake Three', roleNames: ['student'] }]]);
  const searches = fetchImpl.calls.filter((c) => c.url.includes('/api/users?'));
  assert.deepEqual(searches.map((c) => new URL(c.url).searchParams.getAll('search.primaryEmail').length), [20, 5]);
});

test('Logto: errors name the route and code, never the user ID or a value', async () => {
  const fetchImpl = fakeFetch((url) => {
    if (url.endsWith('/oidc/token')) return [200, { access_token: 'fake-token' }];
    if (url.includes('/roles') && !url.includes('/users/')) return [200, [{ id: 'r1', name: 'student', type: 'User' }]];
    return [422, { code: 'user.email_already_in_use', message: 'fake-ppi-test-01@tcd.ie is used' }];
  });
  const logto = new Logto('https://sso.test', { fetchImpl });
  await logto.signIn('app', 'secret');
  await assert.rejects(logto.createUser('fake-ppi-test-01@tcd.ie', 'Fake'), (e) => {
    assert.equal(e.message, 'POST /users: Logto answered 422 user.email_already_in_use');
    return true;
  });
  await assert.rejects(logto.setName('secretuserid', 'Fake'), (e) => {
    assert.equal(e.message, 'PATCH /users/:id: Logto answered 422 user.email_already_in_use');
    return true;
  });
  await assert.rejects(logto.memberRoles(), /role "alumni" is not in Logto/);
});

test('Logto: a wrong secret stops with the code only', async () => {
  const fetchImpl = fakeFetch(() => [401, { code: 'oidc.invalid_client', error_description: 'client authentication failed' }]);
  await assert.rejects(new Logto('https://sso.test', { fetchImpl }).signIn('app', 'wrong-fake-secret'), (e) => {
    assert.equal(e.message, "Logto refused the import app's sign-in: 401 oidc.invalid_client (check PPI_IMPORT_APP_ID, PPI_IMPORT_APP_SECRET and its role)");
    return true;
  });
});

test('withDisplay: sets only the display copy (no phone or county), keeps the rest', () => {
  const row = { email: 'fake@tcd.ie', university: 'Fake University', studyLevel: 'phd', graduation: '2029-06-01', name: 'Fake Member' };
  const before = { schema: 1, consents: { county: { given: false, version: '1.2', at: 'x' } }, other: 1 };
  const after = withDisplay(before, row, '2026-12-21T10:00:00.000Z');
  assert.deepEqual(after, {
    ...before,
    display: { campusEmail: 'fake@tcd.ie', university: 'Fake University', studyLevel: 'phd', expectedGraduation: '2029-06', at: '2026-12-21T10:00:00.000Z' },
  });
  assert.equal(before.display, undefined, 'the input is not changed');
  // No university (not on the list): the one already shown stays, or none.
  const unmatched = { ...row, university: null };
  assert.equal(withDisplay({ display: { university: 'Trinity College Dublin' } }, unmatched, 'now').display.university, 'Trinity College Dublin');
  assert.ok(!('university' in withDisplay(before, unmatched, 'now').display));
  assert.deepEqual(withDisplay(null, row, 'now').schema, 1);
  assert.deepEqual(withDisplay([], row, 'now').display.studyLevel, 'phd');
});
