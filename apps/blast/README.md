# Blast Mail (`blast.ppiirlandia.com`)

The board and the IT team send announcements, event invitations and
newsletters by email: **one email to each person**, never one email to a
group (no shared To, CC or BCC). UI in Bahasa Indonesia. Only the roles
`board` and `it` can use it (permission `app:blast`, checked on the server
on every request).

```
pengurus ──sign in (PKCE)──> sso.ppiirlandia.com (Logto)
   │   <── access token: aud=https://platform.ppiirlandia.com/apps, scope app:blast
   │
   ├─ writes the email (editor), pastes recipients, picks a CSV (read in the browser)
   │  or picks active members: POST /api/members ──> blast.active_members (logged)
   ├─ PUT /api/blasts/<id> ──> ppi-ie-blast ──role ppi_blast──> Neon: blast.blasts, blast.recipients
   ├─ Pratinjau / Kirim email tes (to their own sign-in address)
   ├─ types the recipient count ──> POST /confirm (the draft is locked)
   └─ POST /batch, again and again (10 people each) ──> ppi-ie-blast
                                   │ one message per person
                                   └──SMTP, port 587, TLS──> smtp-relay.brevo.com ──> the person's inbox
```

- **Sent means accepted by Brevo's SMTP server.** The page says so:
  "Terkirim = diterima server pengirim, namun belum tentu sampai di kotak
  masuk". The app never learns whether an email arrived, was opened or was
  clicked.
- **Never twice to one person in a blast.** Each address is in a blast once
  (primary key), the database hands each person to one batch only
  (`blast.claim` locks the blast), and a person whose result is not known
  ("Belum pasti": the connection dropped after the message was handed over)
  is never sent again, only skipped. Only people Brevo refused ("Gagal")
  can be tried again.
