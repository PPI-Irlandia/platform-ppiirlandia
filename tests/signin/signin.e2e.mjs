// Sign-in across PPI's apps in a real browser: the platform dashboard and
// account pages, the QR app and the IT panel, against the pinned Logto, with
// made-up people only. How sign-in works: apps/platform/docs/sign-in.md.
//
//   A  The dashboard opened directly, then a permission Logto left out of a
//      grant: the QR app signs in once more (prompt consent) and gets it.
//   B  A direct link without a session: Logto, then back to that exact page.
//   C  Signed in once, the other apps open without a Logto page; signing out
//      of the dashboard ends the QR app and the IT panel too.
//   D  An app that gets no refresh token goes to Logto once, then shows its
//      sign-in button (no loop).
//   E  The design (docs/design.md): the dashboard and
//      account pages at 360, 768 and 1280 px in light and dark, following the
//      device, then the theme button remembering the choice. Screenshots go
//      to $SCREENSHOTS (the CI run keeps them).
//   H  A sleeping Logto (a cold start): Chrome holds or refuses Logto's
//      requests for one tab. The logo loader from 2 s, a second line from
//      10 s that stays until the browser has left, retries after "no answer"
//      and 503, and "Coba lagi" after 90 s.
//   I  Two accounts in one browser (two-accounts.mjs): the dashboard still
//      holds account A while the account pages sign in as B. Both end as B,
//      or the page says so and offers "Keluar"; never back and forth.
//
// Needs docker, Chrome and yq (or Python with PyYAML). Run through
// tests/signin/run.sh, which builds the three app images first.
// KEEP_CONTAINERS=1 leaves the containers running afterwards.
//
// Every container listens on the same port inside and outside docker, and
// has a *.ppi.test name in the docker network; Chrome maps *.ppi.test to
// 127.0.0.1. So each address is the same for the browser and for the apps.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Browser, sleep } from './browser.mjs';
import { twoAccounts } from './two-accounts.mjs';
import { applyChanges, whatToAsk } from '../../apps/platform/web/notice.js';
import { MESSAGES as QR_MESSAGES } from '../../apps/qr/web/labels.js';
import { MESSAGES as IT_MESSAGES } from '../../apps/it/web/labels.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SSO_DIR = path.join(ROOT, 'apps/sso');
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8');

const PG_IMAGE = 'docker.io/library/postgres:17.12-alpine3.25@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325';
const LOGTO_IMAGE = read('apps/sso/deploy/image.txt').split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
const IMAGES = {
  platform: process.env.PLATFORM_IMAGE || 'ppi-platform:ci',
  qr: process.env.QR_IMAGE || 'ppi-qr:ci',
  it: process.env.IT_IMAGE || 'ppi-it:ci',
};

const DOMAIN = 'ppi.test';
const PORTS = { sso: 18480, platform: 18490, qr: 18491, it: 18492 };
const hostOf = (name) => `${name}.${DOMAIN}:${PORTS[name]}`;
const SSO = `http://${hostOf('sso')}`;
const PLATFORM = `http://${hostOf('platform')}`;
const QR = `http://${hostOf('qr')}`;
const IT = `http://${hostOf('it')}`;
// The apps' production addresses in logto.yaml, as the test addresses.
const ORIGINS = {
  'https://platform.ppiirlandia.com': PLATFORM,
  'https://qr.ppiirlandia.com': QR,
  'https://it.ppiirlandia.com': IT,
};
const NET = 'ppisignin-net';
const DB = 'ppisignin-db';
const DB_HOST = `db.${DOMAIN}`; // the IT panel allows sslmode=disable only on *.test
const NAMES = { sso: 'ppisignin-sso', platform: 'ppisignin-platform', qr: 'ppisignin-qr', it: 'ppisignin-it' };
const MGMT_RESOURCE = 'https://default.logto.app/api';
const READY = '"event":"ready"';
const START_MS = 300_000;

/** Made-up values only; none is ever printed. */
const S = {
  pgPassword: randomBytes(16).toString('hex'),
  dbPassword: randomBytes(16).toString('hex'),
  panelDbPassword: randomBytes(16).toString('hex'),
  m2mId: `ppitestm2m${randomBytes(4).toString('hex')}`,
  m2mSecret: randomBytes(24).toString('hex'),
  panelM2mId: `ppitestit${randomBytes(4).toString('hex')}`,
  panelM2mSecret: randomBytes(24).toString('hex'),
  mgmtToken: '',
  appsResource: '',
  itResource: '',
  resourceIds: {},
  scopes: {}, // name -> ID
  roles: {}, // name -> ID
  apps: {}, // logto.yaml name -> ID
  completeData: null, // customData that leaves nothing to ask
  users: {}, // key -> {id, username, password, secret?, lastStep?}
  browser: null,
};

// ---------------------------------------------------------------- helpers --

function run(cmd, args, { input, env, check = true, timeout = 600_000 } = {}) {
  const res = spawnSync(cmd, args, {
    input, env: env ? { ...process.env, ...env } : process.env, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024,
  });
  if (res.error) throw new Error(`${cmd} ${args[0] ?? ''}: ${res.error.message}`);
  if (check && res.status !== 0) {
    // Command name and stderr tail only: arguments may hold (made-up) secrets.
    throw new Error(`\`${cmd} ${args[0] ?? ''}\` failed (${res.status}): ${(res.stderr || '').slice(-2000)}`);
  }
  return res;
}

const docker = (args, options) => run('docker', args, options);

function yamlLoad(text) {
  try {
    return JSON.parse(run('yq', ['-o=json', '.'], { input: text }).stdout);
  } catch (error) {
    if (!String(error.message).includes('ENOENT')) throw error;
    const script = 'import json, sys, yaml; print(json.dumps(yaml.safe_load(sys.stdin)))';
    return JSON.parse(run('python3', ['-c', script], { input: text }).stdout);
  }
}

function settings(text) {
  const data = yamlLoad(text);
  assert.ok(Object.values(data).every((v) => typeof v === 'string'), 'every setting must be a string');
  return data;
}

/** One HTTP request from the test to a container, with its *.ppi.test name. */
function request(name, pathName, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: PORTS[name],
      path: pathName,
      method,
      headers: { Host: hostOf(name), ...headers, ...(body !== undefined ? { 'Content-Length': Buffer.byteLength(body) } : {}) },
      timeout: 60_000,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error(`${method} ${pathName}: no answer`)));
    req.on('error', reject);
    req.end(body);
  });
}

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
};

async function token(data, basic) {
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (basic) headers.Authorization = `Basic ${Buffer.from(`${basic[0]}:${basic[1]}`).toString('base64')}`;
  return request('sso', '/oidc/token', { method: 'POST', headers, body: new URLSearchParams(data).toString() });
}

async function mgmt(method, pathName, payload) {
  const headers = { Authorization: `Bearer ${S.mgmtToken}` };
  let body;
  if (payload !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(payload);
  }
  const res = await request('sso', `/api${pathName}`, { method, headers, body });
  if (![200, 201, 204].includes(res.status)) throw new Error(`${method} /api${pathName}: ${res.status} ${res.text.slice(0, 400)}`);
  return res.text ? JSON.parse(res.text) : null;
}

