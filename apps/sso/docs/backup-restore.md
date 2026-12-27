# Backup and restore

The daily encrypted backup of the SSO database, built to the rules in
[backup-plan.md](backup-plan.md).

## Summary

| Question | Answer |
| --- | --- |
| How often | Every day, scheduled at 13:17 Europe/Dublin (GitHub Actions `sso-backup`), and by hand. GitHub often starts it hours late; it runs whenever it starts (see [When it runs](#when-it-runs-and-when-it-fails)) |
| What | The whole Neon database `logto`: both Logto tenants (members and admin) and the `ppi` member tables. `pg_dump` 17 custom format, piped straight into [age](https://age-encryption.org) and encrypted to a post-quantum public key (`age1pq1...`); never written unencrypted |
| Where | `gs://ppi-ie-sso-backups`, europe-west1 (Belgium), private, one new object per run: `sso-YYYYMMDDTHHMMSSZ-logto-X.Y.Z.dump.age` (the Logto version that made the data) |
| How long | 30 days, then deleted by the bucket's lifecycle rule (GDPR-10). No soft delete, so a deleted file is gone |
| Who can read it | Nobody without the age private key, which only the IT lead holds, offline. The job can only create files: it cannot list, read, delete or overwrite them |
| Logs | The file name and size only |
| Also | Neon's own history (point-in-time restore), window by Neon plan |
| Not in it | Tulis Artikel's photo files in the bucket `ppi-ie-artikel-images` (the backup has their rows in `artikel.images`, not the files). A deleted photo can be brought back from the bucket's soft delete for 7 days, then it is gone (notice v1.10 §6) |

```mermaid
flowchart LR
  S[GitHub Actions 13:17, environment sso-backup, main only] --> D[pg_dump 17 as ppi_sso_backup, read-only, TLS]
  D -->|pipe, in memory| A[age, public key age1pq1...]
  A --> F[encrypted file on the runner]
  F -->|Workload Identity, create-only| B[(gs://ppi-ie-sso-backups, 30 days)]
```

## What protects it

- **Encryption.** A copy of this database is as sensitive as the live
  service: it holds the OIDC signing keys, cookie keys, the Brevo SMTP key,
  app secrets and every member account ([backup-plan.md](backup-plan.md)).
  age encrypts with ML-KEM-768 + X25519 (post-quantum hybrid), which also
  protects a file copied today against decryption by a future quantum
  computer. The private key never touches GitHub, Google Cloud or the bots.
- **Read-only role.** `ppi_sso_backup` ([`sql/backup-role.sql`](../sql/backup-role.sql))
  can read every table and sequence in `public` and `ppi`, and nothing else:
  no write, delete, truncate or create right, no `ppi` function, no role
  membership, and every transaction it starts is read-only.
- **Why it has BYPASSRLS.** Every Logto table has row-level security: a
  "restrictive" rule shows a role only the rows of the tenant whose
  `db_user` it is. Only the table owner (`logto`) sees everything. A plain
  read-only role would see no rows of either tenant, and `pg_dump` stops on
  such tables. BYPASSRLS only skips those filters; it gives no right to
  change anything (approved by the IT lead, 2026-12-22).
- **The job checks its role before every run** and refuses (the run fails)
  if the role can change data, is an admin or `neon_superuser` member, has no
  BYPASSRLS, cannot read a table, or does not see both tenants and the `ppi`
  tables. It also refuses when the Neon server is newer than its `pg_dump`.
- **Create-only upload.** The service account `ppi-ie-sso-backup` has only
  `roles/storage.objectCreator` on the bucket, and the upload asks Google to
  refuse if a file of that name exists (`ifGenerationMatch=0`). The token
  lives 10 minutes, is passed to `curl` on standard input, and no credentials
  file is written.
- **Only from `main`.** The Workload Identity provider `sso-backup` accepts
  only this repository's `main` branch in the environment `sso-backup`, which
  also holds the database secret.

## Setup (admin session and IT lead, once)

Already done by the admin session: the bucket (europe-west1, 30-day
deletion, no soft delete, private), the service account and the Workload
Identity provider; the IT lead's public key is in the variable
`SSO_BACKUP_AGE_RECIPIENT`. What is left is in [setup.md](setup.md) step 8c:

1. As `logto`, with `psql` (not the Neon SQL editor), after `ppi-members.sql`:

   ```sh
   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/backup-role.sql
   ```

   It must end with `Done: ppi_sso_backup can read every table (both Logto tenants and the ppi schema) and change nothing.`
   Safe to run again; an existing role keeps its password. If it stops with
   `has no BYPASSRLS`, the role running it is not the Neon `logto` role.
2. Reset its password in Neon (Roles > `ppi_sso_backup` > Reset password).
   Copy it straight into step 3, nowhere else.
3. In GitHub, environment `sso-backup` (deployment branches **`main`
   only**, no required reviewers), secret `SSO_BACKUP_DB_URL`, with the
   **direct** host (not the `-pooler` one):

   ```
   postgresql://ppi_sso_backup:PASSWORD@HOST/logto?sslmode=verify-full&sslrootcert=system
   ```

4. Run it once by hand (Actions > sso-backup > Run workflow). The summary shows `gs://ppi-ie-sso-backups/sso-...dump.age`
   and its size. The admin session checks that the file is there:
   `gcloud storage ls -l gs://ppi-ie-sso-backups/`.
5. Within a week, the IT lead does the first restore test (below).

## When it runs and when it fails

- **Schedule: 13:17 Dublin time.** GitHub starts scheduled runs late when it
  is busy, often by hours (in December 2026 the old 20:30 run started
  between 00:23 and 00:38). 13:17 is early in the SSO keep-warm window
  (12:00-22:00), so even a run that starts hours late usually finds Neon
  awake. The odd minute avoids the busiest times on the hour.
- **Never skipped for the hour.** A run that starts outside the window still
  makes the backup. At worst it wakes Neon once for a few minutes, which is
  fine. (Until 26 Dec 2026 the job skipped such runs and
  still showed green; no file was made from 23 to 26 Dec.)
- **No file, red run.** The run fails when it uploads no file, for any
  reason: the secret `SSO_BACKUP_DB_URL` or the variable
  `SSO_BACKUP_AGE_RECIPIENT` is missing or wrong, it was started from
  another branch, the role check, the dump or the upload failed. The last
  step, "A file was uploaded", fails whenever the upload step did not report
  a file. So a green run always means one new file in the bucket.
- **Watch for red runs** (Actions > sso-backup; GitHub emails the people who
  watch the repository's Actions). Re-run a failed run (Re-run jobs) or start
  one by hand (Run workflow, branch `main`). A second run on the same day is
  fine: each file has its own timestamp.
- **GitHub can also drop a scheduled run** under heavy load, and then there
  is no run at all, red or green. If the newest file in
  `gcloud storage ls -l gs://ppi-ie-sso-backups/` is more than a day old,
  start one by hand.
- In a public repository GitHub turns scheduled workflows off after 60 days
  without any repository activity; enable it again in the Actions tab
  (sso-backup > Enable workflow).

The same rules hold for `2fauth-backup` (no file, red run),
`sso-lifecycle` and `sso-log-purge` (a missing secret or another branch,
red run; never skipped for the hour). `node --test apps/sso/tests/test_scheduled_jobs.mjs`
checks all four in CI (sso-ci).

## Restore

**Never over production.** `ppi-sso-restore.sh` restores only into a new,
empty database and refuses anything else. Restoring needs the age private
key, so the IT lead does it, on a trusted computer with docker.

1. The admin session copies the file for the IT lead (the job's account
   cannot read the bucket):

   ```sh
   gcloud storage cp gs://ppi-ie-sso-backups/sso-YYYYMMDDTHHMMSSZ-logto-X.Y.Z.dump.age .
   ```

2. In the Neon console, project `ppi-ie-sso`: Branches > Create branch from
   the production branch, named `restore-test-YYYYMMDD`. On that branch:
   Databases > New database `logto_restore`, owner `logto`. The branch has
   the same roles as production, so every grant and `logto`'s own default
   privileges restore as they were. The only thing left out: the default
   privileges of Neon's own role `cloud_admin` (2 on production, for tables
   and sequences in `public`). They belong to Neon, not to the SSO, and
   `logto` may not change them ("permission denied to change default
   privileges"), so the script skips exactly those and prints how many.
3. In the repository folder, with the backup file and the age key file
   (`sso-backup.agekey`) in the current folder:

   ```sh
   docker build -t ppisso-backup apps/sso/backup
   read -rs TARGET_PGURL && export TARGET_PGURL   # paste, not shown, not in the history
   docker run --rm --user "$(id -u):$(id -g)" --read-only --tmpfs /tmp:rw,size=2g \
     -v "$PWD:/in:ro" -e TARGET_PGURL --entrypoint ppi-sso-restore.sh ppisso-backup \
     /in/sso-YYYYMMDDTHHMMSSZ-logto-X.Y.Z.dump.age /in/sso-backup.agekey
   unset TARGET_PGURL
   ```

   `TARGET_PGURL` is the `logto` role's connection string for the database
   `logto_restore` on the new branch (Neon console > Connect, that branch and
   database). The decrypted copy exists only in the container's memory
   (`/tmp` is a RAM disk) and is gone when it ends. It restores in one
   transaction (all or nothing) and prints:

   ```text
   ppi-sso-restore: skipped 2 default privilege entries of Neon's role cloud_admin
   ppi-sso-restore: restore finished (N tables)
   ```

   Restoring into a new Neon project or a server without the SSO roles: add
   `-e RESTORE_NO_PRIVILEGES=1`. This skips **all** grants and default
   privileges, not only Neon's: the roles that the `sql/` files set up (for
   example the backup, purge, lifecycle and IT panel roles) have no rights
   on the restored tables. So run the
   role files in `sql/` again afterwards, in the order of
   [setup.md](setup.md) steps 8 to 8f, before any service or job uses the
   database.
4. Delete the downloaded file. Keep the age key file offline as before.

For a real recovery, the IT lead and the admin session decide together:
Neon's own point-in-time restore is simpler when the date is inside its
window. Otherwise restore as above, check it, and the admin session points
the services at it (new version of the database secret, then deploy). The
Logto version in the file name, or a newer one, must run on it
([backup-plan.md](backup-plan.md#logto-version-and-backups)). Then follow
[After a restore](backup-plan.md#after-a-restore).

## Restore test (IT lead)

After the first backup, then at least once a year and after a Logto update
that changes the database:

1. Restore the newest backup as in [Restore](#restore), steps 1 to 3.
2. On the branch, in database `logto_restore`, as `logto`:

   ```sql
   select count(*) from tenants;                          -- 2
   select count(*) from users where tenant_id = 'admin';  -- the admin account(s)
   select count(*) from users where tenant_id = 'default';
   select count(*) from ppi.members;
   select count(*) from shortlink.links;
   select count(*) from tree.pages;
   select count(*) from blast.blasts;
   select count(*) from artikel.articles;
   select count(*) from jastip.posts;
   select count(*) from pg_tables where schemaname in ('public', 'ppi', 'shortlink', 'tree', 'blast', 'artikel', 'jastip');
   ```

   Compare with the same counts on production (they may differ by the
   changes made since the backup), and the table count with the restore
   output.
3. Delete the branch `restore-test-YYYYMMDD` (it holds a full copy of the
   data) and the downloaded file the same day.
4. Write the date, the backup file name and the result in the IT log.

## Tests (fake data, in CI)

`tests/test_sso.py`, on every pull request that touches `apps/sso`:

- **Test 45**: `sql/backup-role.sql` as `logto` (which has BYPASSRLS, as on
  Neon), twice. The role sees both tenants and every row, and every write is
  refused twice over: read-only transaction, and with `begin read write`,
  permission denied. The file stops when the role could change a table or is
  a member of a role.
- **Test 91**: builds the image, makes a fresh post-quantum key, and runs
  the job against the test database. It refuses the `logto` role (can change
  data), a classic age key, and the role without BYPASSRLS. The file is age
  with an `mlkem768x25519` recipient and no readable data, and the output is
  only the name and size. The test database has a `cloud_admin` role with 2
  default privileges, as on Neon, which `logto` may not change. It restores
  as `logto` into a new database, checks that exactly those 2 were skipped,
  and compares every row of every table, the row-level security rules, the
  grants and `logto`'s default privileges with the original. A second
  restore into the same database, and a wrong key, are refused. With
  `RESTORE_NO_PRIVILEGES=1` no grant or default privilege is restored.
- The backup image is scanned for fixable high and critical
  vulnerabilities (SEC-15).

## The backup image

[`backup/Dockerfile`](../backup/Dockerfile): the same PostgreSQL 17 image as
the tests (client tools only), plus age 1.4.0. Built on each run, never
pushed to a registry.

- **pg_dump must not be older than Neon's server.** Neon runs PostgreSQL 17
  (17.12, checked 2026-12-22). Before Neon moves to 18, change the image to
  PostgreSQL 18 (and `PG_IMAGE` in the tests). The job refuses to run with an
  older `pg_dump`.
- **age is built from the official v1.4.0 source release**, pinned by
  version and SHA-256 (the digest GitHub shows for
  `age-v1.4.0-source.tar.gz`). The source includes all its dependencies, so
  nothing else is downloaded. The official v1.4.0 binaries are built with Go
  1.27.0, which has a known high vulnerability (GO-2026-7038, a
  denial of service in `encoding/json`, fixed in Go 1.27.5) that the scan
  rejects. The same source built with Go 1.27.5 passes. When age publishes a
  release built with a fixed Go, the official binary (pinned the same way)
  can replace the build stage.
- To update age: change `AGE_VERSION` and `AGE_SOURCE_SHA256` to a new
  release, from the release page's digest. Keep it post-quantum (`age1pq1`
  keys need age 1.3 or newer).

## If the age key is lost or exposed

- **Lost:** the existing backups can no longer be opened. The IT lead makes
  a new key pair; the admin session puts the new public key in
  `SSO_BACKUP_AGE_RECIPIENT`. Old files age out within 30 days.
- **Exposed:** as above, and the admin session deletes the existing files in
  the bucket. Treat it as a possible leak of the database: follow "If the
  backup may have leaked" in [backup-plan.md](backup-plan.md#after-a-restore).
