# SSO PPI-IE (Logto)

One sign-in for PPI Irlandia members (Indonesian students in Ireland and
alumni), using [Logto](https://logto.io) OSS. Members sign in with a one-time
code sent to their email (no passwords, never ID uploads). Later apps (the
dashboard at platform.ppiirlandia.com, article writing) will use the same
sign-in. 2FAuth keeps its own login.

**Phase 1 (this folder): Logto only, on existing infrastructure.** No member
data may be imported until the blockers below are cleared.

## Blockers before any real member data

1. ~~**Lawful basis**~~: decided in the approved privacy notice (now v1.14; section 3 gained the short links in v1.7, the link pages in v1.8, Blast Mail in v1.9, Tulis Artikel in v1.10, Jastip Market in v1.11, the personal email of alumni in v1.12, the names in Blast Mail in v1.13, and Program studi with the use of the required data under ART Pasal 4 ayat (2) in v1.14),
   written into [docs/data-map.md](docs/data-map.md#lawful-basis-privacy-notice-v114-3).
2. ~~**Privacy notice**~~: the newest version at
   `https://sso.ppiirlandia.com/ppi/privacy`, every version at
   `/ppi/privacy/v<version>` (see [Privacy notice versions](#privacy-notice-versions)).
   New wording needs IT lead approval and a new version (MEM-01).

Still open before the first real member: the backup job switched on
(built: [docs/backup-restore.md](docs/backup-restore.md), setup step 8c,
and one restore test), and the consent screen, Neon
tables and lifecycle job (built, in dry run until IT switches it on) of
[docs/member-data.md](docs/member-data.md). See the
[data map](docs/data-map.md).

## How it runs

```
member ──HTTPS──> ppi-ie-sso (sso.ppiirlandia.com)          public after setup
                    └─ run.js front :8080 ─> Logto :3001 ─┐
admin ──IAP──────> ppi-ie-sso-admin (super-sso.ppiirlandia.com)  never public
                    └─ run.js front :8080 ─> Logto :3001 ─┤
                                                          └─> Neon PostgreSQL 17 (Frankfurt)
```

- Both Cloud Run services (europe-west1) run the official image
  `docker.io/svhd/logto`, unchanged, straight from Docker Hub and pinned by
  digest ([deploy/image.txt](deploy/image.txt)). Nothing is built or stored in
  Artifact Registry.
- [runtime/run.js](runtime/run.js) is the container's main process, passed in
  as a setting. It prepares and upgrades the database (core service only),
  starts Logto, and sits in front of it to:
  - remove `X-Forwarded-Host`/`Forwarded` headers. Logto picks the admin
    console by host name, and it trusts proxy headers. Without this, anyone
    could reach the admin console through the public service, around IAP.
  - refuse requests for the admin host on the public service, and anything
    else on the admin service.
  - keep only the visitor address Cloud Run adds to `X-Forwarded-For`.
  - serve the privacy notice page, and the sign-in page's files: the
    favicon at `/ppi/brand/ppi-8bit-sky-blue.svg` (setting
    `PPI_BRAND_LOGO`), the official logo at `/ppi/brand/ppi-logo-main.svg`,
    the same logo as a PNG for the code emails at
    `/ppi/brand/ppi-logo-main-email.png` and four fonts at `/ppi/fonts/`
    (base64 parts in `PPI_BRAND_LOGO_MAIN_n`, `PPI_BRAND_LOGO_EMAIL_n` and
    `PPI_FONT_*_n`, checked by SHA-256; from `assets/brand/` and
    `assets/ui/fonts/`; [docs/branding.md](docs/branding.md)).
  - refuse JSON nested deeper than 32 or larger than 512 KB (and form bodies
    over 56 KB) before Logto parses it, without parsing it itself (SEC-15
    exception for the image's Node, see GUARDRAIL-EXCEPTIONS.md).
  - keep request URLs, email addresses and the database base-role password
    out of Cloud Logging.
- Logto runs on port 3001 with `ADMIN_DISABLE_LOCALHOST=1`, so the admin
  console exists only at `ADMIN_ENDPOINT`, never on a second port.
- A daily GitHub Actions job deletes activity logs after 30 days, webhook
  call logs (they carry the whole account) at every run, and used email codes
  and expired sessions after 1 day, and old tree handles after their 90 days
  ([sql/purge-role.sql](sql/purge-role.sql)).

## Files

| Path | What |
| --- | --- |
| `deploy/image.txt` | Logto image, tag and digest |
| `deploy/env.yaml` | Plain settings for both services |
| `deploy/secrets.txt` | Secret Manager references (names and versions only) |
| `runtime/run.js` | Container main process (see above) |
| `runtime/privacy/v<version>.html` | Privacy notice pages, one per published version (Bahasa Indonesia); never changed after merge |
| `docs/privacy-notice/versions.json` | Published versions: effective date and SHA-256 of notice and page |
| `scripts/check_privacy_versions.sh` | CI: published versions on `main` were not changed or deleted |
| `scripts/render_env.sh` | Builds the full settings file for one service |
| `scripts/check_image.sh` | Checks the tag still points to the pinned digest |
| `sql/setup.sql` | Turns member self-registration off at setup (`config/logto.yaml` opens it later, MEM-14), links the privacy page |
| `sql/purge-role.sql` | Limited role and function for the daily clean-up |
| `sql/backup-role.sql` | Read-only role `ppi_sso_backup` for the daily backup (reads every table, changes nothing) |
| `backup/` | Backup image (`pg_dump` 17 + age 1.4.0), `backup.sh` (dump and encrypt) and `restore.sh` (restore into a new, empty database) ([backup-restore.md](docs/backup-restore.md)) |
| `sql/ppi-members.sql` | Member tables in schema `ppi` (IT-held data, consents, statistics) and their one limited role `ppi_member_data` ([member-data.md](docs/member-data.md#3-neon-schema-ppi-it-held-data)) |
| `sql/it-panel.sql` | The IT change log `ppi.it_changes` (kept 1 year), the sign-up alert list `ppi.signup_alerts` (account IDs already announced in Discord, [signup-alert.md](../it/docs/signup-alert.md)), the approval email list `ppi.approval_emails` (account ID, state, time, [approval-email.md](../it/docs/approval-email.md)) and the IT panel's limited role `ppi_it_panel` ([apps/it](../it/README.md), MEM-15); run after `ppi-members.sql`, then `lifecycle-role.sql` again |
| `sql/shortlink.sql` | The link shortener's table `shortlink.links` (a deleted link keeps only its code; the creator ID goes with the account) and its limited role `ppi_shortlink` ([apps/shortlink](../shortlink), notice v1.7, [member-data.md](docs/member-data.md#3a-neon-schema-shortlink-short-links-notice-v17)); run before `it-panel.sql`, then `it-panel.sql` and `backup-role.sql` again |
| `sql/tree.sql` | The link pages' tables `tree.names`, `tree.pages` and `tree.links` (a personal page goes with its account; an organisation page stays and only its assignee ID goes; old handles blocked 90 days, then deleted by the daily clean-up) and their limited role `ppi_tree`, which changes pages only through four checked functions ([apps/tree](../tree), notice v1.8, [member-data.md](docs/member-data.md#3b-neon-schema-tree-link-pages-notice-v18)); run in this order: `tree.sql`, then `it-panel.sql`, `backup-role.sql` and `purge-role.sql` again |
| `sql/blast.sql` | Blast Mail's tables `blast.blasts`, `blast.recipients`, `blast.daily_usage` and `blast.stop_list` (keyed fingerprints only, never addresses) and their limited role `ppi_blast`, which changes them only through checked functions ([apps/blast](../blast), notice v1.9, [member-data.md](docs/member-data.md#3c-neon-schema-blast-blast-mail-notice-v19)); run in this order: `blast.sql`, then `backup-role.sql` and `purge-role.sql` again ([setup 8g](docs/setup.md#8g-blast-mail-notice-v19)) |
| `sql/artikel.sql` | Tulis Artikel's tables `artikel.articles`, `artikel.versions`, `artikel.images`, `artikel.decisions` and `artikel.image_trash`, the view `artikel.feed` for the future website (opened to no role yet), and their limited role `ppi_artikel`, which changes them only through checked functions; a deleted account's unpublished articles go, live ones stay as "Anggota PPI Irlandia" ([apps/artikel](../artikel), notice v1.10, [member-data.md](docs/member-data.md#3d-neon-schema-artikel-tulis-artikel-notice-v110)); run in this order: `artikel.sql`, then `backup-role.sql` and `purge-role.sql` again ([setup 8h](docs/setup.md#8h-tulis-artikel-notice-v110)) |
| `sql/jastip.sql` | Jastip Market's tables `jastip.posts`, `jastip.contacts`, `jastip.changes`, `jastip.decisions`, `jastip.reports` and `jastip.contact_counts`, and their limited role `ppi_jastip`, which reads and changes them only through checked functions (never the contacts table directly; it also checks the poster still has `app:jastip`); a deleted account's posts go at once ([apps/jastip](../jastip), notice v1.11, [member-data.md](docs/member-data.md#3e-neon-schema-jastip-jastip-market-notice-v111)); run in this order: `jastip.sql`, then `backup-role.sql` and `purge-role.sql` again ([setup 8i](docs/setup.md#8i-jastip-market-notice-v111)) |
| `tools/import/` | KPU import tool, run only by the IT lead on their own computer (MEM-13, [README](tools/import/README.md)) |
| `config/logto.yaml` | Logto apps, API resources, roles, sign-in page, sign-in page texts, Account API settings and webhooks, as code ([settings-as-code.md](docs/settings-as-code.md)) |
| `docs/institutions.json` | The one list of higher-education institutions in Ireland: official names (the university field offers only these; the import tool maps KPU names to them) and email domains (self sign-ups outside them are flagged for IT; the list never verifies anyone, MEM-14). Official sources inside; changes by pull request, approved by the IT lead |
| `tools/institutions.js` | Reads and checks that list; matches a name (any case, accents, punctuation) or an address (exact domain or a subdomain) |
| `config/sync.mjs` | Applies `logto.yaml` through Logto's Management API (check or apply) |
| `tests/` | Node unit tests for run.js, end-to-end tests with Docker |

Workflows: `.github/workflows/sso-ci.yml` (tests), `release.yml` (after a
merge: previews `config/logto.yaml` without approval, then one `production`
approval deploys the SSO, applies the settings and deploys the other changed
apps, in that order; [docs/release.md](../../docs/release.md)),
`sso-deploy.yml` and `sso-config.yml` (the same by hand, Run workflow), `sso-log-purge.yml` (daily), `sso-lifecycle.yml` (daily),
`sso-backup.yml` (daily encrypted backup).

## Docs

1. [setup.md](docs/setup.md): from "deployed" to "in use", in order. Start here.
2. [first-admin.md](docs/first-admin.md): the first admin account and its second factor (IAP + Google 2-Step Verification).
3. [email.md](docs/email.md): Brevo SMTP and sign-in by email code.
4. [branding.md](docs/branding.md): logo, colours, texts.
5. [backup-plan.md](docs/backup-plan.md): what a backup must cover; [backup-restore.md](docs/backup-restore.md): the daily backup job, restore and restore test.
6. [updates.md](docs/updates.md): updating Logto.
7. [data-map.md](docs/data-map.md): personal data, where it goes, how long.
8. [settings-as-code.md](docs/settings-as-code.md): changing Logto apps, roles and settings through `config/logto.yaml`.
9. [member-data.md](docs/member-data.md): member data model for all apps, Neon tables and lifecycle jobs (phase 1 built, in dry run: [tools/lifecycle/](tools/lifecycle/README.md)).
10. [corrections.md](docs/corrections.md): how IT reviews the study corrections members asked for (SQL in the admin session).
11. [privacy-notice/](docs/privacy-notice/): the approved notices (current: [v1.8.md](docs/privacy-notice/v1.8.md)), consent screens, information bar and dashboard messages.

## Privacy notice versions

`run.js` serves the notice on the member service (core) only:

| Address | Shows |
| --- | --- |
| `/ppi/privacy` | The newest version (the Logto sign-in page links here) |
| `/ppi/privacy/v1.14`, `/ppi/privacy/v1.13`, …, `/ppi/privacy/v1.8`, `/ppi/privacy/v1.7`, `/ppi/privacy/v1.6`, `/ppi/privacy/v1.5`, `/ppi/privacy/v1.4`, `/ppi/privacy/v1.3`, `/ppi/privacy/v1.2`, `/ppi/privacy/v1.1`, `/ppi/privacy/v1.0`, … | That version exactly as published; older ones with the banner "Ini versi lama Pemberitahuan Privasi. Lihat versi terbaru" |
| Any other `/ppi/privacy/…` | 404 |

The banner is added when the page is served, so published files never
change. `render_env.sh` puts each `runtime/privacy/v<version>.html` in its own
setting `PPI_PRIVACY_V<major>_<minor>`, compressed (gzip, then base64),
because Cloud Run allows 32 KiB per setting and v1.13 was at 28,963 bytes
before that. `run.js` unpacks them once at the start, with Node's own zlib, and
refuses to start if one is damaged (Cloud Run then keeps the running version).
A page now takes about a third of its size; `render_env.sh` stops at 30,000
compressed bytes. `test_privacy.js` checks that every version served is its
published file, byte for byte.

Publishing a new version (after the IT lead approves the wording, MEM-01):

1. Add `docs/privacy-notice/v<new>.md` (the approved file, unchanged) and
   `runtime/privacy/v<new>.html` (part A word for word, with a "Riwayat
   versi" section listing every version).
2. Add an entry to `docs/privacy-notice/versions.json` with the effective
   date (the merge date), the placeholders filled in, and both SHA-256 sums
   (`sha256sum`).
3. Never edit or delete an older version's files or entry: tests and
   `scripts/check_privacy_versions.sh` fail.

v1.8 (link pages `tree.ppiirlandia.com`: two section 3 rows, sections 5 and 6) takes the merge
date, so its date is a placeholder, **24 Desember 2026**, until the merge day
is known (it cannot be earlier than v1.7's 24 Desember 2026). Before merge,
change it in three places on the branch: `effective` and the
`[tanggal berlaku]` value in the v1.8 entry of `versions.json`, and the v1.8
row of the "Riwayat versi" table in `runtime/privacy/v1.8.html`. Then put the
new `sha256sum apps/sso/runtime/privacy/v1.8.html` in `page_sha256` and run
`node apps/sso/tests/test_privacy.js`. `v1.8.md` keeps "[tanggal berlaku]",
so its sum does not change. Once merged, the date is final (v1.4's to
v1.7's dates were final at their merge the same way).

v1.11 (Jastip Market `jastip.ppiirlandia.com`: three section 3 rows, sections
5 and 6) uses the same placeholder way: its date is **28 Desember 2026**
(`2026-12-28`), the planned merge day. If the merge moves, change it in the
same three places (the v1.11 entry of `versions.json` twice and the v1.11 row
of "Riwayat versi" in `runtime/privacy/v1.11.html`), then update
`page_sha256` and run `node apps/sso/tests/test_privacy.js`.

v1.12 (alumni sign-up with a personal email, automatic change to alumni:
the campus email row of section 3, section 4) uses the same placeholder way:
its date is **29 Desember 2026** (`2026-12-29`), the planned merge day. If the
merge moves, change it in the same three places (the v1.12 entry of
`versions.json` twice and the v1.12 row of "Riwayat versi" in
`runtime/privacy/v1.12.html`), then update `page_sha256` and run
`node apps/sso/tests/test_privacy.js`.

v1.13 (Blast Mail: recipients' names, and the board and IT can pick from the
active members: sections 3, 5 and 6) uses the same placeholder way: its date
is **31 Desember 2026** (`2026-12-31`), the planned merge day. If the merge
moves, change it in the same three places (the v1.13 entry of `versions.json`
twice and the v1.13 row of "Riwayat versi" in `runtime/privacy/v1.13.html`),
then update `page_sha256` and run `node apps/sso/tests/test_privacy.js`.

v1.14 (Program studi: a new section 3 row, one sentence in section 6 and the
paragraph on ART Pasal 4 ayat (2) under the section 3 table) uses the same
placeholder way: its date is **1 Januari 2027** (`2027-01-01`), the planned
merge day. If the merge moves, change it in the same three places (the v1.14
entry of `versions.json` twice and the v1.14 row of "Riwayat versi" in
`runtime/privacy/v1.14.html`), then update `page_sha256` and run
`node apps/sso/tests/test_privacy.js`.

## Tests

```sh
node apps/sso/tests/test_runjs.js   # run.js helpers, no Docker
node apps/sso/tests/test_privacy.js # each privacy page = its approved notice, word for word; pinned
(cd apps/sso/config && npm ci --ignore-scripts && npm test)   # settings sync, no Docker
sh apps/sso/tests/run.sh            # end-to-end, needs Docker; fake data only
```
