// web/signin.js with a fake Logto client, storage and window (no network).
// The same test file is in apps/platform, apps/qr, apps/it, apps/shortlink,
// apps/tree, apps/pdf, apps/blast, apps/artikel and apps/jastip, like the
// module itself; the first test checks that all copies are identical.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import {
  CHECK_EVERY_MS, GIVE_UP_MS, GUARD_MS, RETRY_MS, WAIT_LONG_MS, WAIT_SLOW_MS,
  clientConfig, createSignIn, notReady, safePage, scopesFor, sessionEnded, signInUnavailable, themeParam,
} from '../../web/signin.js';

const repo = new URL('../../../../', import.meta.url);
const APPS = ['platform', 'qr', 'it', 'shortlink', 'tree', 'pdf', 'blast', 'artikel', 'jastip'];

test('the module and this test are identical in the platform, QR, IT, shortlink, tree, PDF, Blast Mail, Tulis Artikel and Jastip Market apps', () => {
  for (const file of ['web/signin.js', 'tests/unit/signin.test.js']) {
    const copies = APPS.map((app) => readFileSync(new URL(`apps/${app}/${file}`, repo), 'utf8'));
    for (const [i, copy] of copies.entries()) assert.equal(copy, copies[0], `apps/${APPS[i]}/${file} differs from apps/platform/${file}`);
  }
});

