// Tests for changes.mjs and wait-for-job.sh. Run: node --test .github/release/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { TARGETS, matches, pick, only, outputs, summary } from './changes.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const picked = (files) => Object.entries(pick(files)).filter(([, v]) => v).map(([k]) => k).sort();

test('glob: ** crosses folders, * does not', () => {
  assert.ok(matches('apps/qr/web/**', 'apps/qr/web/a/b.js'));
  assert.ok(matches('assets/brand/ppi-8bit-*.svg', 'assets/brand/ppi-8bit-red.svg'));
  assert.ok(!matches('assets/brand/ppi-8bit-*.svg', 'assets/brand/x/ppi-8bit-red.svg'));
  assert.ok(!matches('apps/qr/web/**', 'apps/qr/webx/a.js'));
  assert.ok(!matches('apps/qr/Dockerfile', 'apps/qr/Dockerfile.bak'));
  assert.ok(matches('a.b', 'a.b') && !matches('a.b', 'aXb'), 'dots are literal');
});

test('tests, docs, READMEs and CI files never deploy', () => {
  assert.deepEqual(picked([
    'apps/qr/tests/unit/qr.test.js',
    'apps/qr/tests/decode/check.sh',
    'apps/qr/README.md',
    'apps/qr/docs/data-map.md',
    'apps/qr/.env.example',
    'apps/platform/tests/unit/wording.test.js',
    'apps/it/docs/setup.md',
    'apps/sso/docs/data-map.md',
    'apps/sso/docs/privacy-notice/v1.6.md',
    'apps/sso/tests/test_privacy.js',
    'apps/sso/config/test/sync.test.mjs',
    'apps/sso/scripts/check_image.sh',
    'apps/sso/sql/setup.sql',
    'apps/sso/backup/backup.sh',
    'apps/sso/.grype.yaml',
    'apps/2fauth/tests/test_setup.py',
    'apps/2fauth/backup/backup.sh',
    'apps/2fauth/scripts/first_admin.py',
    'apps/2fauth/README.md',
    'apps/shortlink/tests/unit/server.test.js',
    'apps/shortlink/tests/e2e/test_shortlink.py',
    'apps/shortlink/README.md',
    'apps/shortlink/docs/setup.md',
    'apps/shortlink/.env.example',
    'apps/sso/sql/shortlink.sql',
    '.github/workflows/shortlink-ci.yml',
    'apps/tree/tests/unit/server.test.js',
    'apps/tree/tests/e2e/test_tree.py',
    'apps/tree/README.md',
    'apps/tree/docs/setup.md',
    'apps/tree/.env.example',
    'apps/sso/sql/tree.sql',
    '.github/workflows/tree-ci.yml',
    'apps/pdf/tests/unit/ops.test.js',
    'apps/pdf/tests/e2e/test_pdf.py',
    'apps/pdf/tests/run.sh',
    'apps/pdf/README.md',
    'apps/pdf/docs/setup.md',
    'apps/pdf/docs/data-map.md',
    'apps/pdf/.env.example',
    '.github/workflows/pdf-ci.yml',
    'apps/blast/tests/unit/blasts.test.js',
    'apps/blast/tests/e2e/test_blast.py',
    'apps/blast/tests/e2e/fake-smtp.mjs',
    'apps/blast/tests/run.sh',
    'apps/blast/README.md',
    'apps/blast/docs/setup.md',
    'apps/blast/docs/data-map.md',
    'apps/blast/.env.example',
    'apps/sso/sql/blast.sql',
    '.github/workflows/blast-ci.yml',
    'apps/artikel/tests/unit/content.test.js',
    'apps/artikel/tests/db/artikel.test.js',
    'apps/artikel/tests/e2e/test_artikel.py',
    'apps/artikel/tests/e2e/fakes.mjs',
    'apps/artikel/tests/run.sh',
    'apps/artikel/README.md',
    'apps/artikel/docs/setup.md',
    'apps/artikel/docs/data-map.md',
    'apps/artikel/.env.example',
    'apps/sso/sql/artikel.sql',
    '.github/workflows/artikel-ci.yml',
    '.github/workflows/artikel-cleanup.yml',
    'apps/jastip/tests/unit/server.test.js',
    'apps/jastip/tests/db/jastip.test.js',
    'apps/jastip/tests/e2e/test_jastip.py',
    'apps/jastip/tests/e2e/fakes.mjs',
    'apps/jastip/tests/run.sh',
    'apps/jastip/scripts/make-cities.mjs',
    'apps/jastip/README.md',
    'apps/jastip/docs/setup.md',
    'apps/jastip/docs/data-map.md',
    'apps/jastip/.env.example',
    'apps/sso/sql/jastip.sql',
    '.github/workflows/jastip-ci.yml',
    'tests/signin/run.sh',
    '.github/workflows/qr-ci.yml',
    '.github/workflows/sso-config.yml',
    '.github/release/changes.test.mjs',
    '.github/dependabot.yml',
    'README.md',
    'docs/release.md',
  ]), []);
});

