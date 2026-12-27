// The Tulis Artikel page. Signs in with Logto as the app "PPI Artikel",
// asking for openid, profile, app:artikel on the platform's API resource
// (every verified member) and artikel:review on this app's own resource
// (the board only; Logto leaves it out for everyone else). No email, no
// offline_access. Sign-in works as in every PPI app (signin.js). Every API
// call carries a fresh access token; the server checks the permission on
// each one.
//
// Parts of the page (the address shows which):
//   /                 the member's articles
//   /tulis/<id>       one article: the editor (autosave), or read-only while
//                     it is locked for review
//   /tinjauan         the board's list (the tab shows only with artikel:review)
//   /tinjauan/<id>    one article for the board: decide, fix a typo,
//                     publish, take down
//
// Browser storage used by this page (privacy notice, section 9):
//   - Logto's sign-in tokens (the SDK's own keys "logto:<app ID>:…")
//   - sessionStorage "ppi-artikel:signin" and localStorage
//     "ppi-artikel:scopes": the page to open after the sign-in and the
//     scopes asked for (signin.js)
//   - localStorage "ppi:theme" (/ui/theme.js; not this script)
// Nothing else; no cookies. Articles and photos live on the server.
//
// Every value goes into the page as text (textContent, value or text
// nodes), never as HTML. The article is Tiptap JSON (editor.js), drawn
// read-only by render.js; neither makes HTML from a string.

import LogtoClient from '@logto/browser';

import { LIMITS, emptyDoc, fixSize } from './content.js';
import { fixChanges, trimSame } from './diff.js';
import { bindToolbar, createEditor, figureIds } from './editor.js';
import { PhotoError, preparePhoto } from './images.js';
import {
  APPROVED, ERRORS, MESSAGES, TEXTS, bylineText, errorText, formatDate, formatTime, statusText,
} from './labels.js';
import { renderDoc } from './render.js';
import { allowedHref } from './schema.js';
import { clientConfig, createSignIn, sessionEnded, signInUnavailable } from './signin.js';

const SCOPES = ['app:artikel', 'artikel:review'];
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
// GIVE_UP_MS. Never for a photo upload (once: true): a second try could
// store it twice.
const SLOW_MS = 2_000;
const RETRY_MS = 3_000;
const GIVE_UP_MS = 90_000;
const NOT_READY = new Set([502, 503, 504]);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
/** Autosave: 3 s after the last change; again after "too fast". */
const AUTOSAVE_MS = 3_000;
const TOO_FAST_MS = 3_500;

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

/** An API answer that is not OK: { error, reason?, ... } from the server. */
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
 * An API call: the answer's JSON, or ApiError. `photo` sends a file as the
 * body. A 403 "forbidden" means the account lost app:artikel (the page
 * stops), except with `mayDeny` (the board check: no tab, nothing else).
 */
