// The scheduled jobs never skip quietly: sso-backup, 2fauth-backup,
// sso-lifecycle and sso-log-purge (apps/sso/docs/backup-restore.md).
//
// GitHub often starts scheduled runs hours late. Before this test, sso-backup
// skipped any run that started outside 12:00-22:00 and still showed green, so
// no file was made for days and nobody saw it. Now each job runs whenever it
// starts, and every way of doing nothing (another branch, a missing secret or
// variable, no uploaded file) fails the run.
//
// Run: node --test apps/sso/tests/test_scheduled_jobs.mjs
// (after `npm ci` in apps/sso/config, for its `yaml` package). Fake values only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const require = createRequire(new URL('../config/package.json', import.meta.url));
const YAML = require('yaml');

const ROOT = new URL('../../../', import.meta.url);
const load = (name) => YAML.parse(readFileSync(new URL(`.github/workflows/${name}.yml`, ROOT), 'utf8'));

const JOBS = {
  'sso-backup': { job: 'backup', backup: true },
  '2fauth-backup': { job: 'backup', backup: true },
  'sso-lifecycle': { job: 'lifecycle', backup: false },
  'sso-log-purge': { job: 'purge', backup: false },
};

// Fake values in the shape the checks expect; nothing connects anywhere.
const FAKE = {
  'sso-backup': {
    PPI_BACKUP_DB_URL: 'postgresql://ppi_sso_backup:FAKE@db.example.invalid/logto?sslmode=verify-full',
    AGE_RECIPIENT: 'age1pq1fakefakefake',
  },
  '2fauth-backup': {
    PPI_BACKUP_DB_URL: 'postgresql://twofauth_backup:FAKE@db.example.invalid/twofauth?sslmode=verify-full',
    AGE_RECIPIENT: 'age1pq1fakefakefake',
  },
};

/** Runs one step's script with bash -e, as GitHub does, with only `env`. */
function runStep(step, env) {
  const dir = mkdtempSync(join(tmpdir(), 'ppi-sched-'));
  try {
    const r = spawnSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', step.run], {
      env: { PATH: process.env.PATH, GITHUB_OUTPUT: join(dir, 'out'), GITHUB_STEP_SUMMARY: join(dir, 'sum'), ...env },
      encoding: 'utf8',
    });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const steps = (name) => load(name).jobs[JOBS[name].job].steps;
const isCheck = (s) => Boolean(s.run && s.env && 'REF' in s.env);
const firstCheck = (name) => steps(name).find(isCheck);

