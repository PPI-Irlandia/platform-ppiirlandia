// The Blast Mail page. Signs in with Logto as the app "PPI Blast", asking
// only for openid, profile and the permission app:blast on the platform's
// API resource (no email, no offline_access, MEM-06). Sign-in works as in
// every PPI app (signin.js): straight to Logto when not signed in, back to
// this page, and a session check at Logto when the page opens or comes back
// into view. Every API call carries a fresh access token; the server checks
// app:blast (the roles board and it only) on each one.
//
// The page reads the recipient list (typed or pasted text, or a CSV file)
// here, in the browser (address.js), and sends the server only clean, unique
// addresses, each with its name if it has one. "Pilih dari Anggota Aktif" asks
// the server for the active members when it is opened (the server writes down
// who did) and forgets them when it is closed.
// The editor (Squire) turns what is typed into blocks (editor.js); the
// server builds the email from the blocks, never from HTML.
//
// Sending: the browser asks for one batch at a time (up to 10 people). The
// server decides who is next, so a second tab or a reload never sends twice
// to one person.
//
// Browser storage used by this page (privacy notice, section 9):
//   - Logto's sign-in tokens (the SDK's own keys "logto:<app ID>:…")
//   - sessionStorage "ppi-blast:signin" and localStorage "ppi-blast:scopes":
//     the page to open after the sign-in and the scopes asked for
//     (signin.js)
//   - localStorage "ppi:theme": "light" or "dark" once the theme button is
//     pressed (/ui/theme.js; not this script)
// Nothing else; no cookies. Drafts live on the server, not in the browser.
//
// Every value goes into the page as text (textContent, value or text
// nodes), never as HTML. The only HTML is the editor's, and it passes
// editor.js's allowlist first.

import LogtoClient from '@logto/browser';
import Squire from 'squire-rte';

import { MAX_RECIPIENTS, SAMPLE_CSV, formatRecipient, parseRecipients } from './address.js';
import { ContentError, checkBlocks, checkHref, checkSubject } from './blocks.js';
import { fromBlocks, sanitizeToFragment, switchHeading, toBlocks } from './editor.js';
import { ERRORS, MESSAGES, TEXTS, errorText, formatTime } from './labels.js';
import { NAME_TAG, leftoverTags } from './nama.js';
import { clientConfig, createSignIn, sessionEnded, signInUnavailable } from './signin.js';

const SCOPE = 'app:blast';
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
// GIVE_UP_MS. Never for a request that sends email (once: true): a second
// try could send it twice.
const SLOW_MS = 2_000;
const RETRY_MS = 3_000;
const GIVE_UP_MS = 90_000;
const NOT_READY = new Set([502, 503, 504]);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
/** A "busy" batch (another tab, or a request cut off on the way): wait, then ask again. */
const BUSY_WAIT_MS = 5_000;
const BUSY_TRIES = 12;

let client;
let signIn;
let config;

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

/** Our own answers are JSON; a cold start's 502-504 is not. */
const fromApp = (response) => (response.headers.get('content-type') ?? '').startsWith('application/json');