async function call(path, { method = 'GET', body, photo, once = false, review = false, mayDeny = false } = {}) {
  const headers = {};
  let payload;
  if (photo) {
    headers['Content-Type'] = photo.type;
    payload = photo;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const response = await authFetch(path, { method, headers, body: payload, once, review });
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

// Photos come from the app with the token (the bucket is private) and are
// shown as blob: addresses, one per photo for the page's life.
const photos = new Map();
function photo(id, review = false) {
  const key = `${review ? 'review' : 'own'}:${id}`;
  if (!photos.has(key)) {
    const loading = (async () => {
      const response = await authFetch(`/api/${review ? 'review/' : ''}images/${encodeURIComponent(id)}`, { review });
      if (!response.ok) throw new ApiError(response.status, null);
      return URL.createObjectURL(await response.blob());
    })();
    loading.catch(() => photos.delete(key));
    photos.set(key, loading);
  }
  return photos.get(key);
}
const ownPhoto = (id) => photo(id, false);
const reviewPhoto = (id) => photo(id, true);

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

/** Runs `work`; an API error becomes the message in `errorId`. */
async function tryApi(errorId, work) {
  try {
    await work();
    return true;
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    say(errorId, errorText(error.body), 'danger');
    return false;
  }
}

const VIEWS = ['home', 'edit', 'review-list', 'review'];
/** From 1024 px the page is wider (style.css main.container.wide) for the
 * writer and for the typo-fix form; reading views stay at 720 px. */
function setWide(on) {
  document.querySelector('main.container')?.classList.toggle('wide', on);
}

function show(view, focus) {
  for (const name of VIEWS) byId(name).hidden = name !== view;
  setWide(view === 'edit');
  const board = view.startsWith('review');
  byId(board ? 'tab-review' : 'tab-mine').setAttribute('aria-current', 'page');
  byId(board ? 'tab-mine' : 'tab-review').removeAttribute('aria-current');
  window.scrollTo(0, 0);
  if (focus) byId(focus).focus();
}

/** One line of text with spaces and line breaks made single spaces (the
 * server takes titles and summaries on one line). */
const oneLine = (value) => value.replace(/\s+/g, ' ').trim();

const BADGES = { draft: 'info', revision: 'info', submitted: 'report', approved: 'event' };
function badge(el, item) {
  el.textContent = statusText(item);
  el.className = item.live || BADGES[item.state] ? `badge badge-${item.live ? 'event' : BADGES[item.state]}` : 'badge';
}

const websiteNote = () => (me?.websiteLive ? APPROVED.websiteLive : APPROVED.websiteNotLive);

// --------------------------------------------------------------- routes ----
let me = null;
let isBoard = false;

const ID = '([1-9][0-9]{0,15})';
const ROUTES = [
  [/^\/$/, () => showHome()],
  [new RegExp(`^/tulis/${ID}$`), (m) => openArticle(m[1])],
  [/^\/tinjauan$/, () => showReviewList(), true],
  [new RegExp(`^/tinjauan/${ID}$`), (m) => openReview(m[1]), true],
];

async function route() {
  const path = window.location.pathname;
  for (const [pattern, open, board] of ROUTES) {
    const match = pattern.exec(path);
    if (!match) continue;
    if (board && !isBoard) break;
    await open(match);
    return;
  }
  window.history.replaceState(null, '', '/');
  await showHome();
}

/** Leaves the current part of the page: saves the article first. */
async function leave() {
  if (current) {
    await saveNow();
    clearTimeout(saveTimer);
    current = null;
  }
  closeEditor();
  closeFix();
  reviewing = null;
}

async function go(path) {
  await leave();
  if (path !== window.location.pathname) window.history.pushState(null, '', path);
  await route();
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

// ----------------------------------------------------------------- home ----
function articleItem(item) {
  const meta = [TEXTS.updated(formatTime(item.updatedAt))];
  if (item.live && item.liveAt) meta.push(TEXTS.liveSince(formatTime(item.liveAt)));
  const state = h('span', {});
  badge(state, item);
  return h('li', { class: 'item' },
    h('div', { class: 'item-text' },
      state,
      link(`/tulis/${item.id}`, item.title || TEXTS.untitled, 'item-title'),
      h('span', { class: 'item-meta' }, meta.join(' · ')),
      item.deleteOn?.warn ? h('span', { class: 'item-meta item-warning' }, APPROVED.deleteWarning(formatDate(item.deleteOn.date))) : null));
}

async function showHome(error = '') {
  const [who, list] = await Promise.all([call('/api/me'), call('/api/articles')]);
  me = who;
  byId('hello').textContent = TEXTS.hello(who.name);
  say('website-note', websiteNote(), 'info');
  byId('articles').replaceChildren(...list.articles.map(articleItem));
  byId('no-articles').hidden = list.articles.length > 0;
  say('home-error', error, 'danger');
  show('home', 'hello');
}

async function newArticle(button) {
  await busy(button, async () => {
    say('home-error', '');
    await tryApi('home-error', async () => {
      const made = await call('/api/articles', { method: 'POST', body: { language: 'id' } });
      await go(`/tulis/${made.id}`);
    });
  });
}

// ---------------------------------------------------------- one article ----
/** The article open in the editor (getOwn), with the rev the server has. */
let current = null;
let ed = null;
let dirty = false;
let saving = null;
let saveTimer = null;
/** Saving stopped: changed elsewhere, or the article left the writer's hands. */
let blocked = false;
let updateToolbar = () => {};

const editable = (article) => ['draft', 'revision'].includes(article?.state);

function closeEditor() {
  const old = ed;
  ed = null;
  old?.destroy();
  dirty = false;
  blocked = false;
}

function setSaveStatus(kind) {
  byId('save-status').textContent = { saved: TEXTS.saved, unsaved: TEXTS.unsaved, saving: TEXTS.saving }[kind] ?? '';
}

function markDirty() {
  if (!current || !editable(current) || blocked) return;
  dirty = true;
  setSaveStatus('unsaved');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveNow().catch(stopQuietly); }, AUTOSAVE_MS);
}

function draftBody() {
  return {
    rev: current.rev,
    title: oneLine(byId('title').value),
    summary: oneLine(byId('summary').value),
    category: byId('category').value || null,
    language: byId('language').value,
    cover: current.cover ?? null,
    content: ed.getJSON(),
  };
}

/** Saves the article if it changed: true when the server has it all. */
async function saveNow() {
  clearTimeout(saveTimer);
  while (saving) await saving;
  if (!current || !ed || !dirty) return true;
  if (blocked) return false;
  const article = current;
  const body = draftBody();
  dirty = false;
  setSaveStatus('saving');
  saving = (async () => {
    try {
      const answer = await call(`/api/articles/${article.id}`, { method: 'PUT', body });
      article.rev = answer.rev;
      if (current !== article) return true;
      say('edit-error', '');
      setSaveStatus(dirty ? 'unsaved' : 'saved');
      return !dirty;
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (current !== article) return false;
      dirty = true;
      setSaveStatus('unsaved');
      if (error.body.error === 'too_fast') {
        saveTimer = setTimeout(() => { saveNow().catch(stopQuietly); }, TOO_FAST_MS);
        return false;
      }
      if (['changed', 'wrong_state', 'not_found'].includes(error.body.error)) blocked = true;
      say('edit-error', errorText(error.body), 'danger');
      return false;
    } finally {
      saving = null;
    }
  })();
  return saving;
}

function lockedNote(article) {
  if (article.state === 'submitted') return TEXTS.lockedSubmitted;
  if (article.state === 'approved') return article.live ? TEXTS.lockedApprovedLive : TEXTS.lockedApproved;
  if (article.state === 'rejected') return article.live ? TEXTS.lockedRejectedLive : TEXTS.lockedRejected;
  return '';
}

/** The board's last reason, for an article back with the writer. */
function lastReason(article) {
  if (!['revision', 'rejected'].includes(article.state)) return null;
  const entry = [...(article.log ?? [])].reverse().find((e) => ['revision', 'rejected', 'takedown'].includes(e.decision));
  if (!entry?.reason) return null;
  const title = { revision: TEXTS.reasonRevision, rejected: TEXTS.reasonRejected, takedown: TEXTS.reasonTakedown }[entry.decision];
  return { title, text: entry.reason };
}

function showCover(id, editing) {
  byId('cover-box').hidden = !id;
  byId('cover-remove').hidden = !id || !editing;
  const img = byId('cover-img');
  img.removeAttribute('src');
  if (id) {
    ownPhoto(id).then((url) => { if (current?.cover === id) img.src = url; }, () => {
      if (current?.cover === id) byId('cover-box').hidden = true;
    });
  }
}

/** The fixes made by the board: each changed word, struck out or added. */
function fixList(fixes) {
  return fixes.map((fix) => {
    const changes = fixChanges(fix.before, fix.after) ?? [];
    return h('div', { class: 'fix' },
      h('p', { class: 'fix-at' }, TEXTS.fixAt(formatTime(fix.at))),
      ...changes.map((change) => h('div', { class: 'fix-change' },
        h('p', { class: 'fix-field' }, TEXTS.fixField[change.field]),
        h('p', { class: 'diff' }, ...trimSame(change.parts).map((part) => {
          if (part.op === 'same') return part.text;
          const tag = part.op === 'del' ? 'del' : 'ins';
          return h(tag, {}, h('span', { class: 'visually-hidden' }, `[${part.op === 'del' ? TEXTS.removed : TEXTS.added}: `), part.text, h('span', { class: 'visually-hidden' }, ']'));
        })))));
  });
}

function renderArticle(article) {
  closeEditor();
  current = article;
  const editing = editable(article);
  byId('edit-title').textContent = editing ? TEXTS.editTitle : TEXTS.viewTitle;
  badge(byId('edit-state'), article);
  setSaveStatus(editing ? 'saved' : '');
  say('delete-warning', article.deleteOn?.warn ? APPROVED.deleteWarning(formatDate(article.deleteOn.date)) : '', 'warning');
  const reason = lastReason(article);
  byId('edit-reason').hidden = !reason;
  byId('edit-reason-title').textContent = reason?.title ?? '';
  byId('edit-reason-text').textContent = reason?.text ?? '';
  say('locked-note', lockedNote(article), 'info');

  byId('title').value = article.title ?? '';
  byId('summary').value = article.summary ?? '';
  byId('category').value = article.category ?? '';
  byId('language').value = article.language ?? 'id';
  for (const id of ['title', 'summary', 'category', 'language', 'cover-file']) byId(id).disabled = !editing;
  byId('cover-pick').hidden = !editing;
  showCover(article.cover, editing);

  byId('editor-bar').hidden = !editing;
  byId('table-tools').hidden = true;
  ed = createEditor({
    element: byId('editor'),
    content: article.content ?? emptyDoc(),
    editable: editing,
    photo: ownPhoto,
    texts: TEXTS,
    onChange: markDirty,
    onState: () => updateToolbar(),
    onEditPhoto: (attrs, done) => openPhotoDialog({ edit: attrs, done }),
    onFiles: (files) => { addPhoto(files[0]).catch(stopQuietly); },
    attributes: { 'aria-labelledby': 'content-label', 'aria-describedby': 'content-help' },
  });
  updateToolbar();

  byId('submit-open').hidden = !editing;
  byId('withdraw').hidden = article.state !== 'submitted';
  byId('reopen').hidden = !(article.state === 'approved' || (article.state === 'rejected' && article.live));
  byId('unpublish').hidden = !article.live;

  const mode = article.byline;
  const shown = mode ? bylineText(mode, { name: article.bylineName, university: article.bylineUniversity, level: article.bylineLevel }) : '';
  byId('byline-current').textContent = mode ? TEXTS.bylineShown(shown || APPROVED.bylines[mode]) : TEXTS.bylineNone;
  byId('byline-open').hidden = !mode;

  byId('fixes').replaceChildren(...fixList(article.fixes ?? []));
  byId('fixes-card').hidden = !(article.fixes ?? []).length;
  const log = [...(article.log ?? [])].reverse();
  byId('log').replaceChildren(...log.map((entry) => h('li', { class: 'log-entry' },
    h('p', { class: 'log-line' }, [TEXTS.decisions[entry.decision] ?? entry.decision, entry.byWriter ? TEXTS.byYou : TEXTS.byBoard, formatTime(entry.at)].join(' · ')),
    entry.reason ? h('p', { class: 'log-reason' }, entry.reason) : null)));
  byId('log-card').hidden = log.length === 0;
}

async function openArticle(id) {
  let article;
  try {
    article = await call(`/api/articles/${id}`);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    window.history.replaceState(null, '', '/');
    await showHome(errorText(error.body));
    return;
  }
  if (!me) me = await call('/api/me');
  say('edit-error', '');
  say('edit-status', '');
  renderArticle(article);
  show('edit', 'edit-title');
}

/** Runs an action on the open article: saves first, then shows the answer. */
async function articleAction(button, work, done = '') {
  say('edit-error', '');
  say('edit-status', '');
  await busy(button, async () => {
    if (!(await saveNow())) return;
    await tryApi('edit-error', async () => {
      const answer = await work();
      if (answer) {
        renderArticle(answer);
        if (done) say('edit-status', done, 'success');
      }
    });
  });
}

const photoCount = () => new Set([...figureIds(ed?.getJSON()), ...(current?.cover ? [current.cover] : [])]).size;

/** Makes the photo ready in the browser (smaller, no location), or says why not. */
async function prepared(file, errorId) {
  if (!file) return null;
  say('edit-status', TEXTS.preparing, 'info');
  try {
    return await preparePhoto(file, window);
  } catch (error) {
    if (!(error instanceof PhotoError)) throw error;
    say(errorId, ERRORS[error.code] ?? ERRORS.photo_read, 'danger');
    return null;
  } finally {
    say('edit-status', '');
  }
}

async function upload(ready) {
  const answer = await call(`/api/articles/${current.id}/images`, { method: 'POST', photo: ready.blob, once: true });
  // The browser has the file already: no need to fetch it back.
  photos.set(`own:${answer.id}`, Promise.resolve(URL.createObjectURL(ready.blob)));
  return answer.id;
}

async function setCover(file) {
  say('edit-error', '');
  if (!current || !editable(current)) return;
  if (!current.cover && photoCount() >= LIMITS.images) {
    say('edit-error', ERRORS.images, 'danger');
    return;
  }
  const ready = await prepared(file, 'edit-error');
  if (!ready) return;
  await tryApi('edit-error', async () => {
    const id = await upload(ready);
    current.cover = id;
    showCover(id, true);
    markDirty();
  });
}

// The photo dialog: a new photo (with its file ready), or a photo in the
// article (change the alt text and caption).
let photoJob = null;

async function addPhoto(file) {
  say('edit-error', '');
  if (!current || !editable(current) || !ed) return;
  if (photoCount() >= LIMITS.images) {
    say('edit-error', ERRORS.images, 'danger');
    return;
  }
  const ready = await prepared(file, 'edit-error');
  if (ready) openPhotoDialog({ ready });
}

function openPhotoDialog({ ready = null, edit = null, done = null }) {
  photoJob = { ready, edit, done };
  const img = byId('photo-preview');
  img.removeAttribute('src');
  if (ready) {
    photoJob.url = URL.createObjectURL(ready.blob);
    img.src = photoJob.url;
  } else {
    ownPhoto(edit.id).then((url) => { img.src = url; }, () => {});
  }
  byId('photo-alt').value = edit?.alt ?? '';
  byId('photo-caption').value = edit?.caption ?? '';
  say('photo-error', '');
  byId('photo-dialog').showModal();
  byId('photo-alt').focus();
}

function closePhotoDialog() {
  if (photoJob?.url) URL.revokeObjectURL(photoJob.url);
  photoJob = null;
  byId('photo-dialog').close();
  ed?.focus();
}

function setUpPhotoDialog() {
  byId('photo-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const job = photoJob;
    if (!job) return;
    const alt = oneLine(byId('photo-alt').value);
    const caption = oneLine(byId('photo-caption').value);
    if (!alt) {
      say('photo-error', TEXTS.photoNeedsAlt, 'danger');
      byId('photo-alt').focus();
      return;
    }
    if (job.edit) {
      job.done({ alt, caption });
      closePhotoDialog();
      return;
    }
    busy(byId('photo-save'), async () => {
      say('photo-error', '');
      await tryApi('photo-error', async () => {
        const id = await upload(job.ready);
        closePhotoDialog();
        ed?.insertPhoto({ id, alt, caption });
      });
    });
  });
  byId('photo-cancel').addEventListener('click', closePhotoDialog);
  byId('photo-dialog').addEventListener('cancel', () => {
    if (photoJob?.url) URL.revokeObjectURL(photoJob.url);
    photoJob = null;
  });
  byId('photo-file').addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    addPhoto(file).catch(stopQuietly);
  });
}

