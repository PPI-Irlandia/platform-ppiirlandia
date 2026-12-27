// Sign-in for PPI's member apps: the platform dashboard and account pages,
// the QR app, the IT panel, the link shortener, the link pages and the PDF
// Tool. The same file is in apps/platform/web, apps/qr/web, apps/it/web,
// apps/shortlink/web, apps/tree/web, apps/pdf/web and apps/blast/web; each
// app's tests/unit/signin.test.js checks that the copies are identical, so
// change all seven together.
// How it works and why: apps/platform/docs/sign-in.md.
//
//  - No offline_access. The apps ask for openid, profile and their own
//    scopes only. Logto still gives a refresh token
//    (alwaysIssueRefreshToken, apps/sso/config/logto.yaml), but that token
//    belongs to the member's Logto session: signing out of any PPI app ends
//    it for every app.
//  - Not signed in: the page goes straight to Logto, without a button. With
//    an active Logto session, Logto sends the member back at once, to the
//    page they opened.
//  - When a page opens, and when its tab comes back into view, the page asks
//    Logto for a new access token. If Logto refuses (the session ended), the
//    local tokens are deleted and the member signs in again. If Logto cannot
//    be reached, nothing is deleted.
//  - A token without the app's permission: one more sign-in, with prompt
//    consent, before the page says the app is not available.
//  - The SSO scales to zero, so going to Logto (and finishing the sign-in on
//    the callback page) can wait about a minute while it starts. The page
//    hears onWait('slow') after WAIT_SLOW_MS and onWait('long') after
//    WAIT_LONG_MS, and "not ready" answers (502, 503, 504, or none) are
//    tried again every RETRY_MS for up to GIVE_UP_MS; then the error is
//    SignInUnavailable. The signs stay on screen when the SDK is done:
//    it only asks the browser to leave, and the old page shows until
//    Logto's page arrives.
//
// Browser storage (privacy notice v1.6, section 9: needed for sign-in):
//   sessionStorage <key>        {page, at, consentAt}: the page to open
//                               after the sign-in, and when this tab last
//                               went to Logto (so a sign-in that cannot
//                               finish never loops)
//   localStorage   <scopesKey>  the scopes asked for at sign-in
// Plus the Logto SDK's own keys ("logto:<app ID>:…").

/** No automatic sign-in, and no second consent sign-in, within this time
 * of the last one in the same tab. */
export const GUARD_MS = 60_000;
/** A tab coming back into view checks the session at most this often. */
export const CHECK_EVERY_MS = 60_000;
/** Sign-in still busy after this: the page says the service is starting. */
export const WAIT_SLOW_MS = 2_000;
/** And after this: it adds that it can take up to a minute. */
export const WAIT_LONG_MS = 10_000;
/** A "not ready" answer from Logto is tried again after this... */
export const RETRY_MS = 3_000;
/** ...until this much time has passed since the first try. */
export const GIVE_UP_MS = 90_000;
const NOT_READY = new Set([502, 503, 504]);

/** The scopes an app asks for: openid and profile (the ID token and the
 * member's name), then its own. Never offline_access. */
export function scopesFor(own) {
  return [...new Set(['openid', 'profile', ...own])];
}

/** Settings for `new LogtoClient()`: the SDK must not add offline_access. */
export function clientConfig({ endpoint, appId, resources, scopes }) {
  return {
    endpoint,
    appId,
    ...(resources ? { resources } : {}),
    scopes: scopesFor(scopes),
    includeReservedScopes: false,
  };
}

/**
 * True when Logto refused the tokens: the session ended (signed out, or
 * expired), or there is no refresh token. False for anything else, such as
 * no network, a cold start or an SSO error: then the member is not signed
 * out.
 */
export function sessionEnded(error) {
  if (!error || typeof error !== 'object') return false;
  if (error.name === 'LogtoClientError') return error.code === 'not_authenticated';
  if (error.name === 'LogtoRequestError') {
    const status = error.cause?.status;
    return status === 400 || status === 401;
  }
  if (error.name === 'LogtoError' && error.code === 'unexpected_response_error') {
    const code = error.data?.error;
    return code === 'invalid_grant' || code === 'invalid_token';
  }
  return false;
}

/**
 * True when Logto is not ready yet: no answer (fetch throws a TypeError, or
 * a request was cut off), or 502, 503 or 504 (Cloud Run while the SSO
 * starts). Worth trying again; any other error is final.
 */
export function notReady(error) {
  if (error instanceof TypeError) return true;
  if (!error || typeof error !== 'object') return false;
  if (error.name === 'AbortError' || error.name === 'TimeoutError') return true;
  return error.name === 'LogtoRequestError' && NOT_READY.has(error.cause?.status);
}

