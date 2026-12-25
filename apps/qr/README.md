# QR app (`qr.ppiirlandia.com`)

Members make QR codes for links, with a random PPI 8-bit logo in the
centre, and download them as PNG or SVG (or share them from a phone). UI in
Bahasa Indonesia. Every role can use it (permission `app:qr`); accounts
waiting for verification cannot.

```
browser ──sign in (PKCE)──> sso.ppiirlandia.com (Logto)
   │   <── access token: aud=https://platform.ppiirlandia.com/apps, scope app:qr
   ├──GET /api/access (Bearer token)──> ppi-ie-qr (this app): 204 / 401 / 403
   └── the QR is made here, in the browser; link and name never leave it
       history: localStorage "ppi-qr:history:<account ID>" (max. 50)
```

- **Nothing reaches our server but the token.** The QR code, the link and
  the name are made and kept in the browser (library `qr`, bundled into
  `/app.js`). The server only serves the page and answers `/api/access`.
- **The server decides access.** `/api/access` checks the token (issuer,
  audience, client ID = `QR_APP_ID`, scope `app:qr`) on every page load.
  The page shows the maker only after a 204.
- **Sign-in** as in every PPI member app
  ([sign-in](../platform/docs/sign-in.md), `web/signin.js`): straight to
  Logto and back to QR, signed out when the Logto session ends, and one more
  sign-in before "belum tersedia" when the token has no `app:qr`.
- **No secret, no database, no cookies.** Settings are plain environment
  variables: `deploy/env.yaml`, plus `QR_APP_ID` set on the Cloud Run
  service by the admin (docs/setup.md).
- **Logs** carry event names and fixed reasons only, never a token, an
  account ID, a link or an IP address (GDPR-07). Cloud Run's request log is
  excluded.

## What the page does

- **Fields:** "Link" (required; `http://` or `https://` only, max. 500
  characters, no user name or password in it) and "Nama QR (opsional)"
  (max. 60 characters, plain text; empty means the link's domain).
- **QR:** highest error correction (H), logo exactly 20% of the width on a
  cleared, grid-aligned white box; the link's domain is printed under the
  code. The logo is one of the 10 colours in `assets/brand/` (not sky-blue,
  not transparent), never the same as the one before. The switch "Logo PPI
  di tengah" (on by default, applies to the next "Buat QR") makes a plain
  code instead: no logo, nothing cleared, same error correction.
- **Downloads:** PNG and SVG, file name from the QR name. "Bagikan" uses the
  phone's share sheet (Web Share API) where the browser has it.
- **Riwayat:** newest first, max. 50 per account on this device. Search by
  name or link as you type, "Ganti nama", "Hapus" one, "Hapus riwayat" all.
  Each entry stores name, link, colour (or no logo) and time; the QR is
  redrawn from that. The page says "Riwayat hanya disimpan di perangkat ini."
- Header: the official PPI logo (links to this page), "Kembali ke
  platform", "Keluar" and the theme button ("Mode gelap" / "Mode terang");
  favicon is the PPI 8-bit logo. Strict Content-Security-Policy: no inline
  script or style, only this site and Logto. Every text is in
  `web/labels.js`, as approved in #qr.
- **Design.** The page follows the board's design guideline through the
  shared foundation in [`assets/ui/`](../../assets/ui) (tokens, self-hosted
  fonts, components, light and dark mode), served at `/ui/ppi.css`,
  `/ui/theme.js`, `/ui/fonts/<name>.woff2` and `/ui/icons/<name>.svg`.
  `web/style.css` uses only its tokens and spacing scale
  (`tests/unit/design.test.js`). The header shows the official logo
  (`assets/brand/ppi-logo-main.svg`, at `/brand/ppi-logo-main.svg`, 40 px
  high). The server reads these files from fixed lists at start and refuses
  to start if a font differs from `assets/ui/fonts/SHA256SUMS` or the logo
  from the board's file (`server/assets.js`). Messages show an icon and
  words, not colour alone. The QR preview keeps its own white background
  and quiet zone, so it stays dark on light and scannable in dark mode; what
  goes into a QR code is unchanged. The theme button keeps the choice in
  this browser only (`ppi:theme`, [docs/data-map.md](docs/data-map.md)).

## Folders

| Path | What |
| --- | --- |
| `web/` | The page: `labels.js` (all words), `link.js` (link and name checks), `qr.js` (QR with logo, PNG/SVG), `logo.js` (logo choice), `history.js` (localStorage history), `main.js` (sign-in and screens) → `dist/app.js` |
| `server/` | Node server (no framework): settings, token check (`auth.js`), logo files (`brand.js`), design files and the official logo (`assets.js`), routes and security headers (`server.js`) |
| `deploy/env.yaml` | Plain Cloud Run settings; the deploy adds them with update, so `QR_APP_ID` stays |
| `tests/unit/` | Unit tests with a fake Logto (`npm test`) |
| `tests/decode/` | Makes a QR with every logo colour and one without a logo (SVG) and reads each back with zbar (`sh tests/decode/check.sh`, needs `rsvg-convert` and `zbarimg`) |
| `tests/e2e/` | End-to-end tests with a real Logto, Postgres and fake users (`sh tests/run.sh`, needs Docker) |
| `docs/setup.md` | What the admin session does, once |
| `docs/data-map.md` | What the app receives, keeps and logs |

## Run it locally

```sh
cd apps/qr
npm ci
cp .env.example .env      # made-up values; point LOGTO_ENDPOINT at a test Logto
npm run build
set -a; . ./.env; set +a; npm start
```

## Run the tests

```sh
cd apps/qr
npm ci
npm run check && npm test && npm run build
sh tests/decode/check.sh   # needs librsvg2-bin and zbar-tools
sh tests/run.sh            # end-to-end, needs Docker
```

## Workflows

- `.github/workflows/qr-ci.yml`: lint (no secrets, the deploy keeps
  existing settings), unit tests, build, the decode test for every colour,
  end-to-end tests and an image scan, on pull requests that touch the app,
  the logos, the design foundation (`assets/ui`), the Logto settings or the
  Logto image; also weekly.
- `.github/workflows/qr-deploy.yml`: called by the release run
  ([docs/release.md](../../docs/release.md)) after a merge to `main` that
  changes what the image holds (`apps/qr` server, page, settings, a logo
  `assets/brand/ppi-8bit-*.svg`, the official logo or the served files of
  `assets/ui`; not tests or docs), waits for
  `production` approval, then deploys to `ppi-ie-qr` with
  `--update-env-vars`. It stops before building if the service or
  `QR_APP_ID` is missing. It never creates the service and never makes it
  public.

Related: [setup.md](docs/setup.md), [data-map.md](docs/data-map.md),
privacy notice [v1.6](../sso/docs/privacy-notice/v1.6.md),
[access rules](../platform/docs/access-rules.md).
