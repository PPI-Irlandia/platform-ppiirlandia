# Setup (admin, one time)

What the admin session prepares for Jastip Market, `ppi-ie-jastip`
(`jastip.ppiirlandia.com`). Agents have no cloud access; every step here
is done by a human. Cloud Run with no minimum instance, the existing
Artifact Registry repositories, the existing Logto and the existing SSO
database (Neon). New: the 8th secret (its cost was approved with the plan,
guardrail MEM-15). No bucket. **Fake or IT test accounts only** until
notice v1.11 is live.

The deploy workflow (`.github/workflows/jastip-deploy.yml`) never creates
the service or the secret and never changes who may call the service. It
adds or updates only the settings in [`deploy/env.yaml`](../deploy/env.yaml)
(`--update-env-vars`), so `JASTIP_APP_ID` stays on the service, and it sets
exactly one secret: `JASTIP_CONFIG` from `ppi-ie-jastip-config`.

Order: steps 1 to 3 are done (task #jastip: service, 2 accounts, WIF, log
exclusion, domain and DNS); check them once. Steps 4 and 5 come after
Reviewer's PASS and **before the merge** (the first deploy needs the
secret). Steps 6 to 11 come after the merge.

## 1. Cloud Run service and accounts (done)

```sh
P=ppi-ie-dev
R=europe-west1
RUN=ppi-ie-jastip@$P.iam.gserviceaccount.com
DEPLOY=ppi-ie-jastip-deploy@$P.iam.gserviceaccount.com
```

- The runtime account `ppi-ie-jastip`: no project roles; it reads only
  its own secret (step 5).