function logs(name) {
  const res = docker(['logs', name], { check: false });
  return `${res.stdout}${res.stderr}`;
}

async function waitForLog(name, marker) {
  const started = Date.now();
  while (Date.now() - started < START_MS) {
    if (logs(name).includes(marker)) return (Date.now() - started) / 1000;
    if (docker(['inspect', '-f', '{{.State.Running}}', name], { check: false }).stdout.trim() !== 'true') {
      throw new Error(`${name} stopped while starting:\n${logs(name).slice(-3000)}`);
    }
    await sleep(2000);
  }
  throw new Error(`${name} not ready after ${START_MS / 1000}s:\n${logs(name).slice(-3000)}`);
}

/** Starts a container on its *.ppi.test name and the same port inside and
 * outside docker. Settings go through the environment, never the command
 * line. */
function startContainer(name, image, env, port, alias, { extra = [], command = [] } = {}) {
  const args = ['run', '-d', '--name', name, '--network', NET, '--network-alias', alias, '-p', `127.0.0.1:${port}:${port}`];
  for (const key of Object.keys(env)) args.push('-e', key);
  docker([...args, ...extra, image, ...command], { env });
}

/** SQL in the database container (as role logto unless `user`). */
function psql(sql, variables = {}, user = 'logto') {
  const args = ['exec', '-i', DB, 'psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-U', user, '-d', 'logto'];
  for (const [key, value] of Object.entries(variables)) args.push('-v', `${key}=${value}`);
  args.push('-f', '-');
  return docker(args, { input: sql }).stdout;
}

function cleanup() {
  for (const name of [...Object.values(NAMES), DB]) docker(['rm', '-f', '-v', name], { check: false });
  docker(['network', 'rm', NET], { check: false });
}

// RFC 6238, as an authenticator app computes it.
function base32(text) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const out = [];
  for (const char of text.toUpperCase().replace(/=+$/, '')) {
    const index = alphabet.indexOf(char);
    if (index < 0) throw new Error('not base32');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
      value &= (1 << bits) - 1;
    }
  }
  return Buffer.from(out);
}