test('each app is picked by its own service files only', () => {
  assert.deepEqual(picked(['apps/qr/web/main.js']), ['qr']);
  assert.deepEqual(picked(['apps/platform/config/apps.json']), ['platform']);
  assert.deepEqual(picked(['apps/it/server/index.js']), ['it']);
  assert.deepEqual(picked(['apps/2fauth/start.sh']), ['2fauth']);
  assert.deepEqual(picked(['apps/sso/runtime/run.js']), ['sso']);
  assert.deepEqual(picked(['apps/sso/deploy/image.txt']), ['sso']);
  assert.deepEqual(picked(['apps/sso/config/logto.yaml']), ['sso-config']);
  assert.deepEqual(picked(['apps/sso/config/email-templates.mjs']), ['sso-config']);
  assert.deepEqual(picked(['apps/qr/package-lock.json']), ['qr']);
  assert.deepEqual(picked(['apps/shortlink/web/main.js']), ['shortlink']);
  assert.deepEqual(picked(['apps/shortlink/server/links.js']), ['shortlink']);
  assert.deepEqual(picked(['apps/shortlink/deploy/env.yaml']), ['shortlink']);
  assert.deepEqual(picked(['apps/tree/web/main.js']), ['tree']);
  assert.deepEqual(picked(['apps/tree/server/server.js']), ['tree']);
  assert.deepEqual(picked(['apps/tree/deploy/env.yaml']), ['tree']);
  assert.deepEqual(picked(['apps/pdf/web/ops.js']), ['pdf']);
  assert.deepEqual(picked(['apps/pdf/server/dist.js']), ['pdf']);
  assert.deepEqual(picked(['apps/pdf/scripts/copy-pdfjs.js']), ['pdf']);
  assert.deepEqual(picked(['apps/pdf/deploy/env.yaml']), ['pdf']);
  assert.deepEqual(picked(['apps/blast/web/editor.js']), ['blast']);
  assert.deepEqual(picked(['apps/blast/server/mailer.js']), ['blast']);
  assert.deepEqual(picked(['apps/blast/deploy/env.yaml']), ['blast']);
  assert.deepEqual(picked(['apps/artikel/web/content.js']), ['artikel']);
  assert.deepEqual(picked(['apps/artikel/web/icons/bold.svg']), ['artikel']);
  assert.deepEqual(picked(['apps/artikel/server/gcs.js']), ['artikel']);
  assert.deepEqual(picked(['apps/artikel/deploy/env.yaml']), ['artikel']);
  assert.deepEqual(picked(['apps/jastip/web/rules.js']), ['jastip']);
  assert.deepEqual(picked(['apps/jastip/web/icons/luggage.svg']), ['jastip']);
  assert.deepEqual(picked(['apps/jastip/server/jastip.js']), ['jastip']);
  assert.deepEqual(picked(['apps/jastip/deploy/env.yaml']), ['jastip']);
  assert.deepEqual(picked(['apps/jastip/data/cities.tsv']), ['jastip']);
});