async function fetchWhileWaking(url, options, { once = false, quiet = false } = {}) {
  const started = Date.now();
  for (;;) {
    let response = null;
    try {
      response = await fetch(url, { cache: 'no-store', ...options });
    } catch {
      if (once) return null;
    }
    if (response && (!NOT_READY.has(response.status) || fromApp(response) || once)) return response;
    if (Date.now() - started + RETRY_MS > GIVE_UP_MS) return response;
    if (!quiet) gate(MESSAGES.wakingUp);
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

/** Ends the page's work: the session ended or access is gone. */
class Stop extends Error {}

/** An API answer that is not OK: { error, reason?, ... } from the server. */
class ApiError extends Error {
  constructor(status, body) {
    super(body?.error ?? 'failed');
    this.status = status;
    this.body = body ?? { error: 'failed' };
  }
}

/** An API call with a fresh token: the answer's JSON, or ApiError. */
async function call(path, { method = 'GET', body, once = false } = {}) {
  let token;
  try {
    token = await client.getAccessToken(config.resource);
  } catch (error) {
    if (sessionEnded(error)) {
      goSignIn(MESSAGES.sessionEnded);
      throw new Stop();
    }
    throw new ApiError(0, { error: 'failed' });
  }
  const headers = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetchWhileWaking(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, { once, quiet: true });
  if (!response) throw new ApiError(0, { error: 'failed' });
  if (response.status === 401) {
    await client.clearAllTokens();
    goSignIn(MESSAGES.sessionEnded);
    throw new Stop();
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    // not JSON: a generic error below
  }
  if (response.status === 403 && data?.error === 'forbidden') {
    gate(MESSAGES.denied, { kind: 'warning', back: true });
    throw new Stop();
  }
  if (!response.ok) throw new ApiError(response.status, data);
  return data;
}

// ---------------------------------------------------------- page parts ----
/** A message line (an alert with icon and words; never colour alone). */
function say(id, text, kind = 'info') {
  const el = byId(id);
  if (!text) {
    el.hidden = true;
    return;
  }
  el.className = `alert alert-${kind}`;
  el.querySelector('.icon').className = `icon icon-${kind}`;
  el.querySelector('.alert-body').textContent = text;
  el.hidden = false;
}

/** Runs `work` with the button showing a spinner; Stop ends quietly. */
/** Runs a button's work with the button off. An unexpected error shows the
 * error page (stopQuietly), so no click ends in an unhandled rejection. */
async function busy(button, work) {
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    await work();
  } catch (error) {
    stopQuietly(error);
  } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}

const VIEWS = ['home', 'compose', 'progress', 'stop'];
function show(view, focus) {
  for (const name of VIEWS) byId(name).hidden = name !== view;
  window.scrollTo(0, 0);
  if (focus) byId(focus).focus();
}

// ----------------------------------------------------------------- home ----
let me = { name: null, hasEmail: false, quota: { used: 0, limit: 200 }, stopCount: 0 };

function renderQuota(quota) {
  me.quota = quota;
  const used = Math.min(quota.used, quota.limit);
  byId('quota-text').textContent = TEXTS.quota(used, quota.limit);
  byId('quota-bar').style.width = `${Math.round((used / quota.limit) * 100)}%`;
}

const quotaLeft = () => Math.max(0, me.quota.limit - me.quota.used);
function setQuotaLeft(left) {
  if (Number.isInteger(left)) renderQuota({ ...me.quota, used: me.quota.limit - left });
}

function statusOf(blast) {
  if (blast.status === 'draft') return { text: TEXTS.statusDraft, kind: 'info' };
  if (blast.finishedAt) return { text: TEXTS.statusDone, kind: 'event' };
  return { text: TEXTS.statusSending, kind: 'report' };
}

function blastItem(blast) {
  const status = statusOf(blast);
  const meta = blast.status === 'draft'
    ? [TEXTS.updated(formatTime(blast.updatedAt)), TEXTS.draftTotal(blast.counts.total)]
    : [TEXTS.started(formatTime(blast.startedAt)), TEXTS.by(blast.senderName), TEXTS.totals(blast.counts)];
  return h('li', { class: 'blast' },
    h('div', { class: 'blast-text' },
      h('span', { class: `badge badge-${status.kind}` }, status.text),
      h('span', { class: 'blast-subject' }, blast.subject),
      h('span', { class: 'blast-meta' }, meta.join(' · ')),
      blast.addressesDeletedAt ? h('span', { class: 'blast-meta' }, TEXTS.addressesGone) : null),
    h('button', { type: 'button', class: 'btn btn-secondary', onclick: (event) => busy(event.currentTarget, () => openBlast(blast.id)) }, TEXTS.open));
}

async function showHome() {
  const [who, list] = await Promise.all([call('/api/me'), call('/api/blasts')]);
  me = who;
  byId('hello').textContent = TEXTS.hello(who.name);
  renderQuota(who.quota);
  byId('blasts').replaceChildren(...list.blasts.map(blastItem));
  byId('no-blasts').hidden = list.blasts.length > 0;
  show('home');
}

async function openBlast(id) {
  const blast = await call(`/api/blasts/${id}`);
  if (blast.status === 'draft') openCompose(blast);
  else await openProgress(blast);
}

// -------------------------------------------------------------- compose ----
let editor;
/** The draft being edited: { id, version } once saved, plus what the server last had. */
let draft = { id: null, version: null };
let parsed = { valid: [], invalid: [], duplicates: 0, tooMany: false };
let stoppedInDraft = 0;
let dirty = false;
let savedCount = 0;
/** After "Tambahkan ke Penerima": what was added, until the list changes. */
let pickedNote = '';

const template = () => document.querySelector('input[name="template"]:checked')?.value ?? 'announcement';

function setUpEditor() {
  editor = new Squire(byId('editor'), {
    blockTag: 'DIV',
    sanitizeToDOMFragment: (html) => sanitizeToFragment(html, document),
    didError: () => {},
  });
  editor.addEventListener('input', () => {
    dirty = true;
    checkTagsSoon();
  });
  editor.addEventListener('pathChange', updateToolbar);
  byId('toolbar').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-command]');
    if (button) runCommand(button.dataset.command);
  });
  // The paragraph style box, like Word's: "Teks biasa" or "Judul".
  byId('block-style').addEventListener('change', (event) => {
    const heading = event.target.value === 'h';
    editor.modifyBlocks((fragment) => switchHeading(fragment, heading, document));
    dirty = true;
    editor.focus();
    updateToolbar();
  });
  // On a Mac the shortcuts use Command (Squire maps them to Meta there).
  if (/Mac|iPhone|iPad/.test(navigator.platform)) {
    for (const b of byId('toolbar').querySelectorAll('button[title*="Ctrl+"]')) b.title = b.title.replace('Ctrl+', '⌘');
  }
  // The toolbar is one tab stop; the arrow keys move inside it.
  const tools = [...byId('toolbar').querySelectorAll('button')];
  tools.forEach((b, n) => { b.tabIndex = n === 0 ? 0 : -1; });
  byId('toolbar').addEventListener('keydown', (event) => {
    const at = tools.indexOf(document.activeElement);
    if (at < 0) return;
    const step = { ArrowRight: 1, ArrowLeft: -1, Home: -at, End: tools.length - 1 - at }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = tools[(at + step + tools.length) % tools.length];
    tools[at].tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  });
}

