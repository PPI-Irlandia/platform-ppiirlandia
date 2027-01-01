# Platform: PPI Irlandia member dashboard (`platform.ppiirlandia.com`)

Members sign in with the PPI account ([apps/sso](../sso), Logto) and see the
icons of the apps their role allows. Clicking an icon opens the app in a new
tab. Each
app keeps its own login (2FAuth too); the dashboard only shows the way.

```
browser ──sign in (PKCE)──> sso.ppiirlandia.com (Logto)
   │   <── access token: aud=https://platform.ppiirlandia.com/apps,
   │                     scope = app:<id> for the member's roles only
   └──GET /api/apps (Bearer token)──> ppi-ie-platform (this app)
           checks the token, returns the apps whose permission it holds

/akun/ (pendataan form, Pengaturan): its own Logto app "PPI Akun"
browser ──sign in (PKCE, scopes custom_data email roles)──> sso.ppiirlandia.com
   └──/api/my-account, /api/verifications (member's own token)──> Logto Account API
           the member's own name, sign-in email and customData; never via this server
```

- **Pendataan form first.** After sign-in, a member who has not read the
  current privacy notice version sees part B1 at `/akun/` before the
  dashboard: their data (pre-filled from the display copy for imported
  accounts), an optional alternative email checked with a code, phone and
  county (never pre-filled) and the acknowledgement; a later version shows
  only what is new. "Tidak sekarang" signs out. Pengaturan
  (`/akun/pengaturan`) changes all of it, and switches the sign-in email
  (part D). A later graduation, a different study level or a different
  programme length (notice v1.5) waits for IT (MEM-02); Program studi (notice
  v1.14, free text) applies at once. The information bar (part C) shows once per
  browser. Wording: the
  approved notice v1.14, word for word (`tests/unit/wording.test.js`). Data
  model: [member-data.md](../sso/docs/member-data.md).
- **No database, no secrets, no cookies.** Who sees what lives in Logto:
  roles and their permissions ([docs/access-rules.md](docs/access-rules.md)).
- **Sign-in** ([docs/sign-in.md](docs/sign-in.md)): not signed in, the
  dashboard and the account pages go straight to Logto and come back to the
  page opened. No `offline_access`: signing out of any PPI app (dashboard,
  akun, QR, IT panel) signs out of all of them; a page checks the Logto
  session when it opens. Same module, `web/signin.js`, in QR and the IT
  panel.
- **Deny by default.** No token, a wrong token or no permission: no apps.
- App list: [`config/apps.json`](config/apps.json), one icon per app in
  [`web/icons/`](web/icons). The server refuses to start if either is wrong.
  Tiles show in the order of that file: 2FAuth, Panel IT, then the rest.
  The scopes in `/config.json` stay sorted, so moving a tile does not sign
  members in again.
- **Placeholder tiles.** After the real apps, 3 faded "Coming soon" tiles
  for verified members, in 3 different PPI logo colours picked at random
  each time the page opens (`web/tiles.js`). Accounts waiting for
  verification keep the "sedang diverifikasi" text and see only 10 tiles
  named "Hidden", in a fixed order, never a real app. They are not links
  (`aria-disabled`) and open nothing.
- **Logo files.** The favicon and the placeholder icons come from
  [`assets/brand/`](../../assets/brand) at the repo root (shared with the SSO
  and the IT panel), served at `/brand/<name>.svg`. The server refuses to
  start if one is missing or is not a plain SVG. The account pages link back
  to the dashboard ("Kembali ke platform").
- **Design.** The pages follow the board's design guideline through the
  shared foundation in [`assets/ui/`](../../assets/ui) (tokens, self-hosted
  fonts, components, light and dark mode), served at `/ui/ppi.css`,
  `/ui/theme.js`, `/ui/fonts/<name>.woff2` and `/ui/icons/<name>.svg`.
  `web/style.css` uses only its tokens and spacing scale
  (`tests/unit/design.test.js`). The header shows the official logo
  (`assets/brand/ppi-logo-main.svg`, at `/brand/ppi-logo-main.svg`, 40 px
  high). The server reads these files from fixed lists at start and refuses
  to start if a font differs from `assets/ui/fonts/SHA256SUMS` or the logo
  from the board's file (`server/assets.js`). The theme button keeps the
  choice in this browser only (`ppi:theme`, [docs/data-map.md](docs/data-map.md)).
- **Cold starts.** The SSO scales to zero and takes about 30 s to wake up.
  The server waits up to 45 s for Logto's signing keys (`KEY_WAIT_MS` in
  `server/auth.js`; Cloud Run's request timeout is 60 s), and the pages show
  "Sedang dimulai, mohon tunggu sebentar…" and retry instead of an error.
  The same during sign-in, with a second line after 10 s and "Coba lagi"
  after 90 s ([docs/sign-in.md](docs/sign-in.md#a-sleeping-logto)).

## Folders

| Path | What |
| --- | --- |
| `server/` | Node server (no framework): settings, app list, logo and design files, token check, routes and security headers |
| `web/` | The dashboard (`index.html`, `main.js` → `dist/app.js`), the account pages (`akun.html`, `akun.js` → `dist/akun.js`), shared `common.js` and `notice.js` (the member's choices), `style.css`, icons. Bundled with the Logto browser SDK by `npm run build` |
| `config/apps.json` | The apps the dashboard knows |
| `deploy/env.yaml` | Plain Cloud Run settings (the deploy adds `LOGTO_APP_ID` and `ACCOUNT_APP_ID`) |
| `tests/unit/` | Unit tests (`npm test`) |
| `tests/e2e/` | End-to-end tests with a real Logto and fake users (`sh tests/run.sh`, needs Docker) |
| `docs/` | [setup](docs/setup.md), [access rules](docs/access-rules.md), [data map](docs/data-map.md) |

## Run locally

Needs Node 26. Settings are in [`.env.example`](.env.example) (none is a
secret).

```sh
npm ci --ignore-scripts
npm run build
npm test
node --env-file=.env.example server/index.js   # http://localhost:8080
```

Sign-in needs a Logto with the two matching Single page apps; the end-to-end
tests set them up in Docker.

## Deploy

`platform-deploy` runs in the release run ([docs/release.md](../../docs/release.md))
after a human merges a change that the image holds (`apps/platform` server,
pages, settings, `assets/brand`, the served files of `assets/ui`, the institution list; not tests or docs),
and waits for approval in the `production` environment. It builds the
image (base image through the Docker Hub mirror, same digest), pushes it to
`ppi-ie-apps` and deploys the existing service `ppi-ie-platform` as the
runtime account `ppi-ie-platform`. It never creates the service, never makes
it public and sets no secrets. One-time admin steps: [docs/setup.md](docs/setup.md).

Cost: Cloud Run free tier (scale to zero, at most 2 instances, 256 MiB).
