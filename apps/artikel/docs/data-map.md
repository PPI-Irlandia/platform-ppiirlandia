# Data map: Tulis Artikel (`artikel.ppiirlandia.com`)

Controller: PPI Irlandia. Contact for data questions: ppi.irlandia@ppi.id
(the PPI Irlandia IT team). Wording shown to members:
[privacy notice v1.10](../../sso/docs/privacy-notice/v1.10.md) (section 3
rows "Artikel yang Anda tulis ...", "Nama penulis yang ditampilkan ..." and
"Catatan tinjauan artikel ...", section 5 "Tulis Artikel" and the Google
Cloud provider line, section 6 "Artikel", section 9).

## Purpose and lawful basis

- **The article** (title, summary, category, language, content, photos
  with captions and alt text, cover), its versions and the writer's account
  ID: keep drafts, review articles before they go live, and publish them
  on the PPI Irlandia website. Lawful basis: **legitimate interest** (GDPR
  Art. 6(1)(f)). Optional: only members who write an article.
- **The writer's name shown with the article** (name only, or name,
  university and level from the member's PPI data, or Anonim). Lawful
  basis: **consent** (GDPR Art. 6(1)(a)). The writer picks it (nothing is
  preselected) and ticks the consent text for options 1 and 2; they can
  change it at any time, also to Anonim, which takes effect at once
  without a new review.
- **The review log and typo fixes** (who decided, the decision, the
  reason, the time; the board's typo fixes with both versions): record the
  review and show the writer every change. Lawful basis: **legitimate
  interest**. Automatic.
- **The three ticks** (own work, right to use the photos, people in the
  photos agree), with their time: record the writer's statement for each
  submission. Part of the article's version.

## Who can use it

- **Writers**: every verified member (`student`, `alumni`,
  `alumni-network`, `board`, `it`; permission `app:artikel` in
  [`apps/sso/config/logto.yaml`](../../sso/config/logto.yaml)). A writer
  sees and changes only their own articles; the database functions check
  the account ID. Accounts waiting for verification have no tile and no
  access.
- **Reviewers**: the role `board` only (permission `artikel:review` on the
  API resource `https://artikel.ppiirlandia.com/api`). They see articles
  that were sent for review at least once, or are live, with the **real
  writer** (name, and for "Anonim" a clear label) and the log. They never
  see drafts that were never sent. Nobody can review their own article.
- **The IT team** that manages the database can technically read every
  table (as the notice says), through the `logto` role in the database
  console, not through the app.
- **Readers of the website**: nothing yet. Later only through the feed
  below, without any account data.

## What is stored (SSO database, Neon, schema `artikel`)

Made by [`artikel.sql`](../../sso/sql/artikel.sql).

**`artikel.articles`**: one row per article, with its working copy.

- `author_id`: the writer's Logto account ID. Seen by the database
  functions only; the board gets the writer's name through
  `artikel.review_names`.
- `public_id`: a random UUID for the future website, never derived from
  the account.
- `state` (`draft`, `submitted`, `revision`, `rejected`, `approved`),
  `rev`, the working copy (`title`, `summary`, `category`, `language`,
  `cover_image`, `content` as checked JSON up to 200 KB, `image_ids`), the
  versions under review and live, and times (`created_at`, `updated_at`,
  `decided_at`, `published_at`, `live_at`).
- `byline_mode` (`name`, `full` or `anon`), `byline_name`,
  `byline_university`, `byline_level` (Foundation, S1, S2, S3) and
  `byline_consent_at`: copied by the database from Logto's name and
  `ppi.members` at submission. A database check makes sure an `anon`
  article holds no name, university, level or consent time.

**`artikel.versions`**: a fixed copy of every submission (with the time of
the three ticks) and of every typo fix by the board (`kind = typo_fix`,
the board member's account ID in `created_by`, the copy it changed in
`parent_id`).

**`artikel.images`**: one row per photo: `id` (32 random hex digits, the
object name in the bucket), the article, type, size in bytes, width,
height, times. Never the original file name.

**`artikel.decisions`**: the log: submitted, withdrawn, revision,
rejected, approved, typo fix, published, takedown, unpublished; the reason
(required for revision, rejected and takedown), the account ID of who
did it, and the time set by the database.

**`artikel.image_trash`**: names of deleted photos until the app has
deleted them from the bucket.

**The bucket `ppi-ie-artikel-images`** (Google Cloud Storage,
europe-west1, private: public access prevention, uniform access): the
photo files under their random names. The browser resized them to at most
1600 px and drew them again (no EXIF, no location); the server refuses any
file that still has metadata.

## Database roles

Made by [`artikel.sql`](../../sso/sql/artikel.sql),
[`backup-role.sql`](../../sso/sql/backup-role.sql) and
[`purge-role.sql`](../../sso/sql/purge-role.sql):

- `ppi_artikel` (this app, at most 3 connections, 30-second statement
  limit): reads `articles`, `versions`, `images` and `decisions`; changes
  them only through the `artikel.*` functions, which check the account ID
  and the rules. Reads only the caller's own name, university and level
  (`artikel.whoami`). No access to other Logto tables, `ppi` or the feed;
  not a member of any role.
- `ppi_sso_backup`: reads, for the daily encrypted backup (30 days,
  [backup-restore.md](../../sso/docs/backup-restore.md)).
- `logto_purge` (daily clean-up): deletes as in "Retention" below
  (`artikel.purge_expired`).
- The IT panel has no access to the artikel tables.

## What the server receives

- **The access token** (account ID, client ID, permission names; no name
  or email), on every `/api` call. Checked against Logto's public keys,
  then dropped; never logged.
- **The article** (title, summary, category, language, cover, content as
  JSON) on every autosave, and **photos** (the resized file, without its
  name) on upload. Stored as above.
- **The name choice, the consent and the three ticks** on submission or
  when the writer changes the name.
- **GitHub's OIDC token** on `POST /jobs/cleanup` (repository, branch and
  workflow names; no personal data). Checked, then dropped.