test('shared files pick every app that copies them', () => {
  assert.deepEqual(picked(['apps/sso/docs/institutions.json']), ['it', 'platform']);
  assert.deepEqual(picked(['assets/brand/ppi-8bit-sky-blue.svg']), ['2fauth', 'artikel', 'blast', 'it', 'jastip', 'pdf', 'platform', 'qr', 'shortlink', 'sso', 'tree']);
  assert.deepEqual(picked(['assets/brand/ppi-8bit-red.svg']), ['platform', 'qr']);
  assert.deepEqual(picked(['assets/brand/ppi-8bit-coral.svg']), ['artikel', 'blast', 'it', 'jastip', 'pdf', 'platform', 'qr', 'shortlink', 'tree']);
  assert.deepEqual(picked(['assets/brand/ppi-8bit-transparent.svg']), ['platform', 'qr']);
  assert.deepEqual(picked(['assets/brand/ppi-logo-main-email.png']), ['blast', 'sso']);
  assert.deepEqual(picked(['assets/brand/ppi-logo-main.svg']), ['2fauth', 'artikel', 'blast', 'it', 'jastip', 'pdf', 'platform', 'qr', 'shortlink', 'sso', 'tree']);
  assert.deepEqual(picked(['assets/ui/ppi.css']), ['artikel', 'blast', 'it', 'jastip', 'pdf', 'platform', 'qr', 'shortlink', 'tree']);
  assert.deepEqual(picked(['assets/ui/theme.js']), ['artikel', 'blast', 'it', 'jastip', 'pdf', 'platform', 'qr', 'shortlink', 'tree']);
  assert.deepEqual(picked(['assets/ui/fonts/inter-400.woff2']), ['artikel', 'blast', 'it', 'jastip', 'pdf', 'platform', 'qr', 'shortlink', 'sso', 'tree']);
  assert.deepEqual(picked(['assets/ui/fonts/dm-sans-800.woff2']), ['artikel', 'blast', 'it', 'jastip', 'pdf', 'platform', 'qr', 'shortlink', 'sso', 'tree']);
  assert.deepEqual(picked(['assets/ui/fonts/courier-prime-400.woff2']), ['artikel', 'blast', 'it', 'jastip', 'pdf', 'platform', 'qr', 'shortlink', 'tree']);
  assert.deepEqual(picked(['assets/ui/icons/sun.svg']), ['artikel', 'blast', 'it', 'jastip', 'pdf', 'platform', 'qr', 'shortlink', 'tree']);
  assert.deepEqual(picked(['apps/2fauth/scripts/favicons.sh']), ['2fauth']);
  assert.deepEqual(picked(['assets/ui/README.md']), []);
  assert.deepEqual(picked(['assets/ui/fonts/OFL-inter.txt']), []);
});

test('a deploy workflow picks its app; the release workflow picks everything', () => {
  assert.deepEqual(picked(['.github/workflows/qr-deploy.yml']), ['qr']);
  assert.deepEqual(picked(['.github/workflows/shortlink-deploy.yml']), ['shortlink']);
  assert.deepEqual(picked(['.github/workflows/tree-deploy.yml']), ['tree']);
  assert.deepEqual(picked(['.github/workflows/pdf-deploy.yml']), ['pdf']);
  assert.deepEqual(picked(['.github/workflows/blast-deploy.yml']), ['blast']);
  assert.deepEqual(picked(['.github/workflows/artikel-deploy.yml']), ['artikel']);
  assert.deepEqual(picked(['.github/workflows/jastip-deploy.yml']), ['jastip']);
  assert.deepEqual(picked(['.github/actions/sso-config/action.yml']), ['sso-config']);
  assert.deepEqual(picked(['.github/workflows/release.yml']), TARGETS.map((t) => t.id).sort());
  assert.deepEqual(picked(['.github/release/wait-for-job.sh']), TARGETS.map((t) => t.id).sort());
});

test('the first matching file is kept as the reason', () => {
  const r = pick(['apps/qr/README.md', 'apps/qr/web/qr.js', 'apps/qr/server/index.js']);
  assert.equal(r.qr, 'apps/qr/web/qr.js');
  assert.equal(r.platform, null);
});

test('outputs: one line per target plus any', () => {
  const out = outputs(pick(['apps/qr/web/qr.js']));
  assert.equal(out, 'sso_config=false\nsso=false\nplatform=false\nqr=true\nit=false\ntwofauth=false\nshortlink=false\ntree=false\npdf=false\nblast=false\nartikel=false\njastip=false\nany=true\n');
  assert.match(outputs(pick([])), /any=false\n$/);
});

