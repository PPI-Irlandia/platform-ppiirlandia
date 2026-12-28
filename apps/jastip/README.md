# Jastip Market (`jastip.ppiirlandia.com`)

Members who travel between Ireland and another country offer to carry
items ("jasa titip"); other members find a jastip and contact the poster.
The board reviews each new post once, before it shows. UI in Bahasa
Indonesia. Every verified member (all 5 roles) can post and browse
(permission `app:jastip`); only the `board` can review (permission
`jastip:review` on its own API resource). Both are checked on the server
on every request, and again by the database.

```
anggota ──sign in (PKCE)──> sso.ppiirlandia.com (Logto)
   │   <── access token: aud=https://platform.ppiirlandia.com/apps, scope app:jastip
   │
   ├─ "Buka jastip": route, dates, fee, weight, details, contact ─ PUT /api/posts/<id> ──> ppi-ie-jastip ──role ppi_jastip──> Neon: schema jastip
   ├─ two ticks ─ POST .../submit ──> "Menunggu tinjauan"
   │                                    └──> Discord (board's private channel): one fixed line, no name, route or contact
   ├─ "Cari jastip": GET /api/market (no names, no contacts)
   ├─ "Hubungi": POST /api/market/<id>/contact ──> name + WhatsApp/email (20 a day; who contacted whom is not stored)
   └─ "Laporkan": POST /api/market/<id>/report ──> Discord: one fixed line

pengurus ──token for https://jastip.ppiirlandia.com/api, scope jastip:review
   ├─ GET /api/review ──> waiting (nearest "Terima barang sampai" first, "Segera" at 3 days or less), reported, changed
   ├─ POST .../decide: Perlu revisi / Ditolak (with a reason) / Disetujui
   ├─ POST .../takedown: "Turunkan" (final, with a reason; deletes the contact)
   └─ POST .../handled, .../seen: reports handled, changes seen
```

- **Flow:** Draf > Menunggu tinjauan > Perlu revisi / Ditolak / Disetujui
  (in the market) > Ditutup / Diturunkan, or "Selesai" once "Terima barang
  sampai" has passed. A reason (10 to 1000 characters) is required for
  Perlu revisi, Ditolak and Turunkan. A post waiting for review is locked;
  the poster can withdraw it ("Tarik kembali", back to Draf). **Nobody
  reviews their own post** (the database refuses it). The log keeps who
  decided what, why, and when (time set by the database).
- **Reviewed once.** Changes after approval show at once; the board sees
  each change (old and new value; for the contact only that it changed)
  under "Diubah" and can take the post down with a reason. "Sisa berat"
  has its own small form on a live post and shows its update time.
- **"Tutup jastip" is final.** The page asks first ("Tutup jastip ini?
  Kontak Anda langsung dihapus dan jastip tidak bisa dibuka lagi."); the
  contact is deleted and the name hidden at once. **"Turunkan" by the
  board is final too and also deletes the contact** (a rejected post's
  contact too).
- **Contact on request only.** The market list and a post's page never
  carry a contact. "Hubungi" returns the poster's name and WhatsApp number
  and/or email, with a WhatsApp link and a mailto link that both start the
  approved message (A, with the route and handover date filled in). Each
  member may open 20 contacts a day (Irish day); the database keeps only
  that number, never which post. The poster's own post is not counted.
- **The poster's name** is copied by the database from Logto at
  submission (`jastip.whoami`), never typed. A member without a name in
  Logto is sent to Pengaturan first (`no_name`).
- **Before sending**, two unticked boxes (the approved wording): customs
  and airline rules, and name and contact shown to signed-in members
  (consent, notice v1.11). Stored with the notice version and time on the
  post.
- **The safety text** (B, approved) is on every post's page and in the
  contact dialog. The GeoNames credit is in small text at the bottom of
  every page. No rules page and no other customs text (board decision).
- **Leaves the market at once** when the poster's account is deleted
  (database key) or suspended, or loses `app:jastip` (checked on every
  read, `jastip.member_ok`).
- **Cities** from GeoNames (CC BY 4.0): every city with 15,000 people or
  more, plus every place in Ireland with 1,000 or more, as a list in the
  image (`data/cities.tsv`, made by `scripts/make-cities.mjs`). Exactly one
  end of a route is in Ireland. Country names in Indonesian
  (`Intl.DisplayNames`).
- **Discord alerts** to the board's private channel (webhook in the
  secret), approved wording: "🧳 Ada jastip baru yang menunggu tinjauan:
  https://jastip.ppiirlandia.com/tinjauan" and "🚩 Ada laporan baru tentang
  jastip: https://jastip.ppiirlandia.com/tinjauan". No name, route,
  contact or post number; mentions are off. If Discord fails, the action
  stands (`alert_failed` in the log).
