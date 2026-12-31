// The IT panel page. Signs in with Logto as the app "PPI IT", always asking
// for two-step sign-in (acr_values urn:logto:acr:mfa). Logto itself sets up
// the authenticator app during that sign-in when the account has none. The
// page sends the access token to this site's /api; the server decides
// everything (MEM-15: "the browser decides nothing"), the page only shows its
// answers and sends what IT picked.
//
// Sign-in works as in every PPI app (signin.js): straight to Logto when not
// signed in, back to this page, no offline_access, and a session check at
// Logto when the page opens or comes back into view. Browser storage: the
// Logto SDK's keys "logto:<app ID>:…", sessionStorage "ppi-it:signin" (page
// to open after the sign-in, when this tab last went to Logto) and
// localStorage "ppi-it:scopes" (the scopes asked for).
//
// Every value from the server goes into the page as text (textContent or
// text nodes), never as HTML.

import LogtoClient from '@logto/browser';

import {
  ACCEPT_CONFIRM, ALL, BUTTONS, COLUMNS, EMAIL_RESEND, EMPTY, HEADINGS, INTROS, MANUAL_BADGE, MAX_CHANGES, MESSAGES, NAME_KIND_LABELS,
  NO_ASSIGNEE, NO_ORG_ASSIGNEE, NO_PAGE, NOT_APPLICABLE, OUTSIDE_LIST, PAGE_EXISTS, PANEL_ROLES, REASON_HELP,
  REFUSE_CONFIRM, SYSTEM_ACTOR, TABS, TYPE_LABELS,
  actionLabel, approveConfirm, assignConfirm, assigneeHeading, bulkRoleText, clicksText, disableConfirm, enableConfirm,
  emailGroups, emailGroupText, emailLabel, failureText, fieldLabel, formatDate, formatDateTime, formatMonth, hideConfirm, levelLabel, linkLogText,
  linkStatusText, nameOk, pageKindLabel, pageStatusText, personText, programmeLabel, programmeNameText, reasonOk, reserveConfirm,
  resultText, roleLabel, rolesText, selectedText, shortLink, signupStatusLabel, statusLabel, tabText, treeLogText, treePage, typeLabel,
  unhideConfirm, unreserveConfirm, valueText,
} from './labels.js';
import { clientConfig, createSignIn, sessionEnded, signInUnavailable } from './signin.js';

const ACR_MFA = 'urn:logto:acr:mfa';
const SCOPES = ['it:panel'];

const byId = (id) => document.getElementById(id);

/** Makes an element. Strings and numbers become text nodes, never HTML. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  let value;
  for (const [key, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (key === 'class') el.className = v;
    else if (key === 'value') value = v;
    else if (key.startsWith('on') && typeof v === 'function') el.addEventListener(key.slice(2), v);
    else el.setAttribute(key, v === true ? '' : String(v));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  if (value !== undefined) el.value = value;
  return el;
}

/** A gate answer that replaces the panel with a message. */
class Stop extends Error {
  constructor(kind) {
    super(kind);
    this.kind = kind;
  }
}

/** An API answer that is not a success. */
class ApiError extends Error {
  constructor(status, code) {
    super(code ?? `http_${status}`);
    this.status = status;
    this.code = code;
  }
}

const state = {
  me: null,
  tab: 'pending',
  busy: false,
  pending: [],
  members: [],
  search: '',
  corrections: [],
  changes: [],
  changeFilter: { user: '', actor: '' },
  people: new Map(), // id -> name, seen in the change log, for its filters
  selectedPending: new Set(),
  selectedMembers: new Set(),
  bulkRole: 'student',
  openMember: null,
  links: [],
  linkSearch: '',
  treePages: [],
  pageSearch: '',
  treeNames: [],
  nameSearch: '',
  // The "Nama dicadangkan" form: a new name (nameTarget null) or a new
  // assignee for nameTarget. assigneeId '' is nobody.
  nameTarget: null,
  newName: '',
  assignees: [],
  assigneeSearch: '',
  assigneeId: '',
  // The approval emails of the last action: { userId, name, email } each.
  emails: [],
};

let client;
let session;
let config;

function signIn(again = false) {
  // "Masuk ulang": a fresh sign-in, so Logto asks for the authenticator (or
  // sets one up); consent, as in every sign-in, lets Logto add missing
  // permissions. The refresh token comes without offline_access
  // (alwaysIssueRefreshToken) and ends with the Logto session.
  return session.start(again ? { prompt: ['login', 'consent'] } : {});
}

/** Logto still not ready after 90 s (SignInUnavailable): "tidak tersedia"
 * with "Coba lagi". Another error: the gate error, as before. */
function signInError(error) {
  showGate(signInUnavailable(error) ? 'unavailable' : 'error');
}

/** To Logto at once ("Memuat…"). After a sign-in in this tab that did not
 * get in less than a minute ago: the gate `kind` with its button. */
async function goSignIn(kind) {
  byId('sign-out').hidden = true;
  showGate('loading');
  try {
    if (await session.auto()) return;
    showGate(kind);
  } catch (error) {
    signInError(error);
  }
}

