# Setup (admin, one time)

What the admin session prepares for Tulis Artikel, `ppi-ie-artikel`
(`artikel.ppiirlandia.com`). Agents have no cloud access; every step here
is done by a human. Cloud Run with no minimum instance, the existing
Artifact Registry repositories, the existing Logto and the existing SSO
database (Neon). New: the bucket `ppi-ie-artikel-images` (done) and the
7th secret (its cost is approved, guardrail MEM-15). **Fake or IT test
accounts only** until notice v1.10 is live.

The deploy workflow (`.github/workflows/artikel-deploy.yml`) never creates
the service, the bucket or the secret and never changes who may call the
service. It adds or updates only the settings in
[`deploy/env.yaml`](../deploy/env.yaml) (`--update-env-vars`), so
`ARTIKEL_APP_ID` stays on the service, and it sets exactly one secret:
`ARTIKEL_CONFIG` from `ppi-ie-artikel-config`.

Order: steps 1, 3 and 4 are done (task #artikel); `ARTIKEL_APP_ID` is
already set (check it in step 8). Step 2 must be done before step 11.
Steps 5 and 6 come after Reviewer's PASS and **before the merge** (the
first deploy needs the secret). Steps 7 to 12 come after the merge.

## 1. Cloud Run service and accounts (done)

```sh
P=ppi-ie-dev
R=europe-west1
RUN=ppi-ie-artikel@$P.iam.gserviceaccount.com
DEPLOY=ppi-ie-artikel-deploy@$P.iam.gserviceaccount.com
```

- The runtime account `ppi-ie-artikel`: no project roles; it reads only
  its own secret (step 6) and the bucket (step 3).
