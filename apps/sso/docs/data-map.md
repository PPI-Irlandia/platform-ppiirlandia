# Data map: SSO PPI-IE (`sso.ppiirlandia.com`)

Controller: PPI Irlandia. Contact for data questions: the PPI Irlandia IT team
(official contact address: **to be added**, blocker 2).

**Purpose.** One sign-in for PPI Irlandia members (Indonesian students in
Ireland and alumni) to the association's own apps (later: the member
dashboard and article writing). The IT team decides which apps each role
(student, alumni, board) may use.

> **Blockers before any real member data** (see [README](../README.md#blockers-before-any-real-member-data)):
>
> 1. **Lawful basis: not decided.** The board writes it here.
> 2. **Privacy notice: placeholder.** `https://sso.ppiirlandia.com/ppi/privacy`
>    must be replaced with the approved notice, matching this page.
>
> Also before the first real member: a backup job that follows
> [backup-plan.md](backup-plan.md), and the logo moved off logto.io
> ([branding.md](branding.md)).

**Phase 1 holds no real member data**: only the admin account and IT test
accounts. Tests and CI use made-up data only (`example.com`, generated
passwords).

## Personal data held (Neon, database `logto`)

| Data | Whose | Table | Why | Kept for |
| --- | --- | --- | --- | --- |
| Email, name, roles, custom data (for example student or alumni), created and last sign-in time | Members | `users`, `users_roles`, `organization_*` | Account and app access | Until an admin deletes the account |
| Admin: username, password hash | Admin | `users` (tenant `admin`) | Console sign-in | Until deleted |
| Activity log: event, time, **IP address, browser (user agent), email** for code requests and sign-ins | Members, admin, anyone trying to sign in | `logs` | Security monitoring and support (SEC-17). [Recorded GDPR-07 exception](../../../GUARDRAIL-EXCEPTIONS.md#gdpr-07-logto-activity-log-in-the-database) | **30 days** (daily purge) |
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
| Cloud Run request logs (IP, full URL, browser) | Every request | **Not kept**: excluded before the service is public ([setup.md](setup.md) step 5) |
| Cloud Logging, app output | Start-up and error messages. `run.js` removes Logto's request lines, email addresses and the base-role password before they are written | Bucket default (30 days). Treat as personal data: an unexpected error could still contain some |
| GitHub Actions | `sso-log-purge`: only the number of deleted rows. `sso-config`: names of apps, roles, permissions and sign-in settings, never users, secrets or Logto's error messages | GitHub's default (90 days) |

## Access

| Who | Can access | How |
| --- | --- | --- |
| Each member | Their own sign-in | Sign-in page |
| Logto admin (one account, IT lead) | All member accounts, activity logs, settings, SMTP key | Admin console, only through IAP |
| Google accounts on the IAP allow list | Reach the admin console's sign-in page (still need the Logto admin account) | Google sign-in |
| Google Cloud project owners | Database URL secret, logs, services | Google Cloud console, audited |
| Neon project members | The whole database | Neon console |
| `logto_purge` role (GitHub Actions) | Can only run the clean-up function | `SSO_PURGE_DB_URL` secret |
| `ppi-config-ci` app (GitHub Actions, `sso-config`) | Logto Management API, all of it (Logto OSS has no narrower key). The script only reads and changes apps, API resources, roles and sign-in settings, never users ([settings-as-code.md](settings-as-code.md)) | `SSO_CONFIG_APP_SECRET`, only in the `production` environment; every run needs a reviewer |
| GitHub / CI | Code and **fake** test data only | Public repository |

## Third parties (processors and recipients)

| Who | What for | Location | Personal data |
| --- | --- | --- | --- |
| Google Cloud (Cloud Run, Secret Manager, Cloud Logging, IAP) | Hosting, database URL, logs, admin access control | europe-west1 (Belgium) | Everything passes through; app logs (see above); IAP sees the admin's Google account |
| Neon | PostgreSQL database | Frankfurt (EU) | All data above |
| Brevo | Sending sign-in codes (SMTP relay) | EU (France) | Recipient email, the code, sending logs **1 month** |
| Docker Hub | Logto image download by Cloud Run | US/global | None |
| GitHub | Code, CI, daily clean-up job | US/global | None (fake test data, row counts) |
| Logto Inc. (`logto.io`) | Default logo on the member sign-in page (until replaced, [branding.md](branding.md)) and on the **admin** sign-in page (always) | Global CDN | Visitor's IP address and browser, through the image request |
| jsDelivr (`cdn.jsdelivr.net`) | Code editor in the admin console | Global CDN | Admin's IP address and browser |
| Have I Been Pwned (`api.pwnedpasswords.com`) | Checking the **admin** password against leaks when it is set | Global | First 5 characters of the password's SHA-1 hash, from the server. No email, no IP of the admin |

Turned off: Logto's usage survey (`LOGTO_OSS_SURVEY_ENDPOINT=""`) and licence
usage reporting. No analytics.

## Retention summary

| Data | Kept for |
| --- | --- |
| Activity logs (IP, email) | 30 days |
| Brevo sending logs | 1 month |
| Daily active users | 90 days |
| Email codes, expired sessions and tokens, rate-limit records | 1 day |
| Cloud Run request logs | Not kept |

## Member rights

- **Access / copy:** the admin exports the member's account from the console
  (Users > member > details) and their activity log entries.
- **Correction:** the admin edits the account.
- **Deletion:** the admin deletes the account. Logto deletes the member's
  sessions, consents and roles with it. Activity log entries stay until the
  30-day purge. Encrypted backups (when they exist) keep it up to 30 days.
