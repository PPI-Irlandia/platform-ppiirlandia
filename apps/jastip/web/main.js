// The Jastip Market page. Signs in with Logto as the app "PPI Jastip",
// asking for openid, profile, app:jastip on the platform's API resource
// (every member role) and jastip:review on this app's own resource (the
// board only; Logto leaves it out for everyone else). No email, no
// offline_access. Sign-in works as in every PPI app (signin.js). Every API
// call carries a fresh access token; the server checks the permission on
// each one.
//
// Parts of the page (the address shows which):
//   /                 "Cari jastip": every live post, filtered in the page
//   /jastip/<id>      one live post: details, "Hubungi", "Laporkan"
//   /saya             "Jastip saya": the member's posts and history
//   /buka             "Buka jastip": a new post (saved as a draft)
//   /saya/<id>        one of the member's posts: the form, or read-only
//   /tinjauan         the board's list (the tab shows only with jastip:review)
//   /tinjauan/<id>    one post for the board: decide, take down, reports,
//                     changes
//
// Browser storage used by this page (privacy notice):
//   - Logto's sign-in tokens (the SDK's own keys "logto:<app ID>:…")
//   - sessionStorage "ppi-jastip:signin" and localStorage
//     "ppi-jastip:scopes": the page to open after the sign-in and the
//     scopes asked for (signin.js)
//   - localStorage "ppi:theme" (/ui/theme.js; not this script)
// Nothing else; no cookies. A contact shown after "Hubungi" stays in this
// page's memory only, until the page is closed or reloaded.
//
// Every value goes into the page as text (textContent, value or text
// nodes), never as HTML.

import LogtoClient from '@logto/browser';

import {
  cityOption, cityText, emailLink, feeText, formatDay, formatTime, inputNumber, kgText, leftText, messageText,
  routeText, whatsappLink,
} from './format.js';
import {
  APPROVED, MESSAGES, OPEN_STATUSES, SETTINGS_URL, TEXTS, errorText, statusText,
} from './labels.js';
import {
  LIMITS, MESSAGES as FIELD_MESSAGES, checkPost, checkReason, irishToday, lastDate,
} from './rules.js';
import { clientConfig, createSignIn, sessionEnded, signInUnavailable } from './signin.js';

const SCOPES = ['app:jastip', 'jastip:review'];
const IRELAND = 'IE';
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

const icon = (name) => h('span', { class: `icon icon-${name}`, 'aria-hidden': 'true' });

// ------------------------------------------------- cold start (as platform) --
// The SSO, this service and the database scale to zero, so the first visit
// after a quiet spell can take about 30 s. Say so instead of an error, and
// retry a "not ready" answer (502, 503, 504, or no answer) for up to
// GIVE_UP_MS. Never for an action (once: true): a second try could do it
// twice.
const SLOW_MS = 2_000;
const RETRY_MS = 3_000;
const GIVE_UP_MS = 90_000;
const NOT_READY = new Set([502, 503, 504]);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
/** The city search waits for a pause in typing. */
const CITY_WAIT_MS = 250;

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
 * the logo loader from 2 s, a second line from 10 s (signin.js onWait). */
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

/** An API answer that is not OK: { error, fields?, ... } from the server. */
class ApiError extends Error {
  constructor(status, body) {
    super(body?.error ?? 'failed');
    this.status = status;
    this.body = body ?? { error: 'failed' };
  }
}

/** A request with a fresh token for the app (or, with review: true, for the
 * board's resource). A 401 ends the session; the answer otherwise. */
async function authFetch(path, { method = 'GET', headers = {}, body, once = false, review = false } = {}) {
  let token;
  try {
    token = await client.getAccessToken(review ? config.reviewResource : config.resource);
  } catch (error) {
    if (sessionEnded(error)) {
      goSignIn(MESSAGES.sessionEnded);
      throw new Stop();
    }
    throw new ApiError(0, { error: 'failed' });
  }
  const response = await fetchWhileWaking(path, { method, headers: { ...headers, Authorization: `Bearer ${token}` }, body }, { once, quiet: true });
  if (!response) throw new ApiError(0, { error: 'failed' });
  if (response.status === 401) {
    await client.clearAllTokens();
    goSignIn(MESSAGES.sessionEnded);
    throw new Stop();
  }
  return response;
}

/**
 * An API call: the answer's JSON, or ApiError. Anything but GET is sent
 * once (never retried). A 403 "forbidden" means the account lost
 * app:jastip (the page stops), except with `mayDeny` (the board check: no
 * tab, nothing else).
 */
async function call(path, { method = 'GET', body, review = false, mayDeny = false } = {}) {
  const headers = {};
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const response = await authFetch(path, { method, headers, body: payload, once: method !== 'GET', review });
  let data = null;
  try {
    data = await response.json();
  } catch {
    // not JSON: a generic error below
  }
  if (response.status === 403 && data?.error === 'forbidden') {
    if (mayDeny) throw new ApiError(403, data);
    gate(MESSAGES.denied, { kind: 'warning', back: true });
    throw new Stop();
  }
  if (!response.ok) throw new ApiError(response.status, data);
  return data;
}

// ---------------------------------------------------------- page parts ----
/** A message line (an alert with icon and words; never colour alone). The
 * lines sit next to the button they answer, not at the top of the page. */
function say(id, text, kind = 'info') {
  const el = byId(id);
  if (!text) {
    el.hidden = true;
    return;
  }
  el.className = `alert alert-${kind}`;
  el.setAttribute('role', kind === 'danger' ? 'alert' : 'status');
  el.querySelector('.icon').className = `icon icon-${kind}`;
  el.querySelector('.alert-body').textContent = text;
  el.hidden = false;
}

/** A field's message under it, and the 2 px danger border on its inputs. */
function fieldError(errorId, inputIds, text) {
  const el = byId(errorId);
  el.querySelector('span:last-child').textContent = text || '';
  el.hidden = !text;
  for (const id of inputIds) {
    if (text) byId(id).setAttribute('aria-invalid', 'true');
    else byId(id).removeAttribute('aria-invalid');
  }
}

/** Shows `errors` ({ field: message }) on the fields of `map`
 * ({ field: [errorId, inputIds] }); clears the others. Focuses the first. */
function fieldErrors(map, errors = {}) {
  let first = null;
  for (const [field, [errorId, inputIds]] of Object.entries(map)) {
    const text = errors[field] ?? '';
    fieldError(errorId, inputIds, text);
    if (text && !first) first = inputIds[0];
  }
  return first;
}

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

/**
 * Runs `work`; an API error becomes the message in `errorId`, and an
 * "invalid" answer also marks its fields (with `map`, as fieldErrors).
 */
async function tryApi(errorId, work, map = null) {
  try {
    await work();
    return true;
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    say(errorId, errorText(error.body), 'danger');
    if (map && error.body?.error === 'invalid') {
      const first = fieldErrors(map, error.body.fields ?? {});
      if (first) byId(first).focus();
    }
    return false;
  }
}