- **IP address, browser, the URL opened**, on every request. Not by the
  app: Cloud Run's request log is excluded ([setup.md](setup.md) step 2,
  GDPR-07).

## What the server sends, and to whom

- **Google Cloud Storage** (the bucket, Belgium): the photo files, under
  random names. Only the app's own service account can read them; the app
  gives a photo only to the writer or, once sent for review, to the board.
- **Discord** (the board's private channel, through the webhook in the
  secret): on every submission, the one fixed line "📝 Ada artikel baru
  yang menunggu tinjauan: https://artikel.ppiirlandia.com/tinjauan". No
  name, title, category or article number; mentions are off.
- **Nothing to the website yet.** The feed is designed but not opened.

## The future website feed (designed now, not opened)

`artikel.feed` (a database view) holds only live articles:

- `id` (the random `public_id`), `language`, `category`, `title`,
  `summary`, `content`, `cover_image`, `image_ids` (random photo names),
  `published_at`, `updated_at`;
- `byline_name`: the name for "Nama saja" and "Nama, universitas, dan
  jenjang studi"; **"Anggota PPI Irlandia" for Anonim and for deleted
  accounts**;
- `byline_university`, `byline_level`: only for the full option, otherwise
  empty;
- `anonymous`: true or false.

Never in the feed: the account ID, an anonymous writer's name,
university or level, the reviewers, the reasons or any log data, the
three ticks, drafts or old versions. The database check on
`artikel.articles` also stops an anonymous article from holding a name.
`tests/db/` checks this on a real PostgreSQL. No role can read the view
yet; opening it to the website is a later, separate change (its own role
and grant, reviewed then).

## Logs

The server logs only event names, article numbers and codes: `ready`,
`created`, `deleted`, `submitted`, `decided` (the decision), `fixed` (the
number of characters changed), `published`, `taken_down`, `image_added`,
`alert_failed`, `storage_failed` (a reason and HTTP status),
`trash_failed`, `trash_incomplete` (a count), `cleanup` (a count),
`refused` (an error name such as `wrong_state`), `token_rejected` (a reason
such as `ERR_JWT_EXPIRED`), `sign_in_unavailable`, `server_error` (a
database error code only). Never a title, text, name, account ID, photo
name, token, webhook URL or IP address (GDPR-07).

