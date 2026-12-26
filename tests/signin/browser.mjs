// Headless Chrome for the sign-in end-to-end test (signin.e2e.mjs), driven
// through Chrome's DevTools protocol over Node's own WebSocket, like
// apps/sso/tests/render_check.mjs. No packages.
//
// Each Browser.person() is a separate browser profile (cookies, localStorage)
// as one member's device; each tab has its own sessionStorage, as in a real
// browser. A Tab records every page it showed and every sign-in request
// (/oidc/auth) it sent, so a test can tell a silent sign-in from a form.
// Tab.slowSso() plays a sleeping Logto (a cold start) for one tab.
//
// While a tab is on its way to another site (Chrome has started the request
// for the next page), Chrome holds every DevTools command for the page until
// the next page arrives, so Tab.eval() waits too. Tab.watch() reports what the
// page shows through console messages, which still come at once.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
  throw new Error('no Chrome found (set CHROME or install google-chrome)');
}

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id) {
        const waiter = this.pending.get(msg.id);
        if (!waiter) return;
        this.pending.delete(msg.id);
        if (msg.error) waiter.reject(new Error(`${waiter.method}: ${msg.error.message}`));
        else waiter.resolve(msg.result);
        return;
      }
      for (const listener of this.listeners) listener(msg);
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

export class Tab {
  constructor(cdp, targetId, sessionId) {
    this.cdp = cdp;
    this.targetId = targetId;
    this.sessionId = sessionId;
    /** Every page the tab showed (main frame, after redirects). */
    this.pages = [];
    /** Every page request (with each redirect hop). */
    this.requests = [];
    this.listener = (msg) => {
      if (msg.sessionId !== sessionId) return;
      if (msg.method === 'Page.frameNavigated' && !msg.params.frame.parentId) this.pages.push(msg.params.frame.url);
      if (msg.method === 'Network.requestWillBeSent' && msg.params.type === 'Document') this.requests.push(msg.params.request.url);
    };
    cdp.listeners.add(this.listener);
  }

  send(method, params) {
    return this.cdp.send(method, params, this.sessionId);
  }

  /** Sign-in requests sent to Logto's /oidc/auth (not the resume step). */
  signInRequests(ssoOrigin) {
    return this.requests.filter((url) => {
      const u = new URL(url);
      return u.origin === ssoOrigin && u.pathname === '/oidc/auth';
    }).length;
  }

  /** Pages of Logto the person saw (sign-in form, code entry, ...). */
  logtoPages(ssoOrigin) {
    return this.pages.filter((url) => url.startsWith(`${ssoOrigin}/`));
  }

