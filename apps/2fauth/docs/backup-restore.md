# Backup and restore

## Summary

| Question | Answer |
| --- | --- |
| How often | Every day at 03:00 Europe/Dublin, GitHub Actions workflow [`2fauth-backup`](../../../.github/workflows/2fauth-backup.yml), plus manual runs |
| What | Full database dump (`pg_dump` 18, custom format), encrypted with [age](https://age-encryption.org) to a post-quantum public key (`age1pq1...`) before it leaves the job's container |
| Where | Cloud Storage bucket `ppi-ie-2fauth-backups`, europe-west1, private, one new object per run (`2fauth-YYYYMMDDTHHMMSSZ.dump.age`) |
| How long | 30 days, then deleted by a bucket lifecycle rule (GDPR-10) |
| Who can read it | Nobody can decrypt it without the age private key, which is kept offline. The backup can only create objects, not read, replace or delete them. |
| APP_KEY | Never in the bucket and never next to the age key. See below. |
| Also | Neon keeps its own history for point-in-time restore. Its window depends on the Neon plan (check Neon console, project settings). |

```mermaid
flowchart LR
  S[GitHub Actions 03:00, environment 2fauth-backup, main only] --> D[pg_dump 18 as twofauth_backup, read-only, TLS]
  D -->|pipe, in memory| A[age, public key age1pq1...]
  A --> E[encrypted file on the runner]
  E -->|Workload Identity, create only| B[(bucket ppi-ie-2fauth-backups, 30 days)]
```

## Two keys, kept apart

A backup is useless without **both** keys, and each key alone is useless
without a backup:

- **age private key** decrypts the backup file. Kept offline only: printed
  and sealed, or in the password manager of the backup custodian. Not in
  Google Cloud, not in GitHub, never with a bot.
- **APP_KEY** decrypts the 2FA secrets inside the database (2FAuth encrypts
  them). Kept in Secret Manager (`ppi-ie-2fauth-config`, key `appKey`) plus an offline
  escrow held by a **different person** from the age key custodian. See
  [app-key-recovery.md](app-key-recovery.md).

So someone who steals the bucket gets nothing readable, and someone who
gets the decrypted dump still cannot read the 2FA secrets without APP_KEY.

## How the backup runs

- **Read-only role, checked every run.** The job connects as
  `twofauth_backup` and first checks it: it refuses (the run fails) if the
  role is a superuser, can create roles or databases, can replicate, can
  bypass row security, is a member of `neon_superuser` or
  `pg_write_all_data`. 2FAuth uses no row security, so the role needs no
  BYPASSRLS.
- **Never unencrypted on disk.** `pg_dump` is piped straight into `age`
  inside a container with a read-only file system, no Linux capabilities and
  a memory-only `/tmp`. Only the encrypted file is written out, and the last
  step deletes it from the runner, even after a failure.
- **age >= 1.3, pinned.** The image builds age v1.4.0 from the official
  source archive (checked by SHA-256) with a current Go, the same way as the
  SSO backup. The image is built on each run and never pushed to a registry.
- **Create-only upload.** The service account `ppi-ie-2fauth-backup` has
  only `roles/storage.objectCreator` on the bucket, and the upload asks
  Google to refuse if a file of that name exists (`ifGenerationMatch=0`).
  The token comes from Workload Identity (no key file), lives 10 minutes, is
  passed to `curl` on standard input, and no credentials file is written.
- **Only from `main`.** The Workload Identity provider `twofauth-backup`
  accepts only this repository's `main` branch in the environment
  `2fauth-backup`, which also holds the database secret.
- **Logs.** Only the object name and its size (GDPR-07).

## Setup (admin, once)

Already done by the admin session: the age key pair (post-quantum, private
key offline), the bucket (europe-west1, private, 30-day deletion, no soft
delete), the read-only role `twofauth_backup`, the service account
`ppi-ie-2fauth-backup` (only `roles/storage.objectCreator` on the bucket)
and the Workload Identity provider `twofauth-backup`. For a new
installation, steps 1 to 3 create them; then do steps 4 to 6.

1. **age key pair** on an offline or trusted computer, with age v1.4.0 (the
   version in the backup image; it makes post-quantum keys by default):

   ```sh
   age-keygen -o 2fauth-backup.agekey   # prints "Public key: age1pq1..."
   ```

   The public key (`age1pq1...`) is not secret. Store the `.agekey` file
   offline (see above) and delete it from the computer.

2. **Bucket** with no public access, deletion after 30 days and no soft
   delete (so deleted backups are really gone after 30 days):

   ```sh
   gcloud storage buckets create gs://ppi-ie-2fauth-backups --project=PROJECT \
     --location=europe-west1 --uniform-bucket-level-access --public-access-prevention \
     --soft-delete-duration=0 --lifecycle-file=apps/2fauth/backup/lifecycle.json
   ```

   Lifecycle rules run about once a day, so a backup can live a day longer.
   Then the service account `ppi-ie-2fauth-backup` with only
   `roles/storage.objectCreator` on the bucket, and a Workload Identity
   provider that accepts only this repository, branch `main`, environment
   `2fauth-backup`, allowed to impersonate it.

3. **Read-only database role** `twofauth_backup`, **created with SQL only**.
   Do not create it in the Neon console, the Neon API or the Neon CLI: Neon
   makes those roles members of `neon_superuser`, which can change and
   delete every table. A role created with SQL gets only the rights that
   [`backup/readonly-role.sql`](../backup/readonly-role.sql) grants: connect,
   and read the tables in `public`.

   On a trusted computer with psql 16 or newer (not the Neon SQL Editor: it
   keeps a query history, which would hold the password). Use the owner
   role from the Neon console (the role in `dbUrl` of `ppi-ie-2fauth-config`); psql
   asks for its password:

   ```sh
   export TWOFAUTH_BACKUP_PASSWORD="$(openssl rand -hex 24)"
   psql "postgresql://OWNER@HOST/twofauth?sslmode=verify-full&sslrootcert=system" \
     -X -v ON_ERROR_STOP=1 -f apps/2fauth/backup/readonly-role.sql
   ```

   It creates the role, grants read access, and runs
   [`backup/check-readonly-role.sql`](../backup/check-readonly-role.sql),
   which must print `twofauth_backup: OK, read-only`. The check stops with an
   error if the role is a member of `neon_superuser` or `pg_write_all_data`
   (directly or through another role), has an admin attribute (superuser,
   create role, create database, replication, bypass row security), can
   change any table or sequence, can create objects, or cannot read a table.
   Do not add `-a` or `-e` to psql: they would print the password. The
   password goes into step 4 only; then `unset TWOFAUTH_BACKUP_PASSWORD`.

   **Role already exists?** Run the check on its own (it reads only role
   settings, never data), after 2FAuth updates too:

   ```sh
   psql "postgresql://OWNER@HOST/twofauth?sslmode=verify-full&sslrootcert=system" \
     -X -v ON_ERROR_STOP=1 -f apps/2fauth/backup/check-readonly-role.sql
   ```

   If it reports `neon_superuser` or `pg_write_all_data`, the role was made
   in the console: delete it in the Neon console, create it again with the
   steps above, and put the new connection string in the GitHub secret
   (step 4).

4. **GitHub environment** `2fauth-backup` (Settings > Environments):
   deployment branches **`main` only**, no required reviewers, and:

   - secret `TWOFAUTH_BACKUP_DB_URL`, the read-only connection string (the
     hex password needs no URL encoding). For the existing role, it is the
     same value as in the old Secret Manager secret
     `ppi-ie-2fauth-backup-pgurl`:

     ```
     postgresql://twofauth_backup:PASSWORD@HOST/twofauth?sslmode=verify-full&sslrootcert=system
     ```

   - variable `TWOFAUTH_BACKUP_AGE_RECIPIENT`, the age public key
     (`age1pq1...`), the same key the old job used.

   The workflow refuses a connection string for another role or without
   `sslmode=verify-full`, and a key that is not post-quantum. Until both
   exist, every run fails (red).

5. **Run it once by hand** (Actions > 2fauth-backup > Run workflow, or
   `gh workflow run 2fauth-backup.yml --ref main`). The summary shows
   `gs://ppi-ie-2fauth-backups/2fauth-...dump.age` and its size. The admin
   checks that the file is there:

   ```sh
   gcloud storage ls -l gs://ppi-ie-2fauth-backups/
   ```

6. **Remove the old Cloud Run backup** (below), only after step 5 worked.

Keep an eye on failed runs (Actions > 2fauth-backup; GitHub emails the
people who watch the repository's Actions). A run that uploads no file fails,
for any reason (a missing or wrong secret or variable, a start from another
branch, a failed dump or upload), so a green run always means one new file.
GitHub often starts scheduled runs hours late; the backup runs whenever it
starts. Re-run a failed run, or start one by hand. In a public repository GitHub
turns scheduled workflows off after 60 days without any repository
activity; enable it again in the Actions tab (2fauth-backup > Enable
workflow).

### To delete by the admin session after the first successful GitHub run

Until 2026-12, the backup ran as a Cloud Run job started by Cloud Scheduler.
This repository no longer builds or updates it (its last image stays until
it is deleted). Agents do not delete anything in Google Cloud. After the
first successful GitHub run (step 5), the admin session deletes:

- **Cloud Run job `ppi-ie-2fauth-backup`** (europe-west1). Otherwise it keeps
  making a second daily backup with an image that no longer gets updates.
- **Cloud Scheduler job `ppi-ie-2fauth-backup-daily`**, which starts that
  job every day at 03:00.
- **Secret Manager secret `ppi-ie-2fauth-backup-pgurl`**, the old copy of the
  read-only connection string. This also frees a Secret Manager slot.

While there, also check and remove what only the old job used:

- the `roles/secretmanager.secretAccessor` binding of
  `ppi-ie-2fauth-backup` on that secret (goes with the secret);
- the scheduler service account's `roles/run.invoker` on the job, and the
  scheduler service account itself if nothing else uses it;
- the deploy service account's rights to update the job, and its right to
  act as `ppi-ie-2fauth-backup` (`roles/iam.serviceAccountUser`), if only
  the job needed them;
- the `2fauth-backup` images in Artifact Registry (`ppi-ie-apps`);
- the Cloud Monitoring alert on failed executions of the job.

Keep the bucket, the service account `ppi-ie-2fauth-backup` (the GitHub run
uses it) and the role `twofauth_backup`.

## Restore

Restoring replaces the data in the target database. Practise on a new,
empty Neon branch or database first.

1. Download the backup (needs read access to the bucket, normally only the
   admin):

   ```sh
   gcloud storage cp gs://ppi-ie-2fauth-backups/2fauth-YYYYMMDDTHHMMSSZ.dump.age .
   ```

2. On a trusted computer with docker, with the age key file at hand:

   ```sh
   docker build -t ppi-2fauth-backup apps/2fauth/backup
   docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/in:ro" \
     -e TARGET_PGURL='postgresql://OWNER:PASSWORD@HOST/twofauth_restore?sslmode=verify-full&sslrootcert=system' \
     --entrypoint /usr/local/bin/ppi-restore.sh ppi-2fauth-backup \
     /in/2fauth-YYYYMMDDTHHMMSSZ.dump.age /in/2fauth-backup.agekey
   ```

   It decrypts, checks the dump and restores it in one transaction (all or
   nothing). It prints `ppi-restore: restore finished`.

   It always restores **without** grants and default privileges
   (`--no-privileges`). So Neon's own `cloud_admin` default privileges
   cannot stop it (the SSO restore had to skip them), but the read-only
   role `twofauth_backup` has no rights on the restored tables either. If
   the service is pointed at the restored database, run
   [`backup/readonly-role.sql`](../backup/readonly-role.sql) on it as in
   [Setup](#setup-admin-once), step 3, or the next backup fails.

3. Point the service at the restored database (new version of
   `ppi-ie-2fauth-config` with only `dbUrl` changed, as in
   [setup.md](setup.md#secrets-secret-manager), then a pull request updating
   `deploy/secrets.txt`) **with the same APP_KEY**.
4. Delete the downloaded file and any decrypted copies.

## Restore test (fake data, in CI)

`tests/test_2fauth.py`, class `T07BackupRestore`, runs on every pull request:

1. Creates the read-only role with `backup/readonly-role.sql` as the owner
   role, the same way as on Neon: it refuses to run without
   `TWOFAUTH_BACKUP_PASSWORD`, never prints the password, and is safe to run
   again. It checks that the role cannot delete data, that
   `check-readonly-role.sql` refuses the role while it is a member of
   `neon_superuser` or `pg_write_all_data`, and that the backup job refuses
   to run with a role that can write.
2. Makes a fresh age key, runs the real backup image against a database with
   a fake admin and a fake 2FA account (`JBSWY3DPEHPK3PXP`), and checks the
   file is age-encrypted with no readable email in it.
3. Restores it into a new database with `ppi-restore.sh`.
4. Starts the app on the restored database **with the same APP_KEY**: the
   admin can sign in, registration is still locked and the 2FA code matches
   a locally computed one.
5. Starts it **with another APP_KEY**: the right code cannot be produced.
   This is why APP_KEY recovery matters.

Do a manual restore drill on a Neon branch at least once a year and after
major 2FAuth updates, and note the date in the IT team notes.
