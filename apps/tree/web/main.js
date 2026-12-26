// The tree editor. Signs in with Logto as the app "PPI Tree", asking only for
// openid, profile and the permission app:tree on the platform's API
// resource (no email, no offline_access, MEM-06). Sign-in works as in every
// PPI app (signin.js): straight to Logto when not signed in, back to this
// page, and a session check at Logto when the page opens or comes back into
// view.
//
// The member's pages live on the server (apps/sso/sql/tree.sql): the editor
// reads them (GET /api/me), saves one (PUT /api/pages/<name>), deletes one
// (DELETE), changes the handle (POST /api/handle) and downloads the data
// (GET /api/export), always with the access token in the Authorization
// header.
//
// Browser storage used by this page (privacy notice v1.8, section 9):
//   - Logto's sign-in tokens (the SDK's own keys "logto:<app ID>:…")
//   - sessionStorage "ppi-tree:signin" and localStorage "ppi-tree:scopes":
//     the page to open after the sign-in and the scopes asked for
//     (signin.js)
//   - localStorage "ppi:theme": "light" or "dark" once the member presses the
//     theme button (/ui/theme.js, assets/ui/theme.js; not this script)
// Nothing else; no cookies.
//
// Every value goes into the page as text (textContent, value or text
// nodes), never as HTML.

import LogtoClient from '@logto/browser';

import {
  changeConfirm, clicks, consentText, deleteConfirm, ERRORS, formatDate, handleWait, hiddenNotice,
  LOGO_NAMES, MESSAGES, oldHandle, orgOption, TEXTS,
} from './labels.js';
import {
  checkName, checkPage, LOGOS, MAX_LINKS, nextHandleChange,
} from './rules.js';
import { clientConfig, createSignIn, sessionEnded, signInUnavailable } from './signin.js';

const SCOPE = 'app:tree';
const PERSONAL = '';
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

/** How the gate shows a message (web/style.css): a spinner while loading,
 * otherwise an icon with the words, never colour alone. */
function gateKind(message, role) {
  if (role === 'alert') return 'error';
  return message === MESSAGES.loading || message === MESSAGES.wakingUp ? 'loading' : 'info';
}