const VIEWS = ['market', 'post', 'mine', 'edit', 'review-list', 'review'];
const TABS = { market: 'tab-market', post: 'tab-market', mine: 'tab-mine', edit: 'tab-mine', 'review-list': 'tab-review', review: 'tab-review' };

function show(view, focus) {
  for (const name of VIEWS) byId(name).hidden = name !== view;
  for (const tab of ['tab-market', 'tab-mine', 'tab-review']) {
    if (tab === TABS[view]) byId(tab).setAttribute('aria-current', 'page');
    else byId(tab).removeAttribute('aria-current');
  }
  window.scrollTo(0, 0);
  if (focus) byId(focus).focus();
}

const BADGES = { submitted: 'info', revision: 'report', approved: 'event' };
function statusBadge(status) {
  return h('span', { class: BADGES[status] ? `badge badge-${BADGES[status]}` : 'badge' }, statusText(status));
}
const plainBadge = (text) => h('span', { class: 'badge' }, text);

/** "Terima barang sampai 5 Februari 2027 · Barang diserahkan 9 Februari 2027" */
const datesText = (post) => [TEXTS.receiveByOn(formatDay(post.receiveBy)), TEXTS.handoverOn(formatDay(post.handover))].join(' · ');

/** A description list of a post's facts. */
function facts(el, rows) {
  el.replaceChildren(...rows.filter(Boolean).map(([term, value, cls]) => h('div', {},
    h('dt', {}, term),
    h('dd', { class: cls }, value))));
}

function weightText(post) {
  if (post.maxKg === null || post.maxKg === undefined) return '';
  const left = leftText(post);
  const parts = [left || kgText(post.maxKg)];
  if (post.leftUpdatedAt) parts.push(APPROVED.updated(formatTime(post.leftUpdatedAt)));
  return parts.join(' · ');
}

function postFacts(post, { contact = null } = {}) {
  const rows = [
    [TEXTS.changeFields.from, cityText(post.from) || TEXTS.noCity],
    [TEXTS.changeFields.to, cityText(post.to) || TEXTS.noCity],
    [APPROVED.receiveBy, formatDay(post.receiveBy)],
    [APPROVED.handover, formatDay(post.handover)],
    [TEXTS.leftKg, weightText(post) || TEXTS.empty],
    [TEXTS.maxKg, kgText(post.maxKg) || TEXTS.empty],
    [TEXTS.fee, feeText(post.fee) || TEXTS.empty],
  ];
  if (!post.trimmed) rows.push([TEXTS.details, post.details || TEXTS.noDetails, 'details']);
  if (contact) rows.push(...contact);
  return rows;
}

// --------------------------------------------------------------- routes ----
let me = null;
let isBoard = false;
/** The form has changes that are not saved. */
let dirty = false;

const ID = '([1-9][0-9]{0,15})';
const ROUTES = [
  [/^\/$/, () => showMarket()],
  [new RegExp(`^/jastip/${ID}$`), (m) => openMarketPost(m[1])],
  [/^\/saya$/, () => showMine()],
  [/^\/buka$/, () => openNew()],
  [new RegExp(`^/saya/${ID}$`), (m) => openMine(m[1])],
  [/^\/tinjauan$/, () => showReviewList(), true],
  [new RegExp(`^/tinjauan/${ID}$`), (m) => openReview(m[1]), true],
];

let currentPath = '/';

async function route() {
  const path = window.location.pathname;
  currentPath = path;
  for (const [pattern, open, board] of ROUTES) {
    const match = pattern.exec(path);
    if (!match) continue;
    if (board && !isBoard) break;
    await open(match);
    return;
  }
  window.history.replaceState(null, '', '/');
  currentPath = '/';
  await showMarket();
}

/** May the page leave the form? Asks when it has unsaved changes. */
async function mayLeave() {
  if (!dirty) return true;
  const ok = await ask(TEXTS.leaveConfirm, TEXTS.leave);
  if (ok) dirty = false;
  return ok;
}

function leave() {
  closeCityLists();
  current = null;
  reviewing = null;
  viewing = null;
}

async function go(path, { replace = false } = {}) {
  if (!(await mayLeave())) return false;
  leave();
  if (replace) window.history.replaceState(null, '', path);
  else if (path !== window.location.pathname) window.history.pushState(null, '', path);
  await route();
  return true;
}

/** A link inside the page: opens without a reload (a new tab still works). */
function link(href, text, className) {
  return h('a', {
    class: className,
    href,
    onclick: (event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      go(href).catch(stopQuietly);
    },
  }, text);
}

// --------------------------------------------------------- confirm dialog --
/** Asks a yes-or-no question in the confirm dialog: true for yes. */
function ask(text, yesLabel, { danger = true } = {}) {
  const dialog = byId('confirm-dialog');
  byId('confirm-text').textContent = text;
  const yes = byId('confirm-yes');
  yes.textContent = yesLabel;
  yes.className = danger ? 'btn btn-danger' : 'btn';
  return new Promise((resolve) => {
    const done = (answer) => {
      yes.removeEventListener('click', onYes);
      dialog.removeEventListener('close', onClose);
      resolve(answer);
    };
    const onYes = () => {
      dialog.returnValue = 'yes';
      dialog.close();
    };
    const onClose = () => done(dialog.returnValue === 'yes');
    dialog.returnValue = '';
    yes.addEventListener('click', onYes);
    dialog.addEventListener('close', onClose);
    dialog.showModal();
    byId('confirm-no').focus();
  });
}

function setUpConfirm() {
  byId('confirm-no').addEventListener('click', () => byId('confirm-dialog').close());
}

// --------------------------------------------------------------- market ----
/** The live posts, as the server sent them last. */
let marketPosts = [];

const touchesIreland = (post, end) => post[end]?.country === IRELAND;

function cityChoices(posts) {
  const seen = new Map();
  for (const post of posts) {
    for (const end of ['from', 'to']) {
      if (post[end] && !seen.has(post[end].id)) seen.set(post[end].id, post[end]);
    }
  }
  return [...seen.values()].sort((a, b) => cityText(a).localeCompare(cityText(b), 'id'));
}

function fillCityFilter() {
  const select = byId('m-city');
  const keep = select.value;
  const options = cityChoices(marketPosts).map((city) => h('option', { value: String(city.id) }, cityText(city)));
  select.replaceChildren(h('option', { value: '' }, TEXTS.allCities), ...options);
  select.value = options.some((o) => o.value === keep) ? keep : '';
}