function updateToolbar() {
  const path = editor.getPath();
  const pressed = {
    bold: editor.hasFormat('B'),
    italic: editor.hasFormat('I'),
    bullets: /(^|>)UL/.test(path),
    numbers: /(^|>)OL/.test(path),
    quote: /(^|>)BLOCKQUOTE/.test(path),
  };
  for (const [command, on] of Object.entries(pressed)) {
    byId('toolbar').querySelector(`[data-command="${command}"]`).setAttribute('aria-pressed', String(on));
  }
  byId('block-style').value = /(^|>)H2/.test(path) ? 'h' : 'p';
}

function runCommand(command) {
  const path = editor.getPath();
  switch (command) {
    case 'bold': if (editor.hasFormat('B')) editor.removeBold(); else editor.bold(); break;
    case 'italic': if (editor.hasFormat('I')) editor.removeItalic(); else editor.italic(); break;
    case 'bullets': if (/(^|>)UL/.test(path)) editor.removeList(); else editor.makeUnorderedList(); break;
    case 'numbers': if (/(^|>)OL/.test(path)) editor.removeList(); else editor.makeOrderedList(); break;
    case 'quote': if (/(^|>)BLOCKQUOTE/.test(path)) editor.decreaseQuoteLevel(); else editor.increaseQuoteLevel(); break;
    case 'link': openLinkDialog(); return;
    case 'unlink': editor.removeLink(); break;
    case 'undo': editor.undo(); break;
    case 'redo': editor.redo(); break;
    case 'name': editor.insertPlainText(NAME_TAG); break;
    default: return;
  }
  dirty = true;
  editor.focus();
  updateToolbar();
  checkTagsSoon();
}

/** The warning about {...} that is not filled in: other words than {nama},
 * or in the subject or a link. '' without any. */
function tagWarning() {
  const left = leftoverTags(byId('subject').value, toBlocks(byId('editor')));
  return [
    left.unknown.length ? TEXTS.tagsUnknown(left.unknown.join(', ')) : '',
    left.subject.length ? TEXTS.tagsSubject(left.subject.join(', ')) : '',
    left.links.length ? TEXTS.tagsLinks(left.links.join(', ')) : '',
  ].filter(Boolean).join(' ');
}

let tagTimer;
function checkTagsSoon() {
  clearTimeout(tagTimer);
  tagTimer = setTimeout(() => say('tag-warning', tagWarning(), 'warning'), 400);
}

let linkRange = null;
function openLinkDialog() {
  linkRange = editor.getSelection();
  byId('link-url').value = '';
  say('link-error', '');
  byId('link-dialog').showModal();
}

function setUpLinkDialog() {
  byId('link-form').addEventListener('submit', (event) => {
    event.preventDefault();
    let url = byId('link-url').value.trim();
    // "s.ppiirlandia.com/x" is meant as a web address.
    if (url && !/^[a-z][a-z0-9+.-]*:/i.test(url)) url = `https://${url}`;
    const href = checkHref(url);
    if (!href) {
      byId('link-error').querySelector('.alert-body').textContent = TEXTS.linkBad;
      byId('link-error').hidden = false;
      byId('link-url').focus();
      return;
    }
    byId('link-dialog').close();
    if (linkRange) editor.setSelection(linkRange);
    editor.makeLink(href);
    dirty = true;
    checkTagsSoon();
    editor.focus();
  });
  byId('link-cancel').addEventListener('click', () => {
    byId('link-dialog').close();
    editor.focus();
  });
}

function renderRecipients() {
  const result = byId('recipients-result');
  const parts = [];
  if (parsed.tooMany) {
    parts.push(h('p', { class: 'field-error' }, h('span', { class: 'icon icon-danger', 'aria-hidden': 'true' }), TEXTS.tooMany(MAX_RECIPIENTS)));
  } else if (parsed.valid.length) {
    parts.push(h('p', {}, TEXTS.recipientsCount(parsed.valid.length)));
  }
  if (pickedNote) parts.push(h('p', { class: 'help' }, pickedNote));
  if (parsed.duplicates) parts.push(h('p', { class: 'help' }, TEXTS.duplicates(parsed.duplicates)));
  if (stoppedInDraft) parts.push(h('p', { class: 'help' }, TEXTS.stoppedInDraft(stoppedInDraft)));
  if (parsed.invalid.length) {
    const shown = parsed.invalid.slice(0, 20);
    parts.push(h('div', { class: 'field-error invalid' },
      h('span', { class: 'icon icon-warning', 'aria-hidden': 'true' }),
      h('div', {},
        h('p', {}, TEXTS.invalidTitle(parsed.invalid.length)),
        h('ul', { class: 'invalid-list' }, ...shown.map((row) => h('li', {}, TEXTS.invalidLine(row.line, row.text, row.reason)))),
        parsed.invalid.length > shown.length ? h('p', {}, TEXTS.invalidMore(parsed.invalid.length - shown.length)) : null,
        // "Santoso, Budi <budi@...>" without quotes: "Santoso" is left over.
        parsed.invalid.some((row) => row.reason === 'address' && !row.text.includes('@')) ? h('p', {}, TEXTS.invalidComma) : null)));
  }
  result.replaceChildren(...parts);
}

