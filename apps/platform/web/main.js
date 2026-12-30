// The dashboard page. Signs the member in with PPI's SSO (Logto, Single page
// app with PKCE), gets an access token for the platform's API resource and
// asks the server which apps that token allows. Sign-in works as in every
// PPI app (web/signin.js, docs/sign-in.md): straight to Logto when not
// signed in, no offline_access, and a session check at Logto when the page
// opens or comes back into view.
//
// The session is checked at Logto first. Then a member who has not read the
// current privacy notice is sent to the account pages (/akun/, web/akun.js),
// which run as their own Logto app. If both pages hold different accounts,
// web/accounts.js keeps the tab from going back and forth. This app never
// asks for customData: its tokens carry roles only (guardrail MEM-06).
//
// A member with no apps sees message E1 (no role yet: the account waits for
// IT, MEM-14; alumni see their own version of it) or E2 (a role, but no apps
// for it), privacy notice v1.12 part E.
// After the apps come 3 "Coming soon" tiles in random colours; after
// message E1, 10 "Hidden" tiles (web/tiles.js).
// App tiles open in a new tab.
// The role names come fresh from the SSO's userinfo endpoint (scope "roles");
// the page reads nothing else from that answer.
//
// Built into dist/app.js by "npm run build". Writes text with textContent
// only (never innerHTML), so app names cannot inject HTML.
//
// Storage in the member's browser (all set by the Logto SDK, except seven):
//   localStorage  logto:<appId>:*        tokens (strictly necessary for sign-in)
//   sessionStorage logto:<appId>:*       sign-in state during the redirect
//   localStorage  ppi-platform:scopes    the scopes asked for at sign-in, to
//                                        notice new apps (web/signin.js)
//   sessionStorage ppi-platform:signin   page to open after the sign-in, and
//                                        when this tab last went to Logto
//   localStorage  ppi-akun:notice        set by the account pages
//   sessionStorage ppi-akun:back         set by the account pages: when they
//                                        last sent this tab here
//   localStorage  ppi-akun:status        set by the account pages: "student" or
//                                        "alumni" for the words of E1
//   localStorage  ppi-akun:scopes        set by the account pages
//   localStorage  ppi:infobar            "1" after "Mengerti"

import LogtoClient from '@logto/browser';

import { clientConfig, createSignIn, signInUnavailable } from './signin.js';

import {
  cameBackJustNow, clearBack, forgetAccountPages, otherAccountSaved, signOutOfBoth,
} from './accounts.js';
import {
  MESSAGES, byId, fetchWhileWaking, loadConfig, setStatus, showInfoBar, showUnavailable, showWaiting, wakingUpWhile,
} from './common.js';
import { emptyMessage, waitsAsAlumni } from './empty.js';
import { NOTICE_KEY, NOTICE_VERSION, PLATFORM_SCOPES_KEY, PLATFORM_SIGNIN_KEY, STATUS_KEY } from './notice.js';
import { placeholderKind, placeholderTiles } from './tiles.js';

function showSignedOut(message) {
  setStatus(message);
  byId('apps').hidden = true;
  byId('e1').hidden = true;
  byId('e1-alumni').hidden = true;
  byId('e2').hidden = true;
  byId('sign-out').hidden = true;
  byId('settings-link').hidden = true;
  byId('sign-in').hidden = false;
}

/** A real app: opens in a new tab, without telling it where the member came from. */
function appTile(app) {
  const link = document.createElement('a');
  link.href = app.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  const icon = document.createElement('img');
  icon.src = app.icon;
  icon.alt = '';
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = app.name;
  link.append(icon, name);
  if (app.description) {
    const description = document.createElement('span');
    description.className = 'description';
    description.textContent = app.description;
    link.append(description);
  }
  return link;
}

/** A placeholder (web/tiles.js): no link, cannot be focused or opened. */
function placeholderTile(tile) {
  const box = document.createElement('div');
  box.className = 'placeholder';
  box.setAttribute('aria-disabled', 'true');
  const icon = document.createElement('img');
  icon.src = tile.icon;
  icon.alt = '';
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = tile.name;
  const description = document.createElement('span');
  description.className = 'description';
  description.textContent = tile.description;
  box.append(icon, name, description);
  return box;
}

/**
 * `empty`: "e1" or "e2" when `apps` is empty (web/empty.js). Verified
 * members see their apps, then the "Coming soon" placeholders. A member
 * waiting for verification (E1) sees only the "Hidden" placeholders.
 * `alumni`: E1 for alumni (web/empty.js).
 */
function renderApps(apps, empty, alumni) {
  const list = byId('apps');
  const kind = placeholderKind(empty);
  const tiles = [
    ...(kind === 'hidden' ? [] : apps.map(appTile)),
    ...placeholderTiles(kind).map(placeholderTile),
  ];
  list.replaceChildren(...tiles.map((tile) => {
    const item = document.createElement('li');
    item.append(tile);
    return item;
  }));
  list.hidden = false;
  const waiting = apps.length === 0 && empty === 'e1';
  byId('e1').hidden = !waiting || alumni;
  byId('e1-alumni').hidden = !waiting || !alumni;
  byId('e2').hidden = !(apps.length === 0 && empty === 'e2');
  setStatus('');
}

/** To Logto at once ("Memuat…"). After a sign-in in this tab that did not
 * get in less than a minute ago: `message` and the sign-in button. */
