// The QR page. Signs in with Logto as the app "PPI QR", asking only for
// openid, profile and the permission app:qr on the platform's API resource
// (no email, no offline_access, MEM-06). Sign-in works as in every PPI app
// (signin.js): straight to Logto when not signed in, back to this page, and
// a session check at Logto when the page opens or comes back into view. The
// server only checks that token (/api/access) and never sees a link: the QR
// code is made here, in the browser, and the history stays in this
// browser's localStorage (history.js).
//
// Browser storage used by this page (privacy notice v1.6, section 9):
//   - Logto's sign-in tokens (the SDK's own keys "logto:<app ID>:…")
//   - sessionStorage "ppi-qr:signin" and localStorage "ppi-qr:scopes": the
//     page to open after the sign-in and the scopes asked for (signin.js)
//   - "ppi-qr:history:<account ID>": the QR history (history.js)
// Nothing else; no cookies.
//
// Every value goes into the page as text (textContent or text nodes), never
// as HTML.

import LogtoClient from '@logto/browser';

import { createHistory, nextTime, search } from './history.js';
import { MESSAGES, TEXTS } from './labels.js';
import { checkLink, cleanName, fileName, MAX_NAME } from './link.js';
import { cryptoRandom, logoPath, parseLogo, pickColour } from './logo.js';
import { buildQr, drawDomain, rasterise, toSvg } from './qr.js';
import { clientConfig, createSignIn, signInUnavailable } from './signin.js';

const SCOPE = 'app:qr';
const byId = (id) => document.getElementById(id);

/** Makes an element. Strings and numbers become text nodes, never HTML. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (key === 'class') el.className = v;
    else if (key.startsWith('on') && typeof v === 'function') el.addEventListener(key.slice(2), v);
    else el.setAttribute(key, v === true ? '' : String(v));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

// ------------------------------------------------- cold start (as platform) --
// The SSO and this service scale to zero, so the first visit after a quiet
// spell can take about 30 s. Say so instead of an error, and retry a "not
// ready" answer (502, 503, 504, or no answer) for up to GIVE_UP_MS.
const SLOW_MS = 2_000;
const RETRY_MS = 3_000;
const GIVE_UP_MS = 90_000;
const NOT_READY = new Set([502, 503, 504]);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// kind: 'danger', 'warning' or 'info' shows the message as an alert with an
// icon and its words (/ui/ppi.css), never by colour alone. Errors
// (role alert) are 'danger'; "loading" and "starting up" stay plain text.
function gate(message, { role = 'status', kind = role === 'alert' ? 'danger' : '', signIn = false, back = false, more = '', retry = false } = {}) {
  byId('app').hidden = true;
  const parts = [];
  if (message && kind) {
    parts.push(h('div', { class: `alert alert-${kind}`, role },
      h('span', { class: `icon icon-${kind}`, 'aria-hidden': 'true' }),
      h('p', { class: 'alert-body' }, message)));
  } else if (message) parts.push(h('p', { role }, message, more ? h('span', { class: 'wait-more' }, more) : null));
  const buttons = [];
  if (signIn) buttons.push(h('button', { type: 'button', class: 'btn', onclick: startSignIn }, retry ? MESSAGES.tryAgain : MESSAGES.signIn));
  if (back) buttons.push(h('a', { class: 'btn btn-secondary', href: config?.platformUrl ?? 'https://platform.ppiirlandia.com' }, TEXTS.back));
  if (buttons.length) parts.push(h('div', { class: 'actions' }, ...buttons));
  const el = byId('gate');
  el.replaceChildren(...parts);
  el.hidden = false;
}

async function wakingUpWhile(promise) {
  const timer = setTimeout(() => gate(MESSAGES.wakingUp), SLOW_MS);
  try {
    return await promise;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWhileWaking(url, options) {
  const started = Date.now();
  for (;;) {
    let response = null;
    try {
      response = await fetch(url, { cache: 'no-store', ...options });
    } catch {
      // network error or cold start cut off: try again below
    }
    if ((response && !NOT_READY.has(response.status)) || Date.now() - started + RETRY_MS > GIVE_UP_MS) return response;
    gate(MESSAGES.wakingUp);
    await sleep(RETRY_MS);
  }
}

// ------------------------------------------------------------ state --------
let client;
let signIn;
let config;
let history;
const logos = new Map(); // colour -> parsed logo squares
/** The QR code on screen: { name, link, domain, colour, model, png, svg }. */
let current = null;
let lastColour = null;

function startSignIn() {
  signIn.start().catch(signInError);
}

/** Logto is slow to answer (it sleeps and starts on demand, about 48 s):
 * the logo loader from 2 s, a second line from 10 s (signin.js onWait). The
 * signs stay until the browser has left for Logto's page. */
