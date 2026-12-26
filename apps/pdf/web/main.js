// The PDF Tool page. Signs in with Logto as the app "PPI PDF", asking only
// for openid, profile and the permission app:pdf on the platform's API
// resource (no email, no offline_access, MEM-06). Sign-in works as in every
// PPI app (signin.js): straight to Logto when not signed in, back to this
// page, and a session check at Logto when the page opens or comes back into
// view. The server only checks that token (/api/access).
//
// Every file is read and made here, in the browser (tools.js): nothing is
// uploaded, nothing is kept, there is no history. A closed tab forgets all.
//
// Browser storage used by this page (privacy notice v1.8, section 9):
//   - Logto's sign-in tokens (the SDK's own keys "logto:<app ID>:…")
//   - sessionStorage "ppi-pdf:signin" and localStorage "ppi-pdf:scopes": the
//     page to open after the sign-in and the scopes asked for (signin.js)
// Nothing else; no cookies, no files.
//
// Every value goes into the page as text (textContent or text nodes), never
// as HTML.

import LogtoClient from '@logto/browser';

import { MESSAGES, TEXTS, TOOLS } from './labels.js';
import { clientConfig, createSignIn, signInUnavailable } from './signin.js';
import { h, openTool } from './tools.js';

const SCOPE = 'app:pdf';
const byId = (id) => document.getElementById(id);

// ------------------------------------------------- cold start (as platform) --
// The SSO and this service scale to zero, so the first visit after a quiet
// spell can take about 30 s. Say so instead of an error, and retry a "not
// ready" answer (502, 503, 504, or no answer) for up to GIVE_UP_MS.
const SLOW_MS = 2_000;
const RETRY_MS = 3_000;
const GIVE_UP_MS = 90_000;
const NOT_READY = new Set([502, 503, 504]);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

let client;
let signIn;
let config;

// kind: 'danger', 'warning' or 'info' shows the message as an alert with an
// icon and its words (/ui/ppi.css), never by colour alone. Errors
// (role alert) are 'danger'; "loading" and "starting up" stay plain text.
function gate(message, { role = 'status', kind = role === 'alert' ? 'danger' : '', signIn: withSignIn = false, back = false, more = '', retry = false } = {}) {
  byId('app').hidden = true;
  const parts = [];
  if (message && kind) {
    parts.push(h('div', { class: `alert alert-${kind}`, role },
      h('span', { class: `icon icon-${kind}`, 'aria-hidden': 'true' }),
      h('p', { class: 'alert-body' }, message)));
  } else if (message) parts.push(h('p', { role }, message, more ? h('span', { class: 'wait-more' }, more) : null));
  const buttons = [];
  if (withSignIn) buttons.push(h('button', { type: 'button', class: 'btn', onclick: startSignIn }, retry ? MESSAGES.tryAgain : MESSAGES.signIn));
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

// ------------------------------------------------------------ the tools ----
function showPicker() {
  byId('tool').hidden = true;
  byId('tool-body').replaceChildren();
  byId('picker').hidden = false;
}

function setUp() {
  const list = byId('tools');
  list.replaceChildren(...TOOLS.map((tool) => h('li', {},
    h('button', {
      type: 'button',
      class: 'btn btn-secondary tile',
      onclick: () => {
        byId('picker').hidden = true;
        byId('tool').hidden = false;
        byId('tool-title').textContent = tool.name;
        byId('tool-about').textContent = tool.about;
        openTool(tool, byId('tool-body'));
        byId('tool-title').focus();
      },
    },
    h('span', { class: 'tile-name' }, tool.name),
    h('span', { class: 'tile-about' }, tool.about)))));
  byId('all-tools').addEventListener('click', () => {
    const id = byId('tool-title').textContent;
    showPicker();
    // Back to the tile of the tool just closed.
    [...list.querySelectorAll('.tile-name')].find((el) => el.textContent === id)?.parentElement.focus();
  });
}

// ------------------------------------------------------------ start --------
async function main() {
  const response = await fetch('/config.json', { cache: 'no-store' });
  if (!response.ok) throw new Error('config');
  config = await response.json();
  // Sign-in stays off until the admin sets PDF_APP_ID (docs/setup.md).
  if (!config.appId) {
    gate(MESSAGES.notReady, { kind: 'info', back: true });
    return;
  }
  client = new LogtoClient(clientConfig({
    endpoint: config.endpoint,
    appId: config.appId,
    resources: [config.resource],
    scopes: [SCOPE],
  }));
  signIn = createSignIn({
    client, key: 'ppi-pdf:signin', scopesKey: 'ppi-pdf:scopes', scopes: [SCOPE], callbackPath: '/callback',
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
    // A token without app:pdf: sign in once more (prompt consent) first.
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

  setUp();
  byId('gate').hidden = true;
  byId('app').hidden = false;
}

main().catch(() => gate(MESSAGES.error, { role: 'alert' }));