function totp(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', base32(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** A code from a time step not used before: Logto refuses a step it has
 * already seen for the account (replay protection). */
async function nextCode(user) {
  for (;;) {
    const step = Math.floor(Date.now() / 30_000);
    if (step > (user.lastStep ?? -1)) {
      user.lastStep = step;
      return totp(user.secret, step);
    }
    await sleep(30_000 - (Date.now() % 30_000) + 500);
  }
}

// ------------------------------------------------------- browser helpers --

const js = JSON.stringify;
const at = (origin, pathPrefix) => `location.origin === ${js(origin)} && location.pathname.startsWith(${js(pathPrefix)})`;
const onLogtoSignIn = at(SSO, '/sign-in');
const visible = (id) => `(document.getElementById(${js(id)}) && !document.getElementById(${js(id)}).hidden)`;
const shows = (id, text) => `(${visible(id)} && document.getElementById(${js(id)}).innerText.includes(${js(text)}))`;
const PLATFORM_APPS = `${at(PLATFORM, '/')} && location.pathname === '/' && document.querySelectorAll('#apps a').length > 0`;
const QR_STATE = `${at(QR, '/')} && (${visible('app')} ? 'app' : ${shows('gate', QR_MESSAGES.denied)} ? 'denied'`
  + ` : ${shows('gate', QR_MESSAGES.sessionEnded)} ? 'sessionEnded' : false)`;
const IT_STATE = `${at(IT, '/')} && (${visible('panel')} ? 'panel' : ${shows('gate', IT_MESSAGES.denied)} ? 'denied' : false)`;
/** The IT panel, or a Logto page it stopped on (for a sign-in expected to be
 * silent). */
const IT_STATE_OR_LOGTO = `(${IT_STATE}) || (location.origin === ${js(SSO)} && document.readyState === 'complete' && 'logto:' + location.pathname)`;

/** fetch() in the page (Logto's pages: same origin, its cookies). */
async function pageFetch(tab, method, pathName, body) {
  const init = body === undefined
    ? `{ method: ${js(method)}, credentials: 'same-origin' }`
    : `{ method: ${js(method)}, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: ${js(js(body))} }`;
  return tab.eval(`fetch(${js(pathName)}, ${init}).then(async (r) => ({ status: r.status, text: await r.text() }))`);
}

async function expectFetch(tab, method, pathName, body, status) {
  const res = await pageFetch(tab, method, pathName, body);
  if (res.status !== status) throw new Error(`${method} ${pathName}: ${res.status} ${res.text.slice(0, 300)}`);
  return parse(res.text);
}

/** Finishes Logto's sign-in in the tab after the person is identified: the
 * authenticator code when Logto asks for it, then on to the app. */
async function submit(tab, user, steps) {
  for (let i = 0; i < 6; i++) {
    const res = await pageFetch(tab, 'POST', '/api/experience/submit');
    const body = parse(res.text);
    if (res.status === 200) {
      await tab.eval(`setTimeout(() => location.assign(${js(body.redirectTo)}), 0), true`);
      return steps;
    }
    if (res.status === 403 && body.code === 'session.mfa.require_mfa_verification' && user.secret) {
      await expectFetch(tab, 'POST', '/api/experience/verification/totp/verify', { code: await nextCode(user) }, 200);
      steps.push('totp');
    } else if (res.status === 422 && body.code === 'session.mfa.suggest_additional_mfa') {
      await expectFetch(tab, 'POST', '/api/experience/profile/mfa/mfa-suggestion-skipped', undefined, 204);
      steps.push('skip_suggestion');
    } else if (res.status === 422 && body.code === 'user.missing_mfa' && body.data?.skippable) {
      await expectFetch(tab, 'POST', '/api/experience/profile/mfa/mfa-skipped', undefined, 204);
      steps.push('skip');
    } else {
      throw new Error(`Logto refused the sign-in: ${res.status} ${body.code ?? ''}`);
    }
  }
  throw new Error(`the sign-in did not finish: ${steps.join(', ')}`);
}

/** The person types their username and password on Logto's sign-in page
 * (through Logto's Experience API, as its page does). */
async function signInOnLogto(tab, key) {
  const user = S.users[key];
  await tab.waitFor(`${onLogtoSignIn} && document.readyState === 'complete'`, 'Logto sign-in page');
  await expectFetch(tab, 'PUT', '/api/experience', { interactionEvent: 'SignIn' }, 204);
  const { verificationId } = await expectFetch(tab, 'POST', '/api/experience/verification/password', {
    identifier: { type: 'username', value: user.username }, password: user.password,
  }, 200);
  await expectFetch(tab, 'POST', '/api/experience/identification', { verificationId }, 204);
  return submit(tab, user, ['password']);
}

/** Logto pages other than the sign-in form the tab showed. */
const otherLogtoPages = (tab) => tab.logtoPages(SSO).filter((url) => !new URL(url).pathname.startsWith('/sign-in'));

/** Creates the QR app's permission (missing from the start, as before
 * sso-config created it) and gives it to the roles, as logto.yaml does. */
async function createQrPermission() {
  if (S.scopes['app:qr']) return;
  const scope = await mgmt('POST', `/resources/${S.resourceIds.apps}/scopes`, { name: 'app:qr', description: 'Test app:qr' });
  S.scopes['app:qr'] = scope.id;
  for (const role of ['student', 'it']) {
    await mgmt('POST', `/roles/${S.roles[role]}/scopes`, { scopeIds: [scope.id] });
  }
}

// ------------------------------------------------------------------ set-up --

async function setUp() {
  cleanup();
  docker(['network', 'create', NET]);

  // Database, as for Logto in production (role logto owns database logto).
  docker(['run', '-d', '--name', DB, '--network', NET, '--network-alias', DB_HOST, '-e', 'POSTGRES_PASSWORD', PG_IMAGE],
    { env: { POSTGRES_PASSWORD: S.pgPassword } });
  for (let round = 0; round < 2; round++) { // the image restarts postgres once after init
    for (let i = 0; i < 60; i++) {
      if (docker(['exec', DB, 'pg_isready', '-U', 'postgres'], { check: false }).status === 0) break;
      await sleep(1000);
    }
    await sleep(2000);
  }
  docker(['exec', '-i', DB, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-v', `pw=${S.dbPassword}`, '-f', '-'], {
    input: "create role logto login createrole password :'pw';\ncreate database logto owner logto;\n",
  });

  // Logto with the production settings and runtime (render_env.sh), on the
  // test address.
  const ssoEnv = settings(run('bash', [path.join(SSO_DIR, 'scripts/render_env.sh'), 'core']).stdout);
  Object.assign(ssoEnv, {
    ENDPOINT: SSO,
    ADMIN_ENDPOINT: `http://admin.${DOMAIN}:18489`,
    DB_URL: `postgresql://logto:${S.dbPassword}@${DB}:5432/logto`,
    PORT: String(PORTS.sso),
  });
  startContainer(NAMES.sso, LOGTO_IMAGE, ssoEnv, PORTS.sso, `sso.${DOMAIN}`, {
    extra: ['--memory', '1g', '--entrypoint', 'sh'],
    command: ['-c', 'exec node -e "$PPI_RUN_JS"'],
  });
  const ssoSeconds = await waitForLog(NAMES.sso, `ppi-run: core ready on port ${PORTS.sso}`);

  // Management API access: one machine app for this test, one for the IT
  // panel (its IT_PANEL_SECRET), as test_it.py makes them.
  const m2m = "insert into applications (tenant_id, id, name, secret, type, oidc_client_metadata) values "
    + "('default', :'id', :'name', :'secret', 'MachineToMachine', '{\"redirectUris\":[],\"postLogoutRedirectUris\":[]}');\n"
    + "insert into application_secrets (tenant_id, application_id, name, value) values ('default', :'id', 'test', :'secret');\n"
    + "insert into applications_roles (tenant_id, id, application_id, role_id) "
    + "select 'default', 'r' || :'id', :'id', id from roles where tenant_id = 'default' "
    + "and name = 'Logto Management API access' and type = 'MachineToMachine';\n";
  psql(m2m, { id: S.m2mId, secret: S.m2mSecret, name: 'Test only M2M' }, 'postgres');
  psql(m2m, { id: S.panelM2mId, secret: S.panelM2mSecret, name: 'PPI IT panel (test)' }, 'postgres');
  const granted = await token({ grant_type: 'client_credentials', resource: MGMT_RESOURCE, scope: 'all' }, [S.m2mId, S.m2mSecret]);
  assert.equal(granted.status, 200, 'management API token');
  S.mgmtToken = JSON.parse(granted.text).access_token;

  // Resources and roles as in logto.yaml, except that app:qr does not exist
  // yet (test A creates it, as sso-config did on 23 Dec) and the role student
  // also shows 2FAuth, so the dashboard has a tile from the start.
  const config = yamlLoad(read('apps/sso/config/logto.yaml'));
  const platformSettings = settings(read('apps/platform/deploy/env.yaml'));
  const itSettings = settings(read('apps/it/deploy/env.yaml'));
  S.appsResource = platformSettings.APPS_RESOURCE;
  S.itResource = itSettings.IT_API_RESOURCE;
  for (const [key, indicator, names] of [['apps', S.appsResource, ['app:2fauth', 'app:it']], ['it', S.itResource, ['it:panel']]]) {
    const want = config.resources.find((r) => r.indicator === indicator);
    const resource = await mgmt('POST', '/resources', { name: want.name, indicator, accessTokenTtl: want.accessTokenTtl });
    S.resourceIds[key] = resource.id;
    for (const name of names) {
      S.scopes[name] = (await mgmt('POST', `/resources/${resource.id}/scopes`, { name, description: `Test ${name}` })).id;
    }
  }
  for (const [name, scopeNames] of [['student', ['app:2fauth']], ['it', ['app:it', 'it:panel']]]) {
    S.roles[name] = (await mgmt('POST', '/roles', {
      name, description: `Fake ${name} role`, type: 'User', scopeIds: scopeNames.map((n) => S.scopes[n]),
    })).id;
  }

  // The four apps from logto.yaml, on the test addresses, with their
  // refresh-token setting from logto.yaml.
  const testUrl = (url) => {
    const { origin } = new URL(url);
    assert.ok(ORIGINS[origin], `no test address for ${origin}`);
    return url.replace(origin, ORIGINS[origin]);
  };
  for (const name of ['PPI Platform', 'PPI Akun', 'PPI IT', 'PPI QR']) {
    const want = config.applications.find((a) => a.name === name);
    assert.equal(want.type, 'SPA', name);
    assert.equal(want.alwaysIssueRefreshToken, true, `${name}: alwaysIssueRefreshToken in logto.yaml`);
    const app = await mgmt('POST', '/applications', {
      name,
      type: 'SPA',
      oidcClientMetadata: { redirectUris: want.redirectUris.map(testUrl), postLogoutRedirectUris: want.postLogoutRedirectUris.map(testUrl) },
      customClientMetadata: { alwaysIssueRefreshToken: want.alwaysIssueRefreshToken },
    });
    S.apps[name] = app.id;
  }

  // Authenticator app as a sign-in factor (as test_it.py), and the Account
  // API as logto.yaml turns it on.
  await mgmt('PATCH', '/sign-in-exp', { mfa: { factors: ['Totp'], policy: 'NoPrompt' } });
  const current = await mgmt('GET', '/account-center');
  const fields = Object.fromEntries(Object.keys(current.fields ?? {}).map((k) => [k, 'Off']));
  await mgmt('PATCH', '/account-center', { enabled: true, fields: { ...fields, ...config.accountCenter.fields } });

  // The IT panel's tables and database role, as the admin session does it
  // (shortlink.sql and tree.sql before it-panel.sql: the panel gets its
  // rights on the short links and the tree pages only when their tables
  // exist, apps/sso/sql/it-panel.sql).
  for (const name of ['ppi-members.sql', 'shortlink.sql', 'tree.sql', 'it-panel.sql']) psql(read(`apps/sso/sql/${name}`));
  psql("alter role ppi_it_panel password :'pw';\n", { pw: S.panelDbPassword });

  // Made-up people who have read the current notice and answered everything, so
  // the account pages send them straight back to the dashboard.
  const customData = applyChanges({}, {
    acknowledge: true,
    choices: { phone: { given: false }, county: { given: false } },
    study: { university: 'Fake University Dublin', studyLevel: 'master', programmeName: 'Computer Science', expectedGraduation: '2027-09', programmeLength: '1_year_or_more' },
  }, '2026-12-20T10:00:00.000Z');
  const ask = whatToAsk(customData);
  assert.ok(!ask.acknowledge && !ask.programme && !ask.programmeName && ask.items.length === 0, 'the made-up answers leave nothing to ask');
  S.completeData = customData;
  for (const [key, name, roles, authenticator] of [
    ['studentA', 'Fake Mahasiswa A', ['student'], false],
    ['studentB', 'Fake Mahasiswa B', ['student'], false],
    ['studentD', 'Fake Mahasiswa D', ['student'], false],
    ['it', 'Fake Tim IT', ['it', 'student'], true],
  ]) {
    const user = { username: `fake_${key}_${randomBytes(3).toString('hex')}`, password: randomBytes(18).toString('base64url') };
    user.id = (await mgmt('POST', '/users', { username: user.username, password: user.password, name })).id;
    await mgmt('POST', `/users/${user.id}/roles`, { roleIds: roles.map((r) => S.roles[r]) });
    await mgmt('PATCH', `/users/${user.id}/custom-data`, { customData });
    if (authenticator) user.secret = (await mgmt('POST', `/users/${user.id}/mfa-verifications`, { type: 'Totp' })).secret;
    S.users[key] = user;
  }

  // The three apps, with their deploy settings on the test addresses.
  const appEnv = {
    platform: {
      ...platformSettings, LOGTO_ENDPOINT: SSO, PUBLIC_URL: PLATFORM,
      LOGTO_APP_ID: S.apps['PPI Platform'], ACCOUNT_APP_ID: S.apps['PPI Akun'],
    },
    qr: {
      ...settings(read('apps/qr/deploy/env.yaml')), LOGTO_ENDPOINT: SSO, PUBLIC_URL: QR, PLATFORM_URL: PLATFORM,
      QR_APP_ID: S.apps['PPI QR'],
    },
    it: {
      ...itSettings, LOGTO_ENDPOINT: SSO, PUBLIC_URL: IT, PLATFORM_URL: PLATFORM, LOGTO_APP_ID: S.apps['PPI IT'],
      IT_PANEL_SECRET: JSON.stringify({
        logtoAppId: S.panelM2mId,
        logtoAppSecret: S.panelM2mSecret,
        databaseUrl: `postgresql://ppi_it_panel:${S.panelDbPassword}@${DB_HOST}:5432/logto?sslmode=disable`,
      }),
    },
  };
  for (const name of ['platform', 'qr', 'it']) {
    startContainer(NAMES[name], IMAGES[name], { ...appEnv[name], PORT: String(PORTS[name]) }, PORTS[name], `${name}.${DOMAIN}`);
  }
  for (const name of ['platform', 'qr', 'it']) {
    await waitForLog(NAMES[name], READY);
    const res = await request(name, '/config.json');
    assert.equal(res.status, 200, `${name} /config.json`);
  }

  S.browser = await Browser.start({ domain: DOMAIN, origins: [SSO, PLATFORM, QR, IT] });
  return ssoSeconds;
}

before(async () => {
  const seconds = await setUp();
  process.stdout.write(`# Logto started in ${Math.round(seconds)}s\n`);
}, { timeout: 30 * 60_000 });

after(async () => {
  await S.browser?.close();
  if (process.env.KEEP_CONTAINERS !== '1') cleanup();
});

// ------------------------------------------------------------------- tests --

test('A: the dashboard opened directly; a permission missing from the grant comes with one consent sign-in', { timeout: 10 * 60_000 }, async (t) => {
  const person = await S.browser.person();
  try {
    // No session: straight to Logto, no button. Then the account pages
    // check the notice and send the member back, without a Logto page.
    const platform = await person.open(`${PLATFORM}/`);
    await signInOnLogto(platform, 'studentA');
    await platform.waitFor(PLATFORM_APPS, 'dashboard with apps');
    assert.deepEqual(otherLogtoPages(platform), [], 'only the sign-in form, no other Logto page');
    assert.equal(platform.signInRequests(SSO), 2, 'the dashboard and the account pages each asked Logto once');

    // The QR app before app:qr exists: signs in without a Logto page, gets a
    // token without the permission, tries once more with prompt consent,
    // then says the app is not available. No loop.
    const first = await person.open(`${QR}/`);
    assert.equal(await first.waitFor(QR_STATE, 'QR app answer'), 'denied');
    assert.deepEqual(first.logtoPages(SSO), [], 'no Logto page');
    assert.equal(first.signInRequests(SSO), 2, 'one sign-in, then one with prompt consent');
    await first.close();

    // sso-config creates app:qr (23 Dec). The QR app's grant does not have
    // it: the case from the request. One sign-in with prompt consent adds it.
    await createQrPermission();
    const second = await person.open(`${QR}/`);
    const state = await second.waitFor(QR_STATE, 'QR app answer');
    t.diagnostic(`QR after app:qr was created: ${state}, sign-in requests: ${second.signInRequests(SSO)}`);
    assert.equal(state, 'app', 'STOP: the sign-in with prompt consent did not add app:qr (Logto 1.47 keeps the grant without it)');
    assert.deepEqual(second.logtoPages(SSO), [], 'no Logto page');
    assert.ok(second.signInRequests(SSO) <= 1, 'at most the one consent sign-in');
  } finally {
    await person.close();
  }
});

test('B: a direct link without a session goes to Logto and back to that page', { timeout: 10 * 60_000 }, async () => {
  await createQrPermission();

  const qrPerson = await S.browser.person();
  try {
    const tab = await qrPerson.open(`${QR}/?from=direct`);
    await signInOnLogto(tab, 'studentB');
    assert.equal(await tab.waitFor(QR_STATE, 'QR app'), 'app');
    assert.equal(await tab.eval('location.href'), `${QR}/?from=direct`, 'back on the page that was opened');
    assert.equal(tab.signInRequests(SSO), 1);
  } finally {
    await qrPerson.close();
  }

  const akunPerson = await S.browser.person();
  try {
    const tab = await akunPerson.open(`${PLATFORM}/akun/pengaturan`);
    await signInOnLogto(tab, 'studentB');
    await tab.waitFor(`${at(PLATFORM, '/akun/pengaturan')} && ${visible('pengaturan')}`, 'account settings');
    assert.equal(tab.signInRequests(SSO), 1);
  } finally {
    await akunPerson.close();
  }

  const itPerson = await S.browser.person();
  try {
    const tab = await itPerson.open(`${IT}/`);
    const steps = await signInOnLogto(tab, 'it');
    assert.ok(steps.includes('totp'), 'the IT panel signs in with the authenticator app');
    assert.equal(await tab.waitFor(IT_STATE, 'IT panel'), 'panel');
    assert.equal(tab.signInRequests(SSO), 1);
  } finally {
    await itPerson.close();
  }
});

test('C: one sign-in opens the other apps; signing out of the dashboard ends them all', { timeout: 15 * 60_000 }, async (t) => {
  await createQrPermission();
  const person = await S.browser.person();
  try {
    const platform = await person.open(`${PLATFORM}/`);
    const steps = await signInOnLogto(platform, 'it');
    assert.ok(steps.includes('totp'));
    await platform.waitFor(PLATFORM_APPS, 'dashboard with apps');

    // Silent: Logto sends the member straight back.
    const qr = await person.open(`${QR}/`);
    assert.equal(await qr.waitFor(QR_STATE, 'QR app'), 'app');
    const qrReady = Date.now();
    assert.deepEqual(qr.logtoPages(SSO), [], 'QR: no Logto page');
    assert.equal(qr.signInRequests(SSO), 1, 'QR: one silent sign-in');

    const it = await person.open(`${IT}/`);
    let state = await it.waitFor(IT_STATE_OR_LOGTO, 'IT panel');
    if (state.startsWith('logto:')) {
      // Logto asked for the authenticator code again (acr_values).
      t.diagnostic(`IT panel: Logto showed ${state.slice(6)} after the dashboard sign-in`);
      assert.notEqual(state, 'logto:/sign-in', 'IT panel: Logto asked for the password again');
      await submit(it, S.users.it, []);
      state = await it.waitFor(IT_STATE, 'IT panel');
    }
    assert.equal(state, 'panel');

    // The QR app's refresh token, to show Logto refuses it after sign-out.
    const refreshToken = await qr.eval(`localStorage.getItem(${js(`logto:${S.apps['PPI QR']}:refreshToken`)})`);
    assert.ok(typeof refreshToken === 'string' && refreshToken.length > 10, 'the QR app has a refresh token without offline_access');

    // A tab coming back into view checks the session at most once a minute.
    await sleep(Math.max(0, qrReady + 61_000 - Date.now()));

    await platform.front();
    await platform.eval("document.getElementById('sign-out').click(), true");
    await platform.waitFor(onLogtoSignIn, 'dashboard after sign-out: Logto sign-in');

    const refreshed = await token({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: S.apps['PPI QR'], resource: S.appsResource });
    assert.equal(refreshed.status, 400, 'Logto refuses the QR app\'s refresh token after the dashboard sign-out');
    assert.equal(parse(refreshed.text).error, 'invalid_grant');

    // The open QR tab, back in view: sees the session ended, goes to Logto.
    await qr.front();
    if (await qr.eval('document.visibilityState') !== 'visible') {
      t.diagnostic('headless Chrome reports the tab hidden: the test sets it visible');
      await qr.eval("Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }), true");
    }
    await qr.eval("document.dispatchEvent(new Event('visibilitychange')), true");
    await qr.waitFor(onLogtoSignIn, 'QR tab after sign-out: Logto sign-in');

    // A new IT tab: its tokens no longer work; to Logto.
    const it2 = await person.open(`${IT}/`);
    await it2.waitFor(onLogtoSignIn, 'IT panel after sign-out: Logto sign-in');
  } finally {
    await person.close();
  }
});

test('D: without a refresh token the app goes to Logto once, then shows its button', { timeout: 10 * 60_000 }, async () => {
  await createQrPermission();
  const id = S.apps['PPI QR'];
  const { customClientMetadata } = await mgmt('GET', `/applications/${id}`);
  await mgmt('PATCH', `/applications/${id}`, { customClientMetadata: { ...customClientMetadata, alwaysIssueRefreshToken: false } });
  const person = await S.browser.person();
  try {
    const tab = await person.open(`${QR}/`);
    await signInOnLogto(tab, 'studentD');
    assert.equal(await tab.waitFor(QR_STATE, 'QR app answer'), 'sessionEnded');
    assert.ok(await tab.eval("!!document.querySelector('#gate button')"), 'the sign-in button');
    await sleep(3000);
    assert.equal(tab.signInRequests(SSO), 1, 'no second trip to Logto');
  } finally {
    await person.close();
    await mgmt('PATCH', `/applications/${id}`, { customClientMetadata: { ...customClientMetadata, alwaysIssueRefreshToken: true } });
  }
});

// ------------------------------------------------------------------ design --

const WIDTHS = [360, 768, 1280];
const THEMES = ['light', 'dark'];
// Tokens from assets/ui/ppi.css (design guideline 9.1), as Chrome reports them.
const BG = { light: 'rgb(255, 239, 224)', dark: 'rgb(31, 29, 21)' };
const FOCUS = { light: 'rgb(52, 74, 0)', dark: 'rgb(229, 193, 96)' };
const THEME_LABEL = { light: 'Mode gelap', dark: 'Mode terang' }; // names the theme the button switches to

/** What the checklist (guideline section 10) can measure in the page. */
const MEASURE = `(async () => {
  await document.fonts.ready;
  const html = document.documentElement;
  const logo = document.querySelector('.site-header img');
  const label = document.querySelector('[data-theme-toggle] .theme-label');
  return {
    theme: html.dataset.theme,
    bg: getComputedStyle(document.body).backgroundColor,
    sideways: html.scrollWidth - window.innerWidth,
    logo: logo && { src: new URL(logo.src).pathname, alt: logo.alt, height: logo.getBoundingClientRect().height, loaded: logo.complete && logo.naturalWidth > 0 },
    toggle: label && label.textContent.trim(),
    fonts: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/["']/g, '') + ' ' + f.weight),
  };
})()`;

/** The first element the Tab key reaches, and how its focus shows. */
const FOCUSED = `(() => {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const style = getComputedStyle(el);
  return { tag: el.tagName, id: el.id, style: style.outlineStyle, width: parseFloat(style.outlineWidth), color: style.outlineColor, visible: el.matches(':focus-visible'), pageFocus: document.hasFocus() };
})()`;

/** Starts the Tab key from the top of the page: focus the body for a moment
 * (Chrome then starts the next Tab there), then let it go again. */
const FROM_TOP = `(() => {
  const b = document.body;
  b.setAttribute('tabindex', '-1');
  b.focus({ preventScroll: true });
  b.blur();
  b.removeAttribute('tabindex');
  window.scrollTo(0, 0);
  return true;
})()`;

/** Each width and theme: screenshot, then the measurable checks. */
async function checkScreen(t, tab, name, dir) {
  await tab.front();
  // Several tabs are open at once; only one has the window's focus, and a
  // page without it shows no focus ring. Each page under test acts focused.
  await tab.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  // The cookie bar (sticky at the bottom) is shown on the dashboard shots
  // only; elsewhere the member has already closed it, as after a first visit.
  if (name !== 'dashboard') await tab.eval(`${visible('infobar')} && document.getElementById('infobar-ok').click(), true`);
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      const where = `${name} ${width}px ${theme}`;
      await tab.view(width, theme);
      await sleep(400);
      await tab.eval(FROM_TOP);
      await tab.screenshot(path.join(dir, `${name}-${width}-${theme}.png`));
      const m = await tab.eval(MEASURE);
      assert.equal(m.theme, theme, `${where}: follows the device setting`);
      assert.equal(m.bg, BG[theme], `${where}: page background token`);
      assert.ok(m.sideways <= 0, `${where}: ${m.sideways}px sideways scrolling`);
      assert.ok(m.logo, `${where}: the official logo in the header`);
      assert.equal(m.logo.src, '/brand/ppi-logo-main.svg', where);
      assert.equal(m.logo.alt, 'PPI Irlandia', where);
      assert.ok(m.logo.loaded, `${where}: the logo loads (CSP, route)`);
      assert.ok(m.logo.height >= 40, `${where}: logo ${m.logo.height}px high, at least 40`);
      assert.equal(m.toggle, THEME_LABEL[theme], `${where}: theme button label`);
      for (const font of ['Inter 400', 'DM Sans 700']) {
        assert.ok(m.fonts.includes(font), `${where}: ${font} loaded from /ui/fonts (loaded: ${m.fonts.join(', ')})`);
      }
      await tab.pressTab();
      const f = await tab.eval(FOCUSED);
      assert.ok(f, `${where}: the Tab key reaches the page`);
      assert.ok(f.visible && f.style !== 'none' && f.width >= 2, `${where}: visible focus on ${f.tag}#${f.id} (${f.style} ${f.width}px, focus-visible ${f.visible}, page focused ${f.pageFocus})`);
      assert.equal(f.color, FOCUS[theme], `${where}: focus ring colour token`);
    }
  }
  t.diagnostic(`${name}: ${WIDTHS.length * THEMES.length} screenshots`);
}

