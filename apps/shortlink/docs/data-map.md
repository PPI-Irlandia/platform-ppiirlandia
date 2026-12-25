# Data map: link shortener (`s.ppiirlandia.com`)

Controller: PPI Irlandia. Contact for data questions: ppi.irlandia@ppi.id
(the PPI Irlandia IT team). Member data model and lawful basis:
[member-data.md](../../sso/docs/member-data.md) section 3a; wording shown
to members: [privacy notice v1.7](../../sso/docs/privacy-notice/v1.7.md)
(section 3 row "Link pendek", section 5 "Link pendek bersifat publik",
section 6 retention).

**Purpose.** Run the link shortener s.ppiirlandia.com, show members their
"Link saya", and prevent misuse. Lawful basis: legitimate interest.

**Who can use it.** Accounts with any of the roles `student`, `alumni`,
`alumni-network`, `board` or `it` (the permission `app:shortlink` in
[`apps/sso/config/logto.yaml`](../../sso/config/logto.yaml)). Accounts
waiting for verification have no role, so no tile and no access. Anyone on
the internet can open a short link: short links are public, and the form
says so ("Link pendek bersifat publik, jadi jangan masukkan data pribadi ke
dalam link.").

## What is stored (SSO database, Neon, table `shortlink.links`)

| Column | What | Who can read it |
| --- | --- | --- |
| `code` | The short code (`s.ppiirlandia.com/<code>`) | Visitors who know it; the creator; IT |
| `target` | The link it opens (http/https, max. 500 characters) | Visitors (through the redirect); the creator; IT |
| `creator_id` | The Logto account ID that made it | The app (to list "Link saya" and count the daily limit); IT sees the creator's name and email next to it in the IT panel |
| `created_at` | When it was made | The creator; IT |
| `clicks` | How often it was opened: a number only | The creator; IT |
| `disabled_at`, `disabled_reason` | Set by IT for a misused link (reason max. 200 characters, "do not write personal data") | IT; the creator sees only "Dinonaktifkan oleh tim IT" |

Database roles (made by [`apps/sso/sql/shortlink.sql`](../../sso/sql/shortlink.sql),
[`it-panel.sql`](../../sso/sql/it-panel.sql) and
[`backup-role.sql`](../../sso/sql/backup-role.sql)):

- `ppi_shortlink` (this app): read; add a link (code, target, creator);
  raise the click count; delete the member's own link through
  `shortlink.delete_link`. Nothing else, and no access to Logto's tables.
- `ppi_it_panel` (IT panel): read; set or clear `disabled_at` and
  `disabled_reason`. Every disable and re-enable is a row in the change log
  `ppi.it_changes` (who, when, the link's code, the reason), kept 1 year.
- `ppi_sso_backup`: read, for the daily encrypted backup (30 days,
  [backup-restore.md](../../sso/docs/backup-restore.md)).

## What the server receives

| Data | When | Kept |
| --- | --- | --- |
| The member's access token (account ID, client ID, permission names; no name or email) | Every `/api/links` call | No. Checked against Logto's public keys, then dropped. Never logged. The account ID is stored as `creator_id` when a link is made |
| The target and the custom code | "Buat link pendek" | Yes, in `shortlink.links` (above) |
| A visitor's request for `/<code>` | Every visit | Only `clicks + 1`. No IP address, browser, referrer, time or log line |
| IP address, browser, the URL opened | Every request | Not by the app. Cloud Run's request log is excluded (docs/setup.md step 2, GDPR-07) |

The server logs only event names and fixed reasons (`ready`,
`link_created`, `link_deleted`, `link_refused` with an error name such as
`taken`, `token_rejected` with a reason such as `ERR_JWT_EXPIRED`,
`logto_unavailable`, `server_error` with a database error code only), never
a code, target, token, account ID or IP address.

No cookies, no analytics, no third-party requests (the
Content-Security-Policy allows only this site and Logto).

## What stays in the member's browser

| Key | Holds | Removed |
| --- | --- | --- |
| `logto:<shortlink app ID>:*` (localStorage) | Logto's sign-in tokens for this app: ID token (account ID, name, username, picture URL if set), access and refresh tokens. No `offline_access` ([sign-in](../../platform/docs/sign-in.md)) | "Keluar" or sign-out in any PPI app, or the tokens expire |
| `ppi-shortlink:scopes` (localStorage) | The scopes asked for at sign-in (no personal data) | "Keluar" |
| `ppi-shortlink:signin` (sessionStorage) | The page to open after sign-in and when this tab last went to Logto (no personal data) | When the page works, "Keluar", or the tab closes |
| `ppi:theme` (localStorage) | `light` or `dark` after the member presses the theme button ("Mode gelap" / "Mode terang", `assets/ui/theme.js`). Not personal data; stays on the device, never sent (MEM-04, privacy notice section 9). Without it the page follows the device setting | The member clears browser data |

"Link saya" is loaded from the server each time; nothing about links is kept
in the browser.

## Retention and deletion (notice v1.7 section 6)

- **A live link** is kept until the member deletes it ("Hapus").
- **A deleted link**: the target and every other value are removed at once;
  only the code stays, so it is never used again for another target.
- **An account deleted in Logto**: its ID is removed from its links at once
  (foreign key `on delete set null`, no job needed); the links keep working
  and nobody can delete them from the app any more; IT can still disable them.
- **Disabled links** keep their data until the creator deletes them; IT can
  re-enable them.
- Backups keep copies for 30 days; the change log keeps a link's code and
  the reason for 1 year.

## Risks and how they are handled

- **Links can carry personal data** (for example a form link with a name in
  it). Short links are public: the form warns, and IT can disable a link.
- **Misuse** (phishing, spam): 20 new links per member in 24 hours, every
  link tied to a verified account, IT can see and disable any link.
- **Enumeration**: random codes are 6 characters from 36 (about 2 billion);
  custom codes are guessable by design and the form says links are public.
