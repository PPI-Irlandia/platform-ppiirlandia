# Backup plan

This page says what a backup must cover and how it must be protected. The
daily job that follows it is `sso-backup`: how it works, its setup, restore
and restore test are in [backup-restore.md](backup-restore.md). It must run,
and one restore test must pass, **before the first real member** is added.

Neon's own history (point-in-time restore) is a second safety net. Its
window depends on the Neon plan: check it in the Neon console (project
`ppi-ie-sso` > Settings).

## What is in the database

Everything Logto knows lives in the one Neon database `logto`:

| What | Why it matters for backups |
| --- | --- |
| Member accounts: email, name, roles, app access | Personal data ([data-map.md](data-map.md)) |
| Admin account: username, password hash, MFA secrets and backup codes | Lets someone sign in to the console |
| OIDC signing keys (`logto_configs`) | Lets someone **sign valid sign-in tokens for every connected app** |
| Cookie keys (`logto_configs`) | Lets someone forge Logto sessions |
| Brevo SMTP key (`connectors`) | Lets someone send email as PPI Irlandia |
| App secrets (`applications`) | Lets someone act as a connected app |
| Activity logs (30 days), sessions, email codes (1 day) | Personal data: IP addresses, emails |

So **a copy of the database is as sensitive as the live service**. Anyone
with a readable dump can impersonate every member in every connected app.

## Rules for any backup

1. **Encrypted before it leaves the job**, to a public key (for example
   [age](https://age-encryption.org)), with the private key kept offline by a
   named custodian. Never a plain `pg_dump` file in a bucket, on a laptop or
   in GitHub.
2. **Read-only database role, created with SQL** (not in the Neon console,
   which would make it a `neon_superuser` member), like 2FAuth's
   `twofauth_backup`. It needs read access to all Logto tables, including
   `logto_configs` and `connectors`, and BYPASSRLS, because Logto's
   row-level security hides both tenants from every role but the owner
   (`ppi_sso_backup`, [backup-restore.md](backup-restore.md#what-protects-it)).
3. **EU storage** (europe-west1), private bucket, uniform access, no public
   access, the job can create objects but not read or delete them.
4. **Kept 30 days**, then deleted by a lifecycle rule (GDPR-10), soft delete
   off. A restored backup brings back deleted members and old activity logs:
   after a restore, rerun the purge (`sso-log-purge`, manual run) and re-apply
   any member deletions made since the backup date.
5. **Restore test** into a separate Neon branch, never over production, with
   the services pointed at it only for the test. Write down the date and
   result in the IT log.

## After a restore

- Run `sso-log-purge` by hand.
- Re-delete members who asked for deletion after the backup date (keep a
  list of deletion requests, without their data, for this).
- If the backup may have leaked: rotate the OIDC signing keys and cookie keys
  in the console (tenant settings, signing keys section), the Brevo SMTP key, the
  `logto` database password and every app secret, and sign everyone out.

## Logto version and backups

Logto upgrades the database when a new version starts ([updates.md](updates.md)).
A backup can only be restored with the Logto version that made it, or
a newer one. The job writes the Logto version into each file name
(`sso-...-logto-X.Y.Z.dump.age`).