async function api(path, body) {
  let token;
  try {
    token = await client.getAccessToken(config.resource);
  } catch (error) {
    throw new Stop(sessionEnded(error) ? 'sessionEnded' : 'error');
  }
  const res = await fetch(path, body === undefined
    ? { headers: { Authorization: `Bearer ${token}` } }
    : { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) throw new Stop('sessionEnded');
  if (res.status === 403 && data.error === 'mfa_required') throw new Stop('mfa');
  if (res.status === 403 && data.error === 'not_it') throw new Stop('denied');
  if (!res.ok) throw new ApiError(res.status, data.error);
  return data;
}

// ---------------------------------------------------------------- gate ---

/** Logto is slow to answer (a cold start, about 48 s): 'waking' shows the
 * logo loader with "Sedang dimulai…", and `more` (from 10 s) a second line.
 * 'unavailable': Logto did not answer within 90 s, with "Coba lagi". */
function showGate(kind, { more = '' } = {}) {
  byId('panel').hidden = true;
  const gate = byId('gate');
  gate.hidden = false;
  const parts = [];
  if (kind === 'loading') parts.push(h('p', { role: 'status', 'data-kind': 'loading' }, MESSAGES.loading));
  if (kind === 'waking') parts.push(h('p', { role: 'status', 'data-kind': 'loading' }, MESSAGES.wakingUp, more ? h('span', { class: 'wait-more' }, more) : null));
  if (kind === 'unavailable') {
    parts.push(h('p', { class: 'notice error', role: 'alert' }, MESSAGES.unavailable));
    parts.push(h('button', { type: 'button', class: 'btn', onclick: () => signIn().catch(signInError) }, MESSAGES.tryAgain));
  }
  if (kind === 'signedOut') parts.push(h('button', { type: 'button', class: 'btn', onclick: () => signIn().catch(signInError) }, MESSAGES.signIn));
  if (kind === 'sessionEnded') {
    parts.push(h('p', { role: 'status' }, MESSAGES.sessionEnded));
    parts.push(h('button', { type: 'button', class: 'btn', onclick: () => signIn().catch(signInError) }, MESSAGES.signIn));
  }
  if (kind === 'mfa') {
    parts.push(h('p', { role: 'status' }, MESSAGES.mfa));
    parts.push(h('button', { type: 'button', class: 'btn', onclick: () => signIn(true).catch(signInError) }, MESSAGES.signInAgain));
    parts.push(h('p', { class: 'muted' }, MESSAGES.lostPhone));
  }
  if (kind === 'denied') {
    parts.push(h('p', { role: 'status' }, MESSAGES.denied));
    if (config?.platformUrl) parts.push(h('a', { href: config.platformUrl }, MESSAGES.backToPlatform));
  }
  if (kind === 'error') parts.push(h('p', { class: 'notice error', role: 'alert' }, MESSAGES.error));
  gate.replaceChildren(...parts);
}

async function stopOn(error) {
  if (error instanceof Stop) {
    if (error.kind === 'sessionEnded') {
      await client.clearAllTokens().catch(() => {});
      await goSignIn('sessionEnded');
      return true;
    }
    // Without the panel's permission: sign in once more (prompt consent)
    // before "Akses ditolak", in case Logto left it out of the grant.
    if (error.kind === 'denied') {
      showGate('loading');
      const retried = await session.retry().catch((retryError) => retryError);
      if (retried === true) return true;
      if (signInUnavailable(retried)) {
        showGate('unavailable');
        return true;
      }
    }
    showGate(error.kind);
    return true;
  }
  return false;
}

// -------------------------------------------------------------- helpers ---

function notice(text, kind = 'info') {
  const el = byId('notice');
  el.textContent = text;
  el.className = kind === 'error' ? 'notice error' : 'notice';
  el.hidden = !text;
}

function confirmDialog(text, yesLabel) {
  const dialog = byId('confirm');
  byId('confirm-text').textContent = text;
  const yes = byId('confirm-yes');
  yes.textContent = yesLabel;
  byId('confirm-no').textContent = MESSAGES.cancel;
  return new Promise((resolve) => {
    const done = (answer) => {
      dialog.removeEventListener('close', onClose);
      yes.onclick = null;
      byId('confirm-no').onclick = null;
      if (dialog.open) dialog.close();
      resolve(answer);
    };
    const onClose = () => done(false);
    dialog.addEventListener('close', onClose);
    yes.onclick = () => done(true);
    byId('confirm-no').onclick = () => done(false);
    dialog.showModal();
    byId('confirm-no').focus();
  });
}

/** Asks for a disable (or hide) reason. Resolves with the trimmed reason,
 * or null when IT cancels. The server checks the reason again. */
function reasonDialog(text, yesLabel, { label = HEADINGS.reason, needed = MESSAGES.reasonNeeded } = {}) {
  const dialog = byId('reason');
  const input = byId('reason-input');
  const error = byId('reason-error');
  byId('reason-text').textContent = text;
  byId('reason-label').textContent = label;
  byId('reason-help').textContent = REASON_HELP;
  error.textContent = '';
  error.hidden = true;
  input.value = '';
  const yes = byId('reason-yes');
  const no = byId('reason-no');
  yes.textContent = yesLabel;
  no.textContent = MESSAGES.cancel;
  return new Promise((resolve) => {
    const done = (answer) => {
      dialog.removeEventListener('close', onClose);
      yes.onclick = null;
      no.onclick = null;
      if (dialog.open) dialog.close();
      resolve(answer);
    };
    const onClose = () => done(null);
    dialog.addEventListener('close', onClose);
    yes.onclick = () => {
      const reason = reasonOk(input.value);
      if (reason === null) {
        error.textContent = needed;
        error.hidden = false;
        input.focus();
        return;
      }
      done(reason);
    };
    no.onclick = () => done(null);
    dialog.showModal();
    input.focus();
  });
}

function table(columns, rows, { select = false } = {}) {
  return h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, select ? h('th', { scope: 'col' }) : null, columns.map((c) => h('th', { scope: 'col' }, c)))),
    h('tbody', {}, rows)));
}

