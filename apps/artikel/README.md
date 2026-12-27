# Tulis Artikel (`artikel.ppiirlandia.com`)

Members write articles for the PPI Irlandia website; the board reviews
them before they go live. UI in Bahasa Indonesia. Every verified member
(all 5 roles) can write (permission `app:artikel`); only the `board` can
review (permission `artikel:review` on its own API resource). Both are
checked on the server on every request, and again by the database.

```
anggota ──sign in (PKCE)──> sso.ppiirlandia.com (Logto)
   │   <── access token: aud=https://platform.ppiirlandia.com/apps, scope app:artikel
   │
   ├─ writes (editor, autosave) ─ PUT /api/articles/<id> ──> ppi-ie-artikel ──role ppi_artikel──> Neon: schema artikel
   ├─ photos: resized in the browser ─ POST .../images ──> ppi-ie-artikel ──metadata token──> bucket ppi-ie-artikel-images
   └─ name choice + 3 ticks ─ POST .../submit ──> "Menunggu tinjauan"
                                    └──> Discord (board's private channel): one fixed line, no name or title

pengurus ──token for https://artikel.ppiirlandia.com/api, scope artikel:review
   ├─ GET /api/review ──> the article, the real writer (also when "Anonim"), the log
   ├─ POST .../decide: Perlu revisi / Ditolak (with a reason) / Disetujui
   ├─ POST .../fix: a small typo fix (both versions kept, the writer sees it)
   └─ POST .../publish: "Tayang", only when WEBSITE_LIVE is true (off until the website exists)

GitHub Actions (daily) ──OIDC token──> POST /jobs/cleanup: deletes removed photos from the bucket
```

- **Flow:** Draf > Menunggu tinjauan > Perlu revisi / Ditolak / Disetujui
  > Tayang. A reason (10 to 1000 characters) is required for Perlu revisi
  and Ditolak. An article waiting for review is locked; the writer can
  withdraw it ("Tarik kembali", back to Draf). Every submission is a fixed
  version. Editing an approved or live article makes a new draft that
  needs a new review; the live version stays until the new one is
  approved. **Nobody reviews their own article** (the database refuses
  it). The log keeps who decided what, why, and when (time set by the
  database).
- **Editor like a word processor** (Tiptap 3.35.3, pinned and bundled; no
  CDN): paragraph style (Teks biasa, Judul, Subjudul), bold, italic,
  underline, bullet and numbered list, quote, link, align left, centre,
  right, table (add or remove rows and columns), image with alt text and
  caption, undo and redo. On phones the toolbar scrolls sideways.
  **Autosave** 3 s after typing stops and when the page is hidden.
- **Structured content, never HTML.** The editor saves JSON (Tiptap's
  document). The server checks it again with the same rules
  ([`web/content.js`](web/content.js)): only paragraph, heading (H2, H3),
  lists, quote, table (no merged cells), figure (photo ID, alt, caption),
  line break; bold, italic, underline and links (`https`, `http`,
  `mailto`); alignment on paragraphs and headings only. Anything else is
  refused, not cleaned. The future website renders the JSON in its own
  design; this app renders it with DOM calls only (no `innerHTML`).
- **Strict CSP:** scripts, styles, fonts and images only from this site
  (photos as `blob:`), Logto for tokens. Tiptap's injected CSS is off and
  alignment is a class, so no inline style is ever needed.
- **Photos:** JPG, PNG or WebP. The browser resizes them to at most
  1600 px and draws them again, which drops EXIF and location. The server
  does not trust that: it reads the file's structure and refuses any file
  with metadata, a wrong type, over 2 MB or over 1600 px
  ([`server/images.js`](server/images.js)). At most 10 per article (cover
  included); alt text is required. Names are 128-bit random IDs; the
  original file name is never sent. The bucket is private; photos reach
  only signed-in people who may see the article, through the app.
- **Writer's name** (notice v1.10, consent), chosen before submitting,
  nothing preselected, with a preview: "Nama saja", "Nama, universitas,
  dan jenjang studi" or "Anonim" (shown as "Anggota PPI Irlandia"). The
  values come from the member's PPI data (`artikel.whoami`: the name from
  Logto, university and level from `ppi.members`), never typed, and are
  copied to the article by the database. Option 2 is off with a link to
  Pengaturan when university or level is missing. Only the writer can
  change the choice, at any time, without a new review; switching to
  Anonim erases the copied name, university and level at once, also after
  Tayang. The board always sees the real writer, labelled "Anonim".
- **Before submitting**, three unticked boxes (own work, right to use the
  photos, people in the photos agree), stored with the version and time.
- **Typo fixes by the board:** only while waiting, text only, at most 200
  characters changed, no photos or structure. Both versions are kept; the
  writer sees the change marked word by word. Anything bigger is Perlu
  revisi.
- **Discord alert** on submit, to the board's private channel (webhook in
  the secret): "📝 Ada artikel baru yang menunggu tinjauan:
  https://artikel.ppiirlandia.com/tinjauan". No name, title or category;
  mentions are off. If Discord fails, the article is sent anyway.