test('the apps never ask for offline_access', () => {
  assert.deepEqual(scopesFor(['app:qr']), ['openid', 'profile', 'app:qr']);
  assert.deepEqual(scopesFor(['profile', 'roles']), ['openid', 'profile', 'roles']);
  const config = clientConfig({ endpoint: 'https://sso.example.test', appId: 'a1', resources: ['https://r.example.test'], scopes: ['app:qr'] });
  assert.deepEqual(config, {
    endpoint: 'https://sso.example.test',
    appId: 'a1',
    resources: ['https://r.example.test'],
    scopes: ['openid', 'profile', 'app:qr'],
    includeReservedScopes: false,
  });
  assert.equal('resources' in clientConfig({ endpoint: 'e', appId: 'a', scopes: [] }), false);
  for (const app of APPS) {
    const sources = ['web/main.js', 'web/akun.js']
      .map((f) => { try { return readFileSync(new URL(`apps/${app}/${f}`, repo), 'utf8'); } catch { return ''; } })
      .join('\n');
    assert.ok(!/offline_access['"]/.test(sources), `${app}: asks for offline_access`);
    assert.ok(!/new LogtoClient\(\{/.test(sources), `${app}: every client is made with clientConfig()`);
  }
});

/** Errors shaped like the Logto SDK's (@logto/js, @logto/client). */
function logtoError(name, code, extra = {}) {
  const error = new Error(code);
  error.name = name;
  error.code = code;
  Object.assign(error, extra);
  return error;
}

describe('sessionEnded', () => {
  test('ended: no refresh token, or Logto refuses it', () => {
    assert.equal(sessionEnded(logtoError('LogtoClientError', 'not_authenticated')), true);
    assert.equal(sessionEnded(logtoError('LogtoRequestError', 'oidc.invalid_grant', { cause: { status: 400 } })), true);
    assert.equal(sessionEnded(logtoError('LogtoRequestError', 'http_error_401', { cause: { status: 401 } })), true);
    assert.equal(sessionEnded(logtoError('LogtoError', 'unexpected_response_error', { data: { error: 'invalid_grant' } })), true);
  });
  test('not ended: no network, cold start, rate limit, SSO error', () => {
    assert.equal(sessionEnded(new TypeError('Failed to fetch')), false);
    assert.equal(sessionEnded(logtoError('LogtoRequestError', 'http_error_503', { cause: { status: 503 } })), false);
    assert.equal(sessionEnded(logtoError('LogtoRequestError', 'rate_limited', { cause: { status: 429 } })), false);
    assert.equal(sessionEnded(logtoError('LogtoRequestError', 'oidc.server_error', { cause: { status: 500 } })), false);
    assert.equal(sessionEnded(logtoError('LogtoError', 'unexpected_response_error', { data: { error: 'server_error' } })), false);
    assert.equal(sessionEnded(logtoError('LogtoClientError', 'fetch_user_info_failed')), false);
    assert.equal(sessionEnded(null), false);
    assert.equal(sessionEnded('invalid_grant'), false);
  });
});

describe('safePage', () => {
  const opts = { origin: 'https://qr.example.test', fallback: '/', callbackPath: '/callback' };
  test('keeps a path on this site, with its query', () => {
    assert.equal(safePage('/akun/pengaturan', opts), '/akun/pengaturan');
    assert.equal(safePage('/?x=1', opts), '/?x=1');
  });
  test('refuses other sites, odd paths and the callback', () => {
    for (const page of ['//evil.example.test/', '/\\evil.example.test', 'https://evil.example.test/', 'javascript:alert(1)', '', null, 5, '/callback', '/callback?code=x']) {
      assert.equal(safePage(page, opts), '/', String(page));
    }
  });
  test('only allowed pages', () => {
    const allowed = (p) => p === '/akun/' || p === '/akun/pengaturan';
    assert.equal(safePage('/akun/pengaturan', { ...opts, fallback: '/akun/', allowed }), '/akun/pengaturan');
    assert.equal(safePage('/other', { ...opts, fallback: '/akun/', allowed }), '/akun/');
  });
});

class FakeStorage {
  constructor() { this.map = new Map(); }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
}

function setUp({ path = '/', search = '', authenticated = true, saved, getAccessToken } = {}) {
  const calls = [];
  const listeners = [];
  const win = {
    location: {
      origin: 'https://app.example.test',
      pathname: path,
      search,
      href: `https://app.example.test${path}${search}`,
      replace: (to) => calls.push(['replace', to]),
    },
    localStorage: new FakeStorage(),
    sessionStorage: new FakeStorage(),
    document: {
      visibilityState: 'visible',
      addEventListener: (type, fn) => listeners.push([type, fn]),
    },
  };
  if (saved !== undefined) win.localStorage.setItem('app:scopes', saved);
  const client = {
    tokens: authenticated,
    async isAuthenticated() { return this.tokens; },
    async signIn(options) { calls.push(['signIn', options]); },
    async handleSignInCallback(url) { calls.push(['callback', url]); },
    async clearAccessToken() { calls.push(['clearAccessToken']); },
    async clearAllTokens() { calls.push(['clearAllTokens']); this.tokens = false; },
    getAccessToken: getAccessToken ?? (async (resource) => `token for ${resource}`),
  };
  let time = 1_000_000;
  const clock = { now: () => time, tick: (ms) => { time += ms; } };
  const signIn = createSignIn({
    client, key: 'app:signin', scopesKey: 'app:scopes', scopes: ['app:x'], callbackPath: '/callback', win, now: clock.now,
  });
  const state = () => JSON.parse(win.sessionStorage.getItem('app:signin'));
  const visible = () => { for (const [type, fn] of listeners) if (type === 'visibilitychange') fn(); };
  return { signIn, client, win, calls, clock, state, visible };
}

describe('createSignIn', () => {
  test('auto() goes to Logto and keeps the page and the scopes', async () => {
    const { signIn, calls, state, win } = setUp({ path: '/akun/pengaturan', search: '?a=1' });
    assert.equal(await signIn.auto(), true);
    assert.deepEqual(calls, [['signIn', { redirectUri: 'https://app.example.test/callback' }]]);
    assert.deepEqual(state(), { page: '/akun/pengaturan?a=1', at: 1_000_000 });
    assert.equal(win.localStorage.getItem('app:scopes'), 'openid profile app:x');
  });

  test('auto() does not go again within GUARD_MS (no loop), but does after it', async () => {
    const { signIn, calls, clock } = setUp();
    await signIn.auto();
    clock.tick(GUARD_MS - 1);
    assert.equal(await signIn.auto(), false);
    assert.equal(calls.length, 1);
    clock.tick(1);
    assert.equal(await signIn.auto(), true);
    assert.equal(calls.length, 2);
  });

  test('a clock that went back counts as no recent sign-in', async () => {
    const { signIn, clock } = setUp();
    await signIn.auto();
    clock.tick(-5_000);
    assert.equal(await signIn.auto(), true);
  });

  test('a button (start) always goes, with the extra parameters', async () => {
    const calls = [];
    const win = {
      location: { origin: 'https://it.example.test', pathname: '/', search: '' },
      localStorage: new FakeStorage(),
      sessionStorage: new FakeStorage(),
    };
    const signIn = createSignIn({
      client: { signIn: async (o) => calls.push(o) },
      key: 'k', scopesKey: 's', scopes: ['it:panel'], callbackPath: '/callback', win,
      extraParams: { acr_values: 'urn:logto:acr:mfa' },
    });
    await signIn.auto();
    await signIn.start({ prompt: ['login', 'consent'] });
    assert.deepEqual(calls[1], {
      redirectUri: 'https://it.example.test/callback',
      prompt: ['login', 'consent'],
      extraParams: { acr_values: 'urn:logto:acr:mfa' },
    });
  });

  test('the theme on <html data-theme> goes to Logto as `theme`, next to the extra parameters', async () => {
    const calls = [];
    let theme = 'dark';
    const win = {
      location: { origin: 'https://it.example.test', pathname: '/', search: '' },
      localStorage: new FakeStorage(),
      sessionStorage: new FakeStorage(),
      document: { documentElement: { getAttribute: (name) => (name === 'data-theme' ? theme : null) } },
    };
    const make = (extraParams) => createSignIn({
      client: { signIn: async (o) => calls.push(o) },
      key: 'k', scopesKey: 's', scopes: ['it:panel'], callbackPath: '/callback', win, extraParams,
    });
    await make({ acr_values: 'urn:logto:acr:mfa' }).start();
    assert.deepEqual(calls.at(-1).extraParams, { acr_values: 'urn:logto:acr:mfa', theme: 'dark' });
    theme = 'light';
    await make().start();
    assert.deepEqual(calls.at(-1), { redirectUri: 'https://it.example.test/callback', extraParams: { theme: 'light' } });
    theme = 'blue';
    await make().start();
    assert.deepEqual(calls.at(-1), { redirectUri: 'https://it.example.test/callback' }, 'an unknown theme is left out');
  });

  test('themeParam() reads only "light" or "dark", and never throws', () => {
    const page = (value) => ({ document: { documentElement: { getAttribute: () => value } } });
    assert.deepEqual(themeParam(page('dark')), { theme: 'dark' });
    assert.deepEqual(themeParam(page('light')), { theme: 'light' });
    for (const value of [null, '', 'Dark', 'dark ', 'system', '<x>']) assert.deepEqual(themeParam(page(value)), {});
    assert.deepEqual(themeParam({}), {});
    assert.deepEqual(themeParam({ document: { documentElement: { getAttribute() { throw new Error('x'); } } } }), {});
  });

  test('callback() opens the page the member came from, then forgets it', async () => {
    const { signIn, calls, win, state } = setUp();
    await signIn.auto();
    win.location.pathname = '/callback';
    win.location.href = 'https://app.example.test/callback?code=c&state=s';
    win.sessionStorage.setItem('app:signin', JSON.stringify({ ...state(), page: '/x?y=1' }));
    await signIn.callback();
    assert.deepEqual(calls.slice(1), [['callback', 'https://app.example.test/callback?code=c&state=s'], ['replace', '/x?y=1']]);
    assert.equal(state().page, undefined);
    assert.equal(typeof state().at, 'number', 'the loop guard stays until the page works');
  });

  test('callback() refuses a page on another site', async () => {
    const { signIn, calls, win } = setUp({ path: '/callback' });
    win.sessionStorage.setItem('app:signin', JSON.stringify({ page: '//evil.example.test/' }));
    await signIn.callback({ fallback: '/home' });
    assert.deepEqual(calls.at(-1), ['replace', '/home']);
  });

  test('callback() throws when the sign-in failed, and opens nothing', async () => {
    const { signIn, client, calls } = setUp({ path: '/callback' });
    client.handleSignInCallback = async () => { throw new Error('state mismatch'); };
    await assert.rejects(signIn.callback());
    assert.equal(calls.some(([c]) => c === 'replace'), false);
  });

  test('needsSignIn(): no tokens, or tokens for other scopes (deleted)', async () => {
    assert.equal(await setUp({ authenticated: false }).signIn.needsSignIn(), true);
    assert.equal(await setUp({ saved: 'openid profile app:x' }).signIn.needsSignIn(), false);
    // Signed in before this change: the SDK's offline_access token.
    const old = setUp({ saved: 'app:x' });
    assert.equal(await old.signIn.needsSignIn(), true);
    assert.deepEqual(old.calls, [['clearAllTokens']]);
    const none = setUp();
    assert.equal(await none.signIn.needsSignIn(), true);
  });

  test('check() asks Logto for a new token, not the one kept in the browser', async () => {
    const { signIn, calls } = setUp();
    assert.deepEqual(await signIn.check('https://r.example.test'), { token: 'token for https://r.example.test' });
    assert.deepEqual(calls, [['clearAccessToken']]);
  });

  test('check(): a refused refresh token deletes the tokens', async () => {
    const { signIn, calls } = setUp({
      getAccessToken: async () => { throw logtoError('LogtoRequestError', 'oidc.invalid_grant', { cause: { status: 400 } }); },
    });
    assert.deepEqual(await signIn.check('r'), { ended: true });
    assert.deepEqual(calls, [['clearAccessToken'], ['clearAllTokens']]);
  });

  test('check(): no network keeps the tokens', async () => {
    const { signIn, calls } = setUp({ getAccessToken: async () => { throw new TypeError('Failed to fetch'); } });
    assert.deepEqual(await signIn.check('r'), { unavailable: true });
    assert.deepEqual(calls, [['clearAccessToken']]);
  });

  test('retry() signs in once with prompt consent; done() resets both guards', async () => {
    const { signIn, calls, clock, state, win } = setUp();
    assert.equal(await signIn.retry(), true);
    assert.deepEqual(calls.at(-1), ['signIn', { redirectUri: 'https://app.example.test/callback', prompt: 'consent' }]);
    assert.equal(state().consentAt, 1_000_000);
    clock.tick(GUARD_MS - 1);
    assert.equal(await signIn.retry(), false, 'second time: the page says the app is not available');
    signIn.done();
    assert.equal(win.sessionStorage.getItem('app:signin'), null);
    assert.equal(await signIn.retry(), true);
  });

  test('forget() deletes both keys', async () => {
    const { signIn, win } = setUp();
    await signIn.auto();
    signIn.forget();
    assert.equal(win.sessionStorage.getItem('app:signin'), null);
    assert.equal(win.localStorage.getItem('app:scopes'), null);
  });

  test('watch(): a tab back in view checks at most every CHECK_EVERY_MS', async () => {
    let ended = 0;
    let refuse = false;
    const { signIn, calls, clock, visible, win } = setUp({
      getAccessToken: async () => {
        if (refuse) throw logtoError('LogtoClientError', 'not_authenticated');
        return 't';
      },
    });
    signIn.watch('r', () => { ended += 1; });
    visible();
    assert.equal(calls.length, 0, 'just opened: no second check');
    clock.tick(CHECK_EVERY_MS);
    win.document.visibilityState = 'hidden';
    visible();
    assert.equal(calls.length, 0, 'hidden: no check');
    win.document.visibilityState = 'visible';
    refuse = true;
    visible();
    await new Promise((resolve) => { setImmediate(resolve); });
    assert.deepEqual(calls, [['clearAccessToken'], ['clearAllTokens']]);
    assert.equal(ended, 1);
  });

  test('blocked storage does not throw', async () => {
    const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
    const { signIn, win } = setUp();
    win.sessionStorage = blocked;
    win.localStorage = blocked;
    assert.equal(await signIn.auto(), true);
    assert.equal(await signIn.needsSignIn(), true);
    signIn.done();
    signIn.forget();
  });
});

/** A fake clock with its own timers: advance(ms) runs every timer that is
 * due, in order, and lets the promises settle in between. */
function fakeTime() {
  let time = 0;
  let next = 1;
  const pending = new Map();
  const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };
  return {
    now: () => time,
    timers: {
      set: (fn, ms) => { const id = next; next += 1; pending.set(id, { at: time + ms, fn }); return id; },
      clear: (id) => { pending.delete(id); },
    },
    async advance(ms) {
      const end = time + ms;
      await settle();
      for (;;) {
        const due = [...pending.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        pending.delete(due[0]);
        time = due[1].at;
        due[1].fn();
        await settle();
      }
      time = end;
      await settle();
    },
  };
}

/** createSignIn() with a fake Logto whose sign-in (discovery) answers as
 * `answer(n)` says for try n: { ms, error } (error: thrown after ms) or
 * { never: true }. */
function slowSetUp(answer, { path = '/' } = {}) {
  const clock = fakeTime();
  const waits = [];
  const tries = [];
  const events = [];
  const answerAfter = (n) => {
    const a = answer(n);
    tries.push(clock.now());
    if (a.never) return new Promise(() => {});
    return new Promise((resolve, reject) => {
      clock.timers.set(() => (a.error ? reject(a.error) : resolve()), a.ms ?? 0);
    });
  };
  const win = {
    location: {
      origin: 'https://app.example.test',
      pathname: path,
      search: '',
      href: `https://app.example.test${path}?code=c&state=s`,
      replace: (to) => events.push(['replace', to]),
      reload: () => events.push(['reload']),
    },
    localStorage: new FakeStorage(),
    sessionStorage: new FakeStorage(),
    listeners: [],
    addEventListener(type, fn) { this.listeners.push([type, fn]); },
  };
  const client = {
    async signIn() { await answerAfter(tries.length); },
    async handleSignInCallback() { await answerAfter(tries.length); },
  };
  const signIn = createSignIn({
    client, key: 'app:signin', scopesKey: 'app:scopes', scopes: ['app:x'], callbackPath: '/callback',
    win, now: clock.now, timers: clock.timers, onWait: (stage) => waits.push([stage, clock.now()]),
  });
  return { signIn, clock, waits, tries, events, win };
}

/** A promise's outcome so far, without waiting for it. */
function watch(promise) {
  const seen = { state: 'pending' };
  promise.then((value) => { seen.state = 'done'; seen.value = value; }, (error) => { seen.state = 'failed'; seen.error = error; });
  return seen;
}

const http = (status) => logtoError('LogtoRequestError', `http_error_${status}`, { cause: { status } });

describe('a sleeping sign-in service (cold start)', () => {
  test('timings: signs at 2 s and 10 s, a retry every 3 s, give up at 90 s', () => {
    assert.equal(WAIT_SLOW_MS, 2_000);
    assert.equal(WAIT_LONG_MS, 10_000);
    assert.equal(RETRY_MS, 3_000);
    assert.equal(GIVE_UP_MS, 90_000);
  });

  test('notReady(): no answer, 502, 503 and 504 only', () => {
    assert.equal(notReady(new TypeError('Failed to fetch')), true);
    for (const name of ['AbortError', 'TimeoutError']) assert.equal(notReady(logtoError(name, 'x')), true);
    for (const status of [502, 503, 504]) assert.equal(notReady(http(status)), true);
    for (const status of [400, 401, 404, 429, 500]) assert.equal(notReady(http(status)), false, String(status));
    assert.equal(notReady(logtoError('LogtoError', 'unexpected_response_error', { data: { error: 'server_error' } })), false);
    assert.equal(notReady(new Error('state mismatch')), false);
    assert.equal(notReady(null), false);
    assert.equal(notReady('503'), false);
  });

  test('a quick sign-in shows no sign', async () => {
    const { signIn, clock, waits } = slowSetUp(() => ({ ms: 500 }));
    const started = watch(signIn.start());
    await clock.advance(1_000);
    assert.equal(started.state, 'done');
    assert.deepEqual(waits, []);
  });

  test('Logto takes 5 s: the "starting" sign at 2 s, and it stays while the browser leaves', async () => {
    const { signIn, clock, waits, tries } = slowSetUp(() => ({ ms: 5_000 }));
    const started = watch(signIn.auto());
    await clock.advance(4_999);
    assert.equal(started.state, 'pending');
    assert.deepEqual(waits, [['slow', 2_000]]);
    await clock.advance(1);
    assert.equal(started.state, 'done');
    // The SDK is done but the old page is still on screen until Logto's
    // page arrives: the signs go on.
    await clock.advance(10_000);
    assert.deepEqual(waits, [['slow', 2_000], ['long', 10_000]]);
    assert.equal(tries.length, 1);
  });

  test('Logto takes 15 s: both signs, then the browser leaves', async () => {
    const { signIn, clock, waits } = slowSetUp(() => ({ ms: 15_000 }));
    const started = watch(signIn.start());
    await clock.advance(14_000);
    assert.deepEqual(waits, [['slow', 2_000], ['long', 10_000]]);
    assert.equal(started.state, 'pending');
    await clock.advance(1_000);
    assert.equal(started.state, 'done');
  });

  test('no answer, then 503, then Logto works: tried again every 3 s', async () => {
    const answers = [{ ms: 1_000, error: new TypeError('Failed to fetch') }, { ms: 1_000, error: http(503) }, { ms: 1_000 }];
    const { signIn, clock, waits, tries } = slowSetUp((n) => answers[n]);
    const started = watch(signIn.start());
    await clock.advance(20_000);
    assert.equal(started.state, 'done');
    assert.deepEqual(tries, [0, 4_000, 8_000]);
    assert.deepEqual(waits.map(([stage]) => stage), ['slow', 'long']);
  });

  test('never ready: SignInUnavailable after 90 s, and the signs stop', async () => {
    const { signIn, clock, tries } = slowSetUp(() => ({ ms: 0, error: http(502) }));
    const started = watch(signIn.start());
    await clock.advance(GIVE_UP_MS - RETRY_MS - 1);
    assert.equal(started.state, 'pending');
    await clock.advance(RETRY_MS + 1);
    assert.equal(started.state, 'failed');
    assert.equal(signInUnavailable(started.error), true);
    assert.equal(started.error.cause.cause.status, 502);
    assert.ok(tries.length >= 29 && tries.length <= 31, `${tries.length} tries`);
    assert.ok(tries.at(-1) < GIVE_UP_MS);
  });

  test('no answer at all (a request that hangs): SignInUnavailable at 90 s', async () => {
    const { signIn, clock, waits } = slowSetUp(() => ({ never: true }));
    const started = watch(signIn.start());
    await clock.advance(GIVE_UP_MS - 1);
    assert.equal(started.state, 'pending');
    await clock.advance(1);
    assert.equal(signInUnavailable(started.error), true);
    await clock.advance(60_000);
    assert.deepEqual(waits.map(([stage]) => stage), ['slow', 'long']);
  });

  test('another error is final at once: no retry, and no sign after it', async () => {
    const { signIn, clock, waits, tries } = slowSetUp(() => ({ ms: 0, error: http(500) }));
    const started = watch(signIn.start());
    await clock.advance(20_000);
    assert.equal(started.state, 'failed');
    assert.equal(signInUnavailable(started.error), false);
    assert.equal(started.error.cause.status, 500);
    assert.equal(tries.length, 1);
    assert.deepEqual(waits, []);
  });

  test('no onWait: no timers are left behind', async () => {
    const clock = fakeTime();
    const set = clock.timers.set;
    let made = 0;
    clock.timers.set = (fn, ms) => { made += 1; return set(fn, ms); };
    const signIn = createSignIn({
      client: { signIn: async () => {} }, key: 'k', scopesKey: 's', scopes: [], callbackPath: '/callback',
      win: { location: { origin: 'https://a.example.test', pathname: '/', search: '' }, localStorage: new FakeStorage(), sessionStorage: new FakeStorage() },
      now: clock.now, timers: clock.timers,
    });
    await signIn.start();
    assert.equal(made, 1, 'only the 90 s limit, cleared when Logto answered');
  });

  test('callback page: 504 first, then the sign-in finishes and opens the page', async () => {
    const answers = [{ ms: 12_000, error: http(504) }, { ms: 1_000 }];
    const { signIn, clock, waits, events, win } = slowSetUp((n) => answers[n], { path: '/callback' });
    win.sessionStorage.setItem('app:signin', JSON.stringify({ page: '/x' }));
    const done = watch(signIn.callback());
    await clock.advance(20_000);
    assert.equal(done.state, 'done');
    assert.deepEqual(events, [['replace', '/x']]);
    assert.deepEqual(waits.map(([stage]) => stage), ['slow', 'long']);
  });

  test('callback page: never ready gives SignInUnavailable and opens nothing', async () => {
    const { signIn, clock, events } = slowSetUp(() => ({ ms: 0, error: new TypeError('Load failed') }), { path: '/callback' });
    const done = watch(signIn.callback());
    await clock.advance(GIVE_UP_MS);
    assert.equal(signInUnavailable(done.error), true);
    assert.deepEqual(events, []);
  });

  test('back from Logto with the Back button: the page loads again', async () => {
    const { signIn, clock, events, win } = slowSetUp(() => ({ ms: 0 }));
    watch(signIn.start());
    watch(signIn.start());
    await clock.advance(10);
    const shows = win.listeners.filter(([type]) => type === 'pageshow');
    assert.equal(shows.length, 1, 'one listener');
    shows[0][1]({ persisted: false });
    assert.deepEqual(events, []);
    shows[0][1]({ persisted: true });
    assert.deepEqual(events, [['reload']]);
  });
});
