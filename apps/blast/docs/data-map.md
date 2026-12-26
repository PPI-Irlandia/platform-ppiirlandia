# Data map: Blast Mail (`blast.ppiirlandia.com`)

Controller: PPI Irlandia. Contact for data questions: ppi.irlandia@ppi.id
(the PPI Irlandia IT team). Wording shown to members and recipients:
[privacy notice v1.9](../../sso/docs/privacy-notice/v1.9.md) (section 3
rows "Alamat email penerima Blast Mail" and "Nama dan ID akun pengurus yang
mengirim Blast Mail", section 5 "Blast Mail" and the Brevo paragraph for
all PPI emails, section 6 retention, section 9).

## Purpose and lawful basis

- **Recipients' email addresses**: send PPI Irlandia's announcements, event
  invitations and newsletters, one email per person. Lawful basis:
  **legitimate interest** (GDPR Art. 6(1)(f)). Anyone can stop at any time
  by replying BERHENTI; every email's footer says why the person got it,
  how to stop and links to the privacy notice.
- **The sender's name and account ID**: record who sent each email.
  Lawful basis: **legitimate interest**. Automatic when a board or IT
  member confirms a blast.
- **Stop list**: never email again a person who asked to stop. Only a
  keyed fingerprint is kept (legitimate interest: honouring the
  objection, GDPR Art. 21).

### Open question for the board: consent (GDPR-04, ePrivacy)

Recorded as **open**, decided by the board, not by IT (task #blastmail):

- Ireland's ePrivacy rules (S.I. No. 336 of 2011, Regulation 13) need
  consent for direct-marketing emails, except to existing contacts who
  were given a way to object when their address was collected and in every
  email. Whether PPI's announcements, event invitations and newsletters to
  each group (members, alumni, event contacts) count as direct marketing,
  and whether the "existing contact" exception covers them, is not decided.
- Brevo's open and click tracking stays on (board decision). Under
  ePrivacy, tracking pixels in emails may themselves need consent. The
  board decided to keep it and say so in notice v1.9 section 5; whether
  consent is needed is part of this open question.
- Until the board decides, the confirm step asks the sender to tick
  "Semua penerima adalah anggota, alumni, atau kontak yang setuju menerima
  email PPI", and every email offers BERHENTI.

## Who can use it

- **Senders**: accounts with the role `board` or `it` (the permission
  `app:blast` in [`apps/sso/config/logto.yaml`](../../sso/config/logto.yaml)).
  Every API call checks it. Members with other roles, and accounts waiting
  for verification, have no tile and no access.
- Every sender sees every blast (drafts and sent), with its content,
  sender and totals, so the board and IT can work on drafts together and
  see what was sent.
- **Recipients** never sign in and never see each other: each gets their
  own email, with only their own address in To.

## What is stored (SSO database, Neon, schema `blast`)

**`blast.blasts`**: one row per email.

- `subject` (1 to 150 characters), `template` (`announcement`, `event`,
  `newsletter` or `plain`), `content` (the checked blocks: text, headings,
  lists, links; at most 100 KB). Seen by every sender.
- `created_by`, `updated_by`, `sender_id`: Logto account IDs. `sender_name`:
  the sender's name at the time of sending (so "Riwayat" still shows it if
  the name changes). Seen by every sender (the name; the IDs only by the
  database functions).
- `status` (`draft` or `confirmed`), `version` (number of saves), times
  (`created_at`, `updated_at`, `started_at`, `last_sent_at`,
  `finished_at`, `addresses_deleted_at`) and totals (total, waiting,
  sending, sent, failed, uncertain, skipped, stopped: numbers only).

**`blast.recipients`**: one row per address and blast.

- `address`: the email address, lower case. Seen by senders while the
  blast is a draft, and afterwards only for people whose sending failed or
  is uncertain (to decide to retry or skip them).
- `fp`: the keyed fingerprint (HMAC-SHA256 with `stopKey`), to compare with
  the stop list without storing addresses there.
- `status`, `error` (an SMTP reply code such as `smtp-550`, or `timeout`,
  `no-reply`, `no-report`; never the server's text), claim fields and
  times.

**`blast.daily_usage`**: the number of emails taken per Dublin calendar
day (at most 200). No personal data.

**`blast.stop_list`**: `fp` (the keyed fingerprint of an address whose
owner replied BERHENTI), `added_at`, `added_by` (the account ID of the
sender who added it). Never the address. Without `stopKey` (only in the
secret) a fingerprint cannot be turned back into an address or checked
against a guessed one. The app's role cannot read this table; it can only
add, remove, check one fingerprint, count, and count how many of a draft's
people are listed.

## Database roles

Made by [`blast.sql`](../../sso/sql/blast.sql),
[`backup-role.sql`](../../sso/sql/backup-role.sql) and
[`purge-role.sql`](../../sso/sql/purge-role.sql):

- `ppi_blast` (this app, at most 3 connections, 30-second statement
  limit): reads `blast.blasts` and `blast.recipients`; changes them only
  through the `blast.*` functions (save or delete a draft, confirm, claim,
  report, retry, skip, the daily limit, the stop list), which check the
  account ID and the rules. Reads only the sender's own name and sign-in
  email from Logto (`blast.whoami`, for "Kirim email tes ke saya"). No
  access to other Logto tables or `ppi`; not a member of any role.
- `ppi_sso_backup`: reads, for the daily encrypted backup (30 days,
  [backup-restore.md](../../sso/docs/backup-restore.md)). The backup holds
  the addresses still kept.
- `logto_purge` (daily clean-up): deletes as in "Retention" below; cannot
  read the tables.
- The IT panel has no access to the blast tables.

## What the server receives

- **The sender's access token** (account ID, client ID, permission names;
  no name or email), on every `/api` call. Checked against Logto's public
  keys, then dropped; never logged.