test('--only: the ticked targets, unknown names fail', () => {
  const r = only('qr, 2fauth');
  assert.ok(r.qr && r['2fauth'] && !r.sso);
  assert.throws(() => only('qr,prod'), /unknown target: prod/);
  assert.match(outputs(only('')), /any=false/);
});

test('summary: names the reason, nothing else; strips odd characters', () => {
  assert.match(summary(pick([])), /Nothing to release/);
  const s = summary(pick(['apps/qr/web/`x`<b>.js']));
  assert.match(s, /QR app \(qr-deploy\): `apps\/qr\/web\/\?x\?\?b\?\.js`/);
});

test('every fixed path in the lists exists', () => {
  for (const t of TARGETS) {
    for (const glob of t.include) {
      const head = glob.split('*')[0];
      const base = glob.includes('*') ? head.slice(0, head.lastIndexOf('/')) : glob;
      assert.ok(existsSync(join(root, base)), `${t.id}: ${glob} (missing ${base})`);
    }
  }
});

// What each Dockerfile copies from its own folder must start a deploy.
test('every file a Dockerfile copies picks its app', () => {
  for (const [app, id] of [['qr', 'qr'], ['platform', 'platform'], ['it', 'it'], ['2fauth', '2fauth'], ['shortlink', 'shortlink'], ['tree', 'tree'], ['pdf', 'pdf'], ['blast', 'blast'], ['artikel', 'artikel'], ['jastip', 'jastip']]) {
    const lines = readFileSync(join(root, 'apps', app, 'Dockerfile'), 'utf8').split('\n');
    const sources = [];
    for (const line of lines) {
      if (!/^COPY /.test(line) || /--from=/.test(line)) continue;
      const parts = line.split(/\s+/).slice(1).filter((p) => !p.startsWith('--'));
      sources.push(...parts.slice(0, -1));
    }
    assert.ok(sources.length > 0, `${app}: no COPY found`);
    for (const src of [...sources, 'Dockerfile']) {
      const path = join(root, 'apps', app, src);
      const file = existsSync(path) && statSync(path).isDirectory()
        ? `apps/${app}/${src}/${readdirSync(path)[0]}`
        : `apps/${app}/${src}`;
      assert.ok(pick([file])[id], `${app}: ${file} is copied into the image but does not deploy`);
    }
  }
});

test('every file render_env.sh reads picks the SSO', () => {
  const script = readFileSync(join(root, 'apps/sso/scripts/render_env.sh'), 'utf8');
  const read = [...script.matchAll(/\$app_dir\/([A-Za-z0-9_./-]+)/g)].map((m) => m[1]);
  assert.ok(read.length >= 3);
  for (const rel of read) {
    const file = rel.startsWith('../../') ? rel.slice(6) : `apps/sso/${rel}`;
    const sample = file.endsWith('/') ? `${file}x` : file;
    assert.ok(pick([sample]).sso, `render_env.sh reads ${file} but it does not deploy the SSO`);
  }
});

test('CLI: reads paths on stdin, writes outputs and the summary', () => {
  const dir = mkdtempSync(join(tmpdir(), 'changes-'));
  const sum = join(dir, 'summary.md');
  const out = execFileSync('node', [join(here, 'changes.mjs'), '--summary', sum], {
    input: 'apps/qr/README.md\napps/sso/docs/institutions.json\n',
  }).toString();
  assert.match(out, /^platform=true$/m);
  assert.match(out, /^it=true$/m);
  assert.match(out, /^qr=false$/m);
  assert.match(readFileSync(sum, 'utf8'), /IT panel/);
  const all = execFileSync('node', [join(here, 'changes.mjs'), '--all']).toString();
  assert.doesNotMatch(all, /=false\n(?!$)/);
  const bad = spawnSync('node', [join(here, 'changes.mjs'), '--only', 'nope']);
  assert.equal(bad.status, 2);
});