function setUpLinkDialog() {
  byId('link-form').addEventListener('submit', (event) => {
    event.preventDefault();
    let url = byId('link-url').value.trim();
    // "ppiirlandia.com/x" is meant as a web address.
    if (url && !/^[a-z][a-z0-9+.-]*:/i.test(url)) url = `https://${url}`;
    if (!allowedHref(url)) {
      byId('link-error').hidden = false;
      byId('link-url').focus();
      return;
    }
    byId('link-dialog').close();
    ed?.setLink(url);
  });
  byId('link-cancel').addEventListener('click', () => {
    byId('link-dialog').close();
    ed?.focus();
  });
}

function openLinkDialog() {
  if (!ed) return;
  byId('link-url').value = ed.state().link ?? '';
  byId('link-error').hidden = true;
  byId('link-dialog').showModal();
}

// The "are you sure" dialog for deleting and taking down.
let confirmJob = null;
function confirmFirst(text, yes, work) {
  confirmJob = work;
  byId('confirm-text').textContent = text;
  byId('confirm-yes').textContent = yes;
  byId('confirm-dialog').showModal();
}

function setUpConfirm() {
  byId('confirm-no').addEventListener('click', () => byId('confirm-dialog').close());
  byId('confirm-yes').addEventListener('click', (event) => {
    const work = confirmJob;
    confirmJob = null;
    byId('confirm-dialog').close();
    if (work) busy(event.currentTarget, work);
  });
}

