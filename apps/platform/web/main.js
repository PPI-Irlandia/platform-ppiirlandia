// The dashboard page. Signs the member in with PPI's SSO (Logto, Single page
// app with PKCE), gets an access token for the platform's API resource and
// asks the server which apps that token allows.
//
// Built into dist/app.js by "npm run build". Writes text with textContent
// only (never innerHTML), so app names cannot inject HTML.
//
// Storage in the member's browser (all set by the Logto SDK, except one):
//   localStorage  logto:<appId>:*        tokens (strictly necessary for sign-in)
//   sessionStorage logto:<appId>:*       sign-in state during the redirect
//   localStorage  ppi-platform:scopes    the app permissions asked for at
//                                        sign-in, to notice new apps

import LogtoClient from '@logto/browser';

const SCOPES_KEY = 'ppi-platform:scopes';
const byId = (id) => document.getElementById(id);

// The SSO and this service scale to zero, so the first visit after a quiet
// spell can take about 30 s while they start. Say so instead of an error:
// after SLOW_MS show WAKING_UP, and retry a "not ready" answer (502, 503,
// 504, or no answer) every RETRY_MS for up to GIVE_UP_MS.
const WAKING_UP = 'Waking up, one moment…';
const SLOW_MS = 2_000;
const RETRY_MS = 3_000;
const GIVE_UP_MS = 90_000;
const NOT_READY = new Set([502, 503, 504]);

function setStatus(message) {
  const status = byId('status');
  status.textContent = message;
  status.hidden = message === '';
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Shows WAKING_UP if `promise` takes longer than SLOW_MS. */
async function wakingUpWhile(promise) {
  const timer = setTimeout(() => setStatus(WAKING_UP), SLOW_MS);
  try {
    return await promise;
  } finally {
    clearTimeout(timer);
  }
}

/** GET /api/apps, retried while the services start. null = no answer. */
async function fetchApps(token) {
  const started = Date.now();
  for (;;) {
    let response = null;
    try {
      response = await fetch('/api/apps', {
        cache: 'no-store',
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      // network error or cold start cut off: try again below
    }
    if ((response && !NOT_READY.has(response.status))
      || Date.now() - started + RETRY_MS > GIVE_UP_MS) {
      return response;
    }
    setStatus(WAKING_UP);
    await sleep(RETRY_MS);
  }
}

function showSignedOut(message) {
  setStatus(message);
  byId('apps').hidden = true;
  byId('sign-out').hidden = true;
  byId('sign-in').hidden = false;
}

function renderApps(apps) {
  const list = byId('apps');
  list.replaceChildren();
  for (const app of apps) {
    const link = document.createElement('a');
    link.href = app.url;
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
    const item = document.createElement('li');
    item.append(link);
    list.append(item);
  }
  list.hidden = apps.length === 0;
  setStatus(apps.length === 0
    ? 'Your account has no apps yet. If you think this is wrong, ask the PPI IT team.'
    : '');
}

async function main() {
  const response = await fetch('/config.json', { cache: 'no-store' });
  if (!response.ok) {
    throw new Error('config');
  }
  const config = await response.json();
  const client = new LogtoClient({
    endpoint: config.endpoint,
    appId: config.appId,
    resources: [config.resource],
    scopes: config.scopes,
  });
  const home = `${window.location.origin}/`;
  const callback = `${window.location.origin}/callback`;
  const wanted = config.scopes.join(' ');

  const signIn = async () => {
    window.localStorage.setItem(SCOPES_KEY, wanted);
    await client.signIn(callback);
  };
  byId('sign-in').addEventListener('click', () => {
    signIn().catch(() => setStatus('Could not reach the sign-in service. Try again later.'));
  });
  byId('sign-out').addEventListener('click', () => {
    window.localStorage.removeItem(SCOPES_KEY);
    client.signOut(home).catch(() => window.location.assign(home));
  });

  if (window.location.pathname === '/callback') {
    try {
      await client.handleSignInCallback(window.location.href);
    } catch {
      // Remove the one-time code from the address bar and history.
      window.history.replaceState(null, '', '/');
      showSignedOut('Sign-in did not finish. Please try again.');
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
  if (window.localStorage.getItem(SCOPES_KEY) !== wanted) {
    await client.clearAllTokens();
    await signIn();
    return;
  }

  byId('sign-out').hidden = false;
  let token;
  try {
    // May refresh the token at the SSO, which can be starting up.
    token = await wakingUpWhile(client.getAccessToken(config.resource));
  } catch {
    await client.clearAllTokens();
    showSignedOut('Your session has ended. Please sign in again.');
    return;
  }

  const appsResponse = await wakingUpWhile(fetchApps(token));
  if (appsResponse?.status === 401) {
    await client.clearAllTokens();
    showSignedOut('Your session has ended. Please sign in again.');
    return;
  }
  if (!appsResponse?.ok) {
    setStatus('The sign-in service is not available right now. Try again later.');
    return;
  }
  const { apps } = await appsResponse.json();
  renderApps(apps);
}

main().catch(() => setStatus('Something went wrong. Reload the page to try again.'));