function readRecipients({ csv = false } = {}) {
  parsed = parseRecipients(byId('recipients').value, { csv });
  if (parsed.valid.length !== savedCount) stoppedInDraft = 0;
  renderRecipients();
}

function setUpRecipients() {
  let timer;
  byId('recipients').addEventListener('input', () => {
    dirty = true;
    pickedNote = '';
    clearTimeout(timer);
    timer = setTimeout(() => readRecipients(), 300);
  });
  byId('csv').addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    // A member list is small; a file over 2 MB is not one.
    if (file.size > 2 * 1024 * 1024) {
      say('compose-error', TEXTS.tooMany(MAX_RECIPIENTS), 'danger');
      return;
    }
    const text = await file.text();
    parsed = parseRecipients(text, { csv: true });
    // The text box shows the clean list, which is what is saved.
    byId('recipients').value = parsed.valid.map(formatRecipient).join('\n');
    dirty = true;
    pickedNote = '';
    renderRecipients();
  });
  byId('csv-sample').addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([SAMPLE_CSV], { type: 'text/csv' }));
    h('a', { href: url, download: TEXTS.sampleCsvFile }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });
}

// ---------------------------------------- "Pilih dari Anggota Aktif" ----
/** The open list: { people: [{ address, name, kind, find, row, box }], picked: Set
 * of addresses }, or null when closed. Only in memory, never stored. */
let picker = null;

/** For the search: lower case, without accents. */
const plainText = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const shownPeople = () => picker.people.filter((p) => !p.row.hidden);

function closePicker() {
  picker = null;
  byId('picker').hidden = true;
  byId('picker-list').replaceChildren();
  byId('picker-search').value = '';
  byId('pick-members').setAttribute('aria-expanded', 'false');
}

/** "Pilih semua", the count and the list's one tab stop, after any change. */
function renderPicker() {
  const shown = shownPeople();
  const picked = shown.filter((p) => picker.picked.has(p.address)).length;
  const all = byId('picker-all');
  all.checked = shown.length > 0 && picked === shown.length;
  all.indeterminate = picked > 0 && picked < shown.length;
  all.disabled = shown.length === 0;
  byId('picker-list').hidden = shown.length === 0;
  byId('picker-none').textContent = picker.people.length ? TEXTS.pickerNothing : TEXTS.pickerEmpty;
  byId('picker-none').hidden = shown.length > 0;
  byId('picker-count').textContent = TEXTS.pickerCount(picker.picked.size, shown.length);
  if (!shown.some((p) => p.box.tabIndex === 0)) {
    for (const p of picker.people) p.box.tabIndex = p === shown[0] ? 0 : -1;
  }
}

function filterPicker() {
  const words = plainText(byId('picker-search').value).split(/\s+/).filter(Boolean);
  const kind = document.querySelector('input[name="picker-kind"]:checked')?.value ?? '';
  for (const p of picker.people) {
    p.row.hidden = !((kind === '' || p.kind === kind) && words.every((word) => p.find.includes(word)));
    if (p.row.hidden) p.box.tabIndex = -1;
  }
  renderPicker();
}

function pickerPerson({ address, name, kind }) {
  const box = h('input', { type: 'checkbox', value: address, tabindex: '-1' });
  const row = h('li', {}, h('label', { class: 'picker-row' }, box,
    h('span', { class: 'picker-person' }, h('span', {}, name ?? TEXTS.pickerNoName), h('span', { class: 'picker-email' }, address))));
  return { address, name, kind, box, row, find: plainText(`${name ?? ''} ${address}`) };
}

async function openPicker() {
  const mine = { people: [], picked: new Set() };
  picker = mine;
  byId('pick-members').setAttribute('aria-expanded', 'true');
  byId('kind-all').checked = true;
  say('picker-error', '');
  byId('picker-body').hidden = true;
  byId('picker-add').hidden = true;
  byId('picker-loading').hidden = false;
  byId('picker').hidden = false;
  try {
    const { members } = await call('/api/members', { method: 'POST' });
    // Closed (or opened again) while it was loading: forget the answer.
    if (picker !== mine) return;
    picker.people = members.map(pickerPerson);
    byId('picker-list').replaceChildren(...picker.people.map((p) => p.row));
    byId('picker-body').hidden = false;
    byId('picker-add').hidden = members.length === 0;
    renderPicker();
    byId('picker-search').focus();
  } catch (error) {
    if (picker !== mine) return;
    if (!(error instanceof ApiError)) throw error;
    say('picker-error', errorText(error.body), 'danger');
  } finally {
    if (picker === mine) byId('picker-loading').hidden = true;
  }
}