- **Notice in the app** from one setting, `WEBSITE_LIVE` in
  [`deploy/env.yaml`](deploy/env.yaml) (`"false"` until the website
  exists): shows the approved text for each value. While false, the server
  refuses "Tayang" too, not only the button.
- **The database decides what the app may do.** The role `ppi_artikel`
  reads the artikel tables and changes them only through the functions in
  [`artikel.sql`](../sso/sql/artikel.sql). Each checks the account ID it is
  given, so even a bug cannot let anyone edit someone else's article or
  review their own. No access to Logto's tables or `ppi` except the
  caller's own name, university and level through `artikel.whoami`.
- **Account deleted:** unpublished articles (approved ones too) and their
  photos are deleted; live ones stay as "Anggota PPI Irlandia", without
  name, university or level (database triggers).
- **Website feed (later):** the view `artikel.feed` holds only live
  articles, a random public ID, and for an anonymous writer only
  "Anggota PPI Irlandia" (never an account ID, name, university or level).
  No role can read it yet; `tests/db/` checks it on a real PostgreSQL.
- **Sign-in** as in every PPI member app
  ([sign-in](../platform/docs/sign-in.md), `web/signin.js`). The server
  checks the token on every API call (issuer, audience, client ID =
  `ARTIKEL_APP_ID`, scope `app:artikel` or `artikel:review`). The review
  pages use the token for the second resource; Logto puts
  `artikel:review` in it only for board members.
- **Design** through the shared foundation in [`assets/ui/`](../../assets/ui)
  (tokens, self-hosted fonts, light and dark mode). `web/style.css` uses
  only its tokens (`tests/unit/design.test.js`).
- **Logs** carry event names, article numbers and error codes only, never
  a title, text, name, account ID, token, photo name or IP address
  (GDPR-07). Cloud Run's request log is excluded (docs/setup.md).
- **Kept:** see [docs/data-map.md](docs/data-map.md) (privacy notice
  [v1.10](../sso/docs/privacy-notice/v1.10.md) section 6; the daily
  clean-up in [`purge-role.sql`](../sso/sql/purge-role.sql)).

## Rules

- **Title** 5 to 120 characters, **summary** 20 to 300, **category** one of
  Berita, Opini, Pengalaman Studi, Tips & Info, Budaya, Acara, **language**
  Bahasa Indonesia or English, **cover** one of the article's photos
  (optional). Drafts may be unfinished; all of it is needed to submit.
- **Text** up to 30,000 characters (200 KB of JSON); tables up to 8 columns
  and 30 rows; lists nested 4 deep at most.
- **Per writer:** at most 10 drafts (Perlu revisi included) and 3 waiting
  for review; saves at most one every 3 s after a burst of 3.
- **Two tabs** cannot overwrite each other unseen (a revision number; the
  second save gets "changed").
- **Delete:** the writer can delete their article in any state, live ones
  included (they go off the website).
- **Take down:** the writer at any time ("Turunkan dari website"), the board only with a
  reason.
- **Typo fix** by the board ("Perbaiki salah ketik"): words only, at most
  200 characters changed, no new or joined lines, no format or link change,
  pasted as plain text. The form warns as soon as a change breaks this and
  switches "Simpan perbaikan" off; "Kirim kembali ke penulis" prepares a
  "Perlu revisi" decision instead. The server checks the same rule.
- **Page width:** 720 px for reading; from 1024 px the writer's editor and
  the typo-fix form get about 1100 px, and the text box starts at 60% of
  the screen height (at least 16rem) and can be made taller by its corner.

## Known limits

- "Tayang" stays off until the website exists (`WEBSITE_LIVE`).
- The database (Neon) sleeps when idle; the first request after a quiet
  time can take a few seconds.
- At most 1 instance runs (the database role allows 3 connections; one
  instance uses 2).
- Removed photos leave the bucket right after the action, or with the
  daily job (`artikel-cleanup.yml`) if that failed. Google keeps them 7
  more days (soft delete).

## API (all need an access token)

Writing (`app:artikel`):

- `GET /api/me`: `{name, university, level, options: {name, full},
  websiteLive}`, the caller's own name options.
- `GET /api/articles`: `{articles: [...]}`, the caller's own, with
  `deleteOn` for old drafts and `sent` (when last sent for review, or
  null).
- `POST /api/articles` `{language}`: a new draft; `{id}`.
- `GET /api/articles/<id>`, `PUT /api/articles/<id>` `{rev, title, summary,
  category, language, cover, content}` (JSON, max. 256 KB): `{rev}`.
- `DELETE /api/articles/<id>`: deletes it.
- `POST /api/articles/<id>/submit` `{rev, byline, nameConsent, ownWork,
  photoRights, peopleAgree}`.
- `POST /api/articles/<id>/withdraw`, `/reopen`, `/unpublish`.
- `POST /api/articles/<id>/byline` `{byline, nameConsent}`: at any time.
- `POST /api/articles/<id>/images` (the body is the file, `image/jpeg`,
  `image/png` or `image/webp`, max. 2 MB): `{id, mime, width, height}`.