function checkbox(set, id, label, disabled) {
  const full = set.size >= MAX_CHANGES && !set.has(id);
  return h('td', {}, h('input', {
    type: 'checkbox',
    'data-focus': `select-${id}`,
    'aria-label': label,
    checked: set.has(id),
    disabled: disabled || full || state.busy,
    onchange: (event) => {
      if (event.target.checked) set.add(id); else set.delete(id);
      render();
    },
  }));
}

const nameOf = (person) => person.name || person.email || '—';

/** Sends one change action, shows its result, then reloads the lists.
 * `emails`: the email lines to keep on the page (resendEmails). */
async function change(path, body, { emails = [], show = resultText } = {}) {
  const names = new Map([...state.members, ...state.pending, ...emails].map((p) => [p.userId, nameOf(p)]));
  state.busy = true;
  state.emails = emails;
  notice('');
  render();
  try {
    const { results } = await api(path, body);
    const text = show(results);
    const allSaved = results.every((r) => r.result === 'ok' || r.result === 'unchanged');
    notice(text, allSaved ? 'info' : 'error');
    const answered = new Set(results.map((r) => r.userId));
    state.emails = [
      ...emails.filter((e) => !answered.has(e.userId)),
      ...results.filter((r) => r.email).map((r) => ({ userId: r.userId, name: names.get(r.userId) ?? null, email: r.email })),
    ];
    return results;
  } catch (error) {
    if (await stopOn(error)) return null;
    notice(error instanceof ApiError ? failureText(error.code) : MESSAGES.notSaved, 'error');
    return null;
  } finally {
    state.busy = false;
    await load().catch(handleLoadError);
  }
}

/** "Kirim ulang": the approval email once more. An uncertain one may have
 * arrived, so IT confirms first; the server refuses it without that.
 * @param {{ userId: string }[]} people
 * @param {{ emails?: object[] }} [options] the email lines to keep */
async function resendEmails(people, emailState, { emails = [] } = {}) {
  const confirmed = emailState === 'uncertain';
  if (confirmed && !(await confirmDialog(MESSAGES.emailUncertainConfirm, BUTTONS.resendEmail))) return;
  const items = people.map((p) => (confirmed ? { userId: p.userId, confirmed } : { userId: p.userId }));
  // The email lines say how it went; only a refusal needs words of its own.
  const show = (results) => {
    const refused = results.find((r) => r.result !== 'ok');
    return refused ? failureText(refused.result) : '';
  };
  await change('/api/resend-email', { items }, { emails, show });
  render();
}

function resendButton(onclick, focus) {
  return h('button', { type: 'button', class: 'btn btn-secondary', 'data-focus': focus, disabled: state.busy, onclick }, BUTTONS.resendEmail);
}

/** How the emails of the last action went, one line per state, under the
 * message about the approval itself. Drawn only when they change, so a
 * screen reader does not read them again at every click. */
let drawnEmails = null;
function renderEmails() {
  const box = byId('email-notices');
  if (drawnEmails === state.emails) {
    for (const button of box.querySelectorAll('button')) button.disabled = state.busy;
    return;
  }
  drawnEmails = state.emails;
  const several = state.emails.length > 1;
  const focused = box.contains(document.activeElement);
  box.replaceChildren(...emailGroups(state.emails).map((group) => {
    const people = state.emails.filter((e) => e.email === group.state);
    const kind = { failed: ' error', uncertain: ' warning' }[group.state] ?? '';
    return h('div', { class: `notice${kind}`, 'data-email': group.state }, h('div', {},
      h('p', { class: 'notice-text' }, emailGroupText(group, several ? people.map(nameOf) : [])),
      EMAIL_RESEND.includes(group.state) ? resendButton(() => resendEmails(people, group.state, { emails: state.emails }), `resend-${group.state}`) : null));
  }));
  // The button that was pressed is gone: the keyboard stays at the answer.
  if (focused) box.focus();
}

/** The approval email in a member's row, under the address it went to (the
 * last columns are off screen on a laptop); nothing for accounts without one. */
function emailCell(m) {
  const text = emailLabel(m.approvalEmail);
  if (!text) return null;
  return h('div', { class: 'email-state' }, h('span', {}, text),
    EMAIL_RESEND.includes(m.approvalEmail) && m.userId !== state.me?.id
      ? resendButton(() => resendEmails([m], m.approvalEmail), `resend-${m.userId}`) : null);
}

// ------------------------------------------------------------ the tabs ---

