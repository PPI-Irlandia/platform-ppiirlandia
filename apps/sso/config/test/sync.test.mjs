// Unit tests for sync.mjs against an in-memory fake Logto (made-up data).
// Run: npm test (in apps/sso/config).
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ACCOUNT_FIELDS, ConfigError, FONT_FILES, IT_ONLY_PERMISSIONS, IT_PANEL_API, IT_ROLE, DEFAULT_FILE, LogtoApi, checkEndpoint, loadConfig, main, merge, same, sync } from '../sync.mjs';
import { CODE, CODE_EMAIL_TYPES, SUBJECT, codeEmailTexts, renderCodeEmail } from '../email-templates.mjs';
import { APP_ID, APP_SECRET, FakeLogto, HOOK_KEY, TOKEN } from './fake-logto.mjs';

const ENDPOINT = 'https://sso.example.test';
const ENV = { LOGTO_ENDPOINT: ENDPOINT, LOGTO_CONFIG_APP_ID: APP_ID, LOGTO_CONFIG_APP_SECRET: APP_SECRET };

const SAMPLE = `
signInExperience:
  signInMode: SignIn
  privacyPolicyUrl: https://sso.example.test/ppi/privacy
  color:
    primaryColor: "#0A5C36"
resources:
  - name: Example apps
    indicator: https://apps.example.test/apps
    accessTokenTtl: 3600
    permissions:
      - name: app:one
        description: Show app one
      - name: app:two
        description: Show app two
roles:
  - name: student
    description: Example students
    permissions:
      https://apps.example.test/apps: [app:one, app:two]
  - name: alumni
    description: Example alumni
applications:
  - name: Example dashboard
    type: SPA
    description: Example SPA
    redirectUris: [https://apps.example.test/callback]
    postLogoutRedirectUris: [https://apps.example.test/]
    allowTokenExchange: false
    alwaysIssueRefreshToken: true
`;

function problemsOf(text) {
  try {
    loadConfig(text);
  } catch (error) {
    assert.ok(error instanceof ConfigError, `expected ConfigError, got ${error}`);
    return error.problems.join('\n');
  }
  assert.fail('the file was accepted');
}

async function run(fake, config, opts = {}) {
  const api = new LogtoApi(ENDPOINT, { fetchImpl: fake.fetch, wakeMs: 50, retryMs: 5 });
  await api.signIn(APP_ID, APP_SECRET);
  return sync(config, api, { selfAppId: APP_ID, ...opts });
}

async function cli(argv, { fake = new FakeLogto(), env = ENV, wakeMs = 50 } = {}) {
  const out = [];
  const err = [];
  const code = await main(argv, env, { out: (l) => out.push(l), err: (l) => err.push(l), fetchImpl: fake.fetch, wakeMs });
  return { code, out: out.join('\n'), err: err.join('\n'), all: [...out, ...err].join('\n'), fake };
}

let dir;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sso-config-test-'));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});
async function file(name, text) {
  const path = join(dir, name);
  await writeFile(path, text);
  return path;
}