- **200 blast emails a day for everyone together** (Dublin calendar day,
  test emails included), counted in the database. Brevo allows 300; 100 stay
  for the sign-in codes. A larger list stops at the limit ("Kuota hari ini
  habis, lanjutkan besok") and continues the next day with "Lanjutkan".
- **The browser drives the sending.** Each batch is one request of at most
  10 people (about 45 seconds at most), so Cloud Run's request time is never
  reached; the page shows the live percentage, sent, failed and uncertain,
  with "Jeda" and "Lanjutkan". Closing the page pauses the blast; anyone in
  the board or IT can continue it later from "Riwayat".
- **Editor like a word processor.** One frame with the toolbar on top: a
  paragraph style box ("Teks biasa" or "Judul"), then icon buttons in groups
  (bold, italic; bullet list, numbered list, quote; link, remove link; undo,
  redo), each with a name and a tooltip. It offers only what an email keeps:
  no fonts, colours, sizes or alignment, which Gmail and Outlook would drop.
- **No HTML from the browser reaches an email.** The editor (Squire) turns
  the text into plain data ("blocks": paragraphs, headings, quotes, lists,
  bold, italic, links); the server checks them again and builds the email's
  HTML and plain-text version itself, escaping every text
  ([`server/email.js`](server/email.js), [`web/blocks.js`](web/blocks.js)).
  No images, styles, scripts or tracking pixels can be added. Links must be
  `https://`, `http://` or `mailto:`.
- **{nama} greets each person by name.** "Sisipkan nama" in the toolbar puts it
  at the cursor; typing it works too. The server fills it in for each person
  when it sends ([`web/nama.js`](web/nama.js)), as plain text that is escaped
  like the rest; without a name it becomes "Sahabat PPI". Only in the body:
  in the subject, in links and for any other `{...}` the page warns that it is
  sent as written. The preview uses the first recipient, the test email the
  sender. An email without {nama} is the same as before.
- **"Pilih dari Anggota Aktif".** Pick recipients from the active members, with
  a search, a filter (Semua, Mahasiswa, Alumni) and "Pilih semua" (everyone
  the search and filter show). Active: verified by IT, status `active`, with a
  role, not suspended, not on the stop list. It shows the name and sign-in
  email only, loads when it is opened, and every opening is written down
  (account ID and time, 1 year).
- **No attachments.** The note under the editor tells senders to share a
  Google Drive link (shortened with Link Pendek, `s.ppiirlandia.com`).
- **Templates:** "Template PPI" (Opsi 1, Opsi 2, Opsi 3: the official logo
  as a PNG and "Perhimpunan Pelajar Indonesia di Republik Irlandia" on the
  option's colour band: teal, olive or soft gold) or "Polos" (text only).
  Email-safe HTML (tables, inline styles, 600 px wide, readable at 360 px),
  a dark version for clients that follow the device setting, and a
  plain-text version. Every email has the approved footer: why the person
  got it, how to stop (reply BERHENTI) and the link to the privacy notice.
- **From** `PPI Irlandia <noreply@ppiirlandia.com>`, **reply to**
  `ppi.irlandia@ppi.id`.
- **Stop list ("Daftar berhenti").** When someone replies BERHENTI, a board
  or IT member adds their address. Only a keyed fingerprint (HMAC-SHA256
  with `stopKey` from the secret) is stored, never the address; the app
  leaves those people out of every later blast ("Daftar berhenti" in the
  totals).
- **The database decides what the app may do.** The role `ppi_blast` reads
  `blast.blasts` and `blast.recipients` and changes them only through the
  functions in [`blast.sql`](../sso/sql/blast.sql) (save or delete a draft,
  confirm, claim, report, retry, skip, the daily limit, the stop list). Each
  checks the account ID it is given. It cannot read the stop list, Logto's
  tables or the member tables; two functions give it the sender's own name and
  email (`blast.whoami`) and the member list (`blast.active_members`).
- **Sign-in** as in every PPI member app
  ([sign-in](../platform/docs/sign-in.md), `web/signin.js`). The server
  checks the token on every API call (issuer, audience, client ID =
  `BLAST_APP_ID`, scope `app:blast`).
- **Design** through the shared foundation in [`assets/ui/`](../../assets/ui)
  (tokens, self-hosted fonts, light and dark mode). `web/style.css` uses
  only its tokens (`tests/unit/design.test.js`). The emails follow
  [docs/design.md](../../docs/design.md) with email-safe fallbacks (Arial or
  Helvetica where DM Sans and Inter are missing).
- **Logs** carry event names, blast numbers, counts and SMTP reply codes
  only, never a name, an address, a subject, content, an account ID, a token or an
  IP address (GDPR-07). Cloud Run's request log is excluded (docs/setup.md).
- **Kept:** addresses with their names 30 days after the last sending, unsent
  drafts 30 days after the last change, the rest of a sent blast and the log of
  the member list 1 year (the daily clean-up in
  [`purge-role.sql`](../sso/sql/purge-role.sql)). Privacy notice
  [v1.13](../sso/docs/privacy-notice/v1.13.md); details in
  [docs/data-map.md](docs/data-map.md).

## Rules

- **Subject** 1 to 150 characters. **Content** at least one block, at most
  200 blocks and 20,000 characters.
- **Recipients** 1 to 2000 per blast, written as `Budi Santoso
  <budi@gmail.com>` or as a plain address, separated by commas, semicolons or
  new lines. A name with a comma or quotes goes in quotes: `"Santoso, Budi"
  <budi@gmail.com>`. Read in the browser and checked again on the server;
  what cannot be used is listed with its line number and the reason.
  Duplicates are removed (addresses are compared in lower case): the first one
  stays and takes a later one's name if it has none.
- **CSV file**: the columns "nama" and "email" (or similar words; without a
  header, the column with the most addresses). A file with only addresses
  works too. "Unduh contoh CSV" gives an example.
- **Names** at most 128 characters, without control or hidden characters
  (`blast.name_ok` in the database has the same rule).
- **example.com, example.org and example.net** are refused, in the browser and
  on the server: they are nobody's address and are in the example file.
- **Drafts** can be opened and changed by every board and IT member. Two
  people cannot overwrite each other unseen (a version number; the second
  save gets "Draf ini baru saja diubah di tempat lain").
- **Confirming** needs the tick box "Semua penerima adalah anggota, alumni,
  atau kontak yang setuju menerima email PPI" and the recipient count typed
  exactly (people on the stop list are left out of the count). After that,
  the subject, content and recipients cannot change.
- **Test email** ("Kirim email tes ke saya"): only to the sign-in email of
  the account that presses it, marked as a test, and it uses 1 of today's
  200.
- **History ("Riwayat")**: every blast with its sender, subject, content,
  time and totals, for every board and IT member. After 30 days the page
  shows "Alamat penerima sudah dihapus (30 hari)" and keeps the totals.

## Known limits

- The browser must stay open while a blast is sending; closing it only
  pauses the blast.
- A person reported "Belum pasti" may or may not have the email; the app
  never sends it again. Check Brevo's log if it matters.
- The database (Neon) sleeps when idle; the first request after a quiet
  time can take a few seconds.
- At most 1 instance runs (the database role allows 3 connections; one
  instance uses 2).

## API (all need the access token of a `board` or `it` account)

- `GET /api/me`: `{name, hasEmail, quota: {day, used, limit}, stopCount}`.
- `GET /api/blasts`: `{blasts: [...]}`, every blast with its status, sender,
  times and totals (no addresses).
- `POST /api/blasts` and `PUT /api/blasts/<id>` `{version?, subject,
  template, content, recipients}` (JSON, max. 2 MB; a recipient is
  `{address, name}` or an address): create or save a draft;
  `{id, version, stopped}`.
- `GET /api/blasts/<id>`: one blast; a draft with its recipients
  (`{address, name}`) and `stopped`, a sent blast with its failed and uncertain addresses
  (`problems`) while they are kept.
- `DELETE /api/blasts/<id>` `{version}`: deletes a draft.
- `POST /api/blasts/<id>/confirm` `{version, count, agree: true}`: locks the
  draft and starts sending.
- `POST /api/blasts/<id>/batch`: sends to the next 10 people at most;
  `{reason: ok | quota | done | smtp_unavailable, counts, quotaLeft, sent}`.
- `POST /api/blasts/<id>/retry`: failed people wait again.
- `POST /api/blasts/<id>/skip` `{status: failed | uncertain}`: skips them.
- `POST /api/members`: `{members: [{address, name, kind}]}`, the active
  members (`kind`: `student`, `alumni` or `null`). A POST, because every call
  is written to the log of the member list.
- `POST /api/preview` `{subject, template, content, dark?, name?}`:
  `{url, text}`, the preview at `/preview/<random id>` for 5 minutes, with
  {nama} filled in for `name` (`null`: no name).
- `POST /api/test` `{subject, template, content}`: the test email.
- `GET /api/stop`, `POST /api/stop` `{address, action: add | remove |
  check}`: the stop list.

Errors: `400 bad_request`, `bad_content` (with `reason`), `bad_recipients`
(`reason`: `name` or `example`), `bad_address`; `401 unauthorized`; `403
forbidden` (no `app:blast`), `wrong_origin`, `no_account`; `404 not_found`;
`409 changed`, `wrong_state`, `count_mismatch`, `busy`, `no_email`; `413
too_large`; `415 json_only`; `429 quota`; `502 smtp_refused`; `503
smtp_unavailable`, `not_ready` (no `BLAST_APP_ID` yet), `sign_in_unavailable`;
`504 smtp_uncertain`.

## Folders

- `web/`: the page. `labels.js` (all words), `address.js` (reading and
  checking names and addresses, shared with the server), `nama.js` ({nama},
  shared with the server), `blocks.js` (the content
  rules, shared with the server), `editor.js` (Squire to blocks),
  `signin.js`, `main.js` (built into `dist/app.js`), `index.html`,
  `style.css`, `icons/` (the toolbar's icons: unchanged `lucide-static`
  1.96.0 files, ISC licence, kept here so only Blast Mail redeploys).
- `server/`: Node server (no framework). `settings.js`, `auth.js` (token
  check), `blasts.js` (rules, batches, stop list), `email.js` (the email's
  HTML and text), `mailer.js` (SMTP: one connection per batch, one message
  per person), `preview.js`, `store.js` (all SQL), `assets.js` (design
  files and the logos, checked at start), `server.js` (routes and security
  headers), `index.js`.
- `deploy/env.yaml`: plain Cloud Run settings. The deploy adds them with
  update, so `BLAST_APP_ID` stays.
- `tests/unit/`: unit tests with a fake Logto, a fake store and a fake SMTP
  connection (`npm test`).
- `tests/e2e/`: end-to-end tests with a real Logto, PostgreSQL with
  `blast.sql`, a fake SMTP server (`fake-smtp.mjs`, never Brevo) and fake
  users (`sh tests/run.sh`, needs Docker). `screens.mjs` takes the screens
  in headless Chrome.
- `docs/setup.md`: what the admin session does, once.
- `docs/data-map.md`: what the app receives, keeps and logs.

## Run it locally

```sh
cd apps/blast
npm ci
cp .env.example .env      # made-up values; a test Logto, a test PostgreSQL with blast.sql
node tests/e2e/fake-smtp.mjs &   # a fake SMTP server on port 2525, never Brevo
npm run build
set -a; . ./.env; set +a; npm start
```

## Run the tests

```sh
cd apps/blast
npm ci
npm run check && npm test && npm run build
sh tests/run.sh            # end-to-end, needs Docker
```

## Workflows

- `.github/workflows/blast-ci.yml`: lint, unit tests, build, end-to-end
  tests with the fake SMTP server and an image scan, on pull requests that
  touch the app, `blast.sql`, the logos, the Logto settings or the Logto
  image; also weekly.
- `.github/workflows/blast-deploy.yml`: called by the release run
  ([docs/release.md](../../docs/release.md)) after a merge to `main` that
  changes what the image holds (server, page, Dockerfile, packages,
  settings, the logos or the design files; not tests or docs), waits for
  `production` approval, then deploys to `ppi-ie-blast` with
  `--update-env-vars` and the one secret `BLAST_CONFIG`. It stops if the
  service is missing; without `BLAST_APP_ID` it warns and deploys (the page
  loads, sign-in waits). It never creates the service or the secret and
  never makes the service public.

Related: [setup.md](docs/setup.md), [data-map.md](docs/data-map.md),
privacy notice [v1.13](../sso/docs/privacy-notice/v1.13.md),
[access rules](../platform/docs/access-rules.md),
[email](../sso/docs/email.md) (the Brevo account).