/** The posts the filters let through, in the chosen order. */
function filtered() {
  const direction = byId('m-direction').value;
  const city = Number(byId('m-city').value) || null;
  const from = byId('m-from').value;
  const until = byId('m-until').value;
  const list = marketPosts.filter((post) => {
    if (direction === 'from' && !touchesIreland(post, 'from')) return false;
    if (direction === 'to' && !touchesIreland(post, 'to')) return false;
    if (city && post.from?.id !== city && post.to?.id !== city) return false;
    if (from && post.handover < from) return false;
    if (until && post.handover > until) return false;
    return true;
  });
  const soon = (a, b) => a.receiveBy.localeCompare(b.receiveBy) || a.handover.localeCompare(b.handover) || a.id - b.id;
  if (byId('m-sort').value === 'left') list.sort((a, b) => (Number(b.leftKg) - Number(a.leftKg)) || soon(a, b));
  else list.sort(soon);
  return list;
}

function postCard(post) {
  const badges = [];
  if (post.own) badges.push(plainBadge(TEXTS.ownBadge));
  if (post.changedAt) badges.push(plainBadge(APPROVED.changed));
  return h('li', { class: 'card post-card' },
    h('h3', { class: 'post-route' }, link(`/jastip/${post.id}`, routeText(post))),
    badges.length ? h('p', { class: 'item-badges' }, ...badges) : null,
    h('p', { class: 'post-line' }, icon('calendar'), h('span', {}, TEXTS.receiveByOn(formatDay(post.receiveBy)))),
    h('p', { class: 'post-line' }, icon('plane'), h('span', {}, TEXTS.handoverOn(formatDay(post.handover)))),
    h('p', { class: 'post-line' }, icon('weight'), h('span', {}, weightText(post))),
    h('p', { class: 'post-line post-fee' }, icon('luggage'), h('span', {}, `${TEXTS.fee}: ${feeText(post.fee)}`)));
}

function renderMarket() {
  const list = filtered();
  byId('market-list').replaceChildren(...list.map(postCard));
  byId('market-count').textContent = marketPosts.length ? TEXTS.count(list.length, marketPosts.length) : '';
  const empty = byId('market-empty');
  empty.textContent = marketPosts.length ? TEXTS.noMatch : TEXTS.noPosts;
  empty.hidden = list.length > 0;
}

async function showMarket() {
  const answer = await call('/api/market');
  marketPosts = answer.posts;
  fillCityFilter();
  renderMarket();
  show('market', 'market-title');
}

function setUpMarket() {
  const today = irishToday();
  for (const id of ['m-from', 'm-until']) {
    byId(id).min = today;
    byId(id).max = lastDate(today);
  }
  for (const id of ['m-direction', 'm-city', 'm-from', 'm-until', 'm-sort']) {
    byId(id).addEventListener('change', renderMarket);
  }
  byId('filters').addEventListener('submit', (event) => event.preventDefault());
  // "Hapus saringan" is a reset button: draw again once the form is reset.
  byId('filters').addEventListener('reset', () => setTimeout(renderMarket, 0));
}

// ------------------------------------------------------ one market post ----
/** The post open in the market view. */
let viewing = null;
/** Contacts shown after "Hubungi", for this page's life: id -> answer. */
const contacts = new Map();

const REPORT_FIELDS = {
  reason: ['report-reason-error', ['report-prohibited', 'report-scam', 'report-wrong', 'report-other']],
  note: ['report-note-error', ['report-note']],
};

function resetPostView() {
  say('post-msg', '');
  say('report-msg', '');
  byId('contact-card').hidden = true;
  byId('report-card').hidden = true;
  byId('report-open').setAttribute('aria-expanded', 'false');
  byId('report-form').reset();
  fieldErrors(REPORT_FIELDS);
  byId('report-send').disabled = false;
}

async function openMarketPost(id) {
  resetPostView();
  let post;
  try {
    post = await call(`/api/market/${id}`);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    viewing = null;
    byId('post-title').textContent = TEXTS.viewTitle;
    byId('post-badges').replaceChildren();
    for (const part of ['post-facts', 'post-author']) byId(part).replaceChildren();
    byId('post-facts').closest('.card').hidden = true;
    for (const part of ['post-safety', 'post-own', 'post-actions']) byId(part).hidden = true;
    say('post-msg', errorText(error.body), 'danger');
    show('post', 'post-title');
    return;
  }
  viewing = post;
  byId('post-title').textContent = routeText(post);
  const badges = [];
  if (post.own) badges.push(plainBadge(TEXTS.ownBadge));
  if (post.changedAt) badges.push(plainBadge(APPROVED.changed));
  byId('post-badges').replaceChildren(...badges);
  byId('post-facts').closest('.card').hidden = false;
  facts(byId('post-facts'), postFacts(post));
  byId('post-author').textContent = post.authorName ? TEXTS.openedBy(post.authorName) : '';
  byId('post-safety').hidden = false;
  byId('post-own').hidden = !post.own;
  byId('post-own-link').setAttribute('href', `/saya/${post.id}`);
  byId('post-actions').hidden = Boolean(post.own);
  if (contacts.has(post.id)) showContact(post, contacts.get(post.id));
  show('post', 'post-title');
}

function contactItem(label, value, href, sendLabel, iconName) {
  if (!value || !href) return null;
  return h('li', {},
    h('span', { class: 'label' }, label),
    h('span', { class: 'contact-value' }, value),
    h('a', { class: 'btn', href, target: '_blank', rel: 'noopener noreferrer' }, icon(iconName), sendLabel));
}

function showContact(post, contact) {
  const message = messageText(post, contact.name);
  byId('contact-title').textContent = contact.name ? TEXTS.openedBy(contact.name) : TEXTS.contactTitle;
  byId('contact-list').replaceChildren(...[
    contactItem(TEXTS.whatsapp, contact.whatsapp, whatsappLink(contact.whatsapp, message), TEXTS.sendWhatsapp, 'message-circle'),
    contactItem(TEXTS.email, contact.email, emailLink(contact.email, message), TEXTS.sendEmail, 'mail'),
  ].filter(Boolean));
  byId('contact-left').textContent = Number.isInteger(contact.left) ? TEXTS.contactLeft(contact.left) : '';
  byId('contact-card').hidden = false;
}