// wait-for-job.sh with a fake `gh` that returns one job list per call.
function runWait(states, names = ['sso-config apply'], env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'wait-'));
  states.forEach((s, i) => writeFileSync(join(dir, `${i}.json`), JSON.stringify(s)));
  const gh = join(dir, 'gh');
  writeFileSync(gh, `#!/bin/sh
n=$(cat "${dir}/count" 2>/dev/null || echo 0)
last=$(( ${states.length} - 1 ))
[ "$n" -gt "$last" ] && n=$last
cat "${dir}/$n.json"
echo $((n + 1)) > "${dir}/count"
echo "$2" > "${dir}/url"
`);
  chmodSync(gh, 0o755);
  const r = spawnSync('sh', [join(here, 'wait-for-job.sh'), ...names], {
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      GITHUB_REPOSITORY: 'org/repo',
      GITHUB_RUN_ID: '42',
      WAIT_STEP_SECONDS: '0',
      ...env,
    },
  });
  const url = existsSync(join(dir, 'url')) ? readFileSync(join(dir, 'url'), 'utf8').trim() : '';
  return { status: r.status, out: `${r.stdout}${r.stderr}`, url };
}
const qr = { name: 'qr-deploy / deploy', status: 'in_progress', conclusion: null };
const job = (status, conclusion, name = 'sso-config apply') => ({ jobs: [qr, { name, status, conclusion }] });

test('wait: goes on after the job succeeds', () => {
  const r = runWait([job('waiting', null), job('in_progress', null), job('completed', 'success')]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /"sso-config apply" finished/);
  assert.equal(r.url, 'repos/org/repo/actions/runs/42/jobs?filter=latest&per_page=100');
});

test('wait: goes on when the job was skipped (no Logto changes)', () => {
  assert.equal(runWait([job('completed', 'skipped')]).status, 0);
});

test('wait: stops when the job failed or was cancelled', () => {
  for (const c of ['failure', 'cancelled', 'timed_out']) {
    const r = runWait([job('in_progress', null), job('completed', c)]);
    assert.equal(r.status, 1, c);
    assert.match(r.out, new RegExp(`ended as ${c}, so this job does not go on`));
  }
});

test('wait: a name matches the jobs of a called workflow, not other names', () => {
  const sso = (status, conclusion) => job(status, conclusion, 'sso-deploy / deploy');
  const ok = runWait([sso('in_progress', null), sso('completed', 'success')], ['sso-deploy']);
  assert.equal(ok.status, 0, ok.out);
  const other = runWait([job('completed', 'success', 'sso-deploy-extra')], ['sso-deploy'], { WAIT_MISSING_SECONDS: '0' });
  assert.equal(other.status, 1);
});

test('wait: waits for every name in turn', () => {
  const both = (a, b) => ({ jobs: [
    { name: 'sso-deploy / deploy', status: a[0], conclusion: a[1] },
    { name: 'sso-config apply', status: b[0], conclusion: b[1] },
  ] });
  const ok = runWait([
    both(['in_progress', null], ['waiting', null]),
    both(['completed', 'success'], ['in_progress', null]),
    both(['completed', 'success'], ['completed', 'success']),
  ], ['sso-deploy', 'sso-config apply']);
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, /"sso-deploy" finished[\s\S]*"sso-config apply" finished/);
  const bad = runWait([both(['completed', 'failure'], ['completed', 'skipped'])], ['sso-deploy', 'sso-config apply']);
  assert.equal(bad.status, 1);
  assert.match(bad.out, /"sso-deploy" ended as failure/);
});

test('wait: stops when the job is missing or too slow', () => {
  const missing = runWait([{ jobs: [] }], undefined, { WAIT_MISSING_SECONDS: '0' });
  assert.equal(missing.status, 1);
  assert.match(missing.out, /No job named "sso-config apply"/);
  const slow = runWait([job('in_progress', null)], undefined, { WAIT_LIMIT_SECONDS: '0' });
  assert.equal(slow.status, 1);
  assert.match(slow.out, /did not finish within 0 s/);
});

test('wait: empty names are ignored (wait_for like ",sso-config apply")', () => {
  assert.equal(runWait([{ jobs: [] }], ['', ''], { WAIT_MISSING_SECONDS: '0' }).status, 0);
  assert.equal(runWait([{ jobs: [] }], [], { WAIT_MISSING_SECONDS: '0' }).status, 0);
  const one = runWait([job('completed', 'success')], ['', 'sso-config apply']);
  assert.equal(one.status, 0, one.out);
  assert.match(one.out, /"sso-config apply" finished/);
});