function renderPending() {
  const sel = state.selectedPending;
  const pick = [...sel].filter((id) => state.pending.some((p) => p.userId === id));
  const approve = async (role) => {
    const items = state.pending.filter((p) => sel.has(p.userId)).map((p) => ({ userId: p.userId, version: p.version }));
    if (!items.length) return;
    if (!(await confirmDialog(approveConfirm(items.length, role), MESSAGES.yesApprove))) return;
    const results = await change('/api/approve', { role, items });
    if (results) for (const r of results) if (r.result === 'ok') sel.delete(r.userId);
    render();
  };
  const body = [h('p', { class: 'intro' }, INTROS.pending)];
  if (!state.pending.length) {
    body.push(h('p', { class: 'empty' }, EMPTY.pending));
    return body;
  }
  body.push(h('div', { class: 'actions' },
    h('span', { class: 'count' }, selectedText(pick.length)),
    h('button', { type: 'button', class: 'btn', disabled: !pick.length || state.busy, onclick: () => approve('student') }, BUTTONS.approveStudent),
    h('button', { type: 'button', class: 'btn', disabled: !pick.length || state.busy, onclick: () => approve('alumni') }, BUTTONS.approveAlumni)));
  body.push(table(COLUMNS.pending, state.pending.map((p) => h('tr', {},
    checkbox(sel, p.userId, nameOf(p), p.userId === state.me?.id),
    h('td', {}, p.name ?? '—'),
    h('td', {}, p.email ?? '—', p.outsideList ? h('div', { class: 'flag' }, OUTSIDE_LIST) : null),
    h('td', {}, signupStatusLabel(p.status)),
    h('td', { class: 'programme' }, p.programmeName ?? '—'),
    h('td', {}, formatDate(p.signedUpAt)),
    h('td', {}, formatDate(p.deadline)))), { select: true }));
  return body;
}

function memberDetail(m) {
  const own = m.userId === state.me?.id;
  const parts = [h('h3', {}, nameOf(m)), h('p', { class: 'programme' }, programmeNameText(m.programmeName))];
  if (own) {
    parts.push(h('p', { class: 'notice error' }, MESSAGES.ownAccount));
    return h('section', { class: 'detail', 'aria-label': nameOf(m) }, parts);
  }
  if (m.verified) {
    const current = PANEL_ROLES.includes(m.role) ? m.role : null;
    const radios = PANEL_ROLES.map((role) => {
      const locked = role === 'alumni-network' && !m.alumniConsent;
      return h('label', { class: locked ? 'locked' : null },
        h('input', { type: 'radio', name: 'detail-role', value: role, checked: role === current, disabled: locked || state.busy }), ' ', roleLabel(role));
    });
    parts.push(h('fieldset', {},
      h('legend', {}, HEADINGS.changeRole),
      radios,
      !m.alumniConsent ? h('p', { class: 'muted' }, MESSAGES.alumniLocked) : null,
      h('button', {
        type: 'button',
        class: 'btn btn-secondary',
        disabled: state.busy,
        onclick: async (event) => {
          const picked = event.target.closest('fieldset').querySelector('input[name="detail-role"]:checked');
          if (!picked) return;
          await change('/api/role', { role: picked.value, items: [{ userId: m.userId, from: m.role }] });
          render();
        },
      }, BUTTONS.save)));
  }
  const typeSelect = h('select', { 'aria-label': HEADINGS.membershipType, disabled: state.busy, value: m.membershipType ?? 'biasa' },
    Object.entries(TYPE_LABELS).map(([value, label]) => h('option', { value }, label)));
  parts.push(h('fieldset', {},
    h('legend', {}, HEADINGS.membershipType),
    h('p', {}, typeLabel(m.membershipType), m.override ? h('span', { class: 'badge badge-info' }, MANUAL_BADGE) : null),
    typeSelect,
    h('button', {
      type: 'button',
      class: 'btn btn-secondary',
      disabled: state.busy,
      onclick: async () => {
        await change('/api/type', { type: typeSelect.value, items: [{ userId: m.userId, version: m.version }] });
        render();
      },
    }, BUTTONS.saveManual),
    h('p', { class: 'muted' }, MESSAGES.manualNote),
    m.override ? h('button', {
      type: 'button',
      class: 'btn btn-secondary',
      disabled: state.busy,
      onclick: async () => {
        await change('/api/type', { type: 'auto', items: [{ userId: m.userId, version: m.version }] });
        render();
      },
    }, BUTTONS.backToAuto) : null));
  parts.push(h('p', { class: 'muted' }, MESSAGES.protectedRoles));
  return h('section', { class: 'detail', 'aria-label': nameOf(m) }, parts);
}

