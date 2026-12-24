# Data map: 2FAuth (`2fa.ppiirlandia.com`)

Controller: PPI Irlandia. Contact for data questions: the PPI Irlandia IT team.

**Purpose.** Let authorised PPI Irlandia officers keep and share the
two-factor (2FA) codes of the association's own online accounts, so access
does not depend on one person's phone.

**Lawful basis (proposed, to be confirmed by the board):** legitimate
interests (GDPR Art. 6(1)(f)) in keeping the association's accounts secure
and available. Only people the association gives an account are users; there
is no public registration.

## Personal data held

| Data | Whose | Where | Why | Kept for |
| --- | --- | --- | --- | --- |
| Name, email, password hash, admin flag, preferences, last seen time | Users | Neon (table `users`) | Sign-in, account management | Until the account is deleted by an admin |
| Passkey public keys and their names | Users | Neon (`webauthn_credentials`) | Passkey sign-in | Until revoked or account deleted |
| 2FA accounts: service, account name (may be an email), secret, icon | Users; the account name may identify someone | Neon (`twofaccounts`); secret and account name **encrypted** with APP_KEY | The service itself | Until deleted by the user or with the account |
| Sharing: which user shares which 2FA account with whom | Users | Neon | Code sharing | Until unshared or deleted |
| Sign-in history: IP address, browser (user agent), time, success, method | Users and anyone trying to sign in | Neon (`auth_logs`) | Security monitoring | **90 days**, purged at every start (`AUTHENTICATION_LOG_RETENTION=90`) |
| Code requests: requester and owner name and email, IP address, time | Users | Neon (`otp_logs`) | Audit of who viewed shared codes | **90 days**, purged at every start (`OTP_LOG_RETENTION=90`) |
| Sessions: user, IP address, browser, encrypted session data | Users | Neon (`sessions`) | Staying signed in | Session lifetime; expired rows removed by Laravel's session clean-up |
| Rate-limit counters: email and IP address of sign-in attempts | Anyone trying to sign in | Neon (`cache`) | Brute-force protection | Minutes; expired rows deleted at every start |
| Password reset tokens: email, hashed token | Users | Neon (`password_reset_tokens`) | Admin-sent password reset | 60 minutes; expired rows deleted at every start |
| API tokens (hashed identifiers) | Users | Neon (`oauth_*`) | Optional API access | Until revoked or expired |
| Encrypted daily backups of all of the above | All of the above | Cloud Storage `ppi-ie-2fauth-backups` (europe-west1), age-encrypted | Disaster recovery | **30 days**, then deleted (lifecycle rule, no soft delete) |
| Request logs: IP address, URL, browser, time | Visitors | Google Cloud Logging (Cloud Run request logs) | Platform operation | Not kept: excluded from the `_Default` sink before the service is public (required, [setup.md](setup.md) section 3 step 5). Only the admin's own proxy requests from before the exclusion stay, for the bucket's retention (30 days by default). |
| Reset emails: recipient, link with token and email | Users | Brevo | Sending admin-triggered password resets | Brevo logs **1 month**; no stored message copies |

Not held: no real 2FA codes in tests (only the public example secret
`JBSWY3DPEHPK3PXP`), no member data beyond users' own accounts, no analytics.

**Application logs** (container stderr, Cloud Logging) are set to warning
level and above. Lower levels would log the email and IP of every sign-in, so
the container refuses to start with them. CI scans all test logs for emails,
IPs, passwords, keys, tokens and 2FA secrets on every pull request
(`T99Logs`). Remaining possibilities: an unexpected error message from a
library could contain personal data; treat Cloud Logging as personal data.

## Access

| Who | Can access | How |
| --- | --- | --- |
| Each user | Their own 2FA accounts and ones shared with them, their own sign-in history | Web app, passkey sign-in |
| 2FAuth admins | User list, user sign-in history, settings; reset passwords, revoke passkeys. **Not** other users' 2FA secrets through the app | Web app |
| Google Cloud project owners (PPI Irlandia admin) | Secrets (incl. APP_KEY and database URL), logs, backups (encrypted) | Google Cloud console, audited |
| Neon project members | The database (2FA secrets stay encrypted without APP_KEY) | Neon console |
| age key custodian | Can decrypt backups (not the 2FA secrets inside, without APP_KEY) | Offline key |
| APP_KEY escrow holders (2 people, not the age key custodian) | The key that decrypts 2FA secrets | Offline |
| GitHub / CI | Code and **fake** test data only | Public repository |
| Backup job (GitHub Actions `2fauth-backup`, daily 03:00 Dublin time): `twofauth_backup` role (Neon) and the `ppi-ie-2fauth-backup` service account | `twofauth_backup`: reads every table, changes nothing ([`backup/readonly-role.sql`](../backup/readonly-role.sql)). The dump is encrypted in memory to the age key before it is written. The service account can only add files to the backup bucket (no list, read, delete or overwrite) ([backup-restore.md](backup-restore.md)) | `TWOFAUTH_BACKUP_DB_URL`, only in the `2fauth-backup` environment, runs only from `main`; Google access through Workload Identity, only from that environment |