function setUpMarketPost() {
  // "Hubungi": the safety text again, then the server (counted, 20 a day).
  byId('contact-open').addEventListener('click', () => {
    if (!viewing) return;
    say('post-msg', '');
    if (contacts.has(viewing.id)) {
      showContact(viewing, contacts.get(viewing.id));
      byId('contact-title').focus();
      return;
    }
    say('contact-msg', '');
    byId('contact-dialog').showModal();
  });
  byId('contact-cancel').addEventListener('click', () => byId('contact-dialog').close());
  byId('contact-show').addEventListener('click', (event) => {
    const post = viewing;
    if (!post) return;
    busy(event.currentTarget, async () => {
      say('contact-msg', '');
      await tryApi('contact-msg', async () => {
        const contact = await call(`/api/market/${post.id}/contact`, { method: 'POST' });
        contacts.set(post.id, contact);
        byId('contact-dialog').close();
        showContact(post, contact);
        byId('contact-title').focus();
      });
    });
  });

  byId('report-open').addEventListener('click', () => {
    const card = byId('report-card');
    if (viewing?.reported) {
      say('post-msg', TEXTS.alreadyReported, 'info');
      return;
    }
    card.hidden = !card.hidden;
    byId('report-open').setAttribute('aria-expanded', String(!card.hidden));
    if (!card.hidden) byId('report-title').focus();
  });
  byId('report-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const post = viewing;
    if (!post) return;
    const reason = byId('report-form').querySelector('input[name="report-reason"]:checked')?.value ?? '';
    const note = byId('report-note').value.trim();
    const errors = {};
    if (!reason) errors.reason = FIELD_MESSAGES.reportReason;
    if ([...note].length > LIMITS.note) errors.note = FIELD_MESSAGES.note;
    say('report-msg', '');
    const first = fieldErrors(REPORT_FIELDS, errors);
    if (first) {
      byId(first).focus();
      return;
    }
    busy(byId('report-send'), async () => {
      const ok = await tryApi('report-msg', async () => {
        await call(`/api/market/${post.id}/report`, { method: 'POST', body: { reason, note } });
      }, REPORT_FIELDS);
      if (ok) {
        post.reported = true;
        say('report-msg', TEXTS.reported, 'success');
      }
    }).then(() => {
      if (post.reported) byId('report-send').disabled = true;
    });
  });
}

// ------------------------------------------------------------- my posts ----
function mineItem(post) {
  const meta = [datesText(post)];
  const extra = post.updatedAt ? TEXTS.changedAt(formatTime(post.updatedAt)) : '';
  return h('li', { class: 'item' },
    h('div', { class: 'item-text' },
      h('span', { class: 'item-badges' }, statusBadge(post.status), post.changedAt && post.status === 'approved' ? plainBadge(APPROVED.changed) : null),
      link(`/saya/${post.id}`, routeText(post), 'item-title'),
      h('span', { class: 'item-meta label' }, meta.join(' · ')),
      extra ? h('span', { class: 'item-meta' }, extra) : null,
      post.trimmed ? h('span', { class: 'item-meta' }, TEXTS.trimmed) : null));
}

async function showMine(message = '', kind = 'success') {
  const [who, list] = await Promise.all([call('/api/me'), call('/api/posts')]);
  me = who;
  byId('hello').textContent = TEXTS.hello(who.name);
  const open = list.posts.filter((p) => OPEN_STATUSES.includes(p.status));
  const past = list.posts.filter((p) => !OPEN_STATUSES.includes(p.status));
  byId('open-list').replaceChildren(...open.map(mineItem));
  byId('no-open').hidden = open.length > 0;
  byId('history-list').replaceChildren(...past.map(mineItem));
  byId('no-history').hidden = past.length > 0;
  say('mine-msg', message, kind);
  show('mine', 'hello');
}

// ------------------------------------------------------------- the form ----
/** The member's post open in the edit view (GET /api/posts/<id>), or null
 * for a new one. */
let current = null;
/** The chosen cities: { id, name, country, region? } or null. */
const chosen = { from: null, to: null };

const FORM_FIELDS = {
  from: ['f-from-error', ['f-from']],
  to: ['f-to-error', ['f-to']],
  receiveBy: ['f-receiveBy-error', ['f-receiveBy']],
  handover: ['f-handover-error', ['f-handover']],
  fee: ['f-fee-error', ['f-amount']],
  maxKg: ['f-maxKg-error', ['f-maxKg']],
  leftKg: ['f-leftKg-error', ['f-leftKg']],
  details: ['f-details-error', ['f-details']],
  whatsapp: ['f-whatsapp-error', ['f-whatsapp']],
  email: ['f-email-error', ['f-email']],
  contact: ['f-contact-error', ['f-whatsapp', 'f-email']],
};
const TICK_FIELDS = { ticks: ['ticks-error', ['tick-customs', 'tick-consent']] };

const editable = (post) => !post || ['draft', 'revision', 'approved'].includes(post.status);
const live = (post) => post?.status === 'approved';

/** The form's values in the API's shape (rules.js checkPost). */
function collect() {
  const fields = {
    from: chosen.from?.id ?? null,
    to: chosen.to?.id ?? null,
    receiveBy: byId('f-receiveBy').value,
    handover: byId('f-handover').value,
    fee: { amount: byId('f-amount').value.trim(), currency: byId('f-currency').value, unit: byId('f-unit').value },
    maxKg: byId('f-maxKg').value.trim(),
    leftKg: byId('f-leftKg').value.trim(),
    details: byId('f-details').value,
    whatsapp: byId('f-whatsapp').value,
    email: byId('f-email').value,
  };
  // A live post: "Sisa berat" has its own card; the form keeps what is saved.
  if (live(current)) fields.leftKg = current.leftKg;
  return fields;
}

/** The page's own check before the server's (the same rules). */
function checkForm(complete) {
  const known = (id) => [chosen.from, chosen.to].find((c) => c && c.id === id) ?? null;
  const { errors } = checkPost(collect(), { today: irishToday(), city: known, complete });
  // A live post's "Sisa berat" field is hidden: its message goes to the maximum.
  if (live(current) && errors.leftKg && !errors.maxKg) errors.maxKg = errors.leftKg;
  return errors;
}

function setCity(end, city) {
  chosen[end] = city;
  const input = byId(`f-${end}`);
  input.value = city ? cityText(city) : '';
  const note = byId(`f-${end}-chosen`);
  note.textContent = city ? TEXTS.cityChosen(cityOption(city)) : '';
  note.hidden = !city;
}

function fillForm(post) {
  setCity('from', post?.from ?? null);
  setCity('to', post?.to ?? null);
  byId('f-receiveBy').value = post?.receiveBy ?? '';
  byId('f-handover').value = post?.handover ?? '';
  byId('f-currency').value = post?.fee?.currency ?? 'EUR';
  byId('f-unit').value = post?.fee?.unit ?? 'kg';
  byId('f-amount').value = post?.fee ? inputNumber(post.fee.amount, post.fee.currency) : '';
  byId('f-maxKg').value = inputNumber(post?.maxKg ?? null);
  byId('f-leftKg').value = post && post.leftKg !== null && post.leftKg !== post.maxKg ? inputNumber(post.leftKg) : '';
  byId('f-details').value = post?.details ?? '';
  byId('f-whatsapp').value = post?.whatsapp ?? '';
  byId('f-email').value = post?.email ?? '';
  byId('f-leftKg').closest('.field').hidden = live(post);
  fieldErrors(FORM_FIELDS);
  const today = irishToday();
  for (const id of ['f-receiveBy', 'f-handover']) {
    byId(id).min = today;
    byId(id).max = lastDate(today);
  }
  const name = byId('f-name');
  if (me?.name) name.replaceChildren(TEXTS.posterName(me.name));
  else name.replaceChildren(TEXTS.posterNameMissing, ' ', h('a', { href: SETTINGS_URL }, TEXTS.settings));
  dirty = false;
}