function renderMembers() {
  const sel = state.selectedMembers;
  const pick = state.members.filter((m) => sel.has(m.userId));
  const input = h('input', { type: 'search', name: 'q', placeholder: BUTTONS.searchPlaceholder, 'aria-label': BUTTONS.searchPlaceholder, maxlength: '100', value: state.search });
  const body = [
    h('form', {
      class: 'search',
      role: 'search',
      onsubmit: async (event) => {
        event.preventDefault();
        state.search = input.value.trim();
        await loadMembers().catch(handleLoadError);
        render();
      },
    }, input, h('button', { type: 'submit', class: 'btn btn-secondary', disabled: state.busy }, BUTTONS.search)),
    h('p', { class: 'muted' }, MESSAGES.protectedRoles),
  ];
  const roleSelect = h('select', {
    'aria-label': HEADINGS.changeRole,
    disabled: state.busy,
    value: state.bulkRole,
    onchange: (event) => { state.bulkRole = event.target.value; },
  }, PANEL_ROLES.map((role) => h('option', { value: role }, roleLabel(role))));
  body.push(h('div', { class: 'actions' },
    h('span', { class: 'count' }, selectedText(pick.length)),
    roleSelect,
    h('button', {
      type: 'button',
      class: 'btn',
      disabled: !pick.length || state.busy,
      onclick: async () => {
        const items = pick.map((m) => ({ userId: m.userId, from: m.role }));
        const results = await change('/api/role', { role: state.bulkRole, items });
        if (results) for (const r of results) if (r.result === 'ok' || r.result === 'unchanged') sel.delete(r.userId);
        render();
      },
    }, bulkRoleText(pick.length))));
  body.push(table(COLUMNS.members, state.members.map((m) => h('tr', { class: state.openMember === m.userId ? 'open' : null },
    checkbox(sel, m.userId, nameOf(m), m.userId === state.me?.id || !m.verified),
    h('td', {}, h('button', {
      type: 'button',
      class: 'btn btn-tertiary link',
      'data-focus': `open-${m.userId}`,
      'aria-expanded': String(state.openMember === m.userId),
      onclick: () => {
        state.openMember = state.openMember === m.userId ? null : m.userId;
        render();
        if (state.openMember) document.querySelector('.detail')?.scrollIntoView({ block: 'nearest' });
      },
    }, m.name ?? m.email ?? '—')),
    h('td', {}, m.email ?? '—', emailCell(m)),
    h('td', {}, rolesText(m.roles)),
    h('td', {}, m.university ?? '—'),
    h('td', {}, levelLabel(m.studyLevel)),
    h('td', {}, formatMonth(m.expectedGraduation)),
    h('td', {}, programmeLabel(m.programmeLength)),
    h('td', {}, typeLabel(m.membershipType), m.override ? h('span', { class: 'badge badge-info' }, MANUAL_BADGE) : null),
    h('td', {}, statusLabel(m.status)))), { select: true }));
  const open = state.members.find((m) => m.userId === state.openMember);
  if (open) body.push(memberDetail(open));
  return body;
}

function renderCorrections() {
  const decide = async (c, accept) => {
    if (!(await confirmDialog(accept ? ACCEPT_CONFIRM : REFUSE_CONFIRM, accept ? BUTTONS.accept : BUTTONS.refuse))) return;
    await change('/api/decide', { accept, items: [{ id: c.id }] });
    render();
  };
  const body = [h('p', { class: 'intro' }, INTROS.corrections), h('p', { class: 'muted' }, MESSAGES.campusEmail)];
  if (!state.corrections.length) {
    body.push(h('p', { class: 'empty' }, EMPTY.corrections));
    return body;
  }
  body.push(table([...COLUMNS.corrections, ''], state.corrections.map((c) => {
    const can = c.panel && c.userId !== state.me?.id && !state.busy;
    return h('tr', {},
      h('td', {}, c.name ?? c.email ?? '—'),
      h('td', {}, fieldLabel(c.field)),
      h('td', {}, valueText(c.field, c.current)),
      h('td', {}, valueText(c.field, c.proposed)),
      h('td', {}, formatDate(c.requestedAt)),
      h('td', { class: 'row-actions' }, c.panel
        ? [
          h('button', { type: 'button', class: 'btn', disabled: !can, onclick: () => decide(c, true) }, BUTTONS.accept),
          h('button', { type: 'button', class: 'btn btn-secondary', disabled: !can, onclick: () => decide(c, false) }, BUTTONS.refuse),
        ]
        : '—'));
  })));
  return body;
}

function renderChanges() {
  // The daily job ("sistem") changes members but is not one: only in the
  // filter by who did it.
  const options = (key, selected) => [h('option', { value: '' }, ALL),
    ...[...state.people.entries(), ...(key === 'actor' ? [[SYSTEM_ACTOR, SYSTEM_ACTOR]] : [])]
      .sort((a, b) => a[1].localeCompare(b[1], 'id'))
      .map(([id, name]) => h('option', { value: id, selected: id === selected }, name))];
  const filter = (key, label) => h('label', {}, label, ' ', h('select', {
    value: state.changeFilter[key],
    onchange: async (event) => {
      state.changeFilter[key] = event.target.value;
      await loadChanges().catch(handleLoadError);
      render();
    },
  }, options(key, state.changeFilter[key])));
  return [
    h('p', { class: 'intro' }, INTROS.changes),
    h('div', { class: 'filters' }, filter('user', HEADINGS.filterMember), filter('actor', HEADINGS.filterActor)),
    table(COLUMNS.changes, state.changes.map((r) => h('tr', {},
      h('td', {}, formatDateTime(r.at)),
      h('td', {}, r.actor ?? MESSAGES.deletedAccount),
      h('td', {}, actionLabel(r.action)),
      h('td', {}, r.linkCode ? linkLogText(r.linkCode)
        : r.treeName ? treeLogText(r.treeName, r.member)
          : r.userId === null || r.member === null ? MESSAGES.deletedAccount : r.member),
      h('td', {}, r.field ? fieldLabel(r.field) : '—'),
      h('td', {}, valueText(r.field, r.oldValue)),
      h('td', {}, valueText(r.field, r.newValue))))),
  ];
}

