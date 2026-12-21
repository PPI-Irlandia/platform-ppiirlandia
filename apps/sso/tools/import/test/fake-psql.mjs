#!/usr/bin/env node
// Stands in for psql in the tests: reads the SQL from stdin and answers like
// psql -tA. FAKE_PSQL_MODE picks the answer. Shows which PG* settings came in.
let sql = '';
process.stdin.on('data', (d) => (sql += d));
process.stdin.on('end', () => {
  const mode = process.env.FAKE_PSQL_MODE;
  if (mode === 'fail') {
    process.stderr.write('psql:<stdin>:1: ERROR:  import_verified: row 2: the account already has another campus email\n');
    process.stderr.write('DETAIL:  Failing row contains (fake-ppi-test-01@tcd.ie, secret-value).\n');
    process.exit(3);
  }
  if (mode === 'auth') {
    process.stderr.write('psql: error: connection to server at "ep-fake.neon.tech" failed: FATAL:  password authentication failed for user "ppi_member_data"\n');
    process.exit(2);
  }
  const seen = {
    argv: process.argv.slice(2),
    sql,
    env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('PG'))),
  };
  process.stdout.write(`${JSON.stringify(seen)}\n`);
});
