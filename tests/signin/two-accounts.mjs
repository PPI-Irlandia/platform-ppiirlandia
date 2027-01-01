// Test I of signin.e2e.mjs: two accounts in one browser. The dashboard and
// the account pages (/akun/) are two Logto apps with their own saved
// sign-ins, so one can still hold account A while the other signs in as B
// (apps/platform/web/accounts.js, apps/platform/docs/sign-in.md).
//
// Every case ends the same way: the dashboard and the account pages both act
// as B, or the page says so and offers "Keluar"; it never goes back and forth.
// Account IDs are compared inside the page and never printed.
import assert from 'node:assert/strict';

import { sleep } from './browser.mjs';
import { MESSAGES } from '../../apps/platform/web/common.js';

const js = JSON.stringify;

/**
 * Runs the cases as subtests of `t`.
 *   sso, platform   origins
 *   appIds          { platform, account }: the two Logto app IDs
 *   newPerson       () => a browser profile (Browser.person())
 *   signIn          (tab, user) => fills in Logto's sign-in form
 *   addUser         ({ complete }) => a made-up user { id, ... }; `complete`:
 *                   nothing left to ask, otherwise a brand-new account
 *   deleteUser      (user) => deletes the account at Logto
 */
export async function twoAccounts(t, { sso, platform, appIds, newPerson, signIn, addUser, deleteUser }) {
  const visible = (id) => `(document.getElementById(${js(id)}) && !document.getElementById(${js(id)}).hidden)`;
  const on = (origin, path) => `location.origin === ${js(origin)} && location.pathname === ${js(path)}`;
  const DASHBOARD = `${on(platform, '/')} && (document.querySelectorAll('#apps a').length > 0 || ${visible('e1')})`;
  const FORM = `${on(platform, '/akun/')} && ${visible('b1')}`;
  const LOGTO_FORM = `location.origin === ${js(sso)} && location.pathname.startsWith('/sign-in') && document.readyState === 'complete'`;
  const SAYS = (message) => `${visible('status')} && document.getElementById('status').textContent === ${js(message)}`;

  /** Whose sign-in an app has saved: true, false, or null for none. */
  const holds = (appId, user) => `(() => {
    const token = localStorage.getItem(${js(`logto:${appId}:idToken`)});
    if (!token) return null;
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(part)).sub === ${js(user.id)};
  })()`;
  /** The dashboard, the account pages and the notice note are all `user`'s. */
  const allAre = async (tab, user, where) => {
    assert.equal(await tab.eval(holds(appIds.platform, user)), true, `${where}: the dashboard is signed in as this account`);
    assert.equal(await tab.eval(holds(appIds.account, user)), true, `${where}: the account pages are signed in as this account`);
    assert.equal(await tab.eval(`localStorage.getItem('ppi-akun:notice').startsWith(${js(`${user.id}:`)})`), true, `${where}: the notice is noted for this account`);
    assert.equal(await tab.eval("sessionStorage.getItem('ppi-akun:back')"), null, `${where}: the loop guard is cleared`);
  };
  /** How often the tab opened the page `path`. */
  const visits = (tab, path) => tab.pages.filter((url) => new URL(url).origin === platform && new URL(url).pathname === path).length;
  const formsSeen = (tab) => tab.pages.filter((url) => url.startsWith(`${sso}/sign-in`)).length;
  /** The page stays as it is: no further page within `ms`. */
  const staysPut = async (tab, where, ms = 4_000) => {
    const before = tab.pages.length;
    await sleep(ms);
    assert.equal(tab.pages.length, before, `${where}: the tab does not go anywhere on its own`);
  };

  const people = [];
  const person = async () => { const p = await newPerson(); people.push(p); return p; };
  const clearCookies = (p) => p.cdp.send('Storage.clearCookies', { browserContextId: p.contextId });
  /** A browser where `user` is signed in to both, on the dashboard before. */
  const signedInBrowser = async (user) => {
    const p = await person();
    const tab = await p.open(`${platform}/`);
    await signIn(tab, user);
    await tab.waitFor(DASHBOARD, 'dashboard');
    await allAre(tab, user, 'before');
    await tab.close();
    return p;
  };
  /** Ends the Logto session, as a sign-out in another PPI app does: the
   * tokens saved by the platform's two apps stay. */
  const endSession = async (p) => {
    const tab = await p.open(`${sso}/oidc/session/end?client_id=${appIds.account}`);
    await tab.waitFor(`${on(sso, '/oidc/session/end/success')}`, 'signed out at Logto', 30_000);
    await tab.close();
  };
  const fillForm = (tab) => tab.eval(`(() => {
    const form = document.getElementById('b1-form');
    const set = (name, value) => {
      const field = form.elements[name];
      field.value = value;
      for (const type of ['input', 'change', 'blur']) field.dispatchEvent(new Event(type, { bubbles: true }));
    };
    form.querySelector('input[name="status"][value="student"]').click();
    set('fullname', 'Fake Mahasiswa Kedua');
    set('university', 'Dublin Business School');
    set('level', 'master');
    set('programmename', 'Computer Science');
    set('graduation', ${js(`${new Date().getUTCFullYear() + 1}-09`)});
    form.querySelector('input[name="programme"][value="1_year_or_more"]').click();
    form.elements.acknowledge.click();
    form.requestSubmit();
    return true;
  })()`);

  // The cases do not share anything (each has its own browser profile and
  // its own accounts), so they run at the same time.
  const cases = [
    ['a normal new member has no extra step', async () => {
      const b = await addUser({ complete: false });
      const tab = await (await person()).open(`${platform}/`);
      await signIn(tab, b);
      await tab.waitFor(FORM, 'the form');
      await fillForm(tab);
      await tab.waitFor(DASHBOARD, 'dashboard after the form');
      await allAre(tab, b, 'new member');
      assert.equal(tab.signInRequests(sso), 2, 'the dashboard and the account pages each asked Logto once');
      assert.equal(formsSeen(tab), 1, 'one sign-in form');
      assert.equal(visits(tab, '/akun/'), 2, 'the account pages: before and after their sign-in');
      await staysPut(tab, 'new member');
    }],

    ['A is deleted, then B registers (a new account, the form)', async () => {
      const a = await addUser({ complete: true });
      const b = await addUser({ complete: false });
      const p = await signedInBrowser(a);
      await deleteUser(a);
      const tab = await p.open(`${platform}/`);
      await tab.waitFor(LOGTO_FORM, 'the dashboard sees that A is gone: Logto sign-in');
      await signIn(tab, b);
      await tab.waitFor(FORM, "B's form");
      assert.equal(await tab.eval(holds(appIds.account, b)), true, 'the form is of B');
      assert.equal(await tab.eval(holds(appIds.platform, b)), true, 'the dashboard is of B');
      await fillForm(tab);
      await tab.waitFor(DASHBOARD, 'dashboard after the form');
      await allAre(tab, b, 'after the form');
      assert.equal(formsSeen(tab), 1, 'B signed in once');
      await staysPut(tab, 'after the form');
    }],

    ['A is deleted, then B (complete) signs in on the account pages: the live bug', async () => {
      const a = await addUser({ complete: true });
      const b = await addUser({ complete: true });
      const p = await signedInBrowser(a);
      await deleteUser(a);
      const tab = await p.open(`${platform}/akun/`);
      await tab.waitFor(LOGTO_FORM, 'Logto sign-in');
      await signIn(tab, b);
      await tab.waitFor(DASHBOARD, 'dashboard as B', 30_000);
      await allAre(tab, b, 'after the sign-in');
      assert.equal(formsSeen(tab), 1, 'the dashboard signed in as B without a form');
      await staysPut(tab, 'after the sign-in');
    }],

    ['A signed out elsewhere, then B: complete, and new with the form', async () => {
      for (const complete of [true, false]) {
        const a = await addUser({ complete: true });
        const b = await addUser({ complete });
        const p = await signedInBrowser(a);
        await endSession(p);
        const tab = await p.open(`${platform}/akun/`);
        await tab.waitFor(LOGTO_FORM, 'Logto sign-in');
        await signIn(tab, b);
        if (!complete) {
          await tab.waitFor(FORM, "B's form");
          assert.equal(await tab.eval(holds(appIds.platform, a)), null, "A's dashboard sign-in is forgotten");
          await fillForm(tab);
        }
        await tab.waitFor(DASHBOARD, 'dashboard as B', 30_000);
        await allAre(tab, b, 'after the sign-in');
        assert.equal(formsSeen(tab), 1, 'the dashboard signed in as B without a form');
        await staysPut(tab, 'after the sign-in');
      }
    }],

    ["A's session is still active: B on the account pages, and B on the dashboard", async () => {
      for (const [page, stale, fresh] of [['/akun/', 'platform', 'account'], ['/', 'account', 'platform']]) {
        const a = await addUser({ complete: true });
        const b = await addUser({ complete: true });
        const p = await signedInBrowser(a);
        // Logto forgets this browser, but A's session and tokens still work.
        await clearCookies(p);
        const setup = await p.open(`${platform}/ui/theme.js`);
        await setup.waitFor(`${on(platform, '/ui/theme.js')} && document.readyState === 'complete'`, 'a platform page');
        await setup.eval(`Object.keys(localStorage).filter((k) => k.startsWith(${js(`logto:${appIds[fresh]}`)})).forEach((k) => localStorage.removeItem(k)), true`);
        assert.equal(await setup.eval(holds(appIds[stale], a)), true, `${page}: A is still saved in the other app`);
        await setup.close();
        const tab = await p.open(`${platform}${page}`);
        await tab.waitFor(LOGTO_FORM, 'Logto sign-in');
        await signIn(tab, b);
        await tab.waitFor(DASHBOARD, `${page}: dashboard as B`, 30_000);
        await allAre(tab, b, page);
        assert.equal(formsSeen(tab), 1, `${page}: B signed in once`);
        await staysPut(tab, page);
      }
    }],

    ['the notice cannot be kept: one trip, then the message; "Keluar" clears both apps', async () => {
      const b = await addUser({ complete: true });
      const p = await person();
      // The browser drops the note without an error, so the dashboard never
      // finds it: before the guard this went back and forth for ever.
      const tab = await p.open(`${platform}/`, {
        before: (x) => x.send('Page.addScriptToEvaluateOnNewDocument', {
          source: `(() => {
            const set = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key, value) { if (key !== 'ppi-akun:notice') set.call(this, key, value); };
          })();`,
        }),
      });
      await signIn(tab, b);
      await tab.waitFor(`${on(platform, '/')} && ${SAYS(MESSAGES.otherAccount)} && ${visible('sign-out-both')}`, 'the message with "Keluar"', 30_000);
      assert.equal(await tab.eval("document.getElementById('sign-out-both').textContent"), 'Keluar');
      assert.equal(await tab.eval("document.getElementById('status').dataset.kind"), 'info');
      await staysPut(tab, 'the message');
      await tab.eval("localStorage.setItem('ppi:theme', 'dark'), document.getElementById('sign-out-both').click(), true");
      await tab.waitFor(LOGTO_FORM, 'Logto sign-in: signed out of both');
      const left = await p.open(`${platform}/ui/theme.js`);
      await left.waitFor(`${on(platform, '/ui/theme.js')} && document.readyState === 'complete'`, 'a platform page');
      // The dashboard went to the sign-in again, which notes its scopes.
      assert.deepEqual(await left.eval('Object.keys(localStorage).sort()'), ['ppi-platform:scopes', 'ppi:theme'], 'only the theme and the new sign-in are left');
    }],

    ['storage blocked: a message, never a loop', async () => {
      const b = await addUser({ complete: true });
      const blocked = (which) => ({
        before: (x) => x.send('Page.addScriptToEvaluateOnNewDocument', {
          source: `(() => {
            const set = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key, value) {
              if (${which}) throw new DOMException('blocked', 'QuotaExceededError');
              set.call(this, key, value);
            };
          })();`,
        }),
      });
      // Full: the account pages cannot note the notice, or the way back.
      for (const key of ['ppi-akun:notice', 'ppi-akun:back']) {
        const tab = await (await person()).open(`${platform}/`, blocked(`key === ${js(key)}`));
        await signIn(tab, b);
        await tab.waitFor(`${on(platform, '/akun/')} && ${SAYS(MESSAGES.error)} && ${visible('sign-out-both')}`, `${key}: the message with "Keluar"`, 30_000);
        await staysPut(tab, key);
      }
      // Everything blocked: no sign-in is possible, and the page says so.
      const tab = await (await person()).open(`${platform}/`, blocked('true'));
      await tab.waitFor(`${on(platform, '/')} && ${visible('status')} && document.getElementById('status').dataset.kind === 'error'`, 'a message', 30_000);
      await staysPut(tab, 'everything blocked');
    }],

    ['"Keluar" on /akun/ after 10 s of loading, not before, and not once the form shows', async () => {
      const a = await addUser({ complete: false });
      const p = await person();
      const first = await p.open(`${platform}/`);
      await signIn(first, a);
      await first.waitFor(FORM, 'the form');
      const shown = Date.now();

      // Logto does not answer the account pages any more.
      const started = Date.now();
      const tab = await p.open(`${platform}/akun/`, { before: (x) => x.slowSso(sso, { token: () => ({ ms: 300_000 }) }) });
      await tab.waitFor(visible('sign-out-both'), '"Keluar"', 20_000);
      const waited = Date.now() - started;
      assert.ok(waited >= 9_500, `"Keluar" not before 10 s (${waited} ms)`);
      assert.equal(await tab.eval(visible('b1')), false, 'still loading');

      await sleep(Math.max(0, shown + 11_000 - Date.now()));
      assert.equal(await first.eval(visible('sign-out-both')), false, 'no "Keluar" next to the form');
      await first.close();

      tab.ssoRules.token = undefined;
      await tab.eval("document.getElementById('sign-out-both').click(), true");
      await tab.waitFor(LOGTO_FORM, 'Logto sign-in: signed out of both', 30_000);
      const left = await p.open(`${platform}/ui/theme.js`);
      await left.waitFor(`${on(platform, '/ui/theme.js')} && document.readyState === 'complete'`, 'a platform page');
      assert.deepEqual(await left.eval('Object.keys(localStorage).sort()'), ['ppi-platform:scopes'], 'nothing of either app is left');
    }],
  ];
  try {
    await Promise.all(cases.map(([name, run]) => t.test(name, run)));
  } finally {
    for (const p of people) await p.close();
  }
}