## Third parties (processors and recipients)

| Who | What for | Location | Personal data |
| --- | --- | --- | --- |
| Google Cloud (Cloud Run, Secret Manager, Artifact Registry, Cloud Storage, Cloud Logging) | Hosting, secrets, backups, logs | europe-west1 (Belgium) | Everything passes through; backups encrypted; request logs |
| Neon | PostgreSQL database | Frankfurt (EU) | All app data (2FA secrets encrypted) |
| Brevo | Sending email (SMTP relay) | EU (France) | Recipient email, reset link (contains the email), anonymous click and open tracking, 1-month logs |
| GitHub | Source code, CI, daily backup (`2fauth-backup`) | US/global | The backup job reads the whole database on a GitHub-hosted runner, in memory only (2FA secrets stay encrypted with APP_KEY); the backup leaves the runner only age-encrypted. Logs: backup file name and size only. CI uses fake test data only |
| Icon sources: jsDelivr CDN, GitHub (2fa.directory, dashboard-icons) | Logo for a 2FA account, **only when a user asks** for one (automatic fetching is off) | Global CDN | The service name searched, sent from the server; no user data |

Docker Hub (through the Artifact Registry mirror) supplies the official
image; no personal data is sent.

Brevo account access: the SMTP login (`MAIL_USERNAME`) is a plain setting in
the public repository (`deploy/env.yaml`). It is an account identifier made
by Brevo, not personal data, and cannot send mail without the SMTP key, which
is kept in Secret Manager (key `mailPassword` of `ppi-ie-2fauth-config`)
and readable only by the Google Cloud project owners and the service.

## Retention summary

| Data | Kept for |
| --- | --- |
| Sign-in history, code requests | 90 days |
| Encrypted backups | 30 days |
| Brevo email logs | 1 month |
| Cloud Run request logs | Not kept (excluded before going public) |
| Password reset tokens | 60 minutes |

Deleted data disappears from backups when the last backup holding it is
deleted, at most about 31 days later (GDPR-10). Neon's own point-in-time
history also holds deleted data for its restore window (depends on the Neon
plan; check and record it in the Neon console).

## Residual risks (accepted or open)

1. **Brevo click tracking** cannot be turned off on our plan. Brevo sees
   reset links, including the token and the email in the link, and keeps logs
   for 1 month. Mitigated by admin-only resets, 60-minute single-use links,
   anonymous tracking and no stored previews. Details: [email.md](email.md).
2. **Email in the reset link** (upstream 2FAuth): conflicts with GDPR-07
   ("no personal data in URLs"). **Accepted** as a recorded exception in
   [`GUARDRAIL-EXCEPTIONS.md`](../../../GUARDRAIL-EXCEPTIONS.md) (approved by
   adityaldy, 2026-12-17, review by 2027-06-30). Conditions: admins send
   resets only after confirming identity, links expire after 60 minutes and
   work once, Brevo keeps 1 month of logs and no previews, and Cloud Run
   request logs are excluded.
3. **A password reset signs the user in once**, even with "passkey only" on
   (upstream behaviour). Mitigated as in point 1.
4. **Cloud Run request logs** hold visitor IPs and URLs (including reset
   links). **Required:** the admin excludes `run.googleapis.com/requests`
   logs of `ppi-ie-2fauth` from the `_Default` sink before the service is
   public ([setup.md](setup.md), section 3 step 5).
5. **Library error messages** might contain personal data in rare cases;
   logs are private to project owners.

## Data subject requests

- **Access / copy:** an admin can see the user's account details and
  sign-in history in the admin area; the user can export their own 2FA
  accounts from the app.
- **Erasure:** an admin deletes the user in the admin area. Then check that
  no sign-in history or code request rows remain for them (otherwise they
  expire within 90 days). Backups holding the data are deleted within about
  31 days.
- **Questions or complaints:** the PPI Irlandia IT team; the Irish Data
  Protection Commission.