- `GET /api/images/<photo>`: a photo of the caller's own article.

Review (`artikel:review`, board only):

- `GET /api/review`, `GET /api/review/<id>` (with the real writer and the
  log).
- `POST /api/review/<id>/decide` `{version, decision: revision | rejected
  | approved, reason}`.
- `POST /api/review/<id>/fix` `{version, title, summary, content}`; too
  big: `400 fix_too_big` `{limit, reason: size | structure}` (the log keeps
  the reason, never the text).
- `POST /api/review/<id>/publish`, `POST /api/review/<id>/takedown`
  `{reason}`.
- `GET /api/review/images/<photo>`.

Job: `POST /jobs/cleanup` with a GitHub Actions OIDC token (audience
`https://artikel.ppiirlandia.com`, this repository, `main`, the workflow
`artikel-cleanup.yml`, a schedule or manual run): `{deleted}`.

Errors: `400 bad_request` (with `reason`), `bad_content` (with `reason`),
`bad_image` (with `reason`), `fix_too_big`; `401 unauthorized`; `403
forbidden`, `wrong_origin`, `no_account`, `own_article`; `404 not_found`;
`405 method_not_allowed`; `409 changed`, `wrong_state`,
`byline_unavailable`, `website_not_live`; `413 too_large`; `415
json_only`, `image_only`; `429 limit`, `too_fast`; `500 server_error`;
`503 not_ready` (no `ARTIKEL_APP_ID` yet), `sign_in_unavailable`,
`storage_unavailable`.

## Folders

- `web/`: the page. `labels.js` (all words), `content.js` (the content
  rules and limits, shared with the server), `schema.js` and `editor.js`
  (Tiptap), `render.js` (JSON to DOM), `diff.js` (the word-by-word typo
  fix view), `images.js` (resize in the browser), `signin.js`, `main.js`
  (built into `dist/app.js`), `index.html`, `style.css`, `icons/` (the
  toolbar's icons: unchanged `lucide-static` 1.96.0 files, ISC licence).
- `server/`: Node server (no framework). `settings.js`, `auth.js` (token
  checks, GitHub's OIDC token for the job), `articles.js` (rules),
  `images.js` (photo checks), `gcs.js` (the bucket), `discord.js` (the
  alert), `store.js` (all SQL), `assets.js`, `server.js` (routes and
  security headers), `index.js`.
- `deploy/env.yaml`: plain Cloud Run settings. The deploy adds them with
  update, so `ARTIKEL_APP_ID` stays.
- `tests/unit/`: unit tests with a fake Logto, store, bucket and Discord
  (`npm test`).
- `tests/db/`: the SQL functions, rights, retention and the feed on a real
  PostgreSQL (`npm run test:db`, needs `ARTIKEL_TEST_DB`).
- `tests/e2e/`: end-to-end tests with a real Logto, PostgreSQL with
  `artikel.sql`, a fake bucket and a fake Discord (`sh tests/run.sh`,
  needs Docker). `screens.mjs` takes the screens in headless Chrome.
- `docs/setup.md`: what the admin session does, once.
- `docs/data-map.md`: what the app receives, keeps and logs.

## Run it locally

```sh
cd apps/artikel
npm ci
cp .env.example .env      # made-up values; a test Logto, a test PostgreSQL with artikel.sql
node tests/e2e/fakes.mjs &   # a fake bucket, metadata server and Discord on localhost
npm run build
set -a; . ./.env; set +a; npm start
```

## Run the tests

```sh
cd apps/artikel
npm ci
npm run check && npm test && npm run build
ARTIKEL_TEST_DB=postgresql://postgres@localhost:5432/postgres npm run test:db   # a throwaway PostgreSQL 17
sh tests/run.sh            # end-to-end, needs Docker
```

## Workflows

- `.github/workflows/artikel-ci.yml`: lint, unit tests, build, the
  database tests on PostgreSQL 17, end-to-end tests with fakes and an
  image scan, on pull requests that touch the app, `artikel.sql`, the
  backup or clean-up roles, the logos, the Logto settings or the Logto
  image; also weekly.
- `.github/workflows/artikel-deploy.yml`: called by the release run
  ([docs/release.md](../../docs/release.md)) after a merge to `main` that
  changes what the image holds (not tests or docs), waits for `production`
  approval, then deploys to `ppi-ie-artikel` with `--update-env-vars` and
  the one secret `ARTIKEL_CONFIG`. It stops if the service is missing;
  without `ARTIKEL_APP_ID` it warns and deploys (the page loads, sign-in
  waits). It never creates the service, the bucket or the secret and never
  makes the service public.
- `.github/workflows/artikel-cleanup.yml`: daily at 04:17 UTC (and Run
  workflow), from `main` only: asks the app to delete removed photos from
  the bucket, signed with GitHub's own OIDC token. No secret, no approval,
  no deploy.

Related: [setup.md](docs/setup.md), [data-map.md](docs/data-map.md),
privacy notice [v1.10](../sso/docs/privacy-notice/v1.10.md),
[access rules](../platform/docs/access-rules.md).
