# Updating 2FAuth

2FAuth is pinned to an exact version **and** image digest in
[`Dockerfile`](../Dockerfile):

```dockerfile
FROM docker.io/2fauth/2fauth:9.1.0@sha256:7560d3d5...
```

The digest makes the build use exactly the image that was tested, even if
someone re-publishes the tag. The deploy workflow pulls it through the
Artifact Registry mirror `ppi-ie-dockerhub` and fails if the digest would
change.

## How an update happens

1. **Dependabot** checks weekly and changes the version and digest (also
   for the backup image in `backup/Dockerfile` and for the pinned GitHub
   Actions). Updates come in one grouped pull request per ecosystem
   (docker, npm, GitHub Actions) for the whole repo, so the docker one can
   also touch other apps' images ([release.md](../../../docs/release.md)).
2. **CI** (`2fauth-ci`) builds the images, runs all end-to-end tests with fake
   data and scans both images for known vulnerabilities (fails on fixable
   high or critical ones).
3. **A reviewer** reads the 2FAuth release notes between the two versions
   (<https://github.com/Bubka/2FAuth/releases>) and checks for:
   - database migrations (they run automatically at start, and cannot be
     undone by rolling back the image);
   - changes to settings, environment variables, sign-in, passkeys,
     password reset or the routes blocked in `config/nginx.conf`;
   - changes to the upstream `nginx.conf`, `entrypoint.sh` or php-fpm
     settings, which our copies in `config/` and `start.sh` must follow;
   - new outgoing connections (third parties for [data-map.md](data-map.md)).
   - that 2FAuth still loads `logo.svg`, `favicon.ico`, `favicon.png` and
     `favicon_lg.png` by those names (the PPI files replace them; the
     `T04Branding` end-to-end test fails if it stops doing so).
4. **Before merging**, take a fresh backup: Actions > 2fauth-backup > Run
   workflow (branch `main`), or

   ```sh
   gh workflow run 2fauth-backup.yml --ref main
   ```

   and wait until the run is green; its summary shows the new file name.

5. **A human merges.** The deploy workflow (with the `production`
   environment approval) builds, pushes and deploys a new revision. The
   service stays public or private as it was; the workflow cannot change who
   may call it.
6. Sign in, open a 2FA account and check that codes appear.

## Rolling back

- **No database migration in the update:** send traffic back to the previous
  revision:

  ```sh
  gcloud run revisions list --service=ppi-ie-2fauth --region=europe-west1 --project=PROJECT
  gcloud run services update-traffic ppi-ie-2fauth --region=europe-west1 --project=PROJECT \
    --to-revisions=PREVIOUS_REVISION=100
  ```

  Then revert the pull request so the next deploy does not bring it back.
- **With a migration:** the old version may not work with the new schema.
  Restore the backup taken in step 4 ([backup-restore.md](backup-restore.md))
  and then roll back the revision.

## Major versions

A new major version (for example 10.x) can change how things work. Treat it
as a small project: read the upgrade guide, test on a restored copy on a
Neon branch, and update the docs in this folder.

## Other things to keep current

- PHP, nginx and Alpine come inside the 2FAuth image. Updating 2FAuth is how
  most of them get security fixes. Between upstream releases, our
  `Dockerfile` also runs `apk upgrade` (Alpine patch updates within the same
  Alpine release) and removes `/usr/bin/composer`, a build tool the running
  app never uses. It also rebuilds the process manager (ochinchina
  supervisord, which starts php-fpm and nginx) from the official release at a
  pinned commit with a patched Go, because the upstream copy has known
  vulnerabilities. Dependabot does not see this version: when supervisord or
  2FAuth publish a new release, update `SUPERVISORD_VERSION` and
  `SUPERVISORD_COMMIT` together (or drop the stage once the 2FAuth image
  ships a current build). The test `test_patched_tools_in_image` checks the
  version. Because `apk upgrade` takes the newest Alpine patches on
  each build, two builds of the same commit can differ in Alpine package
  versions; CI tests and scans the image that is built.
- The backup image (`backup/Dockerfile`) follows PostgreSQL 18 updates. It
  builds `age` 1.4.0 from source with a patched Go version (Alpine's package
  used an older Go), runs `apk upgrade`, and removes `gosu`, which only the
  database server entrypoint uses. Dependabot updates both `FROM` lines;
  when Alpine ships an `age` built with a current Go, the build stage can go.
- The test-only images (PostgreSQL and Mailpit) are pinned in
  `tests/test_2fauth.py`; Dependabot does not see them. When it updates the
  PostgreSQL line in `backup/Dockerfile`, put the same digest in `PG_IMAGE`.
