# Sign-in in PPI's member apps

How PPI's member apps sign members in and out: the platform dashboard
(`/`), the account pages (`/akun/`), the QR app, the IT panel, Link Pendek,
Pohon Link, PDF Tool, Blast Mail, Tulis Artikel and Jastip Market. The code
is one module, `web/signin.js`, copied into `apps/platform`, `apps/qr`,
`apps/it`, `apps/shortlink`, `apps/tree`, `apps/pdf`, `apps/blast`,
`apps/artikel` and `apps/jastip` (each app is built on its own). Each app's
`tests/unit/signin.test.js` checks that the nine copies are identical; the end-to-end suite in
[`tests/signin`](../../../tests/signin) checks the whole flow against a real
Logto.

2FAuth is not part of this: it has its own sign-in.

## What the member sees

- **Not signed in:** the page shows "Memuat…" and goes straight to Logto.
  No "Masuk dengan akun PPI" button step.
- **Already signed in at Logto** (another PPI app, in the last 14 days):
  Logto sends the member back at once, without a form.
- **After the sign-in** the member is back on the page they opened: a link
  to `qr.ppiirlandia.com` ends on QR, `/akun/pengaturan` on the settings
  page. Only a path on the same site is used; anything else opens the app's
  start page.
- **Signing out of one app signs out of all four.** An app that is open in
  another tab notices when the tab is shown again (at most once a minute)
  and goes to the sign-in.
- **A sign-in that cannot finish never loops:** a tab goes to Logto on its
  own at most once a minute. Within that minute the page shows its existing
  message and the sign-in button.
- **Logto asleep (a cold start, about 48 s):** if Logto has not answered
  after 2 s, the page shows the 8-bit logo loader with "Sedang dimulai, mohon
  tunggu sebentar…", and after 10 s a second line, "Ini bisa memakan waktu
  sampai 1 menit." The same for the automatic sign-in, the sign-in button
  and the `/callback` page. Details below.

## Why it works

### Refresh tokens that end with the Logto session

The Logto browser SDK (`@logto/browser` 3.1.3) fetches every token for an
API (dashboard tiles, QR, IT panel) with the refresh token. Before this
change the apps asked for `offline_access`, which gives a refresh token that
lives on its own for 14 days: signing out of the platform did not end it, so
QR and the IT panel stayed usable.

Now:

- The apps ask for `openid`, `profile` and their own permissions only
  (`includeReservedScopes: false`, so the SDK does not add
  `offline_access`).
- The four apps have **"Always issue refresh token"** on
  (`alwaysIssueRefreshToken: true` in
  [`logto.yaml`](../../sso/config/logto.yaml)). Logto 1.47 then issues a
  refresh token without `offline_access` for single page and web apps
  (`packages/core/src/oidc/init.ts`, `issueRefreshToken`).
- That refresh token belongs to the member's Logto session. Signing out
  (end-session) or the session ending (14 days) revokes the grants made
  without `offline_access`, with their refresh tokens.
- Each page asks Logto for a new access token when it opens and when its
  tab is shown again. If Logto refuses, the page deletes its tokens and goes
  to the sign-in. If Logto cannot be reached (no network, cold start), the
  page keeps its tokens and shows its "unavailable" message: a network error
  never signs anyone out.

Logto's console calls "Always issue refresh token" discouraged unless needed,
because it is not standard OpenID Connect. Here it is the setting that ties
refresh tokens to the session. The alternatives were hand-written token code
(SEC-09) or server-side sessions (new infrastructure).

### Back-channel logout: not used

Back-channel logout makes Logto call each app's server when a session ends.
Our apps keep the tokens in the browser and their servers keep no sessions,
so a server would need a new store of ended sessions to act on the call, and
it still could not clear the browser. It also does not end `offline_access`
refresh tokens. It is worth it only for a future app with server-side
sessions.

### A token without the app's permission

