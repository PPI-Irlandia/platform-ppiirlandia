#!/usr/bin/env node
// Jastip Market in headless Chrome, for test_66 in test_jastip.py: made-up
// members sign in through Logto's own sign-in page and use the real page as a
// person would (trusted mouse clicks and typing), while every screen is
// photographed at the widths and themes of the plan and measured for the
// checklist of docs/design.md section 10 (the same measures as
// apps/blast/tests/e2e/screens.mjs). No packages: Chrome's DevTools protocol
// over Node's own WebSocket.
//
// The run FAILS (exit 1) on anything the page should never do on the app's
// own origin, under its strict Content-Security-Policy:
//   - a CSP violation (a 'securitypolicyviolation' listener in every page,
//     reported through a DevTools binding), such as an inline style;
//   - console.error / console.assert, an uncaught exception or rejection;
//   - a browser log entry of level error (Log domain), including failed
//     requests, except the ones the plan allows (for example the board check
//     GET /api/review answering 403 to a member who is not on the board).
// What happens on Logto's own pages is not counted (not this app's page).
//
//   node screens.mjs plan.json > result.json
//   node screens.mjs --chrome     (prints the Chrome it would use; exit 3 if none)
//
// plan.json (written by test_66, made-up values only):
//   { "proxy": { "jastip.test:8080": 18790, "sso.test:8080": 18780 },  // host -> local port
//     "app": "http://jastip.test:8080", "sso": "http://sso.test:8080",
//     "dir": "/tmp/shots", "widths": [360, 1280], "themes": ["light", "dark"],
//     "allow": ["^/api/review 403$"],          // failed requests that are fine
//     "people": [{ "user": { "username": "...", "password": "..." },
//                  "width": 360,               // the screen for the steps (default 1280)
//                  "steps": [ <step>, ... ] }] }
//
// Steps, run in order for each person (each in its own browser profile):
//   { "go": "/path", "ready": "<js>" }            open a page, wait for ready
//   { "reload": "<js>" }                          reload, wait for ready
//   { "click": "<css>" }                          a real mouse click (centre)
//   { "type": "<css>", "text": "..." }            focus, then type the text
//   { "upload": "<css>", "file": "/path" }        pick a file in a file input
//   { "key": "selectAll" | "arrowDown" | ... }    a key or a shortcut (KEYS)
//   { "set": "<css>", "value": "..." }            a <select> or a date: value + change event
//   { "wait": "<js>", "what": "...", "timeoutMs": 90000 }
//   { "expect": "<js>", "what": "..." }           must be truthy now
//   { "view": 360 }                               the screen width from here on (light)
//   { "record": "name", "value": "<js>" }         result.values[name] = value
//   { "run": "<js>" }                             run it (set a caret, scroll)
//   { "shoot": "name", "logo": "<css>", "widths": [...], "themes": [...] }
//   { "toggle": { "path": "/", "ready": "<js>" }, "logo": "<css>" }
//   { "sleep": 500 }
// Prints { "screens": { "<name>": [{ width, theme, file, measure, focus }] },
//   "values": {...}, "toggle": {...}, "problems": [...], "ignored": n }.
// Screenshots: <name>-<width>-<theme>.png. "Leave this page?" questions are
// answered "leave". Passwords are never printed.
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
    this.listeners = new Map();
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.method === 'Page.javascriptDialogOpening') {
        // beforeunload or window.confirm (unsaved changes): leave.
        this.send('Page.handleJavaScriptDialog', { accept: true }, msg.sessionId).catch(() => {});
        return;
      }
      if (msg.method) {
        this.listeners.get(msg.sessionId)?.(msg.method, msg.params);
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

// Every page gets this before its own scripts: CSP violations go to the
// test through the binding (the page's CSP does not apply to it).
const CSP_LISTENER = `document.addEventListener('securitypolicyviolation', (e) => {
  try {
    globalThis.__cspViolation(JSON.stringify({ origin: location.origin, directive: e.violatedDirective,
      blocked: e.blockedURI, source: e.sourceFile, line: e.lineNumber, sample: e.sample }));
  } catch {}
}, true);`;

class Tab {
  constructor(cdp, targetId, sessionId, watch) {
    this.cdp = cdp;
    this.targetId = targetId;
    this.sessionId = sessionId;
    this.watch = watch;
    this.origin = '';
    this.contexts = new Map();
    cdp.listeners.set(sessionId, (method, params) => this.event(method, params));
  }

  send(method, params) {
    return this.cdp.send(method, params, this.sessionId);
  }

  /** Records what the page should never do, on the app's own origin. */
  event(method, params) {
    const w = this.watch;
    if (method === 'Page.frameNavigated' && !params.frame.parentId) {
      try {
        this.origin = new URL(params.frame.url).origin;
      } catch {
        this.origin = '';
      }
      return;
    }
    if (method === 'Runtime.executionContextCreated') {
      this.contexts.set(params.context.id, params.context.origin);
      return;
    }
    const ours = (origin) => origin === w.app;
    if (method === 'Runtime.bindingCalled' && params.name === '__cspViolation') {
      let v = {};
      try {
        v = JSON.parse(params.payload);
      } catch {
        // not ours
      }
      if (ours(v.origin)) w.add(`CSP violation: ${v.directive} blocked ${v.blocked || '(inline)'} at ${v.source || '?'}:${v.line ?? '?'}${v.sample ? ` "${v.sample}"` : ''}`);
      else w.ignored += 1;
      return;
    }
    if (method === 'Runtime.consoleAPICalled' && (params.type === 'error' || params.type === 'assert')) {
      const origin = this.contexts.get(params.executionContextId) ?? this.origin;
      const text = params.args.map((a) => a.value ?? a.description ?? a.type).join(' ').slice(0, 300);
      if (ours(origin)) w.add(`console.${params.type}: ${text}`);
      else w.ignored += 1;
      return;
    }
    if (method === 'Runtime.exceptionThrown') {
      const d = params.exceptionDetails;
      const origin = this.contexts.get(d.executionContextId) ?? this.origin;
      const text = (d.exception?.description ?? d.text ?? '').split('\n')[0].slice(0, 300);
      if (ours(origin)) w.add(`uncaught: ${text}`);
      else w.ignored += 1;
      return;
    }
    if (method === 'Log.entryAdded' && params.entry.level === 'error') {
      const e = params.entry;
      if (!ours(this.origin)) {
        w.ignored += 1;
        return;
      }
      if (e.source === 'network') {
        const status = /status of (\d{3})/.exec(e.text)?.[1] ?? 'failed';
        let where = e.url ?? '';
        try {
          const u = new URL(e.url);
          where = u.origin === w.app ? u.pathname : `${u.origin}${u.pathname}`;
        } catch {
          // keep as is
        }
        const key = `${where} ${status}`;
        if (w.allow.some((pattern) => pattern.test(key))) {
          w.allowed.push(key);
          return;
        }
        w.add(`request failed: ${key}`);
        return;
      }
      w.add(`log ${e.source}: ${e.text.slice(0, 300)}`);
    }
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
        const text = await this.eval('document.body ? document.body.innerText.slice(0, 400) : ""').catch(() => '');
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

  /** Window `width` (CSS px, 800 high) and the device's light or dark setting. */
  async view(width, theme) {
    this.width = width;
    await this.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width < 768 });
    await this.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
  }

  /** The whole page as a PNG file (the window made as tall as the page for
   * the shot, then back to 800 high). */
  async screenshot(file) {
    const { cssContentSize } = await this.send('Page.getLayoutMetrics');
    const width = this.width;
    const height = Math.max(800, Math.ceil(cssContentSize.height));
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

  async key(key, code, keyCode, { modifiers = 0, commands, text } = {}) {
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, modifiers, ...(commands ? { commands } : {}), ...(text ? { text } : {}),
    });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, modifiers });
  }

  /** One press of the Tab key, as a keyboard user moves the focus. */
  pressTab() {
    return this.key('Tab', 'Tab', 9);
  }

  /** A real mouse click in the middle of the element (or of its label,
   * for a radio button or checkbox drawn by CSS). */
  async click(selector) {
    const box = await this.eval(`(() => {
      let el = document.querySelector(${js(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      let r = el.getBoundingClientRect();
      if ((r.width < 1 || r.height < 1) && el.id) {
        const label = document.querySelector('label[for="' + el.id + '"]');
        if (label) { label.scrollIntoView({ block: 'center' }); r = label.getBoundingClientRect(); }
      }
      if (r.width < 1 || r.height < 1) return null;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!box) throw new Error(`click: ${selector} is not on screen`);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  }

  /** Focuses the element and types the text, as a keyboard would. */
  async type(selector, text) {
    const ok = await this.eval(`(() => {
      const el = document.querySelector(${js(selector)});
      if (!el) return false;
      el.scrollIntoView({ block: 'center' });
      el.focus();
      return document.activeElement === el || el.contains(document.activeElement);
    })()`);
    if (!ok) throw new Error(`type: ${selector} cannot take the focus`);
    await this.send('Input.insertText', { text });
  }

  /** Picks a file in an <input type="file">, as the file dialog would (the
   * page gets a change event with a real File). */
  async upload(selector, file) {
    const { result } = await this.send('Runtime.evaluate', { expression: `document.querySelector(${js(selector)})` });
    if (!result.objectId) throw new Error(`upload: no ${selector}`);
    await this.send('DOM.setFileInputFiles', { files: [file], objectId: result.objectId });
  }
}

/** A separate browser profile (cookies, localStorage): one member's device. */
async function person(cdp, watch) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext');
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const tab = new Tab(cdp, targetId, sessionId, watch);
  await tab.send('Page.enable');
  await tab.send('Runtime.enable');
  await tab.send('Log.enable');
  await tab.send('Runtime.addBinding', { name: '__cspViolation' });
  await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: CSP_LISTENER });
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
    req.on('error', () => forward.destroy());
    res.on('error', () => forward.destroy());
    req.pipe(forward);
  });
  server.on('connect', (_req, socket) => {
    socket.on('error', () => {});
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function startChrome(chrome, proxyPort, origins) {
  const profile = await mkdtemp(path.join(tmpdir(), 'ppi-jastip-screens-'));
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

/** The member signs in on Logto's sign-in page (through Logto's Experience
 * API, as its page does). The password is never printed. */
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
  const logo = document.querySelector(${js(logo || '.site-header .brand img')});
  const label = document.querySelector('[data-theme-toggle] .theme-label');
  const open = [...document.querySelectorAll('dialog[open]')].map((d) => d.id);
  return {
    theme: html.dataset.theme ?? null,
    bg: getComputedStyle(document.body).backgroundColor,
    sideways: html.scrollWidth - window.innerWidth,
    // A phone shows a page wider than its screen zoomed out: then the
    // window itself is wider than the width asked for.
    viewport: window.innerWidth,
    widest: [...document.querySelectorAll('body *')].filter((el) => el.getClientRects().length)
      .map((el) => ({ el: el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.classList.length ? '.' + [...el.classList].join('.') : ''), right: Math.round(el.getBoundingClientRect().right) }))
      .sort((a, b) => b.right - a.right).slice(0, 3),
    logo: logo && { src: new URL(logo.src).pathname, alt: logo.alt, height: logo.getBoundingClientRect().height, loaded: logo.complete && logo.naturalWidth > 0, link: logo.closest('a') && logo.closest('a').href },
    toggle: label && label.textContent.trim(),
    fonts: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/["']/g, '') + ' ' + f.weight),
    scripts: document.scripts.length,
    styles: document.querySelectorAll('style').length,
    dialogs: open,
  };
})()`;

/** The element the Tab key reached, and how its focus shows. */
const FOCUSED = `(() => {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const style = getComputedStyle(el);
  return { tag: el.tagName, id: el.id || null, style: style.outlineStyle, width: parseFloat(style.outlineWidth), color: style.outlineColor, visible: el.matches(':focus-visible') };
})()`;

/** Focus back to the top of the page (or into an open dialog). */
const TO_TOP = `(() => {
  if (document.querySelector('dialog[open]')) return true;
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

/** Each width and theme: screenshot, then the measurable checks. The
 * window goes back to 1280 px light afterwards. */
async function shoot(tab, plan, step) {
  const out = [];
  // Back to the person's own width afterwards (a phone person stays a phone).
  const back = tab.width ?? 1280;
  for (const theme of step.themes ?? plan.themes) {
    for (const width of step.widths ?? plan.widths) {
      await tab.view(width, theme);
      await sleep(400);
      await tab.eval(TO_TOP);
      const file = `${step.shoot}-${width}-${theme}.png`;
      await tab.screenshot(path.join(plan.dir, file));
      const m = await tab.eval(measure(step.logo));
      let f = null;
      // With a dialog open the focus is already inside it: measure that.
      if (m.dialogs.length) f = await tab.eval(FOCUSED);
      for (let i = 0; i < 3 && !f; i++) {
        await tab.pressTab();
        f = await tab.eval(FOCUSED);
      }
      out.push({ width, theme, file, measure: m, focus: f });
    }
  }
  await tab.view(back, 'light');
  return out;
}

/** The theme button: dark chosen on a light device, kept after a reload. */
async function toggle(tab, plan, step) {
  const state = `({ theme: document.documentElement.dataset.theme, stored: localStorage.getItem('ppi:theme'),
    label: document.querySelector('[data-theme-toggle] .theme-label').textContent.trim() })`;
  await tab.view(1280, 'light');
  await tab.go(`${plan.app}${step.toggle.path}`, step.toggle.ready, 'theme button page');
  const before = await tab.eval(state);
  await tab.click('[data-theme-toggle]');
  await sleep(200);
  const clicked = await tab.eval(state);
  await tab.reload(step.toggle.ready, 'theme button page after a reload');
  const reloaded = await tab.eval(state);
  await sleep(400);
  await tab.eval('document.activeElement && document.activeElement.blur(), window.scrollTo(0, 0), true');
  const file = 'home-chosen-dark-1280.png';
  await tab.screenshot(path.join(plan.dir, file));
  const m = await tab.eval(measure(step.logo));
  await tab.eval("localStorage.removeItem('ppi:theme'), true");
  return { before, clicked, reloaded, file, measure: m };
}

// Ctrl+A, Ctrl+Z, Ctrl+B, Enter, the down arrow and Escape, as a keyboard
// sends them.
const KEYS = {
  selectAll: { key: 'a', code: 'KeyA', keyCode: 65, modifiers: 2, commands: ['selectAll'] },
  undo: { key: 'z', code: 'KeyZ', keyCode: 90, modifiers: 2, commands: ['undo'] },
  bold: { key: 'b', code: 'KeyB', keyCode: 66, modifiers: 2 },
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  arrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
};

async function runStep(tab, plan, step, result) {
  if ('go' in step) return tab.go(`${plan.app}${step.go}`, step.ready ?? 'true', step.what ?? `open ${step.go}`);
  if ('reload' in step) return tab.reload(step.reload, step.what ?? 'reload');
  if ('click' in step) return tab.click(step.click);
  if ('type' in step) return tab.type(step.type, step.text);
  // Typed where the cursor is (a "run" step put it there).
  if ('insert' in step) return tab.send('Input.insertText', { text: step.insert });
  if ('upload' in step) return tab.upload(step.upload, step.file);
  if ('key' in step) {
    const { key, code, keyCode, ...options } = KEYS[step.key];
    return tab.key(key, code, keyCode, options);
  }
  if ('set' in step) {
    const ok = await tab.eval(`(() => { const el = document.querySelector(${js(step.set)}); if (!el) return false;
      el.value = ${js(step.value)}; el.dispatchEvent(new Event('change', { bubbles: true })); return el.value === ${js(step.value)}; })()`);
    if (!ok) throw new Error(`set: ${step.set} has no option ${step.value}`);
    return undefined;
  }
  if ('wait' in step) return tab.waitFor(step.wait, step.what ?? step.wait, step.timeoutMs);
  if ('expect' in step) {
    const value = await tab.eval(step.expect);
    if (!value) {
      const text = await tab.eval('document.body ? document.body.innerText.slice(0, 400) : ""').catch(() => '');
      throw new Error(`expected: ${step.what ?? step.expect}\nPage text: ${text}`);
    }
    return undefined;
  }
  if ('run' in step) {
    await tab.eval(step.run);
    return undefined;
  }
  if ('record' in step) {
    result.values[step.record] = await tab.eval(step.value);
    return undefined;
  }
  if ('shoot' in step) {
    result.screens[step.shoot] = await shoot(tab, plan, step);
    console.error(`${step.shoot}: ${result.screens[step.shoot].length} screenshots`);
    return undefined;
  }
  if ('toggle' in step) {
    result.toggle = await toggle(tab, plan, step);
    return undefined;
  }
  if ('sleep' in step) return sleep(step.sleep);
  if ('view' in step) return tab.view(step.view, 'light');
  throw new Error(`unknown step: ${js(step)}`);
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
  const watch = {
    app: plan.app,
    allow: (plan.allow ?? []).map((pattern) => new RegExp(pattern)),
    problems: [],
    allowed: [],
    ignored: 0,
    step: '',
    add(problem) { this.problems.push(`${this.step}: ${problem}`); },
  };
  const proxy = await startProxy(plan.proxy);
  const browser = await startChrome(chrome, proxy.address().port, [plan.app, plan.sso]);
  const result = { screens: {}, values: {}, toggle: null, problems: watch.problems, allowed: watch.allowed, ignored: 0 };
  let failure = null;
  try {
    for (const p of plan.people) {
      const { tab, close } = await person(browser.cdp, watch);
      try {
        // The person's screen: 1280 px, or a phone (width 360) for the
        // steps; screenshots still take every width they ask for.
        await tab.view(p.width ?? 1280, 'light');
        if (p.user) {
          watch.step = `${p.user.username} sign-in`;
          await tab.send('Page.navigate', { url: `${plan.app}/` });
          await signInOnLogto(tab, plan.sso, p.user);
          await tab.waitFor(`location.origin === ${js(plan.app)} && document.readyState === 'complete'`
            + " && (!document.getElementById('app').hidden || !!document.querySelector('#gate .alert'))",
          'Jastip Market after the sign-in');
        }
        for (const [i, step] of p.steps.entries()) {
          watch.step = `${p.user?.username ?? 'visitor'} step ${i + 1} ${step.what ?? Object.keys(step)[0]}`;
          await runStep(tab, plan, step, result);
        }
        // Late errors (an autosave, a photo) still count.
        await sleep(500);
      } finally {
        await close();
      }
    }
  } catch (error) {
    failure = `${watch.step}: ${error.message}`;
  } finally {
    await browser.close();
    proxy.closeAllConnections();
    proxy.close();
  }
  result.ignored = watch.ignored;
  result.failure = failure;
  console.log(JSON.stringify(result));
  if (failure) console.error(failure);
  for (const problem of watch.problems) console.error(`page problem: ${problem}`);
  if (failure || watch.problems.length) process.exit(1);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
