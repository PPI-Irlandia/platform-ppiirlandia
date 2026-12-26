// The link shortener's page. Signs in with Logto as the app "PPI Shortlink",
// asking only for openid, profile and the permission app:shortlink on the
// platform's API resource (no email, no offline_access, MEM-06). Sign-in
// works as in every PPI app (signin.js): straight to Logto when not signed
// in, back to this page, and a session check at Logto when the page opens or
// comes back into view.
//
// The member's links live on the server (apps/sso/sql/shortlink.sql): the
// page lists them (GET /api/links), adds one (POST) and deletes one
// (DELETE /api/links/<code>), always with the access token in the
// Authorization header.
//
// Browser storage used by this page (privacy notice v1.7, section 9):
//   - Logto's sign-in tokens (the SDK's own keys "logto:<app ID>:…")
//   - sessionStorage "ppi-shortlink:signin" and localStorage
//     "ppi-shortlink:scopes": the page to open after the sign-in and the
//     scopes asked for (signin.js)
//   - localStorage "ppi:theme": "light" or "dark" after the member presses
//     the theme button (/ui/theme.js); stays on the device
// Nothing else; no cookies.
//
// Looks: the shared design foundation (/ui/ppi.css, assets/ui/README.md).
// Messages show their kind with an icon and words, not by colour alone
// (data-kind, web/style.css).
//
// Every value goes into the page as text (textContent or text nodes), never
// as HTML.

import LogtoClient from '@logto/browser';

import {
  entryMeta, ERRORS, formatDate, MESSAGES, removeConfirm, TEXTS,
} from './labels.js';
import { checkCode, checkLink, search } from './link.js';
import { clientConfig, createSignIn, sessionEnded, signInUnavailable } from './signin.js';

const SCOPE = 'app:shortlink';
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
// The SSO, this service and the database scale to zero, so the first visit
// after a quiet spell can take about 30 s. Say so instead of an error, and
// retry a "not ready" answer (502, 503, 504, or no answer) for up to
// GIVE_UP_MS.
const SLOW_MS = 2_000;
const RETRY_MS = 3_000;
const GIVE_UP_MS = 90_000;
const NOT_READY = new Set([502, 503, 504]);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** How a gate message looks: a spinner while loading, an icon for
 * information and errors (role alert). */
function gateKind(message, role) {
  if (role === 'alert') return 'error';
  return message === MESSAGES.loading || message === MESSAGES.wakingUp ? 'loading' : 'info';
}

function gate(message, { role = 'status', signIn: withSignIn = false, back = false, more = '', retry = false } = {}) {
  byId('app').hidden = true;
  const parts = [];
  if (message) parts.push(h('p', { role, 'data-kind': gateKind(message, role) }, message, more ? h('span', { class: 'wait-more' }, more) : null));
  if (withSignIn) parts.push(h('button', { type: 'button', class: 'btn', onclick: startSignIn }, retry ? MESSAGES.tryAgain : MESSAGES.signIn));
  if (back) parts.push(h('a', { class: 'btn btn-secondary', href: config?.platformUrl ?? 'https://platform.ppiirlandia.com' }, TEXTS.back));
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
/** The member's links as the server last sent them. */
let links = [];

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
    gate(message, { signIn: true });
  } catch (error) {
    signInError(error);
  }
}

/** Ends the page's work: the session ended (sign in again) or not allowed. */
class Stop extends Error {}