// The name dialog: on "Kirim untuk ditinjau" with the three ticks, and on
// "Ubah nama penulis" without them. Nothing is chosen for the writer.
let bylineMode = 'submit';

const chosenByline = () => document.querySelector('input[name="byline"]:checked')?.value ?? null;

function updateBylineDialog() {
  const mode = chosenByline();
  byId('consent-box').hidden = !(mode === 'name' || mode === 'full');
}

async function openBylineDialog(mode) {
  me = await call('/api/me');
  bylineMode = mode;
  const submit = mode === 'submit';
  byId('byline-dialog-title').textContent = submit ? TEXTS.submitTitle : TEXTS.bylineDialogTitle;
  const options = { name: me.options.name, full: me.options.full, anon: true };
  for (const option of ['name', 'full']) {
    const input = byId(`byline-${option}`);
    input.disabled = !options[option];
    byId(`byline-${option}-preview`).textContent = options[option] ? TEXTS.preview(bylineText(option, me)) : '';
    byId(`byline-${option}-preview`).hidden = !options[option];
    byId(`byline-${option}-off`).hidden = options[option];
  }
  for (const input of document.querySelectorAll('input[name="byline"]')) input.checked = false;
  byId('name-consent').checked = false;
  for (const id of ['tick-own', 'tick-photos', 'tick-people']) byId(id).checked = false;
  byId('ticks').hidden = !submit;
  say('submit-note', submit ? websiteNote() : '', 'info');
  byId('byline-send').textContent = submit ? TEXTS.send : TEXTS.save;
  say('byline-error', '');
  updateBylineDialog();
  byId('byline-dialog').showModal();
}

