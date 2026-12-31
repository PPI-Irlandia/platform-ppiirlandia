# Data map: IT panel (`it.ppiirlandia.com`)

Controller: PPI Irlandia. Contact for data questions: ppi.irlandia@ppi.id
(the PPI Irlandia IT team). Rules: guardrail MEM-15; member data model and
lawful basis: [member-data.md](../../sso/docs/member-data.md); wording shown
to members: [privacy notice v1.4](../../sso/docs/privacy-notice/v1.4.md)
(the IT change log is in it since v1.4) and v1.7 (short links: "Tim IT dapat
melihat semua link dan menonaktifkan link yang disalahgunakan; setiap
penonaktifan dicatat") and [v1.8](../../sso/docs/privacy-notice/v1.8.md)
(tree pages: "Tim IT dapat melihat semua halaman, menyembunyikan halaman
yang disalahgunakan, dan mengatur nama yang dicadangkan; setiap perubahan
dicatat") and [v1.12](../../sso/docs/privacy-notice/v1.12.md) (alumni
sign-up, automatic change to alumni).

**Purpose.** Let the IT team run member administration without the Logto
console: approve self sign-ups, switch student / alumni / alumni-network,
set the membership type and its override, and decide study corrections;
stop misuse of the link shortener (`s.ppiirlandia.com`) by disabling a link;
stop misuse of the link pages (`tree.ppiirlandia.com`) by hiding a page, and
reserve the names of organisation pages and give each to the member who
manages it. Every change is logged. Also: one Discord alert per new sign-up waiting for
verification, without personal data ([signup-alert.md](signup-alert.md)); and one email to
a member when IT approves them for the first time
([approval-email.md](approval-email.md)).

**Who can use it.** Only accounts with the Logto role `it` (given and removed
by the IT lead in the console) that signed in with their authenticator app.
The server checks this on every request; the browser decides nothing.

## What it reads, and from where

| Data | From | Shown to IT |
| --- | --- | --- |
| Name, sign-in email, sign-up date, roles | Logto Management API (server only) | Yes |
| State of the email after the first approval | Neon `ppi.approval_emails` | Yes: sent, being sent, failed or uncertain |
| Whether the IT member has an authenticator app | Logto Management API, for the signed-in IT member only | No (used for the gate) |
| Verification time, eligibility, membership type and override, university, study level, Program studi (notice v1.14), expected graduation, programme length, status, deletion date, source | Neon `ppi.members` (role `ppi_it_panel`) | Yes. In "Menunggu verifikasi" the graduation month shows only as Mahasiswa or Alumni, so IT knows which proof to ask for. Program studi shows under the member's name in the member details |
| Campus email | Neon `ppi.member_emails` | Only as the current value of a waiting campus email correction (decided by SQL, not in the panel) |
| Corrections waiting for IT (field, current and asked value, date) | Neon `ppi.member_corrections` | Yes |
| Whether the member gave alumni-network consent (latest choice only) | Neon `ppi.member_consents` (not the notice version) | Only as "can be Jaringan Alumni" |
| The change log | Neon `ppi.it_changes` | Yes |
| Short links that are not deleted: code, target, created time, clicks, creator account ID, disabled time and reason | Neon `shortlink.links` (role `ppi_it_panel`, [shortlink.sql](../../sso/sql/shortlink.sql)) | Yes, except the creator account ID (used only to look up the name and email below) |
| The link creator's name and sign-in email | Logto Management API (the same user list as the other tabs) | Yes, in the "Link pendek" list; "(akun sudah dihapus)" when the account is gone |
| Tree pages: name (handle or reserved name), kind, display name, created time, hidden time and reason, owner account ID (personal page), and the number of links (a count only) | Neon `tree.pages`, `tree.links`, `tree.names` (role `ppi_it_panel`, [tree.sql](../../sso/sql/tree.sql)) | Yes, except the owner account ID (used only to look up the name and email below). Never the bio, logo, consent, link titles, link targets or clicks |
| Reserved and system tree names: name, kind, assignee account ID, created time, whether a page uses it | Neon `tree.names`, `tree.pages` | Yes, except the assignee account ID (used only to look up the name and email below). Handles and old handles are not listed |
| The page owner's or the name assignee's name and sign-in email | Logto Management API (the same user list) | Yes, in "Halaman tree" and "Nama dicadangkan" |
| Accounts a reserved name can be given to: name, sign-in email, member roles, account ID | Logto Management API (accounts with one of the five member roles only) | Yes, in the "Ubah pengelola" / "Cadangkan nama" form; the account ID only as the choice sent back |
| New sign-ups waiting for verification: whether `customData.noticeRead` is set (the member finished pendataan) and the study details the member typed (`display` and `requests`: university, study level, Program studi, expected graduation, programme length), each checked again as the lifecycle job does. The rest of `customData` comes in the same answer and is dropped unread, never kept or logged ([`server/signup-data.js`](../server/signup-data.js)) | Logto Management API (server only), when the list is opened and again at the approval | Program studi as typed ("—" when empty or not valid), to compare with the proof; the rest only as Mahasiswa or Alumni ("—" without a valid graduation month). The page also gets a one-way fingerprint of the email and study details, so an approval notices a change |
| Sign-up alert: the account ID and whether `customData.noticeRead` is set. Logto's webhook request carries the whole account (name, email, phone, custom data); everything else in it is dropped unread, never kept or logged | Logto webhook `User.Data.Updated` (signed), pushed to `POST /hooks/logto` | No |

Never read: phone, county, consents and other `customData` (except whether
`noticeRead` is set and the study details of a waiting sign-up, above),
passwords, activity logs, the statistics table, Logto's own tables.

## What it changes

| Change | Where | Logged |
| --- | --- | --- |
| Approve a self sign-up as student or alumni | Logto role; `ppi.members.verified_at` and `eligible`. When the daily lifecycle job has not recorded the account yet: also adds its `ppi.members` row, and fills the study details that are still empty with the checked values the member typed | Yes |
| Switch student / alumni / alumni-network (alumni-network only with the member's consent) | Logto role | Yes |
| Membership type, manual or back to automatic | `ppi.members.membership_type`, `status_override` | Yes |
| Accept or refuse a correction (study level, expected graduation, programme length, university) | `ppi.members` field; `ppi.member_corrections.decided_at`, `accepted` | Yes |
| Disable a short link with a reason (1–200 characters), or enable it again | `shortlink.links.disabled_at`, `disabled_reason` only | Yes: the action and the link code (no reason, no member) |
| Hide a tree page with a reason (1–200 characters), or show it again | `tree.pages.hidden_at`, `hidden_reason` only | Yes: the action, the page name and the owner or assignee if they have a `ppi.members` row (no reason) |
| Reserve a tree name (to a member with a member role, or to nobody), change its assignee, delete it when no page uses it | `tree.names`: insert (`name`, `assignee_id`), `assignee_id`, delete of a reserved name | Yes: the action, the name and the new assignee if they have a `ppi.members` row |
| Send the member the one email about their first approval, again only when it failed or is uncertain | Brevo; `ppi.approval_emails`: account ID, status, time | No (not a member change) |
| Mark an account as alerted (once) | `ppi.signup_alerts`: account ID; the database sets the time | No (not a member change) |

Never: delete an account, give or remove `it` or `board`, change the IT
member's own account, more than 10 changes per action, `members.status`
(the lifecycle job's); create or delete a short link, or change its target,
creator or clicks (the role has no right to); create, change or delete a
tree page or its links, touch a handle or an old handle, add, change or
delete a system name (no right, or `tree.names_guard` refuses). Each change is one database transaction plus one
Logto call; if either fails, the other is undone, so the log never shows a
change that did not happen.

## Personal data held by this service: none of its own

The server has no files it writes to and keeps nothing between requests.
It checks the IT member's access token in memory (10 minutes, Authorization
header only, never a cookie) and sets no cookies. Everything it shows or
changes stays in Logto and Neon ([SSO data map](../../sso/docs/data-map.md)).

**The change log** (`ppi.it_changes`): who (the IT member's account ID, or
`sistem` when the lifecycle job changed a student to alumni, MEM-16), for
which member, what (action, field, old and new value), when. For a short
link: who, the action (`disable_link`, `enable_link`), the link's code and
when; no member, no value, and not the reason (it stays on the link until
the link is enabled again or deleted). For a tree page or name: who, the
action (`hide_page`, `unhide_page`, `reserve_name`, `assign_name`,
`unreserve_name`), the tree name (`tree_name`) and when, plus the member it
is about (page owner, organisation page assignee, new assignee) only when
that account has a `ppi.members` row; no field, no value, and not the hide
reason (it stays on the page until it is shown again or deleted). Kept **1 year**,
then the lifecycle job deletes it. When the member's account is deleted,
the member is taken out of their rows at once (member ID, old and new
value); who, what and when stay, so IT stays accountable for the year.

**The sign-up alert list** (`ppi.signup_alerts`): the account ID and when
its one Discord alert went out, so saving the form again never alerts again.
Kept while the account exists, deleted with it (database key). The panel can
only add an account ID: it cannot read, change or delete the list.

**The approval email list** (`ppi.approval_emails`): the account ID, the state
of its one email ("Akun PPI Irlandia Anda sudah aktif") and when that last
changed, so it is never sent twice by accident and IT sees whether it went
out. No name and no email address: both are read from Logto when the email is
sent, and not kept. Kept while the account exists, deleted with it (database
key). The panel cannot delete from the list. Lawful basis: legitimate
interest (telling a member their account works), as for the other service
emails; the member's sign-in address is used for nothing new.

## What stays in the IT member's browser

Needed for the sign-in, plus the theme choice (privacy notice v1.6
section 9, MEM-04). No cookies.

- `localStorage` `logto:<PPI IT app ID>:*`: Logto's tokens (ID token with
  account ID, name, username and picture URL if set; access and refresh
  tokens). No `offline_access`: the refresh token works only while the
  Logto session lasts, so signing out of any PPI app ends it
  ([sign-in](../../platform/docs/sign-in.md)). Deleted at "Keluar", at the
  next session check after a sign-out elsewhere, or when the tokens expire.
- `localStorage` `ppi-it:scopes`: the scopes asked for at sign-in. Deleted
  at "Keluar".
- `sessionStorage` `ppi-it:signin`: the page to open after sign-in and when
  this tab last went to Logto. Deleted when the panel opens, at "Keluar",
  or when the tab closes.
- `localStorage` `ppi:theme`: `light` or `dark` after the IT member presses
  the theme button ("Mode gelap" / "Mode terang", `assets/ui/theme.js`). Not
  personal data; stays on the device, never sent (MEM-04, privacy notice
  section 9). Without it the page follows the device setting. Deleted when
  the IT member clears browser data.

## Logs outside the database

| Where | What | Kept for |
| --- | --- | --- |
| Cloud Run request logs (IP, full URL, browser) | Every request | **Not kept**: excluded before the service is public ([setup.md](setup.md) step 7) |
| Cloud Logging, app output | Start-up, refusals and changes as event names and counts (`panel_refused`, `panel_change` with the action and number of items, never a link code, tree name, target or reason, `change_undone`, `server_error` with a database error code; for the sign-up alert `signup_alert_sent`, `signup_alert_failed` with Discord's HTTP status, `signup_hook_refused`, `signup_hook_unavailable`; for the approval email `approval_email` with how many were sent, failed or uncertain and the mail server's error code). Never a member ID, name, email, value, token, the Discord webhook URL or the Brevo login or key (GDPR-07) | Bucket default (30 days) |
| Logto `logs` table | Each webhook delivery to the panel with its request body (the whole account, see above) | **About 1 day**: `sso-log-purge` deletes them at every daily run ([SSO data map](../../sso/docs/data-map.md)) |
| Discord, the verifiers' channel | The alert: the fixed text, the role mention and the panel link. **No personal data**; only the post time | Until deleted in Discord |
| Brevo, sending log | The approval email: recipient address, subject, time, whether delivered; opens and clicks (tracking is on for every PPI email, board decision) | 1 month |
| GitHub Actions | `it-deploy`: the image name. CI: fake test data only | GitHub's default (90 days) |

## Access

| Who | Can access | How |
| --- | --- | --- |
| IT members (role `it`, authenticator app) | The lists and changes above, short links and tree pages included | The panel, with their own sign-in |
| IT lead | Gives and removes `it` and `board`; resets a lost authenticator; campus email corrections (SQL, logged by hand, [corrections.md](../../sso/docs/corrections.md)) | Logto console, admin session |
| Service account `ppi-ie-it` | The secret `ppi-ie-it-config` (also the Discord webhook URL and the Logto webhook signing key for the sign-up alert, and the login and key `ppi-ie-it` for Brevo's SMTP server, used by nothing else): the machine-to-machine Logto app (whole Management API; [`server/logto.js`](../server/logto.js) allows only the calls this page lists) and the `ppi_it_panel` role ([`sql/it-panel.sql`](../../sso/sql/it-panel.sql)) | Secret Manager, only this account |
| GitHub / CI | Code and **fake** test data only | Public repository |

## Third parties

Google Cloud (Cloud Run, Secret Manager, Cloud Logging, europe-west1) and
Neon (Frankfurt), as in the
[SSO data map](../../sso/docs/data-map.md#third-parties-processors-and-recipients).
**Discord** gets the sign-up alert: no personal data, only the post time.
**Brevo** (SMTP relay, EU) gets the email after the first approval: the
member's sign-in address and name. Privacy notice v1.12 section 5 names Brevo
for PPI Irlandia's emails.
The page loads nothing from other sites.