- The keyless deploy account `ppi-ie-artikel-deploy`. Its address is
  written in `artikel-deploy.yml` (no GitHub variable), so the name must
  be exactly this. It needs `roles/run.developer` on the service,
  `roles/artifactregistry.writer` on `ppi-ie-apps`,
  `roles/artifactregistry.reader` on `ppi-ie-dockerhub` and
  `roles/iam.serviceAccountUser` on the runtime account, as for Blast Mail
  ([Blast setup, step 1](../../blast/docs/setup.md#1-cloud-run-service-and-accounts-done)).
- The service: private (no `allUsers` until step 11), at most 1 instance
  (the database role allows 3 connections; one instance uses 2).
- This repository's `production` environment uses `ppi-ie-artikel-deploy`
  through Workload Identity Federation, as for the other apps. No GitHub
  variable: the workflow uses the existing `GCP_PROJECT_ID` and
  `GCP_WIF_PROVIDER`.

Check that the runtime account still has no project roles:

```sh
gcloud projects get-iam-policy $P --flatten='bindings[].members' \
  --filter="bindings.members:serviceAccount:$RUN" --format='value(bindings.role)'
# prints nothing
```

## 2. Request-log exclusion (GDPR-07; before step 11)

Cloud Run's request log would keep every writer's IP address, browser and
the pages they opened (article numbers included), which the privacy notice
says we do not record. It must be excluded **before the service is
public**. Check first; add it only if it is missing:

```sh
gcloud logging sinks describe _Default --project=$P --format='yaml(exclusions)'

gcloud logging sinks update _Default --project=$P \
  '--add-exclusion=name=ppi-ie-artikel-requests,description=Artikel request logs hold writer IPs and pages (GDPR-07),filter=resource.type="cloud_run_revision" AND resource.labels.service_name="ppi-ie-artikel" AND log_id("run.googleapis.com/requests")'
```

Check: `ppi-ie-artikel-requests` is listed and not disabled.

## 3. The photo bucket (done)

`ppi-ie-artikel-images` in `europe-west1`: public access prevention
enforced, uniform bucket-level access, soft delete 7 days, versioning off.
The runtime account has rights on this bucket only (no project-wide
storage role). No key: the app gets the account's token from Cloud Run's
metadata server.

Check:

```sh
gcloud storage buckets describe gs://ppi-ie-artikel-images --project=$P \
  --format='yaml(location,public_access_prevention,uniform_bucket_level_access,soft_delete_policy,versioning_enabled)'
gcloud storage buckets get-iam-policy gs://ppi-ie-artikel-images --project=$P
```

The privacy notice v1.10 promises "dapat dipulihkan di Google Cloud selama
7 hari": keep soft delete at exactly 7 days, and never turn on versioning
or a public binding.

## 4. Domain (done)

`artikel.ppiirlandia.com` mapped to `ppi-ie-artikel`, with the DNS record
it asks for (normally `artikel  CNAME  ghs.googlehosted.com.`).

## 5. Database: tables and role (after PASS, before the merge)

The same steps as [SSO setup, section 8h](../../sso/docs/setup.md#8h-tulis-artikel-notice-v110). From the PR branch (`feat/artikel`), as `logto` with
`psql`, **not** the Neon SQL editor (roles made there get
`neon_superuser` powers), in this order (the backup and the daily
clean-up get their rights on the new tables only when their files run
after it):

```sh
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/artikel.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/backup-role.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/purge-role.sql   # old drafts, rejected articles, old versions, unused photos
```

`artikel.sql` needs `ppi-members.sql` to have run before (it reads the
member's university and level for the writer's name). Each file must end
without an error (`ON_ERROR_STOP` stops at the first one; the files' own
checks stop them if a role has more rights than it should). If one prints
"Now run ... again", run the named file again. All three are safe to run
again; an existing role keeps its password. The IT panel does not read the
artikel tables, so `it-panel.sql` is not needed.

Then reset the password in Neon (Roles > `ppi_artikel` > Reset password)
and copy it straight into step 6, nowhere else. The role made by
`artikel.sql` has a random password nobody knows until then.

## 6. The one secret (after PASS, before the merge)

This is the **7th** secret in Secret Manager. Its cost was approved in the
task (guardrail MEM-15); do not add an 8th without asking.

You need:

- the `ppi_artikel` password from step 5;
- the **webhook URL of the board's private Discord channel** (Discord >
  the channel > Edit channel > Integrations > Webhooks > New webhook, named
  "Tulis Artikel" > Copy webhook URL). Anyone with the URL can post in that
  channel, so treat it like a password.

Create the secret in Ireland only, then add the JSON as its first version
from a file only you can read, then delete the file:

```sh
gcloud secrets create ppi-ie-artikel-config --project=$P \
  --replication-policy=user-managed --locations=$R

umask 077
cat > artikel.json   # paste, then Ctrl-D (one line):
# {"dbUrl":"postgresql://ppi_artikel:PASSWORD_FROM_5@DIRECT_HOST/logto?sslmode=require","discordUrl":"https://discord.com/api/webhooks/WEBHOOK_ID/WEBHOOK_TOKEN"}
gcloud secrets versions add ppi-ie-artikel-config --project=$P --data-file=artikel.json
shred -u artikel.json   # or rm on macOS

gcloud secrets add-iam-policy-binding ppi-ie-artikel-config --project=$P \
  --member="serviceAccount:$RUN" --role=roles/secretmanager.secretAccessor
```

- `PASSWORD_FROM_5`, `DIRECT_HOST`, `WEBHOOK_ID` and `WEBHOOK_TOKEN` are
  placeholders. The real values go only into the secret, never into the
  repo, a chat or a log.
- Exactly these two keys. Use the Neon **direct** host, as for Logto and
  the other apps. Only `sslmode`, `sslrootcert` and `channel_binding` may
  follow `?`. The webhook must be a `https://discord.com/api/webhooks/...`
  address.
- The server always uses TLS with a certificate check for the database,
  accepts only the role `ppi_artikel`, and refuses to start otherwise (the
  error names the key, never the value). It never logs the webhook URL.
- Nobody else gets access to this secret; the deploy account does not need
  it.

## 7. After the merge: the release run's preview

One `production` approval in the release run starts everything below in
order ([docs/release.md](../../../docs/release.md)). Read the release
run's **preview** (sso-config check) before approving. It must show only:

- the permission `app:artikel` on "PPI Platform apps", added to all 5
  roles (`student`, `alumni`, `alumni-network`, `board`, `it`; their
  other permissions stay);
- the new API resource "PPI Artikel review"
  (`https://artikel.ppiirlandia.com/api`) with the permission
  `artikel:review`, added to the role `board` only;
- the application "PPI Artikel" (SPA).

## 8. Logto app and `ARTIKEL_APP_ID`

After **`sso-config apply`**: Logto console > **Applications** > **PPI
Artikel**: check redirect URI `https://artikel.ppiirlandia.com/callback`,
post sign-out URI `https://artikel.ppiirlandia.com/`, token exchange off,
"Always issue refresh token" on. Compare its **App ID** with the one on the
service:

```sh
gcloud run services describe ppi-ie-artikel --project=$P --region=$R \
  --format='value(spec.template.spec.containers[0].env)' | tr ';' '\n' | grep ARTIKEL_APP_ID
```

If it differs (for example the application was made again by the sync),
put the new one on the service (only this setting changes; Cloud Run
starts a new revision with it, no re-run needed):

```sh
gcloud run services update ppi-ie-artikel --project=$P --region=$R \
  --update-env-vars=ARTIKEL_APP_ID=APP_ID_FROM_LOGTO
```

The App ID is public (it is in every sign-in link), not a secret.

## 9. The deploy

The release run's **`artikel-deploy`** job (or Actions > artikel-deploy >
**Run workflow** on `main`). Without a valid `ARTIKEL_APP_ID` it warns "no
ARTIKEL_APP_ID yet: the page loads, sign-in waits" and deploys anyway. It
stops and changes nothing if the service does not exist or has an invalid
`ARTIKEL_APP_ID`: fix that, then
Actions > the failed run > **Re-run failed jobs**.

This pull request changes the release files themselves, so the same release
run also proposes every other app (one approval for all; they redeploy
their unchanged code). The platform (**`platform-deploy`**) adds the tile
and the SSO (**`sso-deploy`**) publishes notice v1.10 (step 12).

## 10. First check (still private)

```sh
gcloud run services proxy ppi-ie-artikel --project=$P --region=$R --port=8081
# in a second terminal:
curl -s http://localhost:8081/config.json          # endpoint, appId, resource, reviewResource, platformUrl, websiteLive:false
curl -si http://localhost:8081/api/me              # 401
curl -si -X POST http://localhost:8081/jobs/cleanup   # 401 (needs GitHub's token)
```

The service log must show
`{"severity":"NOTICE","event":"ready","port":8080,"signIn":true,"websiteLive":false}`.
If it shows `ppi-artikel: cannot start: ...` instead, it names the setting
that is wrong. A `server_error` with `"sqlstate":"28P01"` means the
database password in the secret is wrong; `42501` or `42883` means step 5
did not run completely. `storage_failed` means the bucket rights of the
runtime account (step 3) are missing; `alert_failed` means the Discord
webhook (step 6) did not take the alert.

## 11. Make it public

The page is a browser app: the sign-in and the page itself must open
without a Google sign-in, so the service is public. Every `/api` call
still needs a member's access token; photos come only through the app
with that token, never from the bucket.

Check step 2 first: the request-log exclusion must be on.

```sh
gcloud run services add-iam-policy-binding ppi-ie-artikel --project=$P \
  --region=$R --member=allUsers --role=roles/run.invoker
```

## 12. Notice v1.10, the tile, the clean-up, then a try

1. The release run deploys the SSO (**`sso-deploy`**), which publishes
   privacy notice v1.10 at `https://sso.ppiirlandia.com/ppi/privacy`.
2. Then **`platform-deploy`** adds the "Tulis Artikel" tile (all members)
   and the "(versi 1.10)" acknowledgement, so members confirm the new
   notice once.
3. Actions > **artikel-cleanup** > **Run workflow** on `main` once: it
   must end green with "Deleted 0 photos from the trash." (or a higher
   number) in its summary. After that it
   runs every day by itself (no approval).
4. Try it with **IT test accounts and test photos only** (no real people
   in them):
   - A `student` test account: the tile opens Tulis Artikel. Write a short
     article with a heading, a list, a table and one photo with alt text;
     watch "Tersimpan" appear. Pick a name option, tick the three boxes and
     send it. The board's private Discord channel gets the one-line alert,
     without the title or name.
   - A `board` test account: "Tinjauan" lists it with the real writer. Try
     a small typo fix, then "Perlu revisi" with a reason; the writer sees
     the reason and the change marked word by word. Send it again and
     approve it. "Tayangkan" stays off while `WEBSITE_LIVE` is false.
   - The board account cannot review its own article.
   - Switch the writer's name to "Anonim" on the approved article: it
     changes at once, without a new review.
   - Delete the test articles afterwards (their photos leave the bucket
     right away, or with the next clean-up).

## Later: the website goes live

When the website exists and reads the feed (a separate task: a role for
the website and a grant on `artikel.feed`), set `WEBSITE_LIVE: "true"` in
`deploy/env.yaml` in a pull request. The app then shows the second notice
text and the board can press "Tayang".

## Taking it down

Remove `allUsers` from the service: the page stops at once and nothing can
be written or reviewed. To stop only the Discord alerts, delete the
webhook in Discord (articles are still sent; the log shows
`alert_failed`). The articles stay in the database until the writer
deletes them or the daily clean-up does; photos stay in the private
bucket until their article goes.
