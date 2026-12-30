#!/usr/bin/env node
// Every screen of Blast Mail in headless Chrome, for test_66 in
// test_blast.py: home, compose (with its errors, recipients check,
// member list, {nama} warning and preview), the confirm dialog, progress, the stop list and the sign-in
// messages, signed in as made-up members through Logto's own sign-in page, at
// the guideline's 360, 768 and 1280 px in the light and the dark device
// setting, as the checklist of docs/design.md section 10 can measure them
// (the same checks as apps/tree/tests/e2e/screens.mjs), plus the note under
// the editor that Blast Mail takes no attachments. This script measures;
// test_66 checks. No packages: Chrome's DevTools protocol over Node's own
// WebSocket, like tests/signin/browser.mjs and apps/sso/tests/render_check.mjs.
// Nothing here sends an email: the confirm screen stops at the dialog.
//
//   node screens.mjs plan.json > result.json
//   node screens.mjs --chrome     (prints the Chrome it would use; exit 3 if none)
//
// plan.json (written by test_66, made-up values only):
//   { "proxy": { "blast.test:8080": 18590, "sso.test:8080": 18580 },  // host -> local port
//     "app": "http://blast.test:8080", "sso": "http://sso.test:8080",
//     "dir": "/tmp/shots", "widths": [360, 768, 1280], "themes": ["light", "dark"],
//     "people": [{ "user": { "username": "...", "password": "..." } | null,
//                  "screens": [{ "name": "compose", "path": "/", "ready": "<js>",
//                                "action": "<js>" | null, "after": "<js>" | null,
//                                "logo": ".site-header .brand img" }],
//                  "toggle": { "path": "/", "ready": "<js>" } | null }] }
//
// The test hosts are reached through a tiny local proxy (the app and Logto
// listen on different local ports behind the same *.test:8080 names). Prints
// { "screens": { "<name>": [{ width, theme, file, measure, focus }] },
//   "toggle": { ... } } as JSON. Screenshots: <name>-<width>-<theme>.png.
// "Leave this page?" questions (a compose screen with unsaved changes) are
// answered "leave", as the next screen opens.
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const js = (value) => JSON.stringify(value);

function findChrome() {
  const names = process.env.CHROME ? [process.env.CHROME] : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
  for (const name of names) {
    try {
      execFileSync(name, ['--version'], { stdio: 'ignore', timeout: 20_000 });
      return name;
    } catch {
      // try the next one
    }
  }
  return undefined;
}

/** One DevTools connection; send() with a sessionId talks to one tab. */
class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.nextId = 1;
    this.pending = new Map();
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.method === 'Page.javascriptDialogOpening') {
        // beforeunload or window.confirm (unsaved changes): leave.
        this.send('Page.handleJavaScriptDialog', { accept: true }, msg.sessionId).catch(() => {});
        return;
      }
      const waiter = msg.id && this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(`${waiter.method}: ${msg.error.message}`));
      else waiter.resolve(msg.result);
    });
  }

  open() {
    return new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', () => reject(new Error('could not connect to Chrome')), { once: true });
    });
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject, method }));
  }
}

class Tab {
  constructor(cdp, targetId, sessionId) {
    this.cdp = cdp;
    this.targetId = targetId;
    this.sessionId = sessionId;
  }

  send(method, params) {
    return this.cdp.send(method, params, this.sessionId);
  }