/** An API call with a fresh token. 401 or a lost session: sign in again. */
async function api(path, { method = 'GET', body } = {}) {
  let token;
  try {
    token = await client.getAccessToken(config.resource);
  } catch (error) {
    if (sessionEnded(error)) {
      goSignIn(MESSAGES.sessionEnded);
      throw new Stop();
    }
    throw error;
  }
  const headers = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetchWhileWaking(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (response?.status === 401) {
    await client.clearAllTokens();
    goSignIn(MESSAGES.sessionEnded);
    throw new Stop();
  }
  return response;
}

// ------------------------------------------------------------ helpers ------
const shortLink = (code) => `${window.location.host}/${code}`;
const shortUrl = (code) => `${window.location.origin}/${code}`;

/** The line under the search box. `kind`: "success" or "error" (an icon
 * and words, web/style.css). */
function status(text, kind = 'success') {
  const el = byId('status');
  el.textContent = text;
  if (text) el.dataset.kind = kind;
  else delete el.dataset.kind;
}

async function copy(code) {
  try {
    await navigator.clipboard.writeText(shortUrl(code));
    status(TEXTS.copied);
  } catch {
    status(MESSAGES.error, 'error');
  }
}

function confirmDialog(text) {
  const dialog = byId('confirm');
  byId('confirm-text').textContent = text;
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

// ------------------------------------------------------------ "Link saya" --
function renderList() {
  const query = byId('search').value;
  const shown = search(links, query);
  byId('list').replaceChildren(...shown.map((l) => h('li', {},
    h('span', { class: 'entry-name' }, shortLink(l.code)),
    h('span', { class: 'entry-link' }, l.target),
    h('span', { class: 'entry-meta' }, entryMeta(formatDate(l.createdAt), l.clicks)),
    l.disabled ? h('span', { class: 'badge badge-report' }, h('span', { class: 'icon icon-warning', 'aria-hidden': 'true' }), TEXTS.disabled) : null,
    h('div', { class: 'entry-actions' },
      h('button', { type: 'button', class: 'btn btn-secondary', onclick: () => copy(l.code) }, TEXTS.copy),
      h('button', { type: 'button', class: 'btn btn-secondary', onclick: () => remove(l.code).catch(failed) }, TEXTS.remove)))));
  const empty = byId('list-empty');
  empty.textContent = links.length === 0 ? TEXTS.empty : TEXTS.noMatch;
  empty.hidden = shown.length > 0;
}

async function remove(code) {
  if (!(await confirmDialog(removeConfirm(shortLink(code))))) return;
  const response = await api(`/api/links/${encodeURIComponent(code)}`, { method: 'DELETE' });
  if (response?.status !== 204 && response?.status !== 404) throw new Error('delete');
  links = links.filter((l) => l.code !== code);
  if (byId('result-link').dataset.code === code) byId('result').hidden = true;
  renderList();
  status(TEXTS.removed);
}

function failed(error) {
  if (error instanceof Stop) return;
  status(MESSAGES.error, 'error');
}

// ------------------------------------------------------------ the form -----
/** The message under a field: the icon stays, the words change. */
function fieldError(field, text) {
  const el = byId(`${field}-error`);
  el.querySelector('.field-error-text').textContent = text;
  el.hidden = !text;
  byId(field).setAttribute('aria-invalid', text ? 'true' : 'false');
}

/** The API's answer to a refused link, as words next to the right field. */
const API_ERRORS = Object.freeze({
  invalid_code: ['code', ERRORS.codeFormat],
  reserved: ['code', ERRORS.reserved],
  taken: ['code', ERRORS.taken],
  limit: ['target', ERRORS.limit],
});

function showResult(link) {
  const el = byId('result-link');
  el.textContent = shortLink(link.code);
  el.dataset.code = link.code;
  byId('result-target').textContent = link.target;
  byId('result-open').setAttribute('href', shortUrl(link.code));
  byId('result').hidden = false;
  byId('result').scrollIntoView({ block: 'nearest' });
}

async function make(event) {
  event.preventDefault();
  fieldError('target', '');
  fieldError('code', '');
  const target = checkLink(byId('target').value, window.location.hostname);
  if (!target.ok) {
    fieldError('target', ERRORS[target.error]);
    byId('target').focus();
    return;
  }
  const typed = byId('code').value.trim().toLowerCase();
  byId('code').value = typed;
  if (typed !== '') {
    const code = checkCode(typed);
    if (!code.ok) {
      fieldError('code', ERRORS[code.error]);
      byId('code').focus();
      return;
    }
  }
  const response = await api('/api/links', { method: 'POST', body: typed === '' ? { target: target.link } : { target: target.link, code: typed } });
  const data = await response?.json().catch(() => ({})) ?? {};
  if (response?.status === 201) {
    links = [data.link, ...links.filter((l) => l.code !== data.link.code)];
    byId('target').value = '';
    byId('code').value = '';
    renderList();
    showResult(data.link);
    return;
  }
  if (response?.status === 400 && data.error === 'invalid_link' && ERRORS[data.reason]) {
    fieldError('target', ERRORS[data.reason]);
    return;
  }
  const known = API_ERRORS[data.error];
  if (known) {
    fieldError(known[0], known[1]);
    byId(known[0]).focus();
    return;
  }
  fieldError('target', MESSAGES.error);
}

function setUp() {
  const submit = byId('make').querySelector('button[type="submit"]');
  byId('make').addEventListener('submit', (event) => {
    // A spinner on the button while the server answers; no second link
    // from a double tap (ppi.css .btn[aria-busy]).
    if (submit.getAttribute('aria-busy') === 'true') {
      event.preventDefault();
      return;
    }
    submit.setAttribute('aria-busy', 'true');
    make(event)
      .catch((error) => { if (!(error instanceof Stop)) fieldError('target', MESSAGES.error); })
      .finally(() => submit.removeAttribute('aria-busy'));
  });
  byId('code-prefix').textContent = `${window.location.host}/`;
  byId('search').addEventListener('input', renderList);
  byId('result-copy').addEventListener('click', () => {
    const { code } = byId('result-link').dataset;
    if (code) copy(code);
  });
}

// ------------------------------------------------------------ start --------
async function main() {
  const response = await fetch('/config.json', { cache: 'no-store' });
  if (!response.ok) throw new Error('config');
  config = await response.json();
  if (!config.appId) {
    // Not set up yet (SHORTLINK_APP_ID, docs/setup.md).
    gate(MESSAGES.notReady, { back: true });
    return;
  }
  client = new LogtoClient(clientConfig({
    endpoint: config.endpoint,
    appId: config.appId,
    resources: [config.resource],
    scopes: [SCOPE],
  }));
  signIn = createSignIn({
    client, key: 'ppi-shortlink:signin', scopesKey: 'ppi-shortlink:scopes', scopes: [SCOPE], callbackPath: '/callback',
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
  // The member's links; also the server's "may this account use the app?".
  const first = await wakingUpWhile(fetchWhileWaking('/api/links', { headers: { Authorization: `Bearer ${checked.token}` } }));
  if (first?.status === 401) {
    await client.clearAllTokens();
    await goSignIn(MESSAGES.sessionEnded);
    return;
  }
  if (first?.status === 403) {
    // A token without app:shortlink: sign in once more (prompt consent) first.
    gate(MESSAGES.loading);
    if (await signIn.retry().catch(() => false)) return;
    gate(MESSAGES.denied, { back: true });
    return;
  }
  if (!first?.ok) {
    gate(MESSAGES.unavailable, { role: 'alert' });
    return;
  }
  signIn.done();
  signIn.watch(config.resource, () => { goSignIn(MESSAGES.sessionEnded); });

  links = (await first.json()).links;
  setUp();
  renderList();
  byId('gate').hidden = true;
  byId('app').hidden = false;
  byId('target').focus();
}

main().catch(() => gate(MESSAGES.error, { role: 'alert' }));