- **No payments, chat, ratings, photos or badges** (brief, G). Talks happen
  on WhatsApp or email, outside PPI systems.
- **The database decides what the app may do.** The role `ppi_jastip`
  reads no table directly; it reads and changes them only through the
  functions in [`jastip.sql`](../sso/sql/jastip.sql). Each checks the
  account ID it is given, so even a bug cannot let anyone edit someone
  else's post, see a contact without counting it, or review their own post.
- **Sign-in** as in every PPI member app
  ([sign-in](../platform/docs/sign-in.md), `web/signin.js`). The server
  checks the token on every API call (issuer, audience, client ID =
  `JASTIP_APP_ID`, scope `app:jastip` or `jastip:review`). The review
  pages use the token for the second resource; Logto puts `jastip:review`
  in it only for board members.
- **Messages next to the button** (lesson from Tulis Artikel): every
  error and success shows under the button that caused it, with the field
  messages under each field (2 px danger border). Every list shows real
  dates ("5 Februari 2027"; times as "27 Des 2026, 21.28", Irish time).
- **Design** through the shared foundation in [`assets/ui/`](../../assets/ui)
  (tokens, self-hosted fonts, light and dark mode, Lucide icons). Works at
  360 px and by keyboard. `web/style.css` uses only its tokens
  (`tests/unit/design.test.js`).
- **Logs** carry event names, post numbers and error codes only, never a
  name, contact, route, details, account ID, token or IP address (GDPR-07).
  Cloud Run's request log is excluded (docs/setup.md).
- **Kept:** see [docs/data-map.md](docs/data-map.md) (privacy notice
  [v1.11](../sso/docs/privacy-notice/v1.11.md) section 6; the daily
  clean-up in [`purge-role.sql`](../sso/sql/purge-role.sql)).

## Rules

- **Route:** "Dari" and "Ke" from the city list; one in Ireland, the other
  outside it.
- **Dates:** "Terima barang sampai" (the last day the poster takes items)
  and "Barang diserahkan" (handover), not before today, at most 12 months
  ahead; handover not before "Terima barang sampai".
- **Fee:** EUR (up to 10,000, cents allowed) or IDR (up to 100,000,000,
  whole rupiah), per kg, per item or in total.
- **Weight:** maximum 0.5 to 100 kg in steps of 0.5; "Sisa berat" 0 to the
  maximum (empty = the maximum).
- **Details:** up to 1000 characters (optional).
- **Contact:** a WhatsApp number with country code (`+353871234567`)
  and/or an email; at least one.
- **Per poster:** at most 5 drafts (Perlu revisi included) and 3 open
  posts (waiting or in the market); saves at most one every 3 s after a
  burst of 3.
- **Per member:** 20 contacts and 5 reports a day; one report per post;
  no report on one's own post. Report reasons: prohibited items, scam,
  wrong information, other; a note up to 500 characters.
- **Two tabs** cannot overwrite each other unseen (a revision number; the
  second save gets "changed").
- **Delete:** a draft, a rejected, closed or removed post, or one whose
  date passed. An open post is closed first.

## Known limits

- The database (Neon) sleeps when idle; the first request after a quiet
  time can take a few seconds.
- At most 1 instance runs (the database role allows 3 connections; one
  instance uses 2). The save limit lives in that instance's memory.
- The city list is fixed in the image; a new GeoNames list needs a pull
  request (`scripts/make-cities.mjs`).

## API (all need an access token)

Members (`app:jastip`):

- `GET /api/me`: `{name}`, the caller's own name from Logto.
- `GET /api/cities?q=<text>`: `{cities: [...]}`, at most 10 matches.
- `GET /api/market`: `{posts: [...]}`, posts in the market, nearest
  "Terima barang sampai" first, never a name or contact.
