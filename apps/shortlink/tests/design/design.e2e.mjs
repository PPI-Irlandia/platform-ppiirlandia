// Design check of the link shortener (design guideline section 10): every
// screen of the editor and the public 404 page at 360, 768 and 1280 px, in
// light and dark, with a screenshot of each in $SCREENSHOTS. The same checks
// as the platform's (tests/signin/signin.e2e.mjs, test E): page background,
// no sideways scrolling, the official logo (loaded, at least 40 px, alt "PPI
// Irlandia"), the theme button's words, the fonts from /ui/fonts, and a
// visible focus ring in the focus colour on the first Tab press.
//
// Runs the real server (server/server.js) in this process with made-up
// accounts and links in memory (tests/unit/fakes.js) and a tiny stand-in for
// Logto that hands out test tokens. No database, no Docker, no real data.
// Needs Chrome (CHROME or google-chrome on the path) and "npm run build"
// first (dist/app.js).
//
//   npm run build && SCREENSHOTS=/tmp/shots npm run design
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { Browser, sleep } from '../../../../tests/signin/browser.mjs';
import { loadAssets } from '../../server/assets.js';
import { createLinks } from '../../server/links.js';
import { createApp } from '../../server/server.js';
import { fakeStore, SETTINGS, token, verify } from '../unit/fakes.js';

const root = new URL('../../', import.meta.url);
const files = {
  html: readFileSync(new URL('web/index.html', root)),
  notFound: readFileSync(new URL('web/not-found.html', root)),
  css: readFileSync(new URL('web/style.css', root)),
  js: readFileSync(new URL('dist/app.js', root)), // "npm run build" first
  favicon: readFileSync(new URL('../../assets/brand/ppi-8bit-sky-blue.svg', root)),
};
const assets = loadAssets(new URL('../../assets/ui/', root), new URL('../../assets/brand/', root));

// Made-up accounts: the refresh token "fake-refresh-<account>" gets an access
// token for that account; "fake-refresh-down" gets 503 (Logto unreachable).
const EMPTY = 'fakedesign01';
const OWNER = 'fakedesign02';
const DOWN = 'down';

const listen = (server) => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
});

/** Logto's discovery document and token endpoint, nothing else. */
function fakeLogto() {
  const server = createServer((req, res) => {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type' };
    const json = (status, value) => {
      res.writeHead(status, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(value));
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return;
    }
    const { pathname } = new URL(req.url, 'http://logto.invalid');
    if (pathname === '/oidc/.well-known/openid-configuration') {
      const base = `http://${req.headers.host}/oidc`;
      json(200, {
        issuer: SETTINGS.issuer,
        authorization_endpoint: `${base}/auth`,
        token_endpoint: `${base}/token`,
        userinfo_endpoint: `${base}/me`,
        end_session_endpoint: `${base}/session/end`,
        revocation_endpoint: `${base}/token/revocation`,
        jwks_uri: `${base}/jwks`,
      });
      return;
    }
    if (pathname === '/oidc/token' && req.method === 'POST') {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', async () => {
        const refresh = new URLSearchParams(Buffer.concat(chunks).toString()).get('refresh_token') ?? '';
        const account = refresh.replace(/^fake-refresh-/, '');
        if (account === DOWN) return json(503, { error: 'temporarily_unavailable' });
        if (!/^fakedesign\d\d$/.test(account)) return json(400, { error: 'invalid_grant' });
        return json(200, { access_token: await token(account), token_type: 'Bearer', expires_in: 600, scope: 'app:shortlink' });
      });
      return;
    }
    json(404, { error: 'not_found' });
  });
  return server;
}

