# Data map: link pages (`tree.ppiirlandia.com`)

Controller: PPI Irlandia. Contact for data questions: ppi.irlandia@ppi.id
(the PPI Irlandia IT team). Member data model:
[member-data.md](../../sso/docs/member-data.md) section 3b; wording shown
to members: [privacy notice v1.8](../../sso/docs/privacy-notice/v1.8.md)
(section 3 rows "Halaman tree pribadi Anda" and "Nama halaman organisasi",
section 5 "Halaman tree bersifat publik", section 6 retention).

## Purpose and lawful basis

- **Personal page** (`tree.ppiirlandia.com/<handle>`): show the public page
  a member chose to make. Lawful basis: **consent** (GDPR Art. 6(1)(a)).
  The box is unticked; the first save is refused without it; the database
  records the notice version (`1.8`) and the time (guardrail GDPR-02).
  Deleting the page withdraws the consent.
- **Organisation page** (a name IT reserved, such as a PPI branch): the page
  belongs to PPI Irlandia. The assignee's account ID is kept to let them
  manage it. Lawful basis: **legitimate interest**. No consent is asked or
  stored for these pages.
- **Click counts**: show the page's manager how often each link is opened.
  A number only.

## Who can use it

- **Editors**: accounts with any of the roles `student`, `alumni`,
  `alumni-network`, `board` or `it` (the permission `app:tree` in
  [`apps/sso/config/logto.yaml`](../../sso/config/logto.yaml)). Accounts
  waiting for verification have no role, so no tile and no access.