function setUpBylineDialog() {
  for (const input of document.querySelectorAll('input[name="byline"]')) input.addEventListener('change', updateBylineDialog);
  byId('byline-cancel').addEventListener('click', () => byId('byline-dialog').close());
  byId('byline-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const byline = chosenByline();
    const nameConsent = byId('name-consent').checked;
    const ticks = { ownWork: byId('tick-own').checked, photoRights: byId('tick-photos').checked, peopleAgree: byId('tick-people').checked };
    say('byline-error', '');
    let problem = '';
    if (!byline) problem = ERRORS.byline;
    else if (byline !== 'anon' && !nameConsent) problem = ERRORS.consent;
    else if (bylineMode === 'submit' && !(ticks.ownWork && ticks.photoRights && ticks.peopleAgree)) problem = ERRORS.ticks;
    if (problem) {
      say('byline-error', problem, 'danger');
      return;
    }
    const submit = bylineMode === 'submit';
    busy(byId('byline-send'), async () => {
      if (!(await saveNow())) {
        byId('byline-dialog').close();
        return;
      }
      await tryApi('byline-error', async () => {
        const answer = submit
          ? await call(`/api/articles/${current.id}/submit`, { method: 'POST', body: { rev: current.rev, byline, nameConsent, ...ticks } })
          : await call(`/api/articles/${current.id}/byline`, { method: 'POST', body: { byline, nameConsent } });
        byId('byline-dialog').close();
        renderArticle(answer);
        say('edit-status', submit ? TEXTS.submitted : TEXTS.bylineSaved, 'success');
      });
    });
  });
}