/** The picked people go behind what is already in the field Penerima. */
function addPicked() {
  if (picker.picked.size === 0) {
    say('picker-error', TEXTS.pickerPickOne, 'danger');
    return;
  }
  readRecipients();
  const field = byId('recipients');
  // Someone already there without a name gets the name (parseRecipients).
  const there = new Map(parsed.valid.map((r) => [r.address, r.name]));
  const picked = picker.people.filter((p) => picker.picked.has(p.address));
  const added = picked.filter((p) => !there.has(p.address));
  const named = picked.filter((p) => p.name && there.get(p.address) === null);
  const before = field.value.replace(/[\s,;]+$/, '');
  // A field with one person per line stays so; else commas.
  const glue = before.includes('\n') ? '\n' : ', ';
  field.value = [before, ...[...added, ...named].map(formatRecipient)].filter(Boolean).join(glue);
  dirty = true;
  pickedNote = TEXTS.pickerAdded(added.length, picked.length - added.length);
  if (named.length) {
    parsed = parseRecipients(field.value);
    // Clean again: the two entries of one person become one.
    if (parsed.invalid.length === 0 && !parsed.tooMany) field.value = parsed.valid.map(formatRecipient).join(glue);
  }
  closePicker();
  readRecipients();
  byId('pick-members').focus();
}

function setUpPicker() {
  const button = byId('pick-members');
  const close = () => {
    closePicker();
    button.focus();
  };
  button.addEventListener('click', () => {
    if (picker) closePicker();
    else openPicker().catch(stopQuietly);
  });
  byId('picker-close').addEventListener('click', close);
  byId('picker-add').addEventListener('click', addPicked);
  byId('picker-search').addEventListener('input', filterPicker);
  document.querySelectorAll('input[name="picker-kind"]').forEach((el) => el.addEventListener('change', filterPicker));
  // "Pilih semua": everyone in the current search and filter.
  byId('picker-all').addEventListener('change', (event) => {
    for (const p of shownPeople()) {
      p.box.checked = event.target.checked;
      if (p.box.checked) picker.picked.add(p.address);
      else picker.picked.delete(p.address);
    }
    say('picker-error', '');
    renderPicker();
  });
  byId('picker-list').addEventListener('change', ({ target }) => {
    if (target.checked) picker.picked.add(target.value);
    else picker.picked.delete(target.value);
    say('picker-error', '');
    renderPicker();
  });
  // A long list is one tab stop; the arrow keys move inside it.
  byId('picker-list').addEventListener('keydown', (event) => {
    const boxes = shownPeople().map((p) => p.box);
    const at = boxes.indexOf(document.activeElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: boxes.length - 1 }[event.key];
    if (at < 0 || to === undefined) return;
    event.preventDefault();
    const next = boxes[Math.min(Math.max(to, 0), boxes.length - 1)];
    boxes[at].tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  });
  byId('picker').addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
    // Enter in a box or the search would save the draft (the form's button).
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
  });
}

function openCompose(blast) {
  draft = blast ? { id: blast.id, version: blast.version } : { id: null, version: null };
  byId('subject').value = blast?.subject ?? '';
  const chosen = document.querySelector(`input[name="template"][value="${blast?.template ?? 'announcement'}"]`);
  if (chosen) chosen.checked = true;
  const box = document.createElement('div');
  box.append(fromBlocks(blast?.content ?? [], document));
  editor.setHTML(box.innerHTML);
  byId('recipients').value = (blast?.recipients ?? []).map(formatRecipient).join('\n');
  parsed = parseRecipients(byId('recipients').value);
  savedCount = parsed.valid.length;
  stoppedInDraft = blast?.stopped ?? 0;
  pickedNote = '';
  closePicker();
  renderRecipients();
  say('tag-warning', tagWarning(), 'warning');
  say('compose-error', '');
  say('compose-status', '');
  byId('preview').hidden = true;
  byId('delete-row').hidden = draft.id === null;
  dirty = false;
  show('compose', 'compose-title');
}

/** The email in the form, checked like the server does: { subject, template, content }. */
function emailInForm() {
  try {
    return {
      subject: checkSubject(byId('subject').value),
      template: template(),
      content: checkBlocks(toBlocks(byId('editor'))),
    };
  } catch (error) {
    if (!(error instanceof ContentError)) throw error;
    throw new ApiError(400, { error: 'bad_content', reason: error.reason });
  }
}

