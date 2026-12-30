// Two accounts in one browser (web/accounts.js): what is forgotten and what
// stays, the loop guard, and "Keluar". Made-up IDs only. The whole flow runs
// in a real browser in tests/signin (test I).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  BACK_KEY, LOOP_MS, SIGN_OUT_KEY, STUCK_MS, askSignOut, cameBackJustNow, clearBack, forgetAccountPages, forgetPlatform,
  markBack, otherAccountSaved, signOutOfBoth, takeSignOut,
} from '../../web/accounts.js';
import { MESSAGES } from '../../web/common.js';
import { GIVE_UP_MS, RETRY_MS } from '../../web/signin.js';

const read = (file) => readFileSync(new URL(`../../web/${file}`, import.meta.url), 'utf8');
const config = { appId: 'fakeplatform', accountAppId: 'fakeakun' };

class FakeStorage {
  #data = new Map();

  constructor(entries = {}) { for (const [k, v] of Object.entries(entries)) this.#data.set(k, v); }

  get length() { return this.#data.size; }

  key(i) { return [...this.#data.keys()][i] ?? null; }

  getItem(k) { return this.#data.get(k) ?? null; }

  setItem(k, v) { this.#data.set(k, String(v)); }

  removeItem(k) { this.#data.delete(k); }

  keys() { return [...this.#data.keys()].sort(); }
}

const blocked = () => { throw new Error('blocked'); };
const blockedStorage = { length: 0, key: blocked, getItem: blocked, setItem: blocked, removeItem: blocked };

function fakeWindow({ local = {}, session = {} } = {}) {
  const win = {
    localStorage: new FakeStorage(local),
    sessionStorage: new FakeStorage(session),
    went: [],
    reloads: 0,
    location: {
      origin: 'https://platform.example',
      assign: (url) => win.went.push(url),
      reload: () => { win.reloads += 1; },
    },
  };
  return win;
}

/** Every key the two apps keep, and the two that belong to the device. */
const everything = () => fakeWindow({
  local: {
    'logto:fakeplatform:idToken': 'a', 'logto:fakeplatform:refreshToken': 'a', 'logto:fakeplatform:accessToken': 'a',
    'logto:fakeakun:idToken': 'b', 'logto:fakeakun:refreshToken': 'b',
    'logto:fakeother:idToken': 'c',
    'ppi-platform:scopes': 's', 'ppi-akun:scopes': 's', 'ppi-akun:notice': 'fakeb:1', 'ppi-akun:status': 'fakeb:student',
    'ppi:theme': 'dark', 'ppi:infobar': '1',
  },
  session: {
    'logto:fakeplatform': 'x', 'logto:fakeakun': 'x',
    'ppi-platform:signin': '{}', 'ppi-akun:signin': '{}', 'ppi-akun:back': '1', 'ppi-akun:signout': '1',
  },
});

test('another account saved: only when signed in as somebody else, or unreadable', async () => {
  const client = (signedIn, claims) => ({ isAuthenticated: async () => signedIn, getIdTokenClaims: claims });
  assert.equal(await otherAccountSaved(client(false, blocked), 'fakeb'), false, 'nobody signed in there');
  assert.equal(await otherAccountSaved(client(true, async () => ({ sub: 'fakeb' })), 'fakeb'), false, 'the same account');
  assert.equal(await otherAccountSaved(client(true, async () => ({ sub: 'fakea' })), 'fakeb'), true, 'another account');
  assert.equal(await otherAccountSaved(client(true, async () => { throw new Error('not a token'); }), 'fakeb'), true, 'unreadable');
});

test("forgetting one app leaves the other app's sign-in and the device's keys", () => {
  const before = everything();
  const locals = before.localStorage.keys();
  const sessions = before.sessionStorage.keys();

  const platform = everything();
  forgetPlatform(platform, config);
  assert.deepEqual(platform.localStorage.keys(), locals.filter((k) => !k.startsWith('logto:fakeplatform') && k !== 'ppi-platform:scopes'));
  assert.deepEqual(platform.sessionStorage.keys(), sessions.filter((k) => !k.startsWith('logto:fakeplatform') && k !== 'ppi-platform:signin'));

  const account = everything();
  forgetAccountPages(account, config);
  assert.deepEqual(account.localStorage.keys(), locals.filter((k) => !k.startsWith('logto:fakeakun') && k !== 'ppi-akun:scopes'));
  assert.deepEqual(account.sessionStorage.keys(), sessions.filter((k) => !k.startsWith('logto:fakeakun') && k !== 'ppi-akun:signin'));
});

test('loop guard: less than 1 minute after the account pages sent the tab back', () => {
  const win = fakeWindow();
  assert.equal(LOOP_MS, 60_000);
  assert.equal(cameBackJustNow(win, 1_000_000), false, 'never sent back: a normal new member');
  assert.equal(markBack(win, 1_000_000), true);
  assert.equal(win.sessionStorage.getItem(BACK_KEY), '1000000', 'a time, nothing else');
  assert.equal(cameBackJustNow(win, 1_000_000), true);
  assert.equal(cameBackJustNow(win, 1_059_999), true);
  assert.equal(cameBackJustNow(win, 1_060_000), false, 'a minute later');
  assert.equal(cameBackJustNow(win, 999_999), false, 'the clock was set back');
  win.sessionStorage.setItem(BACK_KEY, 'text');
  assert.equal(cameBackJustNow(win, 1_000_000), false, 'not a time');
  markBack(win, 1_000_000);
  clearBack(win);
  assert.equal(cameBackJustNow(win, 1_000_001), false, 'the dashboard worked');
});

test('storage blocked: the account pages are told not to send the tab away', () => {
  const win = { ...fakeWindow(), sessionStorage: blockedStorage };
  assert.equal(markBack(win, 1), false);
  assert.equal(cameBackJustNow(win, 1), false);
  assert.equal(takeSignOut(win), false);
  // Dropped without an error (some private modes).
  const silent = { ...fakeWindow(), sessionStorage: { ...blockedStorage, setItem() {}, getItem: () => null } };
  assert.equal(markBack(silent, 1), false);
});

test('"Keluar" on a page that is still loading: loads again, then signs out once', () => {
  assert.equal(STUCK_MS, 10_000);
  const win = fakeWindow();
  assert.equal(takeSignOut(win), false);
  askSignOut(win);
  assert.equal(win.reloads, 1);
  assert.equal(win.sessionStorage.getItem(SIGN_OUT_KEY), '1');
  assert.equal(takeSignOut(win), true);
  assert.equal(takeSignOut(win), false, 'once');
  let reloads = 0;
  askSignOut({ sessionStorage: blockedStorage, location: { reload: () => { reloads += 1; } } });
  assert.equal(reloads, 1, 'storage blocked: only loads again');
});

/** The page's own client: signOut() deletes its tokens first, as the SDK
 * does, then asks Logto. */
function fakeClient(win, appId, answers) {
  const client = {
    asked: [],
    async signOut(url) {
      client.asked.push(url);
      win.localStorage.removeItem(`logto:${appId}:idToken`);
      win.localStorage.removeItem(`logto:${appId}:refreshToken`);
      win.localStorage.removeItem(`logto:${appId}:accessToken`);
      const answer = answers.shift();
      if (answer) throw answer;
    },
  };
  return client;
}
const noAnswer = () => new TypeError('Failed to fetch');

test('signing out clears both apps, from either page; the theme and "Mengerti" stay', async () => {
  for (const appId of [config.appId, config.accountAppId]) {
    const win = everything();
    const client = fakeClient(win, appId, []);
    await signOutOfBoth({ client, appId, config, win });
    assert.deepEqual(client.asked, ['https://platform.example/'], 'Logto ends the session, then the dashboard');
    assert.deepEqual(win.localStorage.keys(), ['logto:fakeother:idToken', 'ppi:infobar', 'ppi:theme']);
    assert.deepEqual(win.sessionStorage.keys(), [`logto:${appId}`], "only the SDK's own redirect state");
    assert.deepEqual(win.went, []);
  }
});

test('signing out while Logto starts: asked again, and the dashboard opens if it never answers', async () => {
  let clock = 0;
  const time = { now: () => clock, sleep: async (ms) => { clock += ms; } };
  const waking = everything();
  const client = fakeClient(waking, config.appId, [noAnswer(), noAnswer()]);
  await signOutOfBoth({ client, appId: config.appId, config, win: waking, ...time });
  assert.equal(client.asked.length, 3);
  assert.equal(clock, 2 * RETRY_MS);
  assert.deepEqual(waking.went, []);

  clock = 0;
  const down = everything();
  const never = { asked: 0, async signOut() { never.asked += 1; throw noAnswer(); } };
  await signOutOfBoth({ client: never, appId: config.accountAppId, config, win: down, ...time });
  assert.ok(never.asked > 1 && clock <= GIVE_UP_MS, 'gives up in time');
  assert.deepEqual(down.went, ['https://platform.example/']);
  assert.equal(down.localStorage.getItem('ppi-akun:notice'), null);
  assert.equal(down.localStorage.getItem('logto:fakeplatform:idToken'), null);

  clock = 0;
  const refused = everything();
  const error = { asked: 0, async signOut() { error.asked += 1; throw new Error('any other error'); } };
  await signOutOfBoth({ client: error, appId: config.appId, config, win: refused, ...time });
  assert.equal(error.asked, 1, 'any other error is final at once');
  assert.deepEqual(refused.went, ['https://platform.example/']);
});

test('the dashboard checks the session before it compares accounts, and the guard before it leaves', () => {
  const source = read('main.js');
  const order = ['cameBackJustNow(window)', 'signIn.check(config.resource)', 'getItem(NOTICE_KEY) !==', 'if (cameBack)', "location.assign('/akun/')", 'clearBack(window)']
    .map((part) => {
      assert.ok(source.includes(part), part);
      return source.indexOf(part);
    });
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test('the message, "Keluar" on both pages, and nothing about an account in the console', () => {
  assert.equal(MESSAGES.otherAccount, 'Ada akun lain yang masih tersimpan di browser ini. Silakan keluar, lalu masuk kembali.');
  for (const page of ['index.html', 'akun.html']) {
    assert.match(read(page), /<button[^>]*id="sign-out-both"[^>]*\shidden[^>]*>Keluar<\/button>/, page);
  }
  for (const file of ['accounts.js', 'main.js', 'akun.js', 'common.js']) assert.doesNotMatch(read(file), /\bconsole\./, file);
});
