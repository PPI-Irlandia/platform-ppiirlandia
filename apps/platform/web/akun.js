// The account pages at /akun/ (consent screen, privacy notice part B1) and
// /akun/pengaturan (settings). Built into dist/akun.js by "npm run build".
//
// This is its own Logto app, "PPI Akun", separate from the dashboard app:
// only this app asks for the custom_data scope, so the dashboard's tokens
// carry roles only (guardrail MEM-06, privacy notice section 5). The page
// reads and saves the member's own customData straight at Logto's Account
// API with the member's own sign-in. This service never sees it and has no
// secret (apps/sso/docs/member-data.md).
//
// Storage in the member's browser:
//   localStorage   logto:<accountAppId>:*  tokens of this app (sign-in)
//   sessionStorage logto:<accountAppId>:*  sign-in state during the redirect
//   sessionStorage ppi-akun:after           page to open after the sign-in
//   localStorage   ppi-akun:notice          "<member ID>:<version>" once read
//   localStorage   ppi:infobar              "1" after "Mengerti"
// customData itself is only kept in memory while the page is open.

import LogtoClient from '@logto/browser';

import {
  MESSAGES, byId, fetchWhileWaking, loadConfig, setStatus, showInfoBar, wakingUpWhile,
} from './common.js';
import {
  COUNTIES, NOTICE_KEY, NOTICE_VERSION, PLATFORM_SCOPES_KEY, applyChanges, forgetApp,
  isCounty, normalizePhone, readChoices, whatToAsk,
} from './notice.js';

const B1_PATH = '/akun/';
const SETTINGS_PATH = '/akun/pengaturan';
const CALLBACK_PATH = '/akun/callback';
const AFTER_KEY = 'ppi-akun:after';
// Besides the SDK's own (openid, offline_access, profile). Logto's Account
// API needs profile and custom_data to change customData.
const ACCOUNT_SCOPES = ['custom_data'];

const ERRORS = {
  acknowledge: 'Centang kotak Pemberitahuan Privasi untuk melanjutkan.',
  phone: 'Tulis nomor HP dalam format internasional, misalnya +353 87 000 0000.',
  county: 'Pilih county Anda.',
  save: 'Data belum tersimpan. Coba lagi nanti.',
};

class SessionEnded extends Error {}
class Unavailable extends Error {}

/** Logto's Account API, with the member's own access token (opaque, no
 * API resource: that is the token the Account API accepts). */