async function saveDraft() {
  readRecipients();
  if (parsed.tooMany) throw new ApiError(400, { error: 'too_large' });
  const body = { ...emailInForm(), recipients: parsed.valid };
  const saved = draft.id === null
    ? await call('/api/blasts', { method: 'POST', body })
    : await call(`/api/blasts/${draft.id}`, { method: 'PUT', body: { ...body, version: draft.version } });
  draft = { id: saved.id, version: saved.version };
  savedCount = parsed.valid.length;
  stoppedInDraft = saved.stopped;
  dirty = false;
  byId('delete-row').hidden = false;
  renderRecipients();
  return saved;
}

/** Runs a compose action: its message, or the error in words. */
async function composeAction(button, work) {
  say('compose-error', '');
  say('compose-status', '');
  await busy(button, async () => {
    try {
      const message = await work();
      if (message) say('compose-status', message, 'success');
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      say('compose-error', errorText(error.body), 'danger');
    }
  });
}

async function showPreview() {
  const email = emailInForm();
  // {nama} as the first person in the list will read it.
  readRecipients();
  const name = parsed.valid[0]?.name ?? null;
  const answer = await call('/api/preview', { method: 'POST', body: { ...email, name, dark: byId('preview-dark').checked } });
  byId('preview-frame').src = answer.url;
  byId('preview-text').textContent = answer.text;
  byId('preview').hidden = false;
}

function setUpCompose() {
  byId('subject').addEventListener('input', () => {
    dirty = true;
    checkTagsSoon();
  });
  document.querySelectorAll('input[name="template"]').forEach((el) => el.addEventListener('change', () => { dirty = true; }));
  byId('compose-form').addEventListener('submit', (event) => {
    event.preventDefault();
    composeAction(byId('save'), async () => {
      await saveDraft();
      return TEXTS.saved;
    });
  });
  byId('show-preview').addEventListener('click', (event) => composeAction(event.currentTarget, async () => {
    await showPreview();
    byId('preview-title').focus();
  }));
  byId('preview-dark').addEventListener('change', () => composeAction(byId('show-preview'), showPreview));
  byId('preview-phone').addEventListener('change', (event) => {
    byId('preview').classList.toggle('phone', event.target.checked);
  });
  byId('send-test').addEventListener('click', (event) => composeAction(event.currentTarget, async () => {
    const email = emailInForm();
    if (email.content.length === 0) throw new ApiError(400, { error: 'bad_content', reason: 'empty' });
    try {
      const answer = await call('/api/test', { method: 'POST', body: email, once: true });
      setQuotaLeft(answer.quotaLeft);
      return TEXTS.testSent(answer.to);
    } catch (error) {
      if (error instanceof ApiError) setQuotaLeft(error.body.quotaLeft);
      throw error;
    }
  }));
  byId('go-confirm').addEventListener('click', (event) => composeAction(event.currentTarget, async () => {
    const email = emailInForm();
    if (email.content.length === 0) throw new ApiError(400, { error: 'bad_content', reason: 'empty' });
    readRecipients();
    if (parsed.valid.length === 0) throw new ApiError(400, { error: 'no_recipients' });
    // What is confirmed is what the server has: save first.
    if (dirty || draft.id === null) await saveDraft();
    // The stop list may have grown since the save (another tab or person).
    const [saved, who] = await Promise.all([call(`/api/blasts/${draft.id}`), call('/api/me')]);
    if (saved.status !== 'draft' || saved.version !== draft.version) throw new ApiError(409, { error: 'changed' });
    stoppedInDraft = saved.stopped;
    renderRecipients();
    me.quota = who.quota;
    openConfirm(email.subject);
  }));
  byId('delete-draft').addEventListener('click', () => byId('delete-dialog').showModal());
  byId('delete-no').addEventListener('click', () => byId('delete-dialog').close());
  byId('delete-yes').addEventListener('click', (event) => busy(event.currentTarget, async () => {
    try {
      await call(`/api/blasts/${draft.id}`, { method: 'DELETE', body: { version: draft.version } });
      byId('delete-dialog').close();
      dirty = false;
      await showHome();
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      byId('delete-dialog').close();
      say('compose-error', errorText(error.body), 'danger');
    }
  }));
}

// -------------------------------------------------------------- confirm ----
let confirmCount = 0;

function openConfirm(subject) {
  confirmCount = savedCount - stoppedInDraft;
  byId('confirm-summary').textContent = TEXTS.confirmSummary(subject, confirmCount);
  byId('confirm-stopped').textContent = TEXTS.confirmStopped(stoppedInDraft);
  byId('confirm-stopped').hidden = stoppedInDraft === 0;
  byId('confirm-quota').textContent = TEXTS.confirmQuota(quotaLeft(), confirmCount);
  say('confirm-tags', tagWarning(), 'warning');
  byId('count-label').textContent = TEXTS.typeCount(confirmCount);
  byId('confirm-count').value = '';
  byId('agree').checked = false;
  say('confirm-error', '');
  byId('confirm-dialog').showModal();
}