function waiting(stage) {
  gate(MESSAGES.wakingUp, { more: stage === 'long' ? MESSAGES.wakingUpLong : '' });
}

/** Logto still not ready after 90 s (SignInUnavailable): "tidak tersedia"
 * with "Coba lagi". Another error: the same message with the sign-in button. */
function signInError(error) {
  gate(MESSAGES.unavailable, { role: 'alert', signIn: true, retry: signInUnavailable(error) });
}

/** To Logto at once ("Memuat…"). After a sign-in in this tab that did not
 * get in less than a minute ago: `message` and the sign-in button. */
async function goSignIn(message = '') {
  byId('sign-out').hidden = true;
  gate(MESSAGES.loading);
  try {
    if (await signIn.auto()) return;
    gate(message, { kind: 'info', signIn: true });
  } catch (error) {
    signInError(error);
  }
}

async function loadLogo(colour) {
  if (!logos.has(colour)) {
    const response = await fetch(logoPath(colour));
    if (!response.ok) throw new Error('logo');
    logos.set(colour, parseLogo(await response.text()));
  }
  return logos.get(colour);
}

// ------------------------------------------------------------ drawing ------
function canvasBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('png'))), 'image/png');
  });
}

/** Draws the QR code for an entry { name, link, colour } and shows it
 * (colour null: without the logo). */
async function show(entry) {
  const { domain } = checkLink(entry.link);
  const model = buildQr(entry.link, entry.colour ? await loadLogo(entry.colour) : null);
  const pixels = rasterise(model);
  const canvas = byId('preview');
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  const context = canvas.getContext('2d');
  context.putImageData(new ImageData(pixels.data, pixels.width, pixels.height), 0, 0);
  drawDomain(context, model, domain);
  canvas.setAttribute('aria-label', entry.name);
  const png = await canvasBlob(canvas);
  const svg = new Blob([toSvg(model, domain)], { type: 'image/svg+xml' });
  current = { ...entry, domain, png, svg };
  if (entry.colour) lastColour = entry.colour;
  byId('result-name').textContent = entry.name;
  byId('result-link').textContent = entry.link;
  // Web Share with the PNG file: phones (and some desktops) only.
  const file = new File([png], fileName(entry.name, 'png'), { type: 'image/png' });
  byId('share').hidden = !(navigator.canShare?.({ files: [file] }));
  current.file = file;
  byId('result').hidden = false;
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ------------------------------------------------------------ history ------
function confirmDialog() {
  const dialog = byId('confirm');
  return new Promise((resolve) => {
    const done = (answer) => {
      dialog.removeEventListener('close', onClose);
      byId('confirm-yes').onclick = null;
      byId('confirm-no').onclick = null;
      if (dialog.open) dialog.close();
      resolve(answer);
    };
    const onClose = () => done(false);
    dialog.addEventListener('close', onClose);
    byId('confirm-yes').onclick = () => done(true);
    byId('confirm-no').onclick = () => done(false);
    dialog.showModal();
    byId('confirm-no').focus();
  });
}

function renameDialog(entry) {
  const dialog = byId('rename');
  const input = byId('rename-name');
  input.value = entry.name;
  return new Promise((resolve) => {
    const done = (answer) => {
      dialog.removeEventListener('close', onClose);
      byId('rename-yes').onclick = null;
      byId('rename-no').onclick = null;
      input.onkeydown = null;
      if (dialog.open) dialog.close();
      resolve(answer);
    };
    const onClose = () => done(null);
    dialog.addEventListener('close', onClose);
    byId('rename-yes').onclick = () => done(input.value);
    byId('rename-no').onclick = () => done(null);
    input.onkeydown = (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        done(input.value);
      }
    };
    dialog.showModal();
    input.select();
  });
}

function renderHistory() {
  const all = history.list();
  const shown = search(all, byId('search').value);
  byId('history-list').replaceChildren(...shown.map((entry) => h('li', {},
    h('button', {
      type: 'button',
      class: 'entry',
      onclick: () => show(entry).catch(() => showError(MESSAGES.error)),
    }, h('span', { class: 'entry-name' }, entry.name), h('span', { class: 'entry-link' }, entry.link)),
    h('div', { class: 'entry-actions' },
      h('button', {
        type: 'button',
        class: 'btn btn-tertiary',
        onclick: async () => {
          const name = await renameDialog(entry);
          if (name === null) return;
          const renamed = history.rename(entry.at, name);
          if (renamed && current && current.at === entry.at) await show(renamed);
          renderHistory();
        },
      }, TEXTS.rename),
      h('button', {
        type: 'button',
        class: 'btn btn-tertiary',
        onclick: () => {
          history.remove(entry.at);
          renderHistory();
        },
      }, TEXTS.remove)))));
  byId('history-empty').hidden = shown.length > 0;
  byId('clear').hidden = all.length === 0;
}