describe('the repo file', () => {
  test('apps/sso/config/logto.yaml is valid', async () => {
    const config = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    assert.ok(config.applications.length >= 1);
    for (const a of config.applications) assert.notEqual(a.type, 'MachineToMachine');
  });

  test('alumni-network opens only the apps IT named: the PDF Tool, the QR app, the link shortener, the link pages, Tulis Artikel and Jastip Market (MEM-08)', async () => {
    const config = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    const role = config.roles.find((r) => r.name === 'alumni-network');
    assert.ok(role, 'alumni-network role is in the file');
    assert.ok(role.permissions, 'its app permissions are managed from the file');
    for (const r of config.resources) {
      const expected = r.indicator === 'https://platform.ppiirlandia.com/apps' ? ['app:artikel', 'app:jastip', 'app:pdf', 'app:qr', 'app:shortlink', 'app:tree'] : [];
      assert.deepEqual(role.permissions[r.indicator], expected, `permissions of ${r.indicator}`);
    }
  });

  test('every role gets the PDF Tool, the QR app, the link shortener, the link pages, Tulis Artikel and Jastip Market, and keeps its other apps', async () => {
    const config = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    const apps = 'https://platform.ppiirlandia.com/apps';
    const expected = {
      student: ['app:artikel', 'app:jastip', 'app:pdf', 'app:qr', 'app:shortlink', 'app:tree'],
      alumni: ['app:artikel', 'app:jastip', 'app:pdf', 'app:qr', 'app:shortlink', 'app:tree'],
      'alumni-network': ['app:artikel', 'app:jastip', 'app:pdf', 'app:qr', 'app:shortlink', 'app:tree'],
      board: ['app:2fauth', 'app:artikel', 'app:blast', 'app:jastip', 'app:pdf', 'app:qr', 'app:shortlink', 'app:tree'],
      it: ['app:artikel', 'app:blast', 'app:it', 'app:jastip', 'app:pdf', 'app:qr', 'app:shortlink', 'app:tree'],
    };
    assert.deepEqual(config.roles.map((r) => r.name).sort(), Object.keys(expected).sort());
    for (const r of config.roles) assert.deepEqual(r.permissions?.[apps], expected[r.name], r.name);
    const qr = config.applications.find((a) => a.name === 'PPI QR');
    assert.deepEqual(qr, {
      ...qr,
      type: 'SPA',
      redirectUris: ['https://qr.ppiirlandia.com/callback'],
      postLogoutRedirectUris: ['https://qr.ppiirlandia.com/'],
      allowTokenExchange: false,
      alwaysIssueRefreshToken: true,
    });
    const shortlink = config.applications.find((a) => a.name === 'PPI Shortlink');
    assert.deepEqual(shortlink, {
      ...shortlink,
      type: 'SPA',
      redirectUris: ['https://s.ppiirlandia.com/callback'],
      postLogoutRedirectUris: ['https://s.ppiirlandia.com/'],
      allowTokenExchange: false,
      alwaysIssueRefreshToken: true,
    });
    const permission = config.resources.find((r) => r.indicator === apps).permissions.find((p) => p.name === 'app:shortlink');
    assert.ok(permission, 'app:shortlink is a permission of PPI Platform apps');
    const tree = config.applications.find((a) => a.name === 'PPI Tree');
    assert.deepEqual(tree, {
      ...tree,
      type: 'SPA',
      redirectUris: ['https://tree.ppiirlandia.com/callback'],
      postLogoutRedirectUris: ['https://tree.ppiirlandia.com/'],
      allowTokenExchange: false,
      alwaysIssueRefreshToken: true,
    });
    const treePermission = config.resources.find((r) => r.indicator === apps).permissions.find((p) => p.name === 'app:tree');
    assert.ok(treePermission, 'app:tree is a permission of PPI Platform apps');
    const pdf = config.applications.find((a) => a.name === 'PPI PDF');
    assert.deepEqual(pdf, {
      ...pdf,
      type: 'SPA',
      redirectUris: ['https://pdf.ppiirlandia.com/callback'],
      postLogoutRedirectUris: ['https://pdf.ppiirlandia.com/'],
      allowTokenExchange: false,
      alwaysIssueRefreshToken: true,
    });
    const pdfPermission = config.resources.find((r) => r.indicator === apps).permissions.find((p) => p.name === 'app:pdf');
    assert.ok(pdfPermission, 'app:pdf is a permission of PPI Platform apps');
  });

  test('Blast Mail is for the roles board and it only (task #blastmail)', async () => {
    const config = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    const apps = 'https://platform.ppiirlandia.com/apps';
    const holders = config.roles.filter((r) => r.permissions?.[apps]?.includes('app:blast')).map((r) => r.name).sort();
    assert.deepEqual(holders, ['board', 'it']);
    const blast = config.applications.find((a) => a.name === 'PPI Blast');
    assert.deepEqual(blast, {
      ...blast,
      type: 'SPA',
      redirectUris: ['https://blast.ppiirlandia.com/callback'],
      postLogoutRedirectUris: ['https://blast.ppiirlandia.com/'],
      allowTokenExchange: false,
      alwaysIssueRefreshToken: true,
    });
    assert.ok(config.resources.find((r) => r.indicator === apps).permissions.find((p) => p.name === 'app:blast'), 'app:blast is a permission of PPI Platform apps');
  });

  test('Tulis Artikel: every role writes, only the board reviews (task #artikel)', async () => {
    const config = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    const apps = 'https://platform.ppiirlandia.com/apps';
    const review = 'https://artikel.ppiirlandia.com/api';
    assert.deepEqual(config.roles.filter((r) => r.permissions?.[apps]?.includes('app:artikel')).map((r) => r.name).sort(),
      ['alumni', 'alumni-network', 'board', 'it', 'student']);
    assert.ok(config.resources.find((r) => r.indicator === apps).permissions.find((p) => p.name === 'app:artikel'), 'app:artikel is a permission of PPI Platform apps');
    const resource = config.resources.find((r) => r.indicator === review);
    assert.equal(resource?.name, 'PPI Artikel review');
    assert.deepEqual(resource.permissions.map((p) => p.name), ['artikel:review']);
    // Every role lists the resource, so a console tick on another role is removed.
    for (const r of config.roles) {
      assert.deepEqual(r.permissions?.[review], r.name === 'board' ? ['artikel:review'] : [], r.name);
    }
    const artikel = config.applications.find((a) => a.name === 'PPI Artikel');
    assert.deepEqual(artikel, {
      ...artikel,
      type: 'SPA',
      redirectUris: ['https://artikel.ppiirlandia.com/callback'],
      postLogoutRedirectUris: ['https://artikel.ppiirlandia.com/'],
      allowTokenExchange: false,
      alwaysIssueRefreshToken: true,
    });
  });

  test('Jastip Market: every role posts, only the board reviews (task #jastip)', async () => {
    const config = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    const apps = 'https://platform.ppiirlandia.com/apps';
    const review = 'https://jastip.ppiirlandia.com/api';
    assert.deepEqual(config.roles.filter((r) => r.permissions?.[apps]?.includes('app:jastip')).map((r) => r.name).sort(),
      ['alumni', 'alumni-network', 'board', 'it', 'student']);
    assert.ok(config.resources.find((r) => r.indicator === apps).permissions.find((p) => p.name === 'app:jastip'), 'app:jastip is a permission of PPI Platform apps');
    const resource = config.resources.find((r) => r.indicator === review);
    assert.equal(resource?.name, 'PPI Jastip review');
    assert.equal(resource.accessTokenTtl, 600);
    assert.deepEqual(resource.permissions.map((p) => p.name), ['jastip:review']);
    // Every role lists the resource, so a console tick on another role is removed.
    for (const r of config.roles) {
      assert.deepEqual(r.permissions?.[review], r.name === 'board' ? ['jastip:review'] : [], r.name);
    }
    const jastip = config.applications.find((a) => a.name === 'PPI Jastip');
    assert.deepEqual(jastip, {
      ...jastip,
      type: 'SPA',
      redirectUris: ['https://jastip.ppiirlandia.com/callback'],
      postLogoutRedirectUris: ['https://jastip.ppiirlandia.com/'],
      allowTokenExchange: false,
      alwaysIssueRefreshToken: true,
    });
  });

  test('a second API resource with per-role permissions: created first, only the board gets its permission (task #artikel)', async () => {
    const fake = new FakeLogto();
    const apps = fake.addResource('Example apps', 'https://apps.example.test/apps', ['app:one']);
    apps.scopes[0].description = 'Show app one';
    const student = fake.addRole('student', [apps.scopes[0].id], { description: 'Example students' });
    fake.addRole('board', [apps.scopes[0].id], { description: 'Example board' });
    const text = `resources:
  - name: Example apps
    indicator: https://apps.example.test/apps
    accessTokenTtl: 3600
    permissions:
      - name: app:one
        description: Show app one
  - name: Example review
    indicator: https://review.example.test/api
    accessTokenTtl: 600
    permissions:
      - name: example:review
        description: Review
roles:
  - name: student
    description: Example students
    permissions:
      https://apps.example.test/apps: [app:one]
      https://review.example.test/api: []
  - name: board
    description: Example board
    permissions:
      https://apps.example.test/apps: [app:one]
      https://review.example.test/api: [example:review]
`;
    const first = await run(fake, loadConfig(text), { apply: true });
    const lines = first.lines.join('\n');
    assert.match(lines, /\+ API resource https:\/\/review\.example\.test\/api/);
    assert.match(lines, /\+ role "board": permission example:review of https:\/\/review\.example\.test\/api/);
    assert.ok(lines.indexOf('review.example.test/api') < lines.indexOf('role "board"'), 'the resource comes before the role');
    const review = fake.resources.find((r) => r.indicator === 'https://review.example.test/api');
    assert.equal(review.accessTokenTtl, 600);
    const scope = review.scopes.find((x) => x.name === 'example:review');
    const holders = fake.roles.filter((r) => (fake.roleScopes.get(r.id) ?? []).includes(scope.id)).map((r) => r.name);
    assert.deepEqual(holders, ['board']);
    // A console tick for another role is removed on the next run.
    fake.roleScopes.get(student.id).push(scope.id);
    const second = await run(fake, loadConfig(text), { apply: true });
    assert.match(second.lines.join('\n'), /- role "student": permission example:review of https:\/\/review\.example\.test\/api/);
    assert.ok(!fake.roleScopes.get(student.id).includes(scope.id));
    assert.equal((await run(fake, loadConfig(text), { apply: true })).changes, 0);
  });

  test('the ten member apps get a refresh token that ends with the Logto session', async () => {
    const config = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    const names = ['PPI Platform', 'PPI Akun', 'PPI IT', 'PPI QR', 'PPI Shortlink', 'PPI Tree', 'PPI PDF', 'PPI Blast', 'PPI Artikel', 'PPI Jastip'];
    for (const name of names) {
      const app = config.applications.find((a) => a.name === name);
      assert.ok(app, name);
      assert.equal(app.type, 'SPA', name);
      assert.equal(app.alwaysIssueRefreshToken, true, name);
    }
  });

  test('the Account API allows members only their customData, sign-in email and name', async () => {
    const config = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    assert.ok(config.accountCenter, 'accountCenter is managed from the file');
    for (const [k, v] of Object.entries(config.accountCenter.fields)) {
      if (v !== 'Off') assert.ok(['customData', 'email', 'name'].includes(k), k);
    }
    assert.equal(config.accountCenter.fields.email, 'Edit', 'part D: members switch their sign-in email');
    assert.equal(config.accountCenter.fields.name, 'Edit', 'MEM-02: members change their own name');
  });

  test('only the role it gets the IT panel and its dashboard tile (MEM-15)', async () => {
    const config = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    const it = config.roles.find((r) => r.name === IT_ROLE);
    assert.ok(it?.permissions, 'role it is in the file with its permissions');
    assert.deepEqual(it.permissions[IT_PANEL_API], ['it:panel']);
    assert.deepEqual(it.permissions['https://platform.ppiirlandia.com/apps'], ['app:artikel', 'app:blast', 'app:it', 'app:jastip', 'app:pdf', 'app:qr', 'app:shortlink', 'app:tree']);
    for (const r of config.roles.filter((x) => x.name !== IT_ROLE)) {
      for (const [ind, names] of Object.entries(r.permissions ?? {})) {
        for (const n of names) assert.ok(!IT_ONLY_PERMISSIONS.includes(`${ind} ${n}`), `${r.name}: ${n}`);
      }
    }
    const panel = config.resources.find((r) => r.indicator === IT_PANEL_API);
    assert.ok(panel.accessTokenTtl <= 600, 'short-lived panel tokens');
  });

  test('one webhook: User.Data.Updated to the IT panel only, for the sign-up alert', async () => {
    const { hooks } = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    assert.deepEqual(hooks, [{ name: 'IT panel sign-up alert', events: ['User.Data.Updated'], url: 'https://it.ppiirlandia.com/hooks/logto', enabled: true }]);
  });

  test('self sign-up is open, with an email code and no password', async () => {
    const { signInExperience: sie } = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    assert.equal(sie.signInMode, 'SignInAndRegister');
    assert.deepEqual(sie.signUp, { identifiers: ['email'], password: false, verify: true });
  });

  test('the sign-in page shows the official PPI logo and the 8-bit favicon from our own host, and our own "Powered by" text', async () => {
    const { signInExperience: sie } = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    const logo = 'https://sso.ppiirlandia.com/ppi/brand/ppi-logo-main.svg';
    const favicon = 'https://sso.ppiirlandia.com/ppi/brand/ppi-8bit-sky-blue.svg';
    assert.deepEqual(sie.branding, { logoUrl: logo, darkLogoUrl: logo, favicon, darkFavicon: favicon });
    // The same files run.js serves (render_env.sh puts them in settings).
    await readFile(new URL('../../../../assets/brand/ppi-logo-main.svg', import.meta.url));
    await readFile(new URL('../../../../assets/brand/ppi-8bit-sky-blue.svg', import.meta.url));
    assert.match(sie.customCss, /a\[data-logto-signature\]\[data-logto-signature\] \{ display: none !important; \}/);
    assert.match(sie.customCss, /::after \{ content: "Powered by IT PPI Irlandia";/);
    assert.doesNotMatch(sie.customCss, /logto\.io|https?:/);
  });

  test('the sign-in page uses the guideline colours in light and dark mode, following the device', async () => {
    const { signInExperience: sie } = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    assert.deepEqual(sie.color, { primaryColor: '#344A00', darkPrimaryColor: '#E5C160', isDarkModeEnabled: true });
    const rule = (selector) => sie.customCss.split('\n').find((r) => r.startsWith(`${selector} {`)) || '';
    const light = rule('html[data-theme="light"] body[class]');
    const dark = rule('html[data-theme="dark"] body[class]');
    // Guideline section 3.2: bg, surface, text, border-strong, danger, primary-hover, focus.
    for (const v of ['--color-bg-float-base: #FFEFE0', '--color-bg-body: #FFEFE0', '--color-bg-float: #FFFAF5', '--color-type-primary: #453000', '--color-line-border: #626D47', '--color-danger-default: #A9362D', '--color-brand-hover: #263600 !important', '--color-overlay-brand-focused: #344A00 !important']) assert.ok(light.includes(v), v);
    for (const v of ['--color-bg-float-base: #1F1D15', '--color-bg-body: #1F1D15', '--color-bg-float: #2C2A1F', '--color-type-primary: #FFEFE0', '--color-line-border: #92A66D', '--color-danger-default: #E58A7F', '--color-brand-hover: #DEC24A !important', '--color-overlay-brand-focused: #E5C160 !important']) assert.ok(dark.includes(v), v);
    // No grey text: hierarchy by size and weight (section 3.2 rules).
    assert.ok(light.includes('--color-type-secondary: #453000') && dark.includes('--color-type-secondary: #FFEFE0'));
    // Button text on-primary: cream on dark green, brown on soft gold.
    assert.ok(rule('html[data-theme="light"] .logto_main-content button').includes('--color-static-white: #FFEFE0'));
    assert.ok(rule('html[data-theme="dark"] .logto_main-content button').includes('--color-static-white: #453000'));
    assert.match(rule('html[data-theme] body[class] :focus-visible:not(input)'), /outline: 3px solid [^;]+; outline-offset: 2px !important/);
  });

  test('the sign-in pages load only our own four fonts and the official logo', async () => {
    const { signInExperience: sie } = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    const urls = [...sie.customCss.matchAll(/url\(([^)]*)\)/g)].map((m) => m[1]);
    assert.deepEqual(urls, [...FONT_FILES.map((f) => `/ppi/fonts/${f}.woff2`), '/ppi/brand/ppi-logo-main.svg']);
    // The same names run.js serves and render_env.sh ships.
    const run = await readFile(new URL('../../runtime/run.js', import.meta.url), 'utf8');
    const env = await readFile(new URL('../../scripts/render_env.sh', import.meta.url), 'utf8');
    for (const f of FONT_FILES) {
      assert.ok(run.includes(`'/ppi/fonts/${f}.woff2'`), `run.js serves ${f}`);
      assert.ok(env.includes(`assets/ui/fonts/${f}.woff2"`), `render_env.sh ships ${f}`);
    }
    assert.match(sie.customCss, /--font-title-2: 700 18px\/26px "DM Sans"/);
    assert.match(sie.customCss, /--font-body-1: 400 16px\/24px "Inter"/);
    // Nothing under 14px (guideline 4.2).
    for (const m of sie.customCss.matchAll(/--font-[a-z0-9-]+: \d00 (\d+)px/g)) assert.ok(Number(m[1]) >= 14, m[0]);
  });

  test('custom CSS: an @font-face for one of our own fonts is accepted, written the usual ways', () => {
    for (const block of [
      '@font-face { font-family: "Inter"; font-style: normal; font-weight: 400; font-display: swap; src: url(/ppi/fonts/inter-400.woff2) format("woff2"); }',
      '@font-face{src:url(/ppi/fonts/dm-sans-800.woff2)}',
    ]) {
      const { signInExperience } = loadConfig(`signInExperience:\n  customCss: ${JSON.stringify(`${block}\nbody { color: #453000; }`)}\n`);
      assert.ok(signInExperience.customCss.startsWith(block));
    }
  });

  test('the sign-in page logo is 96px high, width to match, and the title can carry a second, smaller line', async () => {
    const { signInExperience: sie } = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    const rules = sie.customCss.split('\n');
    // Logto's stable class and the logo's alt text, not Logto's hashed class names.
    assert.ok(rules.includes('.logto_branding-header img[alt="app logo"] { height: 96px !important; width: auto !important; max-width: 100%; }'));
    assert.ok(rules.includes('.logto_branding-header { height: auto !important; max-height: none !important; }'), 'room for the logo on mobile');
    assert.match(sie.customCss, /\.logto_branding-header \[class\$="_headline"\] \{[^}]*white-space: pre-line;/);
    assert.match(sie.customCss, /body\.desktop \.logto_branding-header \[class\$="_headline"\]::first-line \{ font: var\(--font-title-2\);/);
    assert.match(sie.customCss, /body\.mobile \.logto_branding-header \[class\$="_headline"\]::first-line \{ font: var\(--font-title-1\);/);
    for (const rule of rules) assert.doesNotMatch(rule, /\.(?!logto_)[A-Za-z0-9_-]{5}_[a-z]/, `no hashed Logto class names: ${rule}`);
  });

  test("the error page shows the official logo in place of Logto's picture", async () => {
    const { signInExperience: sie } = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    const rules = sie.customCss.split('\n');
    // Logto 1.47's picture has no class name; its viewBox is on no other image.
    const picture = '.logto_main-content svg[viewBox="0 0 194 196"]';
    assert.ok(rules.includes(`${picture} { width: 64px; height: 96px; background: url(/ppi/brand/ppi-logo-main.svg) center / contain no-repeat; }`));
    assert.ok(rules.includes(`${picture} > * { display: none; }`));
  });

  test('custom CSS: the official logo is accepted, only by its exact address', () => {
    const load = (css) => loadConfig(`signInExperience:\n  customCss: ${JSON.stringify(css)}\n`);
    const css = 'svg { background: url(/ppi/brand/ppi-logo-main.svg) center / contain no-repeat; }';
    assert.equal(load(css).signInExperience.customCss, css);
    for (const url of [
      'url("/ppi/brand/ppi-logo-main.svg")', 'url(/ppi/brand/ppi-logo-main.svg?x=1)', 'url(/ppi/brand/other.svg)',
      'url(//x.example.test/ppi/brand/ppi-logo-main.svg)', 'url(ppi/brand/ppi-logo-main.svg)',
      // The accepted text is not a way to spell another url().
      'uurl(/ppi/brand/ppi-logo-main.svg)rl(x.png)', 'url(/ppi/brand/ppi-logo-main.svg), url(x.png)',
    ]) assert.throws(() => load(`svg { background: ${url} }`), /customCss: must not load files/, url);
  });

  test('the register page shows the approved hint under its title, in both languages', async () => {
    const { customPhrases } = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    // Wording approved by the IT lead (#platform, 2026-12-23). Logto 1.47 shows
    // description.create_your_account only on /register (and as /identifier-register's tab title).
    assert.equal(customPhrases['id-ID'].description.create_your_account, 'Buat akun\nMahasiswa aktif: gunakan email kampus. Alumni: gunakan email pribadi yang aktif.');
    assert.equal(customPhrases.en.description.create_your_account, 'Create your account\nActive students: use your university email. Alumni: use a personal email you still use.');
    // Not on the sign-in page.
    for (const tag of ['en', 'id-ID']) assert.equal(customPhrases[tag].description.sign_in_to_your_account, undefined, tag);
  });

  test("the code screen shows B3 word for word (privacy notice v1.1), in Indonesian and English", async () => {
    const { customPhrases } = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    const notice = await readFile(new URL('../../docs/privacy-notice/v1.1.md', import.meta.url), 'utf8');
    const b3 = /^## B3\..*\n\n(.+)\n/m.exec(notice)[1];
    assert.equal(b3, 'Email universitas bisa terlambat hingga 5 menit. Periksa juga folder Spam. Contoh email universitas: nama@tcd.ie');
    assert.deepEqual(Object.keys(customPhrases).sort(), ['en', 'id-ID']);
    assert.equal(customPhrases['id-ID'].description.enter_passcode, `Kode verifikasi telah dikirim ke {{address}} {{target}}. ${b3}`);
    // English wording approved by the IT lead (#sso, 2026-12-21); Logto's own sentence first.
    assert.equal(customPhrases.en.description.enter_passcode,
      'The verification code has been sent to your {{address}} {{target}}. University emails can take up to 5 minutes to arrive. Please also check your Spam folder. Example of a university email: name@tcd.ie');
    for (const tag of Object.keys(customPhrases)) assert.deepEqual(Object.keys(customPhrases[tag]), ['description', 'step_up'], tag);
  });

  test("the IT panel's step-up code screen shows the approved wording and keeps the address", async () => {
    const { customPhrases } = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    // Wording approved by the IT lead (#it-panel, 2026-12-23). Logto 1.47 shows it on every
    // IT panel step-up, also to accounts that already have an authenticator app.
    assert.deepEqual(customPhrases['id-ID'].step_up, {
      verify_your_identity: 'Verifikasi tambahan diperlukan',
      enter_verification_code_description: 'Panel ini berisi data anggota yang sensitif, sehingga diperlukan verifikasi tambahan demi keamanan. Masukkan kode yang dikirim ke {{identifier}}. Jika belum memasang aplikasi authenticator (misalnya Google Authenticator), Anda akan diminta memasangnya setelah ini (cukup sekali).',
    });
    assert.deepEqual(customPhrases.en.step_up, {
      verify_your_identity: 'Additional verification required',
      enter_verification_code_description: 'This panel holds sensitive member data, so additional verification is required for security. Enter the code sent to {{identifier}}. If you have not set up an authenticator app yet (for example Google Authenticator), you will be asked to set one up next (only once).',
    });
    for (const tag of ['en', 'id-ID']) assert.ok(customPhrases[tag].step_up.enter_verification_code_description.includes('{{identifier}}'), tag);
  });

  test('the code emails use the official logo PNG from the SSO itself (task #design)', async () => {
    const { emailTemplates } = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    assert.deepEqual(emailTemplates, { logoUrl: 'https://sso.ppiirlandia.com/ppi/brand/ppi-logo-main-email.png' });
    // The same file Blast Mail sends (assets/brand/README.md), served by run.js.
    const runJs = await readFile(new URL('../../runtime/run.js', import.meta.url), 'utf8');
    assert.ok(runJs.includes("'/ppi/brand/ppi-logo-main-email.png': ['PPI_BRAND_LOGO_EMAIL', 'image/png', '55cdd207f197c868fa5b0a5b4e73aadfa2634e6e8515345c1fbbfe857be576bc']"));
  });

  test('--validate needs no network or settings', async () => {
    const r = await cli(['--validate'], { env: {} });
    assert.equal(r.code, 0);
    assert.match(r.out, /valid/);
    assert.equal(r.fake.calls.length, 0);
  });
});

describe('the code emails (email-templates.mjs)', () => {
  const LOGO = 'https://sso.ppiirlandia.com/ppi/brand/ppi-logo-main-email.png';
  const visible = (html) => html.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, '\n').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .split('\n').map((l) => l.trim()).filter(Boolean);

  test('the approved wording, word for word: the full Indonesian section, then the full English section (IT lead, #design)', () => {
    assert.equal(SUBJECT, 'Kode OTP PPI Irlandia Anda');
    assert.deepEqual(CODE_EMAIL_TYPES, ['SignIn', 'Register', 'Generic']);
    const want = {
      SignIn: ['Gunakan kode berikut untuk masuk ke akun PPI Irlandia Anda:', 'Use the code below to sign in to your PPI Irlandia account:',
        'Jika Anda tidak merasa meminta kode ini, abaikan email ini. Tidak ada yang bisa masuk ke akun Anda tanpa kode tersebut.',
        'If you did not request this code, you can ignore this email. No one can sign in to your account without it.'],
      Register: ['Gunakan kode berikut untuk menyelesaikan pembuatan akun PPI Irlandia Anda:', 'Use the code below to finish creating your PPI Irlandia account:',
        'Jika Anda tidak merasa meminta kode ini, abaikan email ini. Tidak ada akun yang dibuat tanpa kode ini.',
        'If you did not request this code, you can ignore this email. No account is created without it.'],
      Generic: ['Gunakan kode berikut untuk mengonfirmasi perubahan pada akun PPI Irlandia Anda:', 'Use the code below to confirm a change to your PPI Irlandia account:',
        'Jika Anda tidak merasa meminta kode ini, abaikan email ini. Tidak ada perubahan yang dibuat tanpa kode ini.',
        'If you did not request this code, you can ignore this email. No change is made without it.'],
    };
    for (const type of CODE_EMAIL_TYPES) {
      const { subject, content, contentType } = renderCodeEmail(type, { logoUrl: LOGO });
      assert.equal(subject, SUBJECT, type);
      assert.equal(contentType, 'text/html', type);
      const [intro, introEn, ignore, ignoreEn] = want[type];
      const indonesian = [
        'Kode OTP Anda', 'Halo,', intro, CODE,
        'Kode ini berlaku selama 10 menit.',
        'Demi keamanan akun Anda, jangan berikan kode ini kepada siapa pun. Pengurus dan tim IT PPI Irlandia tidak akan pernah meminta kode ini.',
        ignore, 'Salam hangat,', 'Tim IT PPI Irlandia',
      ];
      const english = [
        'Your OTP code', 'Hello,', introEn, CODE,
        'This code expires in 10 minutes.',
        'To keep your account safe, never share this code with anyone. PPI Irlandia board members and the IT team will never ask you for it.',
        ignoreEn, 'Kind regards,', 'PPI Irlandia IT Team',
      ];
      // The footer stays as it was: both languages together.
      const footer = [
        'Email ini dikirim otomatis oleh sistem akun PPI Irlandia (sso.ppiirlandia.com). Mohon tidak membalas email ini.',
        'This is an automated email from the PPI Irlandia account system (sso.ppiirlandia.com). Please do not reply.',
      ];
      // The hidden preview line first, then every visible text in order.
      assert.deepEqual(visible(content), [
        SUBJECT,
        'Kode ini berlaku selama 10 menit. This code expires in 10 minutes.',
        'Perhimpunan Pelajar Indonesia di Republik Irlandia',
        ...indonesian, ...english, ...footer,
      ], type);
      assert.deepEqual(codeEmailTexts(type).intro, [intro, introEn], type);
    }
  });

  test('a horizontal line between the two languages; the English section is marked as English', () => {
    for (const type of CODE_EMAIL_TYPES) {
      const { content } = renderCodeEmail(type, { logoUrl: LOGO });
      const id = content.indexOf('Kode OTP Anda</h1>');
      const line = content.indexOf('<tr><td class="pad sep" lang="en" style="padding:32px;border-top:1px solid #DBAA79">');
      const en = content.indexOf('Your OTP code</h2>');
      const footer = content.indexOf('<tr><td class="pad sep" style="padding:20px 32px 28px;border-top:1px solid #DBAA79">');
      assert.ok(id > 0 && id < line && line < en && en < footer, `${type}: Indonesian, line, English, footer`);
      assert.equal(content.match(/<h1[\s>]/g).length, 1, type);
      assert.match(content, /\.sep\{border-color:#626D47!important\}/, `${type}: the line in the dark border colour`);
    }
  });

  test('email-safe and link-free: one {{code}} per language, no links, scripts or outside styles; the logo is the only image', () => {
    for (const type of CODE_EMAIL_TYPES) {
      const { content } = renderCodeEmail(type, { logoUrl: LOGO });
      assert.deepEqual(content.match(/\{\{[^}]*\}\}/g), ['{{code}}', '{{code}}'], type);
      assert.doesNotMatch(content, /<a[\s>]|href=|<script|<link|<form|<iframe|@import|javascript:|url\(/i, type);
      assert.deepEqual([...content.matchAll(/<img [^>]*>/g)].map((m) => m[0]),
        [`<img src="${LOGO}" width="38" height="56" alt="PPI Irlandia" style="display:block;width:38px;height:56px;border:0">`], type);
      assert.deepEqual([...content.matchAll(/https?:\/\/[^\s"'<)]+/g)].map((m) => m[0]), [LOGO], `${type}: no other address`);
      // Blast Mail's Opsi 3 look: gold band, ochre edge, cream card, 600 px.
      assert.ok(content.includes('background:#E5C160;border-bottom:8px solid #C28700'), type);
      assert.ok(content.includes('max-width:600px;background:#FFFAF5;border:1px solid #DBAA79;border-radius:12px'), type);
      assert.match(content, /@media \(prefers-color-scheme:dark\)\{body,\.bg\{background:#1F1D15!important\}/, type);
      assert.match(content, /font-family:'Courier Prime', 'Courier New', monospace;font-size:34px;[^"]*">\{\{code\}\}</, `${type}: the code in Courier Prime`);
      assert.match(content, /^<!DOCTYPE html>\n<html lang="id">/, type);
      assert.ok(Buffer.byteLength(content) < 20_000, `${type}: small enough for Gmail (no clipping)`);
    }
  });

  test('the logo address is escaped; an unknown type is refused', () => {
    const { content } = renderCodeEmail('SignIn', { logoUrl: 'https://sso.test/a.png?x="><b>' });
    assert.ok(content.includes('src="https://sso.test/a.png?x=&quot;&gt;&lt;b&gt;"'));
    assert.throws(() => renderCodeEmail('ForgotPassword', { logoUrl: LOGO }), /unknown code email type ForgotPassword/);
  });
});

describe('loadConfig refuses bad files', () => {
  const cases = {
    'unknown top-level key': ['users:\n  - name: x\n', /file\.users: unknown setting/],
    'unknown app key': ['applications:\n  - {name: a, type: SPA, redirectUris: [], postLogoutRedirectUris: [], secret: x}\n', /secret: unknown setting/],
    'http redirect': ['applications:\n  - {name: a, type: SPA, redirectUris: ["http://a.example.test/cb"], postLogoutRedirectUris: []}\n', /must start with https/],
    'redirect with #': ['applications:\n  - {name: a, type: SPA, redirectUris: ["https://a.example.test/#x"], postLogoutRedirectUris: []}\n', /must not contain #/],
    'redirect with password': ['applications:\n  - {name: a, type: SPA, redirectUris: ["https://u:p@a.example.test/"], postLogoutRedirectUris: []}\n', /user name or password/],
    'machine-to-machine app': ['applications:\n  - {name: a, type: MachineToMachine, redirectUris: [], postLogoutRedirectUris: []}\n', /type: must be one of SPA, Traditional, Native/],
    'missing app fields': ['applications:\n  - {name: a}\n', /type: is required/],
    'cors with a path': ['applications:\n  - {name: a, type: SPA, redirectUris: [], postLogoutRedirectUris: [], corsAllowedOrigins: ["https://a.example.test/x"]}\n', /only scheme and host/],
    'refresh flag not a yes/no': ['applications:\n  - {name: a, type: SPA, redirectUris: [], postLogoutRedirectUris: [], alwaysIssueRefreshToken: "yes"}\n', /alwaysIssueRefreshToken: must be true or false/],
    'refresh flag on a native app': ['applications:\n  - {name: a, type: Native, redirectUris: [], postLogoutRedirectUris: [], alwaysIssueRefreshToken: true}\n', /alwaysIssueRefreshToken: works only for SPA and Traditional apps/],
    'duplicate app names': ['applications:\n  - {name: a, type: SPA, redirectUris: [], postLogoutRedirectUris: []}\n  - {name: a, type: Native, redirectUris: [], postLogoutRedirectUris: []}\n', /applications: has the same name twice/],
    'duplicate roles': ['roles:\n  - {name: r, description: d}\n  - {name: r, description: e}\n', /roles: has the same name twice/],
    'duplicate list entry': ['applications:\n  - {name: a, type: SPA, redirectUris: ["https://a.example.test/cb", "https://a.example.test/cb"], postLogoutRedirectUris: []}\n', /twice/],
    'undefined permission': ['resources:\n  - {name: R, indicator: "https://r.example.test", permissions: [{name: p1, description: d}]}\nroles:\n  - {name: r, description: d, permissions: {"https://r.example.test": [p2]}}\n', /p2 is not a permission/],
    'permission of unknown resource': ['roles:\n  - {name: r, description: d, permissions: {"https://other.example.test": [p]}}\n', /is not an API resource in this file/],
    "Logto's own API": ['resources:\n  - {name: M, indicator: "https://default.logto.app/api"}\n', /Logto's own API/],
    'removing Logto API': ['remove:\n  resources: ["https://default.logto.app/api"]\n', /Logto's own API/],
    'bad permission name': ['resources:\n  - {name: R, indicator: "https://r.example.test", permissions: [{name: "has space", description: d}]}\n', /letters, digits/],
    'token TTL too long': ['resources:\n  - {name: R, indicator: "https://r.example.test", accessTokenTtl: 999999}\n', /60 to 86400/],
    'overlap with remove': ['roles:\n  - {name: r, description: d}\nremove:\n  roles: [r]\n', /r is also in roles/],
    'leading space': ['roles:\n  - {name: " r", description: d}\n', /must not start or end with a space/],
    'control character': ['roles:\n  - {name: "a\\tb", description: d}\n', /control characters/],
    'bad colour': ['signInExperience:\n  color: {primaryColor: red}\n', /colour like/],
    'unknown sign-in key': ['signInExperience:\n  hideLogtoBranding: true\n', /hideLogtoBranding: unknown setting/],
    'branding over http': ['signInExperience:\n  branding: {logoUrl: "http://sso.example.test/logo.svg"}\n', /logoUrl: must start with https/],
    'css not text': ['signInExperience:\n  customCss: 5\n', /customCss: must be text/],
    'css too long': [`signInExperience:\n  customCss: "${'a{}'.repeat(2700)}"\n`, /customCss: must be at most 8000 characters/],
    'css url()': ['signInExperience:\n  customCss: "body { background: url(x.png) }"\n', /customCss: must not load files/],
    'css URL() with spaces': ['signInExperience:\n  customCss: "body { background: URL  (x.png) }"\n', /customCss: must not load files/],
    'css image-set()': ['signInExperience:\n  customCss: "body { background: image-set(\'x.png\' 1x) }"\n', /customCss: must not load files/],
    'css @import': ['signInExperience:\n  customCss: "@import \'x.css\';"\n', /customCss: must not use @import/],
    'css @font-face': ['signInExperience:\n  customCss: "@font-face { font-family: x }"\n', /customCss: must not use @import, @font-face/],
    'font from another path': ['signInExperience:\n  customCss: "@font-face { font-family: \\"Inter\\"; src: url(/ppi/brand/inter-400.woff2) }"\n', /customCss: must not load files/],
    'font not on the list': ['signInExperience:\n  customCss: "@font-face { font-family: \\"Inter\\"; src: url(/ppi/fonts/inter-700.woff2) }"\n', /customCss: must not load files/],
    'font from another host': ['signInExperience:\n  customCss: "@font-face { font-family: \\"Inter\\"; src: url(https://fonts.example.test/ppi/fonts/inter-400.woff2) }"\n', /customCss: must not load files/],
    'font with a second url': ['signInExperience:\n  customCss: "@font-face { src: url(/ppi/fonts/inter-400.woff2); src: url(/ppi/fonts/inter-600.woff2) }"\n', /customCss: must not load files/],
    'font with local()': ['signInExperience:\n  customCss: "@font-face { src: local(Inter), url(/ppi/fonts/inter-400.woff2) }"\n', /customCss: must not load files/],
    'font with an extra setting': ['signInExperience:\n  customCss: "@font-face { src: url(/ppi/fonts/inter-400.woff2); unicode-range: U+0-7F }"\n', /customCss: must not load files/],
    'font url outside @font-face': ['signInExperience:\n  customCss: "body { background: url(/ppi/fonts/inter-400.woff2) }"\n', /customCss: must not load files/],
    'font block plus @import': ['signInExperience:\n  customCss: "@font-face { src: url(/ppi/fonts/inter-400.woff2) } @import \'x.css\';"\n', /customCss: must not use @import/],
    'font block with a comment': ['signInExperience:\n  customCss: "@font-face { /* x */ src: url(/ppi/fonts/inter-400.woff2) }"\n', /customCss: must not load files/],
    'css web address': ['signInExperience:\n  customCss: "a::after { content: \'https:x.example.test\' } b { c: d } //"\n', /customCss: must not contain a web address/],
    'css expression': ['signInExperience:\n  customCss: "a { width: expression(1) }"\n', /customCss: must not run code/],
    'css escape': ['signInExperience:\n  customCss: "a { background: u\\\\72l(x) }"\n', /customCss: must not contain \\ or </],
    'css closing tag': ['signInExperience:\n  customCss: "</style><script>"\n', /customCss: must not contain \\ or </],
    'YAML alias': ['roles:\n  - &r {name: r, description: d}\n  - *r\n', /not readable YAML/],
    'duplicate YAML key': ['roles:\n  - name: r\n    name: s\n', /not readable YAML/],
    'not a mapping': ['- a\n- b\n', /must be a mapping/],
    'account API without enabled': ['accountCenter:\n  fields: {customData: Edit}\n', /accountCenter\.enabled: is required/],
    'account API avatar editable': ['accountCenter:\n  enabled: true\n  fields: {avatar: Edit}\n', /fields\.avatar: must be Off: members change only their own customData, sign-in email and name/],
    'account API phone readable': ['accountCenter:\n  enabled: true\n  fields: {phone: ReadOnly}\n', /fields\.phone: must be Off/],
    'account API password editable': ['accountCenter:\n  enabled: true\n  fields: {password: Edit}\n', /fields\.password: must be Off/],
    'code emails not a mapping': ['emailTemplates: x\n', /emailTemplates: must be a mapping/],
    'code emails without logo': ['emailTemplates: {}\n', /emailTemplates\.logoUrl: is required/],
    'code emails other setting': ['emailTemplates: {logoUrl: "https://sso.ppiirlandia.com/a.png", subject: x}\n', /emailTemplates\.subject: unknown setting/],
    'code email logo over http': ['emailTemplates: {logoUrl: "http://sso.ppiirlandia.com/a.png"}\n', /emailTemplates\.logoUrl: must start with https/],
    'code email logo elsewhere': ['emailTemplates: {logoUrl: "https://cdn.example.com/a.png"}\n', /emailTemplates\.logoUrl: must be on ppiirlandia\.com/],
    'code email logo look-alike host': ['emailTemplates: {logoUrl: "https://evilppiirlandia.com/a.png"}\n', /emailTemplates\.logoUrl: must be on ppiirlandia\.com/],
    'code email logo SVG': ['emailTemplates: {logoUrl: "https://sso.ppiirlandia.com/a.svg"}\n', /emailTemplates\.logoUrl: must be a \.png file/],
    'code email logo query': ['emailTemplates: {logoUrl: "https://sso.ppiirlandia.com/a.png?v=1"}\n', /emailTemplates\.logoUrl: must be a \.png file/],
    'texts not a mapping': ['customPhrases: [en]\n', /customPhrases: must map a language tag to its texts/],
    'texts bad language tag': ['customPhrases:\n  "id_ID":\n    description: {enter_passcode: x}\n', /customPhrases\.id_ID: must be a language tag/],
    'texts empty language': ['customPhrases:\n  en: {}\n', /customPhrases\.en: must map a group/],
    'texts bad group': ['customPhrases:\n  en:\n    Description: {enter_passcode: x}\n', /customPhrases\.en\.Description: must be a Logto text group/],
    'texts bad key': ['customPhrases:\n  en:\n    description: {"enter passcode": x}\n', /enter passcode: must be a Logto text key/],
    'texts not text': ['customPhrases:\n  en:\n    description: {enter_passcode: 5}\n', /enter_passcode: must be text/],
    'texts with a tab': ['customPhrases:\n  en:\n    description: {enter_passcode: "a\\tb"}\n', /enter_passcode: must not contain control characters \(only line breaks\)/],
    'texts with an empty line': ['customPhrases:\n  en:\n    description: {enter_passcode: "a\\n\\nb"}\n', /enter_passcode: must not contain empty lines/],
    'texts ending in a line break': ['customPhrases:\n  en:\n    description: {enter_passcode: "a\\n"}\n', /enter_passcode: must not start or end with a space/],
    'texts too long': [`customPhrases:\n  en:\n    description: {enter_passcode: ${'x'.repeat(501)}}\n`, /enter_passcode: must be 1 to 500 characters/],
    'texts deeper than two levels': ['customPhrases:\n  en:\n    description: {enter_passcode: {a: b}}\n', /enter_passcode: must be text/],
    'account API unknown field': ['accountCenter:\n  enabled: true\n  fields: {birthday: Edit}\n', /fields\.birthday: unknown setting/],
    'account API bad value': ['accountCenter:\n  enabled: true\n  fields: {customData: Write}\n', /customData: must be one of Off, ReadOnly, Edit/],
    'account API extra setting': ['accountCenter:\n  enabled: true\n  customCss: "body{}"\n', /customCss: unknown setting/],
    'webhook to another host': ['hooks:\n  - {name: h, events: [User.Data.Updated], url: "https://hooks.example.com/x", enabled: true}\n', /hooks\[0\]\.url: must be on ppiirlandia\.com/],
    'webhook to a look-alike host': ['hooks:\n  - {name: h, events: [User.Data.Updated], url: "https://evilppiirlandia.com/x", enabled: true}\n', /url: must be on ppiirlandia\.com/],
    'webhook over http': ['hooks:\n  - {name: h, events: [User.Data.Updated], url: "http://it.ppiirlandia.com/x", enabled: true}\n', /url: must start with https/],
    'webhook unknown event': ['hooks:\n  - {name: h, events: [User.Updated], url: "https://it.ppiirlandia.com/x", enabled: true}\n', /events\[0\]: must be a Logto 1\.47 webhook event/],
    'webhook no events': ['hooks:\n  - {name: h, events: [], url: "https://it.ppiirlandia.com/x", enabled: true}\n', /events: must name at least one event/],
    'webhook headers': ['hooks:\n  - {name: h, events: [PostRegister], url: "https://it.ppiirlandia.com/x", enabled: true, headers: {a: b}}\n', /headers: unknown setting/],
    'webhook signing key': ['hooks:\n  - {name: h, events: [PostRegister], url: "https://it.ppiirlandia.com/x", enabled: true, signingKey: k}\n', /signingKey: unknown setting/],
    'webhook without enabled': ['hooks:\n  - {name: h, events: [PostRegister], url: "https://it.ppiirlandia.com/x"}\n', /enabled: is required/],
    'duplicate webhook names': ['hooks:\n  - {name: h, events: [PostRegister], url: "https://it.ppiirlandia.com/x", enabled: true}\n  - {name: h, events: [PostSignIn], url: "https://it.ppiirlandia.com/y", enabled: true}\n', /hooks: has the same name twice/],
  };
  for (const [name, [text, expected]] of Object.entries(cases)) {
    test(name, () => assert.match(problemsOf(text), expected));
  }

  test('an IT panel permission listed under another role is refused', () => {
    const text = `resources:\n  - name: PPI IT panel\n    indicator: ${IT_PANEL_API}\n    permissions: [{name: "it:panel", description: x}]\nroles:\n  - name: board\n    permissions:\n      ${IT_PANEL_API}: ["it:panel"]\n`;
    assert.throws(() => loadConfig(text), /it:panel is only for the role "it"/);
  });

  test('an empty file is refused', () => {
    assert.match(problemsOf(''), /must be a mapping|empty/);
  });

  test('a huge file is refused', () => {
    assert.match(problemsOf(`# ${'x'.repeat(300 * 1024)}\n`), /larger than 256 kB/);
  });

  test('lists every problem at once', () => {
    const problems = problemsOf('applications:\n  - {name: a, type: Bad, redirectUris: ["http://x"], postLogoutRedirectUris: []}\nextra: 1\n').split('\n');
    assert.ok(problems.length >= 3, problems.join('\n'));
  });
});

describe('helpers', () => {
  test('merge keeps other keys and replaces arrays', () => {
    assert.deepEqual(merge({ a: 1, b: [1, 2], c: { d: 1, e: 2 } }, { b: [3], c: { e: 3 } }), { a: 1, b: [3], c: { d: 1, e: 3 } });
  });
  test('same ignores key order', () => {
    assert.ok(same({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 }));
    assert.ok(!same({ a: [1, 2] }, { a: [2, 1] }));
  });
  test('checkEndpoint allows https, and http only for local test hosts', () => {
    assert.equal(checkEndpoint('https://sso.ppiirlandia.com'), 'https://sso.ppiirlandia.com');
    assert.equal(checkEndpoint('https://sso.ppiirlandia.com/'), 'https://sso.ppiirlandia.com');
    assert.equal(checkEndpoint('http://sso.test:18080'), 'http://sso.test:18080');
    assert.equal(checkEndpoint('http://evil.com'), undefined);
    assert.equal(checkEndpoint('https://sso.ppiirlandia.com/api'), undefined);
    assert.equal(checkEndpoint('https://user:pw@sso.ppiirlandia.com'), undefined);
    assert.equal(checkEndpoint(undefined), undefined);
  });
});

describe('sync against a fake Logto', () => {
  test('apply creates everything, then a second run has no changes', async () => {
    const fake = new FakeLogto();
    const config = loadConfig(SAMPLE);
    const first = await run(fake, config, { apply: true });
    assert.ok(first.changes >= 6, first.lines.join('\n'));
    assert.match(first.lines.join('\n'), /Applied \d+ change\(s\)\./);

    const res = fake.resources.find((r) => r.indicator === 'https://apps.example.test/apps');
    assert.deepEqual(res.scopes.map((s) => s.name).sort(), ['app:one', 'app:two']);
    const student = fake.roles.find((r) => r.name === 'student');
    assert.equal(student.type, 'User');
    assert.equal(student.isDefault, false);
    assert.equal(fake.roleScopes.get(student.id).length, 2);
    const app = fake.apps.find((a) => a.name === 'Example dashboard');
    assert.equal(app.type, 'SPA');
    assert.deepEqual(app.oidcClientMetadata.redirectUris, ['https://apps.example.test/callback']);
    assert.equal(app.customClientMetadata.allowTokenExchange, false);
    assert.equal(app.customClientMetadata.alwaysIssueRefreshToken, true);
    assert.equal(fake.sie.color.primaryColor, '#0A5C36');
    assert.equal(fake.sie.color.darkPrimaryColor, '#8768F8', 'other colour settings stay');

    const before = fake.writes().length;
    const second = await run(fake, config, { apply: true });
    assert.equal(second.changes, 0);
    assert.match(second.lines.join('\n'), /No changes: Logto matches logto\.yaml\./);
    assert.equal(fake.writes().length, before, 'second run wrote nothing');
  });

  test('check mode lists changes and writes nothing', async () => {
    const fake = new FakeLogto();
    const result = await run(fake, loadConfig(SAMPLE));
    assert.ok(result.changes > 0);
    assert.match(result.lines.join('\n'), /Check only: nothing was changed\./);
    assert.deepEqual(fake.writes(), []);
  });

  test('things not in the file are listed and left alone', async () => {
    const fake = new FakeLogto();
    fake.addApp({ name: 'Console-made app', type: 'Traditional', oidcClientMetadata: { redirectUris: ['https://x.example.test/cb'], postLogoutRedirectUris: [] } });
    fake.addRole('board');
    fake.addResource('Other API', 'https://other.example.test', ['read']);
    const result = await run(fake, loadConfig(SAMPLE), { apply: true });
    const text = result.lines.join('\n');
    assert.match(text, /left as they are: .*application "Console-made app"/);
    assert.match(text, /role "board"/);
    assert.match(text, /API resource https:\/\/other\.example\.test/);
    assert.doesNotMatch(text, /ppi-config-ci|Logto Management API/, 'own app and Logto API are not listed');
    assert.ok(fake.apps.some((a) => a.name === 'Console-made app'));
    assert.ok(fake.roles.some((r) => r.name === 'board'));
    assert.ok(fake.resources.some((r) => r.indicator === 'https://other.example.test'));
    assert.ok(!fake.writes().some((c) => c.startsWith('DELETE')));
  });

  test('role permissions change only for the resources listed under the role', async () => {
    const fake = new FakeLogto();
    const mine = fake.addResource('Example apps', 'https://apps.example.test/apps', ['app:one', 'app:two', 'app:old']);
    mine.scopes.forEach((s) => (s.description = `Show ${s.name.replace('app:', 'app ')}`));
    const other = fake.addResource('Other API', 'https://other.example.test', ['read']);
    const old = mine.scopes.find((s) => s.name === 'app:old');
    const student = fake.addRole('student', [old.id, other.scopes[0].id], { description: 'Example students' });

    await run(fake, loadConfig(SAMPLE), { apply: true });
    const names = fake.roleScopes.get(student.id).map((id) => fake.scope(id).name).sort();
    assert.deepEqual(names, ['app:one', 'app:two', 'read'], 'app:old dropped, other resource kept');
    assert.ok(mine.scopes.some((s) => s.name === 'app:old'), 'the permission itself stays (not in remove)');
  });

  test('a role without permissions in the file keeps its console ticks', async () => {
    const fake = new FakeLogto();
    const res = fake.addResource('Example apps', 'https://apps.example.test/apps', ['app:one']);
    const alumni = fake.addRole('alumni', [res.scopes[0].id], { description: 'Example alumni' });
    await run(fake, loadConfig(SAMPLE), { apply: true });
    assert.deepEqual(fake.roleScopes.get(alumni.id), [res.scopes[0].id]);
  });

  test('a default role is turned off', async () => {
    const fake = new FakeLogto();
    const alumni = fake.addRole('alumni', [], { description: 'Example alumni', isDefault: true });
    const result = await run(fake, loadConfig(SAMPLE), { apply: true });
    assert.match(result.lines.join('\n'), /role "alumni": isDefault/);
    assert.equal(alumni.isDefault, false);
  });

  test('open sign-up stops on a default role the file does not list (MEM-14)', async () => {
    const fake = new FakeLogto();
    fake.addRole('console role', [], { isDefault: true });
    const open = SAMPLE.replace('signInMode: SignIn', 'signInMode: SignInAndRegister');
    await assert.rejects(run(fake, loadConfig(open), { apply: true }), /role "console role" is a default role in Logto/);
    assert.deepEqual(fake.writes(), [], 'nothing changed');
    // With sign-up closed it is only listed, as before.
    const result = await run(fake, loadConfig(SAMPLE), { apply: false });
    assert.match(result.lines.join('\n'), /role "console role"/);
  });

  test('an app update keeps metadata the file does not mention', async () => {
    const fake = new FakeLogto();
    const app = fake.addApp({
      name: 'Example dashboard',
      type: 'SPA',
      description: 'Example SPA',
      oidcClientMetadata: { redirectUris: ['https://old.example.test/cb'], postLogoutRedirectUris: ['https://apps.example.test/'], backchannelLogoutUri: 'https://apps.example.test/bc' },
      customClientMetadata: { rotateRefreshToken: true, refreshTokenTtlInDays: 14, allowTokenExchange: false },
    });
    const result = await run(fake, loadConfig(SAMPLE), { apply: true });
    assert.match(result.lines.join('\n'), /application "Example dashboard": redirectUris, alwaysIssueRefreshToken/);
    assert.deepEqual(app.oidcClientMetadata, { redirectUris: ['https://apps.example.test/callback'], postLogoutRedirectUris: ['https://apps.example.test/'], backchannelLogoutUri: 'https://apps.example.test/bc' });
    assert.deepEqual(app.customClientMetadata, { rotateRefreshToken: true, refreshTokenTtlInDays: 14, allowTokenExchange: false, alwaysIssueRefreshToken: true });
  });

  test('remove deletes only what it names, permissions before resources', async () => {
    const fake = new FakeLogto();
    fake.addApp({ name: 'Old app', type: 'SPA', oidcClientMetadata: { redirectUris: [], postLogoutRedirectUris: [] } });
    fake.addRole('old role');
    const keep = fake.addResource('Keep', 'https://keep.example.test', ['a', 'b']);
    fake.addResource('Gone', 'https://gone.example.test', ['x']);
    const config = loadConfig(`${SAMPLE}
remove:
  applications: [Old app, Never existed]
  roles: [old role]
  resources: ["https://gone.example.test"]
  permissions:
    "https://keep.example.test": [a]
`);
    const result = await run(fake, config, { apply: true });
    assert.ok(!fake.apps.some((a) => a.name === 'Old app'));
    assert.ok(!fake.roles.some((r) => r.name === 'old role'));
    assert.ok(!fake.resources.some((r) => r.indicator === 'https://gone.example.test'));
    assert.deepEqual(keep.scopes.map((s) => s.name), ['b']);
    const deletes = fake.writes().filter((c) => c.startsWith('DELETE'));
    assert.equal(deletes.length, 4, deletes.join('\n'));
    assert.match(result.lines.join('\n'), /left as they are: API resource https:\/\/keep\.example\.test/);

    const again = await run(fake, config, { apply: true });
    assert.equal(again.changes, 0, again.lines.join('\n'));
  });

  test('account API: named fields set, every other field Off, other settings kept', async () => {
    const fake = new FakeLogto();
    fake.accountCenter.enabled = true;
    fake.accountCenter.fields = { name: 'Edit', email: 'ReadOnly', futureField: 'Edit' };
    fake.accountCenter.deleteAccountUrl = 'https://example.test/delete';
    const config = loadConfig('accountCenter:\n  enabled: false\n  fields:\n    customData: Edit\n');
    const first = await run(fake, config, { apply: true });
    const text = first.lines.join('\n');
    assert.match(text, /~ account API: turn off; fields customData Edit, email Off, futureField Off, name Off/);
    assert.equal(fake.accountCenter.enabled, false);
    assert.equal(fake.accountCenter.fields.customData, 'Edit');
    for (const k of [...ACCOUNT_FIELDS, 'futureField']) {
      if (k !== 'customData') assert.equal(fake.accountCenter.fields[k], 'Off', k);
    }
    assert.equal(fake.accountCenter.deleteAccountUrl, 'https://example.test/delete', 'settings not in the file stay');
    const before = fake.writes().length;
    const second = await run(fake, config, { apply: true });
    assert.equal(second.changes, 0, second.lines.join('\n'));
    assert.equal(fake.writes().length, before);
  });

  test('account API: an unset field counts as Off', async () => {
    const fake = new FakeLogto(); // seeded: off, fields {}
    const result = await run(fake, loadConfig('accountCenter:\n  enabled: false\n'), { apply: true });
    assert.equal(result.changes, 0, result.lines.join('\n'));
    assert.deepEqual(fake.writes(), []);
  });

  test('account API: check mode writes nothing; a file without it never asks', async () => {
    const fake = new FakeLogto();
    const checked = await run(fake, loadConfig('accountCenter:\n  enabled: true\n  fields: {customData: Edit}\n'));
    assert.match(checked.lines.join('\n'), /~ account API: turn on; fields customData Edit/);
    assert.deepEqual(fake.writes(), []);
    const other = new FakeLogto();
    await run(other, loadConfig(SAMPLE), { apply: true });
    assert.ok(!other.calls.some((c) => c.includes('/account-center')), other.calls.join('\n'));
  });

  test('sign-in page texts: added, changed whole per language, others listed and kept', async () => {
    const fake = new FakeLogto();
    fake.customPhrases.push({ tenantId: 'default', id: 'phr1', languageTag: 'de', translation: { action: { sign_in: 'Anmelden' } } });
    fake.customPhrases.push({ tenantId: 'default', id: 'phr2', languageTag: 'en', translation: { action: { sign_in: 'Old' }, description: { enter_passcode: 'Old text' } } });
    const config = loadConfig('customPhrases:\n  en:\n    description:\n      enter_passcode: "Sent to {{target}}. Check Spam."\n  id-ID:\n    description:\n      enter_passcode: "Dikirim ke {{target}}."\n');
    const checked = await run(fake, config);
    const text = checked.lines.join('\n');
    assert.match(text, /~ sign-in page texts en: description\.enter_passcode, action\.sign_in/);
    assert.match(text, /\+ sign-in page texts id-ID: description\.enter_passcode/);
    assert.match(text, /left as they are: sign-in page texts de/);
    assert.doesNotMatch(text, /Check Spam|Dikirim/, 'texts are not printed');
    assert.deepEqual(fake.writes(), []);

    await run(fake, config, { apply: true });
    assert.deepEqual(fake.writes(), ['PUT /api/custom-phrases/en', 'PUT /api/custom-phrases/id-ID']);
    assert.deepEqual(fake.customPhrases.find((x) => x.languageTag === 'en').translation, { description: { enter_passcode: 'Sent to {{target}}. Check Spam.' } });
    assert.equal(fake.customPhrases.find((x) => x.languageTag === 'id-ID').translation.description.enter_passcode, 'Dikirim ke {{target}}.');
    assert.deepEqual(fake.customPhrases.find((x) => x.languageTag === 'de').translation, { action: { sign_in: 'Anmelden' } });

    const again = await run(fake, config, { apply: true });
    assert.equal(again.changes, 0, again.lines.join('\n'));
    const other = new FakeLogto();
    await run(other, loadConfig(SAMPLE), { apply: true });
    assert.ok(!other.calls.some((c) => c.includes('/custom-phrases')), 'a file without texts never asks');
  });

  test('sign-in page texts: Logto refusing a language tag or key stops with its code only', async () => {
    for (const [yaml, code] of [
      ['customPhrases:\n  id:\n    description: {enter_passcode: "Kode untuk member@example.com"}\n', /PUT \/custom-phrases\/id: Logto answered 400 guard\.invalid_input/],
      ['customPhrases:\n  en:\n    descriptions: {enter_passcode: x}\n', /Logto answered 422 localization\.invalid_translation_structure/],
    ]) {
      const fake = new FakeLogto();
      await assert.rejects(run(fake, loadConfig(yaml), { apply: true }), (error) => {
        assert.match(error.message, code);
        assert.doesNotMatch(error.message, /member@example\.com/);
        return true;
      });
    }
  });

  test('code emails: three placed under the fallback language, texts never printed, then nothing changes', async () => {
    const fake = new FakeLogto();
    fake.sie.languageInfo.fallbackLanguage = 'en';
    // Others are listed and kept: another language, and a type the file does not own.
    fake.emailTemplates.push({ tenantId: 'default', id: 'eml1', languageTag: 'de', templateType: 'SignIn', details: { subject: 'Code', content: 'Ihr Code {{code}}' } });
    fake.emailTemplates.push({ tenantId: 'default', id: 'eml2', languageTag: 'en', templateType: 'ForgotPassword', details: { subject: 'Reset', content: '{{code}}' } });
    fake.emailTemplates.push({ tenantId: 'default', id: 'eml3', languageTag: 'en', templateType: 'Generic', details: { subject: 'Old', content: 'Old {{code}}', contentType: 'text/plain', replyTo: 'someone@example.test' } });
    const config = loadConfig('emailTemplates:\n  logoUrl: https://sso.test/ppi/brand/ppi-logo-main-email.png\n');
    const checked = await run(fake, config);
    const text = checked.lines.join('\n');
    assert.match(text, /\+ code email SignIn \(en\)\n\+ code email Register \(en\)\n~ code email Generic \(en\): content, contentType, replyTo, subject/);
    assert.match(text, /left as they are: code email SignIn \(de\); code email ForgotPassword \(en\)/);
    assert.doesNotMatch(text, /Kode|OTP|someone@/, 'texts and addresses are not printed');
    assert.deepEqual(fake.writes(), []);

    await run(fake, config, { apply: true });
    assert.deepEqual(fake.writes(), ['PUT /api/email-templates', 'PUT /api/email-templates', 'PUT /api/email-templates']);
    for (const type of CODE_EMAIL_TYPES) {
      const t = fake.emailTemplates.find((x) => x.languageTag === 'en' && x.templateType === type);
      assert.deepEqual(t.details, renderCodeEmail(type, config.emailTemplates), type);
    }
    assert.equal(fake.emailTemplates.find((x) => x.id === 'eml3').details.replyTo, undefined, 'the file owns Generic whole');
    assert.equal(fake.emailTemplates.find((x) => x.id === 'eml1').details.content, 'Ihr Code {{code}}');
    assert.equal(fake.emailTemplates.length, 5);

    const again = await run(fake, config, { apply: true });
    assert.equal(again.changes, 0, again.lines.join('\n'));
    const other = new FakeLogto();
    await run(other, loadConfig(SAMPLE), { apply: true });
    assert.ok(!other.calls.some((c) => c.includes('/email-templates')), 'a file without code emails never asks');
  });

  test('code emails follow the fallback language, also one the file changes in the same run', async () => {
    const fake = new FakeLogto();
    fake.sie.languageInfo.fallbackLanguage = 'id';
    await run(fake, loadConfig('emailTemplates:\n  logoUrl: https://sso.test/l.png\n'), { apply: true });
    assert.deepEqual(fake.emailTemplates.map((t) => `${t.templateType} ${t.languageTag}`), ['SignIn id', 'Register id', 'Generic id']);
    const moved = new FakeLogto();
    const result = await run(moved, loadConfig('signInExperience:\n  languageInfo: {fallbackLanguage: id}\nemailTemplates:\n  logoUrl: https://sso.test/l.png\n'), { apply: true });
    assert.match(result.lines.join('\n'), /~ sign-in experience: languageInfo\n\+ code email SignIn \(id\)/);
    assert.deepEqual(moved.writes(), ['PATCH /api/sign-in-exp', 'PUT /api/email-templates', 'PUT /api/email-templates', 'PUT /api/email-templates']);
    const none = new FakeLogto();
    delete none.sie.languageInfo;
    await assert.rejects(run(none, loadConfig('emailTemplates:\n  logoUrl: https://sso.test/l.png\n'), { apply: true }), /no fallback language/);
    assert.deepEqual(none.writes(), []);
  });

  test('account API: email Edit is allowed and applied', async () => {
    const fake = new FakeLogto();
    const result = await run(fake, loadConfig('accountCenter:\n  enabled: true\n  fields: {customData: Edit, email: Edit}\n'), { apply: true });
    assert.match(result.lines.join('\n'), /~ account API: turn on; fields customData Edit, email Edit/);
    assert.equal(fake.accountCenter.fields.email, 'Edit');
    assert.equal(fake.accountCenter.fields.password, 'Off');
  });

  test('the logo and custom CSS of the repo file are applied, then nothing changes', async () => {
    const fake = new FakeLogto();
    fake.sie.customCss = null;
    const { signInExperience } = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));
    const config = loadConfig(`signInExperience:\n${['branding', 'customCss'].map((k) => `  ${k}: ${JSON.stringify(signInExperience[k])}\n`).join('')}`);
    const result = await run(fake, config, { apply: true });
    assert.match(result.lines.join('\n'), /~ sign-in experience: branding, customCss/);
    assert.equal(fake.sie.branding.logoUrl, 'https://sso.ppiirlandia.com/ppi/brand/ppi-logo-main.svg');
    assert.equal(fake.sie.branding.darkFavicon, 'https://sso.ppiirlandia.com/ppi/brand/ppi-8bit-sky-blue.svg');
    assert.equal(fake.sie.customCss, signInExperience.customCss);
    assert.equal((await run(fake, config)).changes, 0);
  });

  test('a sign-in URL left empty in Logto matches an empty value', async () => {
    const fake = new FakeLogto();
    fake.sie.termsOfUseUrl = '';
    const config = loadConfig("signInExperience:\n  termsOfUseUrl: ''\n");
    assert.equal((await run(fake, config)).changes, 0);
  });

  const HOOKS = 'hooks:\n  - name: Panel alert\n    events: [User.Data.Updated]\n    url: https://it.ppiirlandia.com/hooks/logto\n    enabled: true\n';

  test('webhooks: created with Logto making the key, then nothing changes; the key is never printed', async () => {
    const fake = new FakeLogto();
    const result = await run(fake, loadConfig(HOOKS), { apply: true });
    const text = result.lines.join('\n');
    assert.match(text, /\+ webhook "Panel alert" \(User\.Data\.Updated to https:\/\/it\.ppiirlandia\.com\/hooks\/logto\)/);
    assert.equal(fake.hooks.length, 1);
    assert.deepEqual(fake.hooks[0].events, ['User.Data.Updated']);
    assert.deepEqual(fake.hooks[0].config, { url: 'https://it.ppiirlandia.com/hooks/logto' });
    assert.equal(fake.hooks[0].enabled, true);
    assert.ok(!text.includes(HOOK_KEY));
    assert.equal((await run(fake, loadConfig(HOOKS))).changes, 0);
    assert.deepEqual(fake.writes(), ['POST /api/hooks']);
  });

  test('webhooks: events, url and on/off changed in place; headers and key kept; others listed', async () => {
    const fake = new FakeLogto();
    fake.hooks.push(
      { id: 'hk1', name: 'Panel alert', event: 'PostRegister', events: [], config: { url: 'https://old.ppiirlandia.com/x', headers: { 'x-extra': 'kept' } }, signingKey: `${HOOK_KEY}old`, enabled: false },
      { id: 'hk2', name: 'Console hook', event: null, events: ['PostSignIn'], config: { url: 'https://x.ppiirlandia.com/' }, signingKey: `${HOOK_KEY}other`, enabled: true },
    );
    const result = await run(fake, loadConfig(HOOKS), { apply: true });
    const text = result.lines.join('\n');
    assert.match(text, /~ webhook "Panel alert": events, url, enabled/);
    assert.match(text, /Not in logto\.yaml, left as they are: .*webhook "Console hook"/);
    assert.deepEqual(fake.hooks[0], { id: 'hk1', name: 'Panel alert', event: null, events: ['User.Data.Updated'], config: { url: 'https://it.ppiirlandia.com/hooks/logto', headers: { 'x-extra': 'kept' } }, signingKey: `${HOOK_KEY}old`, enabled: true });
    assert.equal(fake.hooks[1].enabled, true, 'a webhook not in the file is left alone');
    assert.ok(!text.includes(HOOK_KEY));
    assert.equal((await run(fake, loadConfig(HOOKS))).changes, 0);
  });

  test('webhooks: a file without them never asks Logto for them', async () => {
    const fake = new FakeLogto();
    await run(fake, loadConfig(SAMPLE));
    assert.ok(!fake.calls.some((c) => c.includes('/hooks')));
  });
});

describe('sync refuses conflicts before changing anything', () => {
  const conflict = async (fake, text, expected) => {
    await assert.rejects(run(fake, loadConfig(text), { apply: true }), expected);
    assert.deepEqual(fake.writes(), []);
  };

  test('its own app', async () => {
    await conflict(new FakeLogto(), `${SAMPLE}\n  - {name: ppi-config-ci, type: SPA, redirectUris: [], postLogoutRedirectUris: []}\n`, /cannot manage itself/);
  });
  test('removing its own app or another machine-to-machine app', async () => {
    await conflict(new FakeLogto(), 'remove:\n  applications: [ppi-config-ci]\n', /machine-to-machine app/);
    const fake = new FakeLogto();
    fake.addApp({ name: 'Other robot', type: 'MachineToMachine', oidcClientMetadata: {} });
    await conflict(fake, 'remove:\n  applications: [Other robot]\n', /machine-to-machine app/);
  });
  test('a machine-to-machine role', async () => {
    await conflict(new FakeLogto(), 'roles:\n  - {name: Logto Management API access, description: x}\n', /machine-to-machine role/);
    await conflict(new FakeLogto(), 'remove:\n  roles: [Logto Management API access]\n', /machine-to-machine role/);
  });
  test('an app of another type', async () => {
    const fake = new FakeLogto();
    fake.addApp({ name: 'Example dashboard', type: 'Traditional', oidcClientMetadata: {} });
    await conflict(fake, SAMPLE, /cannot change an app's type/);
  });
  test('two apps with the same name in Logto', async () => {
    const fake = new FakeLogto();
    fake.addApp({ name: 'Example dashboard', type: 'SPA', oidcClientMetadata: {} });
    fake.addApp({ name: 'Example dashboard', type: 'SPA', oidcClientMetadata: {} });
    await conflict(fake, SAMPLE, /2 applications named/);
  });
  test('a new role without a description', async () => {
    await conflict(new FakeLogto(), 'roles:\n  - {name: newcomer}\n', /give it a description/);
  });
  test('two webhooks with the same name in Logto', async () => {
    const fake = new FakeLogto();
    for (const id of ['hk1', 'hk2']) fake.hooks.push({ id, name: 'Panel alert', event: null, events: ['PostSignIn'], config: { url: 'https://it.ppiirlandia.com/' }, signingKey: 'k', enabled: true });
    await conflict(fake, 'hooks:\n  - {name: Panel alert, events: [User.Data.Updated], url: "https://it.ppiirlandia.com/hooks/logto", enabled: true}\n', /2 webhooks named "Panel alert"/);
  });
  test('an IT panel permission on any role but it (MEM-15)', async () => {
    const fake = new FakeLogto();
    const panel = fake.addResource('PPI IT panel', IT_PANEL_API, ['it:panel']);
    fake.addRole('board', [panel.scopes[0].id], { description: 'Example board' });
    await conflict(fake, SAMPLE, /role "board" has the IT panel permission it:panel/);
    const fake2 = new FakeLogto();
    const apps = fake2.addResource('PPI Platform apps', 'https://platform.ppiirlandia.com/apps', ['app:it']);
    fake2.addRole('student', [apps.scopes[0].id], { description: 'Example students' });
    await conflict(fake2, SAMPLE, /role "student" has the IT panel permission app:it/);
  });
});

describe('command line and secrets', () => {
  test('missing settings exit 2 without calling Logto', async () => {
    for (const env of [{}, { ...ENV, LOGTO_ENDPOINT: 'http://evil.example.com' }, { ...ENV, LOGTO_CONFIG_APP_SECRET: 'short' }, { ...ENV, LOGTO_CONFIG_APP_ID: 'bad id!' }]) {
      const r = await cli(['--check'], { env });
      assert.equal(r.code, 2, r.all);
      assert.equal(r.fake.calls.length, 0);
    }
  });

  test('a bad file exits 2 and changes nothing', async () => {
    const path = await file('bad.yaml', 'users: []\n');
    const r = await cli(['--apply', '--file', path]);
    assert.equal(r.code, 2);
    assert.match(r.err, /not valid/);
    assert.equal(r.fake.calls.length, 0);
  });

  test('an unreadable file exits 2', async () => {
    const r = await cli(['--validate', '--file', join(dir, 'missing.yaml')]);
    assert.equal(r.code, 2);
  });

  test('bad usage exits 2', async () => {
    assert.equal((await cli(['--apply', '--check'])).code, 2);
    assert.equal((await cli(['--force'])).code, 2);
  });

  test('apply prints changes and never the secret or token', async () => {
    const path = await file('good.yaml', SAMPLE);
    const r = await cli(['--apply', '--file', path]);
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, /Applied \d+ change\(s\)/);
    assert.ok(!r.all.includes(APP_SECRET));
    assert.ok(!r.all.includes(TOKEN));
    assert.ok(!r.all.includes('new-app-secret'), 'new app secrets are never printed');
    assert.ok(!r.all.includes('member@example.com'), 'role members are never printed');
    const again = await cli(['--check', '--file', path], { fake: r.fake });
    assert.match(again.out, /No changes/);
  });

  test('a wrong secret exits 1 and prints no secret', async () => {
    const wrong = 'wrong-secret-abcdefghijklmnop';
    const r = await cli(['--check'], { env: { ...ENV, LOGTO_CONFIG_APP_SECRET: wrong } });
    assert.equal(r.code, 1);
    assert.match(r.err, /refused the config app's sign-in: 401 invalid_client/);
    assert.ok(!r.all.includes(wrong));
    assert.ok(!r.all.includes(APP_SECRET), 'Logto error text is not printed');
  });

  test('a Logto error shows only its code, never its message', async () => {
    const fake = new FakeLogto();
    fake.failOn = 'POST /api/resources';
    const path = await file('good2.yaml', SAMPLE);
    const r = await cli(['--apply', '--file', path], { fake });
    assert.equal(r.code, 1);
    assert.match(r.err, /stopped after 0 of \d+ changes: POST \/resources: Logto answered 500 unexpected/);
    assert.ok(!r.all.includes(APP_SECRET));
    assert.ok(!r.all.includes(TOKEN));
    assert.ok(!r.all.includes('member@example.com'));
  });

  test('waits for a cold Logto, then gives up after the wait time', async () => {
    const fake = new FakeLogto();
    fake.tokenFailures = 3;
    const path = await file('good3.yaml', SAMPLE);
    const r = await cli(['--check', '--file', path], { fake, wakeMs: 2000 });
    assert.equal(r.code, 0, r.all);
    assert.equal(fake.calls.filter((c) => c.startsWith('POST /oidc/token')).length, 4);

    const cold = new FakeLogto();
    cold.tokenFailures = 1000;
    const r2 = await cli(['--check', '--file', path], { fake: cold, wakeMs: 300 });
    assert.equal(r2.code, 1);
    assert.match(r2.err, /did not answer within/);
  });

  test('no answer at all is a clear error', async () => {
    const path = await file('good4.yaml', SAMPLE);
    const out = [];
    const err = [];
    const code = await main(['--check', '--file', path], ENV, {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      fetchImpl: async () => {
        throw new Error(`ECONNREFUSED ${APP_SECRET}`);
      },
      wakeMs: 200,
    });
    assert.equal(code, 1);
    assert.ok(![...out, ...err].join('\n').includes(APP_SECRET));
  });
});