function accountApi(endpoint, client) {
  async function call(method, body) {
    let token;
    try {
      token = await wakingUpWhile(client.getAccessToken());
    } catch {
      throw new SessionEnded();
    }
    const response = await wakingUpWhile(fetchWhileWaking(`${endpoint}/api/my-account`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    if (response?.status === 401) throw new SessionEnded();
    if (!response?.ok) throw new Unavailable();
    return response.json();
  }
  return {
    read: () => call('GET'),
    // PATCH replaces customData whole: always send the full object.
    saveCustomData: (customData) => call('PATCH', { customData }),
  };
}

function fillCounties(select) {
  const empty = document.createElement('option');
  empty.value = '';
  empty.textContent = 'Pilih county';
  const options = COUNTIES.map((county) => {
    const option = document.createElement('option');
    option.value = county;
    option.textContent = county;
    return option;
  });
  select.replaceChildren(empty, ...options);
}

/** Shows the phone / county field only while its box is ticked. */
function wireChoices(form) {
  for (const choice of form.querySelectorAll('[data-choice]')) {
    const box = choice.querySelector('input[type="checkbox"]');
    const extra = choice.querySelector('.extra');
    const select = choice.querySelector('select');
    if (select) fillCounties(select);
    box.addEventListener('change', () => { extra.hidden = !box.checked; });
  }
}

function setChoice(form, key, { given, value }) {
  form.elements[key].checked = given;
  form.elements[`${key}-value`].value = value ?? '';
  form.querySelector(`[data-choice="${key}"] .extra`).hidden = !given;
}

/** One optional item as the member set it: {given, value} or {error}. */
function readChoice(form, key) {
  if (!form.elements[key].checked) return { given: false };
  const field = form.elements[`${key}-value`];
  const value = key === 'phone' ? normalizePhone(field.value) : (isCounty(field.value) ? field.value : null);
  return value ? { given: true, value } : { error: ERRORS[key], field };
}

function showError(element, message, focus) {
  element.textContent = message;
  element.hidden = message === '';
  if (focus) focus.focus();
}

function rememberNotice(memberId) {
  try {
    window.localStorage.setItem(NOTICE_KEY, `${memberId}:${NOTICE_VERSION}`);
  } catch {
    // storage blocked: the dashboard sends the member here again, which
    // finds the notice read and goes straight back
  }
}

async function main() {
  showInfoBar();
  const config = await loadConfig();
  const client = new LogtoClient({
    endpoint: config.endpoint,
    appId: config.accountAppId,
    scopes: ACCOUNT_SCOPES,
  });
  const { origin, pathname } = window.location;

  if (pathname === CALLBACK_PATH) {
    try {
      await client.handleSignInCallback(window.location.href);
    } catch {
      // Remove the one-time code from the address bar and history.
      window.history.replaceState(null, '', B1_PATH);
      setStatus(MESSAGES.signInFailed);
      return;
    }
    const after = window.sessionStorage.getItem(AFTER_KEY);
    window.sessionStorage.removeItem(AFTER_KEY);
    window.location.replace(after === SETTINGS_PATH ? SETTINGS_PATH : B1_PATH);
    return;
  }

  const page = pathname === SETTINGS_PATH ? SETTINGS_PATH : B1_PATH;
  if (!(await client.isAuthenticated())) {
    // Usually no prompt: the member just signed in to the dashboard, and the
    // SSO session is still active.
    window.sessionStorage.setItem(AFTER_KEY, page);
    await client.signIn(`${origin}${CALLBACK_PATH}`);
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

  /** "Tidak sekarang" and sign-out: ends the SSO session and forgets both
   * apps' tokens in this browser. Membership is not affected (MEM-03). */
  const signOutEverywhere = () => {
    for (const storage of [window.localStorage, window.sessionStorage]) {
      forgetApp(storage, config.appId);
    }
    window.localStorage.removeItem(NOTICE_KEY);
    window.localStorage.removeItem(PLATFORM_SCOPES_KEY);
    client.signOut(`${origin}/`).catch(() => window.location.assign('/'));
  };

  let profile;
  try {
    profile = await api.read();
  } catch (error) {
    await fail(error);
    return;
  }

  const ask = whatToAsk(profile.customData);
  const needsScreen = ask.acknowledge || ask.items.length > 0;
  if (!needsScreen) rememberNotice(profile.id);
  if (!needsScreen && page === B1_PATH) {
    window.location.replace('/');
    return;
  }

  setStatus('');
  wireChoices(byId('b1-form'));
  wireChoices(byId('settings-form'));

  const showSettings = (customData) => {
    const form = byId('settings-form');
    const choices = readChoices(customData);
    for (const key of ['phone', 'county']) setChoice(form, key, choices[key]);
    byId('b1').hidden = true;
    byId('pengaturan').hidden = false;
  };

  if (!needsScreen) {
    showSettings(profile.customData);
  } else {
    // Consent screen B1. First sign-in: everything. A later notice version:
    // only what is new (MEM-01).
    byId('b1-first').hidden = !ask.firstTime;
    // From the ID token: the Account API returns only the fields turned on
    // in Logto's account center, and that is customData alone.
    let claims = {};
    try {
      claims = await client.getIdTokenClaims();
    } catch {
      // no name to show: the fallback below
    }
    byId('b1-name').textContent = claims.name || claims.username || 'Anggota PPI Irlandia';
    const form = byId('b1-form');
    for (const choice of form.querySelectorAll('[data-choice]')) {
      choice.hidden = !ask.items.includes(choice.dataset.choice);
    }
    byId('b1-optional').hidden = ask.items.length === 0;
    form.querySelector('.ack').hidden = !ask.acknowledge;
    byId('b1-later').addEventListener('click', signOutEverywhere);
    byId('b1').hidden = false;

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const error = byId('b1-error');
      if (ask.acknowledge && !form.elements.acknowledge.checked) {
        showError(error, ERRORS.acknowledge, form.elements.acknowledge);
        return;
      }
      const choices = {};
      for (const key of ask.items) {
        const choice = readChoice(form, key);
        if (choice.error) {
          showError(error, choice.error, choice.field);
          return;
        }
        choices[key] = choice;
      }
      showError(error, '');
      const button = form.querySelector('button[type="submit"]');
      button.disabled = true;
      try {
        // Read again just before saving: Logto replaces customData whole.
        const fresh = await api.read();
        const saved = await api.saveCustomData(applyChanges(
          fresh.customData,
          { acknowledge: ask.acknowledge, choices },
          new Date().toISOString(),
        ));
        const left = whatToAsk(saved.customData);
        if (left.acknowledge || left.items.length > 0) throw new Unavailable();
        rememberNotice(saved.id);
        if (page === SETTINGS_PATH) {
          showSettings(saved.customData);
        } else {
          window.location.replace('/');
        }
      } catch (saveError) {
        if (saveError instanceof SessionEnded) {
          await fail(saveError);
        } else {
          setStatus('');
          showError(error, ERRORS.save);
        }
      } finally {
        button.disabled = false;
      }
    });
  }

  // Settings: giving, changing and withdrawing work the same way (tick or
  // untick, then Simpan). Withdrawing deletes the value in that save (MEM-10).
  const settings = byId('settings-form');
  settings.addEventListener('submit', async (event) => {
    event.preventDefault();
    const error = byId('settings-error');
    const saved = byId('settings-saved');
    saved.hidden = true;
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
    button.disabled = true;
    try {
      const fresh = await api.read();
      const result = await api.saveCustomData(applyChanges(fresh.customData, { choices }, new Date().toISOString()));
      setStatus('');
      showSettings(result.customData);
      saved.hidden = false;
    } catch (saveError) {
      if (saveError instanceof SessionEnded) {
        await fail(saveError);
      } else {
        setStatus('');
        showError(error, ERRORS.save);
      }
    } finally {
      button.disabled = false;
    }
  });
}

main().catch(() => setStatus(MESSAGES.error));
