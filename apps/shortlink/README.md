# Link shortener (`s.ppiirlandia.com`)

Members make short links (`s.ppiirlandia.com/<code>`) for PPI events and
posts, find them again in "Link saya", copy or delete them. UI in Bahasa
Indonesia. Every role can use it (permission `app:shortlink`); accounts
waiting for verification cannot. Opening a short link needs no sign-in.

```
visitor ──GET /<code>──> ppi-ie-shortlink ──302──> the target
                           │ clicks + 1 (a number only; no IP, no log line)
                           └ unknown, deleted or disabled ──> 404 "Link tidak ditemukan."

member ──sign in (PKCE)──> sso.ppiirlandia.com (Logto)
   │   <── access token: aud=https://platform.ppiirlandia.com/apps, scope app:shortlink
   └──/api/links (Bearer token)──> ppi-ie-shortlink ──role ppi_shortlink──> Neon: shortlink.links
                                                         IT panel (apps/it) ──> disable / re-enable
```

- **Stored on the server** (the SSO database, schema `shortlink`, made by
  [`apps/sso/sql/shortlink.sql`](../sso/sql/shortlink.sql)): code, target,
  creator account ID, time made, click count, disabled time and reason.
  Privacy notice [v1.7](../sso/docs/privacy-notice/v1.7.md).
