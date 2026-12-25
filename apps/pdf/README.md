# PDF Tool (`pdf.ppiirlandia.com`)

Members merge, split and edit PDFs, turn photos into a PDF and sign a page,
all in the browser: **the files never leave the device**. Nothing is
uploaded, stored or remembered. UI in Bahasa Indonesia, mobile first. Every
role can use it (permission `app:pdf`); accounts waiting for verification
cannot.

```
browser ──sign in (PKCE)──> sso.ppiirlandia.com (Logto)
   │   <── access token: aud=https://platform.ppiirlandia.com/apps, scope app:pdf
   ├──GET /api/access (Bearer token)──> ppi-ie-pdf (this app): 204 / 401 / 403
   ├──GET /app.js, /chunks/*, /pdfjs/* (the tools' code, from this site)
   └── PDFs and photos are read and made here, in the browser; nothing is sent
```

- **Nothing reaches our server but the token.** The server serves the page
  and its scripts and answers `/api/access`. It accepts only `GET` and
  `HEAD`: there is no upload route.
- **The server decides access.** `/api/access` checks the token (issuer,
  audience, client ID = `PDF_APP_ID`, scope `app:pdf`) on every page load.
  The page shows the tools only after a 204.
- **Sign-in** as in every PPI member app
  ([sign-in](../platform/docs/sign-in.md), `web/signin.js`).
- **First deploy without the app ID.** Until the admin sets `PDF_APP_ID`,
  the app starts with sign-in off and logs `"signIn":false`; the page says
  "PDF Tool belum siap. Coba lagi nanti." and `/api/access` answers 503
  `not_ready`. So one release run is enough (docs/setup.md).
- **No secret, no database, no cookies.** Settings are plain environment
  variables: `deploy/env.yaml`, plus `PDF_APP_ID` on the Cloud Run service.
- **Logs** carry event names and fixed reasons only, never a token, an
  account ID, a file name or an IP address (GDPR-07). Cloud Run's request
  log is excluded.

## The tools

| Tool | What it does |
| --- | --- |
| Gabung PDF | 2 to 20 PDFs into one, in the chosen order |
| Pisah PDF | Every page as its own PDF, or by ranges ("1-3, 4-6, 8"); several files come as one ZIP |
| Atur halaman | Thumbnails of every page: reorder (drag, or "Naik"/"Turun"), rotate, remove, or keep only some pages |
| JPG/PNG ke PDF | Up to 50 photos into one PDF, page size as the photo or A4; phone photos keep their orientation (EXIF) |
| PDF ke PNG | Pages as PNG at 72, 150 or 300 DPI, up to 100 pages per run; very large pages are scaled down to fit a phone's memory |
| Nomor halaman | Page numbers in one of six positions, "1" or "1 / 12", start number, skip the cover |
| Watermark teks | Latin text (max. 60 characters), three sizes, opacity 10 to 60%, diagonal or straight |
| Kompres PDF | Re-encodes large photos inside the PDF as smaller JPEGs; text and vector drawings are unchanged. Says so when it cannot make the file smaller |
| Tanda tangan | Draw a signature with a finger or mouse, place and size it on a page. It is a picture, not a certified e-signature, and is kept nowhere |

Every tool works on the page as the member sees it, also on rotated pages.

