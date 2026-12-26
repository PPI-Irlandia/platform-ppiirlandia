// web/signin.js with a fake Logto client, storage and window (no network).
// The same test file is in apps/platform, apps/qr, apps/it, apps/shortlink,
// apps/tree, apps/pdf and apps/blast, like the module itself; the first test
// checks that all copies are identical.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import {
  CHECK_EVERY_MS, GUARD_MS, clientConfig, createSignIn, safePage, scopesFor, sessionEnded, themeParam,
} from '../../web/signin.js';

const repo = new URL('../../../../', import.meta.url);
const APPS = ['platform', 'qr', 'it', 'shortlink', 'tree', 'pdf', 'blast'];

test('the module and this test are identical in the platform, QR, IT, shortlink, tree, PDF and Blast Mail apps', () => {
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