- **The database decides what the app may do.** The role `ppi_shortlink`
  reads links, adds them (code, target, creator only), raises the click
  count, and deletes a member's own link through
  `shortlink.delete_link`. It cannot disable or re-enable a link (the IT
  panel's right), change a target, lower a count or reach Logto's tables.
  A trigger keeps targets and times fixed and deleted links dead.
- **A deleted link keeps only its code**, so the code never points
  anywhere else (notice v1.7 section 6). When an account is deleted, its ID
  goes from its links at once (foreign key `on delete set null`) and the
  links keep working.
- **The server decides access.** Every API call checks the token (issuer,
  audience, client ID = `SHORTLINK_APP_ID`, scope `app:shortlink`).
- **Sign-in** as in every PPI member app
  ([sign-in](../platform/docs/sign-in.md), `web/signin.js`).
- **Logs** carry event names and fixed reasons only, never a code, a
  target, an account ID, a token or an IP address (GDPR-07). Visits write no
  log line. Cloud Run's request log is excluded (docs/setup.md).
- **Looks.** The pages use the shared design foundation
  ([`assets/ui`](../../assets/ui/README.md): colours, fonts, components,
  light and dark mode), served at `/ui/ppi.css`, `/ui/theme.js`,
  `/ui/fonts/<name>.woff2` and `/ui/icons/<name>.svg`. `web/style.css` uses
  only its tokens and spacing scale (`tests/unit/design.test.js`). The
  header shows the official logo (`assets/brand/ppi-logo-main.svg`, at
  `/brand/ppi-logo-main.svg`, 40 px high); the favicon stays the 8-bit
  logo. The server reads these files from fixed lists at start and refuses
  to start if a font differs from `assets/ui/fonts/SHA256SUMS` or the logo
  from the board's file (`server/assets.js`). Messages that use colour also
  carry an icon and words. The theme button keeps the choice in this
  browser only (`ppi:theme`, [docs/data-map.md](docs/data-map.md)). The 404
  page has no script: it follows the device's light or dark setting.

## Rules for links

- **Target:** `http://` or `https://` only, max. 500 characters, no user
  name or password in it, not `s.ppiirlandia.com` itself. Never editable.
- **Code:** random 6 characters (a-z, 0-9), or a custom code of 3-30
  characters (a-z, 0-9, `-`, not at the start or end). Reserved words
  (`admin`, `login`, `api`, ... in [`web/link.js`](web/link.js)) cannot be
  used. First come, first served; a deleted code is never given out again.
  Codes are lower case; the page turns what members type into lower case,
  and `/RAPAT` opens `/rapat`.
- **Limit:** 20 new links per member in any 24 hours (counted in the
  database, under a lock per account, so parallel requests cannot pass it).
  See "Known limits" for deleted links.
- **Disabled by IT** (IT panel, tab "Link pendek", with a reason; logged in
  the change log): visitors get the 404 page, the member sees "Dinonaktifkan
  oleh tim IT" in "Link saya". IT can re-enable it (also logged). The member
  can still delete it.

## Known limits

- Deleting a link removes its time made, so it no longer counts toward the
  daily limit: a member who deletes links can make more than 20 in a day.
  Accepted: the limit is against mistakes and floods, and every link stays
  visible to IT.
- The database (Neon) sleeps when idle; the first visit after a quiet time
  can take a few seconds.

## API (all need the member's access token)

| Call | Answer |
| --- | --- |
| `GET /api/links` | `200 {links:[{code,target,createdAt,clicks,disabled}]}`, newest first, own live links only |
| `POST /api/links` `{target, code?}` (JSON, max. 16 KB) | `201 {link}`; `400 invalid_link` (with `reason`), `invalid_code`, `reserved`, `bad_request`; `409 taken`; `429 limit`; `415`; `413` |
| `DELETE /api/links/<code>` | `204`; `404 not_found` (unknown, deleted or someone else's) |

Also `401` (no or wrong token), `403 forbidden` (no `app:shortlink`) or
`403 wrong_origin` (POST or DELETE from another site), `503 not_ready`
(no `SHORTLINK_APP_ID` yet) and `503 sign_in_unavailable` (Logto down).

## Folders

| Path | What |
| --- | --- |
| `web/` | The page: `labels.js` (all words), `link.js` (link and code checks, shared with the server), `main.js` (sign-in and screens) → `dist/app.js`, `not-found.html` (the 404 page) |
| `server/` | Node server (no framework): settings, token check (`auth.js`), rules (`links.js`), SQL (`store.js`), routes and security headers (`server.js`) |
| `deploy/env.yaml` | Plain Cloud Run settings; the deploy adds them with update, so `SHORTLINK_APP_ID` stays |
| `tests/unit/` | Unit tests with a fake Logto and a fake store (`npm test`) |
| `tests/design/` | Every screen in headless Chrome at 360, 768 and 1280 px, light and dark, with a fake Logto and made-up links; checks contrast, tap sizes, fonts, focus and overflow and saves screenshots (`npm run design`) |
| `tests/e2e/` | End-to-end tests with a real Logto, PostgreSQL with `shortlink.sql` and fake users (`sh tests/run.sh`, needs Docker) |
| `docs/setup.md` | What the admin session does, once |
| `docs/data-map.md` | What the app receives, keeps and logs |

## Run it locally

```sh
cd apps/shortlink
npm ci
cp .env.example .env      # made-up values; a test Logto and a test PostgreSQL with shortlink.sql
npm run build
set -a; . ./.env; set +a; npm start
```

## Run the tests

```sh
cd apps/shortlink
npm ci
npm run check && npm test && npm run build
SCREENSHOTS=/tmp/shortlink-shots npm run design   # needs Chrome (or CHROME=<path>) and the build
sh tests/run.sh            # end-to-end, needs Docker
```

## Workflows

- `.github/workflows/shortlink-ci.yml`: lint (no secrets, exactly one
  secret in the deploy, the deploy keeps existing settings), unit tests,
  build, the design check (screenshots kept 14 days as
  `design-screenshots-shortlink`), end-to-end tests and an image scan, on
  pull requests that touch the app, `shortlink.sql`, the favicon, the
  official logo, the design foundation (`assets/ui`), the Logto settings or
  the Logto image; also weekly.
- `.github/workflows/shortlink-deploy.yml`: called by the release run
  ([docs/release.md](../../docs/release.md)) after a merge to `main` that
  changes what the image holds (`apps/shortlink` server, page, Dockerfile,
  packages or settings, or the favicon; not tests or docs), waits for
  `production` approval, then deploys to `ppi-ie-shortlink` with
  `--update-env-vars` and the one secret `SHORTLINK_CONFIG`. It stops if
  the service is missing; without `SHORTLINK_APP_ID` it warns and deploys
  (redirects only). It never creates the service or the secret and never
  makes the service public.

Related: [setup.md](docs/setup.md), [data-map.md](docs/data-map.md),
privacy notice [v1.7](../sso/docs/privacy-notice/v1.7.md),
[access rules](../platform/docs/access-rules.md), IT panel
[README](../it/README.md).