- The keyless deploy account `ppi-ie-jastip-deploy`. Its address is
  written in `jastip-deploy.yml` (no GitHub variable), so the name must be
  exactly this. It needs `roles/run.developer` on the service,
  `roles/artifactregistry.writer` on `ppi-ie-apps`,
  `roles/artifactregistry.reader` on `ppi-ie-dockerhub` and
  `roles/iam.serviceAccountUser` on the runtime account, as for Tulis
  Artikel ([Artikel setup, step 1](../../artikel/docs/setup.md#1-cloud-run-service-and-accounts-done)).
- The service: private (no `allUsers` until step 10), at most 1 instance
  (the database role allows 3 connections; one instance uses 2).
- This repository's `production` environment uses `ppi-ie-jastip-deploy`
  through Workload Identity Federation, as for the other apps. No GitHub
  variable: the workflow uses the existing `GCP_PROJECT_ID` and
  `GCP_WIF_PROVIDER`.

Check that the runtime account still has no project roles:

```sh
gcloud projects get-iam-policy $P --flatten='bindings[].members' \
  --filter="bindings.members:serviceAccount:$RUN" --format='value(bindings.role)'
# prints nothing
```

## 2. Request-log exclusion (done; GDPR-07, before step 10)

Cloud Run's request log would keep every member's IP address, browser and
the pages they opened (post numbers included), which the privacy notice
says we do not record. Check that it is there:

```sh
gcloud logging sinks describe _Default --project=$P --format='yaml(exclusions)'
```

An exclusion with the filter
`resource.type="cloud_run_revision" AND resource.labels.service_name="ppi-ie-jastip" AND log_id("run.googleapis.com/requests")`
must be listed and not disabled. If it is missing:

```sh
gcloud logging sinks update _Default --project=$P \
  '--add-exclusion=name=ppi-ie-jastip-requests,description=Jastip request logs hold member IPs and pages (GDPR-07),filter=resource.type="cloud_run_revision" AND resource.labels.service_name="ppi-ie-jastip" AND log_id("run.googleapis.com/requests")'
```

## 3. Domain (done)

`jastip.ppiirlandia.com` mapped to `ppi-ie-jastip`, with the DNS record
it asks for (normally `jastip  CNAME  ghs.googlehosted.com.`).

## 4. Database: tables and role (after PASS, before the merge)

The same steps as [SSO setup, section 8i](../../sso/docs/setup.md#8i-jastip-market-notice-v111).
From the PR branch (`feat/jastip-market`), as `logto` with `psql`, **not**
the Neon SQL editor (roles made there get `neon_superuser` powers), in
this order (the backup and the daily clean-up get their rights on the new
tables only when their files run after it):

```sh
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/jastip.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/backup-role.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/purge-role.sql   # unsent drafts, contacts after 30 days, details after 6 months
```

Each file must end without an error (`ON_ERROR_STOP` stops at the first
one; the files' own checks stop them if a role has more rights than it
should). All three are safe to run again; an existing role keeps its password ("Role
ppi_jastip exists; keeping its password."). The IT panel does not read the
jastip tables, so `it-panel.sql` is not needed.

Then reset the password in Neon (Roles > `ppi_jastip` > Reset password)
and copy it straight into step 5, nowhere else. The role made by
`jastip.sql` has a random password nobody knows until then.

## 5. The one secret (after PASS, before the merge)

This is the **8th** secret in Secret Manager. Its cost was approved with
the plan (guardrail MEM-15); do not add a 9th without asking.

You need:

- the `ppi_jastip` password from step 4;
- the **webhook URL of the board's private Discord channel**, a new one
  for this app (Discord > the channel > Edit channel > Integrations >
  Webhooks > New webhook, named "Jastip Market" > Copy webhook URL). Anyone
  with the URL can post in that channel, so treat it like a password.

Create the secret in Ireland only, then add the JSON as its first version
from a file only you can read, then delete the file:

```sh
gcloud secrets create ppi-ie-jastip-config --project=$P \
  --replication-policy=user-managed --locations=$R

umask 077
cat > jastip.json   # paste, then Ctrl-D (one line):
# {"dbUrl":"postgresql://ppi_jastip:PASSWORD_FROM_4@DIRECT_HOST/logto?sslmode=require","discordUrl":"https://discord.com/api/webhooks/WEBHOOK_ID/WEBHOOK_TOKEN"}
gcloud secrets versions add ppi-ie-jastip-config --project=$P --data-file=jastip.json
shred -u jastip.json   # or rm on macOS

gcloud secrets add-iam-policy-binding ppi-ie-jastip-config --project=$P \
  --member="serviceAccount:$RUN" --role=roles/secretmanager.secretAccessor
```

- `PASSWORD_FROM_4`, `DIRECT_HOST`, `WEBHOOK_ID` and `WEBHOOK_TOKEN` are
  placeholders. The real values go only into the secret, never into the
  repo, a chat or a log.
- Exactly these two keys. Use the Neon **direct** host, as for Logto and
  the other apps. Only `sslmode`, `sslrootcert` and `channel_binding` may
  follow `?`. The webhook must be a `https://discord.com/api/webhooks/...`
  address.
- The server always uses TLS with a certificate check for the database,
  accepts only the role `ppi_jastip`, and refuses to start otherwise (the
  error names the key, never the value). It never logs the webhook URL.
- Nobody else gets access to this secret; the deploy account does not need
  it.

## 6. After the merge: the release run's preview

One `production` approval in the release run starts everything below in
order ([docs/release.md](../../../docs/release.md)). Read the release
run's **preview** (sso-config check) before approving. It must show only:

- the permission `app:jastip` on "PPI Platform apps", added to all 5
  roles (`student`, `alumni`, `alumni-network`, `board`, `it`; their
  other permissions stay);
- the new API resource "PPI Jastip review"
  (`https://jastip.ppiirlandia.com/api`) with the permission
  `jastip:review`, added to the role `board` only;
- the application "PPI Jastip" (SPA).

## 7. Logto app and `JASTIP_APP_ID`

After **`sso-config apply`**: Logto console > **Applications** > **PPI
Jastip**: check redirect URI `https://jastip.ppiirlandia.com/callback`,
post sign-out URI `https://jastip.ppiirlandia.com/`, token exchange off,
"Always issue refresh token" on. Put its **App ID** on the service (only
this setting changes; Cloud Run starts a new revision with it, no re-run
needed):

```sh
gcloud run services update ppi-ie-jastip --project=$P --region=$R \
  --update-env-vars=JASTIP_APP_ID=APP_ID_FROM_LOGTO
```

The App ID is public (it is in every sign-in link), not a secret. Check it
later with:

```sh
gcloud run services describe ppi-ie-jastip --project=$P --region=$R \
  --format='value(spec.template.spec.containers[0].env)' | tr ';' '\n' | grep JASTIP_APP_ID
```

## 8. The deploy

The release run's **`jastip-deploy`** job (or Actions > jastip-deploy >
**Run workflow** on `main`). On the first run `JASTIP_APP_ID` is not set
yet: it warns "no JASTIP_APP_ID yet: the page loads, sign-in waits" and
deploys anyway; step 7 then adds it. It stops and changes nothing if the
service does not exist or has an invalid `JASTIP_APP_ID`: fix that, then
Actions > the failed run > **Re-run failed jobs**.

This pull request changes the release files themselves, so the same release
run also proposes every other app (one approval for all; they redeploy
their unchanged code). The platform (**`platform-deploy`**) adds the tile
and the SSO (**`sso-deploy`**) publishes notice v1.11 (step 11).

## 9. First check (still private)

```sh
gcloud run services proxy ppi-ie-jastip --project=$P --region=$R --port=8081
# in a second terminal:
curl -s http://localhost:8081/config.json          # endpoint, appId, resource, reviewResource, platformUrl
curl -si http://localhost:8081/api/me              # 401
curl -si http://localhost:8081/api/review          # 401
```

The service log must show
`{"severity":"NOTICE","event":"ready","port":8080,"signIn":true,"cities":...}`
(`signIn` is false until step 7). If it shows `ppi-jastip: cannot start:
...` instead, it names the setting that is wrong. A `server_error` with
`"sqlstate":"28P01"` means the database password in the secret is wrong;
`42501` or `42883` means step 4 did not run completely. `alert_failed`
means the Discord webhook (step 5) did not take the alert.

## 10. Make it public

The page is a browser app: the sign-in and the page itself must open
without a Google sign-in, so the service is public. Every `/api` call
still needs a member's access token.

Check step 2 first: the request-log exclusion must be on.

```sh
gcloud run services add-iam-policy-binding ppi-ie-jastip --project=$P \
  --region=$R --member=allUsers --role=roles/run.invoker
```

## 11. Notice v1.11, the tile, then a try

1. The release run deploys the SSO (**`sso-deploy`**), which publishes
   privacy notice v1.11 at `https://sso.ppiirlandia.com/ppi/privacy`. Its
   "Berlaku sejak" date is set in the pull request
   (`apps/sso/docs/privacy-notice/versions.json`); change it there before
   the merge if the launch day moves.
2. Then **`platform-deploy`** adds the "Jastip Market" tile (all members)
   and the "(versi 1.11)" acknowledgement, so members confirm the new
   notice once.
3. Try it with **IT test accounts only** (made-up routes and contacts):
   - A `student` test account: the tile opens Jastip Market. "Buka
     jastip": pick two cities (one in Ireland), both dates, a fee, a
     weight and a test WhatsApp number; save, then "Kirim untuk ditinjau"
     with both ticks. The board's private Discord channel gets the
     one-line alert, without name or route.
   - A `board` test account: "Tinjauan" lists it under the waiting posts,
     with the "Terima barang sampai" date. Try "Perlu revisi" with a
     reason; the poster sees it. Send it again and approve it.
   - A second member account: "Cari jastip" shows it; "Hubungi" shows the
     name and the test contact, and the WhatsApp and email buttons start
     the approved message. "Laporkan" sends the second alert; the board
     sees the report, not who sent it.
   - The poster changes the fee: the board sees it under "Diubah". Then
     "Tutup jastip": the contact is gone at once.
   - Delete the test posts afterwards.

## Taking it down

Remove `allUsers` from the service: the page stops at once and nothing can
be posted or reviewed. To stop only the Discord alerts, delete the webhook
in Discord (posts are still sent; the log shows `alert_failed`). The posts
stay in the database until the poster deletes them or the daily clean-up
does.
