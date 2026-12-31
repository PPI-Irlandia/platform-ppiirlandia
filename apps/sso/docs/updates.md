# Updating Logto

Logto is pinned to an exact version **and** image digest in
[`deploy/image.txt`](../deploy/image.txt):

```
docker.io/svhd/logto:1.47.0@sha256:178f4382...
```

Cloud Run pulls exactly that digest from Docker Hub. The version number is
also passed to `run.js`, which upgrades the database to it when the core
service starts.

There is no Dockerfile, so Dependabot does not watch this file. Check
<https://github.com/logto-io/logto/releases> monthly, and at once for
security releases. The weekly `sso-ci` run checks that the tag still points
to the pinned digest and scans the image for known vulnerabilities.

## How an update happens

1. **Pull request** that changes the version and digest in `image.txt`. Get
   the digest with:

   ```sh
   docker buildx imagetools inspect docker.io/svhd/logto:NEW_VERSION --format '{{json .Manifest.Digest}}'
   ```

2. **CI** (`sso-ci`) checks the digest, runs the end-to-end tests with fake
   data on the new image (first start, upgrade, restart, host checks,
   privacy page, SQL files, purge, member tables, KPU import tool) and scans
   it.
3. **A reviewer** reads the release notes between the two versions and
   checks for:
   - database changes ("alterations"). They run on start and cannot be undone
     by going back to the old image;
   - changes to how Logto picks the admin console by host, trusts proxy
     headers, or uses `ADMIN_DISABLE_LOCALHOST`. `run.js` depends on them;
   - changes to the `seed` or `alteration` commands, or to the start command
     (`run.js` runs them);
   - new outgoing connections or third-party scripts and images (update
     [data-map.md](data-map.md));
   - new tables that hold personal data and are never cleaned up (extend
     [`sql/purge-role.sql`](../sql/purge-role.sql));
   - changes to the `users` table or its `id` column: the `ppi` member tables
     point at it and are deleted with each account
     ([`sql/ppi-members.sql`](../sql/ppi-members.sql)). An alteration that
     drops or rebuilds `users` would stop at that key or lose the link; the
     e2e tests 42 and 80+ show it still works;
   - features that moved behind the paid licence;
   - changes to the "Powered by Logto" mark (`LogtoSignature`) or the
     `logto_signature` class: the custom CSS of
     [branding.md](branding.md#powered-by) depends on them;
   - changes to the logo and title above the form (`BrandingHeader`, the
     `logto_branding-header` class, the `app logo` alt text, the
     `_headline` class name) or to `description.create_your_account`: the
     logo size and the register hint depend on them
     ([branding.md](branding.md#logo-size)). `test_79` fails if they break;
     look at the screenshots of the `sso-ci` run too;
   - changes to Logto's colour and font settings (`--color-*` and `--font-*`
     in `shared/scss/_colors.scss` and `_fonts.scss`, the colours Logto
     writes on the page from `color`, the button's `--color-static-white`):
     the guideline's colours and fonts depend on them
     ([branding.md](branding.md#colours)). `test_79` checks the page
     background, the main button and the fonts in both themes;
   - the size limits of Logto's body parsers (koa-body 1 MB JSON, 56 KB form
     and `/oidc` bodies). `run.js` refuses bodies over its own lower limits,
     so a new Logto request that needs more would fail there first;
   - whether the scan still finds the ignored findings: remove every rule in
     `apps/sso/.grype.yaml` it no longer finds, and its IDs in
     `GUARDRAIL-EXCEPTIONS.md` (SEC-15).
4. **Before merging**: make a restore point. Today that is a Neon branch of
   the production branch (Neon console > Branches > Create branch, name
   `before-logto-NEW_VERSION`). Also take a fresh backup: Actions >
   sso-backup > Run workflow, between 12:00 and 22:00 Dublin time
   ([backup-restore.md](backup-restore.md)). Its file name carries the old
   Logto version, the one that can restore it.
5. **A human merges** and approves the `sso-deploy` run. The core service
   upgrades the database first, then the admin service follows.
6. Check: sign in to the console through IAP, open the sign-in page of a test
   app (large square PPI logo, "Powered by IT PPI Irlandia" at the bottom
   and no Logto link, the hint on the register page only), open
   `/unknown-session` (the PPI logo, not Logto's drawing), send a test code
   to an IT team address.
7. Delete the Neon restore branch after a week (it holds a full copy of the
   data).

## Backup image

The backup job's image ([`backup/Dockerfile`](../backup/Dockerfile)) has
its own versions; how to update them is in
[backup-restore.md](backup-restore.md#the-backup-image):

- PostgreSQL client 17: `pg_dump` must not be older than Neon's server.
  Before Neon moves to a newer major version, update the image and
  `PG_IMAGE` in the tests together (the job refuses an older `pg_dump`).
- age, built from its official source release, pinned by version and
  SHA-256.
- Both `FROM` lines (Go for the age build, PostgreSQL 17) are watched by
  Dependabot in the weekly docker pull request; it stays on PostgreSQL 17
  (major updates are ignored).
- The CI scan of the backup image fails on fixable high and critical
  findings (SEC-15).

## Rolling back

- **No database change in the update:** send traffic back to the previous
  revision on **both** services:

  ```sh
  for s in ppi-ie-sso ppi-ie-sso-admin; do
    gcloud run revisions list --service=$s --region=europe-west1 --project=PROJECT --limit=3
  done
  gcloud run services update-traffic SERVICE --region=europe-west1 --project=PROJECT \
    --to-revisions=PREVIOUS_REVISION=100
  ```

  Then revert the pull request, so the next deploy does not bring it back.
- **With a database change:** the old version may refuse to start on the new
  schema. Restore the database from the Neon branch made in step 4 (Neon
  console > Branches > Restore), then roll back both revisions, then revert
  the pull request. Changes made since the upgrade (new members, deletions)
  are lost: re-apply deletions by hand.
