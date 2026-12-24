# Setup (admin, one time)

What the admin session prepares for the link shortener, `ppi-ie-shortlink`
(`s.ppiirlandia.com`). Agents have no cloud access; every step here is done
by a human. $0: Cloud Run with no minimum instance, the existing Artifact
Registry repositories, the existing Logto and the existing SSO database
(Neon). **Fake or IT test accounts only** until notice v1.7 is live.

The deploy workflow (`.github/workflows/shortlink-deploy.yml`) never creates
the service or the secret and never changes who may call the service. It
adds or updates only the settings in [`deploy/env.yaml`](../deploy/env.yaml)
(`--update-env-vars`), so `SHORTLINK_APP_ID` (step 6) stays on the service,
and it sets exactly one secret: `SHORTLINK_CONFIG` from
`ppi-ie-shortlink-config`.

Order: steps 1 to 3 are done (task #shortlink). Steps 4 and 5 come after
Reviewer's PASS and **before the merge** (the first deploy needs the secret).
Steps 6 to 10 come after the merge.

## 1. Cloud Run service and accounts (done)

```sh
P=ppi-ie-dev
R=europe-west1
RUN=ppi-ie-shortlink@$P.iam.gserviceaccount.com
DEPLOY=ppi-ie-shortlink-deploy@$P.iam.gserviceaccount.com

# The runtime account: no project roles (it reads only its own secret, step 5).
gcloud iam service-accounts create ppi-ie-shortlink --project=$P \
  --display-name="PPI link shortener (runtime)"
# The keyless deploy account. Its address is written in shortlink-deploy.yml
# (no GitHub variable), so the name must be exactly this.
gcloud iam service-accounts create ppi-ie-shortlink-deploy --project=$P \
  --display-name="PPI link shortener (deploy from GitHub)"

# The service, private, at most 1 instance (the database role allows 3
# connections; one instance uses 2), Google's sample image until the first
# deploy. No --allow-unauthenticated: it stays private until step 9.
gcloud run deploy ppi-ie-shortlink --project=$P --region=$R \
  --image=us-docker.pkg.dev/cloudrun/container/hello \
  --service-account=$RUN --no-allow-unauthenticated \
  --min-instances=0 --max-instances=1 --cpu-throttling

# What the deploy account needs, and nothing more:
gcloud run services add-iam-policy-binding ppi-ie-shortlink --project=$P --region=$R \
  --member="serviceAccount:$DEPLOY" --role=roles/run.developer
gcloud artifacts repositories add-iam-policy-binding ppi-ie-apps --project=$P \
  --location=$R --member="serviceAccount:$DEPLOY" --role=roles/artifactregistry.writer
gcloud artifacts repositories add-iam-policy-binding ppi-ie-dockerhub --project=$P \
  --location=$R --member="serviceAccount:$DEPLOY" --role=roles/artifactregistry.reader
gcloud iam service-accounts add-iam-policy-binding $RUN --project=$P \
  --member="serviceAccount:$DEPLOY" --role=roles/iam.serviceAccountUser
```

This repository's `production` environment uses `ppi-ie-shortlink-deploy`
through Workload Identity Federation, as for the other apps
(`roles/iam.workloadIdentityUser` on the account for the repository's
principal set). No GitHub variable: the workflow uses the existing
`GCP_PROJECT_ID` and `GCP_WIF_PROVIDER`.

## 2. Request-log exclusion (done, GDPR-07)

Cloud Run's request log would keep every visitor's IP address, browser and
the short link they opened, which notice v1.7 says we do not record. It must
be excluded **before the service is public**:

```sh
gcloud logging sinks update _Default --project=$P \
  '--add-exclusion=name=ppi-ie-shortlink-requests,description=Shortlink request logs hold visitor IPs and links (GDPR-07),filter=resource.type="cloud_run_revision" AND resource.labels.service_name="ppi-ie-shortlink" AND log_id("run.googleapis.com/requests")'
```

Check: listed and not disabled in
`gcloud logging sinks describe _Default --project=$P --format='yaml(exclusions)'`.

## 3. Domain (done)

`s.ppiirlandia.com` mapped to `ppi-ie-shortlink`, with the DNS record it
asks for (normally `s  CNAME  ghs.googlehosted.com.`).

## 4. Database: table and role (after PASS, before the merge)

From the PR branch (`feat/shortlink`), as `logto` with `psql`, **not** the
Neon SQL editor (roles made there get `neon_superuser` powers), in this
order (the IT panel and the backup get their rights on the new table only
when their files run after it):

```sh
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/shortlink.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/it-panel.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/backup-role.sql
```

Each must end without an error (`ON_ERROR_STOP` stops at the first one; the
files' own checks stop them if a role has more rights than it should). All
three are safe to run again; an existing role keeps its password.

Then reset the password in Neon (Roles > `ppi_shortlink` > Reset password)
and copy it straight into step 5, nowhere else. The role made by
`shortlink.sql` has a random password nobody knows until then.

The IT panel keeps working before its new version is deployed: the old panel
does not read the new column or table.

## 5. The one secret (after PASS, before the merge)

Create it in Ireland only, then add the JSON as its first version from a
file only you can read, then delete the file:

```sh
gcloud secrets create ppi-ie-shortlink-config --project=$P \
  --replication-policy=user-managed --locations=$R

umask 077
cat > shortlink.json   # paste, then Ctrl-D:
# {"dbUrl":"postgresql://ppi_shortlink:PASSWORD_FROM_4@DIRECT_HOST/logto?sslmode=require"}
gcloud secrets versions add ppi-ie-shortlink-config --project=$P --data-file=shortlink.json
shred -u shortlink.json   # or rm on macOS

gcloud secrets add-iam-policy-binding ppi-ie-shortlink-config --project=$P \
  --member="serviceAccount:$RUN" --role=roles/secretmanager.secretAccessor
```

- One key only, `dbUrl`. Use the Neon **direct** host, as for Logto and the
  IT panel. Only `sslmode`, `sslrootcert` and `channel_binding` may follow
  `?`.
- The server always uses TLS with a certificate check, accepts only the role
  `ppi_shortlink`, and refuses to start otherwise (the error names the key,
  never the value).
- Nobody else gets access to this secret; the deploy account does not need
  it.

## 6. After the merge: Logto, then `SHORTLINK_APP_ID`

One `production` approval in the release run starts everything below in
order ([docs/release.md](../../../docs/release.md)).

1. Read the release run's **preview** (sso-config check) before approving.
   It must show only: the permission `app:shortlink` on "PPI Platform apps",
   `app:shortlink` added to the roles `student`, `alumni`,
   `alumni-network`, `board` and `it` (their other permissions stay), and
   the application "PPI Shortlink" (SPA).
2. After **`sso-config`** has applied it: Logto console > **Applications** >
   **PPI Shortlink**: check redirect URI `https://s.ppiirlandia.com/callback`,
   post sign-out URI `https://s.ppiirlandia.com/`, token exchange off. Copy
   the **App ID**.
3. Put it on the service (only this setting changes; nothing else is
   replaced; Cloud Run starts a new revision with it, no re-run needed):

   ```sh
   gcloud run services update ppi-ie-shortlink --project=$P --region=$R \
     --update-env-vars=SHORTLINK_APP_ID=APP_ID_FROM_6.2
   ```

   The App ID is public (it is in every sign-in link), not a secret.

## 7. The deploy

The release run's **`shortlink-deploy`** job (or Actions > shortlink-deploy
> **Run workflow** on `main`). It may run before step 6.3: then it warns
"no SHORTLINK_APP_ID yet" and deploys anyway; short links work, the page
says "Layanan link pendek belum siap" until step 6.3. It stops and changes
nothing if the service does not exist or has an invalid `SHORTLINK_APP_ID`:
fix that, then Actions > the failed run > **Re-run failed jobs**.

## 8. First check (still private)

```sh
gcloud run services proxy ppi-ie-shortlink --project=$P --region=$R --port=8081
# in a second terminal:
curl -s http://localhost:8081/config.json      # endpoint, appId, resource, platformUrl
curl -si http://localhost:8081/api/links       # 401
curl -si http://localhost:8081/tidak-ada       # 404, "Link tidak ditemukan."
```

The service log must show
`{"severity":"NOTICE","event":"ready","port":8080,"signIn":true}`
(`"signIn":false` before step 6.3). If it shows
`ppi-shortlink: cannot start: ...` instead, it names the setting that is
wrong. A `server_error` with `"sqlstate":"28P01"` means the password in the
secret is wrong; `42501` means step 4 did not run completely.

## 9. Make it public

Short links must open without a sign-in, so the service is public. The API
still needs a member token with `app:shortlink`.

```sh
gcloud run services add-iam-policy-binding ppi-ie-shortlink --project=$P \
  --region=$R --member=allUsers --role=roles/run.invoker
```

Check step 2 again first: the request-log exclusion must be on.

## 10. Notice v1.7, the tile, then a try

1. The release run deploys the SSO (**`sso-deploy`**) first. It publishes
   privacy notice v1.7 at `https://sso.ppiirlandia.com/ppi/privacy`.
2. Then **`platform-deploy`** adds the "Link Pendek" tile and the
   "(versi 1.7)" acknowledgement, so members confirm the new notice once.
3. Try it with **fake or IT test accounts only**:
   - Any of the five roles: the tile opens the app; make a link with a
     random code and one with a custom code; open both in a private window
     (no sign-in); the click count goes up; delete one: it shows the 404
     page.
   - An account waiting for verification: no tile; the app shows
     "Aplikasi ini belum tersedia untuk akun Anda."
   - IT panel > "Link pendek": the test link is listed with its creator;
     disable it with a reason (404 for visitors, "Dinonaktifkan oleh tim
     IT" in "Link saya"), enable it again; both show in the change log.
   - Delete the test links afterwards.

## Taking it down

Remove `allUsers` from the service: every short link stops at once and the
page closes. The links stay in the database until the IT lead decides what
happens to them (plan that change in a task, as for any member data).
