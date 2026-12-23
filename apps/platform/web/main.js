// The dashboard page. Signs the member in with PPI's SSO (Logto, Single page
// app with PKCE), gets an access token for the platform's API resource and
// asks the server which apps that token allows.
//
// Before the apps, a member who has not read the current privacy notice is
// sent to the account pages (/akun/, web/akun.js), which run as their own
// Logto app. This app never asks for customData: its tokens carry roles only
// (guardrail MEM-06).
//
// A member with no apps sees message E1 (no role yet: the account waits for
// IT, MEM-14) or E2 (a role, but no apps for it), privacy notice v1.5 part E.
// After the apps (or the message) come 10 placeholder tiles (web/tiles.js).
// App tiles open in a new tab.
// The role names come fresh from the SSO's userinfo endpoint (scope "roles");
// the page reads nothing else from that answer.
//
// Built into dist/app.js by "npm run build". Writes text with textContent
// only (never innerHTML), so app names cannot inject HTML.
//
// Storage in the member's browser (all set by the Logto SDK, except three):
//   localStorage  logto:<appId>:*        tokens (strictly necessary for sign-in)
//   sessionStorage logto:<appId>:*       sign-in state during the redirect
//   localStorage  ppi-platform:scopes    the app permissions asked for at
//                                        sign-in, to notice new apps
//   localStorage  ppi-akun:notice        set by the account pages
//   localStorage  ppi-akun:scopes        set by the account pages
//   localStorage  ppi:infobar            "1" after "Mengerti"

import LogtoClient from '@logto/browser';

import {
  MESSAGES, byId, fetchWhileWaking, loadConfig, setStatus, showInfoBar, wakingUpWhile,
} from './common.js';
import { emptyMessage } from './empty.js';
import {
  ACCOUNT_SCOPES_KEY, NOTICE_KEY, NOTICE_VERSION, PLATFORM_SCOPES_KEY, forgetApp,
} from './notice.js';
import { placeholderKind, placeholderTiles } from './tiles.js';

function showSignedOut(message) {
  setStatus(message);
  byId('apps').hidden = true;
  byId('e1').hidden = true;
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
 */
function renderApps(apps, empty) {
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
  byId('e1').hidden = !(apps.length === 0 && empty === 'e1');
  byId('e2').hidden = !(apps.length === 0 && empty === 'e2');
  setStatus('');
}

async function main() {
  showInfoBar();
  const config = await loadConfig();
  const client = new LogtoClient({
    endpoint: config.endpoint,
    appId: config.appId,
    resources: [config.resource],
    // "roles": the member's role names, for messages E1 and E2.
    scopes: ['roles', ...config.scopes],
  });
  const home = `${window.location.origin}/`;
  const callback = `${window.location.origin}/callback`;
  const wanted = ['roles', ...config.scopes].join(' ');

  const signIn = async () => {
    window.localStorage.setItem(PLATFORM_SCOPES_KEY, wanted);
    await client.signIn(callback);
  };
  byId('sign-in').addEventListener('click', () => {
    signIn().catch(() => setStatus(MESSAGES.unreachable));
  });
  byId('sign-out').addEventListener('click', () => {
    // Also forget the account pages' sign-in in this browser.
    for (const storage of [window.localStorage, window.sessionStorage]) {
      forgetApp(storage, config.accountAppId);
    }
    for (const key of [NOTICE_KEY, PLATFORM_SCOPES_KEY, ACCOUNT_SCOPES_KEY]) {
      window.localStorage.removeItem(key);
    }
    client.signOut(home).catch(() => window.location.assign(home));
  });

  if (window.location.pathname === '/callback') {
    try {
      await client.handleSignInCallback(window.location.href);
    } catch {
      // Remove the one-time code from the address bar and history.
      window.history.replaceState(null, '', '/');
      showSignedOut(MESSAGES.signInFailed);
      return;
    }
    window.location.replace('/');
    return;
  }

  if (!(await client.isAuthenticated())) {
    showSignedOut('');
    return;
  }

  // A new app was added since this member signed in: Logto only issues the
  // permissions asked for at sign-in, so sign in again (usually no prompt,
  // because the SSO session is still active).
  if (window.localStorage.getItem(PLATFORM_SCOPES_KEY) !== wanted) {
    await client.clearAllTokens();
    await signIn();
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
    window.location.assign('/akun/');
    return;
  }

  byId('sign-out').hidden = false;
  byId('settings-link').hidden = false;
  let token;
  try {
    // May refresh the token at the SSO, which can be starting up.
    token = await wakingUpWhile(client.getAccessToken(config.resource));
  } catch {
    await client.clearAllTokens();
    showSignedOut(MESSAGES.sessionEnded);
    return;
  }

  const appsResponse = await wakingUpWhile(fetchWhileWaking('/api/apps', {
    headers: { Authorization: `Bearer ${token}` },
  }));
  if (appsResponse?.status === 401) {
    await client.clearAllTokens();
    showSignedOut(MESSAGES.sessionEnded);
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
  }
  renderApps(apps, empty);
}

main().catch(() => setStatus(MESSAGES.error));