/** The real app on its own port, with the made-up store. */
async function startApp(store, overrides = {}) {
  let app;
  const server = createServer((req, res) => app(req, res));
  const url = await listen(server);
  const settings = { ...SETTINGS, logtoEndpoint: LOGTO, publicUrl: url, publicHost: new URL(url).host, ...overrides };
  app = createApp({
    settings,
    verify: settings.appId ? verify : null,
    store,
    links: createLinks({ store, ownHost: settings.publicHost }),
    files,
    assets,
    log: () => {},
  });
  return { server, url };
}

let LOGTO;
let logto;
let APP;
let NOT_READY;
const servers = [];
let browser;

before(async () => {
  logto = fakeLogto();
  LOGTO = await listen(logto);
  const store = fakeStore();
  const day = 24 * 60 * 60 * 1000;
  const now = Date.now();
  store.add('rapat-umum', 'https://example.test/agenda/rapat-umum-desember', OWNER, { createdAt: now - 3 * day, clicks: 42 });
  store.add('formulir', 'https://forms.example.test/d/e/1FAKEfakeFAKEfakeFAKEfakeFAKEfake/viewform?usp=sf_link', OWNER, { createdAt: now - 10 * day, clicks: 7 });
  store.add('spam-lama', 'https://example.test/promo', OWNER, { createdAt: now - 30 * day, clicks: 0, disabledAt: now - day });
  const app = await startApp(store);
  APP = app.url;
  servers.push(app.server);
  // Before the admin has set SHORTLINK_APP_ID: "not ready".
  const notReady = await startApp(fakeStore(), { appId: '' });
  NOT_READY = notReady.url;
  servers.push(notReady.server);
  browser = await Browser.start({ domain: 'design.test', origins: [APP, NOT_READY] });
});

after(async () => {
  await browser?.close();
  for (const server of [...servers, logto]) server?.close();
});

