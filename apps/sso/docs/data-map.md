# Data map: SSO PPI-IE (`sso.ppiirlandia.com`)

Controller: PPI Irlandia. Contact for data questions:
**ppi.irlandia@ppi.id** (privacy notice §1).

**Purpose.** One sign-in for PPI Irlandia members (Indonesian students in
Ireland and alumni) to the association's own apps (the member dashboard, later
article writing). The IT team decides which apps each role (student, alumni,
alumni-network, board) may use. The member data model shared by all apps:
[member-data.md](member-data.md).

> **Before any real member data** (see [README](../README.md#blockers-before-any-real-member-data)):
>
> 1. ~~Lawful basis~~: decided in the approved notice (now v1.14; section 3 gained the short links in v1.7, the link pages in v1.8, Blast Mail in v1.9, Tulis Artikel in v1.10, Jastip Market in v1.11, the personal email of alumni in v1.12, the names in Blast Mail in v1.13, and Program studi with the use of the required data under ART Pasal 4 ayat (2) in v1.14), below.
> 2. ~~Privacy notice~~: the newest version is live at
>    `https://sso.ppiirlandia.com/ppi/privacy`, each version at
>    `/ppi/privacy/v<version>` ([runtime/privacy/](../runtime/privacy/),
>    approved texts in [privacy-notice/](privacy-notice/)).
>
> Still open before the first real member:
>
> - the backup job switched on and one restore test passed
>   ([backup-restore.md](backup-restore.md), [setup.md](setup.md) step 8c);
> - the consent screen (notice B1), the Neon tables applied
>   ([setup.md](setup.md) step 8a) and the lifecycle job of
>   [member-data.md](member-data.md) section 5 switched on (built, in dry
>   run; [setup.md](setup.md) step 8b);
> - the import of initial data, by the IT lead only (MEM-13; tool:
>   [tools/import/](../tools/import/README.md)).

## Lawful basis (privacy notice v1.14, §3)

| Data | Basis |
| --- | --- |
| Name, campus email (alumni who sign up themselves: their personal email instead, since v1.12), university, study level, expected graduation, programme length (under 1 year / 1 year or more, notice v1.5), membership status and role, sign-in activity log | Legitimate interest of the association (GDPR 6(1)(f)); the member confirms reading the notice, never "agrees" (MEM-02) |
| Program studi (name of the programme, free text, required for the account, since v1.14), for administration, verification, communication, member services, the organisation's activities and its statistics (ART Pasal 4 ayat (2)) | Legitimate interest (GDPR 6(1)(f)) |
| Alternative email (optional, e.g. Gmail), to sign in and to be contacted, also after graduating | Legitimate interest (GDPR 6(1)(f)) |
| Short links the member makes (code, target, time made, click count) and the creator's account ID, to run `s.ppiirlandia.com`, show "Link saya" and prevent misuse (since v1.7) | Legitimate interest (GDPR 6(1)(f)) |
| Organisation page names assigned to the member and their account ID as its manager, to run PPI Irlandia's official pages on `tree.ppiirlandia.com` (since v1.8) | Legitimate interest (GDPR 6(1)(f)) |
| Blast Mail recipients' email addresses (since v1.9) and names (since v1.13), to send PPI Irlandia's announcements, event invitations and newsletters, one email per person, and to greet them by name. Anyone can stop by replying BERHENTI ([apps/blast/docs/data-map.md](../../blast/docs/data-map.md)) | Legitimate interest (GDPR 6(1)(f)). **Open for the board:** whether marketing-type emails to some groups need consent (GDPR-04, ePrivacy / S.I. 336 of 2011 Reg. 13) |
| The name and account ID of the board or IT member who sends a Blast Mail, to record who sent each email (since v1.9) | Legitimate interest (GDPR 6(1)(f)) |
| The account ID of the board or IT member who opens the member list in Blast Mail, and the time, to record who opened it (since v1.13) | Legitimate interest (GDPR 6(1)(f)) |
| Articles the member writes on `artikel.ppiirlandia.com` (title, summary, category, language, content, photos with captions and alt text, cover image), their versions and the writer's account ID, to keep drafts, review articles before they go live and publish them on PPI Irlandia's website (since v1.10; optional, only for members who write) | Legitimate interest (GDPR 6(1)(f)) |
| The review log of an article (the board member who decided, the decision, reason and time) and the board's typo fixes, to record the review and show the writer every change (since v1.10) | Legitimate interest (GDPR 6(1)(f)) |
| Jastip posts a member opens on `jastip.ppiirlandia.com` (from and to city, "Terima barang sampai" and "Barang diserahkan" dates, fee, maximum weight, weight left, details), their changes and the poster's account ID, to show posts to signed-in members, review new posts and prevent misuse (since v1.11; optional, only for members who open a jastip) | Legitimate interest (GDPR 6(1)(f)) |
| The jastip review and take-down log (the board member who decided, the decision, reason and time), members' reports (reason, note, the reporter's account ID) and the number of jastip contacts a member opened today, to record reviews, handle reports and limit contact reveals (since v1.11) | Legitimate interest (GDPR 6(1)(f)) |
| Phone number (to be contacted about activities and account verification, since v1.2), county of residence, Jaringan Alumni status | Consent (GDPR 6(1)(a)): separate unticked box each, stored with notice version and time, withdrawable in Settings. Phone consents given under v1.0 or v1.1 are asked again, because the purpose grew |
| The member's personal tree page (handle, display name, bio, links, chosen logo, click count per link) and the owner's account ID, shown publicly at `tree.ppiirlandia.com/<handle>` (since v1.8) | Consent (GDPR 6(1)(a)): optional, an unticked box before the first save, stored with notice version and time on the page; deleting the page withdraws it |
| The writer's name shown on a live article: name only, or name, university and study level from their membership data, or Anonim (since v1.10) | Consent (GDPR 6(1)(a)): the writer chooses and can change it at any time, also when the article is live; Anonim keeps no name, university or level on the article ([member-data.md](member-data.md) section 3d) |
| The jastip poster's name and contact (WhatsApp number and/or email), so signed-in members can contact them about their post (since v1.11) | Consent (GDPR 6(1)(a)): an unticked box when sending the post, stored with notice version and time on the post; closing the post withdraws it and deletes the contact at once ([member-data.md](member-data.md) section 3e) |

**What the required account data may be used for** (name, email and study
details, Program studi included; notice v1.14, section 3, ART Pasal 4 ayat
(2)): administration, verification, communication, member services, running the
organisation's activities, and making its statistics. Optional data only for
the purposes the member agreed to: phone and county keep their own purposes
and ticks (table above). Members are told **before** any use outside this list.

**Statistics** hold no names and leave the database as counts only. Groups
under 5 people are combined ("Lainnya"), also per Program studi (MEM-12).
Program studi is never in the records kept after an account is deleted
(`ppi.member_stats`), because a rare programme could show who someone was.

Organisation basis: AD Pasal 18, ART Pasal 4 and 21. Never collected:
citizenship versus descent, religion, ethnicity, health, political views,
biometrics (MEM-05).

**Phase 1 holds no real member data**: only the admin account and IT test
accounts. Tests and CI use made-up data only (`example.com`, generated
passwords).

## Personal data held (Neon, database `logto`)

| Data | Whose | Table | Why | Kept for |
| --- | --- | --- | --- | --- |
| Email, name, roles, created and last sign-in time | Members | `users`, `users_roles`, `organization_*` | Account and app access | While a member; see retention below |
| Authenticator app (TOTP) secret and when it was added, for accounts that set one up. Logto offers the set-up only at the IT panel's sign-in (required for the role `it`; a member without the role who opens the panel can add one but is then refused) | Members who set one up | `users.mfa_verifications` | Two-step sign-in (MEM-15, SEC) | Until the IT lead removes it in the console, or with the account |
| Notice version read, consents (version and time per choice), phone, county, the alternative email the member gave, the member's display copy of their study details (campus email, university, study level, Program studi, expected graduation, programme length) and their requests waiting for IT | Members | `users.custom_data` ([member-data.md](member-data.md) sections 1b and 2) | Consent records; contact for activities and verification; regional planning; showing and editing their own details | Phone and county until consent is withdrawn; requests until IT decides; the rest with the account |
| Eligibility (yes only), membership type, university, study level, Program studi (as the member typed it, notice v1.14; empty after an import until the member fills it in), expected graduation, programme length (a category, never months), how the account came in (imported / self sign-up), verification time, lifecycle dates, corrections waiting for IT. *Defined in [`sql/ppi-members.sql`](../sql/ppi-members.sql); filled by the KPU import, the IT panel (a sign-up approved before the job saw it) and the lifecycle job ([tools/lifecycle/](../tools/lifecycle/README.md))* | Members | `ppi.members`, `ppi.member_corrections` | Membership type (AD Pasal 18), verification (MEM-14), lifecycle; the purposes of ART Pasal 4 ayat (2) above. Program studi decides nothing: no membership type, no role | With the account (deleted with it, database key); corrections 30 days after IT decides |
| Campus email (alumni without one: the personal email they sign in with, since v1.12) and alternative email, kind, source, verification time | Members | `ppi.member_emails` | One address per account across all accounts; which addresses IT verified | With the account |
| Official consent record: choice, given or withdrawn, notice version, device time, recorded time | Members | `ppi.member_consents` | Proof of consent (GDPR 7(1)) | With the account |
| IT change log: who (the IT member's account ID), for which member, what (action, field, old and new value), when. One row per change IT makes in the IT panel or by SQL ([corrections.md](corrections.md)), and one per student the lifecycle job changes to alumni (who = `sistem`, since v1.12). *Defined in [`sql/it-panel.sql`](../sql/it-panel.sql)* | Members (the member changed), IT members (who changed it) | `ppi.it_changes` | IT stays accountable for every change (MEM-15, notice v1.4) | **1 year** (lifecycle job). When the member's account is deleted, the member is taken out of the row at once (member ID, old and new value); who, what and when stay for the year |
| Sign-up alert list: the account ID and when its one Discord alert went out ([signup-alert.md](../../it/docs/signup-alert.md)). *Defined in [`sql/it-panel.sql`](../sql/it-panel.sql)* | Members who signed up | `ppi.signup_alerts` | Alert the verifiers once per new sign-up waiting for verification, never twice | With the account (deleted with it, database key) |
| Approval email list: the account ID, the state of the one email after its first approval (being sent, sent, failed, uncertain) and when that last changed ([approval-email.md](../../it/docs/approval-email.md)). No name, no email address. *Defined in [`sql/it-panel.sql`](../sql/it-panel.sql)* | Members IT approved in the panel | `ppi.approval_emails` | Tell a member once that their account is active, never twice by accident; show IT whether it went out | With the account (deleted with it, database key) |
| Short links: code, target, time made, click count (a number only: no IP address or visitor data), the creator's account ID, and the IT panel's disabled time and reason ([member-data.md](member-data.md) section 3a). *Defined in [`sql/shortlink.sql`](../sql/shortlink.sql)* | Members who make short links | `shortlink.links` | Running `s.ppiirlandia.com`, "Link saya", preventing misuse (notice v1.7) | **Until the member deletes the link**; then only the code stays, so it is never reused. When the account is deleted, the creator ID goes at once (database key) and the link keeps working |
| Link pages: names (live handles, old handles, reserved organisation names, system names), pages (display name, bio, logo, consent version and time, handle change time, the IT panel's hidden time and reason), links (title, link, click count: a number only, no IP address or visitor data), the owner's or assignee's account ID ([member-data.md](member-data.md) section 3b). *Defined in [`sql/tree.sql`](../sql/tree.sql)* | Members who make a personal page; members IT assigns to an organisation page | `tree.names`, `tree.pages`, `tree.links` | Running `tree.ppiirlandia.com`: public personal pages (consent) and PPI's organisation pages (notice v1.8) | **Personal page: until the member deletes it**; with the account at once (database key). Old handles: 90 days, then the daily clean-up deletes them. Organisation page: stays when the assignee's account is deleted; only the assignee ID goes (database key) |
| Blast Mail: blasts (subject, template, content, who made, changed and sent it with the sender's name, times, totals), recipients (email address, the name if the sender gave one, a keyed fingerprint, status, SMTP reply code), who opened the member list and when (account ID and time only), emails used per day (a number), the stop list (keyed fingerprints of people who replied BERHENTI and the account ID that added each, never their addresses). *Defined in [`sql/blast.sql`](../sql/blast.sql)* | Recipients (members, alumni, event contacts); board and IT members who send | `blast.blasts`, `blast.recipients`, `blast.member_list_opens`, `blast.daily_usage`, `blast.stop_list` | Running `blast.ppiirlandia.com` (notice v1.9 and v1.13) | **Addresses with their names: 30 days** after the last sending; **unsent drafts: 30 days** after the last change; **sent blasts: 1 year**; **the log of the member list: 1 year**; daily counts 30 days (daily clean-up). Stop list: kept, so the person is never emailed again. Account IDs go at once when the account is deleted (database key) |
| Tulis Artikel: articles (the working copy: title, summary, category, language, content, cover; state, times, the writer's account ID, a random public ID, the name choice and the name, university and level copied at submission unless Anonim), versions (a fixed copy of every submission and of every typo fix by the board, with the writer's three ticks and their time), photos (random IDs, size, captions and alt text are in the content; location and camera data removed in the browser before upload), the review log (deciding board member's account ID, decision, reason, time), the photo trash (random IDs only) ([member-data.md](member-data.md) section 3d). Photo files: bucket `ppi-ie-artikel-images`. *Defined in [`sql/artikel.sql`](../sql/artikel.sql)* | Members who write articles; board members who review | `artikel.articles`, `artikel.versions`, `artikel.images`, `artikel.decisions`, `artikel.image_trash` (and the view `artikel.feed` for the future website, opened to no role yet) | Running `artikel.ppiirlandia.com`: drafts, the board's review, publishing (notice v1.10) | **Drafts and "Perlu revisi" not sent again: 12 months** after the last change (the app warns 30 days before); **rejected: 90 days** after the decision; waiting or approved: until live, withdrawn or deleted; live: until taken down or deleted; **old versions: 90 days** after a newer one (the writer's original and the board's fix stay while the article exists); **unused photos: 7 days**, then 7 days of soft delete in the bucket (daily clean-up). Account deleted: unpublished articles and their photos go at once; live ones stay as "Anggota PPI Irlandia" (database triggers) |
| Jastip Market: posts (route as two GeoNames cities with country, "Terima barang sampai" and "Barang diserahkan", fee, maximum and remaining weight with its update time, details, state, times, the poster's account ID, the name copied at submission, the time and notice version of the two ticks), contacts (WhatsApp number and/or email), changes after approval (old and new value; for the contact only that it changed), the review log (deciding board member's account ID, decision, reason, time), reports (reason, note, reporter's account ID, handled time and board member), daily contact counts (a number per member per Irish day, never which post) ([member-data.md](member-data.md) section 3e). *Defined in [`sql/jastip.sql`](../sql/jastip.sql)* | Members who open a jastip; members who contact or report; board members who review | `jastip.posts`, `jastip.contacts`, `jastip.changes`, `jastip.decisions`, `jastip.reports`, `jastip.contact_counts` | Running `jastip.ppiirlandia.com`: the market for signed-in members, the board's review, contact reveals (notice v1.11) | **Closed or taken down: contact deleted and name hidden at once** (a rejected post's contact too). **Unsent drafts and "Perlu revisi": after "Terima barang sampai".** **Contact and name: 30 days** after "Barang diserahkan"; **details, fee, change and review logs, reports: 6 months** after it; short history until the member deletes it; daily counts after their day (daily clean-up). Account deleted: all its posts at once (database key) |
| Anonymous statistics: university, study level, graduation year (empty when unknown), county (only with consent); one row added by the lifecycle job for each account it deletes | Nobody (no link back) | `ppi.member_stats` | Organisation statistics (MEM-11) | Permanent |
| Admin: username, password hash | Admin | `users` (tenant `admin`) | Console sign-in | Until deleted |
| Activity log: event, time, **IP address, browser (user agent), email** for code requests and sign-ins | Members, admin, anyone trying to sign in | `logs` | Security monitoring and support (SEC-17). [Recorded GDPR-07 exception](../../../GUARDRAIL-EXCEPTIONS.md#gdpr-07-logto-activity-log-in-the-database) | **30 days** (daily purge) |
| Webhook deliveries: for each call Logto makes to the IT panel's sign-up alert (`TriggerHook.User.Data.Updated`), the request body, which is **the whole account** (name, email, phone, custom data), and the panel's answer. Upstream behaviour: Logto keeps it with the activity log and shows it in the console (Webhooks > Recent requests) | Members who save their account details | `logs` | Webhook troubleshooting (Logto) | **About 1 day**: the daily purge deletes every webhook call row at each run, whatever its age. [GDPR-07 exception](../../../GUARDRAIL-EXCEPTIONS.md#gdpr-07-logto-activity-log-in-the-database) |
| One-time email codes, with the email | Anyone requesting a code | `passcodes` | Sign-in | Valid 10 minutes, deleted after **1 day** |
| Sessions, grants, tokens (member ID, app, times) | Members, admin | `oidc_model_instances`, `oidc_session_extensions` | Staying signed in | Until expiry, deleted **1 day** after |
| Verification records, one-time tokens (may hold the email) | Members | `verification_records`, `one_time_tokens` | Sign-in steps | Until expiry, deleted **1 day** after |
| Rate-limit and lock-out records: **SHA-256 hash of the email**, result, time | Anyone trying to sign in | `sentinel_activities` | Brute-force protection | **1 day**, longer only while a lock-out runs |
| Daily active user: member ID and date | Members | `daily_active_users` | Console statistics | **90 days** |
| Consent records: which app a member allowed | Members | `application_user_consent_*` | Sign-in to apps | Until revoked or account deleted |

The daily job `sso-log-purge` does all the deletions above, because Logto
itself never does ([`sql/purge-role.sql`](../sql/purge-role.sql)). It runs
as a role that cannot read any table.

Turned off and not used, so not held: social sign-in identities, enterprise
SSO, adaptive MFA (location tables `user_geo_locations`,
`user_sign_in_countries`), trusted devices, profile pictures, ID documents,
passwords for members.

**A database copy is as sensitive as the service**: it also holds the keys
that sign sign-in tokens and the Brevo SMTP key ([backup-plan.md](backup-plan.md)).

## Logs outside the database

| Where | What | Kept for |
| --- | --- | --- |
| Cloud Run request logs (IP, full URL, browser) | Every request (SSO, platform, IT panel, link shortener and link pages) | **Not kept**: excluded before the service is public ([setup.md](setup.md) step 5) |
| Cloud Logging, app output | Start-up and error messages. `run.js` removes Logto's request lines, email addresses and the base-role password before they are written | Bucket default (30 days). Treat as personal data: an unexpected error could still contain some |
| GitHub Actions | `sso-log-purge`: only the number of deleted rows. `sso-config`: names of apps, roles, permissions and sign-in settings, never users, secrets or Logto's error messages. `sso-backup`: the backup file name and size | GitHub's default (90 days) |

## Access

| Who | Can access | How |
| --- | --- | --- |
| Each member | Their own sign-in | Sign-in page |
| Each member | Change their own `custom_data` (consents, phone, county, alternative email) and their own sign-in email (a code to the current and to the new address). **On** (consent screen and Pengaturan at `platform.ppiirlandia.com/akun/`) | Logto Account API from their own browser, with their own sign-in through the app "PPI Akun". Set in [`config/logto.yaml`](../config/logto.yaml) (`accountCenter`) |
| Platform dashboard (`platform.ppiirlandia.com`, app "PPI Platform") | The member's roles only (MEM-06) | Sign-in token |
| Logto admin (one account, IT lead) | All member accounts, activity logs, settings, SMTP key | Admin console, only through IAP |
| Google accounts on the IAP allow list | Reach the admin console's sign-in page (still need the Logto admin account) | Google sign-in |
| Google Cloud project owners | Database URL secret, logs, services | Google Cloud console, audited |
| Neon project members | The whole database | Neon console |
| `logto_purge` role (GitHub Actions) | Can only run the clean-up function | `SSO_PURGE_DB_URL` secret |
| `ppi-config-ci` app (GitHub Actions, `sso-config`) | Logto Management API, all of it (Logto OSS has no narrower key). The script only reads and changes apps, API resources, roles, sign-in and Account API settings, never users ([settings-as-code.md](settings-as-code.md)) | `SSO_CONFIG_APP_SECRET`, only in the `production` environment; every run needs a reviewer |
| `ppi_member_data` role (Neon) | The five `ppi` tables only (no delete of members, consents only added), never Logto's tables. Password reset by the admin session only when a tool needs it ([`sql/ppi-members.sql`](../sql/ppi-members.sql)) | Connection string, held only where it is used |
| IT panel (`it.ppiirlandia.com`, Cloud Run `ppi-ie-it`, [apps/it](../../it/README.md)): accounts with the role `it` and an authenticator app (MEM-15) | Lists waiting sign-ups and members (name, sign-in email, roles, `ppi.members` fields; of `custom_data` only whether pendataan is finished and the study details of a waiting sign-up; never phone, county or the rest), pending corrections and the change log. Gives and removes only `student`, `alumni`, `alumni-network`; sets verification, eligibility, membership type and override, and the four study fields of a correction. Never deletes accounts, never touches `it` or `board`, at most 10 changes per action, never the IT member's own account. Its server uses a machine-to-machine Logto app (Management API, all of it; the panel's code allows only those calls) and the `ppi_it_panel` role ([`sql/it-panel.sql`](../sql/it-panel.sql)) | Secret Manager secret `ppi-ie-it-config` (also its own Brevo SMTP login and key, for the email after a first approval), readable only by the service account `ppi-ie-it` |
| Link shortener (`s.ppiirlandia.com`, Cloud Run `ppi-ie-shortlink`, [apps/shortlink](../../shortlink)): every member with `app:shortlink` (all five roles) | Their own links only, through their sign-in. Its server uses the `ppi_shortlink` role: reads `shortlink.links`, adds links (code, target, creator), counts clicks, deletes a member's own link (keeping the code); never disables or re-enables links, never Logto's tables or `ppi` ([`sql/shortlink.sql`](../sql/shortlink.sql)) | Secret Manager secret `ppi-ie-shortlink-config`, readable only by the service account `ppi-ie-shortlink` |
| IT panel, short links (notice v1.7 section 5) | Every link that is not deleted, with the creator's name and sign-in email; disables a misused link with a reason and enables it again, each logged in `ppi.it_changes`. Never changes a target, never adds or deletes links (`ppi_it_panel`, [`sql/it-panel.sql`](../sql/it-panel.sql)) | As the IT panel above |
| Link pages (`tree.ppiirlandia.com`, Cloud Run `ppi-ie-tree`, [apps/tree](../../tree)): every member with `app:tree` (all five roles); public pages for anyone, without sign-in | Their own personal page and the organisation pages assigned to them, through their sign-in. Its server uses the `ppi_tree` role: reads the `tree` tables and changes them only through `tree.save_page`, `tree.change_handle`, `tree.delete_page` and `tree.count_click`, which check the account ID and the rules; never hides pages, reserves or assigns names, never Logto's tables or `ppi` ([`sql/tree.sql`](../sql/tree.sql)) | Secret Manager secret `ppi-ie-tree-config`, readable only by the service account `ppi-ie-tree` |
| Blast Mail (`blast.ppiirlandia.com`, Cloud Run `ppi-ie-blast`, [apps/blast](../../blast)): accounts with the role `board` or `it` (`app:blast`) | Every blast with its subject, content, sender and totals; drafts with their names and addresses; the active members to pick from (name, sign-in email, student or alumni; not the people on the stop list), every opening logged (notice v1.13); failed or uncertain addresses of a sent blast while they are kept; adds, removes and checks stop-list entries one address at a time. Its server uses the `ppi_blast` role: reads `blast.blasts` and `blast.recipients` and changes them only through the `blast.*` functions, which check the account ID; reads the sender's own name and sign-in email from Logto (`blast.whoami`, for the test email) and the member list only through `blast.active_members`, which returns those three things, checks the permission again and writes the log row; `blast.stops_among` says which of these fingerprints are on the stop list; it cannot read the stop list, the log, Logto's tables or `ppi` themselves ([`sql/blast.sql`](../sql/blast.sql)) | Secret Manager secret `ppi-ie-blast-config` (database login, Brevo SMTP login and key, stop-list key), readable only by the service account `ppi-ie-blast` |
| Tulis Artikel (`artikel.ppiirlandia.com`, Cloud Run `ppi-ie-artikel`, [apps/artikel](../../artikel)): every member with `app:artikel` (all five roles) writes; accounts with the role `board` (`artikel:review` of the API resource `https://artikel.ppiirlandia.com/api`) review | Writers: their own articles only, through their sign-in. The board: every article sent for review with its versions and log, and the real writer's name also when the writer chose Anonim (`artikel.review_names`), never their own article. Its server uses the `ppi_artikel` role: reads `artikel.articles`, `artikel.versions`, `artikel.images` and `artikel.decisions` and changes them only through the `artikel.*` functions, which check the account ID and the rules; reads only the writer's own name (Logto) and university and level (`ppi.members`) through `artikel.whoami`; never `artikel.feed`, other Logto tables or `ppi` ([`sql/artikel.sql`](../sql/artikel.sql)). Photo files: only the bucket `ppi-ie-artikel-images` (europe-west1, public access prevention enforced), through the service account `ppi-ie-artikel`, which has rights on that bucket only | Secret Manager secret `ppi-ie-artikel-config` (database login and the board channel's Discord webhook), readable only by the service account `ppi-ie-artikel` |
| Jastip Market (`jastip.ppiirlandia.com`, Cloud Run `ppi-ie-jastip`, [apps/jastip](../../jastip)): every member with `app:jastip` (all five roles) posts and browses; accounts with the role `board` (`jastip:review` of the API resource `https://jastip.ppiirlandia.com/api`) review | Posters: their own posts, with their contact, through their sign-in. Members: posts in the market (route, dates, weight, fee), the poster's name on a post's page, and a poster's contact only through the contact button (counted, 20 a day). The board: every post sent for review with its log, changes, reports (never the reporter) and the poster's earlier posts, never a contact and never their own post. Its server uses the `ppi_jastip` role, which reads no table directly and reads and changes them only through the `jastip.*` functions, which check the account ID and the rules; from Logto only the poster's own name (`jastip.whoami`) and whether a poster still has `app:jastip` and is not suspended; never other Logto tables or `ppi` ([`sql/jastip.sql`](../sql/jastip.sql)) | Secret Manager secret `ppi-ie-jastip-config` (database login and the board channel's Discord webhook), readable only by the service account `ppi-ie-jastip` |
| IT panel, link pages (notice v1.8 section 5) | Every page and name, with the owner's or assignee's name and sign-in email; hides a misused page with a reason and shows it again; reserves a name, assigns or reassigns it, and deletes a reserved name without a page; each logged in `ppi.it_changes`. Never edits, adds or deletes a page or link (`ppi_it_panel`, [`sql/it-panel.sql`](../sql/it-panel.sql)) | As the IT panel above |
| KPU import tool, run by the IT lead on their own computer (MEM-13) | With a temporary Logto app (deleted the same day): finds, creates and names accounts, adds `student` / `alumni`; with `ppi_member_data`: the `ppi` rows. Takes only name, campus email, university, study level, expected graduation; prints counts only ([tools/import/README.md](../tools/import/README.md)) | The KPU file stays on that computer and is deleted after the import |
| Lifecycle job (GitHub Actions `sso-lifecycle`, daily 13:00 Dublin time): `ppi-lifecycle-ci` app and the `ppi_lifecycle` role (Neon) | Logto Management API, all of it (Logto OSS has no narrower key); the script reads users, roles and `custom_data`, writes `custom_data`, changes the role `student` to `alumni` after graduation (MEM-16) and deletes unverified sign-ups after 3 months, never anything else. `ppi_lifecycle`: the five `ppi` tables, statistics add-only, and the IT change log (deletes rows older than 1 year, adds its own student to alumni rows, cannot see who made a change); never Logto's tables ([`sql/lifecycle-role.sql`](../sql/lifecycle-role.sql)). Dry run until IT switches it on; more than 5 deletions wait for a person; logs counts only ([tools/lifecycle/README.md](../tools/lifecycle/README.md)) | `SSO_LIFECYCLE_APP_ID`, `SSO_LIFECYCLE_APP_SECRET`, `SSO_LIFECYCLE_DB_URL`, only in the `sso-lifecycle` environment, runs only from `main` |
| Backup job (GitHub Actions `sso-backup`, daily, scheduled 13:17 Dublin time): `ppi_sso_backup` role (Neon) and the `ppi-ie-sso-backup` service account | `ppi_sso_backup`: reads every table (both tenants, `ppi`, `shortlink`, `tree`, `blast`, `artikel` and `jastip`, with BYPASSRLS because of Logto's row-level security), changes nothing ([`sql/backup-role.sql`](../sql/backup-role.sql)). The dump is encrypted in memory to the IT lead's age key before it is written. The service account can only add files to the backup bucket (no list, read, delete or overwrite) ([backup-restore.md](backup-restore.md)) | `SSO_BACKUP_DB_URL`, only in the `sso-backup` environment, runs only from `main`; Google access through Workload Identity, only from that environment |
| IT lead (age key holder) | Decrypts a backup, for a restore or a restore test on a temporary Neon branch | age private key, offline |
| GitHub / CI | Code and **fake** test data only | Public repository |

## Third parties (processors and recipients)

| Who | What for | Location | Personal data |
| --- | --- | --- | --- |
| Google Cloud (Cloud Run, Secret Manager, Cloud Logging, IAP, Cloud Storage) | Hosting, database URL, logs, admin access control, encrypted backups (30 days), Tulis Artikel's photos (bucket `ppi-ie-artikel-images`, private, soft delete 7 days, notice v1.10 §5) | europe-west1 (Belgium) | Everything passes through; app logs (see above); IAP sees the admin's Google account |
| Neon | PostgreSQL database | Frankfurt (EU) | All data above |
| Brevo | Sending sign-in codes, Blast Mail and the IT panel's email after a first approval (SMTP relay, a separate SMTP key for each) | EU (France) | Recipient email, the code, the Blast Mail email (with the recipient's name if the sender used {nama}) or the approval email (name and sign-in email), sending logs **1 month**. Brevo's open and click tracking stays on (board decision, task #blastmail): it records whether an email was opened and links were clicked; PPI looks only at the totals in Brevo, and no tracking data comes into our apps (notice v1.9 §5) |
| Discord | Sign-up alert to the verifiers' channel, sent by the IT panel's server ([signup-alert.md](../../it/docs/signup-alert.md)); Tulis Artikel's alert to the board's private channel when an article is sent for review; Jastip Market's alert to the board's private channel when a post is sent for review or reported | US/global | **None**: a fixed text, a role mention and the panel link; only the post time. Tulis Artikel: one fixed line with the review page's address, no mention, never the writer's name or the title. Jastip Market: one fixed line with the review page's address, no mention, never the poster's name, route or contact |
| Docker Hub | Logto image download by Cloud Run | US/global | None |
| GitHub | Code, CI, daily jobs (clean-up, lifecycle, backup) | US/global | Logs: row counts, backup file names and sizes. The lifecycle and backup jobs read member data on GitHub-hosted runners, in memory only; the backup leaves the runner only encrypted. In the privacy notice since v1.3 (§5) |
| Logto Inc. (`logto.io`) | Logo on the **admin** sign-in page only. The member sign-in page shows the PPI logo from `sso.ppiirlandia.com` itself and hides the "Powered by Logto" link ([branding.md](branding.md)) | Global CDN | Admin's IP address and browser, through the image request. No member data |
| jsDelivr (`cdn.jsdelivr.net`) | Code editor in the admin console | Global CDN | Admin's IP address and browser |
| Have I Been Pwned (`api.pwnedpasswords.com`) | Checking the **admin** password against leaks when it is set | Global | First 5 characters of the password's SHA-1 hash, from the server. No email, no IP of the admin |

Turned off: Logto's usage survey (`LOGTO_OSS_SURVEY_ENDPOINT=""`) and licence
usage reporting. No analytics.

## Retention summary

| Data | Kept for |
| --- | --- |
| Account | While a member (AD Pasal 18: until 5 years after graduation or leaving Ireland) |
| Jaringan Alumni account | While the member consents |
| End of membership, no answer about Jaringan Alumni | Deleted after 3 months |
| No sign-in for 3 years | Deleted, after an email 30 days before |
| Left under ART Pasal 6, or the member deletes the account | Deleted within 3 months |
| Self sign-up that IT cannot verify (notice §6) | Deleted after 3 months |
| Phone, county | Until consent is withdrawn |
| IT change log | 1 year (the member is taken out at once when their account is deleted) |
| Sign-up alert list (account ID) | With the account |
| Approval email list (account ID, state, time) | With the account |
| Short links | Until the member deletes them; then only the code stays. The creator ID goes at once when the account is deleted; the link keeps working |
| Link pages | Personal page: until the member deletes it, or at once with the account. Old handles: 90 days, then deleted daily. Organisation page: stays; the assignee ID goes with the assignee's account |
| Blast Mail | Recipient addresses with their names 30 days after the last sending; unsent drafts 30 days after the last change; sent blasts (content, sender, times, totals) 1 year; the log of who opened the member list 1 year; daily counts 30 days. Stop list (fingerprints only): kept |
| Tulis Artikel | Drafts and "Perlu revisi" not sent again: 12 months after the last change (warning 30 days before). Rejected: 90 days after the decision. Waiting or approved: until live, withdrawn or deleted. Live: until taken down or deleted. Old versions: 90 days after a newer one (the writer's original and the board's fix stay with the article). Unused photos: 7 days, then 7 days of soft delete in the bucket. Account deleted: unpublished articles and photos at once; live articles stay as "Anggota PPI Irlandia" |
| Jastip Market | Closed or taken down: contact deleted and name hidden at once. Unsent drafts and "Perlu revisi": after "Terima barang sampai". Contact and name: 30 days after "Barang diserahkan". Details, fee, change and review logs, reports: 6 months after it. Short history (route, dates, maximum weight, status): until the member deletes it. Daily contact counts: after their day. Account deleted: all its posts at once |
| Anonymous statistics | Permanent |
| Encrypted backups | 30 days |
| Activity logs (IP, email) | 30 days |
| Webhook call bodies in Logto's `logs` (whole account) | About 1 day (next daily purge) |
| Brevo sending logs | 1 month |
| Daily active users | 90 days |
| Email codes, expired sessions and tokens, rate-limit records | 1 day |
| Cloud Run request logs | Not kept |

## Member rights

Requests to **ppi.irlandia@ppi.id**, answered within 1 month (notice §7).
Complaints: Data Protection Commission (www.dataprotection.ie).

- **Access / copy:** the admin exports the member's account from the console
  (Users > member > details) and their activity log entries.
- **Correction:** the admin edits the account. University, study level,
  expected graduation and programme length are confirmed by IT, because they
  decide membership type; phone and county the member changes in Settings
  (once the consent screen ships).
- **Withdrawing consent:** phone or county is deleted at once; Jaringan Alumni
  ends with the account's deletion.
- **Deletion:** the admin deletes the account. Logto deletes the member's
  sessions, consents and roles with it. Activity log entries stay until the
  30-day purge. Encrypted backups (`gs://ppi-ie-sso-backups`, europe-west1,
  the job can only add files) keep it up to 30 days, then the bucket deletes
  them.
