# Sign-in end-to-end test

One test across the member apps, in a real browser: the platform dashboard
and account pages (`apps/platform`), the QR app (`apps/qr`) and the IT panel
(`apps/it`), against the Logto version in `apps/sso/deploy/image.txt`. How
sign-in works and why: [apps/platform/docs/sign-in.md](../../apps/platform/docs/sign-in.md).

What it checks:

- **A. Dashboard opened directly.** No session: straight to Logto, no
  button. After the sign-in, the account pages check the privacy notice and
  send the member back without another Logto page. Then a permission missing
  from Logto's grant (the QR app before and after `app:qr` exists): the app
  signs in once more with `prompt=consent`, and only then says "belum
  tersedia".
- **B. Direct links without a session.** The QR app, the account settings
  page and the IT panel (with the authenticator code) each go to Logto and
  come back to the exact page that was opened.
- **C. One sign-in, one sign-out.** Signed in on the dashboard, the QR app
  and the IT panel open without a Logto page. Signing out of the dashboard
  makes Logto refuse the QR app's refresh token; the open QR tab, back in
  view, goes to Logto; a new IT panel tab goes to Logto.
- **D. No loop.** An app that gets no refresh token goes to Logto once,
  then shows "Sesi Anda telah berakhir" with its sign-in button.
- **E. Design.** The dashboard (with apps, and message e1 for an account
  with no role), the B1 form and the settings page, at 360, 768 and 1280 px
  in light and dark: each follows the device's setting, uses the page
  background token, has no sideways scrolling, shows the official logo at
  least 40 px high, loads Inter and DM Sans from `/ui/fonts`, and the Tab key
  shows the focus ring in the focus token colour. Then the theme button: the
  choice wins over the device and stays after a reload. Screenshots of every
  screen go to `$SCREENSHOTS` (a new temporary folder if unset); CI keeps
  them as the `design-screenshots` artifact for 14 days. Rules:
  [docs/design.md](../../docs/design.md).
- **F. Sign-in theme.** With Logto's colours, dark mode and CSS from
  `logto.yaml`, a member who chose dark in the platform (on a light device)
  goes to Logto with `theme=dark` (`signin.js`), and the sign-in page shows
  the dark theme.
- **G. Design of the QR app and the IT panel.** The same checks and
  screenshots as E for the QR form, a made QR code, a wrong link, the
  "not available" message (a made-up account with no role), and every tab
  of the IT panel.
- **H. A sleeping Logto.** Chrome holds or refuses Logto's requests for one
  tab, with the real Logto behind (`Tab.slowSso` in `browser.mjs`). Logto
  answering in 5 s: the dashboard, the account pages and the "Masuk" button
  show the 8-bit loader with "Sedang dimulai…" from 2 s. 15 s in all (5 s,
  then Logto's page 10 s slow): the second line appears at 10 s while the
  old page waits for Logto's page (Chrome holds DevTools commands then, so
  the page reports its loader through console messages: `Tab.watch`). The
  QR app with no answer, then 503, then
  a working Logto, and a 503 on its `/callback` page: it tries again and
  signs in. The IT panel with Logto never ready: "tidak tersedia" and "Coba
  lagi" after 90 s, and the button signs in once Logto works.
- **I. Two accounts in one browser** (`two-accounts.mjs`). The dashboard and
  the account pages are two Logto apps, so one can still hold account A while
  the other signs in as B. A deleted, then B registers with the form; A
  deleted, then B, who has answered everything, signs in on the account pages
  (the endless loop of December 2026); A signed out in another app, then B; A's
  session still active: both pages end as B, with one sign-in form. A browser
  that cannot keep the notice note, or blocks storage: one trip, then a
  message with "Keluar", which clears both apps' keys. "Keluar" on `/akun/`
  after 10 s of loading. A normal new member has no extra step. The platform
  server's log holds none of these accounts.

Run it (needs docker, Node 26, Chrome and `yq` or Python with PyYAML):

```sh
sh tests/signin/run.sh
```

- `SKIP_BUILD=1` uses images already built (`PLATFORM_IMAGE`, `QR_IMAGE`,
  `IT_IMAGE`, default `ppi-<app>:ci`).
- `KEEP_CONTAINERS=1` leaves the containers running afterwards.
- `CHROME` names the Chrome binary if it is not `google-chrome` or
  `chromium`.

Data: made-up people, passwords and keys only, made at each run and never
printed. Nothing leaves the runner. Containers listen on 127.0.0.1 ports
18480 to 18492, named `*.ppi.test` inside docker; Chrome maps `*.ppi.test`
to 127.0.0.1 and treats those four http addresses as secure (Web Crypto).

CI: `.github/workflows/signin-ci.yml`, on pull requests that change the
three apps, their sign-in settings in `apps/sso`, or this folder; weekly on
`main`; and by hand (Run workflow). It deploys nothing.