function gate(message, { role = 'status', signIn: withSignIn = false, back = false, more = '', retry = false } = {}) {
  byId('app').hidden = true;
  const parts = [];
  if (message) parts.push(h('p', { role, 'data-kind': gateKind(message, role) }, message, more ? h('span', { class: 'wait-more' }, more) : null));
  if (withSignIn) parts.push(h('button', { type: 'button', class: 'btn', onclick: startSignIn }, retry ? MESSAGES.tryAgain : MESSAGES.signIn));
  if (back) parts.push(h('a', { href: config?.platformUrl ?? 'https://platform.ppiirlandia.com' }, TEXTS.back));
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
/** GET /api/me as the server last sent it: { personal, org, oldHandles }. */
let data = { personal: null, org: [], oldHandles: [] };
/** The page being edited: PERSONAL, or an organisation name. */
let current = PERSONAL;
/** The links in the form: { id?, title, url, clicks? }. */
let draft = [];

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

/** Ends the page's work: the session ended (sign in again). */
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
const address = (name) => `${window.location.host}/${name}`;
const pageUrl = (name) => `${window.location.origin}/${name}`;

/** The line under "Simpan": `kind` "success" or "error" picks its icon
 * (web/style.css), so the words never rely on colour alone. */
function status(text, kind = 'success') {
  const el = byId('status');
  el.textContent = text;
  if (text) el.dataset.kind = kind;
  else delete el.dataset.kind;
}

function failed(error) {
  if (error instanceof Stop) return;
  status(MESSAGES.error, 'error');
}

/** The page being edited, or null if it is not made yet. */
function currentPage() {
  if (current === PERSONAL) return data.personal;
  return data.org.find((o) => o.name === current)?.page ?? null;
}

/** The name of the page being edited (null: a personal page not made yet). */
function currentName() {
  return current === PERSONAL ? data.personal?.name ?? null : current;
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

// ------------------------------------------------------------ the form -----
/** The element a refused field belongs to (web/rules.js field names). */
function fieldElement(field) {
  if (field === 'handle') return byId('handle');
  if (field === 'displayName') return byId('display-name');
  if (field === 'bio') return byId('bio');
  if (field === 'logo') return byId('logos').querySelector('input');
  if (field === 'consent') return byId('consent');
  const link = /^link-(\d+)-(title|url)$/.exec(field ?? '');
  if (link) return byId(`link-${link[1]}-${link[2]}`);
  return byId('add-link');
}

function formError(field, text) {
  for (const el of byId('editor').querySelectorAll('[aria-invalid="true"]')) el.setAttribute('aria-invalid', 'false');
  const el = byId('form-error');
  el.textContent = text;
  el.hidden = !text;
  if (!text) return;
  const target = fieldElement(field);
  if (target) {
    target.setAttribute('aria-invalid', 'true');
    target.focus();
  }
}

function renderLinks() {
  const list = byId('links');
  list.replaceChildren(...draft.map((link, i) => h('li', { class: 'link-item' },
    h('label', { for: `link-${i}-title` }, TEXTS.linkTitle),
    h('input', {
      id: `link-${i}-title`, type: 'text', maxlength: '80', autocomplete: 'off', value: link.title,
      oninput: (event) => { draft[i].title = event.target.value; },
    }),
    h('label', { for: `link-${i}-url` }, TEXTS.linkUrl),
    h('input', {
      id: `link-${i}-url`, type: 'url', inputmode: 'url', maxlength: '500', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', value: link.url,
      oninput: (event) => { draft[i].url = event.target.value; },
    }),
    link.clicks !== undefined ? h('span', { class: 'entry-meta' }, clicks(link.clicks)) : null,
    h('div', { class: 'entry-actions' },
      h('button', { type: 'button', class: 'btn btn-secondary', disabled: i === 0, onclick: () => move(i, -1) }, TEXTS.up),
      h('button', { type: 'button', class: 'btn btn-secondary', disabled: i === draft.length - 1, onclick: () => move(i, 1) }, TEXTS.down),
      h('button', { type: 'button', class: 'btn btn-secondary', onclick: () => removeLink(i) }, TEXTS.removeLink)))));
  byId('add-link').disabled = draft.length >= MAX_LINKS;
}

function move(i, step) {
  const j = i + step;
  if (j < 0 || j >= draft.length) return;
  [draft[i], draft[j]] = [draft[j], draft[i]];
  renderLinks();
  byId(`link-${j}-title`).focus();
}

function removeLink(i) {
  draft.splice(i, 1);
  renderLinks();
  byId('add-link').focus();
}

function addLink() {
  if (draft.length >= MAX_LINKS) return;
  draft.push({ title: '', url: '' });
  renderLinks();
  byId(`link-${draft.length - 1}-title`).focus();
}

function renderLogos(chosen) {
  byId('logos').replaceChildren(...LOGOS.map((colour) => h('label', { class: 'logo-choice' },
    h('input', { type: 'radio', name: 'logo', value: colour, checked: colour === chosen }),
    h('img', { src: `/brand/ppi-8bit-${colour}.svg`, alt: LOGO_NAMES[colour], width: '48', height: '48' }))));
}

function updateConsent() {
  byId('consent-text').textContent = consentText(byId('handle').value.trim().toLowerCase() || undefined);
}

/** Shows `data` for the page being edited. */
function render() {
  if (current !== PERSONAL && !data.org.some((o) => o.name === current)) current = PERSONAL;
  const page = currentPage();
  const name = currentName();
  const personal = current === PERSONAL;

  const which = byId('which');
  which.replaceChildren(
    h('option', { value: PERSONAL, selected: personal }, TEXTS.personal),
    ...data.org.map((o) => h('option', { value: o.name, selected: o.name === current }, orgOption(o.name))),
  );
  byId('which-card').hidden = data.org.length === 0;

  const notice = byId('hidden-notice');
  notice.textContent = page?.hidden ? hiddenNotice(page.hiddenReason ?? '') : '';
  notice.hidden = !page?.hidden;

  // The address: a made personal page, or any organisation name.
  byId('address-card').hidden = name === null;
  if (name !== null) {
    byId('address').textContent = address(name);
    byId('view').setAttribute('href', pageUrl(name));
    byId('view').hidden = page === null;
    byId('copy').hidden = page === null;
  }
  byId('org-note').hidden = personal;
  byId('change-handle').hidden = !(personal && page);
  const wait = personal && page ? nextHandleChange(page.handleChangedAt) : null;
  byId('change-handle').disabled = wait !== null;
  byId('handle-wait').textContent = wait ? handleWait(formatDate(wait)) : '';
  byId('handle-wait').hidden = !wait;

  // A new personal page: choose the handle and give consent.
  const isNew = personal && page === null;
  byId('handle-field').hidden = !isNew;
  byId('handle-prefix').textContent = `${window.location.host}/`;
  byId('consent-field').hidden = !isNew;
  if (isNew) {
    byId('consent').checked = false;
    updateConsent();
  }

  byId('display-name').value = page?.displayName ?? '';
  byId('bio').value = page?.bio ?? '';
  renderLogos(page?.logo ?? LOGOS[0]);
  draft = (page?.links ?? []).map((l) => ({ ...l }));
  renderLinks();

  const remove = byId('delete');
  remove.hidden = page === null;
  remove.textContent = personal ? TEXTS.deletePage : TEXTS.deleteOrg;

  byId('old-list').replaceChildren(...data.oldHandles.map((o) => h('li', {}, oldHandle(o.name, formatDate(o.blockedUntil)))));
  byId('old-card').hidden = !personal || data.oldHandles.length === 0;
  formError(null, '');
}

/** The API's answer to a refused save, as words next to the right field. */
const API_ERRORS = Object.freeze({
  invalid_name: ['handle', ERRORS.nameFormat],
  name_system: ['handle', ERRORS.name_system],
  name_taken: ['handle', ERRORS.name_taken],
  consent_missing: ['consent', ERRORS.consent_missing],
  has_page: ['page', ERRORS.has_page],
  too_many_links: ['links', ERRORS.too_many_links],
});

async function save(event) {
  event.preventDefault();
  formError(null, '');
  status('');
  const isNew = current === PERSONAL && data.personal === null;
  let name = currentName();
  if (isNew) {
    name = byId('handle').value.trim().toLowerCase();
    byId('handle').value = name;
    if (!checkName(name).ok) return formError('handle', ERRORS.nameFormat);
  }
  const body = {
    displayName: byId('display-name').value,
    bio: byId('bio').value,
    logo: byId('logos').querySelector('input:checked')?.value ?? '',
    links: draft.map((l) => (l.id === undefined ? { title: l.title, url: l.url } : { id: l.id, title: l.title, url: l.url })),
  };
  const checked = checkPage(body, window.location.hostname);
  if (!checked.ok) return formError(checked.field, ERRORS[checked.error] ?? MESSAGES.error);
  if (isNew) {
    if (!byId('consent').checked) return formError('consent', ERRORS.consent_missing);
    body.consent = true;
  }
  // The links as checked (for example "https://" added in front).
  body.links = checked.page.links;
  const response = await api(`/api/pages/${encodeURIComponent(name)}`, { method: 'PUT', body });
  const answer = await response?.json().catch(() => ({})) ?? {};
  if (response?.ok) {
    data = answer;
    render();
    status(TEXTS.saved);
    return undefined;
  }
  if (answer.error === 'invalid_page' && ERRORS[answer.reason]) return formError(answer.field, ERRORS[answer.reason]);
  const known = API_ERRORS[answer.error];
  if (known) return formError(known[0], known[1]);
  return formError(null, MESSAGES.error);
}

// ------------------------------------------------------------ actions ------
async function copy() {
  try {
    await navigator.clipboard.writeText(pageUrl(currentName()));
    status(TEXTS.copied);
  } catch {
    status(MESSAGES.error, 'error');
  }
}

async function removePage() {
  const name = currentName();
  if (!name || !(await confirmDialog(deleteConfirm(address(name), current !== PERSONAL)))) return;
  const response = await api(`/api/pages/${encodeURIComponent(name)}`, { method: 'DELETE' });
  if (!response?.ok) throw new Error('delete');
  data = await response.json();
  render();
  status(TEXTS.deleted);
}

function handleError(text) {
  const el = byId('handle-error');
  el.textContent = text;
  el.hidden = !text;
  byId('new-handle').setAttribute('aria-invalid', text ? 'true' : 'false');
}

function updateHandleConfirm() {
  const to = byId('new-handle').value.trim().toLowerCase();
  byId('handle-confirm').textContent = changeConfirm(address(data.personal?.name ?? ''), address(to || '…'));
}

function openHandleDialog() {
  byId('new-handle').value = '';
  handleError('');
  updateHandleConfirm();
  byId('handle-dialog').showModal();
  byId('new-handle').focus();
}

async function changeHandle(event) {
  event.preventDefault();
  handleError('');
  const name = byId('new-handle').value.trim().toLowerCase();
  byId('new-handle').value = name;
  if (!checkName(name).ok) return handleError(ERRORS.nameFormat);
  const response = await api('/api/handle', { method: 'POST', body: { name } });
  const answer = await response?.json().catch(() => ({})) ?? {};
  if (response?.ok) {
    byId('handle-dialog').close();
    data = answer;
    render();
    status(TEXTS.saved);
    return undefined;
  }
  const known = { invalid_name: ERRORS.nameFormat, name_system: ERRORS.name_system, name_taken: ERRORS.name_taken, too_soon: ERRORS.too_soon }[answer.error];
  return handleError(known ?? MESSAGES.error);
}

/** "Unduh data (JSON)": the server's export as a file (GDPR-10). */
async function exportData() {
  const response = await api('/api/export');
  if (!response?.ok) throw new Error('export');
  const file = URL.createObjectURL(await response.blob());
  const a = h('a', { href: file, download: 'ppi-tree-data.json' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(file), 10_000);
}

function setUp() {
  byId('editor').addEventListener('submit', (event) => {
    save(event).catch((error) => { if (!(error instanceof Stop)) formError(null, MESSAGES.error); });
  });
  byId('which').addEventListener('change', (event) => {
    current = event.target.value;
    status('');
    render();
  });
  byId('handle').addEventListener('input', updateConsent);
  byId('add-link').addEventListener('click', addLink);
  byId('copy').addEventListener('click', () => { copy(); });
  byId('delete').addEventListener('click', () => { removePage().catch(failed); });
  byId('export').addEventListener('click', () => { exportData().catch(failed); });
  byId('change-handle').addEventListener('click', openHandleDialog);
  byId('new-handle').addEventListener('input', updateHandleConfirm);
  byId('handle-no').addEventListener('click', () => byId('handle-dialog').close());
  byId('handle-form').addEventListener('submit', (event) => {
    changeHandle(event).catch((error) => { if (!(error instanceof Stop)) handleError(MESSAGES.error); });
  });
}

// ------------------------------------------------------------ start --------
async function main() {
  const response = await fetch('/config.json', { cache: 'no-store' });
  if (!response.ok) throw new Error('config');
  config = await response.json();
  if (!config.appId) {
    // Not set up yet (TREE_APP_ID, docs/setup.md).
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
    client, key: 'ppi-tree:signin', scopesKey: 'ppi-tree:scopes', scopes: [SCOPE], callbackPath: '/callback',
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
  // The member's pages; also the server's "may this account use the app?".
  const first = await wakingUpWhile(fetchWhileWaking('/api/me', { headers: { Authorization: `Bearer ${checked.token}` } }));
  if (first?.status === 401) {
    await client.clearAllTokens();
    await goSignIn(MESSAGES.sessionEnded);
    return;
  }
  if (first?.status === 403) {
    // A token without app:tree: sign in once more (prompt consent) first.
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

  data = await first.json();
  setUp();
  render();
  byId('gate').hidden = true;
  byId('app').hidden = false;
  byId(data.personal ? 'display-name' : 'handle').focus();
}

main().catch(() => gate(MESSAGES.error, { role: 'alert' }));
