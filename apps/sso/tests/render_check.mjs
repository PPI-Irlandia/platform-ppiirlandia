#!/usr/bin/env node
// Opens pages of the end-to-end Logto in headless Chrome and measures them,
// for test_79 in test_sso.py (the sign-in page logo, fonts, colours and the
// register hint, docs/branding.md). No packages: Chrome's DevTools protocol over Node's own
// WebSocket (Node 22+). Made-up pages only, nothing is typed into a form.
//
//   node render_check.mjs plan.json > result.json
//   node render_check.mjs --chrome     (prints the Chrome it would use)
//
// plan.json:
//   { "hostRules": "MAP sso.test 127.0.0.1",       // Chrome resolves the test host
//     "outDir": "/tmp/shots",                       // PNG screenshots go here
//     "pages": [{ "name": "sign-in-1280-en-light", "url": "http://sso.test:18080/oidc/auth?...",
//                 "path": "/sign-in", "device": "desktop" | "mobile", "width": 1280,
//                 "language": "en", "theme": "light" | "dark" }] }
//
// A page with "kind": "error" is Logto's error page (/unknown-session): it has
// no form, so the picture, title and message are measured instead.
//
// "width" is the window width in CSS pixels; "theme" is the device setting
// (prefers-color-scheme) that Logto follows when dark mode is on.
//
// Prints { "<name>": { measurements } } as JSON. Chrome comes from $CHROME, or
// google-chrome / chromium on the PATH (GitHub's ubuntu-24.04 runner has
// google-chrome); exit code 3 when there is none.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const PAGE_TIMEOUT_MS = 45_000;
const DESKTOP = { height: 900, deviceScaleFactor: 1, mobile: false };
const MOBILE = { height: 800, deviceScaleFactor: 2, mobile: true };
// The fonts of the sign-in page (config/logto.yaml customCss, /ppi/fonts).
const FONTS = { dmSans700: "700 1em 'DM Sans'", dmSans800: "800 1em 'DM Sans'", inter400: '400 1em Inter', inter600: '600 1em Inter' };
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';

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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One DevTools connection; send() with a sessionId talks to one tab. */
class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.nextId = 1;
    this.pending = new Map();
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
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

/** Runs in the page: sizes and places of the logo, the title and the first
 * field; the theme, colours and fonts. */