  go(url) {
    return this.send('Page.navigate', { url });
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
        throw new Error(`${what}: not reached in ${timeoutMs / 1000}s. At ${where}\nPage text: ${text}\nPages: ${this.pages.join(' -> ')}`);
      }
      await sleep(250);
    }
  }

  /** Reports `expression` (run in every page of this tab after each change
   * of the page) whenever its value changes: `watched` gets { at, value }
   * (`at`: Date.now()). Call before the tab opens a page. */
  async watch(expression) {
    this.watched = [];
    const tag = '[ppi-watch]';
    this.watchListener = (msg) => {
      if (msg.sessionId !== this.sessionId || msg.method !== 'Runtime.consoleAPICalled') return;
      const [first, second] = msg.params.args;
      if (first?.value === tag) this.watched.push({ at: Date.now(), value: JSON.parse(second.value) });
    };
    this.cdp.listeners.add(this.watchListener);
    await this.send('Runtime.enable');
    await this.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        let last;
        const report = () => {
          let value;
          try { value = JSON.stringify((${expression}) ?? null); } catch { value = 'null'; }
          if (value !== last) { last = value; console.debug(${JSON.stringify(tag)}, value); }
        };
        new MutationObserver(report).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
      })();`,
    });
  }

  /** Waits until a value reported by watch() makes `check(value)` true;
   * returns that { at, value }. Works while the tab is on its way to the
   * next page. */
  async seen(check, what, timeoutMs = 90_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.watched.find((entry) => check(entry.value));
      if (found) return found;
      if (Date.now() > deadline) {
        throw new Error(`${what}: not seen in ${timeoutMs / 1000}s. Seen: ${JSON.stringify(this.watched.map((e) => e.value)).slice(0, 600)}\nPages: ${this.pages.join(' -> ')}`);
      }
      await sleep(100);
    }
  }

  async front() {
    await this.send('Page.bringToFront');
  }

  /** Window `width` (CSS px, 800 high) and the device's light or dark
   * setting (prefers-color-scheme), as a phone, tablet or laptop shows it. */
  async view(width, theme) {
    await this.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width < 768 });
    await this.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
  }

  /** The whole page (not only the window) as a PNG file. */
  async screenshot(file) {
    const { cssContentSize } = await this.send('Page.getLayoutMetrics');
    const { data } = await this.send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: Math.ceil(cssContentSize.width), height: Math.ceil(cssContentSize.height), scale: 1 },
    });
    await writeFile(file, Buffer.from(data, 'base64'));
  }

  /** One press of the Tab key, as a keyboard user moves the focus. */
  async pressTab() {
    for (const type of ['keyDown', 'keyUp']) {
      await this.send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    }
  }

  /** A slow or failing Logto, as during a cold start, for this tab only.
   * Logto's discovery (/oidc/.well-known/openid-configuration), sign-in page
   * (/oidc/auth) and token (/oidc/token) requests wait and answer as
   * `rules[kind](n)` says for the n-th one (from 0): { ms, answer }, answer
   * 'pass' (on to the real Logto after ms), 'unavailable' (a 503 from "Logto")
   * or 'refused' (no answer). No rule: on to Logto at once. `ssoRules` can
   * change while the page runs; `ssoHits` counts the requests and
   * `ssoGrants` lists the grant_type of each token request. Call before
   * the tab opens a page (Person.open's `before`). */
  async slowSso(origin, rules) {
    const kinds = { '/oidc/.well-known/openid-configuration': 'discovery', '/oidc/auth': 'auth', '/oidc/token': 'token' };
    this.ssoRules = rules;
    this.ssoHits = { discovery: 0, auth: 0, token: 0 };
    this.ssoGrants = [];
    this.ssoListener = (msg) => {
      if (msg.sessionId !== this.sessionId || msg.method !== 'Fetch.requestPaused') return;
      const { requestId, request } = msg.params;
      const kind = kinds[new URL(request.url).pathname];
      const n = kind ? this.ssoHits[kind]++ : 0;
      if (kind === 'token') this.ssoGrants.push(new URLSearchParams(request.postData ?? '').get('grant_type') ?? '?');
      const { ms = 0, answer = 'pass' } = (kind && this.ssoRules[kind]?.(n)) || {};
      setTimeout(() => {
        let reply;
        if (answer === 'unavailable') {
          reply = this.send('Fetch.fulfillRequest', {
            requestId,
            responseCode: 503,
            responseHeaders: [
              { name: 'Content-Type', value: 'text/plain' },
              { name: 'Access-Control-Allow-Origin', value: '*' },
            ],
            body: Buffer.from('Service Unavailable').toString('base64'),
          });
        } else if (answer === 'refused') {
          reply = this.send('Fetch.failRequest', { requestId, errorReason: 'ConnectionRefused' });
        } else {
          reply = this.send('Fetch.continueRequest', { requestId });
        }
        reply.catch(() => {}); // the tab was closed meanwhile
      }, ms);
    };
    this.cdp.listeners.add(this.ssoListener);
    // Every page load asks Logto again, as a first visit does.
    await this.send('Network.setCacheDisabled', { cacheDisabled: true });
    await this.send('Fetch.enable', {
      patterns: Object.keys(kinds).map((pathName) => ({ urlPattern: `${origin}${pathName}*`, requestStage: 'Request' })),
    });
  }

  async close() {
    this.cdp.listeners.delete(this.listener);
    if (this.ssoListener) this.cdp.listeners.delete(this.ssoListener);
    if (this.watchListener) this.cdp.listeners.delete(this.watchListener);
    await this.cdp.send('Target.closeTarget', { targetId: this.targetId }).catch(() => {});
  }
}

class Person {
  constructor(cdp, contextId) {
    this.cdp = cdp;
    this.contextId = contextId;
  }

  /** A new tab (fresh sessionStorage) on `url`. `before(tab)` runs before
   * the tab opens it (for Tab.slowSso). */
  async open(url, { before } = {}) {
    const { targetId } = await this.cdp.send('Target.createTarget', { url: 'about:blank', browserContextId: this.contextId });
    const { sessionId } = await this.cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const tab = new Tab(this.cdp, targetId, sessionId);
    await tab.send('Page.enable');
    await tab.send('Network.enable');
    if (before) await before(tab);
    await tab.go(url);
    return tab;
  }

  async close() {
    await this.cdp.send('Target.disposeBrowserContext', { browserContextId: this.contextId }).catch(() => {});
  }
}

export class Browser {
  /** `domain`: Chrome resolves *.<domain> to 127.0.0.1. `origins`: http://
   * test origins Chrome treats as secure (the Logto SDK needs Web Crypto). */
  static async start({ domain, origins }) {
    const chrome = findChrome();
    const profile = await mkdtemp(path.join(tmpdir(), 'ppi-signin-'));
    const proc = spawn(chrome, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      // CI runners have no user namespaces for Chrome's sandbox; this Chrome
      // opens only the local test containers.
      '--no-sandbox',
      '--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable',
      '--remote-debugging-port=0', `--user-data-dir=${profile}`,
      `--host-resolver-rules=MAP *.${domain} 127.0.0.1`,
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
    return new Browser(cdp, proc, profile);
  }

  constructor(cdp, proc, profile) {
    this.cdp = cdp;
    this.proc = proc;
    this.profile = profile;
  }

  /** A new person: an empty browser profile. */
  async person() {
    const { browserContextId } = await this.cdp.send('Target.createBrowserContext');
    return new Person(this.cdp, browserContextId);
  }

  async close() {
    try {
      this.cdp.ws.close();
    } catch {
      // already closed
    }
    this.proc.kill('SIGKILL');
    await sleep(300);
    await rm(this.profile, { recursive: true, force: true });
  }
}
