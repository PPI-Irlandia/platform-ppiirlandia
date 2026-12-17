# Backup and restore

## Summary

| Question | Answer |
| --- | --- |
| How often | Every day at 03:00 Europe/Dublin (Cloud Scheduler) |
| What | Full database dump (`pg_dump` custom format), encrypted with [age](https://age-encryption.org) to a public key |
| Where | Cloud Storage bucket `ppi-ie-2fauth-backups`, europe-west1, private, one new object per day (`2fauth-YYYYMMDDTHHMMSSZ.dump.age`) |
| How long | 30 days, then deleted by a bucket lifecycle rule (GDPR-10) |
| Who can read it | Nobody can decrypt it without the age private key, which is kept offline. The backup job can only create objects, not read or delete them. |
| APP_KEY | Never in the bucket and never next to the age key. See below. |
| Also | Neon keeps its own history for point-in-time restore. Its window depends on the Neon plan (check Neon console, project settings). |

```mermaid
flowchart LR
  S[Cloud Scheduler 03:00] --> J[Cloud Run job ppi-ie-2fauth-backup]
  J -->|read-only role, TLS| N[(Neon PostgreSQL)]
  J -->|age public key| E[encrypted file]
  E -->|create only| B[(bucket ppi-ie-2fauth-backups, 30 days)]
```

## Two keys, kept apart

A backup is useless without **both** keys, and each key alone is useless
without a backup:

- **age private key** decrypts the backup file. Kept offline only: printed
  and sealed, or in the password manager of the backup custodian. Not in
  Google Cloud, not in GitHub.
- **APP_KEY** decrypts the 2FA secrets inside the database (2FAuth encrypts
  them). Kept in Secret Manager (`ppi-ie-2fauth-app-key`) plus an offline
  escrow held by a **different person** from the age key custodian. See
  [app-key-recovery.md](app-key-recovery.md).

So someone who steals the bucket gets nothing readable, and someone who
gets the decrypted dump still cannot read the 2FA secrets without APP_KEY.

## Setup (admin, once)

The admin creates these. Names are suggestions used in this repo.

1. **age key pair** on an offline or trusted computer:

   ```sh
   age-keygen -o 2fauth-backup.agekey   # prints "Public key: age1..."
   ```

   The public key (`age1...`) is not secret. Store the `.agekey` file
   offline (see above) and delete it from the computer.

2. **Bucket** with no public access, deletion after 30 days and no soft
   delete (so deleted backups are really gone after 30 days):

   ```sh
   gcloud storage buckets create gs://ppi-ie-2fauth-backups --project=PROJECT \
     --location=europe-west1 --uniform-bucket-level-access --public-access-prevention \
     --soft-delete-duration=0 --lifecycle-file=apps/2fauth/backup/lifecycle.json
   ```

   Lifecycle rules run about once a day, so a backup can live a day longer.

3. **Read-only database role** `twofauth_backup`, **created with SQL only**.
   Do not create it in the Neon console, the Neon API or the Neon CLI: Neon
   makes those roles members of `neon_superuser`, which can change and
   delete every table. A role created with SQL gets only the rights that
   [`backup/readonly-role.sql`](../backup/readonly-role.sql) grants: connect,
   and read the tables in `public`.

   On a trusted computer with psql 16 or newer (not the Neon SQL Editor: it
   keeps a query history, which would hold the password). Use the owner
   role from the Neon console (the role in `ppi-ie-2fauth-db-url`); psql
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
   Do not add `-a` or `-e` to psql: they would print the password.

   Then put its connection string in a new secret `ppi-ie-2fauth-backup-pgurl`
   (the hex password needs no URL encoding) and clear the variable:

   ```sh
   printf 'postgresql://twofauth_backup:%s@HOST/twofauth?sslmode=verify-full&sslrootcert=system' \
     "$TWOFAUTH_BACKUP_PASSWORD" | gcloud secrets create ppi-ie-2fauth-backup-pgurl \
     --project=PROJECT --replication-policy=user-managed --locations=europe-west1 --data-file=-
   unset TWOFAUTH_BACKUP_PASSWORD
   ```

   **Role already exists?** Run the check on its own (it reads only role
   settings, never data), after 2FAuth updates too:

   ```sh
   psql "postgresql://OWNER@HOST/twofauth?sslmode=verify-full&sslrootcert=system" \
     -X -v ON_ERROR_STOP=1 -f apps/2fauth/backup/check-readonly-role.sql
   ```

   If it reports `neon_superuser` or `pg_write_all_data`, the role was made
   in the console: delete it in the Neon console, create it again with the
   steps above, add the new connection string as a new version of
   `ppi-ie-2fauth-backup-pgurl`, and update the version in the job.

   The backup job runs a short version of this check before every backup
   and **fails** (so the alert below fires) if its role can change data.

4. **Service account** `ppi-ie-2fauth-backup` with only
   `roles/storage.objectCreator` on the bucket and
   `roles/secretmanager.secretAccessor` on `ppi-ie-2fauth-backup-pgurl`.

5. **Cloud Run job** (the deploy workflow keeps its image up to date once it
   exists):

   ```sh
   gcloud run jobs create ppi-ie-2fauth-backup --project=PROJECT --region=europe-west1 \
     --image=europe-west1-docker.pkg.dev/PROJECT/ppi-ie-apps/2fauth-backup:FIRST_TAG \
     --service-account=ppi-ie-2fauth-backup@PROJECT.iam.gserviceaccount.com \
     --set-secrets=PGURL=ppi-ie-2fauth-backup-pgurl:1 \
     --set-env-vars=AGE_RECIPIENT=age1...,BACKUP_BUCKET=ppi-ie-2fauth-backups \
     --max-retries=1 --task-timeout=15m
   ```

6. **Schedule**, with a service account that may run the job
   (`roles/run.invoker` on the job):

   ```sh
   gcloud scheduler jobs create http ppi-ie-2fauth-backup-daily --project=PROJECT \
     --location=europe-west1 --schedule="0 3 * * *" --time-zone="Europe/Dublin" \
     --uri="https://run.googleapis.com/v2/projects/PROJECT/locations/europe-west1/jobs/ppi-ie-2fauth-backup:run" \
     --http-method=POST --oauth-service-account-email=SCHEDULER_SA@PROJECT.iam.gserviceaccount.com
   ```

7. Run it once by hand and check that an object appears:

   ```sh
   gcloud run jobs execute ppi-ie-2fauth-backup --region=europe-west1 --project=PROJECT --wait
   gcloud storage ls gs://ppi-ie-2fauth-backups/
   ```

Set an alert (Cloud Monitoring) on failed executions of the job.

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

3. Point the service at the restored database (new version of
   `ppi-ie-2fauth-db-url`, then a pull request updating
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