function renderLinks() {
  const setStatus = async (l, disable) => {
    let body;
    if (disable) {
      const reason = await reasonDialog(disableConfirm(l.code), BUTTONS.disableLink);
      if (reason === null) return;
      body = { disable: true, reason, items: [{ code: l.code }] };
    } else {
      if (!(await confirmDialog(enableConfirm(l.code), BUTTONS.enableLink))) return;
      body = { disable: false, items: [{ code: l.code }] };
    }
    await change('/api/link-status', body);
    render();
  };
  const input = h('input', { type: 'search', name: 'q', placeholder: BUTTONS.searchLinks, 'aria-label': BUTTONS.searchLinks, maxlength: '100', value: state.linkSearch });
  const body = [
    h('p', { class: 'intro' }, INTROS.links),
    h('form', {
      class: 'search',
      role: 'search',
      onsubmit: async (event) => {
        event.preventDefault();
        state.linkSearch = input.value.trim();
        await loadLinks().catch(handleLoadError);
        render();
      },
    }, input, h('button', { type: 'submit', class: 'btn btn-secondary', disabled: state.busy }, BUTTONS.search)),
  ];
  if (!state.links.length) {
    body.push(h('p', { class: 'empty' }, EMPTY.links));
    return body;
  }
  // The target is shown as text only, never as a link: IT reads it before
  // anyone opens it.
  body.push(table([...COLUMNS.links, ''], state.links.map((l) => h('tr', {},
    h('td', {}, shortLink(l.code)),
    h('td', { class: 'target' }, l.target),
    h('td', {}, formatDate(l.createdAt)),
    h('td', {}, clicksText(l.clicks)),
    h('td', {}, l.creatorDeleted
      ? MESSAGES.deletedAccount
      : [l.creatorName ?? '—', h('div', { class: 'muted' }, l.creatorEmail ?? '—')]),
    h('td', {}, linkStatusText(l)),
    h('td', { class: 'row-actions' }, h('button', {
      type: 'button',
      class: l.disabled ? 'btn btn-secondary' : 'btn',
      'data-focus': `link-${l.code}`,
      disabled: state.busy,
      onclick: () => setStatus(l, !l.disabled),
    }, l.disabled ? BUTTONS.enableLink : BUTTONS.disableLink))))));
  return body;
}

/** A search form that keeps its text in state[key] and reloads. */
function searchForm(key, placeholder, reload) {
  const input = h('input', { type: 'search', name: 'q', placeholder, 'aria-label': placeholder, maxlength: '100', value: state[key] });
  return h('form', {
    class: 'search',
    role: 'search',
    onsubmit: async (event) => {
      event.preventDefault();
      state[key] = input.value.trim();
      await reload().catch(handleLoadError);
      render();
    },
  }, input, h('button', { type: 'submit', class: 'btn btn-secondary', disabled: state.busy }, BUTTONS.search));
}

function renderTreePages() {
  const setHidden = async (p, hide) => {
    let body;
    if (hide) {
      const reason = await reasonDialog(hideConfirm(p.name), BUTTONS.hidePage, { label: HEADINGS.hideReason, needed: MESSAGES.hideReasonNeeded });
      if (reason === null) return;
      body = { hide: true, reason, items: [{ name: p.name }] };
    } else {
      if (!(await confirmDialog(unhideConfirm(p.name), BUTTONS.unhidePage))) return;
      body = { hide: false, items: [{ name: p.name }] };
    }
    await change('/api/page-status', body);
    render();
  };
  const body = [h('p', { class: 'intro' }, INTROS.treePages), searchForm('pageSearch', BUTTONS.searchPages, loadTreePages)];
  if (!state.treePages.length) {
    body.push(h('p', { class: 'empty' }, EMPTY.treePages));
    return body;
  }
  // Shown as text, never as a link: IT reads the name before anyone opens it.
  body.push(table([...COLUMNS.treePages, ''], state.treePages.map((p) => h('tr', {},
    h('td', {}, treePage(p.name)),
    h('td', {}, p.displayName),
    h('td', {}, pageKindLabel(p.kind)),
    h('td', {}, p.personMissing
      ? (p.kind === 'org' ? NO_ORG_ASSIGNEE : MESSAGES.deletedAccount)
      : [p.personName ?? '—', h('div', { class: 'muted' }, p.personEmail ?? '—')]),
    h('td', {}, clicksText(p.links)),
    h('td', {}, formatDate(p.createdAt)),
    h('td', {}, pageStatusText(p)),
    h('td', { class: 'row-actions' }, h('button', {
      type: 'button',
      class: p.hidden ? 'btn btn-secondary' : 'btn',
      'data-focus': `page-${p.name}`,
      disabled: state.busy,
      onclick: () => setHidden(p, !p.hidden),
    }, p.hidden ? BUTTONS.unhidePage : BUTTONS.hidePage))))));
  return body;
}

/** The form under the reserved names: a new name, or a new assignee for
 * state.nameTarget. Only accounts the server lists (a member role) can be
 * picked; the server checks the role again. */