function setUpConfirm() {
  byId('confirm-cancel').addEventListener('click', () => byId('confirm-dialog').close());
  byId('confirm-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const button = byId('confirm-start');
    say('confirm-error', '');
    if (!byId('agree').checked) {
      say('confirm-error', ERRORS.agree, 'danger');
      return;
    }
    const typed = byId('confirm-count').value.trim();
    if (!/^[0-9]{1,4}$/.test(typed) || Number(typed) !== confirmCount) {
      say('confirm-error', ERRORS.count_mismatch, 'danger');
      byId('confirm-count').focus();
      return;
    }
    busy(button, async () => {
      try {
        await call(`/api/blasts/${draft.id}/confirm`, {
          method: 'POST', body: { version: draft.version, count: Number(typed), agree: true }, once: true,
        });
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        say('confirm-error', errorText(error.body), 'danger');
        return;
      }
      byId('confirm-dialog').close();
      dirty = false;
      const blast = await call(`/api/blasts/${draft.id}`);
      await openProgress(blast);
      runBatches();
    });
  });
}

// ------------------------------------------------------------- progress ----
let current = null;
let sending = false;
let paused = false;

function renderCounts(counts) {
  current.counts = counts;
  const total = counts.total || 1;
  const done = counts.total - counts.waiting - counts.sending;
  const percent = Math.floor((done / total) * 100);
  byId('progress-bar').style.width = `${percent}%`;
  byId('progress-percent').textContent = TEXTS.percent(percent);
  const rows = [
    [TEXTS.countSent, counts.sent],
    [TEXTS.countFailed, counts.failed],
    [TEXTS.countUncertain, counts.uncertain],
    [TEXTS.countWaiting, counts.waiting + counts.sending],
    [TEXTS.countSkipped, counts.skipped],
    [TEXTS.countStopped, counts.stopped],
  ];
  byId('counts').replaceChildren(...rows.map(([name, n]) => h('div', { class: 'count' }, h('dt', {}, name), h('dd', {}, String(n)))));
  renderProgressButtons();
}

function renderProgressButtons() {
  const c = current.counts;
  const idle = !sending;
  byId('pause').hidden = !sending;
  byId('resume').hidden = !(idle && c.waiting > 0);
  byId('retry').hidden = !(idle && c.failed > 0);
  byId('skip-failed').hidden = !(idle && c.failed > 0);
  byId('skip-uncertain').hidden = !(idle && c.uncertain > 0);
}

function renderProblems(problems = []) {
  byId('problems').replaceChildren(...problems.map((p) => h('li', {}, TEXTS.problemLine(p.address, p.status, p.error))));
  byId('problems-card').hidden = problems.length === 0;
}

async function showContent(blast) {
  const answer = await call('/api/preview', { method: 'POST', body: { subject: blast.subject, template: blast.template, content: blast.content } });
  byId('sent-frame').src = answer.url;
}

async function openProgress(blast) {
  current = { id: blast.id, counts: blast.counts };
  byId('progress-title').textContent = blast.subject;
  byId('progress-meta').textContent = [TEXTS.started(formatTime(blast.startedAt)), TEXTS.by(blast.senderName)].join(' · ');
  if (blast.finishedAt) say('progress-state', TEXTS.finished, 'success');
  else if (blast.counts.waiting > 0) say('progress-state', TEXTS.notFinished, 'info');
  else say('progress-state', '');
  renderCounts(blast.counts);
  renderProblems(blast.problems);
  show('progress', 'progress-title');
  await showContent(blast).catch((error) => {
    if (!(error instanceof ApiError)) throw error;
  });
}

async function reloadProgress() {
  const blast = await call(`/api/blasts/${current.id}`);
  current.counts = blast.counts;
  renderCounts(blast.counts);
  renderProblems(blast.problems);
  if (blast.finishedAt) say('progress-state', TEXTS.finished, 'success');
}

/** Batches until everyone is done, the limit is used up, or "Jeda". */
async function runBatches() {
  if (sending) return;
  sending = true;
  paused = false;
  say('progress-state', TEXTS.sending, 'info');
  renderProgressButtons();
  let busyTries = 0;
  try {
    while (!paused) {
      let result;
      try {
        result = await call(`/api/blasts/${current.id}/batch`, { method: 'POST', once: true });
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        if (error.body.error === 'busy' && busyTries < BUSY_TRIES) {
          busyTries += 1;
          await sleep(BUSY_WAIT_MS);
          continue;
        }
        say('progress-state', errorText(error.body), 'danger');
        paused = true;
        break;
      }
      busyTries = 0;
      setQuotaLeft(result.quotaLeft);
      renderCounts(result.counts);
      if (result.reason === 'quota') {
        say('progress-state', TEXTS.quotaOut, 'warning');
        break;
      }
      if (result.reason === 'smtp_unavailable') {
        say('progress-state', ERRORS.smtp_unavailable, 'danger');
        break;
      }
      if (result.reason === 'done' || result.counts.waiting === 0) {
        say('progress-state', result.counts.finished ? TEXTS.finished : '', 'success');
        break;
      }
    }
    if (paused && byId('progress-state').classList.contains('alert-info')) say('progress-state', TEXTS.paused, 'info');
  } finally {
    sending = false;
    renderProgressButtons();
  }
  await reloadProgress();
}