/** The last decision with a reason of one kind ("revision", ...). */
function lastReason(post, kind) {
  const list = (post.decisions ?? []).filter((d) => d.decision === kind && d.reason);
  return list.length ? list[list.length - 1].reason : '';
}

function decisionLog(decisions, { board = false } = {}) {
  return decisions.slice().reverse().map((d) => {
    const who = !board ? '' : d.by === 'poster' ? TEXTS.byYou : d.by === 'board' ? TEXTS.byBoard : d.by ? TEXTS.byName(d.by) : TEXTS.byGone;
    return h('li', { class: 'log-entry' },
      h('p', { class: 'log-line' }, h('strong', {}, TEXTS.decisions[d.decision] ?? d.decision), ` · ${formatTime(d.at)}`, who ? ` · ${who}` : ''),
      d.reason ? h('p', { class: 'log-text' }, d.reason) : null);
  });
}

function renderEdit(post) {
  current = post;
  const isNew = !post;
  const status = post?.status ?? null;
  byId('edit-title').textContent = isNew ? TEXTS.newTitle : editable(post) ? `${TEXTS.editTitle}: ${routeText(post)}` : routeText(post);
  const badges = [];
  if (status) badges.push(statusBadge(status));
  if (live(post) && post.changedAt) badges.push(plainBadge(APPROVED.changed));
  byId('edit-badges').replaceChildren(...badges);

  // A reason from the board: "Perlu revisi", "Ditolak", "Diturunkan".
  const reasonKind = { revision: ['revision', TEXTS.reasonRevision], rejected: ['rejected', TEXTS.reasonRejected], removed: ['removed', TEXTS.reasonRemoved] }[status];
  const reason = reasonKind ? lastReason(post, reasonKind[0]) : '';
  byId('edit-reason').hidden = !reason;
  if (reason) {
    byId('edit-reason-title').textContent = reasonKind[1];
    byId('edit-reason-text').textContent = reason;
  }
  let note = '';
  if (status === 'submitted') note = TEXTS.waitingNote;
  else if (live(post)) note = TEXTS.liveNote;
  else if (!editable(post)) note = post.trimmed ? `${TEXTS.endedNote} ${TEXTS.trimmed}` : TEXTS.endedNote;
  say('edit-note', note, 'info');

  const canEdit = editable(post);
  byId('edit-form').hidden = !canEdit;
  byId('edit-facts-card').hidden = canEdit;
  if (canEdit) fillForm(post);
  else facts(byId('edit-facts'), postFacts(post, { contact: contactRows(post) }));

  byId('save').hidden = !canEdit;
  byId('save').textContent = live(post) ? TEXTS.saveChanges : TEXTS.saveDraft;
  byId('submit-open').hidden = !(isNew || status === 'draft' || status === 'revision');
  byId('withdraw').hidden = status !== 'submitted';
  byId('close-open').hidden = !live(post);
  const deletable = status === 'draft' || status === 'revision' || (status && !OPEN_STATUSES.includes(status));
  byId('delete-open').hidden = !deletable;
  byId('delete-label').textContent = status === 'draft' || status === 'revision' ? TEXTS.deleteDraft : TEXTS.deleteHistory;

  byId('left-card').hidden = !live(post);
  if (live(post)) {
    byId('left-kg').value = inputNumber(post.leftKg);
    byId('left-now').textContent = weightText(post);
    fieldError('left-kg-error', ['left-kg'], '');
  }
  const decisions = post?.decisions ?? [];
  byId('log-card').hidden = decisions.length === 0;
  byId('log').replaceChildren(...decisionLog(decisions));
  say('edit-msg', '');
  say('left-msg', '');
}

function contactRows(post) {
  const rows = [];
  if (post.whatsapp) rows.push([TEXTS.whatsappLabel, post.whatsapp]);
  if (post.email) rows.push([TEXTS.emailLabel, post.email]);
  if (!rows.length && !OPEN_STATUSES.includes(post.status)) rows.push([TEXTS.contactLegend, TEXTS.noContact]);
  return rows;
}

async function openNew() {
  if (!me) me = await call('/api/me');
  renderEdit(null);
  show('edit', 'edit-title');
}

async function openMine(id) {
  if (!me) me = await call('/api/me');
  let post;
  try {
    post = await call(`/api/posts/${id}`);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    await go('/saya', { replace: true });
    say('mine-msg', errorText(error.body), 'danger');
    return;
  }
  renderEdit(post);
  show('edit', 'edit-title');
}

/** Loads the open post again (after an action) and draws it. */
async function reloadCurrent() {
  const post = await call(`/api/posts/${current.id}`);
  renderEdit(post);
  return post;
}

/** Saves the form: a new draft (POST), or the open post (PUT). True when
 * saved; otherwise the messages are on the page. */
async function saveForm() {
  const complete = live(current);
  const errors = checkForm(complete);
  say('edit-msg', '');
  const first = fieldErrors(FORM_FIELDS, errors);
  if (first) {
    say('edit-msg', errorText({ error: 'invalid' }), 'danger');
    byId(first).focus();
    return false;
  }
  return tryApi('edit-msg', async () => {
    if (!current) {
      const made = await call('/api/posts', { method: 'POST', body: { fields: collect() } });
      dirty = false;
      window.history.replaceState(null, '', `/saya/${made.id}`);
      currentPath = `/saya/${made.id}`;
      current = { id: made.id };
      await reloadCurrent();
      return;
    }
    await call(`/api/posts/${current.id}`, { method: 'PUT', body: { rev: current.rev, fields: collect() } });
    dirty = false;
    await reloadCurrent();
  }, FORM_FIELDS);
}