  /** Runs `expression` in the page (awaits a promise) and returns its value. */
  async eval(expression) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true,
    });
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description?.split('\n')[0] ?? exceptionDetails.text);
    }
    return result.value;
  }

  /** Waits until `expression` is truthy in the page; returns its value. */
  async waitFor(expression, what, timeoutMs = 90_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        const value = await this.eval(expression);
        if (value) return value;
      } catch {
        // between two pages: no document to ask yet
      }
      if (Date.now() > deadline) {
        const where = await this.eval('location.href').catch(() => '?');
        const text = await this.eval('document.body ? document.body.innerText.slice(0, 300) : ""').catch(() => '');
        throw new Error(`${what}: not reached in ${timeoutMs / 1000}s. At ${where}\nPage text: ${text}`);
      }
      await sleep(250);
    }
  }

  /** Opens `url` and waits for `ready` on the new page (not the old one). */
  async go(url, ready, what) {
    await this.eval('window.__screensOld = true').catch(() => {});
    await this.send('Page.navigate', { url });
    return this.waitFor(`!window.__screensOld && document.readyState === 'complete' && (${ready})`, what);
  }

  async reload(ready, what) {
    await this.eval('window.__screensOld = true');
    await this.send('Page.reload');
    return this.waitFor(`!window.__screensOld && document.readyState === 'complete' && (${ready})`, what);
  }

  /** Window `width` (CSS px, 800 high) and the device's light or dark
   * setting (prefers-color-scheme), as a phone, tablet or laptop shows it. */
  async view(width, theme) {
    this.width = width;
    await this.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width < 768 });
    await this.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
  }

  /** The whole page (not only the window) as a PNG file. The window is
   * made as tall as the page for the shot: Chrome leaves a frame from
   * another process (the sandboxed email preview) blank outside the window
   * with captureBeyondViewport. Back to 800 high afterwards. */
  async screenshot(file) {
    const { cssContentSize } = await this.send('Page.getLayoutMetrics');
    const width = this.width;
    const height = Math.ceil(cssContentSize.height);
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 768 });
    await sleep(400);
    try {
      const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
      await writeFile(file, Buffer.from(data, 'base64'));
    } finally {
      await this.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width < 768 });
      await sleep(200);
    }
  }

  /** One press of the Tab key, as a keyboard user moves the focus. */
  async pressTab() {
    for (const type of ['keyDown', 'keyUp']) {
      await this.send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    }
  }
}

/** A separate browser profile (cookies, localStorage): one member's device. */
async function person(cdp) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext');
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const tab = new Tab(cdp, targetId, sessionId);
  await tab.send('Page.enable');
  // A headless window never has the system focus: without this, focus
  // rings and :focus-visible depend on the runner.
  await tab.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  return { tab, close: () => cdp.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {}) };
}

/** Forwards Chrome's requests for the test hosts to their local ports,
 * keeping the Host header; anything else gets 502 (nothing leaves the
 * computer). */