- **The email** (subject, template, content as blocks) and **the
  recipient list** (addresses read and checked in the browser from pasted
  text or a CSV file; the file itself never leaves the browser), on "Simpan
  draf". Stored as above.
- **An address typed into "Daftar berhenti"**: turned into its fingerprint
  at once; the address is not stored or logged.
- **IP address, browser, the URL opened**, on every request. Not by the
  app: Cloud Run's request log is excluded ([setup.md](setup.md) step 2,
  GDPR-07).

## What the server sends, and to whom

- **Brevo** (SMTP relay, EU): for each person, one message with their
  address in To, the email and the footer, from
  `noreply@ppiirlandia.com`, reply-to `ppi.irlandia@ppi.id`. The test email
  goes only to the sender's own sign-in address. Brevo keeps its sending
  log for 1 month. **Brevo's open and click tracking is on** (board
  decision): Brevo adds its own tracking to the emails it relays and
  records opens and clicks; PPI looks only at the totals in Brevo's
  dashboard. The app itself adds no tracking pixel and no tracked links,
  and receives no open, click or delivery data.
- **Recipients' mail apps** load the logo from
  `blast.ppiirlandia.com/email/ppi-logo.png` (Template PPI only). That
  request reaches Cloud Run, whose request log is excluded; the app writes
  no log line for it.

## Logs

The server logs only event names, blast numbers, counts and codes:
`ready`, `draft_saved`, `draft_deleted`, `blast_confirmed` (blast number,
recipient count), `batch` (blast number; sent, failed, uncertain and
released counts), `test_email` (status, SMTP reply code), `stop_added`,
`stop_removed` (whether something changed), `refused` (an error name such
as `quota`), `token_rejected` (a reason such as `ERR_JWT_EXPIRED`),
`logto_unavailable`, `server_error` (a database error code only). Never an
address, a subject, content, a name, an account ID, a token or an IP
address (GDPR-07).

No cookies, no analytics, no third-party requests from the page. Its
Content-Security-Policy allows only this site and Logto.

## What stays in the sender's browser

- `logto:<blast app ID>:*` (localStorage): Logto's sign-in tokens for this
  app (ID token with account ID, name, username and picture URL if set;
  access and refresh tokens; no `offline_access`,
  [sign-in](../../platform/docs/sign-in.md)). Removed by "Keluar", sign-out
  in any PPI app, or when the tokens expire.
- `ppi-blast:scopes` (localStorage): the scopes asked for at sign-in, no
  personal data. Removed by "Keluar".
- `ppi-blast:signin` (sessionStorage): the page to open after sign-in and
  when this tab last went to Logto, no personal data. Removed when the
  page works, by "Keluar", or when the tab closes.
- `ppi:theme` (localStorage): `light` or `dark` after the sender presses
  the theme button. Not personal data; stays on the device, never sent.

The email being written and the recipient list stay in the page's memory
until "Simpan draf"; nothing is written to the browser's storage. A
preview is kept on the server for 5 minutes under a random address and
holds no recipient address.

## Export and deletion (GDPR-10)

- **A recipient** who asks: the IT team searches the drafts and blasts of
  the last 30 days for the address (only `logto` in the database console,
  not the app) and answers within 1 month. Replying BERHENTI puts them on
  the stop list; on request their address is deleted from kept blasts
  sooner.
- **A sender**: their name and account ID on sent blasts stay for the
  year as the record of who sent what; the IDs go at once when the account
  is deleted (`on delete set null`), the name stays with the blast.
- **"Hapus draf"** deletes a draft with its recipients at once.

## Retention (notice v1.9 section 6)

Done by the daily clean-up (`purge_expired` in
[`purge-role.sql`](../../sso/sql/purge-role.sql)):

- **Recipient addresses:** 30 days after the last sending (or the start,
  if nothing was sent), then deleted with their fingerprints and statuses.
  The blast keeps its totals and shows "Alamat penerima sudah dihapus (30
  hari)". A blast not finished by then ends there.
- **Unsent drafts** with their recipients: 30 days after the last change.
- **Sent blasts** (subject, content, sender name, times, totals): 1 year
  after sending started.
- **Daily counts:** 30 days.
- **Stop list:** kept (fingerprints only), so the person is never emailed
  again; an entry is removed only when the person asks to receive emails
  again.
- **Account deleted in Logto:** its account IDs on blasts and stop-list
  entries become empty at once (database key); nothing else changes.
- Backups keep copies for 30 days. Brevo keeps its sending log 1 month.

## Risks and how they are handled

- **Sending to the wrong people or twice.** The sender confirms by ticking
  the statement and typing the exact count; the database never hands one
  person to two batches; an uncertain result is never sent again; 200 a
  day at most for all senders together.
- **Exposing recipients to each other.** One message per person, only
  their address in To; no CC or BCC is ever set (tests check the raw
  messages).
- **Script or tracking injected into an email.** No HTML from the browser
  is used: the server builds the email from checked blocks and escapes
  every text; links only `https`, `http` or `mailto`; no images other than
  the logo.
- **A leaked SMTP key.** It sits only in the secret, readable by the
  service account alone, and is a separate Brevo key from Logto's, so it
  can be revoked on its own. Brevo's daily limit caps misuse.
- **A misused sender account.** Only `board` and `it`; every blast records
  its sender; the daily limit caps the damage; the IT lead can remove the
  role in Logto at once.
- **Unlawful marketing emails.** See the open consent question above;
  BERHENTI is honoured through the stop list for every later blast.