function nameForm() {
  const target = state.nameTarget;
  const picked = state.assignees.find((a) => a.userId === state.assigneeId) ?? null;
  const error = h('p', { class: 'notice error', role: 'alert', hidden: true });
  const nameInput = target ? null : h('input', {
    type: 'text',
    id: 'new-name',
    maxlength: '30',
    autocomplete: 'off',
    spellcheck: 'false',
    value: state.newName,
    oninput: (event) => { state.newName = event.target.value; },
  });
  const search = h('input', {
    type: 'search',
    placeholder: BUTTONS.searchAssignees,
    'aria-label': BUTTONS.searchAssignees,
    maxlength: '100',
    value: state.assigneeSearch,
    oninput: (event) => { state.assigneeSearch = event.target.value; },
    onkeydown: (event) => { if (event.key === 'Enter') { event.preventDefault(); findAssignees(); } },
  });
  const findAssignees = async () => {
    state.assigneeSearch = search.value.trim();
    await loadAssignees().catch(handleLoadError);
    render();
  };
  const select = h('select', {
    id: 'assignee',
    value: state.assigneeId,
    onchange: (event) => { state.assigneeId = event.target.value; },
  }, h('option', { value: '' }, NO_ASSIGNEE),
  ...state.assignees.map((a) => h('option', { value: a.userId, selected: a.userId === state.assigneeId }, `${personText(a)}, ${rolesText(a.roles)}`)));
  const save = async () => {
    const assigneeId = state.assigneeId || null;
    const who = picked ? personText(picked) : null;
    if (target) {
      if (!(await confirmDialog(assignConfirm(target, who), BUTTONS.changeAssignee))) return;
      const results = await change('/api/assign-name', { items: [{ name: target, assigneeId }] });
      if (results?.[0]?.result === 'ok' || results?.[0]?.result === 'unchanged') closeForm();
    } else {
      const name = nameOk(state.newName);
      if (name === null) {
        error.textContent = MESSAGES.badName;
        error.hidden = false;
        nameInput.focus();
        return;
      }
      if (!(await confirmDialog(reserveConfirm(name, who), BUTTONS.reserveName))) return;
      const results = await change('/api/reserve-name', { items: [{ name, assigneeId }] });
      if (results?.[0]?.result === 'ok') closeForm();
    }
    render();
  };
  return h('fieldset', { class: 'detail' },
    h('legend', {}, target ? assigneeHeading(target) : HEADINGS.newName),
    nameInput ? h('label', { for: 'new-name' }, HEADINGS.name, ' ', nameInput) : null,
    h('div', { class: 'search' }, search, h('button', { type: 'button', class: 'btn btn-secondary', disabled: state.busy, onclick: findAssignees }, BUTTONS.search)),
    h('label', { for: 'assignee' }, HEADINGS.assignee, ' ', select),
    error,
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn', disabled: state.busy, onclick: save }, target ? BUTTONS.changeAssignee : BUTTONS.reserveName),
      target ? h('button', { type: 'button', class: 'btn btn-secondary', disabled: state.busy, onclick: () => { closeForm(); render(); } }, MESSAGES.cancel) : null));
}

function closeForm() {
  state.nameTarget = null;
  state.newName = '';
  state.assigneeId = '';
}

function renderTreeNames() {
  const unreserve = async (n) => {
    if (!(await confirmDialog(unreserveConfirm(n.name), BUTTONS.unreserveName))) return;
    await change('/api/unreserve-name', { items: [{ name: n.name }] });
    render();
  };
  const body = [h('p', { class: 'intro' }, INTROS.treeNames), searchForm('nameSearch', BUTTONS.searchNames, loadTreeNames), nameForm()];
  if (!state.treeNames.length) {
    body.push(h('p', { class: 'empty' }, EMPTY.treeNames));
    return body;
  }
  body.push(table([...COLUMNS.treeNames, ''], state.treeNames.map((n) => h('tr', { class: n.name === state.nameTarget ? 'open' : null },
    h('td', {}, treePage(n.name)),
    h('td', {}, n.system ? NAME_KIND_LABELS.system : NAME_KIND_LABELS.reserved),
    h('td', {}, n.system ? NOT_APPLICABLE
      : !n.assigned ? NO_ASSIGNEE
        : n.assigneeName === null && n.assigneeEmail === null ? MESSAGES.deletedAccount
          : [n.assigneeName ?? '—', h('div', { class: 'muted' }, n.assigneeEmail ?? '—')]),
    h('td', {}, n.hasPage ? PAGE_EXISTS : NO_PAGE),
    h('td', {}, n.system ? '—' : formatDate(n.createdAt)),
    // System names: no button, the server refuses them too.
    h('td', { class: 'row-actions' }, n.system ? '—' : [
      h('button', {
        type: 'button',
        class: 'btn btn-secondary',
        'data-focus': `assign-${n.name}`,
        disabled: state.busy,
        onclick: () => { state.nameTarget = n.name; state.assigneeId = ''; render(); },
      }, BUTTONS.changeAssignee),
      h('button', {
        type: 'button',
        class: 'btn btn-secondary',
        'data-focus': `unreserve-${n.name}`,
        disabled: state.busy || n.hasPage,
        title: n.hasPage ? MESSAGES.hasPage : null,
        onclick: () => unreserve(n),
      }, BUTTONS.unreserveName),
    ])))));
  return body;
}

const RENDER = {
  pending: renderPending,
  members: renderMembers,
  corrections: renderCorrections,
  changes: renderChanges,
  links: renderLinks,
  treePages: renderTreePages,
  treeNames: renderTreeNames,
};