test('E: design: dashboard and account pages at 360/768/1280 px in both themes; the theme button remembers the choice', { timeout: 20 * 60_000 }, async (t) => {
  await createQrPermission();
  const dir = process.env.SCREENSHOTS || mkdtempSync(path.join(tmpdir(), 'ppi-design-'));
  mkdirSync(dir, { recursive: true });

  // Two more made-up people: one with no role yet (dashboard message e1) and
  // one who has answered nothing (the B1 form on the account pages).
  const extra = {};
  for (const [key, name, customData] of [['norole', 'Fake Mahasiswa Baru', S.users.studentA && await mgmt('GET', `/users/${S.users.studentA.id}/custom-data`)], ['newbie', 'Fake Mahasiswa Kosong', {}]]) {
    const user = { username: `fake_${key}_${randomBytes(3).toString('hex')}`, password: randomBytes(18).toString('base64url') };
    user.id = (await mgmt('POST', '/users', { username: user.username, password: user.password, name })).id;
    await mgmt('PATCH', `/users/${user.id}/custom-data`, { customData });
    S.users[key] = user;
    extra[key] = user;
  }

  const screens = [
    ['dashboard', 'studentA', `${PLATFORM}/`, PLATFORM_APPS],
    ['dashboard-e1', 'norole', `${PLATFORM}/`, `${at(PLATFORM, '/')} && ${visible('e1')}`],
    ['akun-b1', 'newbie', `${PLATFORM}/akun/`, `${at(PLATFORM, '/akun/')} && ${visible('b1')}`],
    ['akun-pengaturan', 'studentA', `${PLATFORM}/akun/pengaturan`, `${at(PLATFORM, '/akun/pengaturan')} && ${visible('pengaturan')}`],
  ];
  const people = {};
  try {
    for (const [name, key, url, ready] of screens) {
      let person = people[key];
      if (!person) {
        person = await S.browser.person();
        people[key] = person;
        const tab = await person.open(url);
        await signInOnLogto(tab, key);
        await tab.waitFor(ready, name);
        await checkScreen(t, tab, name, dir);
        await tab.close();
        continue;
      }
      const tab = await person.open(url);
      await tab.waitFor(ready, name);
      await checkScreen(t, tab, name, dir);
      await tab.close();
    }

    // The B1 form sent incomplete. "Status Anda" comes first: a message and
    // the focus on the choice (radio buttons get no red border).
    const errors = await people.newbie.open(`${PLATFORM}/akun/`);
    await errors.waitFor(`${at(PLATFORM, '/akun/')} && ${visible('b1')}`, 'akun-b1');
    await errors.eval("document.getElementById('b1-form').requestSubmit(), true");
    await errors.waitFor("document.getElementById('b1-error').textContent === 'Pilih status Anda.'", 'B1 asks for the status');
    assert.equal(await errors.eval("document.activeElement.name"), 'status', 'the focus goes to the status choice');
    // Then a field error (message, icon, red border).
    await errors.eval(`document.querySelector('#b1-form input[name="status"][value="student"]').click(), true`);
    await errors.eval("document.getElementById('b1-form').requestSubmit(), true");
    await errors.waitFor("document.querySelector('#b1-form [aria-invalid=\"true\"]') !== null", 'B1 field error');
    await checkScreen(t, errors, 'akun-b1-error', dir);
    assert.equal(await errors.eval("document.querySelector('#b1-form [aria-invalid=\"true\"]') !== null"), true, 'the field stays marked');
    await errors.close();

    // The theme button: the device is light, the member picks dark; the
    // choice stays after a reload (localStorage "ppi:theme", this device only).
    const tab = await people.studentA.open(`${PLATFORM}/`);
    await tab.waitFor(PLATFORM_APPS, 'dashboard');
    await tab.view(1280, 'light');
    await sleep(300);
    assert.equal(await tab.eval('document.documentElement.dataset.theme'), 'light');
    await tab.eval("document.querySelector('[data-theme-toggle]').click(), true");
    assert.equal(await tab.eval('document.documentElement.dataset.theme'), 'dark', 'the button switches to dark');
    assert.equal(await tab.eval("localStorage.getItem('ppi:theme')"), 'dark', 'the choice is kept on the device');
    await tab.eval('location.reload(), true');
    await sleep(500);
    await tab.waitFor(PLATFORM_APPS, 'dashboard after reload');
    assert.equal(await tab.eval('document.documentElement.dataset.theme'), 'dark', 'the choice wins over the light device after a reload');
    assert.equal(await tab.eval("document.querySelector('[data-theme-toggle] .theme-label').textContent.trim()"), 'Mode terang');
    await tab.screenshot(path.join(dir, 'dashboard-chosen-dark-1280.png'));
    t.diagnostic(`screenshots: ${dir}`);
  } finally {
    for (const person of Object.values(people)) await person.close();
    for (const user of Object.values(extra)) await mgmt('DELETE', `/users/${user.id}`).catch(() => {});
  }
});