**Limits** (decided in #pdf, so phones do not run out of memory): 50 MB per
PDF and 100 MB for all files of one task, 500 pages per PDF, 20 MB per
photo. Clear messages in `web/labels.js`. **Password-protected PDFs**
(a password to open) are refused: "PDF dengan kata sandi belum didukung".
A PDF protected only against editing opens and comes out unlocked.

## How it is built

- **Libraries**, pinned to exact versions, bundled by esbuild and served
  from this site (no CDN): `@cantoo/pdf-lib` (maintained fork of pdf-lib,
  reads and writes PDFs, also encrypted-for-editing ones), `pdfjs-dist`
  (draws pages for thumbnails, previews and PNG; in a web worker),
  `fflate` (ZIP), `@logto/browser` (sign-in). On the server only `jose`.
- **Loaded when needed.** `/app.js` holds sign-in and the screens (about
  75 KB); pdf-lib and pdf.js are separate chunks (`/chunks/<name>-<hash>.js`)
  loaded when a tool needs them.
- **No WebAssembly, no eval.** pdf.js runs with `useWasm: false` and its
  JavaScript image decoders. The
  Content-Security-Policy is `script-src 'self'; worker-src 'self'` with no
  `unsafe-*`, and CI checks the built files for `eval(` and `new Function(`.
- **pdf.js files** (`/pdfjs/pdf.worker.min.mjs`, `/pdfjs/wasm/*_nowasm_fallback.js`,
  `/pdfjs/standard_fonts/*`, `/pdfjs/cmaps/*`) are copied by
  `scripts/copy-pdfjs.js` at build time; `server/dist.js` loads them from
  fixed patterns, never from a request path.
- **Design.** The board's design guideline through
  [`assets/ui/`](../../assets/ui) (tokens, fonts, components, light and
  dark mode), the official logo in the header, the sky-blue 8-bit favicon and
  the 10-colour loading animation. `web/style.css` uses only tokens and the
  spacing scale (`tests/unit/design.test.js`).

## Folders

| Path | What |
| --- | --- |
| `web/` | The page: `labels.js` (all words), `main.js` (sign-in, tool picker), `tools.js` (the nine tool screens), `files.js` (file checks, limits, page ranges), `ops.js` (PDF changes with pdf-lib), `render.js` (drawing pages with pdf.js), `zip.js` → `dist/` |
| `server/` | Node server (no framework): settings, token check (`auth.js`), design files and logos (`assets.js`), built files (`dist.js`), routes and security headers (`server.js`) |
| `scripts/copy-pdfjs.js` | Copies pdf.js's worker, decoders, fonts and character maps into `dist/pdfjs/` |
| `deploy/env.yaml` | Plain Cloud Run settings; the deploy adds them with update, so `PDF_APP_ID` stays |
| `tests/unit/` | Unit tests (`npm test`), with PDFs made in the tests (fake content only) |
| `tests/e2e/` | End-to-end tests with a real Logto, Postgres and fake users (`sh tests/run.sh`, needs Docker) |
| `docs/setup.md` | What the admin session does, once |
| `docs/data-map.md` | What the app receives, keeps and logs (nothing about files) |

## Run it locally

```sh
cd apps/pdf
npm ci
cp .env.example .env      # made-up values; point LOGTO_ENDPOINT at a test Logto
npm run build
set -a; . ./.env; set +a; npm start
```

## Run the tests

```sh
cd apps/pdf
npm ci
npm run check && npm test && npm run build
sh tests/run.sh            # end-to-end, needs Docker
```

## Workflows

- `.github/workflows/pdf-ci.yml`: lint (no secrets, the deploy keeps
  existing settings), unit tests, build without eval, end-to-end tests and
  an image scan, on pull requests that touch the app, the logos, the design
  foundation (`assets/ui`), the Logto settings or the Logto image; also
  weekly.
- `.github/workflows/pdf-deploy.yml`: called by the release run
  ([docs/release.md](../../docs/release.md)) after a merge to `main` that
  changes what the image holds (`apps/pdf` server, page, settings, the
  logos or the served files of `assets/ui`; not tests or docs), waits for
  `production` approval, then deploys to `ppi-ie-pdf` with
  `--update-env-vars`. It stops before building if the service is missing
  or has an invalid `PDF_APP_ID`; a missing one only gives a warning. It
  never creates the service and never makes it public.

Related: [setup.md](docs/setup.md), [data-map.md](docs/data-map.md),
privacy notice [v1.8](../sso/docs/privacy-notice/v1.8.md),
[access rules](../platform/docs/access-rules.md).
