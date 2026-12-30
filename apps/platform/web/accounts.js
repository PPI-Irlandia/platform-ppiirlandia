// Two accounts in one browser. The dashboard and the account pages are two
// Logto apps, each with its own saved sign-in, so one of them can still hold
// an account that was deleted or signed out while the other is signed in as
// somebody else. This module keeps the two on the same account:
//
//  - otherAccountSaved() and forgetApp...(): before one page sends the tab to
//    the other, a saved sign-in of another account is forgotten there. That
//    page then signs in again at Logto (without a form while the Logto
//    session is active). Data of two accounts is never mixed.
//  - markBack() and cameBackJustNow(): the loop guard. The account pages note
//    when they send this tab to the dashboard; if the dashboard would send it
//    back within LOOP_MS, it stops and shows a message with "Keluar".
//  - signOutOfBoth(): "Keluar" on both pages.
//
// How it fits the sign-in: docs/sign-in.md. Account IDs are only compared
// here, never written to a log or a message.

import {
  ACCOUNT_SCOPES_KEY, ACCOUNT_SIGNIN_KEY, NOTICE_KEY, PLATFORM_SCOPES_KEY, PLATFORM_SIGNIN_KEY, STATUS_KEY, forgetApp,
} from './notice.js';
import { GIVE_UP_MS, RETRY_MS, notReady } from './signin.js';

/** sessionStorage: when the account pages last sent this tab to the
 * dashboard (a time, no personal data). */
export const BACK_KEY = 'ppi-akun:back';
/** sessionStorage: "1" while "Keluar" on a slow account page loads the page
 * again to sign out (no personal data). */
export const SIGN_OUT_KEY = 'ppi-akun:signout';
/** Back at the dashboard within this time, and it wants to go to the account
 * pages again: a loop. */
export const LOOP_MS = 60_000;
/** The account pages show "Keluar" when loading takes this long. */
export const STUCK_MS = 10_000;

/** True when the app of `client` has a saved sign-in in this browser that is
 * not `accountId`'s (or cannot be read). Local only: no request. */
export async function otherAccountSaved(client, accountId) {
  if (!(await client.isAuthenticated())) return false;
  try {
    return (await client.getIdTokenClaims()).sub !== accountId;
  } catch {
    return true;
  }
}

function forgetTokens(win, appId) {
  for (const storage of [win.localStorage, win.sessionStorage]) forgetApp(storage, appId);
}

/** Forgets the dashboard's sign-in in this browser, nothing else. */
export function forgetPlatform(win, config) {
  forgetTokens(win, config.appId);
  win.localStorage.removeItem(PLATFORM_SCOPES_KEY);
  win.sessionStorage.removeItem(PLATFORM_SIGNIN_KEY);
}

/** Forgets the account pages' sign-in in this browser, nothing else. */
export function forgetAccountPages(win, config) {
  forgetTokens(win, config.accountAppId);
  win.localStorage.removeItem(ACCOUNT_SCOPES_KEY);
  win.sessionStorage.removeItem(ACCOUNT_SIGNIN_KEY);
}

/** The account pages send this tab to the dashboard now. False when the
 * browser cannot keep the note: the page must then not go on its own. */
export function markBack(win, now = Date.now()) {
  try {
    win.sessionStorage.setItem(BACK_KEY, String(now));
    return win.sessionStorage.getItem(BACK_KEY) === String(now);
  } catch {
    return false;
  }
}

/** True when the account pages sent this tab here less than LOOP_MS ago. */
export function cameBackJustNow(win, now = Date.now()) {
  try {
    const at = Number(win.sessionStorage.getItem(BACK_KEY) ?? NaN);
    return now >= at && now - at < LOOP_MS;
  } catch {
    return false;
  }
}

/** The dashboard works: no loop. */
export function clearBack(win) {
  win.sessionStorage.removeItem(BACK_KEY);
}

/** "Keluar" on an account page that is still loading: loads the page again,
 * which stops every request under way (none can save tokens or go to Logto
 * after this), and then signs out (takeSignOut). */
export function askSignOut(win) {
  try {
    win.sessionStorage.setItem(SIGN_OUT_KEY, '1');
  } catch {
    // storage blocked: no sign-in is kept here; only load again
  }
  win.location.reload();
}

/** True once after askSignOut(). */
export function takeSignOut(win) {
  try {
    const asked = win.sessionStorage.getItem(SIGN_OUT_KEY) === '1';
    win.sessionStorage.removeItem(SIGN_OUT_KEY);
    return asked;
  } catch {
    return false;
  }
}

/**
 * Signs out of the dashboard and the account pages: forgets both sign-ins
 * and every key of both apps in this browser, then ends the Logto session
 * (which signs out of every PPI app) and opens the dashboard. The theme and
 * the information bar choice stay: they belong to the device. `client` is
 * the page's own, for the app `appId`; the SDK deletes its tokens before it
 * asks Logto, so they are gone even if Logto cannot be reached. A Logto that
 * is still starting is asked again, as at the sign-in.
 */
export async function signOutOfBoth({
  client, appId, config, win,
  now = () => Date.now(), sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
}) {
  const home = `${win.location.origin}/`;
  forgetTokens(win, appId === config.appId ? config.accountAppId : config.appId);
  for (const key of [NOTICE_KEY, STATUS_KEY, PLATFORM_SCOPES_KEY, ACCOUNT_SCOPES_KEY]) win.localStorage.removeItem(key);
  for (const key of [PLATFORM_SIGNIN_KEY, ACCOUNT_SIGNIN_KEY, BACK_KEY, SIGN_OUT_KEY]) win.sessionStorage.removeItem(key);
  const started = now();
  for (;;) {
    try {
      await client.signOut(home);
      return;
    } catch (error) {
      if (!notReady(error) || now() - started + RETRY_MS >= GIVE_UP_MS) break;
      await sleep(RETRY_MS);
    }
  }
  win.location.assign(home);
}