// ------------------------------------------------------------ the form -----
function showError(text) {
  // An icon and the words (/ui/ppi.css .field-error), not colour alone.
  const el = byId('link-error');
  el.replaceChildren(...(text ? [h('span', { class: 'icon icon-danger', 'aria-hidden': 'true' }), h('span', {}, text)] : []));
  el.hidden = !text;
  byId('link').setAttribute('aria-invalid', text ? 'true' : 'false');
}

async function make(event) {
  event.preventDefault();
  const checked = checkLink(byId('link').value);
  if (!checked.ok) {
    showError(checked.error);
    byId('link').focus();
    return;
  }
  showError('');
  const list = history.list();
  // "Logo PPI di tengah" off: no logo (colour null). On: a new colour,
  // never the same as the last logo shown or made.
  const colour = byId('with-logo').checked
    ? pickColour(lastColour ?? list.find((e) => e.colour)?.colour ?? null, cryptoRandom)
    : null;
  const entry = {
    name: cleanName(byId('name').value, checked.domain),
    link: checked.link,
    colour,
    at: nextTime(list),
  };
  await show(entry);
  current = { ...current, ...history.add(entry) };
  renderHistory();
  byId('result').scrollIntoView({ block: 'nearest' });
}

function setUp() {
  byId('make').addEventListener('submit', (event) => { make(event).catch(() => showError(MESSAGES.error)); });
  byId('name').setAttribute('maxlength', String(MAX_NAME));
  byId('png').addEventListener('click', () => { if (current) download(current.png, fileName(current.name, 'png')); });
  byId('svg').addEventListener('click', () => { if (current) download(current.svg, fileName(current.name, 'svg')); });
  byId('share').addEventListener('click', () => {
    if (!current?.file) return;
    // Called straight from the click, so the browser allows the share sheet.
    navigator.share({ files: [current.file], title: current.name }).catch(() => {});
  });
  byId('search').addEventListener('input', renderHistory);
  byId('clear').addEventListener('click', async () => {
    if (!(await confirmDialog())) return;
    history.clear();
    renderHistory();
  });
}

// ------------------------------------------------------------ start --------
async function main() {
  const response = await fetch('/config.json', { cache: 'no-store' });
  if (!response.ok) throw new Error('config');
  config = await response.json();
  client = new LogtoClient(clientConfig({
    endpoint: config.endpoint,
    appId: config.appId,
    resources: [config.resource],
    scopes: [SCOPE],
  }));
  signIn = createSignIn({
    client, key: 'ppi-qr:signin', scopesKey: 'ppi-qr:scopes', scopes: [SCOPE], callbackPath: '/callback',
    onWait: waiting,
  });
  const home = `${window.location.origin}/`;
  byId('sign-out').addEventListener('click', () => {
    signIn.forget();
    client.signOut(home).catch(() => window.location.assign(home));
  });

  if (window.location.pathname === '/callback') {
    try {
      await signIn.callback();
    } catch (error) {
      // Remove the one-time code from the address bar and history.
      window.history.replaceState(null, '', '/');
      if (signInUnavailable(error)) signInError(error);
      else gate(MESSAGES.signInFailed, { role: 'alert', signIn: true });
    }
    return;
  }
  if (await signIn.needsSignIn()) {
    await goSignIn();
    return;
  }
  byId('sign-out').hidden = false;

  // A new token from Logto, not the one kept here: signed out in another
  // PPI app means signed out here. The SSO can be starting up.
  const checked = await wakingUpWhile(signIn.check(config.resource));
  if (checked.ended) {
    await goSignIn(MESSAGES.sessionEnded);
    return;
  }
  if (checked.unavailable) {
    gate(MESSAGES.unavailable, { role: 'alert' });
    return;
  }
  const access = await wakingUpWhile(fetchWhileWaking('/api/access', { headers: { Authorization: `Bearer ${checked.token}` } }));
  if (access?.status === 401) {
    await client.clearAllTokens();
    await goSignIn(MESSAGES.sessionEnded);
    return;
  }
  if (access?.status === 403) {
    // A token without app:qr: sign in once more (prompt consent) first.
    gate(MESSAGES.loading);
    if (await signIn.retry().catch(() => false)) return;
    gate(MESSAGES.denied, { kind: 'warning', back: true });
    return;
  }
  if (!access?.ok) {
    gate(MESSAGES.unavailable, { role: 'alert' });
    return;
  }
  signIn.done();
  signIn.watch(config.resource, () => { goSignIn(MESSAGES.sessionEnded); });

  const sub = (await client.getIdTokenClaims()).sub;
  history = createHistory(window.localStorage, sub);
  setUp();
  renderHistory();
  byId('gate').hidden = true;
  byId('app').hidden = false;
  byId('link').focus();
}

main().catch(() => gate(MESSAGES.error, { role: 'alert' }));