test('F: the sign-in page shows the theme the member chose in the app (signin.js sends `theme`)', { timeout: 10 * 60_000 }, async () => {
  // Logto's colours, dark mode and CSS from logto.yaml (as sso-config sets
  // them), so the sign-in page can show our dark theme.
  const config = yamlLoad(read('apps/sso/config/logto.yaml'));
  const before = await mgmt('GET', '/sign-in-exp');
  await mgmt('PATCH', '/sign-in-exp', { color: config.signInExperience.color, customCss: config.signInExperience.customCss });
  const person = await S.browser.person();
  try {
    // The member chose dark in the platform earlier (this device only);
    // the device itself is light (headless Chrome's default).
    const setup = await person.open(`${PLATFORM}/ui/theme.js`);
    await setup.waitFor(`${at(PLATFORM, '/ui/theme.js')} && document.readyState === 'complete'`, 'a platform page');
    await setup.eval("localStorage.setItem('ppi:theme', 'dark'), true");
    await setup.close();

    const tab = await person.open(`${PLATFORM}/`);
    await tab.waitFor(`${onLogtoSignIn} && document.readyState === 'complete'`, 'Logto sign-in page');
    assert.equal(await tab.eval("matchMedia('(prefers-color-scheme: dark)').matches"), false, 'the device is light');
    const auth = tab.requests.map((url) => new URL(url)).find((u) => u.origin === SSO && u.pathname === '/oidc/auth');
    assert.ok(auth, 'the platform went to Logto');
    assert.equal(auth.searchParams.get('theme'), 'dark', 'signin.js sends the chosen theme');
    await tab.waitFor("document.documentElement.dataset.theme === 'dark'", 'Logto in the dark theme');
    assert.equal(await tab.eval('getComputedStyle(document.body).backgroundColor'), BG.dark, 'our dark page colour');
    await tab.close();
  } finally {
    await person.close();
    await mgmt('PATCH', '/sign-in-exp', { color: before.color, customCss: before.customCss });
  }
});