for (const name of Object.keys(JOBS)) {
  test(`${name}: nothing skips the job or a step quietly`, () => {
    const wf = load(name);
    const job = wf.jobs[JOBS[name].job];
    assert.equal(Object.keys(wf.jobs).length, 1);
    // A job-level `if` turns into a green "skipped" run.
    assert.equal(job.if, undefined, 'no job-level if');
    for (const step of job.steps) {
      // Only clean-up and the final check run after a failure; no step is
      // switched off by an earlier step's output (the old "run=false").
      if (step.if !== undefined) assert.match(String(step.if), /^(always\(\)|\$\{\{ !cancelled\(\) \}\})$/, `${step.name}: if ${step.if}`);
      if (!step.run) continue;
      assert.doesNotMatch(step.run, /exit 0|::warning::/, `${step.name}: no quiet stop`);
      assert.doesNotMatch(step.run, /date \+%H|TZ=/, `${step.name}: no hour check`);
      assert.doesNotMatch(step.run, /\$\{\{/, `${step.name}: values come through env`);
    }
    // The schedule is still there (and by hand).
    assert.ok(Array.isArray(wf.on.schedule) && wf.on.schedule.length === 1);
    assert.ok('workflow_dispatch' in wf.on);
  });

  test(`${name}: a start from another branch fails`, () => {
    const step = firstCheck(name);
    assert.ok(step, 'a step checks the branch first');
    assert.equal(steps(name).findIndex(isCheck), 0, 'the branch check is the first step');
    assert.equal(step.env.REF, '${{ github.ref }}');
    const r = runStep(step, { REF: 'refs/heads/feature', ...FAKE[name] });
    assert.notEqual(r.code, 0);
    assert.match(r.out, /::error::.*main only/);
  });
}

test('sso-backup is scheduled at 13:17 Dublin time', () => {
  assert.deepEqual(load('sso-backup').on.schedule, [{ cron: '17 13 * * *', timezone: 'Europe/Dublin' }]);
});

test('sso-lifecycle, sso-log-purge: a missing secret fails the run', () => {
  const lifecycle = steps('sso-lifecycle').find((s) => s.name === 'Lifecycle job');
  for (const missing of ['PPI_LIFECYCLE_APP_ID', 'PPI_LIFECYCLE_APP_SECRET', 'PPI_LIFECYCLE_DB_URL']) {
    const env = {
      PPI_LIFECYCLE_APP_ID: 'fake-id', PPI_LIFECYCLE_APP_SECRET: 'fake-secret',
      PPI_LIFECYCLE_DB_URL: 'postgresql://ppi_lifecycle:FAKE@db.example.invalid/logto?sslmode=verify-full',
      [missing]: '',
    };
    const r = runStep(lifecycle, env);
    assert.equal(r.code, 1, missing);
    assert.match(r.out, /::error::Secrets SSO_LIFECYCLE_APP_ID/);
  }
  const purge = firstCheck('sso-log-purge');
  const r = runStep(purge, { REF: 'refs/heads/main', SSO_PURGE_DB_URL: '' });
  assert.equal(r.code, 1);
  assert.match(r.out, /::error::Secret SSO_PURGE_DB_URL is not set/);
});

for (const name of ['sso-backup', '2fauth-backup']) {
  test(`${name}: a missing or wrong secret or variable fails the run`, () => {
    const step = firstCheck(name);
    const main = { REF: 'refs/heads/main' };
    assert.equal(runStep(step, { ...main, ...FAKE[name] }).code, 0, 'fake but well-formed settings pass');
    for (const env of [
      { ...FAKE[name], PPI_BACKUP_DB_URL: '' },
      { ...FAKE[name], AGE_RECIPIENT: '' },
      {},
    ]) {
      const r = runStep(step, { ...main, PPI_BACKUP_DB_URL: '', AGE_RECIPIENT: '', ...env });
      assert.equal(r.code, 1);
      assert.match(r.out, /::error::.*not both set.*No file was made/);
    }
    assert.equal(runStep(step, { ...main, ...FAKE[name], PPI_BACKUP_DB_URL: 'postgresql://someone:FAKE@db.example.invalid/x?sslmode=verify-full' }).code, 1);
    assert.equal(runStep(step, { ...main, ...FAKE[name], AGE_RECIPIENT: 'age1notpostquantum' }).code, 1);
  });

  test(`${name}: the run fails unless the upload step reports a file`, () => {
    const all = steps(name);
    const upload = all.find((s) => s.name === 'Upload (create-only)');
    const final = all.find((s) => s.name === 'A file was uploaded');
    assert.equal(upload.id, 'upload');
    // The name is written only after the HTTP 200 and size checks.
    const lines = upload.run.split('\n');
    const nameAt = lines.findIndex((l) => l.includes('echo "name=$name" >> "$GITHUB_OUTPUT"'));
    assert.ok(nameAt > lines.findIndex((l) => l.includes('[ "$stored" = "$size" ]')), 'name only after the checks');
    assert.equal(lines.filter((l) => l.trim()).at(-1).trim(), 'echo "name=$name" >> "$GITHUB_OUTPUT"', 'the last line');
    assert.equal(final.if, '${{ !cancelled() }}');
    assert.equal(final.env.UPLOADED, '${{ steps.upload.outputs.name }}');
    assert.ok(all.indexOf(final) > all.indexOf(upload));
    const none = runStep(final, { UPLOADED: '' });
    assert.equal(none.code, 1);
    assert.match(none.out, /::error::No backup file was uploaded/);
    assert.equal(runStep(final, { UPLOADED: 'sso-20261226T131700Z-logto-1.0.0.dump.age' }).code, 0);
  });
}
