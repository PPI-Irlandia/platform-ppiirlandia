// The account pages at /akun/ (pendataan form, privacy notice part B1) and
// /akun/pengaturan (settings, with the sign-in email switcher, part D).
// Built into dist/akun.js by "npm run build".
//
// This is its own Logto app, "PPI Akun", separate from the dashboard app:
// only this app asks for the custom_data and email scopes, so the dashboard's
// tokens carry roles only (guardrail MEM-06, privacy notice section 5). The
// page reads and saves the member's own name, customData and sign-in email
// straight at Logto's Account API with the member's own sign-in. This service
// never sees them, has no secret and never connects to Neon
// (apps/sso/docs/member-data.md).
//
// Sign-in works as in every PPI app (web/signin.js, docs/sign-in.md):
// straight to Logto when not signed in, no offline_access, and a session
// check at Logto when the page opens.
//
// Storage in the member's browser:
//   localStorage   logto:<accountAppId>:*  tokens of this app (sign-in)
//   sessionStorage logto:<accountAppId>:*  sign-in state during the redirect
//   sessionStorage ppi-akun:signin          page to open after the sign-in,
//                                           and when this tab last went to
//                                           Logto (web/signin.js)
//   localStorage   ppi-akun:scopes          the scopes asked for at sign-in
//   localStorage   ppi-akun:notice          "<member ID>:<version>" once read
//   localStorage   ppi-akun:status          "<member ID>:student" or ":alumni",
//                                           for the words of the dashboard's
//                                           waiting message (E1)
//   sessionStorage ppi-akun:back            when this page last sent the tab
//                                           to the dashboard (web/accounts.js)
//   sessionStorage ppi-akun:signout         "1" from "Keluar" on a slow page
//                                           until the page has loaded again
//   localStorage   ppi:infobar              "1" after "Mengerti"
// customData, the codes and the verification IDs are only kept in memory
// while the page is open.

import LogtoClient from '@logto/browser';

import { clientConfig, createSignIn, sessionEnded, signInUnavailable } from './signin.js';

import {
  STUCK_MS, askSignOut, forgetPlatform, markBack, otherAccountSaved, signOutOfBoth, takeSignOut,
} from './accounts.js';
import {
  MESSAGES, byId, fetchWhileWaking, loadConfig, setStatus, showInfoBar, showUnavailable, showWaiting, wakingUpWhile,
} from './common.js';
import {
  ACCOUNT_SCOPES_KEY, ACCOUNT_SIGNIN_KEY, COUNTIES, NOTICE_KEY, NOTICE_VERSION, PROGRAMME_LENGTHS, STATUSES,
  STATUS_KEY, STUDY_LEVELS,
  applyChanges, campusEmailOf, canSwitchSignIn, emailsOf, isCounty, isMonth, isProgrammeLength, isStudyLevel,
  normalizeEmail, normalizeName, normalizePhone, normalizeProgrammeName,
  readChoices, readStudy, showGraduationReminder, statusOf, statusProblem, whatToAsk,
} from './notice.js';
import { CAMPUS_TEXTS, campusField, isUniversityEmail } from './campus.js';

const B1_PATH = '/akun/';
const SETTINGS_PATH = '/akun/pengaturan';
const CALLBACK_PATH = '/akun/callback';
// Besides openid and profile (web/signin.js). Logto's Account API needs
// profile to change the name, custom_data to change customData and
// email to change the sign-in email; roles shows "terverifikasi" or
// "menunggu verifikasi".
const ACCOUNT_SCOPES = ['custom_data', 'email', 'roles'];

const ERRORS = {
  // Privacy notice v1.12, B1 ("Alumni in this form"), word for word.
  status: 'Pilih status Anda.',
  alumniMonth: 'Pilih bulan dan tahun lulus.',
  studentPast: 'Bulan lulus sudah lewat. Pilih Alumni jika Anda sudah lulus.',
  alumniFuture: 'Bulan lulus belum tiba. Pilih Mahasiswa aktif jika Anda belum lulus.',
  alumniEnded: 'Keanggotaan alumni berlaku sampai 5 tahun setelah lulus (AD Pasal 18). Hubungi ppi.irlandia@ppi.id.',
  altSameSignIn: 'Email alternatif harus berbeda dari email untuk masuk.',
  acknowledge: 'Centang kotak Pemberitahuan Privasi untuk melanjutkan.',
  name: 'Tulis nama lengkap Anda.',
  university: CAMPUS_TEXTS.error,
  studyLevel: 'Pilih jenjang studi Anda.',
  // Approved by the IT lead on 2026-12-31 (#platform), like the help text of
  // this field in akun.html.
  programmeNameEmpty: 'Isi program studi Anda.',
  programmeName: 'Program studi harus 2 sampai 100 karakter, tanpa link atau alamat email.',
  studentMonth: 'Pilih bulan dan tahun perkiraan lulus.',
  programmeLength: 'Pilih lama program studi Anda.',
  phone: 'Tulis nomor HP dalam format internasional, misalnya +353 87 000 0000.',
  county: 'Pilih county Anda.',
  email: 'Tulis alamat email yang benar.',
  altSame: 'Email alternatif harus berbeda dari email kampus.',
  altUnconfirmed: 'Periksa email alternatif dengan kode verifikasi dulu, atau kosongkan kolomnya.',
  altSignIn: 'Email alternatif sedang dipakai untuk masuk. Ganti dulu email untuk masuk ke email kampus.',
  code: 'Tulis kode dari email tersebut.',
  wrongCode: 'Kode salah atau sudah kedaluwarsa. Periksa lagi, atau kirim ulang kode.',
  tooMany: 'Terlalu banyak percobaan. Coba lagi beberapa menit lagi.',
  emailRefused: 'Alamat email ini tidak dapat dipakai.',
  // Approved by the IT lead on 2026-12-22 (#platform), like the alternative
  // email texts in akun.html (data-alt-verified, data-alt-warning).
  emailInUse: 'Email ini sudah dipakai untuk masuk ke akun PPI Irlandia lain, jadi tidak dapat dipakai di sini. Email untuk masuk Anda tidak berubah. Butuh bantuan? Hubungi ppi.irlandia@ppi.id.',
  send: 'Kode belum terkirim. Coba lagi nanti.',
  save: 'Data belum tersimpan. Coba lagi nanti.',
};