// ------------------------------------------------------------- checks --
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
  return { tag: el.tagName, style: style.outlineStyle, width: parseFloat(style.outlineWidth), color: style.outlineColor, visible: el.matches(':focus-visible') };
})()`;

/** No focus, and the Tab key starts again at the top of the page (Chrome
 * otherwise goes on from the last focused element, such as the link field
 * the page focuses when it opens). The first Tab then reaches the logo link,
 * or the first button of an open dialog. */
const BLUR = `(() => {
  if (document.activeElement) document.activeElement.blur();
  // In an open dialog the rest of the page is inert: start in the dialog.
  const top = document.querySelector('dialog[open]') || document.documentElement;
  top.setAttribute('tabindex', '-1');
  top.focus({ preventScroll: true });
  top.blur();
  top.removeAttribute('tabindex');
  window.scrollTo(0, 0);
  return true;
})()`;

const dir = process.env.SCREENSHOTS || mkdtempSync(path.join(tmpdir(), 'ppi-design-shortlink-'));
mkdirSync(dir, { recursive: true });
const shots = [];

/** Each width and theme: screenshot, then the measurable checks. `noJs`:
 * the 404 page, which follows the device (data-theme="auto") and has no
 * theme button. */
async function checkScreen(t, tab, name, { noJs = false } = {}) {
  await tab.front();
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      const where = `${name} ${width}px ${theme}`;
      await tab.view(width, theme);
      await sleep(400);
      await tab.eval(BLUR);
      const file = `${name}-${width}-${theme}.png`;
      await tab.screenshot(path.join(dir, file));
      shots.push(file);
      const m = await tab.eval(MEASURE);
      assert.equal(m.theme, noJs ? 'auto' : theme, `${where}: follows the device setting`);
      assert.equal(m.bg, BG[theme], `${where}: page background token`);
      assert.ok(m.sideways <= 0, `${where}: ${m.sideways}px sideways scrolling`);
      assert.ok(m.logo, `${where}: the official logo in the header`);
      assert.equal(m.logo.src, '/brand/ppi-logo-main.svg', where);
      assert.equal(m.logo.alt, 'PPI Irlandia', where);
      assert.ok(m.logo.loaded, `${where}: the logo loads (CSP, route)`);
      assert.ok(m.logo.height >= 40, `${where}: logo ${m.logo.height}px high, at least 40`);
      if (noJs) assert.equal(m.toggle, null, `${where}: no theme button without JavaScript`);
      else assert.equal(m.toggle, THEME_LABEL[theme], `${where}: theme button label`);
      for (const font of ['Inter 400', 'DM Sans 700']) {
        assert.ok(m.fonts.includes(font), `${where}: ${font} loaded from /ui/fonts (loaded: ${m.fonts.join(', ')})`);
      }
      await tab.pressTab();
      const f = await tab.eval(FOCUSED);
      assert.ok(f, `${where}: the Tab key reaches the page`);
      assert.ok(f.visible && f.style !== 'none' && f.width >= 2, `${where}: visible focus on ${f.tag} (${f.style} ${f.width}px)`);
      assert.equal(f.color, FOCUS[theme], `${where}: focus ring colour token`);
    }
  }
  t.diagnostic(`${name}: ${WIDTHS.length * THEMES.length} screenshots`);
}

const visible = (id) => `(() => { const el = document.getElementById('${id}'); return !!el && !el.hidden && el.getClientRects().length > 0; })()`;

/** A tab on `origin` with browser storage as after a sign-in of `account`
 * (or none: `account` null), then `page` opens. `session`: this tab's
 * sessionStorage for signin.js. */
async function openAs(person, origin, page, account, session = null) {
  const tab = await person.open(`${origin}/style.css`);
  await tab.waitFor(`location.href === ${JSON.stringify(`${origin}/style.css`)} && document.readyState === 'complete'`, 'blank start page');
  const app = SETTINGS.appId;
  await tab.eval(`(() => {
    localStorage.clear();
    sessionStorage.clear();
    ${account ? `
    localStorage.setItem('logto:${app}:idToken', 'fake-id-token');
    localStorage.setItem('logto:${app}:refreshToken', 'fake-refresh-${account}');
    localStorage.setItem('ppi-shortlink:scopes', 'openid profile app:shortlink');` : ''}
    ${session ? `sessionStorage.setItem('ppi-shortlink:signin', ${JSON.stringify(JSON.stringify(session))});` : ''}
    return true;
  })()`);
  await tab.go(`${origin}${page}`);
  return tab;
}

/** Fills in the form and sends it, as a member would. */
const submit = (target, code = '') => `(() => {
  document.getElementById('target').value = ${JSON.stringify(target)};
  document.getElementById('code').value = ${JSON.stringify(code)};
  document.getElementById('make').requestSubmit();
  return true;
})()`;

// -------------------------------------------------------------- tests --
test('design: every screen of the link shortener at 360/768/1280 px in both themes', { timeout: 15 * 60_000 }, async (t) => {
  // A member with no links yet.
  let person = await browser.person();
  let tab = await openAs(person, APP, '/', EMPTY);
  await tab.waitFor(`${visible('app')} && ${visible('list-empty')}`, 'editor-empty');
  await checkScreen(t, tab, 'editor-empty');
  await person.close();

  // A member with links, one disabled by the IT team.
  person = await browser.person();
  tab = await openAs(person, APP, '/', OWNER);
  await tab.waitFor(`${visible('app')} && document.querySelectorAll('#list li').length === 3`, 'editor-list');
  assert.ok(await tab.eval("document.querySelector('#list .badge').textContent === 'Dinonaktifkan oleh tim IT'"), 'the disabled badge has words');
  assert.ok(await tab.eval("!!document.querySelector('#list .badge .icon-warning')"), 'and an icon');
  await checkScreen(t, tab, 'editor-list');

  // A link that is not http(s): the error under the field.
  await tab.eval(submit('ftp://example.test/berkas'));
  await tab.waitFor(`${visible('target-error')} && document.getElementById('target').getAttribute('aria-invalid') === 'true'`, 'editor-error-link');
  assert.equal(await tab.eval("document.querySelector('#target-error .field-error-text').textContent"), 'Link harus diawali http:// atau https://.');
  await checkScreen(t, tab, 'editor-error-link');

  // A code that is taken: the server's answer under the code field.
  await tab.eval(submit('https://example.test/baru', 'rapat-umum'));
  await tab.waitFor(`${visible('code-error')} && !${visible('target-error')}`, 'editor-error-code');
  assert.equal(await tab.eval("document.querySelector('#code-error .field-error-text').textContent"), 'Kode ini sudah dipakai. Pilih kode lain.');
  await checkScreen(t, tab, 'editor-error-code');

  // A new link: the result card.
  await tab.eval(submit('https://example.test/agenda/kumpul-akhir-tahun', 'kumpul-tahunan'));
  await tab.waitFor(`${visible('result')} && !${visible('code-error')} && document.querySelectorAll('#list li').length === 4`, 'editor-result');
  await checkScreen(t, tab, 'editor-result');

  // Delete: the confirm dialog, then the status line.
  await tab.eval("document.querySelector('#list li .entry-actions button:last-child').click(), true");
  await tab.waitFor("document.getElementById('confirm').open", 'editor-confirm');
  await checkScreen(t, tab, 'editor-confirm');
  await tab.eval("document.getElementById('confirm-yes').click(), true");
  await tab.waitFor("!document.getElementById('confirm').open && document.getElementById('status').dataset.kind === 'success' && document.querySelectorAll('#list li').length === 3", 'editor-removed');
  await checkScreen(t, tab, 'editor-removed');

  // Search without a match.
  await tab.eval("(() => { const s = document.getElementById('search'); s.value = 'tidak-ada-yang-cocok'; s.dispatchEvent(new Event('input')); return true; })()");
  await tab.waitFor(`${visible('list-empty')} && document.getElementById('list-empty').textContent === 'Tidak ada link yang cocok.'`, 'editor-nomatch');
  await checkScreen(t, tab, 'editor-nomatch');
  await person.close();

  // Signed out, and this tab went to Logto less than a minute ago without
  // getting in: the sign-in button.
  person = await browser.person();
  tab = await openAs(person, APP, '/', null, { at: Date.now() });
  await tab.waitFor("!!document.querySelector('#gate .btn') && document.querySelector('#gate .btn').textContent === 'Masuk dengan akun PPI'", 'gate-signin');
  await checkScreen(t, tab, 'gate-signin');
  await person.close();

  // Logto unreachable: an error with an icon and words.
  person = await browser.person();
  tab = await openAs(person, APP, '/', DOWN);
  await tab.waitFor("!!document.querySelector('#gate [data-kind=\"error\"]')", 'gate-error');
  assert.equal(await tab.eval("document.querySelector('#gate [role=\"alert\"]').textContent"), 'Layanan masuk sedang tidak tersedia. Coba lagi nanti.');
  await checkScreen(t, tab, 'gate-error');
  await person.close();

  // Not set up yet: information and the way back to the platform.
  person = await browser.person();
  tab = await openAs(person, NOT_READY, '/', null);
  await tab.waitFor("!!document.querySelector('#gate [data-kind=\"info\"]') && !!document.querySelector('#gate a.btn')", 'gate-notready');
  await checkScreen(t, tab, 'gate-notready');
  await person.close();

  // The public 404 page (unknown short link): no JavaScript.
  person = await browser.person();
  tab = await person.open(`${APP}/tidak-ada-link-ini`);
  await tab.waitFor("document.readyState === 'complete' && !!document.querySelector('h1')", 'not-found');
  assert.equal(await tab.eval("document.querySelector('h1').textContent"), 'Link tidak ditemukan.');
  await checkScreen(t, tab, 'not-found', { noJs: true });
  await person.close();

  t.diagnostic(`${shots.length} screenshots in ${dir}`);
  assert.equal(shots.length, 12 * WIDTHS.length * THEMES.length);
});