async function measure(fonts) {
  const box = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
  };
  const header = document.querySelector('.logto_branding-header');
  const logo = header && header.querySelector('img[alt="app logo"]');
  const headline = header && header.querySelector('[class$="_headline"]');
  const input = document.querySelector('.logto_main-content form input:not([type=hidden]):not([type=checkbox])');
  const button = document.querySelector('.logto_main-content form button[type=submit]');
  const style = logo && getComputedStyle(logo);
  // A font counts as loaded when its file came from /ppi/fonts and decoded:
  // load() asks for it (the page may not use every weight yet), check() then
  // says it is ready, and a face of that family and weight is 'loaded'.
  // check() alone also says true when no face of that name exists at all.
  // The faces the page itself has loaded so far: those its text uses (the
  // title's first line is DM Sans 700 through ::first-line, which
  // getComputedStyle does not show).
  const face = (f) => `${f.family.replace(/["']/g, '')} ${f.weight}`;
  const usedFonts = [...document.fonts].filter((f) => f.status === 'loaded').map(face).sort();
  const fontsLoaded = {};
  for (const [key, font] of Object.entries(fonts)) {
    const [weight, , ...family] = font.split(' ');
    const name = family.join(' ').replace(/'/g, '');
    await document.fonts.load(font).catch(() => []);
    fontsLoaded[key] = document.fonts.check(font)
      && [...document.fonts].some((f) => f.family.replace(/["']/g, '') === name && f.weight === weight && f.status === 'loaded');
  }
  const first = (el) => el && getComputedStyle(el).fontFamily.split(',')[0].trim().replace(/["']/g, '');
  return {
    path: location.pathname,
    platform: document.body.classList.contains('mobile') ? 'mobile' : 'desktop',
    width: window.innerWidth,
    theme: document.documentElement.dataset.theme || null,
    bodyBackground: getComputedStyle(document.body).backgroundColor,
    button: button && { background: getComputedStyle(button).backgroundColor, color: getComputedStyle(button).color, font: first(button) },
    fontsLoaded,
    usedFonts,
    inputFont: first(input),
    logo: box(logo),
    logoLoaded: Boolean(logo && logo.complete && logo.naturalWidth > 0),
    logoNatural: logo && { width: logo.naturalWidth, height: logo.naturalHeight },
    logoRadius: style && style.borderTopLeftRadius,
    logoRendering: style && style.imageRendering,
    header: box(header),
    headerOverflows: Boolean(header && header.scrollHeight > header.clientHeight + 1),
    headline: box(headline),
    headlineText: headline && headline.innerText,
    headlineClipped: Boolean(headline && headline.scrollHeight > headline.clientHeight + 1),
    input: box(input),
    inputName: input && input.name,
    bodyText: document.body.innerText,
  };
}

const READY = `(() => {
  const logo = document.querySelector('.logto_branding-header img[alt="app logo"]');
  return Boolean(logo && logo.complete && document.querySelector('.logto_main-content form input')
    && document.fonts.status === 'loaded');
})()`;

/** Runs in the page: the error page's picture (the official logo in place of
 * Logto's drawing), title and message. */
function measureError() {
  const picture = document.querySelector('.logto_main-content svg[viewBox="0 0 194 196"]');
  const r = picture.getBoundingClientRect();
  const title = picture.nextElementSibling;
  const message = title.nextElementSibling;
  const text = (el) => {
    const s = getComputedStyle(el);
    const b = el.getBoundingClientRect();
    return { text: el.innerText, color: s.color, font: s.fontFamily.split(',')[0].trim().replace(/["']/g, ''), weight: s.fontWeight, y: b.y, bottom: b.bottom };
  };
  return {
    path: location.pathname,
    platform: document.body.classList.contains('mobile') ? 'mobile' : 'desktop',
    width: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    theme: document.documentElement.dataset.theme || null,
    bodyBackground: getComputedStyle(document.body).backgroundColor,
    picture: { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom },
    pictureImage: getComputedStyle(picture).backgroundImage,
    drawingShown: [...picture.children].filter((el) => getComputedStyle(el).display !== 'none').length,
    // The files the page loaded, by path, with their HTTP status.
    logoStatus: performance.getEntriesByType('resource').filter((e) => new URL(e.name).pathname === '/ppi/brand/ppi-logo-main.svg').map((e) => e.responseStatus),
    title: text(title),
    message: text(message),
    signature: getComputedStyle(document.querySelector('.logto_signature'), '::after').content,
  };
}

const READY_ERROR = `Boolean(document.querySelector('.logto_main-content svg[viewBox="0 0 194 196"]')) && document.fonts.status === 'loaded'`;

async function render(cdp, page, outDir) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext');
  try {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const s = (method, params) => cdp.send(method, params, sessionId);
    const device = page.device === 'mobile' ? MOBILE : DESKTOP;
    await s('Page.enable');
    await s('Emulation.setDeviceMetricsOverride', { ...device, width: page.width });
    await s('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: page.theme }] });
    const { userAgent } = await cdp.send('Browser.getVersion');
    await s('Emulation.setUserAgentOverride', {
      userAgent: page.device === 'mobile' ? MOBILE_UA : userAgent.replace('HeadlessChrome', 'Chrome'),
      acceptLanguage: page.language,
      // Logto picks its mobile layout from navigator.userAgentData.mobile.
      userAgentMetadata: page.device === 'mobile'
        ? { platform: 'Android', platformVersion: '14', architecture: '', model: 'Pixel 8', mobile: true }
        : { platform: 'Linux', platformVersion: '', architecture: 'x86', model: '', mobile: false },
    });
    if (page.device === 'mobile') await s('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await s('Page.navigate', { url: page.url });
    const deadline = Date.now() + PAGE_TIMEOUT_MS;
    for (;;) {
      const { result } = await s('Runtime.evaluate', { expression: page.kind === 'error' ? READY_ERROR : READY, returnByValue: true });
      if (result.value === true) break;
      if (Date.now() > deadline) {
        const { result: where } = await s('Runtime.evaluate', { expression: 'location.pathname', returnByValue: true });
        throw new Error(`${page.name}: the page did not finish loading (at ${where.value})`);
      }
      await sleep(250);
    }
    await sleep(500); // let the layout settle after the last font or image
    const { result, exceptionDetails } = await s('Runtime.evaluate', {
      expression: page.kind === 'error' ? `(${measureError})()` : `(${measure})(${JSON.stringify(FONTS)})`, returnByValue: true, awaitPromise: true,
    });
    if (exceptionDetails) throw new Error(`${page.name}: ${exceptionDetails.exception?.description || exceptionDetails.text}`);
    const { data } = await s('Page.captureScreenshot', { format: 'png' });
    await writeFile(path.join(outDir, `${page.name}.png`), Buffer.from(data, 'base64'));
    return result.value;
  } finally {
    await cdp.send('Target.disposeBrowserContext', { browserContextId });
  }
}

async function main() {
  const chrome = findChrome();
  if (!chrome) {
    console.error('render_check: no Chrome found (set CHROME or install google-chrome)');
    return 3;
  }
  if (process.argv[2] === '--chrome') {
    process.stdout.write(chrome);
    return 0;
  }
  const plan = JSON.parse(await readFile(process.argv[2], 'utf8'));
  await mkdir(plan.outDir, { recursive: true });
  const profile = await mkdtemp(path.join(tmpdir(), 'ppi-render-'));
  const proc = spawn(chrome, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    // CI runners have no user namespaces for Chrome's sandbox; this Chrome
    // opens only the local test Logto.
    '--no-sandbox',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, `--host-resolver-rules=${plan.hostRules}`,
    'about:blank',
  ], { stdio: 'ignore' });
  try {
    let port;
    for (let i = 0; i < 100 && !port; i++) {
      await sleep(200);
      port = await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => undefined);
    }
    if (!port) throw new Error('Chrome did not start');
    const [number, wsPath] = port.trim().split('\n');
    const cdp = new Cdp(`ws://127.0.0.1:${number}${wsPath}`);
    await cdp.open();
    const results = {};
    for (const page of plan.pages) results[page.name] = await render(cdp, page, plan.outDir);
    cdp.ws.close();
    process.stdout.write(JSON.stringify(results));
    return 0;
  } finally {
    proc.kill('SIGKILL');
    await sleep(300);
    await rm(profile, { recursive: true, force: true });
  }
}

main().then((code) => { process.exitCode = code; }, (error) => {
  console.error(`render_check: ${error.message}`);
  process.exitCode = 1;
});