function render() {
  const tabs = {
    pending: tabText(TABS.pending, state.pending.length),
    members: TABS.members,
    corrections: tabText(TABS.corrections, state.corrections.length),
    links: TABS.links,
    treePages: TABS.treePages,
    treeNames: TABS.treeNames,
    changes: TABS.changes,
  };
  byId('tabs').replaceChildren(...Object.entries(tabs).map(([key, label]) => h('button', {
    type: 'button',
    role: 'tab',
    id: `tab-${key}`,
    'aria-selected': String(state.tab === key),
    'aria-controls': 'tab-panel',
    tabindex: state.tab === key ? '0' : '-1',
    onclick: () => { state.tab = key; render(); },
    onkeydown: (event) => {
      const keys = Object.keys(tabs);
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      state.tab = keys[(keys.indexOf(key) + step + keys.length) % keys.length];
      render();
      byId(`tab-${state.tab}`).focus();
    },
  }, label)));
  renderEmails();
  const panel = byId('tab-panel');
  // The tab is drawn again after every change; keep the keyboard focus on
  // the same checkbox or name.
  const focus = document.activeElement?.dataset?.focus;
  panel.setAttribute('aria-labelledby', `tab-${state.tab}`);
  panel.replaceChildren(...RENDER[state.tab]());
  if (focus) panel.querySelector(`[data-focus="${CSS.escape(focus)}"]`)?.focus();
}

// --------------------------------------------------------------- data ---

async function loadMembers() {
  const q = state.search ? `?q=${encodeURIComponent(state.search)}` : '';
  state.members = (await api(`/api/members${q}`)).members;
  const ids = new Set(state.members.map((m) => m.userId));
  for (const id of state.selectedMembers) if (!ids.has(id)) state.selectedMembers.delete(id);
}

async function loadLinks() {
  const q = state.linkSearch ? `?q=${encodeURIComponent(state.linkSearch)}` : '';
  state.links = (await api(`/api/links${q}`)).links;
}

async function loadTreePages() {
  const q = state.pageSearch ? `?q=${encodeURIComponent(state.pageSearch)}` : '';
  state.treePages = (await api(`/api/tree-pages${q}`)).pages;
}

async function loadTreeNames() {
  const q = state.nameSearch ? `?q=${encodeURIComponent(state.nameSearch)}` : '';
  state.treeNames = (await api(`/api/tree-names${q}`)).names;
  if (state.nameTarget && !state.treeNames.some((n) => n.name === state.nameTarget && !n.system)) closeForm();
}

async function loadAssignees() {
  const q = state.assigneeSearch ? `?q=${encodeURIComponent(state.assigneeSearch)}` : '';
  state.assignees = (await api(`/api/assignees${q}`)).assignees;
  if (!state.assignees.some((a) => a.userId === state.assigneeId)) state.assigneeId = '';
}

async function loadChanges() {
  const params = new URLSearchParams();
  if (state.changeFilter.user) params.set('user', state.changeFilter.user);
  if (state.changeFilter.actor) params.set('actor', state.changeFilter.actor);
  const qs = params.toString();
  state.changes = (await api(`/api/changes${qs ? `?${qs}` : ''}`)).changes;
  for (const r of state.changes) {
    if (r.actorId && r.actor && r.actorId !== SYSTEM_ACTOR) state.people.set(r.actorId, r.actor);
    if (r.userId && r.member) state.people.set(r.userId, r.member);
  }
}

async function load() {
  const [pending, corrections] = await Promise.all([api('/api/pending'), api('/api/corrections'), loadMembers(), loadChanges(), loadLinks(), loadTreePages(), loadTreeNames()]);
  state.pending = pending.pending;
  state.corrections = corrections.corrections;
  const waiting = new Set(state.pending.map((p) => p.userId));
  for (const id of state.selectedPending) if (!waiting.has(id)) state.selectedPending.delete(id);
  render();
}

async function handleLoadError(error) {
  if (await stopOn(error)) return;
  notice(MESSAGES.error, 'error');
}

// --------------------------------------------------------------- start ---

async function main() {
  showGate('loading');
  config = await (await fetch('/config.json')).json();
  client = new LogtoClient(clientConfig({
    endpoint: config.endpoint,
    appId: config.appId,
    resources: [config.resource],
    scopes: SCOPES,
  }));
  session = createSignIn({
    client,
    key: 'ppi-it:signin',
    scopesKey: 'ppi-it:scopes',
    scopes: SCOPES,
    callbackPath: '/callback',
    extraParams: { acr_values: ACR_MFA },
    onWait: (stage) => showGate('waking', { more: stage === 'long' ? MESSAGES.wakingUpLong : '' }),
  });
  const home = `${window.location.origin}/`;
  const signOut = byId('sign-out');
  signOut.textContent = BUTTONS.signOut;
  signOut.addEventListener('click', () => {
    session.forget();
    client.signOut(home).catch(() => window.location.assign(home));
  });

  if (window.location.pathname === '/callback') {
    try {
      await session.callback();
    } catch (error) {
      window.history.replaceState(null, '', '/');
      signInError(error);
    }
    return;
  }
  if (await session.needsSignIn()) {
    await goSignIn('signedOut');
    return;
  }
  // A new token from Logto, not the one kept here: signed out in another
  // PPI app means signed out here.
  const checked = await session.check(config.resource);
  if (checked.ended) {
    await goSignIn('sessionEnded');
    return;
  }
  if (checked.unavailable) {
    showGate('error');
    return;
  }
  signOut.hidden = false;
  try {
    state.me = await api('/api/session');
    session.done();
    session.watch(config.resource, () => { goSignIn('sessionEnded'); });
    byId('me').textContent = state.me.name ?? '';
    byId('gate').hidden = true;
    byId('panel').hidden = false;
    await load();
  } catch (error) {
    if (await stopOn(error)) return;
    showGate('error');
  }
}

main().catch(() => showGate('error'));