function setUpProgress() {
  byId('pause').addEventListener('click', () => {
    paused = true;
    say('progress-state', TEXTS.paused, 'info');
  });
  byId('resume').addEventListener('click', () => { runBatches().catch(stopQuietly); });
  // "Coba lagi yang gagal" puts the failed people back in the queue and
  // sends at once; skipping only changes the counts.
  const action = (id, path, body, thenSend = false) => byId(id).addEventListener('click', (event) => busy(event.currentTarget, async () => {
    try {
      const answer = await call(`/api/blasts/${current.id}/${path}`, { method: 'POST', body });
      renderCounts(answer.counts);
      await reloadProgress();
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      say('progress-state', errorText(error.body), 'danger');
      return;
    }
    if (thenSend && current.counts.waiting > 0) runBatches().catch(stopQuietly);
  }));
  action('retry', 'retry', undefined, true);
  action('skip-failed', 'skip', { status: 'failed' });
  action('skip-uncertain', 'skip', { status: 'uncertain' });
}

// ------------------------------------------------------------ stop list ----
async function showStop() {
  const answer = await call('/api/stop');
  byId('stop-count').textContent = TEXTS.stopCount(answer.count);
  byId('stop-address').value = '';
  say('stop-result', '');
  show('stop', 'stop-title');
}

function setUpStop() {
  const run = (action, button) => busy(button, async () => {
    say('stop-result', '');
    try {
      const answer = await call('/api/stop', { method: 'POST', body: { action, address: byId('stop-address').value } });
      if (Number.isInteger(answer.count)) byId('stop-count').textContent = TEXTS.stopCount(answer.count);
      const text = {
        add: answer.changed ? TEXTS.stopAdded : TEXTS.stopAlready,
        remove: answer.changed ? TEXTS.stopRemoved : TEXTS.stopNotListed,
        check: answer.listed ? TEXTS.stopListed : TEXTS.stopNotListed,
      }[action];
      say('stop-result', text, answer.changed || action === 'check' ? 'success' : 'info');
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      say('stop-result', errorText(error.body), 'danger');
    }
  });
  byId('stop-form').addEventListener('submit', (event) => {
    event.preventDefault();
    run('add', event.submitter ?? byId('stop-form').querySelector('[data-action="add"]'));
  });
  byId('stop-form').querySelectorAll('button[type="button"][data-action]').forEach((button) => {
    button.addEventListener('click', () => run(button.dataset.action, button));
  });
}

// ---------------------------------------------------------------- start ----
function stopQuietly(error) {
  if (error instanceof Stop) return;
  gate(MESSAGES.error, { role: 'alert' });
}

function setUp() {
  setUpEditor();
  setUpLinkDialog();
  setUpRecipients();
  setUpPicker();
  setUpCompose();
  setUpConfirm();
  setUpProgress();
  setUpStop();
  byId('new-blast').addEventListener('click', () => openCompose(null));
  byId('open-stop').addEventListener('click', (event) => busy(event.currentTarget, showStop));
  document.querySelectorAll('.back-home').forEach((button) => button.addEventListener('click', () => {
    if (!byId('compose').hidden && dirty && !window.confirm(`${TEXTS.unsaved} ${TEXTS.allBlasts}?`)) return;
    paused = true;
    dirty = false;
    closePicker();
    busy(button, showHome);
  }));
  window.addEventListener('beforeunload', (event) => {
    if (sending || (dirty && !byId('compose').hidden)) event.preventDefault();
  });
}

async function main() {
  const response = await fetch('/config.json', { cache: 'no-store' });
  if (!response.ok) throw new Error('config');
  config = await response.json();
  // Sign-in stays off until the admin sets BLAST_APP_ID (docs/setup.md).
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
    client, key: 'ppi-blast:signin', scopesKey: 'ppi-blast:scopes', scopes: [SCOPE], callbackPath: '/callback',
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

  const checked = await wakingUpWhile(signIn.check(config.resource));
  if (checked.ended) {
    await goSignIn(MESSAGES.sessionEnded);
    return;
  }
  if (checked.unavailable) {
    gate(MESSAGES.unavailable, { role: 'alert' });
    return;
  }
  const access = await wakingUpWhile(fetchWhileWaking('/api/me', { headers: { Authorization: `Bearer ${checked.token}` } }));
  if (access?.status === 401) {
    await client.clearAllTokens();
    await goSignIn(MESSAGES.sessionEnded);
    return;
  }
  if (access?.status === 403) {
    // A token without app:blast: sign in once more (prompt consent) first.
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
  await showHome();
  byId('gate').hidden = true;
  byId('app').hidden = false;
}

main().catch(stopQuietly);