No cookies, no analytics, no third-party requests from the page. Its
Content-Security-Policy allows only this site and Logto.

## What stays in the writer's browser

- `logto:<artikel app ID>:*` (localStorage): Logto's sign-in tokens for
  this app (ID token with account ID, name, username and picture URL if
  set; access and refresh tokens,
  [sign-in](../../platform/docs/sign-in.md)). Removed by "Keluar",
  sign-out in any PPI app, or when the tokens expire.
- `ppi-artikel:scopes` (localStorage): the scopes asked for at sign-in, no
  personal data. Removed by "Keluar".
- `ppi-artikel:signin` (sessionStorage): the page to open after sign-in
  and when this tab last went to Logto, no personal data. Removed when the
  page works, by "Keluar", or when the tab closes.
- `ppi:theme` (localStorage): `light` or `dark` after the member presses
  the theme button. Not personal data; never sent.

The article being written stays in the page's memory until the autosave
sends it; nothing is written to the browser's storage. Photos are resized
in the page's memory; the original file never leaves the device. Photos
shown in the page are kept as `blob:` addresses in memory only.

## Export and deletion (GDPR-10)

- **A writer** sees all their articles, versions, the board's changes and
  the decisions in the app, and can copy them. On request the IT team
  exports them (only `logto` in the database console, not the app) within
  1 month.
- **"Hapus artikel"** deletes an article in any state (also waiting,
  approved or live) with its versions, log and photos at once. The photos
  leave the bucket right after, or with the next daily clean-up; Google
  keeps them 7 more days (soft delete), then they are gone.
- **The name:** switching to Anonim erases the copied name, university and
  level from the article at once (also when live). Withdrawing consent
  this way needs no review.
- **Account deleted in Logto:** the article's `author_id` becomes empty
  (database key), then the database triggers delete every article that is
  not live (approved ones too, while the website is not live) with its
  photos, and keep live ones only as "Anggota PPI Irlandia", without name,
  university and level. Reviewer IDs in the log become empty.

## Retention (notice v1.10 section 6)

Done by the daily clean-up (`artikel.purge_expired`, called by
`ppi.purge_expired` from [`purge-role.sql`](../../sso/sql/purge-role.sql)):

- **Drafts and "Perlu revisi" not sent again:** 12 months after the last
  change. The app shows the date 30 days before. For an edit of a live
  article only the edit goes; the live version stays.
- **Rejected:** 90 days after the decision (a rejected edit of a live
  article: only the edit goes).
- **Waiting or approved:** kept until live, or until the writer withdraws
  or deletes it.
- **Live:** kept until the writer or the board takes it down, or the writer
  deletes it.
- **Old versions:** 90 days after a newer one replaced them; both halves
  of a typo fix stay while the article exists.
- **Photos no longer used:** 7 days, then deleted from the bucket; Google
  keeps them 7 more days (soft delete), then they are gone.
- **The review log:** as long as the article exists.
- Backups keep copies for 30 days.

## Risks and how they are handled

- **Revealing an anonymous writer.** The feed never holds the name,
  account ID, university or level (view plus database check, tested);
  photo names are random and EXIF and location are removed. The app tells
  the writer that the board still sees the name and that the text and
  photos can reveal them. The Discord alert holds nothing about the
  article.
- **Someone editing or approving the wrong article.** Every function
  checks the account ID; the board cannot review its own article; an
  article under review is locked; a second tab cannot overwrite unseen.
- **Script injected into an article.** No HTML is stored; the server
  checks the JSON against a fixed list and refuses anything else; links
  only `https`, `http` or `mailto`; the app renders with DOM calls only,
  under a strict CSP.
- **A harmful photo or a photo with location data.** Type, size and pixels
  checked from the file's bytes; any metadata is refused; the bucket is
  private and photos are served with a sandbox CSP.
- **Photos of people without their agreement.** The writer ticks that the
  people in the photos agree; the board reviews before anything goes live.
- **A leaked webhook URL.** It sits only in the secret, readable by the
  service account alone, and is never logged. It can post only in that one
  channel; delete it in Discord to stop it.
- **A misused board account.** Every decision and typo fix is logged with
  who and when, and the writer sees every change. The IT lead can remove
  the role in Logto at once.