function setUpEdit() {
  const form = byId('edit-form');
  form.addEventListener('submit', (event) => event.preventDefault());
  form.addEventListener('input', () => { dirty = true; });
  form.addEventListener('change', () => { dirty = true; });
  // Euro or rupiah: the amount's message follows the currency.
  byId('f-currency').addEventListener('change', () => fieldError('f-fee-error', ['f-amount'], ''));

  byId('save').addEventListener('click', (event) => {
    const wasLive = live(current);
    busy(event.currentTarget, async () => {
      if (await saveForm()) say('edit-msg', wasLive ? TEXTS.savedLive : TEXTS.saved, 'success');
    });
  });

  // "Kirim untuk ditinjau": save, check that every field is there, then
  // the two ticks.
  byId('submit-open').addEventListener('click', (event) => {
    busy(event.currentTarget, async () => {
      if (!current || dirty) {
        if (!(await saveForm())) return;
      }
      const errors = checkForm(true);
      const first = fieldErrors(FORM_FIELDS, errors);
      if (first) {
        say('edit-msg', errorText({ error: 'invalid' }), 'danger');
        byId(first).focus();
        return;
      }
      if (!me?.name) {
        say('edit-msg', errorText({ error: 'no_name' }), 'danger');
        return;
      }
      byId('tick-customs').checked = false;
      byId('tick-consent').checked = false;
      fieldErrors(TICK_FIELDS);
      say('submit-msg', '');
      byId('submit-name').textContent = TEXTS.posterName(me.name);
      byId('submit-dialog').showModal();
    });
  });
  byId('submit-cancel').addEventListener('click', () => byId('submit-dialog').close());
  byId('submit-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const customs = byId('tick-customs').checked;
    const consent = byId('tick-consent').checked;
    say('submit-msg', '');
    if (!customs || !consent) {
      fieldErrors(TICK_FIELDS, { ticks: FIELD_MESSAGES.ticks });
      byId(customs ? 'tick-consent' : 'tick-customs').focus();
      return;
    }
    fieldErrors(TICK_FIELDS);
    busy(byId('submit-send'), async () => {
      try {
        await call(`/api/posts/${current.id}/submit`, { method: 'POST', body: { rev: current.rev, customs, consent } });
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        const fields = error.body?.error === 'invalid' ? (error.body.fields ?? {}) : {};
        if (fields.ticks) {
          fieldErrors(TICK_FIELDS, fields);
          say('submit-msg', errorText(error.body), 'danger');
          return;
        }
        // Something in the form: close the dialog and show it there.
        byId('submit-dialog').close();
        say('edit-msg', errorText(error.body), 'danger');
        const first = fieldErrors(FORM_FIELDS, fields);
        if (first) byId(first).focus();
        return;
      }
      byId('submit-dialog').close();
      await reloadCurrent();
      say('edit-msg', TEXTS.submitted, 'success');
    });
  });

  byId('withdraw').addEventListener('click', (event) => {
    busy(event.currentTarget, async () => {
      say('edit-msg', '');
      const ok = await tryApi('edit-msg', async () => {
        await call(`/api/posts/${current.id}/withdraw`, { method: 'POST' });
      });
      if (ok) {
        await reloadCurrent();
        say('edit-msg', TEXTS.withdrawn, 'success');
      }
    });
  });

  // "Tutup jastip" is final: ask first (the approved question).
  byId('close-open').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    if (!(await ask(APPROVED.closeConfirm, APPROVED.close))) return;
    busy(button, async () => {
      say('edit-msg', '');
      const ok = await tryApi('edit-msg', async () => {
        await call(`/api/posts/${current.id}/close`, { method: 'POST' });
      });
      if (ok) {
        dirty = false;
        await reloadCurrent();
        say('edit-msg', TEXTS.closeDone, 'success');
      }
    });
  });

  byId('delete-open').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    if (!(await ask(TEXTS.deleteConfirm, TEXTS.confirmDelete))) return;
    busy(button, async () => {
      say('edit-msg', '');
      const ok = await tryApi('edit-msg', async () => {
        await call(`/api/posts/${current.id}`, { method: 'DELETE' });
      });
      if (ok) {
        dirty = false;
        leave();
        window.history.pushState(null, '', '/saya');
        currentPath = '/saya';
        await showMine(TEXTS.deleted);
      }
    });
  });

  byId('left-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const leftKg = byId('left-kg').value.trim();
    say('left-msg', '');
    busy(byId('left-save'), async () => {
      const ok = await tryApi('left-msg', async () => {
        await call(`/api/posts/${current.id}/left`, { method: 'POST', body: { leftKg } });
      }, { leftKg: ['left-kg-error', ['left-kg']] });
      if (ok) {
        // Keep what is typed in the form; take the new weight and rev.
        const post = await call(`/api/posts/${current.id}`);
        current.rev = post.rev;
        current.leftKg = post.leftKg;
        current.leftUpdatedAt = post.leftUpdatedAt;
        byId('left-kg').value = inputNumber(post.leftKg);
        byId('left-now').textContent = weightText(post);
        fieldError('left-kg-error', ['left-kg'], '');
        say('left-msg', TEXTS.leftSaved, 'success');
      }
    });
  });
}

// ------------------------------------------------- city picker (combobox) --
// A text box with a list under it (WAI-ARIA combobox): type 2 letters, move
// with the arrow keys, choose with Enter or a tap, close with Escape.
const cityState = { from: { timer: null, ask: 0, active: -1, results: [] }, to: { timer: null, ask: 0, active: -1, results: [] } };

function closeCityList(end) {
  const input = byId(`f-${end}`);
  const list = byId(`f-${end}-list`);
  clearTimeout(cityState[end].timer);
  cityState[end].ask += 1;
  list.hidden = true;
  list.replaceChildren();
  input.setAttribute('aria-expanded', 'false');
  input.removeAttribute('aria-activedescendant');
  cityState[end].active = -1;
  cityState[end].results = [];
}

function closeCityLists() {
  closeCityList('from');
  closeCityList('to');
}

function markActive(end, index) {
  const state = cityState[end];
  const input = byId(`f-${end}`);
  const options = [...byId(`f-${end}-list`).querySelectorAll('[role="option"]')];
  state.active = options.length ? (index + options.length) % options.length : -1;
  options.forEach((option, i) => option.setAttribute('aria-selected', String(i === state.active)));
  if (state.active >= 0) {
    input.setAttribute('aria-activedescendant', options[state.active].id);
    options[state.active].scrollIntoView({ block: 'nearest' });
  } else {
    input.removeAttribute('aria-activedescendant');
  }
}

function pickCity(end, city) {
  setCity(end, city);
  closeCityList(end);
  dirty = true;
  fieldError(`f-${end}-error`, [`f-${end}`], '');
}

function showCities(end, results) {
  const list = byId(`f-${end}-list`);
  const input = byId(`f-${end}`);
  cityState[end].results = results;
  if (!results.length) {
    list.replaceChildren(h('li', { class: 'city-none', role: 'presentation' }, TEXTS.cityNone));
  } else {
    list.replaceChildren(...results.map((city, i) => h('li', {
      id: `f-${end}-option-${i}`,
      role: 'option',
      'aria-selected': 'false',
      onmousedown: (event) => event.preventDefault(),
      onclick: () => pickCity(end, city),
    }, cityOption(city))));
  }
  list.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  cityState[end].active = -1;
}

function setUpCity(end) {
  const input = byId(`f-${end}`);
  const state = cityState[end];
  input.addEventListener('input', () => {
    // Typing again forgets the city chosen before.
    if (chosen[end] && input.value !== cityText(chosen[end])) {
      chosen[end] = null;
      byId(`f-${end}-chosen`).hidden = true;
    }
    clearTimeout(state.timer);
    const q = input.value.trim();
    if (q.length < 2) {
      closeCityList(end);
      return;
    }
    state.timer = setTimeout(async () => {
      state.ask += 1;
      const ask = state.ask;
      try {
        const answer = await call(`/api/cities?q=${encodeURIComponent(q)}`);
        if (ask === state.ask && document.activeElement === input) showCities(end, answer.cities);
      } catch (error) {
        if (!(error instanceof ApiError)) stopQuietly(error);
      }
    }, CITY_WAIT_MS);
  });
  input.addEventListener('keydown', (event) => {
    const open = !byId(`f-${end}-list`).hidden;
    if (event.key === 'ArrowDown' && open) {
      event.preventDefault();
      markActive(end, state.active + 1);
    } else if (event.key === 'ArrowUp' && open) {
      event.preventDefault();
      markActive(end, state.active - 1);
    } else if (event.key === 'Enter' && open && state.active >= 0) {
      event.preventDefault();
      pickCity(end, state.results[state.active]);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      closeCityList(end);
    }
  });
  input.addEventListener('blur', () => closeCityList(end));
}