On its first sign-in to QR, a member once got a grant with no resource
permissions (QR's permission `app:qr` had just been created). The app now
signs in once more before it says it is not available:

| App | When | Then |
| --- | --- | --- |
| QR | the server answers 403 | one sign-in with `prompt=consent` |
| IT panel | the server says the token has no `it:panel` | the same |
| Dashboard | the member has a role but no app (message E2) | the same |

Logto's consent step adds the permissions the member's roles now allow to
the existing grant (`koa-auto-consent`, first-party apps). If the permission
is still missing, the page shows its usual message. A tab tries this at most
once a minute.

### The sign-in page in the app's theme

Each app sends its current theme (`light` or `dark`, read from
`<html data-theme>`, which `/ui/theme.js` sets) to Logto as the `theme`
sign-in parameter, so a member who chose dark in an app also gets the dark
sign-in page on a light device. Logto honours it because dark mode is on in
`apps/sso/config/logto.yaml`; without a valid value Logto follows the
device. The value goes only to our Logto, in the sign-in address, and
nothing is stored. Tests: `tests/unit/signin.test.js` and test F in
[`tests/signin`](../../../tests/signin/README.md).

### A sleeping Logto

The SSO sleeps when nobody uses it and starts on the next request (about
48 s, measured over 7 days while the keep-warm job was paused). The SDK's
`signIn()` first fetches Logto's discovery document; the `/callback` page
fetches it and then exchanges the code for tokens. `web/signin.js` (the same
file in every app) wraps both:

- **Signs.** `onWait('slow')` after 2 s and `onWait('long')` after 10 s;
  each app shows its existing logo loader, then adds the second line. The
  timers are not cleared when `signIn()` finishes: the SDK only asks the
  browser to leave, and the old page stays on screen until Logto's page has
  loaded. They stop only on an error.
- **Retries.** No answer, a request cut off, or 502, 503 or 504 (Logto's
  load balancer while it starts) are tried again every 3 s. Any other error
  is final at once, as before. Retrying the code exchange is safe: the SDK
  keeps its sign-in state until the exchange succeeds.
- **Giving up.** After 90 s (or a request that hangs that long) the page
  shows its existing "Layanan masuk sedang tidak tersedia" message with a
  "Coba lagi" button, which starts the sign-in again.
- **Back button.** A page restored from the browser's back-forward cache
  after the member left for Logto loads again, so it never shows an old
  loader.

Tests: `tests/unit/signin.test.js` (a fake clock: Logto answering in 5 s and
15 s, no answer then 503 then working, never ready, a hang) and test H in
[`tests/signin`](../../../tests/signin/README.md) (real Chrome, with the real
Logto behind a slowed or failing one).

### Two accounts in one browser

The dashboard and the account pages are two Logto apps, each with its own
saved sign-in. So the dashboard can still hold account A, deleted or signed
out elsewhere, while the account pages are signed in as account B. In
December 2026 that sent a tab back and forth between `/` and `/akun/` for
ever: the dashboard read A from its saved ID token and did not find A's
notice note, and the account pages found B complete and sent the tab back.
`web/accounts.js` keeps both on the same account:

1. **The session first.** The dashboard asks Logto for a new token before it
   decides anything from the saved ID token. If A has ended, it signs in
   again; B gets in without a form while B's Logto session is active.
2. **Forget the other account.** Before one page sends the tab to the other,
   it compares the account IDs in this browser. If the other page holds
   another account, that page's tokens and keys are forgotten, nothing else,
   and it signs in again. The data of two accounts is never mixed: an account
   page that finds another account than the one it opened with saves nothing
   and says that the session has ended.
3. **Loop guard.** The account pages note the time when they send the tab to
   the dashboard. If the dashboard would send it back within a minute, it
   stops and shows "Ada akun lain yang masih tersimpan di browser ini.
   Silakan keluar, lalu masuk kembali." with "Keluar". A browser that cannot
   keep the note stays on `/akun/` with the usual error message and "Keluar".
4. **"Keluar" on a slow `/akun/`.** After 10 s of loading the button appears,
   and it goes once the page works. It loads the page again first, so that no
   request under way can save tokens after the sign-out.

"Keluar" on both pages forgets every key of both apps in this browser and
ends the Logto session. The theme and "Mengerti" stay: they belong to the
device. Account IDs are only compared, never logged or shown.

The other apps have one Logto app each, check the session before they show
anything and never send a tab to another app on their own, so they cannot
loop this way.

Tests: `tests/unit/accounts.test.js` and test I in
[`tests/signin`](../../../tests/signin/README.md).

## Browser storage

All of it is needed for the sign-in (privacy notice v1.6 section 9, MEM-04),
stays on the device and holds no personal data except the Logto tokens.

| App | sessionStorage | localStorage |
| --- | --- | --- |
| Dashboard | `ppi-platform:signin` | `ppi-platform:scopes` |
| Account pages | `ppi-akun:signin` (replaces `ppi-akun:after`), `ppi-akun:back`, `ppi-akun:signout` | `ppi-akun:scopes` |
| QR | `ppi-qr:signin` | `ppi-qr:scopes` |
| IT panel | `ppi-it:signin` | `ppi-it:scopes` |

- `…:signin`: the page to open after the sign-in, when this tab last went
  to Logto, and when it last retried with consent. Deleted when the page
  works, at sign-out, or when the tab closes.
- `…:scopes`: the scopes asked for at sign-in. When an app asks for other
  scopes (like this change, which drops `offline_access`), its old tokens
  are deleted and the member signs in again once (silently while the Logto
  session is active).
- `ppi-akun:back` and `ppi-akun:signout`: see "Two accounts in one browser".
- Plus the Logto SDK's own keys (`logto:<app ID>:…`).

## Limits

- **Access tokens already issued stay valid until they expire:** 10 minutes
  for the IT panel, 60 minutes for the others. They matter only if one is
  stolen. Open tabs check again when shown.
- **Old `offline_access` refresh tokens** from before this change are
  deleted in the browser at the next visit (the scopes changed), not revoked
  at Logto; they end on their own within 14 days.
- **Two tabs of the same app refreshing at the same moment** can both use
  the same refresh token. Logto may then treat the second use as reuse and
  revoke the grant; both tabs sign in again silently.
- **An app tab left open while another tab of the same app signs in as
  another account** keeps showing the first account's screen until it is
  loaded again; its next requests go as the account signed in last. The
  server always decides from the token, so nobody gets more rights this way.
- Members still sign in again at most every 14 days (Logto's session
  length), as before.

## Order of deploys

1. **sso-config** turns "Always issue refresh token" on. Approve it first.
2. **platform-deploy, qr-deploy, it-deploy** after it. An app deployed
   before the setting is on gets no refresh token: it goes to Logto once,
   then shows its sign-in button (the loop guard), until sso-config runs.