function setUpEdit() {
  updateToolbar = bindToolbar({
    get: () => (ed && current && editable(current) ? ed : null),
    select: byId('block-style'),
    toolbar: byId('toolbar'),
    tableBar: byId('table-tools'),
    actions: {
      link: openLinkDialog,
      image: () => {
        say('edit-error', '');
        if (photoCount() >= LIMITS.images) say('edit-error', ERRORS.images, 'danger');
        else byId('photo-file').click();
      },
    },
    mac: /Mac|iPhone|iPad/.test(navigator.platform),
  });
  for (const id of ['title', 'summary']) byId(id).addEventListener('input', markDirty);
  for (const id of ['category', 'language']) byId(id).addEventListener('change', markDirty);
  byId('edit-form').addEventListener('submit', (event) => event.preventDefault());
  byId('cover-file').addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    setCover(file).catch(stopQuietly);
  });
  byId('cover-remove').addEventListener('click', () => {
    current.cover = null;
    showCover(null, true);
    markDirty();
  });
  byId('submit-open').addEventListener('click', (event) => busy(event.currentTarget, async () => {
    say('edit-error', '');
    if (await saveNow()) await openBylineDialog('submit');
  }));
  byId('byline-open').addEventListener('click', (event) => busy(event.currentTarget, () => openBylineDialog('byline')));
  byId('withdraw').addEventListener('click', (event) => articleAction(event.currentTarget,
    () => call(`/api/articles/${current.id}/withdraw`, { method: 'POST' }), TEXTS.withdrawn));
  byId('reopen').addEventListener('click', (event) => articleAction(event.currentTarget,
    () => call(`/api/articles/${current.id}/reopen`, { method: 'POST' }), TEXTS.reopened));
  byId('unpublish').addEventListener('click', () => confirmFirst(TEXTS.unpublishConfirm, TEXTS.unpublish,
    () => articleAction(byId('unpublish'), () => call(`/api/articles/${current.id}/unpublish`, { method: 'POST' }), TEXTS.unpublished)));
  byId('delete-open').addEventListener('click', () => confirmFirst(current?.live ? TEXTS.deleteConfirmLive : TEXTS.deleteConfirm, TEXTS.confirmDelete, async () => {
    say('edit-error', '');
    const article = current;
    clearTimeout(saveTimer);
    while (saving) await saving;
    await tryApi('edit-error', async () => {
      await call(`/api/articles/${article.id}`, { method: 'DELETE' });
      dirty = false;
      current = null;
      await go('/');
    });
  }));
}

// --------------------------------------------------------------- review ----
/** The article open for the board (getReview). */
let reviewing = null;
let fixEd = null;

function reviewItem(item) {
  const meta = [item.sent ? TEXTS.sentAt(formatTime(item.sent)) : TEXTS.updated(formatTime(item.updatedAt))];
  if (item.live && item.liveAt) meta.push(TEXTS.liveSince(formatTime(item.liveAt)));
  const state = h('span', {});
  badge(state, item);
  return h('li', { class: 'item' },
    h('div', { class: 'item-text' },
      h('span', { class: 'item-badges' }, state, item.own ? h('span', { class: 'badge' }, TEXTS.ownLabel) : null),
      link(`/tinjauan/${item.id}`, item.title || TEXTS.untitled, 'item-title'),
      h('span', { class: 'item-meta' }, meta.join(' · '))));
}

async function showReviewList(status = '') {
  const list = await call('/api/review', { review: true });
  byId('review-articles').replaceChildren(...list.articles.map(reviewItem));
  byId('no-review').hidden = list.articles.length > 0;
  say('review-list-error', status, 'success');
  show('review-list', 'review-list-title');
}

/** One version of an article as the reader would see it, roughly. */
function versionView(version) {
  const parts = [];
  if (version.cover) {
    const img = h('img', { class: 'cover-img', alt: TEXTS.coverAlt });
    reviewPhoto(version.cover).then((url) => { img.src = url; }, () => img.remove());
    parts.push(h('div', { class: 'cover-box' }, img));
  }
  const meta = [];
  if (version.category) meta.push(TEXTS.category(APPROVED.categories[version.category] ?? version.category));
  if (version.language) meta.push(TEXTS.language(TEXTS.languages[version.language] ?? version.language));
  parts.push(
    h('h3', { class: 'article-title' }, version.title || TEXTS.untitled),
    h('p', { class: 'help' }, meta.join(' · ')),
    h('p', { class: 'article-summary' }, version.summary ?? ''),
    renderDoc(version.content, { document, photo: reviewPhoto, missing: TEXTS.photoMissing }),
  );
  return parts;
}

const byWho = (by) => {
  if (by?.you) return TEXTS.byYou;
  if (by?.gone) return TEXTS.byGone;
  return TEXTS.byName(by?.name ?? TEXTS.writerUnknown);
};