async function goSignIn(signIn, message = '') {
  showSignedOut(MESSAGES.loading);
  byId('sign-in').hidden = true;
  try {
    if (await signIn.auto()) return;
    showSignedOut(message);
  } catch (error) {
    signInError(error);
  }
}

/** Logto still not ready after 90 s (SignInUnavailable): "tidak tersedia"
 * with "Coba lagi" instead of the sign-in button. Another error: as before. */
function signInError(error) {
  if (!signInUnavailable(error)) {
    showSignedOut(MESSAGES.unreachable);
    return;
  }
  showSignedOut('');
  byId('sign-in').hidden = true;
  showUnavailable();
}

async function main() {
  showInfoBar();
  const config = await loadConfig();
  // "roles": the member's role names, for messages E1 and E2.
  const scopes = ['roles', ...config.scopes];
  const client = new LogtoClient(clientConfig({
    endpoint: config.endpoint,
    appId: config.appId,
    resources: [config.resource],
    scopes,
  }));
  // The scopes key also notices a new app: Logto only issues the
  // permissions asked for at sign-in, so a new one means signing in again
  // (no prompt while the Logto session is active).
  const signIn = createSignIn({
    client, key: PLATFORM_SIGNIN_KEY, scopesKey: PLATFORM_SCOPES_KEY, scopes, callbackPath: '/callback',
    onWait: (stage) => {
      byId('sign-in').hidden = true;
      showWaiting(stage);
    },
  });
  // Read before anything else: a slow Logto must not hide a loop.
  const cameBack = cameBackJustNow(window);

  byId('sign-in').addEventListener('click', () => {
    signIn.start().catch(signInError);
  });
  byId('retry').addEventListener('click', () => {
    signIn.start().catch(signInError);
  });
  for (const id of ['sign-out', 'sign-out-both']) {
    byId(id).addEventListener('click', () => {
      wakingUpWhile(signOutOfBoth({ client, appId: config.appId, config, win: window }));
    });
  }

  if (window.location.pathname === '/callback') {
    try {
      await signIn.callback();
    } catch (error) {
      // Remove the one-time code from the address bar and history.
      window.history.replaceState(null, '', '/');
      if (signInUnavailable(error)) signInError(error);
      else showSignedOut(MESSAGES.signInFailed);
    }
    return;
  }

  if (await signIn.needsSignIn()) {
    await goSignIn(signIn);
    return;
  }

  // A new token from Logto, not the one kept here: signed out in another
  // PPI app means signed out here. Before anything is decided from the saved
  // ID token: it can be of an account that was deleted or signed out. The SSO
  // can be starting up.
  const checked = await wakingUpWhile(signIn.check(config.resource));
  if (checked.ended) {
    await goSignIn(signIn, MESSAGES.sessionEnded);
    return;
  }
  if (checked.unavailable) {
    setStatus(MESSAGES.unavailable);
    return;
  }

  // Privacy notice first (B1). The account pages check Logto's data and
  // come back here at once if the member has already read this version.
  let memberId = null;
  try {
    memberId = (await client.getIdTokenClaims()).sub;
  } catch {
    // no ID token: treated like a notice not yet read
  }
  if (window.localStorage.getItem(NOTICE_KEY) !== `${memberId}:${NOTICE_VERSION}`) {
    // They did so less than a minute ago, and the notice is still not this
    // member's: the two pages hold different accounts. Stop here.
    if (cameBack) {
      setStatus(MESSAGES.otherAccount);
      byId('sign-out-both').hidden = false;
      return;
    }
    // The account pages must open as this member, not as another account
    // still saved there.
    const accountPages = new LogtoClient(clientConfig({
      endpoint: config.endpoint, appId: config.accountAppId, scopes: [],
    }));
    if (await otherAccountSaved(accountPages, memberId)) forgetAccountPages(window, config);
    window.location.assign('/akun/');
    return;
  }
  clearBack(window);
  byId('sign-out').hidden = false;
  byId('settings-link').hidden = false;

  const appsResponse = await wakingUpWhile(fetchWhileWaking('/api/apps', {
    headers: { Authorization: `Bearer ${checked.token}` },
  }));
  if (appsResponse?.status === 401) {
    await client.clearAllTokens();
    await goSignIn(signIn, MESSAGES.sessionEnded);
    return;
  }
  if (!appsResponse?.ok) {
    setStatus(MESSAGES.unavailable);
    return;
  }
  const { apps } = await appsResponse.json();
  let empty = null;
  if (apps.length === 0) {
    try {
      empty = emptyMessage((await wakingUpWhile(client.fetchUserInfo())).roles);
    } catch {
      // no answer from the SSO: shown as unavailable below
    }
    if (!empty) {
      setStatus(MESSAGES.unavailable);
      return;
    }
    // A role but no apps: the token may lack permissions Logto left out of
    // its grant. Sign in once more (prompt consent) before E2.
    if (empty === 'e2' && await signIn.retry().catch(() => false)) return;
  }
  signIn.done();
  renderApps(apps, empty, waitsAsAlumni(window.localStorage.getItem(STATUS_KEY), memberId));
  signIn.watch(config.resource, () => { goSignIn(signIn, MESSAGES.sessionEnded); });
}

main().catch(() => setStatus(MESSAGES.error));