/** Thrown by start() and callback() when Logto was not ready for
 * GIVE_UP_MS: the page says the sign-in service is not available, with a
 * button to try again. */
export function signInUnavailable(error) {
  return error instanceof Error && error.name === 'SignInUnavailable';
}

function unavailableError(cause) {
  const error = new Error('Logto is not available', cause === undefined ? undefined : { cause });
  error.name = 'SignInUnavailable';
  return error;
}

/** The page to open after the sign-in: a path on this site, or `fallback`. */
export function safePage(page, { origin, fallback, callbackPath, allowed = () => true }) {
  if (typeof page !== 'string' || !page.startsWith('/') || page.startsWith('//') || page.includes('\\')) return fallback;
  let url;
  try {
    url = new URL(page, origin);
  } catch {
    return fallback;
  }
  if (url.origin !== origin || url.pathname === callbackPath || !allowed(url.pathname)) return fallback;
  return `${url.pathname}${url.search}`;
}

function readState(storage, key) {
  try {
    const value = JSON.parse(storage.getItem(key));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function writeState(storage, key, value) {
  try {
    if (Object.keys(value).length === 0) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(value));
  } catch {
    // storage blocked: the Logto SDK cannot sign in either, and says so
  }
}

/** The theme the page shows (set by /ui/theme.js on <html data-theme>), as
 * Logto's `theme` sign-in parameter, so the sign-in page matches the app.
 * Logto uses it only because dark mode is on (apps/sso/config/logto.yaml).
 * Anything other than "light" or "dark" is left out: Logto then follows the
 * device. The value only goes to our own Logto, in the sign-in address. */
export function themeParam(win) {
  try {
    const theme = win.document?.documentElement?.getAttribute('data-theme');
    return theme === 'light' || theme === 'dark' ? { theme } : {};
  } catch {
    return {};
  }
}

const recent = (time, now) => typeof time === 'number' && now >= time && now - time < GUARD_MS;

/**
 * One app's sign-in.
 *   client        the LogtoClient, made with clientConfig()
 *   key           its sessionStorage key, like "ppi-qr:signin"
 *   scopesKey     its localStorage key, like "ppi-qr:scopes"
 *   scopes        the app's own scopes (as given to clientConfig)
 *   callbackPath  like "/callback"
 *   extraParams   extra sign-in parameters (the IT panel's acr_values);
 *                 the page's theme is added as `theme` (themeParam)
 *   onWait        called with 'slow' (WAIT_SLOW_MS) and 'long'
 *                 (WAIT_LONG_MS) while going to Logto or finishing the
 *                 sign-in; not called again once that has failed
 *   timers        { set, clear }: setTimeout and clearTimeout (tests)
 */
export function createSignIn({
  client, key, scopesKey, scopes, callbackPath, extraParams, onWait,
  win = globalThis.window, now = () => Date.now(),
  timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (id) => clearTimeout(id) },
}) {
  const wanted = scopesFor(scopes).join(' ');
  const session = () => readState(win.sessionStorage, key);
  const update = (changes) => {
    const next = { ...session(), ...changes };
    for (const [k, v] of Object.entries(next)) if (v === undefined) delete next[k];
    writeState(win.sessionStorage, key, next);
  };
  let lastCheck = now();

  /** Starts the onWait signs; returns the function that stops them. Only
   * called when the sign-in failed: after success the browser is leaving,
   * and the signs must stay until it has. */
  function waitSigns() {
    if (typeof onWait !== 'function') return () => {};
    const ids = [
      timers.set(() => onWait('slow'), WAIT_SLOW_MS),
      timers.set(() => onWait('long'), WAIT_LONG_MS),
    ];
    return () => { for (const id of ids) timers.clear(id); };
  }

  /** `run()`, tried again while Logto is not ready, for up to GIVE_UP_MS
   * in all (a try that never answers counts too). */
  async function patiently(run) {
    const started = now();
    for (;;) {
      const left = GIVE_UP_MS - (now() - started);
      let error;
      try {
        return await within(Promise.resolve().then(run), left);
      } catch (caught) {
        error = caught;
      }
      if (!notReady(error)) throw error;
      if (now() - started + RETRY_MS >= GIVE_UP_MS) throw unavailableError(error);
      await new Promise((resolve) => { timers.set(resolve, RETRY_MS); });
    }
  }

  /** `promise`, or SignInUnavailable after `ms`. A late answer is still
   * used by the SDK (it then goes to Logto), never reported as an error. */
  function within(promise, ms) {
    promise.catch(() => {});
    let id;
    const late = new Promise((resolve, reject) => { id = timers.set(() => reject(unavailableError()), Math.max(ms, 0)); });
    return Promise.race([promise, late]).finally(() => timers.clear(id));
  }

  /** Back to this page from Logto with the Back button: the browser may
   * show the page as it was left (the waiting signs). Load it again. */
  let backWatched = false;
  function reloadWhenBack() {
    if (backWatched || typeof win.addEventListener !== 'function') return;
    backWatched = true;
    win.addEventListener('pageshow', (event) => {
      if (event.persisted) win.location.reload();
    });
  }

  /** Goes to Logto. `prompt`: Logto's prompt (the SDK's default is consent). */
  async function start({ prompt, consent = false } = {}) {
    const { pathname, search } = win.location;
    update({
      page: pathname === callbackPath ? undefined : `${pathname}${search}`,
      at: now(),
      ...(consent ? { consentAt: now() } : {}),
    });
    try {
      win.localStorage.setItem(scopesKey, wanted);
    } catch {
      // storage blocked: the next visit signs in again
    }
    const params = { ...extraParams, ...themeParam(win) };
    const stop = waitSigns();
    try {
      await patiently(() => client.signIn({
        redirectUri: `${win.location.origin}${callbackPath}`,
        ...(prompt ? { prompt } : {}),
        ...(Object.keys(params).length ? { extraParams: params } : {}),
      }));
    } catch (error) {
      stop();
      throw error;
    }
    reloadWhenBack();
  }

  /** Asks Logto for a new access token, so a session ended in another app
   * shows at once. { token } | { ended: true } (tokens deleted) |
   * { unavailable: true } (Logto not reached; nothing deleted). */
  async function check(resource) {
    lastCheck = now();
    try {
      await client.clearAccessToken();
      return { token: await client.getAccessToken(resource) };
    } catch (error) {
      if (!sessionEnded(error)) return { unavailable: true };
      await client.clearAllTokens();
      return { ended: true };
    }
  }

  return {
    wanted,
    start,

    /** Goes to Logto without asking, unless this tab already did so less
     * than GUARD_MS ago and did not get in. Then false: the page shows a
     * message and its sign-in button (start() on click). */
    async auto() {
      if (recent(session().at, now())) return false;
      await start();
      return true;
    },

    /** On the callback page: finishes the sign-in (throws if it failed;
     * SignInUnavailable when Logto was not ready for GIVE_UP_MS) and opens
     * the page the member came from (`allowed` pages only). The SDK keeps
     * its sign-in session until the tokens are saved, so a try that Logto
     * did not answer can be made again. */
    async callback({ fallback = '/', allowed } = {}) {
      const { page } = session();
      update({ page: undefined });
      const stop = waitSigns();
      try {
        await patiently(() => client.handleSignInCallback(win.location.href));
      } catch (error) {
        stop();
        throw error;
      }
      win.location.replace(safePage(page, { origin: win.location.origin, fallback, callbackPath, allowed }));
    },

    /** True when the member must sign in: no tokens, or tokens from a sign-in
     * that asked for other scopes (those are deleted). */
    async needsSignIn() {
      if (!(await client.isAuthenticated())) return true;
      let saved = null;
      try {
        saved = win.localStorage.getItem(scopesKey);
      } catch {
        // storage blocked: treated as not saved
      }
      if (saved === wanted) return false;
      await client.clearAllTokens();
      return true;
    },

    check,

    /** The token lacks the app's permission: signs in once more with prompt
     * consent, so Logto adds missing permissions to its grant. False when
     * this tab already tried less than GUARD_MS ago: the page then says the
     * app is not available. */
    async retry() {
      if (recent(session().consentAt, now())) return false;
      await start({ prompt: 'consent', consent: true });
      return true;
    },

    /** The page works: forget this tab's sign-in times. */
    done() {
      writeState(win.sessionStorage, key, {});
    },

    /** Sign-out: deletes this module's two keys (the SDK deletes its own). */
    forget() {
      writeState(win.sessionStorage, key, {});
      try {
        win.localStorage.removeItem(scopesKey);
      } catch {
        // storage blocked: nothing was kept
      }
    },

    /** When the tab comes back into view (at most every CHECK_EVERY_MS),
     * checks the session; calls onEnded() if it ended. */
    watch(resource, onEnded) {
      win.document.addEventListener('visibilitychange', () => {
        if (win.document.visibilityState !== 'visible' || now() - lastCheck < CHECK_EVERY_MS) return;
        check(resource).then((result) => {
          if (result.ended) onEnded();
        }, () => {});
      });
    },
  };
}
