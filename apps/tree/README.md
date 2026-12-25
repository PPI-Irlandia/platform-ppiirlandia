# Link pages (`tree.ppiirlandia.com`)

Members make one public link page each (`tree.ppiirlandia.com/<handle>`):
a display name, a short bio, one of the 10 PPI 8-bit logos and up to 20
links. Members IT assigns to an organisation name also edit that page
(for example `tree.ppiirlandia.com/ppi-dublin`), marked "Halaman resmi PPI
Irlandia". UI in Bahasa Indonesia. Every role can use it (permission
`app:tree`); accounts waiting for verification cannot. Opening a page needs
no sign-in.

```
visitor ──GET /<handle>──> ppi-ie-tree ──> the page, built on the server, no JavaScript
   │                          ├ old handle (90 days) ──302──> /<new handle>
   │                          └ unknown, hidden or a system name ──> 404 "Halaman tidak ditemukan."
   └──GET /go/<id>──────────> ppi-ie-tree ──302──> the link (clicks + 1, a number only; no IP, no log line)

member ──sign in (PKCE)──> sso.ppiirlandia.com (Logto)
   │   <── access token: aud=https://platform.ppiirlandia.com/apps, scope app:tree
   └──/api/... (Bearer token)──> ppi-ie-tree ──role ppi_tree──> Neon: tree.names, tree.pages, tree.links
                                                  IT panel (apps/it) ──> hide / show pages, reserve and assign names
```

- **Stored on the server** (the SSO database, schema `tree`, made by
  [`apps/sso/sql/tree.sql`](../sso/sql/tree.sql)): every taken name, the
  pages (owner or assignee account ID, display name, bio, logo, consent
  version and time, handle change time, hidden time and reason) and their
  links (title, link, click count). Privacy notice
  [v1.8](../sso/docs/privacy-notice/v1.8.md); details in
  [docs/data-map.md](docs/data-map.md).
- **Personal pages need consent.** The box "Saya setuju ..." starts
  unticked; the first save needs it, and the database stores the notice
  version (`1.8`) and the time. Deleting the page withdraws it (GDPR-02).
- **Organisation pages belong to PPI Irlandia.** IT reserves the name in
  the IT panel ("Nama dicadangkan") and may assign one member to it. That
  member makes, edits or deletes the content; the name stays reserved
  until IT deletes it. No consent is stored for them.