- **Organisation pages**: only the account IT assigned (IT panel tab "Nama
  dicadangkan").
- **Visitors**: anyone on the internet, without signing in. Pages are
  public, and the editor says so in the consent box and in the hint
  ("Halaman ini publik. Jangan masukkan nomor HP, alamat, atau data pribadi
  orang lain.").

## What is stored (SSO database, Neon, schema `tree`)

**`tree.names`**: every taken name, so no two pages ever share one.

- `name`: the address (`tree.ppiirlandia.com/<name>`), 3 to 30 characters.
  Public for live pages.
- `kind`: `handle` (a personal page's live name), `old` (a previous handle,
  blocked 90 days), `reserved` (an organisation name) or `system` (38 fixed
  paths of the app, such as `api`). No personal data.
- `owner_id`: for `handle` and `old`, the member's Logto account ID. Read by
  the app (to find "my page"); IT sees a page's owner through
  `tree.pages.owner_id` instead.
- `assignee_id`: for `reserved`, the account ID of the member who manages
  the organisation page. Read by the app and IT (IT sees the name and email
  next to it in the IT panel).
- `blocked_until`, `created_at`: times set by the database.

**`tree.pages`**: one page per handle or reserved name.

- `display_name` (1 to 50 characters), `bio` (up to 160), `logo` (one of 10
  brand colours): **public**.
- `kind` (`personal` or `org`), `owner_id` (personal only): the app and IT.
- `consent_version`, `consent_at` (personal only): the owner (in "Unduh
  data"). IT cannot read them.
- `handle_changed_at`, `updated_at`: the owner. `created_at`: the owner and
  IT.
- `hidden_at`, `hidden_reason` (set by IT for a misused page, reason up to
  200 characters): IT and the page's manager, who sees "Halaman ini
  disembunyikan oleh tim IT dan tidak tampil untuk publik. Alasan: ...".

**`tree.links`**: at most 20 per page.

- `title` (1 to 80 characters) and `url` (http or https, up to 500
  characters): **public**.
- `position`, `clicks` (a number only): the page's manager. IT sees only
  how many links a page has.

## Database roles

Made by [`tree.sql`](../../sso/sql/tree.sql),
[`it-panel.sql`](../../sso/sql/it-panel.sql),
[`backup-role.sql`](../../sso/sql/backup-role.sql) and
[`purge-role.sql`](../../sso/sql/purge-role.sql):

- `ppi_tree` (this app, at most 3 connections): reads the three tables.
  Changes them only through `tree.save_page`, `tree.change_handle`,
  `tree.delete_page` and `tree.count_click`, which check the account ID and
  the rules (owner or assignee, consent, 30 and 90 days, 20 links). So a bug
  in the app cannot edit another member's page. No access to Logto's tables
  or `ppi`.
- `ppi_it_panel` (IT panel): reads only the columns its two tabs show
  (name, kind, owner or assignee ID, display name, created time, hidden
  time and reason, and which page a link belongs to, to count them); never
  the bio, logo, links, click counts or consent. Hides or shows a page;
  reserves a name, assigns it, or removes it when it has no page. It cannot
  edit pages or links. Every action is a row in the change log `ppi.it_changes` (who,
  when, the action, the tree name), kept 1 year.
- `ppi_sso_backup`: reads, for the daily encrypted backup (30 days,
  [backup-restore.md](../../sso/docs/backup-restore.md)).
- `logto_purge` (daily clean-up): deletes only old handles whose 90 days
  are over.

## What the server receives

- **The member's access token** (account ID, client ID, permission names;
  no name or email), on every `/api` call. Checked against Logto's public
  keys, then dropped; never logged. The account ID is stored as `owner_id`
  when a personal page is made.
- **The page content** (display name, bio, logo, links, consent tick), on
  "Simpan". Stored in the tables above.
- **A new handle**, on "Ganti handle". Stored; the old one becomes `old`.
- **A visitor's request** for `/<name>` or `/go/<link>`. Only `clicks + 1`
  for a link click. No IP address, browser, referrer, time or log line.
- **IP address, browser, the URL opened**, on every request. Not by the app:
  Cloud Run's request log is excluded ([setup.md](setup.md) step 2,
  GDPR-07).

The server logs only event names and fixed reasons: `ready`, `page_saved`,
`page_refused` (with an error name such as `name_taken`), `handle_changed`,
`page_deleted`, `token_rejected` (with a reason such as `ERR_JWT_EXPIRED`),
`logto_unavailable`, `server_error` (with a database error code only).
Never a name, title, URL, token, account ID or IP address.

No cookies, no analytics, no third-party requests. Public pages run no
script at all; the editor's Content-Security-Policy allows only this site
and Logto.

## What stays in the member's browser

- `logto:<tree app ID>:*` (localStorage): Logto's sign-in tokens for this
  app (ID token with account ID, name, username and picture URL if set;
  access and refresh tokens; no `offline_access`,
  [sign-in](../../platform/docs/sign-in.md)). Removed by "Keluar", sign-out
  in any PPI app, or when the tokens expire.
- `ppi-tree:scopes` (localStorage): the scopes asked for at sign-in, no
  personal data. Removed by "Keluar".
- `ppi-tree:signin` (sessionStorage): the page to open after sign-in and
  when this tab last went to Logto, no personal data. Removed when the
  editor works, by "Keluar", or when the tab closes.
- `ppi:theme` (localStorage, editor only): `light` or `dark` after the
  member presses the theme button ("Mode gelap" / "Mode terang",
  `assets/ui/theme.js`). Not personal data; stays on the device, never sent
  (MEM-04, privacy notice section 9). Without it the editor follows the
  device setting. Removed when the member clears browser data.

The page is loaded from the server each time; nothing about it is kept in
the browser. Visitors' browsers store nothing: the public pages follow the
device's light or dark setting with CSS only.

## Export and deletion (GDPR-10)

- **"Unduh data (JSON)"** gives `ppi-tree-data.json`: the account ID, the
  personal page with its links, clicks and consent record, the organisation
  pages the member manages, and their old handles.
- **"Hapus halaman"** on a personal page deletes the page, its links, the
  handle and every old handle at once. The names are free for anyone at
  once.
- **"Hapus halaman"** on an organisation page deletes its content; the name
  stays reserved until IT removes it.

## Retention (notice v1.8 section 6)

- **Personal page:** until the member deletes it (which withdraws consent).
- **Old handle:** blocked for 90 days after a change (only the owner may
  take it back), then deleted by the daily clean-up; the app treats it as
  free as soon as the 90 days end.
- **Account deleted in Logto:** the personal page, its links and its names
  go at once (`on delete cascade`, no job needed).
- **Organisation page:** stays when its assignee's account is deleted; only
  `assignee_id` is emptied and IT assigns the name again.
- **Hidden page:** keeps its data until its manager deletes it; IT can show
  it again.
- Backups keep copies for 30 days; the change log keeps the tree name and
  the action for 1 year.
- Changes (hide, delete, account deletion) reach visitors within 60 seconds
  (the page cache).

## Risks and how they are handled

- **Personal data on a public page** (a phone number, an address, someone
  else's data). The consent box and the hint warn; the fields are short;
  IT can hide a page at once (logged).
- **Misuse** (phishing links, impersonation, spam): every page is tied to a
  verified account; at most 20 links; names of PPI bodies can be reserved
  by IT and show "Halaman resmi PPI Irlandia" only for organisation pages;
  IT can hide any page.
- **Script injection**: every value is escaped and public pages allow no
  script (CSP `default-src 'none'`); links must be http or https.
- **Enumeration**: handles are guessable by design; pages are public, and
  the consent text says so. An old handle forwards to the new one for 90
  days, which shows that both belong to the same page.
- **Visitors**: no data about them is kept, so there is nothing to leak.