function startProxy(map) {
  const server = http.createServer((req, res) => {
    let target;
    try {
      const u = new URL(req.url);
      if (u.protocol === 'http:' && Object.hasOwn(map, u.host)) target = { port: map[u.host], path: u.pathname + u.search };
    } catch {
      // not an absolute address
    }
    if (!target) {
      res.writeHead(502).end();
      return;
    }
    const headers = { ...req.headers };
    delete headers['proxy-connection'];
    delete headers['proxy-authorization'];
    const forward = http.request({ host: '127.0.0.1', port: target.port, method: req.method, path: target.path, headers }, (answer) => {
      res.writeHead(answer.statusCode, answer.rawHeaders);
      answer.pipe(res);
    });
    forward.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    // Chrome may cancel a request half way (a page left early).
    req.on('error', () => forward.destroy());
    res.on('error', () => forward.destroy());
    req.pipe(forward);
  });
  // No https tunnels: the test hosts are plain http. Chrome may reset such a
  // tunnel (its own background requests) before the answer: ignore that, or
  // the unhandled socket error stops the whole run.
  server.on('connect', (_req, socket) => {
    socket.on('error', () => {});
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function startChrome(chrome, proxyPort, origins) {
  const profile = await mkdtemp(path.join(tmpdir(), 'ppi-blast-screens-'));
  const proc = spawn(chrome, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    // CI runners have no user namespaces for Chrome's sandbox; this Chrome
    // opens only the local test containers.
    '--no-sandbox',
    '--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    `--proxy-server=http://127.0.0.1:${proxyPort}`,
    // The Logto SDK needs Web Crypto, which needs a secure origin.
    `--unsafely-treat-insecure-origin-as-secure=${origins.join(',')}`,
    'about:blank',
  ], { stdio: 'ignore' });
  let port;
  for (let i = 0; i < 100 && !port; i++) {
    await sleep(200);
    port = await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => undefined);
  }
  if (!port) {
    proc.kill('SIGKILL');
    throw new Error('Chrome did not start');
  }
  const [number, wsPath] = port.trim().split('\n');
  const cdp = new Cdp(`ws://127.0.0.1:${number}${wsPath}`);
  await cdp.open();
  return {
    cdp,
    async close() {
      try {
        cdp.ws.close();
      } catch {
        // already closed
      }
      proc.kill('SIGKILL');
      await sleep(300);
      await rm(profile, { recursive: true, force: true });
    },
  };
}

/** fetch() in the page (Logto's pages: same origin, its cookies). */
async function pageFetch(tab, method, pathName, body) {
  const init = body === undefined
    ? `{ method: ${js(method)}, credentials: 'same-origin' }`
    : `{ method: ${js(method)}, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: ${js(js(body))} }`;
  const res = await tab.eval(`fetch(${js(pathName)}, ${init}).then(async (r) => ({ status: r.status, text: await r.text() }))`);
  let parsed = {};
  try {
    parsed = res.text ? JSON.parse(res.text) : {};
  } catch {
    // not JSON
  }
  return { status: res.status, body: parsed };
}

async function expectFetch(tab, method, pathName, body, status) {
  const res = await pageFetch(tab, method, pathName, body);
  if (res.status !== status) throw new Error(`${method} ${pathName}: ${res.status} ${res.body.code ?? ''}`);
  return res.body;
}

/** The member types their username and password on Logto's sign-in page
 * (through Logto's Experience API, as its page does), then goes on to the
 * editor. The password is never printed. */
async function signInOnLogto(tab, sso, user) {
  await tab.waitFor(`location.origin === ${js(sso)} && location.pathname.startsWith('/sign-in') && document.readyState === 'complete'`,
    'Logto sign-in page');
  await expectFetch(tab, 'PUT', '/api/experience', { interactionEvent: 'SignIn' }, 204);
  const { verificationId } = await expectFetch(tab, 'POST', '/api/experience/verification/password', {
    identifier: { type: 'username', value: user.username }, password: user.password,
  }, 200);
  await expectFetch(tab, 'POST', '/api/experience/identification', { verificationId }, 204);
  for (let i = 0; i < 6; i++) {
    const res = await pageFetch(tab, 'POST', '/api/experience/submit');
    if (res.status === 200) {
      await tab.eval(`setTimeout(() => location.assign(${js(res.body.redirectTo)}), 0), true`);
      return;
    }
    if (res.status === 422 && res.body.code === 'session.mfa.suggest_additional_mfa') {
      await expectFetch(tab, 'POST', '/api/experience/profile/mfa/mfa-suggestion-skipped', undefined, 204);
    } else if (res.status === 422 && res.body.code === 'user.missing_mfa' && res.body.data?.skippable) {
      await expectFetch(tab, 'POST', '/api/experience/profile/mfa/mfa-skipped', undefined, 204);
    } else {
      throw new Error(`Logto refused the sign-in: ${res.status} ${res.body.code ?? ''}`);
    }
  }
  throw new Error('the sign-in did not finish');
}

/** What the checklist (guideline section 10) can measure in the page. */
const measure = (logo) => `(async () => {
  await document.fonts.ready;
  const html = document.documentElement;
  const logo = document.querySelector(${js(logo)});
  const label = document.querySelector('[data-theme-toggle] .theme-label');
  const note = document.getElementById('attach-note');
  const noteLink = note && note.querySelector('a');
  return {
    theme: html.dataset.theme ?? null,
    bg: getComputedStyle(document.body).backgroundColor,
    sideways: html.scrollWidth - window.innerWidth,
    logo: logo && { src: new URL(logo.src).pathname, alt: logo.alt, height: logo.getBoundingClientRect().height, loaded: logo.complete && logo.naturalWidth > 0, link: logo.closest('a') && logo.closest('a').href },
    toggle: label && label.textContent.trim(),
    fonts: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/["']/g, '') + ' ' + f.weight),
    scripts: document.scripts.length,
    // The note under the editor (no attachments), only while it shows.
    attachNote: note && !note.closest('[hidden]') && note.getClientRects().length > 0
      ? { text: note.textContent.replace(/\\s+/g, ' ').trim(), href: noteLink && noteLink.href, target: noteLink && noteLink.target }
      : null,
  };
})()`;

/** The element the Tab key reached, and how its focus shows. */
const FOCUSED = `(() => {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const style = getComputedStyle(el);
  return { tag: el.tagName, style: style.outlineStyle, width: parseFloat(style.outlineWidth), color: style.outlineColor, visible: el.matches(':focus-visible') };
})()`;

/** Focus back to the top of the page, so the Tab key starts at the first
 * control for every width and theme: blur() alone keeps Chrome's starting
 * point at the last focused element (and after an action, next to the
 * button it pressed), so each check would start one control further down.
 * With a dialog open, the first Tab goes into the dialog. */
const TO_TOP = `(() => {
  if (document.activeElement) document.activeElement.blur();
  const body = document.body;
  const had = body.getAttribute('tabindex');
  body.setAttribute('tabindex', '-1');
  body.focus({ preventScroll: true });
  body.blur();
  if (had === null) body.removeAttribute('tabindex');
  else body.setAttribute('tabindex', had);
  window.scrollTo(0, 0);
  return true;
})()`;

/** Each width and theme: screenshot, then the measurable checks. */
async function shoot(tab, plan, screen) {
  const out = [];
  for (const theme of plan.themes) {
    for (const width of plan.widths) {
      await tab.view(width, theme);
      await sleep(400);
      await tab.eval(TO_TOP);
      const file = `${screen.name}-${width}-${theme}.png`;
      await tab.screenshot(path.join(plan.dir, file));
      const m = await tab.eval(measure(screen.logo));
      // After the last link the Tab key leaves the page once (to the
      // browser) before it starts again at the top, as in a real browser.
      let f = null;
      for (let i = 0; i < 3 && !f; i++) {
        await tab.pressTab();
        f = await tab.eval(FOCUSED);
      }
      out.push({ width, theme, file, measure: m, focus: f });
    }
  }
  return out;
}

/** The theme button: dark chosen on a light device, kept after a reload. */
async function toggle(tab, plan, toggleStep, logo) {
  const state = `({ theme: document.documentElement.dataset.theme, stored: localStorage.getItem('ppi:theme'),
    label: document.querySelector('[data-theme-toggle] .theme-label').textContent.trim() })`;
  await tab.view(1280, 'light');
  await tab.go(`${plan.app}${toggleStep.path}`, toggleStep.ready, 'theme button page');
  const before = await tab.eval(state);
  await tab.eval("document.querySelector('[data-theme-toggle]').click(), true");
  await sleep(200);
  const clicked = await tab.eval(state);
  await tab.reload(toggleStep.ready, 'theme button page after a reload');
  const reloaded = await tab.eval(state);
  await sleep(400);
  await tab.eval('document.activeElement && document.activeElement.blur(), window.scrollTo(0, 0), true');
  const file = 'home-chosen-dark-1280.png';
  await tab.screenshot(path.join(plan.dir, file));
  const m = await tab.eval(measure(logo));
  // Back to the device setting for the screens after this one.
  await tab.eval("localStorage.removeItem('ppi:theme'), true");
  return { before, clicked, reloaded, file, measure: m };
}

async function main() {
  const chrome = findChrome();
  if (process.argv[2] === '--chrome') {
    if (!chrome) process.exit(3);
    console.log(chrome);
    return;
  }
  if (!chrome) {
    console.error('no Chrome found (set CHROME or install google-chrome)');
    process.exit(3);
  }
  const plan = JSON.parse(await readFile(process.argv[2], 'utf8'));
  await mkdir(plan.dir, { recursive: true });
  const proxy = await startProxy(plan.proxy);
  const browser = await startChrome(chrome, proxy.address().port, [plan.app, plan.sso]);
  const result = { screens: {}, toggle: null };
  try {
    for (const p of plan.people) {
      const { tab, close } = await person(browser.cdp);
      try {
        if (p.user) {
          await tab.send('Page.navigate', { url: `${plan.app}/` });
          await signInOnLogto(tab, plan.sso, p.user);
          // Back from Logto: the app, or one of its messages (a role
          // without app:blast).
          await tab.waitFor(`location.origin === ${js(plan.app)} && location.pathname === '/' && document.readyState === 'complete'`
            + " && (!document.getElementById('app').hidden || !!document.querySelector('#gate .alert'))",
          'Blast Mail after the sign-in');
        }
        for (const screen of p.screens) {
          await tab.view(1280, 'light');
          await tab.go(`${plan.app}${screen.path}`, screen.ready, screen.name);
          if (screen.action) {
            await tab.eval(`(${screen.action}), true`);
            await tab.waitFor(screen.after, `${screen.name} after its action`);
          }
          result.screens[screen.name] = await shoot(tab, plan, screen);
          console.error(`${screen.name}: ${result.screens[screen.name].length} screenshots`);
        }
        if (p.toggle) result.toggle = await toggle(tab, plan, p.toggle, p.screens[0].logo);
      } finally {
        await close();
      }
    }
  } finally {
    await browser.close();
    proxy.closeAllConnections();
    proxy.close();
  }
  console.log(JSON.stringify(result));
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