test('G: design: the QR app and the IT panel at 360/768/1280 px in both themes', { timeout: 30 * 60_000 }, async (t) => {
  await createQrPermission();
  const dir = process.env.SCREENSHOTS || mkdtempSync(path.join(tmpdir(), 'ppi-design-'));
  mkdirSync(dir, { recursive: true });
  // A made-up person with no role: the QR app's "not available" message.
  const norole = { username: `fake_norole_${randomBytes(3).toString('hex')}`, password: randomBytes(18).toString('base64url') };
  norole.id = (await mgmt('POST', '/users', { username: norole.username, password: norole.password, name: 'Fake Tanpa Peran' })).id;
  S.users.noroleG = norole;
  const people = [];
  const person = async () => { const p = await S.browser.person(); people.push(p); return p; };
  try {
    // QR app: the form, a made QR code, a wrong link, and "not available".
    const qr = await (await person()).open(`${QR}/`);
    await signInOnLogto(qr, 'studentA');
    assert.equal(await qr.waitFor(QR_STATE, 'QR app'), 'app');
    await checkScreen(t, qr, 'qr-app', dir);
    await qr.view(1280, 'light');
    await qr.eval(`(() => { const l = document.getElementById('link'); l.value = 'https://contoh.ppiirlandia.com/acara'; l.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('make').requestSubmit(); return true; })()`);
    await qr.waitFor(`${visible('result')} && document.querySelectorAll('#history-list li').length > 0`, 'QR result');
    await checkScreen(t, qr, 'qr-result', dir);
    await qr.eval(`(() => { const l = document.getElementById('link'); l.value = 'ftp://x'; l.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('make').requestSubmit(); return true; })()`);
    await qr.waitFor(visible('link-error'), 'QR link error');
    await checkScreen(t, qr, 'qr-link-error', dir);

    const denied = await (await person()).open(`${QR}/`);
    await signInOnLogto(denied, 'noroleG');
    assert.equal(await denied.waitFor(QR_STATE, 'QR app answer'), 'denied');
    await checkScreen(t, denied, 'qr-denied', dir);

    // IT panel (authenticator sign-in): every tab.
    const it = await (await person()).open(`${IT}/`);
    await signInOnLogto(it, 'it');
    assert.equal(await it.waitFor(IT_STATE, 'IT panel'), 'panel');
    await it.waitFor(`document.querySelector('#tab-pending[aria-selected="true"]') !== null`, 'IT panel first tab');
    await checkScreen(t, it, 'it-panel-pending', dir);
    for (const key of ['members', 'corrections', 'links', 'treePages', 'treeNames', 'changes']) {
      await it.eval(`document.getElementById('tab-${key}').click(), true`);
      await it.waitFor(`document.querySelector('#tab-${key}[aria-selected="true"]') !== null && document.getElementById('tab-panel').getAttribute('aria-labelledby') === 'tab-${key}'`, `IT tab ${key}`);
      await sleep(500); // the tab's list loads
      await checkScreen(t, it, `it-panel-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, dir);
    }
    t.diagnostic(`screenshots: ${dir}`);
  } finally {
    for (const p of people) await p.close();
    await mgmt('DELETE', `/users/${norole.id}`).catch(() => {});
  }
});

// ------------------------------------------------------- a sleeping Logto --
// The SSO sleeps and starts on demand (a cold start takes about 48 s). Each
// tab plays a slow or failing Logto in front of the real one (Tab.slowSso).

const WAIT = QR_MESSAGES; // the same words in every app (apps/blast tests check it)
/** The status line with the logo loader: its words, its second line, and
 * whether the 8-bit logos show (null when hidden or not there). */
const loader = (selector) => `(() => {
  const el = document.querySelector(${js(selector)});
  if (!el || el.closest('[hidden]')) return null;
  const more = el.querySelector('.wait-more');
  return {
    text: el.firstChild ? el.firstChild.textContent : '',
    more: more ? more.textContent : '',
    logos: getComputedStyle(el, '::before').backgroundImage.includes('ppi-8bit'),
  };
})()`;
const LOADERS = { platform: '#status', qr: '#gate > p[role="status"]', it: '#gate > p[data-kind="loading"]' };
const says = (selector, field, text) => `(${loader(selector)} || {}).${field} === ${js(text)}`;
const LOGTO_PAGE = `${onLogtoSignIn} && document.readyState === 'complete'`;

test('H: a sleeping Logto: the loader from 2 s, a second line from 10 s, retries, and "Coba lagi" after 90 s', { timeout: 15 * 60_000 }, async (t) => {
  await createQrPermission();
  const people = [];
  const person = async () => { const p = await S.browser.person(); people.push(p); return p; };
  const slow = (rules) => ({ before: (tab) => tab.slowSso(SSO, rules) });
  try {
    await t.test('Logto answers in 5 s: automatic sign-in, the "Masuk" button and the account pages', async () => {
      for (const page of ['/', '/akun/']) {
        const started = Date.now();
        const tab = await (await person()).open(`${PLATFORM}${page}`, slow({ discovery: () => ({ ms: 5_000 }) }));
        await tab.waitFor(says(LOADERS.platform, 'text', WAIT.wakingUp), `${page}: the loader`, 6_000);
        assert.ok(Date.now() - started >= 1_500, `${page}: not before 2 s`);
        assert.deepEqual(await tab.eval(loader(LOADERS.platform)), { text: WAIT.wakingUp, more: '', logos: true }, page);
        await tab.waitFor(LOGTO_PAGE, `${page}: Logto sign-in page`, 30_000);
        assert.equal(tab.ssoHits.discovery, 1, `${page}: no retry needed`);
        if (page !== '/') continue;

        // Back in the dashboard within a minute: its button, no loop. A click
        // on "Masuk" with Logto still slow: the same loader.
        await tab.eval('history.back(), true');
        await tab.waitFor(`${at(PLATFORM, '/')} && ${visible('sign-in')}`, 'the sign-in button', 30_000);
        tab.ssoRules.discovery = () => ({ ms: 5_000 });
        const clicked = Date.now();
        await tab.eval("document.getElementById('sign-in').click(), true");
        await tab.waitFor(`${says(LOADERS.platform, 'text', WAIT.wakingUp)} && !${visible('sign-in')}`, 'the loader after "Masuk"', 6_000);
        assert.ok(Date.now() - clicked >= 1_500, 'not before 2 s');
        await tab.waitFor(LOGTO_PAGE, 'Logto sign-in page after "Masuk"', 30_000);
      }
    });

    await t.test('15 s in all: the signs stay after signIn() while Logto\'s page is slow to come', async () => {
      // Chrome holds tab.eval() while the tab is on its way to Logto, so the
      // page reports its loader itself (Tab.watch).
      const started = Date.now();
      const tab = await (await person()).open(`${PLATFORM}/`, {
        before: async (t) => {
          await t.watch(`location.origin === ${js(PLATFORM)} ? ${loader(LOADERS.platform)} : 'left'`);
          await t.slowSso(SSO, { discovery: () => ({ ms: 5_000 }), auth: () => ({ ms: 10_000 }) });
        },
      });
      await tab.seen((v) => v?.text === WAIT.wakingUp && v.logos, 'the loader', 6_000);
      let authHits;
      const long = await tab.seen((v) => {
        if (v?.more !== WAIT.wakingUpLong) return false;
        authHits ??= tab.ssoHits.auth;
        return true;
      }, 'the second line', 14_000);
      assert.ok(long.at - started >= 9_500, 'the second line not before 10 s');
      assert.equal(long.value.text, WAIT.wakingUp, 'with the first line');
      assert.equal(authHits, 1, 'signIn() was done: the browser was already on its way to Logto');
      await tab.waitFor(LOGTO_PAGE, 'Logto sign-in page', 30_000);
      const left = tab.watched.findIndex((e) => e.value === 'left');
      assert.ok(left > 0 && tab.watched[left - 1].value?.more === WAIT.wakingUpLong, 'both lines stayed until the page left');
      assert.ok(tab.watched[left].at - started >= 14_500, 'Logto\'s page came after 15 s');
    });

    await t.test('no answer, then 503, then Logto works: the QR app and its /callback page try again', async () => {
      const tab = await (await person()).open(`${QR}/`, slow({
        discovery: (n) => (n === 0 ? { answer: 'refused' } : n === 1 ? { answer: 'unavailable' } : {}),
        token: (n) => (n === 0 ? { ms: 3_000, answer: 'unavailable' } : {}),
      }));
      await tab.waitFor(says(LOADERS.qr, 'text', WAIT.wakingUp), 'the loader', 6_000);
      assert.equal((await tab.eval(loader(LOADERS.qr))).logos, true, 'the 8-bit logos');
      await signInOnLogto(tab, 'studentB');
      assert.equal(tab.ssoHits.discovery, 3, 'tried again after no answer and after 503');
      await tab.waitFor(`${at(QR, '/callback')} && ${says(LOADERS.qr, 'text', WAIT.wakingUp)}`, 'the loader on /callback', 15_000);
      assert.equal(await tab.waitFor(QR_STATE, 'QR app', 30_000), 'app');
      // Only the code exchanges: the app asks for more tokens later.
      assert.deepEqual(tab.ssoGrants.filter((g) => g !== 'refresh_token'), ['authorization_code', 'authorization_code'], 'the code was exchanged again after the 503');
    });

    await t.test('never ready: "tidak tersedia" with "Coba lagi" after 90 s, then the IT panel signs in', async () => {
      const started = Date.now();
      const tab = await (await person()).open(`${IT}/`, slow({ discovery: () => ({ answer: 'unavailable' }) }));
      await tab.waitFor(says(LOADERS.it, 'text', IT_MESSAGES.wakingUp), 'the loader', 6_000);
      await tab.waitFor(says(LOADERS.it, 'more', IT_MESSAGES.wakingUpLong), 'the second line', 14_000);
      const retry = `[...document.querySelectorAll('#gate button')].find((b) => b.textContent === ${js(IT_MESSAGES.tryAgain)})`;
      await tab.waitFor(`${shows('gate', IT_MESSAGES.unavailable)} && !!${retry}`, '"tidak tersedia" with "Coba lagi"', 100_000);
      const waited = Date.now() - started;
      assert.ok(waited >= 85_000, `gave up after ${waited} ms, not before 90 s`);
      assert.ok(tab.ssoHits.discovery >= 20, `tried every 3 s (${tab.ssoHits.discovery} tries)`);
      assert.equal(await tab.eval("document.querySelector('#gate [role=\"alert\"]') !== null"), true, 'an alert for screen readers');
      tab.ssoRules.discovery = () => ({});
      await tab.eval(`${retry}.click(), true`);
      await tab.waitFor(LOGTO_PAGE, 'Logto sign-in page after "Coba lagi"', 30_000);
    });
  } finally {
    for (const p of people) await p.close();
  }
});

test('I: two accounts in one browser: both pages end as the same account, never back and forth', { timeout: 15 * 60_000, concurrency: 2 }, async (t) => {
  await createQrPermission();
  const made = [];
  const gone = new Set();
  const deleteUser = async (user) => {
    await mgmt('DELETE', `/users/${user.id}`);
    gone.add(user.id);
  };
  try {
    await twoAccounts(t, {
      sso: SSO,
      platform: PLATFORM,
      appIds: { platform: S.apps['PPI Platform'], account: S.apps['PPI Akun'] },
      newPerson: () => S.browser.person(),
      signIn: (tab, user) => signInOnLogto(tab, user.key),
      // A member who answered everything has a role; a new one has none yet.
      addUser: async ({ complete }) => {
        const key = `two${made.length}`;
        const user = { key, username: `fake_${key}_${randomBytes(3).toString('hex')}`, password: randomBytes(18).toString('base64url') };
        S.users[key] = user;
        made.push(user);
        user.id = (await mgmt('POST', '/users', { username: user.username, password: user.password, name: 'Fake Mahasiswa Dua Akun' })).id;
        if (complete) {
          await mgmt('POST', `/users/${user.id}/roles`, { roleIds: [S.roles.student] });
          await mgmt('PATCH', `/users/${user.id}/custom-data`, { customData: S.completeData });
        }
        return user;
      },
      deleteUser,
    });
  } finally {
    for (const user of made) if (user.id && !gone.has(user.id)) await deleteUser(user);
  }
  await t.test('the platform server logged none of these accounts', () => {
    const log = logs(NAMES.platform);
    assert.ok(log.includes(READY), 'the log was read');
    assert.ok(made.length >= 10, 'accounts were made');
    assert.equal(made.some((user) => log.includes(user.id) || log.includes(user.username)), false, 'no account ID or username in the log');
  });
});