- `GET /api/market/<id>`: one post with the poster's name, no contact.
- `POST /api/market/<id>/contact`: `{name, whatsapp, email, left}`
  (`left`: contacts left today, null for one's own post).
- `POST /api/market/<id>/report` `{reason, note}`.
- `GET /api/posts`: the caller's own posts. `POST /api/posts` (the fields):
  a new draft, `201 {id}`.
- `GET /api/posts/<id>`, `PUT /api/posts/<id>` `{rev, from, to (city IDs),
  receiveBy, handover, fee: {amount, currency, unit}, maxKg, leftKg,
  details, whatsapp, email}`: `{rev}`. `DELETE /api/posts/<id>`.
- `POST /api/posts/<id>/submit` `{rev, customs, consent}` (both `true`),
  `/withdraw`, `/close`, `/left` `{leftKg}`.

Review (`jastip:review`, board only):

- `GET /api/review`: `{waiting, reported, changed}`.
- `GET /api/review/<id>`: the post, whether it has a WhatsApp number or an
  email (never the contact), changes, reports (never the reporter), the log
  and the poster's earlier posts.
- `POST /api/review/<id>/decide` `{decision: revision | rejected |
  approved, reason}`; `/takedown` `{reason}`; `/handled`; `/seen`.

Errors: `400 bad_request` (with `reason`), `invalid` (with `fields`);
`401 unauthorized`; `403 forbidden`, `wrong_origin`, `no_account`,
`own_post`; `404 not_found`; `405 method_not_allowed`; `409 changed`,
`wrong_state`, `no_name`, `already_reported`; `413 too_large`; `415
json_only`; `429 too_fast`, `draft_limit`, `open_limit`, `contact_limit`,
`report_limit`; `500 server_error`; `503 not_ready` (no `JASTIP_APP_ID`
yet), `sign_in_unavailable`.

## Folders

- `web/`: the page. `labels.js` (all words; `APPROVED` holds the texts the
  IT lead approved word for word), `rules.js` (the field rules, shared with
  the server), `format.js` (dates, money, weights, the WhatsApp and email
  links), `signin.js`, `main.js` (built into `dist/app.js`), `index.html`,
  `style.css`, `icons/` (unchanged `lucide-static` files, ISC licence).
- `server/`: Node server (no framework). `settings.js`, `auth.js` (token
  checks), `jastip.js` (rules and order of checks), `cities.js` (the city
  list), `discord.js` (the alerts), `store.js` (all SQL), `assets.js`,
  `server.js` (routes and security headers), `index.js`.
- `data/cities.tsv`: the city list (GeoNames, CC BY 4.0).
  `scripts/make-cities.mjs` makes it.
- `deploy/env.yaml`: plain Cloud Run settings. The deploy adds them with
  update, so `JASTIP_APP_ID` stays.
- `tests/unit/`: unit tests with a fake Logto, store and Discord
  (`npm test`).
- `tests/db/`: the SQL functions, rights and retention on a real
  PostgreSQL (`npm run test:db`, needs `JASTIP_TEST_DB`).
- `tests/e2e/`: end-to-end tests with a real Logto, PostgreSQL with
  `jastip.sql` and a fake Discord (`sh tests/run.sh`, needs Docker).
  `screens.mjs` fills in and changes every field in headless Chrome at
  360 px and 1280 px, in light and dark mode, and takes the screens.
- `docs/setup.md`: what the admin session does, once.
- `docs/data-map.md`: what the app receives, keeps and logs.

## Run it locally

```sh
cd apps/jastip
npm ci
cp .env.example .env      # made-up values; a test Logto, a test PostgreSQL with jastip.sql
node tests/e2e/fakes.mjs &   # a fake Discord on localhost
npm run build
set -a; . ./.env; set +a; npm start
```

## Run the tests

```sh
cd apps/jastip
npm ci
npm run check && npm test && npm run build
JASTIP_TEST_DB=postgresql://postgres@localhost:5432/postgres npm run test:db   # a throwaway PostgreSQL 17
sh tests/run.sh            # end-to-end, needs Docker
```

## Workflows

- `.github/workflows/jastip-ci.yml`: lint, unit tests, build, the database
  tests on PostgreSQL 17, end-to-end tests with a fake Discord and an image
  scan, on pull requests that touch the app, `jastip.sql`, the backup or
  clean-up roles, the logos, the Logto settings or the Logto image; also
  weekly.
- `.github/workflows/jastip-deploy.yml`: called by the release run
  ([docs/release.md](../../docs/release.md)) after a merge to `main` that
  changes what the image holds (not tests or docs), waits for `production`
  approval, then deploys to `ppi-ie-jastip` with `--update-env-vars` and
  the one secret `JASTIP_CONFIG`. It stops if the service is missing;
  without `JASTIP_APP_ID` it warns and deploys (the page loads, sign-in
  waits). It never creates the service or the secret and never makes the
  service public.

Related: [setup.md](docs/setup.md), [data-map.md](docs/data-map.md),
privacy notice [v1.11](../sso/docs/privacy-notice/v1.11.md),
[access rules](../platform/docs/access-rules.md).