// ---------------------------------------------------------------- review ----
/** The post open in the board's view. */
let reviewing = null;

const DECIDE_FIELDS = {
  decision: ['decide-error', ['decide-approved', 'decide-revision', 'decide-rejected']],
  reason: ['decide-reason-error', ['decide-reason']],
};
const TAKEDOWN_FIELDS = { reason: ['takedown-reason-error', ['takedown-reason']] };

const soon = (post) => Number.isInteger(post.daysLeft) && post.daysLeft <= LIMITS.soonDays;

function reviewItem(post, meta) {
  const badges = [statusBadge(post.status)];
  if (post.status === 'submitted' && soon(post)) badges.unshift(h('span', { class: 'badge badge-report' }, APPROVED.soon));
  if (post.own) badges.push(plainBadge(TEXTS.ownBadge));
  return h('li', { class: 'item' },
    h('div', { class: 'item-text' },
      h('span', { class: 'item-badges' }, ...badges),
      link(`/tinjauan/${post.id}`, routeText(post), 'item-title'),
      h('span', { class: 'item-meta label' }, datesText(post)),
      ...meta.filter(Boolean).map((text) => h('span', { class: 'item-meta' }, text))));
}

async function showReviewList(message = '') {
  const list = await call('/api/review', { review: true });
  byId('waiting-list').replaceChildren(...list.waiting.map((p) => reviewItem(p, [
    Number.isInteger(p.daysLeft) ? TEXTS.daysLeft(p.daysLeft) : '',
    p.submittedAt ? TEXTS.sentAt(formatTime(p.submittedAt)) : '',
  ])));
  byId('no-waiting').hidden = list.waiting.length > 0;
  byId('reported-list').replaceChildren(...list.reported.map((p) => reviewItem(p, [TEXTS.reportsCount(p.reports, formatTime(p.lastReportAt))])));
  byId('no-reported').hidden = list.reported.length > 0;
  byId('changed-list').replaceChildren(...list.changed.map((p) => reviewItem(p, [p.changedAt ? TEXTS.changedAt(formatTime(p.changedAt)) : ''])));
  byId('no-changed').hidden = list.changed.length > 0;
  say('review-list-msg', message, 'success');
  show('review-list', 'review-list-title');
}

/** One changed value as text, for the board. */
function changeValue(field, value) {
  if (value === null || value === undefined || value === '') return TEXTS.empty;
  if (field === 'from' || field === 'to') return cityText(value) || TEXTS.empty;
  if (field === 'receive_by' || field === 'handover') return formatDay(value);
  if (field === 'fee') return feeText(value) || TEXTS.empty;
  if (field === 'max_kg') return kgText(value);
  return String(value);
}

function changeItem(change) {
  const label = TEXTS.changeFields[change.field] ?? change.field;
  const body = change.field === 'contact'
    ? h('p', { class: 'log-text' }, APPROVED.contactChanged)
    : h('p', { class: 'log-text change' },
      h('del', {}, changeValue(change.field, change.old)), ' → ', h('ins', {}, changeValue(change.field, change.new)));
  return h('li', { class: 'log-entry' },
    h('p', { class: 'log-line' }, h('strong', {}, label), ` · ${formatTime(change.at)}`),
    body);
}

function reportItem(report) {
  return h('li', { class: 'log-entry' },
    h('p', { class: 'log-line' },
      h('strong', {}, APPROVED.reportReasons[report.reason] ?? report.reason),
      ` · ${formatTime(report.at)} · ${report.handled ? TEXTS.reportHandled : TEXTS.reportOpen}`),
    report.note ? h('p', { class: 'log-text' }, report.note) : null);
}

function renderReview(post) {
  reviewing = post;
  byId('review-title').textContent = routeText(post);
  const badges = [statusBadge(post.status)];
  if (post.status === 'submitted' && soon(post)) badges.unshift(h('span', { class: 'badge badge-report' }, APPROVED.soon));
  if (post.status === 'approved' && post.changedAt) badges.push(plainBadge(APPROVED.changed));
  if (post.own) badges.push(plainBadge(TEXTS.ownBadge));
  byId('review-badges').replaceChildren(...badges);
  byId('review-own').hidden = !post.own;
  byId('review-inactive').hidden = post.posterActive !== false;
  facts(byId('review-facts'), postFacts(post));
  byId('review-poster').textContent = post.authorName ? TEXTS.poster(post.authorName) : TEXTS.posterUnknown;
  const kinds = [post.hasWhatsapp ? TEXTS.whatsapp : '', post.hasEmail ? TEXTS.email : ''].filter(Boolean);
  byId('review-contact').textContent = kinds.length ? TEXTS.contactKinds(kinds.join(', ')) : TEXTS.noContact;

  // Decide: only a waiting post, and never one's own.
  const decide = post.status === 'submitted' && !post.own;
  byId('decide-card').hidden = !decide;
  byId('decide-form').reset();
  setDecideOpen(true);
  fieldErrors(DECIDE_FIELDS);
  say('decide-msg', '');

  byId('takedown-box').hidden = !(post.status === 'approved' && !post.own);
  byId('takedown-open').hidden = false;
  say('takedown-msg', '');

  byId('reports-card').hidden = post.reports.length === 0;
  byId('reports').replaceChildren(...post.reports.map(reportItem));
  byId('handled').hidden = !post.reports.some((r) => !r.handled);
  say('handled-msg', '');

  byId('changes-card').hidden = post.changes.length === 0;
  byId('changes').replaceChildren(...post.changes.map(changeItem));
  byId('changes-seen-at').textContent = post.changesSeenAt ? TEXTS.changesSeen(formatTime(post.changesSeenAt)) : '';
  byId('changes-seen-at').hidden = !post.changesSeenAt;
  byId('seen').hidden = !post.changes.some((c) => !post.changesSeenAt || c.at > post.changesSeenAt);
  say('seen-msg', '');

  byId('review-log').replaceChildren(...decisionLog(post.decisions, { board: true }));
  const others = post.history.filter((p) => p.id !== post.id);
  byId('other-list').replaceChildren(...others.map((p) => h('li', { class: 'log-entry' },
    h('p', { class: 'log-line' }, statusBadge(p.status), ' ', link(`/tinjauan/${p.id}`, routeText(p))),
    h('p', { class: 'log-text label' }, datesText(p)))));
  byId('no-other').hidden = others.length > 0;
}