- **The database decides what the app may do.** The role `ppi_tree` reads
  the three tables and changes pages only through `tree.save_page`,
  `tree.change_handle`, `tree.delete_page` and `tree.count_click`. Each
  function checks the account ID it is given, so even a bug in the app
  cannot change another member's page. It cannot hide or show pages,
  reserve or assign names (the IT panel's rights) or reach Logto's tables.
  Triggers keep names, owners and kinds fixed.
- **The server decides access.** Every API call checks the token (issuer,
  audience, client ID = `TREE_APP_ID`, scope `app:tree`).
- **Public pages run no script.** They are plain HTML from the server with
  a Content-Security-Policy that has no `script-src`; every member value is
  escaped. Links go through `/go/<id>`, so the linked site never sees which
  page sent the visitor (`Referrer-Policy: no-referrer`).
- **Sign-in** as in every PPI member app
  ([sign-in](../platform/docs/sign-in.md), `web/signin.js`).
- **Design.** The editor and the public pages follow the board's design
  guideline through the shared foundation in [`assets/ui/`](../../assets/ui)
  (tokens, self-hosted fonts, components, light and dark mode), served at
  `/ui/ppi.css`, `/ui/theme.js`, `/ui/fonts/<name>.woff2` and
  `/ui/icons/<name>.svg`. `web/style.css` and `web/page.css` use only its
  tokens and spacing scale (`tests/unit/design.test.js`). The editor's
  header and the public pages' footer show the official logo
  (`assets/brand/ppi-logo-main.svg`, at `/brand/ppi-logo-main.svg`, 40 px
  high; the footer logo links to `PLATFORM_URL`); the member's 8-bit logo
  stays on their page. The server reads these files from fixed lists at
  start and refuses to start if a font differs from
  `assets/ui/fonts/SHA256SUMS` or the logo from the board's file
  (`server/assets.js`). The editor's theme button keeps the choice in this
  browser only (`ppi:theme`, [docs/data-map.md](docs/data-map.md)); the
  public pages run no script and follow the device's light or dark setting.
- **Logs** carry event names and fixed reasons only, never a name, a text,
  a link, an account ID, a token or an IP address (GDPR-07). Visits write no
  log line. Cloud Run's request log is excluded (docs/setup.md).

## Rules for pages

- **Handle:** 3-30 characters (a-z, 0-9, `-`, not at the start or end).
  First come, first served. The 38 system names (`admin`, `api`,
  `callback`, `login`, `tree`, ... in [`server/names.js`](server/names.js),
  the same list as in `tree.sql`) and reserved organisation names cannot be
  taken. Names are lower case; `/Budi` opens `/budi`.
- **Changing the handle:** at most once in 30 days. The old handle forwards
  (302) to the new one for 90 days and nobody else can take it; its owner
  can take it back. After 90 days it stops forwarding and is free (the
  daily clean-up in `purge-role.sql` deletes the row).
- **Display name** 1-50 characters, **bio** up to 160 (line breaks kept),
  **logo** one of `coral`, `tangerine`, `sunshine`, `lime`, `mint`, `teal`,
  `indigo`, `violet`, `magenta`, `pink`.
- **Links:** up to 20, each a title (1-80 characters) and an `http://` or
  `https://` link (max. 500 characters, no user name or password, not
  `tree.ppiirlandia.com` itself). Editing a link keeps its click count;
  changing where it goes starts the count again.
- **Deleting:** "Hapus halaman" deletes a personal page with its links,
  handle and old handles; all names are free at once. For an organisation
  page it deletes the content; the name stays reserved.
- **Hidden by IT** (IT panel, tab "Halaman tree", with a reason; logged in
  the change log): visitors get the 404 page and its links stop; the member
  sees the notice and the reason in the editor and can still edit, export
  or delete the page, but not show it again.
- **Account deleted in Logto:** the personal page, its links and handles go
  at once (foreign key `on delete cascade`). An organisation page stays;
  only the assignee is removed and IT assigns it again.

## Known limits

- Each running instance keeps a public page for up to 60 seconds. A save,
  handle change or delete in the editor shows at once; IT hiding or showing
  a page, and an account deletion, show within 60 seconds.
- The database (Neon) sleeps when idle; the first visit after a quiet time
  can take a few seconds.

## API (all need the member's access token)

- `GET /api/me`: `200 {personal, org:[{name, page}], oldHandles:[{name, blockedUntil}]}`.
  `personal` and each `page` have `id, name, kind, displayName, bio, logo,
  consentVersion, consentAt, handleChangedAt, createdAt, updatedAt, hidden,
  hiddenAt, hiddenReason, links:[{id, title, url, clicks}]`.
- `PUT /api/pages/<name>` `{displayName, bio, logo, links:[{id?, title, url}], consent?}`
  (JSON, max. 32 KB): creates or saves the personal page or an assigned
  organisation page; `200` with the same answer as `/api/me`. Errors:
  `400 consent_missing`, `invalid_page` (with `field` and `reason`),
  `invalid_name`, `bad_request`, `too_many_links`; `409 name_taken`,
  `name_system`, `has_page`; `413 too_large`; `415 json_only`.
- `POST /api/handle` `{name}`: changes the personal page's handle; `200` as
  `/api/me`. Errors: `409 too_soon`, `name_taken`, `name_system`; `404 no_page`;
  `400 invalid_name`, `bad_request`.
- `DELETE /api/pages/<name>`: `200` as `/api/me`; `404 not_found` (no such
  page, or not the member's).
- `GET /api/export`: "Unduh data (JSON)", everything the tree keeps about
  the account, as the download `ppi-tree-data.json` (GDPR-10).

Also `401 unauthorized` (no or wrong token), `403 forbidden` (no
`app:tree`), `403 wrong_origin` (PUT, POST or DELETE from another site),
`503 not_ready` (no `TREE_APP_ID` yet) and `503 sign_in_unavailable` (Logto
down).

## Folders

- `web/`: the editor and the public pages' parts. `labels.js` (all words),
  `rules.js` (page rules, shared with the server), `main.js` (sign-in and
  the editor, built into `dist/app.js`), `index.html` and `style.css` (the
  editor), `page.css` (public pages), `not-found.html` (the 404 page).
- `server/`: Node server (no framework). `settings.js`, `auth.js` (token
  check), `names.js` (system names), `pages.js` (rules and database
  answers), `render.js` (public page HTML), `store.js` (all SQL),
  `assets.js` (the design files and the official logo, checked at start),
  `server.js` (routes, cache and security headers).
- `deploy/env.yaml`: plain Cloud Run settings. The deploy adds them with
  update, so `TREE_APP_ID` stays.
- `tests/unit/`: unit tests with a fake Logto and a fake store (`npm test`).
- `tests/e2e/`: end-to-end tests with a real Logto, PostgreSQL with
  `tree.sql` and fake users (`sh tests/run.sh`, needs Docker).
  `screens.mjs` takes every screen in headless Chrome at 360, 768 and
  1280 px in both themes (skipped without Chrome; screenshots go to
  `$SCREENSHOTS`, and the CI run keeps them as `design-screenshots-tree`).
- `docs/setup.md`: what the admin session does, once.
- `docs/data-map.md`: what the app receives, keeps and logs.

## Run it locally

```sh
cd apps/tree
npm ci
cp .env.example .env      # made-up values; a test Logto and a test PostgreSQL with tree.sql
npm run build
set -a; . ./.env; set +a; npm start
```

## Run the tests

```sh
cd apps/tree
npm ci
npm run check && npm test && npm run build
sh tests/run.sh            # end-to-end, needs Docker
```

## Workflows

- `.github/workflows/tree-ci.yml`: lint (no secrets, exactly one secret in
  the deploy, the deploy keeps existing settings), unit tests, build,
  end-to-end tests and an image scan, on pull requests that touch the app,
  `tree.sql`, the PPI logos, the Logto settings or the Logto image; also
  weekly.
- `.github/workflows/tree-deploy.yml`: called by the release run
  ([docs/release.md](../../docs/release.md)) after a merge to `main` that
  changes what the image holds (server, pages, Dockerfile, packages or
  settings, or the logos; not tests or docs), waits for `production`
  approval, then deploys to `ppi-ie-tree` with `--update-env-vars` and the
  one secret `TREE_CONFIG`. It stops if the service is missing; without
  `TREE_APP_ID` it warns and deploys (public pages only). It never creates
  the service or the secret and never makes the service public.

Related: [setup.md](docs/setup.md), [data-map.md](docs/data-map.md),
privacy notice [v1.8](../sso/docs/privacy-notice/v1.8.md),
[access rules](../platform/docs/access-rules.md), IT panel
[README](../it/README.md).