// The words that change with the status and the campus email (notice v1.12,
// B1 and D).
const EMAIL_LABELS = { campus: 'Email kampus', other: 'Email' };
const GRADUATION_LABELS = { student: 'Perkiraan lulus', alumni: 'Bulan dan tahun lulus' };

const MONTH_NAMES = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus',
  'September', 'Oktober', 'November', 'Desember'];

class SessionEnded extends Error {}
class Unavailable extends Error {}
/** A refused Account API call; `status` is the HTTP status. */
class Refused extends Unavailable {
  constructor(status) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}
/** The member pressed "Batal", or started over. */
class Cancelled extends Error {}

/** Logto's Account API and verification codes, with the member's own
 * access token (opaque, no API resource: the token these APIs accept). */
function accountApi(endpoint, client) {
  async function call(method, path, body, headers = {}) {
    let token;
    try {
      token = await wakingUpWhile(client.getAccessToken());
    } catch (error) {
      throw sessionEnded(error) ? new SessionEnded() : new Unavailable();
    }
    const response = await wakingUpWhile(fetchWhileWaking(`${endpoint}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    if (!response) throw new Unavailable();
    if (response.status === 401) throw new SessionEnded();
    if (!response.ok) throw new Refused(response.status);
    return response.status === 204 ? null : response.json();
  }
  const email = (value) => ({ type: 'email', value });
  // The account this page opened with. Another tab can sign in as somebody
  // else meanwhile; then nothing typed here may be saved to that account.
  // Every save reads first, so it stops there.
  let owner = null;
  return {
    read: async () => {
      const account = await call('GET', '/api/my-account');
      owner ??= account.id;
      if (account.id !== owner) throw new SessionEnded();
      return account;
    },
    // PATCH replaces customData whole: always send the full object.
    save: (changes) => call('PATCH', '/api/my-account', changes),
    // A code to the current sign-in email proves it is the member (identity
    // check); a code to any other address proves that address.
    sendCode: (address) => call('POST', '/api/verifications/verification-code', { identifier: email(address) }),
    checkCode: (address, verificationId, code) => call('POST', '/api/verifications/verification-code/verify', {
      identifier: email(address), verificationId, code,
    }),
    setSignInEmail: (address, identityId, newId) => call('POST', '/api/my-account/primary-email', {
      email: address, newIdentifierVerificationRecordId: newId,
    }, { 'logto-verification-id': identityId }),
  };
}

function options(select, empty, entries) {
  const first = document.createElement('option');
  first.value = '';
  first.textContent = empty;
  const rest = entries.map(([value, label]) => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    return option;
  });
  select.replaceChildren(first, ...rest);
}

/** Shows the phone / county field only while its box is ticked. */
function wireChoices(form) {
  for (const choice of form.querySelectorAll('[data-choice]')) {
    const box = choice.querySelector('input[type="checkbox"]');
    const extra = choice.querySelector('.extra.value');
    const select = choice.querySelector('select');
    if (select) options(select, 'Pilih county', COUNTIES.map((county) => [county, county]));
    box.addEventListener('change', () => { extra.hidden = !box.checked; });
  }
  options(form.elements.level, 'Pilih jenjang studi', STUDY_LEVELS.map(({ value, label }) => [value, label]));
}

function setChoice(form, key, { given, value }) {
  form.elements[key].checked = given;
  form.elements[`${key}-value`].value = value ?? '';
  form.querySelector(`[data-choice="${key}"] .extra.value`).hidden = !given;
}

/** One optional item as the member set it: {given, value} or {error}. */
function readChoice(form, key) {
  if (!form.elements[key].checked) return { given: false };
  const field = form.elements[`${key}-value`];
  const value = key === 'phone' ? normalizePhone(field.value) : (isCounty(field.value) ? field.value : null);
  return value ? { given: true, value } : { error: ERRORS[key], field };
}

/** The field each error message last marked invalid. */
const invalidFields = new WeakMap();

/** Marks a field invalid (2 px danger border, web/style.css) and links it to
 * its message for screen readers, until the next message or the next edit. */
function markInvalid(field, element) {
  if (!field?.setAttribute || field.type === 'checkbox' || field.type === 'radio') return;
  field.setAttribute('aria-invalid', 'true');
  // Next to the field's own help text, if it has one.
  if (element.id) field.setAttribute('aria-describedby', [field.dataset.help, element.id].filter(Boolean).join(' '));
  invalidFields.set(element, field);
  field.addEventListener('input', () => clearInvalid(element), { once: true });
}

function clearInvalid(element) {
  const field = invalidFields.get(element);
  if (!field) return;
  field.removeAttribute('aria-invalid');
  if (field.dataset.help) field.setAttribute('aria-describedby', field.dataset.help);
  else field.removeAttribute('aria-describedby');
  invalidFields.delete(element);
}

function showError(element, message, focus) {
  clearInvalid(element);
  element.textContent = message;
  element.hidden = message === '';
  if (message && focus) markInvalid(focus, element);
  if (focus) focus.focus();
}

/** Loading state of a button: blocked, with a spinner at the same width
 * (.btn[aria-busy] in /ui/ppi.css). */
function setBusy(button, busy) {
  button.disabled = busy;
  if (busy) button.setAttribute('aria-busy', 'true');
  else button.removeAttribute('aria-busy');
}

const levelLabel = (value) => STUDY_LEVELS.find((level) => level.value === value)?.label ?? value;
const lengthLabel = (value) => PROGRAMME_LENGTHS.find((length) => length.value === value)?.label ?? value;

function monthLabel(month) {
  const [year, m] = month.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${year}`;
}

/** The labels of the email and the graduation month: alumni read "Email" and
 * "Bulan dan tahun lulus"; so does the email of an account without a campus
 * email (notice v1.12, B1). */
function showStatusLabels(form, status, campus) {
  form.querySelector('[data-email-label]').textContent = campus !== null && status !== 'alumni'
    ? EMAIL_LABELS.campus : EMAIL_LABELS.other;
  form.querySelector('[data-graduation-label]').textContent = status === 'alumni'
    ? GRADUATION_LABELS.alumni : GRADUATION_LABELS.student;
}

/** Notes that speak about the campus email, or the ones for an account
 * without it. */
function showCampusNotes(scope, campus) {
  for (const note of scope.querySelectorAll('[data-with-campus]')) note.hidden = campus === null;
  for (const note of scope.querySelectorAll('[data-without-campus]')) note.hidden = campus !== null;
}

/** The name, email and study details of a form, pre-filled from the
 * display copy (member-data.md section 1b). An open request shows the
 * requested value, with what applies now underneath. Returns the status the
 * shown graduation month says ("student", "alumni" or null). */
function fillDetails(form, prefix, { name, signInEmail, customData }) {
  const { display, requests } = readStudy(customData);
  const { campus, first } = emailsOf(customData, signInEmail, isUniversityEmail);
  const status = statusOf(requests.expectedGraduation ?? display.expectedGraduation, campus !== null);
  form.elements.fullname.value = name ?? '';
  byId(`${prefix}-campus-email`).textContent = first ?? '';
  showStatusLabels(form, status, campus);
  showCampusNotes(form, campus);
  campusOf(form).set(display.university);
  form.elements.level.value = requests.studyLevel ?? display.studyLevel ?? '';
  form.elements.programmename.value = display.programmeName ?? '';
  form.elements.graduation.value = requests.expectedGraduation ?? display.expectedGraduation ?? '';
  // A RadioNodeList: value '' ticks none.
  form.elements.programme.value = requests.programmeLength ?? display.programmeLength ?? '';
  for (const [field, label] of [
    ['studyLevel', levelLabel], ['expectedGraduation', monthLabel], ['programmeLength', lengthLabel],
  ]) {
    const note = form.querySelector(`[data-pending="${field}"]`);
    note.textContent = field in requests
      ? `Menunggu pemeriksaan tim IT. Yang berlaku saat ini: ${display[field] ? label(display[field]) : '-'}.`
      : '';
    note.hidden = !(field in requests);
  }
  return status;
}

const campuses = new Map();
/** The university combobox of a form (web/campus.js). */
function campusOf(form) {
  if (!campuses.has(form)) campuses.set(form, campusField(form.querySelector('[data-campus]')));
  return campuses.get(form);
}

/** The programme length of a form, checked: {programmeLength} or
 * {error, field}. Required (notice v1.5, B1). */
function readProgramme(form) {
  const programmeLength = form.elements.programme.value;
  if (!isProgrammeLength(programmeLength)) {
    return { error: ERRORS.programmeLength, field: form.querySelector('input[name="programme"]') };
  }
  return { programmeLength };
}

/** The programme name ("Program studi") of a form, checked:
 * {programmeName} or {error, field}. Required (notice v1.14, B1). */
function readProgrammeName(form) {
  const field = form.elements.programmename;
  if (field.value.trim() === '') return { error: ERRORS.programmeNameEmpty, field };
  const programmeName = normalizeProgrammeName(field.value);
  return programmeName === null ? { error: ERRORS.programmeName, field } : { programmeName };
}

/** The name and study details of a form, checked in the order of the form:
 * {name, study} or {error, field}. `status`: "Status Anda" (B1 only), which
 * the graduation month must fit; `shownMonth`: the month before (see
 * statusProblem()). */
function readDetails(form, { status, shownMonth } = {}) {
  if (status !== undefined && !STATUSES.includes(status)) {
    return { error: ERRORS.status, field: form.querySelector('input[name="status"]') };
  }
  const name = normalizeName(form.elements.fullname.value);
  if (!name) return { error: ERRORS.name, field: form.elements.fullname };
  // Only a name chosen from the list is saved. Left empty after "Kampus saya
  // tidak ada di daftar": null, the shown university stays (IT adds the
  // campus to the list).
  const campus = campusOf(form);
  const university = campus.value();
  if (university === null && !(campus.empty() && campus.missingOpen())) {
    return { error: ERRORS.university, field: campus.input };
  }
  const studyLevel = form.elements.level.value;
  if (!isStudyLevel(studyLevel)) return { error: ERRORS.studyLevel, field: form.elements.level };
  const named = readProgrammeName(form);
  if (named.error) return named;
  const expectedGraduation = form.elements.graduation.value.trim();
  const problem = status === undefined
    ? (isMonth(expectedGraduation) ? null : 'studentMonth')
    : statusProblem(status, expectedGraduation, { shown: shownMonth });
  if (problem) return { error: ERRORS[problem], field: form.elements.graduation };
  const programme = readProgramme(form);
  if (programme.error) return programme;
  return {
    name,
    study: {
      university,
      studyLevel,
      programmeName: named.programmeName,
      expectedGraduation,
      programmeLength: programme.programmeLength,
    },
  };
}

function showVerification(scope, roles) {
  for (const line of scope.querySelectorAll('[data-part="status"]')) {
    const verified = line.dataset.status === 'verified';
    line.hidden = roles === null || verified !== roles.length > 0;
  }
}

/** True when the member signs in with their alternative email. */
function alternativeSignsIn({ customData, primaryEmail }) {
  const { alternative } = emailsOf(customData, primaryEmail, isUniversityEmail);
  return alternative !== null && normalizeEmail(primaryEmail) === alternative;
}

/** Logto refused the new sign-in email: another account signs in with it. */
class EmailInUse extends Error {}

function switchMessage(error) {
  if (error instanceof EmailInUse) return ERRORS.emailInUse;
  return error instanceof Refused ? codeError(error) : ERRORS.save;
}

function codeError(error) {
  if (error instanceof Refused) {
    if (error.status === 429) return ERRORS.tooMany;
    if (error.status === 400) return ERRORS.wrongCode;
    if (error.status === 422) return ERRORS.emailRefused;
  }
  return ERRORS.send;
}

/**
 * One "code sent" box (with the B3 warning). ask(address, message) sends a
 * code and resolves with the verification ID once the member typed it; it
 * rejects with Cancelled on "Batal".
 */
function codeBox(box, api, onSessionEnded) {
  const sent = box.querySelector('[data-code-sent]');
  const input = box.querySelector('input');
  const error = box.querySelector('[data-code-error]');
  let current = null;

  const stop = (reason) => {
    const pending = current;
    current = null;
    box.hidden = true;
    if (pending) pending.reject(reason);
  };
  const send = async () => {
    const { verificationRecordId } = await api.sendCode(current.address);
    current.id = verificationRecordId;
  };
  const busy = async (button, work) => {
    setBusy(button, true);
    try {
      await work();
    } catch (failure) {
      if (failure instanceof SessionEnded) {
        stop(failure);
        await onSessionEnded(failure);
      } else {
        showError(error, codeError(failure), input);
      }
    } finally {
      setBusy(button, false);
    }
  };

  const check = box.querySelector('[data-code-check]');
  check.addEventListener('click', () => busy(check, async () => {
    if (!current?.id) return;
    const code = input.value.replace(/\s/g, '');
    if (!/^[0-9]{4,10}$/.test(code)) {
      showError(error, ERRORS.code, input);
      return;
    }
    await api.checkCode(current.address, current.id, code);
    const done = current;
    current = null;
    box.hidden = true;
    done.resolve(done.id);
  }));
  const resend = box.querySelector('[data-code-resend]');
  resend.addEventListener('click', () => busy(resend, async () => {
    if (!current) return;
    await send();
    showError(error, '');
    input.value = '';
    input.focus();
  }));
  box.querySelector('[data-code-cancel]').addEventListener('click', () => stop(new Cancelled()));

  return {
    async ask(address, message) {
      stop(new Cancelled());
      input.value = '';
      showError(error, '');
      sent.textContent = message;
      const verified = new Promise((resolve, reject) => { current = { address, id: null, resolve, reject }; });
      // Only the promise of the latest ask() is awaited.
      verified.catch(() => {});
      try {
        await send();
      } catch (failure) {
        current = null;
        throw failure;
      }
      box.hidden = false;
      input.focus();
      return verified;
    },
    cancel: () => stop(new Cancelled()),
  };
}

/**
 * The alternative email of a form: typed, then confirmed with a code (sent
 * by Logto). The page keeps the confirmed address only in memory until the
 * form is saved. value() is the address to save, null to remove it, or
 * undefined for no change; it throws an Error with the message to show.
 */
function alternativeEmail(scope, api, onSessionEnded) {
  const input = scope.querySelector('input[type="email"]');
  const badge = scope.querySelector('[data-alt-verified]');
  const sendButton = scope.querySelector('[data-alt-send]');
  const inUse = scope.querySelector('[data-alt-signin]');
  const box = codeBox(scope.querySelector('[data-code]'), api, onSessionEnded);
  const error = scope.closest('form').querySelector('[role="alert"][id]');
  let saved = null;
  let confirmed = null;
  let others = [];
  let sameError = ERRORS.altSame;
  let locked = false;

  const refresh = () => {
    const typed = normalizeEmail(input.value);
    // Not while it signs in: Logto already accepted it for this account.
    badge.hidden = locked || !(typed && typed === confirmed);
    sendButton.hidden = input.value.trim() === '' || typed === confirmed;
  };
  input.addEventListener('input', () => {
    box.cancel();
    refresh();
  });
  sendButton.addEventListener('click', async () => {
    const address = normalizeEmail(input.value);
    if (!address) {
      showError(error, ERRORS.email, input);
      return;
    }
    if (others.includes(address)) {
      showError(error, sameError, input);
      return;
    }
    showError(error, '');
    setBusy(sendButton, true);
    try {
      await box.ask(address, `Kode verifikasi dikirim ke ${address}.`).then(() => {
        confirmed = address;
        input.value = address;
        refresh();
      });
    } catch (failure) {
      if (failure instanceof SessionEnded) await onSessionEnded(failure);
      else if (!(failure instanceof Cancelled)) showError(error, codeError(failure));
    } finally {
      setBusy(sendButton, false);
    }
  });

  return {
    /** `locked`: the alternative email signs in, so it cannot change here. */
    fill(address, campusEmail, signInEmail) {
      box.cancel();
      saved = address;
      confirmed = address;
      others = [campusEmail, normalizeEmail(signInEmail)].filter((other) => other && other !== address);
      sameError = campusEmail === null ? ERRORS.altSameSignIn : ERRORS.altSame;
      input.value = address ?? '';
      locked = address !== null && address === normalizeEmail(signInEmail);
      input.readOnly = locked;
      if (inUse) inUse.hidden = !locked;
      refresh();
    },
    value() {
      if (locked && normalizeEmail(input.value) !== saved) throw new Error(ERRORS.altSignIn);
      if (input.value.trim() === '') return saved === null ? undefined : null;
      const address = normalizeEmail(input.value);
      if (!address || address !== confirmed) throw new Error(ERRORS.altUnconfirmed);
      return address === saved ? undefined : address;
    },
  };
}

/** Notes in this browser that the member read the notice, and whether the
 * dashboard's waiting message (E1) speaks to a student or an alumni. False
 * when the browser cannot keep it: the dashboard would send the member back
 * here, over and over. */
function rememberNotice({ id, customData, primaryEmail }) {
  try {
    const campus = campusEmailOf(customData, primaryEmail, isUniversityEmail);
    const status = statusOf(readStudy(customData).display.expectedGraduation, campus !== null);
    if (status) window.localStorage.setItem(STATUS_KEY, `${id}:${status}`);
    else window.localStorage.removeItem(STATUS_KEY);
    window.localStorage.setItem(NOTICE_KEY, `${id}:${NOTICE_VERSION}`);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  // "Keluar" when loading takes over 10 s, so nobody is stuck here. It stays
  // with a message (such as "tidak tersedia") and goes once the page works.
  const signOutButton = byId('sign-out-both');
  signOutButton.addEventListener('click', () => {
    signOutButton.hidden = true;
    askSignOut(window);
  });
  const stuck = setTimeout(() => { signOutButton.hidden = false; }, STUCK_MS);
  const notStuck = () => {
    clearTimeout(stuck);
    signOutButton.hidden = true;
  };
  showInfoBar();
  const config = await loadConfig();
  const client = new LogtoClient(clientConfig({
    endpoint: config.endpoint,
    appId: config.accountAppId,
    scopes: ACCOUNT_SCOPES,
  }));
  const signIn = createSignIn({
    client, key: ACCOUNT_SIGNIN_KEY, scopesKey: ACCOUNT_SCOPES_KEY, scopes: ACCOUNT_SCOPES, callbackPath: CALLBACK_PATH,
    onWait: showWaiting,
  });
  // Logto still not ready after 90 s: "tidak tersedia" with "Coba lagi".
  const signInError = (error) => {
    if (signInUnavailable(error)) showUnavailable();
    else setStatus(MESSAGES.unreachable);
  };
  byId('retry').addEventListener('click', () => {
    signIn.start().catch(signInError);
  });
  /** "Tidak sekarang" and "Keluar": ends the SSO session and forgets both
   * apps' sign-ins in this browser. Membership is not affected (MEM-03). */
  const signOutEverywhere = () => wakingUpWhile(signOutOfBoth({
    client, appId: config.accountAppId, config, win: window,
  }));
  if (takeSignOut(window)) {
    notStuck();
    await signOutEverywhere();
    return;
  }
  const { pathname } = window.location;

  if (pathname === CALLBACK_PATH) {
    try {
      await signIn.callback({ fallback: B1_PATH, allowed: (path) => path === B1_PATH || path === SETTINGS_PATH });
    } catch (error) {
      // Remove the one-time code from the address bar and history.
      window.history.replaceState(null, '', B1_PATH);
      if (signInUnavailable(error)) showUnavailable();
      else setStatus(MESSAGES.signInFailed);
    }
    return;
  }

  const page = pathname === SETTINGS_PATH ? SETTINGS_PATH : B1_PATH;
  // Straight to Logto; usually no prompt, because the member just signed in
  // to the dashboard and the Logto session is active. After a sign-in in
  // this tab that did not get in less than a minute ago: a message instead.
  const goSignIn = async (message) => {
    setStatus(MESSAGES.loading);
    try {
      if (await signIn.auto()) return;
      setStatus(message);
    } catch (error) {
      signInError(error);
    }
  };
  // Signed in before these scopes were asked for (Logto only gives the
  // scopes asked for at sign-in): sign in again.
  if (await signIn.needsSignIn()) {
    await goSignIn(MESSAGES.signInFailed);
    return;
  }
  // A new token from Logto: signed out in another PPI app means signed out
  // here too.
  const checked = await wakingUpWhile(signIn.check());
  if (checked.ended) {
    await goSignIn(MESSAGES.sessionEnded);
    return;
  }
  if (checked.unavailable) {
    setStatus(MESSAGES.unavailable);
    return;
  }

  const api = accountApi(config.endpoint, client);
  const fail = async (error) => {
    if (error instanceof SessionEnded) {
      await client.clearAllTokens();
      setStatus(MESSAGES.sessionEnded);
    } else {
      setStatus(error instanceof Unavailable ? MESSAGES.unavailable : MESSAGES.error);
    }
  };

  /** The dashboard must open as this member: a sign-in of another account
   * still saved there is forgotten. The dashboard then signs in again,
   * without a form while the Logto session is active. */
  const platform = new LogtoClient(clientConfig({ endpoint: config.endpoint, appId: config.appId, scopes: [] }));
  const sameAccountOnDashboard = async ({ id }) => {
    if (await otherAccountSaved(platform, id)) forgetPlatform(window, config);
  };
  /** To the dashboard, only when this browser can keep what stops a loop. */
  const goToDashboard = async (account) => {
    await sameAccountOnDashboard(account);
    if (rememberNotice(account) && markBack(window)) {
      window.location.replace('/');
      return;
    }
    setStatus(MESSAGES.error);
    signOutButton.hidden = false;
  };

  let profile;
  try {
    profile = await api.read();
  } catch (error) {
    await fail(error);
    return;
  }
  signIn.done();
  // Role names, fresh from Logto: any role means IT verified the account.
  // Only used for the status line and the switcher (Logto and every app
  // check roles themselves).
  let roles = null;
  try {
    const info = await wakingUpWhile(client.fetchUserInfo());
    roles = Array.isArray(info.roles) ? info.roles : [];
  } catch {
    // no status line, and no switch to the alternative email
  }

  const ask = whatToAsk(profile.customData);
  const needsScreen = ask.acknowledge || ask.programme || ask.programmeName || ask.items.length > 0;
  if (!needsScreen && page === B1_PATH) {
    await goToDashboard(profile);
    return;
  }
  // The page also has links to the dashboard.
  await sameAccountOnDashboard(profile);
  if (!needsScreen) rememberNotice(profile);

  setStatus('');
  notStuck();
  const b1 = byId('b1-form');
  const settings = byId('settings-form');
  wireChoices(b1);
  wireChoices(settings);
  const b1Alt = alternativeEmail(byId('b1-alt'), api, fail);
  const settingsAlt = alternativeEmail(settings.querySelector('.alt-email'), api, fail);
  const switcher = byId('d');
  const switchBox = codeBox(switcher.querySelector('[data-code]'), api, fail);
  // Before any code is sent: switching to an address another account signs
  // in with is refused only at the end, after both codes.
  const switchWarning = switcher.querySelector('[data-alt-warning]');
  const showSwitchWarning = () => {
    const onAlternative = alternativeSignsIn(profile);
    switchWarning.hidden = switcher.elements.signin.value !== 'alternative' || onAlternative;
  };
  switcher.addEventListener('change', showSwitchWarning);

  /** Pengaturan, from what Logto has now. */
  const showSettings = (current) => {
    profile = current;
    const { customData, primaryEmail } = current;
    const { campus, first, alternative } = emailsOf(customData, primaryEmail, isUniversityEmail);
    fillDetails(settings, 'set', { name: current.name, signInEmail: primaryEmail, customData });
    settingsAlt.fill(alternative, campus, primaryEmail);
    const choices = readChoices(customData);
    for (const key of ['phone', 'county']) setChoice(settings, key, choices[key]);
    showVerification(byId('pengaturan'), roles);

    // Switcher D: to the alternative email only once IT verified the account
    // (MEM-02); back to the campus email always. Without a campus email the
    // first address is the personal one that signs in now.
    const signIn = normalizeEmail(primaryEmail);
    const onAlternative = alternative !== null && signIn === alternative;
    switchBox.cancel();
    switcher.hidden = !(canSwitchSignIn(customData, primaryEmail, roles, isUniversityEmail) || (onAlternative && campus !== null));
    switcher.querySelector('[data-email="campus"]').textContent = first ?? '';
    switcher.querySelector('[data-email="alternative"]').textContent = alternative ?? '';
    switcher.querySelector('[data-email-kind]').textContent = campus !== null ? EMAIL_LABELS.campus : EMAIL_LABELS.other;
    showCampusNotes(switcher, campus);
    switcher.elements.signin.value = onAlternative ? 'alternative' : 'campus';
    showSwitchWarning();
    byId('reminder').hidden = !showGraduationReminder(customData, primaryEmail, isUniversityEmail);
    byId('b1').hidden = true;
    byId('pengaturan').hidden = false;
  };

  if (!needsScreen) {
    showSettings(profile);
  } else {
    // Pendataan form B1. On a later notice version: only what is new (MEM-01).
    byId('b1-name').textContent = profile.name || profile.username || 'Anggota PPI Irlandia';
    const { campus, alternative: shownAlternative } = emailsOf(profile.customData, profile.primaryEmail, isUniversityEmail);
    // "Status Anda": what the known month says (imported members), else
    // nothing ticked. A RadioNodeList: value '' ticks none.
    b1.elements.status.value = fillDetails(b1, 'b1', {
      name: profile.name, signInEmail: profile.primaryEmail, customData: profile.customData,
    }) ?? '';
    b1.querySelector('[data-status-choice]').addEventListener('change', () => {
      showStatusLabels(b1, b1.elements.status.value, campus);
      showError(byId('b1-error'), '');
    });
    const shownMonth = readStudy(profile.customData).display.expectedGraduation;
    b1Alt.fill(shownAlternative, campus, profile.primaryEmail);
    showVerification(byId('b1'), roles);
    // Of the details, a v1.5 to v1.13 reader sees only the programme name
    // (v1.14); a v1.2 to v1.4 reader also the programme length (v1.5), with
    // the note on changes.
    byId('b1-details').hidden = !(ask.details || ask.programme || ask.programmeName);
    for (const field of b1.querySelectorAll('[data-detail]')) field.hidden = !ask.details;
    b1.querySelector('[data-programme-name]').hidden = !ask.programmeName;
    b1.querySelector('[data-programme]').hidden = !ask.programme;
    b1.querySelector('[data-changes-note]').hidden = !ask.programme;
    byId('b1-alt').hidden = !ask.details;
    // Phone and county are never pre-filled (never imported); a phone
    // number given for the narrower purpose of an earlier version is asked
    // again.
    const before = readChoices(profile.customData);
    for (const choice of b1.querySelectorAll('[data-choice]')) {
      const key = choice.dataset.choice;
      choice.hidden = !ask.items.includes(key);
      const again = choice.querySelector('[data-again]');
      if (again) again.hidden = !before[key].given;
    }
    byId('b1-optional').hidden = ask.items.length === 0;
    b1.querySelector('.ack').hidden = !ask.acknowledge;
    byId('b1-later').addEventListener('click', signOutEverywhere);
    byId('b1').hidden = false;

    b1.addEventListener('submit', async (event) => {
      event.preventDefault();
      const error = byId('b1-error');
      let details = {};
      let alternative;
      if (ask.details) {
        details = readDetails(b1, { status: b1.elements.status.value, shownMonth });
        if (details.error) {
          showError(error, details.error, details.field);
          return;
        }
        try {
          alternative = b1Alt.value();
        } catch (altError) {
          showError(error, altError.message, b1.elements['alt-email']);
          return;
        }
      } else {
        // Only what is new, in the order of the form.
        const study = {};
        for (const [asked, read] of [[ask.programmeName, readProgrammeName], [ask.programme, readProgramme]]) {
          if (!asked) continue;
          const answer = read(b1);
          if (answer.error) {
            showError(error, answer.error, answer.field);
            return;
          }
          Object.assign(study, answer);
        }
        if (Object.keys(study).length > 0) details = { study };
      }
      const choices = {};
      for (const key of ask.items) {
        const choice = readChoice(b1, key);
        if (choice.error) {
          showError(error, choice.error, choice.field);
          return;
        }
        choices[key] = choice;
      }
      if (ask.acknowledge && !b1.elements.acknowledge.checked) {
        showError(error, ERRORS.acknowledge, b1.elements.acknowledge);
        return;
      }
      showError(error, '');
      const button = b1.querySelector('button[type="submit"]');
      setBusy(button, true);
      try {
        // Read again just before saving: Logto replaces customData whole.
        const fresh = await api.read();
        const customData = applyChanges(fresh.customData, {
          acknowledge: ask.acknowledge,
          choices,
          ...(ask.details ? {
            study: details.study,
            campusEmail: campusEmailOf(fresh.customData, fresh.primaryEmail, isUniversityEmail) ?? undefined,
            alternativeEmail: alternative,
          } : {}),
          ...(!ask.details && details.study ? { study: details.study } : {}),
        }, new Date().toISOString());
        const saved = await api.save({
          customData,
          ...(ask.details && details.name !== fresh.name ? { name: details.name } : {}),
        });
        const left = whatToAsk(saved.customData);
        if (left.acknowledge || left.programme || left.programmeName || left.items.length > 0) throw new Unavailable();
        if (page === SETTINGS_PATH) {
          rememberNotice(saved);
          showSettings(saved);
        } else {
          await goToDashboard(saved);
        }
      } catch (saveError) {
        if (saveError instanceof SessionEnded) {
          await fail(saveError);
        } else {
          setStatus('');
          showError(error, ERRORS.save);
        }
      } finally {
        setBusy(button, false);
      }
    });
  }

  // Settings: every B1 field. Giving, changing and withdrawing work the same
  // way (change, then Simpan). Withdrawing deletes the value in that save
  // (MEM-10).
  settings.addEventListener('submit', async (event) => {
    event.preventDefault();
    const error = byId('settings-error');
    const saved = byId('settings-saved');
    saved.hidden = true;
    const details = readDetails(settings);
    if (details.error) {
      showError(error, details.error, details.field);
      return;
    }
    let alternative;
    try {
      alternative = settingsAlt.value();
    } catch (altError) {
      showError(error, altError.message, settings.elements['alt-email']);
      return;
    }
    const choices = {};
    for (const key of ['phone', 'county']) {
      const choice = readChoice(settings, key);
      if (choice.error) {
        showError(error, choice.error, choice.field);
        return;
      }
      choices[key] = choice;
    }
    showError(error, '');
    const button = settings.querySelector('button[type="submit"]');
    setBusy(button, true);
    try {
      const fresh = await api.read();
      const customData = applyChanges(fresh.customData, {
        choices,
        study: details.study,
        campusEmail: campusEmailOf(fresh.customData, fresh.primaryEmail, isUniversityEmail) ?? undefined,
        alternativeEmail: alternative,
      }, new Date().toISOString());
      const result = await api.save({
        customData,
        ...(details.name !== fresh.name ? { name: details.name } : {}),
      });
      setStatus('');
      rememberNotice(result);
      showSettings(result);
      saved.hidden = false;
      saved.scrollIntoView({ block: 'nearest' });
    } catch (saveError) {
      if (saveError instanceof SessionEnded) {
        await fail(saveError);
      } else {
        setStatus('');
        showError(error, ERRORS.save);
      }
    } finally {
      setBusy(button, false);
    }
  });

  // Switcher D: a code to the current sign-in email (identity check), then
  // a code to the new one; Logto changes the sign-in email.
  switcher.addEventListener('submit', async (event) => {
    event.preventDefault();
    const error = byId('d-error');
    const done = byId('d-saved');
    done.hidden = true;
    showError(error, '');
    const { customData, primaryEmail } = profile;
    const { campus, first, alternative } = emailsOf(customData, primaryEmail, isUniversityEmail);
    const target = switcher.elements.signin.value === 'alternative' ? alternative : first;
    if (!target || target === normalizeEmail(primaryEmail)) {
      done.hidden = false;
      return;
    }
    if (target === alternative && !canSwitchSignIn(customData, primaryEmail, roles, isUniversityEmail)) {
      showError(error, ERRORS.altSignIn);
      return;
    }
    const button = switcher.querySelector('button[type="submit"]');
    setBusy(button, true);
    try {
      // Keep the campus email in the display copy before it stops being
      // the sign-in email (a self sign-up has none recorded yet).
      const fresh = await api.read();
      if (readStudy(fresh.customData).display.campusEmail === null && campus) {
        await api.save({
          customData: applyChanges(fresh.customData, { campusEmail: campus }, new Date().toISOString()),
        });
      }
      const identityId = await switchBox.ask(
        fresh.primaryEmail,
        `Untuk memastikan ini Anda, kode verifikasi dikirim ke ${fresh.primaryEmail}.`,
      );
      const newId = await switchBox.ask(target, `Sekarang kode verifikasi dikirim ke ${target}.`);
      try {
        await api.setSignInEmail(target, identityId, newId);
      } catch (refusal) {
        // 422: another account signs in with this address (Logto checks).
        throw refusal instanceof Refused && refusal.status === 422 ? new EmailInUse() : refusal;
      }
      let current = await api.read();
      if (campus === null) {
        // Two personal emails change places: the old sign-in email becomes
        // the alternative one. If this save fails, the switch still counts;
        // emailsOf() then shows no alternative email and the member can add
        // it again.
        const swapped = applyChanges(current.customData, { alternativeEmail: first }, new Date().toISOString());
        const newCampus = campusEmailOf(swapped, current.primaryEmail, isUniversityEmail) ?? undefined;
        try {
          current = await api.save({ customData: applyChanges(swapped, { campusEmail: newCampus }, new Date().toISOString()) });
        } catch (saveError) {
          if (saveError instanceof SessionEnded) throw saveError;
        }
      }
      showSettings(current);
      done.hidden = false;
    } catch (switchError) {
      if (switchError instanceof SessionEnded) {
        await fail(switchError);
      } else if (!(switchError instanceof Cancelled)) {
        setStatus('');
        showError(error, switchMessage(switchError));
      }
    } finally {
      setBusy(button, false);
    }
  });
}

main().catch(() => setStatus(MESSAGES.error));