/** The decision form on or off (off after a decision: the message stays). */
function setDecideOpen(on) {
  for (const el of byId('decide-form').querySelectorAll('input, textarea')) el.disabled = !on;
  byId('decide-send').hidden = !on;
}

async function openReview(id) {
  let post;
  try {
    post = await call(`/api/review/${id}`, { review: true });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    await go('/tinjauan', { replace: true });
    say('review-list-msg', errorText(error.body), 'danger');
    return;
  }
  renderReview(post);
  show('review', 'review-title');
}

const reloadReview = async () => renderReview(await call(`/api/review/${reviewing.id}`, { review: true }));

function setUpReview() {
  byId('decide-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const post = reviewing;
    const decision = byId('decide-form').querySelector('input[name="decision"]:checked')?.value ?? '';
    const reasonText = byId('decide-reason').value;
    const errors = {};
    if (!decision) errors.decision = TEXTS.needDecision;
    let reason = null;
    if (decision && decision !== 'approved') {
      reason = checkReason(reasonText);
      if (reason === null) errors.reason = FIELD_MESSAGES.reason;
    } else if (decision === 'approved' && reasonText.trim()) {
      reason = checkReason(reasonText);
    }
    say('decide-msg', '');
    const first = fieldErrors(DECIDE_FIELDS, errors);
    if (first) {
      byId(first).focus();
      return;
    }
    busy(byId('decide-send'), async () => {
      const ok = await tryApi('decide-msg', async () => {
        await call(`/api/review/${post.id}/decide`, { method: 'POST', body: { decision, reason }, review: true });
      }, DECIDE_FIELDS);
      if (!ok) return;
      await reloadReview();
      // The answer next to the button that was pressed.
      byId('decide-card').hidden = false;
      setDecideOpen(false);
      say('decide-msg', TEXTS.decided, 'success');
    });
  });

  byId('takedown-open').addEventListener('click', () => {
    byId('takedown-reason').value = '';
    fieldErrors(TAKEDOWN_FIELDS);
    say('takedown-dialog-msg', '');
    byId('takedown-dialog').showModal();
  });
  byId('takedown-cancel').addEventListener('click', () => byId('takedown-dialog').close());
  byId('takedown-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const reason = checkReason(byId('takedown-reason').value);
    say('takedown-dialog-msg', '');
    if (reason === null) {
      fieldErrors(TAKEDOWN_FIELDS, { reason: FIELD_MESSAGES.reason });
      byId('takedown-reason').focus();
      return;
    }
    fieldErrors(TAKEDOWN_FIELDS);
    busy(byId('takedown-send'), async () => {
      const ok = await tryApi('takedown-dialog-msg', async () => {
        await call(`/api/review/${reviewing.id}/takedown`, { method: 'POST', body: { reason }, review: true });
      }, TAKEDOWN_FIELDS);
      if (!ok) return;
      byId('takedown-dialog').close();
      await reloadReview();
      byId('takedown-box').hidden = false;
      byId('takedown-open').hidden = true;
      say('takedown-msg', TEXTS.takenDown, 'success');
    });
  });

  byId('handled').addEventListener('click', (event) => {
    busy(event.currentTarget, async () => {
      say('handled-msg', '');
      let handled = 0;
      const ok = await tryApi('handled-msg', async () => {
        ({ handled } = await call(`/api/review/${reviewing.id}/handled`, { method: 'POST', review: true }));
      });
      if (!ok) return;
      await reloadReview();
      say('handled-msg', TEXTS.handledDone(handled), 'success');
    });
  });

  byId('seen').addEventListener('click', (event) => {
    busy(event.currentTarget, async () => {
      say('seen-msg', '');
      const ok = await tryApi('seen-msg', async () => {
        await call(`/api/review/${reviewing.id}/seen`, { method: 'POST', review: true });
      });
      if (!ok) return;
      await reloadReview();
      say('seen-msg', TEXTS.seenDone, 'success');
    });
  });
}

/** Board or not: the review list answers only with jastip:review. */
async function checkBoard() {
  try {
    await call('/api/review', { review: true, mayDeny: true });
    return true;
  } catch (error) {
    if (error instanceof ApiError) return false;
    throw error;
  }
}

// ---------------------------------------------------------------- start ----
function stopQuietly(error) {
  if (error instanceof Stop) return;
  gate(MESSAGES.error, { role: 'alert' });
}

function setUp() {
  setUpConfirm();
  setUpMarket();
  setUpMarketPost();
  setUpEdit();
  setUpCity('from');
  setUpCity('to');
  setUpReview();
  for (const [id, path] of [['tab-market', '/'], ['tab-mine', '/saya'], ['tab-review', '/tinjauan'], ['new-post', '/buka'], ['post-own-link', null]]) {
    byId(id).addEventListener('click', (event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      go(path ?? event.currentTarget.getAttribute('href')).catch(stopQuietly);
    });
  }
  document.querySelectorAll('[data-back]').forEach((button) => button.addEventListener('click', () => busy(button, () => go(button.dataset.back))));
  window.addEventListener('popstate', () => {
    mayLeave().then((ok) => {
      if (!ok) {
        // Stay: put the address back.
        window.history.pushState(null, '', currentPath);
        return null;
      }
      leave();
      return route();
    }).catch(stopQuietly);
  });
  window.addEventListener('beforeunload', (event) => {
    if (dirty) event.preventDefault();
  });
}

async function main() {
  const response = await fetch('/config.json', { cache: 'no-store' });
  if (!response.ok) throw new Error('config');
  config = await response.json();
  // Sign-in stays off until the admin sets JASTIP_APP_ID (docs/setup.md).
  if (!config.appId) {
    gate(MESSAGES.notReady, { kind: 'info', back: true });
    return;
  }
  client = new LogtoClient(clientConfig({
    endpoint: config.endpoint,
    appId: config.appId,
    resources: [config.resource, config.reviewResource],
    scopes: SCOPES,
  }));
  signIn = createSignIn({
    client, key: 'ppi-jastip:signin', scopesKey: 'ppi-jastip:scopes', scopes: SCOPES, callbackPath: '/callback',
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
    // A token without app:jastip: sign in once more (prompt consent) first.
    gate(MESSAGES.loading);
    if (await signIn.retry().catch(() => false)) return;
    gate(MESSAGES.denied, { kind: 'warning', back: true });
    return;
  }
  if (!access?.ok) {
    gate(MESSAGES.unavailable, { role: 'alert' });
    return;
  }
  me = await access.json();
  signIn.done();
  signIn.watch(config.resource, () => { goSignIn(MESSAGES.sessionEnded); });

  isBoard = await checkBoard();
  byId('tab-review').hidden = !isBoard;
  setUp();
  await route();
  byId('gate').hidden = true;
  byId('app').hidden = false;
}

main().catch(stopQuietly);