function closeFix() {
  const old = fixEd;
  fixEd = null;
  old?.destroy();
  byId('fix-card').hidden = true;
  byId('fix-warning').hidden = true;
  say('fix-error', '');
  setWide(!byId('edit').hidden);
}

function renderReview(article) {
  closeFix();
  reviewing = article;
  const version = article.review ?? article.liveVersion;
  byId('review-title').textContent = version?.title || TEXTS.untitled;
  badge(byId('review-state'), article);
  byId('review-anon').hidden = article.byline?.mode !== 'anon';
  byId('review-own').hidden = !article.own;
  byId('review-own-note').hidden = !article.own;
  byId('review-writer').textContent = article.writer?.gone ? TEXTS.writerGone : TEXTS.writer(article.writer?.name ?? TEXTS.writerUnknown);
  const mode = article.byline?.mode;
  byId('review-byline').textContent = TEXTS.readerSees(mode ? (bylineText(mode, article.byline) || APPROVED.bylines[mode]) : TEXTS.bylineNotChosen);
  byId('review-article').replaceChildren(...(version ? versionView(version) : [h('p', { class: 'help' }, TEXTS.noVersion)]));

  const canDecide = article.state === 'submitted' && !article.own && Boolean(article.review);
  byId('decide-card').hidden = !canDecide;
  for (const input of document.querySelectorAll('input[name="decision"]')) input.checked = false;
  byId('decide-reason').value = '';

  const notLive = article.state === 'approved' && !article.live;
  byId('publish').hidden = !(notLive && config.websiteLive);
  say('publish-note', notLive && !config.websiteLive ? APPROVED.websiteNotLive : '', 'info');
  byId('takedown-open').hidden = !article.live;

  const otherLive = article.live && article.liveVersion && article.review && article.liveVersion.id !== article.review.id;
  byId('review-live').replaceChildren(...(otherLive ? versionView(article.liveVersion) : []));
  byId('review-live-card').hidden = !otherLive;

  byId('review-fixes').replaceChildren(...fixList(article.fixes ?? []));
  byId('review-fixes-card').hidden = !(article.fixes ?? []).length;
  const log = [...(article.log ?? [])].reverse();
  byId('review-log').replaceChildren(...log.map((entry) => h('li', { class: 'log-entry' },
    h('p', { class: 'log-line' }, [TEXTS.decisions[entry.decision] ?? entry.decision, byWho(entry.by), formatTime(entry.at)].join(' · ')),
    entry.reason ? h('p', { class: 'log-reason' }, entry.reason) : null)));
  byId('review-log-card').hidden = log.length === 0;
}

async function openReview(id) {
  let article;
  try {
    article = await call(`/api/review/${id}`, { review: true });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    window.history.replaceState(null, '', '/tinjauan');
    await showReviewList();
    say('review-list-error', errorText(error.body), 'danger');
    return;
  }
  say('review-status', '');
  say('review-error', '');
  say('fix-status', '');
  renderReview(article);
  show('review', 'review-title');
}

/**
 * Runs a board action: shows the answer, or the error in words, at the top
 * of the page and, with `near` ({ status, error } element ids), also next to
 * the button that started it.
 */
async function reviewAction(button, work, done, near = null) {
  for (const id of ['review-status', 'review-error', 'fix-status', 'fix-error']) say(id, '');
  await busy(button, async () => {
    try {
      const answer = await work();
      if (answer?.deleted) {
        await go('/tinjauan');
        say('review-list-error', TEXTS.takenDownGone, 'success');
        return;
      }
      renderReview(answer);
      say('review-status', done, 'success');
      if (near) say(near.status, done, 'success');
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      say('review-error', errorText(error.body), 'danger');
      if (near) say(near.error, errorText(error.body), 'danger');
    }
  });
}

function fixDraft() {
  return {
    title: oneLine(byId('fix-title-input').value),
    summary: oneLine(byId('fix-summary').value),
    content: fixEd.getJSON(),
  };
}

/**
 * After every change: the count, or (a new or joined line, a format, a link,
 * or more than LIMITS.fix characters: fixSize says Infinity or more) the
 * warning with "Simpan perbaikan" off. Undoing the change brings both back.
 */
function updateFixCount() {
  if (!fixEd || !reviewing?.review) return;
  const changed = fixSize(reviewing.review, fixDraft());
  const tooBig = changed > LIMITS.fix;
  byId('fix-warning').hidden = !tooBig;
  byId('fix-save').disabled = tooBig;
  byId('fix-save').setAttribute('aria-describedby', tooBig ? 'fix-warning-text' : 'fix-count');
  byId('fix-count').textContent = tooBig ? '' : TEXTS.fixCount(changed);
}

/** "Kirim kembali ke penulis": the form closes, "Perlu revisi" is chosen and
 * the reason box has the cursor. Nothing is sent until "Kirim keputusan". */
function sendBack() {
  closeFix();
  byId('decide-revision').checked = true;
  byId('decide-reason').focus();
}

