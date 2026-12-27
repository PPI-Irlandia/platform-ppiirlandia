# Data map: Jastip Market (`jastip.ppiirlandia.com`)

Controller: PPI Irlandia. Contact for data questions: the PPI Irlandia IT
team (the address in the privacy notice). Wording shown to members:
[privacy notice v1.11](../../sso/docs/privacy-notice/v1.11.md) (section 3
rows "Jastip yang Anda buka ...", "Nama dan kontak pembuka jastip ..." and
"Catatan tinjauan dan penurunan jastip ...", section 5 "Jastip Market",
section 6 "Jastip", section 9). Overview for the whole SSO database:
[member-data.md](../../sso/docs/member-data.md) section 3e.

## Purpose and lawful basis

- **The post** (from and to city, "Terima barang sampai", "Barang
  diserahkan", fee, maximum and remaining weight, details), its changes
  and the poster's account ID: show posts to signed-in members, review new
  posts and prevent misuse. Lawful basis: **legitimate interest** (GDPR
  Art. 6(1)(f)). Optional: only members who open a jastip.
- **The poster's name and contact** (WhatsApp number and/or email): so
  signed-in members can contact the poster about the post. Lawful basis:
  **consent** (GDPR Art. 6(1)(a)): an unticked box when sending ("Saya
  setuju nama dan kontak saya ditampilkan kepada anggota PPI Irlandia yang
  sudah masuk."), stored with the notice version and time. "Tutup jastip"
  withdraws it and deletes the contact at once.
- **The review and take-down log, reports and the daily contact count**:
  record reviews, handle reports and limit contact reveals. Lawful basis:
  **legitimate interest**. Automatic.
- **The customs tick** ("Saya mengerti dan mengikuti aturan bea cukai dan
  maskapai yang berlaku."), with its time: the poster's statement for the
  post.

## Who can use it

- **Posters and seekers**: every verified member (`student`, `alumni`,
  `alumni-network`, `board`, `it`; permission `app:jastip` in
  [`apps/sso/config/logto.yaml`](../../sso/config/logto.yaml)). A poster
  sees and changes only their own posts; the database functions check the
  account ID. Accounts waiting for verification have no tile and no access.
- **Members browsing** see posts in the market (route, dates, weight,
  fee), the details and the poster's name on a post's page, and a contact only
  through "Hubungi" (counted, 20 a day). A suspended poster, or one that
  lost `app:jastip` or was deleted, leaves the market at once.
- **Reviewers**: the role `board` only (permission `jastip:review` on the
  API resource `https://jastip.ppiirlandia.com/api`). They see every post
  sent for review at least once with its log, changes, reports (never the
  reporter) and the poster's earlier posts. **They never see a contact**,
  only whether there is a WhatsApp number or an email. They never see
  drafts that were never sent, and cannot review their own post.
- **The IT team** that manages the database can technically read every
  table (as the notice says), through the `logto` role in the database
  console, not through the app.

## What is stored (SSO database, Neon, schema `jastip`)

Made by [`jastip.sql`](../../sso/sql/jastip.sql).

**`jastip.posts`**: one row per post.

- `author_id`: the poster's Logto account ID (database key to Logto's
  users, deleted with the account).
- `state` (`draft`, `submitted`, `revision`, `rejected`, `approved`,
  `closed`, `removed`), `rev`.
- The route: `from_city`, `from_name`, `from_country`, `to_city`,
  `to_name`, `to_country` (GeoNames ID, name, two-letter country; exactly
  one end is Ireland).
- `receive_by`, `handover` (dates), `fee_amount`, `fee_currency` (`EUR`,
  `IDR`), `fee_unit` (`kg`, `item`, `total`), `max_kg`, `left_kg`,
  `left_updated_at`, `details` (up to 1000 characters).
- `author_name`: copied by the database from Logto's name at submission
  (`jastip.whoami`), never typed; emptied when the post is closed, taken
  down, rejected or sent back, and 30 days after handover.
- `customs_ack_at`, `contact_consent_at`, `notice_version`: the two ticks.
- Times: `created_at`, `updated_at`, `submitted_at`, `decided_at`,
  `changed_at`, `changes_seen_at`, `closed_at`, `trimmed_at` (when the
  6-month clean-up emptied the post).

**`jastip.contacts`**: `whatsapp` and/or `email`, one row per post.

**`jastip.changes`**: changes after approval: `field` (from, to,
receive_by, handover, fee, max_kg, details, contact), `old_value`,
`new_value`, `changed_at`. For the contact only that it changed (both
values empty, a database check).

**`jastip.decisions`**: the log: submitted, withdrawn, revision,
rejected, approved, closed, removed; the reason (required for revision,
rejected and removed), `decided_by` (account ID; emptied when that
account is deleted), `decided_at` (set by the database).

**`jastip.reports`**: `reason` (prohibited, scam, wrong, other), `note`
(up to 500 characters), `reporter_id`, `created_at`, `handled_at`,
`handled_by`. One per member per post. The reporter is never shown to the
poster or the board.

**`jastip.contact_counts`**: `account_id`, `day` (Irish day), `n` (1 to
20). Never which post.

No bucket and no files: Jastip Market has no photos.

## Database roles

Made by [`jastip.sql`](../../sso/sql/jastip.sql),
[`backup-role.sql`](../../sso/sql/backup-role.sql) and
[`purge-role.sql`](../../sso/sql/purge-role.sql):

- `ppi_jastip` (this app, at most 3 connections, 30-second statement
  limit): reads no table directly; reads and changes them only through the
  `jastip.*` functions, which check the account ID and the rules. From
  Logto it reads only the caller's own name (`jastip.whoami`) and whether a
  poster still has `app:jastip` and is not suspended
  (`jastip.member_ok`). No access to other Logto tables or `ppi`; not a
  member of any role. `jastip.sql` stops if the role has more.
- `ppi_sso_backup`: reads, for the daily encrypted backup (30 days,
  [backup-restore.md](../../sso/docs/backup-restore.md)).
- `logto_purge` (daily clean-up): deletes as in "Retention" below
  (`jastip.purge_expired`).
- The IT panel has no access to the jastip tables.

## What the server receives

- **The access token** (account ID, client ID, permission names; no name
  or email), on every `/api` call. Checked against Logto's public keys,
  then dropped; never logged.
- **The post's fields and the contact** on every save; **the two ticks**
  on sending; **a reason** on a board decision or take-down; **a report**
  (reason, note).
- **A city search** (the letters typed in "Dari" or "Ke"); answered from
  the list in the image, not stored or logged.
- **IP address, browser, the URL opened**, on every request. Not by the
  app: Cloud Run's request log is excluded ([setup.md](setup.md) step 2,
  GDPR-07).

## What the server sends, and to whom

- **The member's own browser**: the market (no names, no contacts); a
  post's page with the poster's name; a contact only after "Hubungi".
- **Discord** (the board's private channel, through the webhook in the
  secret): one fixed line on each post sent for review ("🧳 Ada jastip baru
  yang menunggu tinjauan: https://jastip.ppiirlandia.com/tinjauan") and on
  each report ("🚩 Ada laporan baru tentang jastip:
  https://jastip.ppiirlandia.com/tinjauan"). No name, route, contact or
  post number; mentions are off.
- **Nothing else.** The WhatsApp and email buttons are plain links the
  member's own device opens (`wa.me`, `mailto:`); the app sends nothing to
  WhatsApp or an email provider.

## Logs

The server logs only event names, post numbers and codes: `ready`,
`created`, `deleted`, `submitted`, `decided` (the decision), `closed`,
`taken_down`, `contact`, `reported`, `alert_failed` (the alert kind),
`refused` (an error name such as `wrong_state`, and the names of wrong
fields), `token_rejected` (a reason such as `ERR_JWT_EXPIRED`),
`sign_in_unavailable`, `server_error` (a database error code only). Never
a name, contact, route, details, reason, note, account ID, token, webhook
URL or IP address (GDPR-07).

No cookies, no analytics, no third-party requests from the page. Its
Content-Security-Policy allows only this site and Logto.

## What stays in the member's browser

- `logto:<jastip app ID>:*` (localStorage): Logto's sign-in tokens for
  this app (ID token with account ID, name, username and picture URL if
  set; access and refresh tokens,
  [sign-in](../../platform/docs/sign-in.md)). Removed by "Keluar",
  sign-out in any PPI app, or when the tokens expire.
- `ppi-jastip:scopes` (localStorage): the scopes asked for at sign-in, no
  personal data. Removed by "Keluar".
- `ppi-jastip:signin` (sessionStorage): the page to open after sign-in
  and when this tab last went to Logto, no personal data. Removed when the
  page works, by "Keluar", or when the tab closes.
- `ppi:theme` (localStorage): `light` or `dark` after the member presses
  the theme button. Not personal data; never sent.

A contact shown after "Hubungi" stays in the page's memory only, until
the page is closed or reloaded.

## Export and deletion (GDPR-10)

- **A poster** sees all their posts, their history and the decisions in
  "Jastip saya", and can copy them. On request the IT team exports them
  (only `logto` in the database console, not the app) within 1 month.
- **"Tutup jastip"** (final): the contact is deleted and the name hidden
  at once; the post leaves the market.
- **"Hapus"** deletes a post that is not open (draft, rejected, closed,
  taken down, or past its date) with its contact, changes, log and reports
  at once.
- **"Turunkan" by the board** (final, with a reason): the contact is
  deleted and the name hidden at once. **"Ditolak"** deletes the contact
  too.
- **Account deleted in Logto:** every post of the account and all their
  rows are deleted at once (database key), and the account's reports and
  contact counts with them. Reviewer IDs in the log become empty.

## Retention (notice v1.11 section 6)

Done by the daily clean-up (`jastip.purge_expired`, called by
`ppi.purge_expired` from [`purge-role.sql`](../../sso/sql/purge-role.sql)):

- **Closed or taken down:** contact deleted and name hidden at once (a
  rejected post's contact too).
- **After "Terima barang sampai":** the post leaves the market and moves
  to "Riwayat jastip saya". Unsent drafts and "Perlu revisi" are deleted.
- **30 days after "Barang diserahkan":** the contact and the copy of the
  name.
- **6 months after "Barang diserahkan":** the details, fee, change log,
  review log and reports. The short history (route, dates, maximum weight,
  status) stays until the member deletes it or the account is deleted;
  only the member and the board can see it.
- **Daily contact counts:** after their day.
- Backups keep copies for 30 days.

## Risks and how they are handled

- **Contacts harvested by a member.** No contact in any list; "Hubungi"
  is counted in the database (20 a day) and returns one post's contact.
- **Who contacted whom.** Not stored: only a number per member per day.
- **A scam or a prohibited item.** The board reviews each new post before
  it shows and sees every later change; members can report a post; the
  safety text says PPI does not guarantee items, payment or delivery; the
  poster ticks the customs and airline rules.
- **A poster who left PPI.** A deleted, suspended or role-less account
  leaves the market at once (checked on every read).
- **Someone editing or deciding the wrong post.** Every function checks
  the account ID; the board cannot review its own post; a post under
  review is locked; a second tab cannot overwrite unseen.
- **Script injected into a post.** Plain text only, control characters
  refused, and the page writes every value as text, never as HTML, under
  a strict CSP.
- **A leaked webhook URL.** It sits only in the secret, readable by the
  service account alone, and is never logged. It can post only in that one
  channel; delete it in Discord to stop it.
- **A misused board account.** Every decision and take-down is logged with
  who and when; the board never sees contacts or reporters. The IT lead
  can remove the role in Logto at once.