function openFix() {
  const version = reviewing?.review;
  if (!version) return;
  closeFix();
  say('fix-status', '');
  setWide(true);
  byId('fix-title-input').value = version.title ?? '';
  byId('fix-summary').value = version.summary ?? '';
  fixEd = createEditor({
    element: byId('fix-editor'),
    content: version.content,
    editable: true,
    textOnly: true,
    photo: reviewPhoto,
    texts: TEXTS,
    onChange: updateFixCount,
    attributes: { 'aria-labelledby': 'fix-content-label', 'aria-describedby': 'fix-count' },
  });
  byId('fix-card').hidden = false;
  updateFixCount();
  byId('fix-title-input').focus();
}

function setUpReview() {
  byId('decide-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const decision = document.querySelector('input[name="decision"]:checked')?.value;
    if (!decision) {
      say('review-error', TEXTS.needDecision, 'danger');
      return;
    }
    const body = { version: reviewing.review.id, decision };
    if (decision !== 'approved') body.reason = byId('decide-reason').value.trim();
    reviewAction(byId('decide-send'), () => call(`/api/review/${reviewing.id}/decide`, { method: 'POST', body, review: true }), TEXTS.decided);
  });
  byId('fix-open').addEventListener('click', openFix);
  byId('fix-cancel').addEventListener('click', closeFix);
  for (const id of ['fix-title-input', 'fix-summary']) byId(id).addEventListener('input', updateFixCount);
  byId('fix-send-back').addEventListener('click', sendBack);
  byId('fix-save').addEventListener('click', async (event) => {
    if (!fixEd || event.currentTarget.disabled) return;
    const body = { version: reviewing.review.id, ...fixDraft() };
    await reviewAction(event.currentTarget, () => call(`/api/review/${reviewing.id}/fix`, { method: 'POST', body, review: true }),
      TEXTS.fixSaved, { status: 'fix-status', error: 'fix-error' });
    if (fixEd) {
      // Refused: the form stays open, the answer under the button.
      updateFixCount();
    } else if (!byId('fix-status').hidden) {
      // Saved: the form is closed; the focus goes back to its button.
      if (!byId('decide-card').hidden) byId('fix-open').focus();
    }
  });
  byId('publish').addEventListener('click', (event) => reviewAction(event.currentTarget,
    () => call(`/api/review/${reviewing.id}/publish`, { method: 'POST', review: true }), TEXTS.published));
  byId('takedown-open').addEventListener('click', () => {
    byId('takedown-reason').value = '';
    say('takedown-error', '');
    byId('takedown-dialog').showModal();
  });
  byId('takedown-cancel').addEventListener('click', () => byId('takedown-dialog').close());
  byId('takedown-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const reason = byId('takedown-reason').value.trim();
    busy(byId('takedown-send'), async () => {
      say('takedown-error', '');
      await tryApi('takedown-error', async () => {
        const answer = await call(`/api/review/${reviewing.id}/takedown`, { method: 'POST', body: { reason }, review: true });
        byId('takedown-dialog').close();
        if (answer?.deleted) {
          await go('/tinjauan');
          say('review-list-error', TEXTS.takenDownGone, 'success');
          return;
        }
        renderReview(answer);
        say('review-status', TEXTS.takenDown, 'success');
      });
    });
  });
}

/** Board or not: the review list answers only with artikel:review. */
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
  setUpEdit();
  setUpPhotoDialog();
  setUpLinkDialog();
  setUpConfirm();
  setUpBylineDialog();
  setUpReview();
  byId('new-article').addEventListener('click', (event) => newArticle(event.currentTarget));
  for (const [id, path] of [['tab-mine', '/'], ['tab-review', '/tinjauan']]) {
    byId(id).addEventListener('click', (event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      go(path).catch(stopQuietly);
    });
  }
  document.querySelectorAll('.back-home').forEach((button) => button.addEventListener('click', () => busy(button, () => go('/'))));
  document.querySelectorAll('.back-review').forEach((button) => button.addEventListener('click', () => busy(button, () => go('/tinjauan'))));
  window.addEventListener('popstate', () => {
    leave().then(route).catch(stopQuietly);
  });
  // Leaving the tab (or the phone's screen going off) saves at once.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && dirty) saveNow().catch(() => {});
  });
  window.addEventListener('beforeunload', (event) => {
    if (dirty || saving) event.preventDefault();
  });
}

async function main() {
  const response = await fetch('/config.json', { cache: 'no-store' });
  if (!response.ok) throw new Error('config');
  config = await response.json();
  // Sign-in stays off until the admin sets ARTIKEL_APP_ID (docs/setup.md).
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
    client, key: 'ppi-artikel:signin', scopesKey: 'ppi-artikel:scopes', scopes: SCOPES, callbackPath: '/callback',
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
    // A token without app:artikel: sign in once more (prompt consent) first.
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
  byId('tabs').hidden = !isBoard;
  setUp();
  await route();
  byId('gate').hidden = true;
  byId('app').hidden = false;
}

main().catch(stopQuietly);
