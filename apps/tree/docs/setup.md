# Setup (admin, one time)

What the admin session prepares for the link pages, `ppi-ie-tree`
(`tree.ppiirlandia.com`). Agents have no cloud access; every step here is
done by a human. $0: Cloud Run with no minimum instance, the existing
Artifact Registry repositories, the existing Logto and the existing SSO
database (Neon). **Fake or IT test accounts only** until notice v1.8 is
live.

The deploy workflow (`.github/workflows/tree-deploy.yml`) never creates the
service or the secret and never changes who may call the service. It adds
or updates only the settings in [`deploy/env.yaml`](../deploy/env.yaml)
(`--update-env-vars`), so `TREE_APP_ID` (step 6) stays on the service, and
it sets exactly one secret: `TREE_CONFIG` from `ppi-ie-tree-config`.

Order: steps 1 to 3 are done (task #tree). Steps 4 and 5 come after
Reviewer's PASS and **before the merge** (the first deploy needs the
secret). Steps 6 to 10 come after the merge.

## 1. Cloud Run service and accounts (done)

```sh
P=ppi-ie-dev
R=europe-west1
RUN=ppi-ie-tree@$P.iam.gserviceaccount.com
DEPLOY=ppi-ie-tree-deploy@$P.iam.gserviceaccount.com

# The runtime account: no project roles (it reads only its own secret, step 5).
gcloud iam service-accounts create ppi-ie-tree --project=$P \
  --display-name="PPI link pages (runtime)"
# The keyless deploy account. Its address is written in tree-deploy.yml
# (no GitHub variable), so the name must be exactly this.
gcloud iam service-accounts create ppi-ie-tree-deploy --project=$P \
  --display-name="PPI link pages (deploy from GitHub)"

# The service, private, at most 1 instance (the database role allows 3
# connections; one instance uses 2), Google's sample image until the first
# deploy. No --allow-unauthenticated: it stays private until step 9.
gcloud run deploy ppi-ie-tree --project=$P --region=$R \
  --image=us-docker.pkg.dev/cloudrun/container/hello \
  --service-account=$RUN --no-allow-unauthenticated \
  --min-instances=0 --max-instances=1 --cpu-throttling

# What the deploy account needs, and nothing more:
gcloud run services add-iam-policy-binding ppi-ie-tree --project=$P --region=$R \
  --member="serviceAccount:$DEPLOY" --role=roles/run.developer
gcloud artifacts repositories add-iam-policy-binding ppi-ie-apps --project=$P \
  --location=$R --member="serviceAccount:$DEPLOY" --role=roles/artifactregistry.writer
gcloud artifacts repositories add-iam-policy-binding ppi-ie-dockerhub --project=$P \
  --location=$R --member="serviceAccount:$DEPLOY" --role=roles/artifactregistry.reader
gcloud iam service-accounts add-iam-policy-binding $RUN --project=$P \
  --member="serviceAccount:$DEPLOY" --role=roles/iam.serviceAccountUser
```

This repository's `production` environment uses `ppi-ie-tree-deploy`
through Workload Identity Federation, as for the other apps
(`roles/iam.workloadIdentityUser` on the account for the repository's
principal set). No GitHub variable: the workflow uses the existing
`GCP_PROJECT_ID` and `GCP_WIF_PROVIDER`.

## 2. Request-log exclusion (done, GDPR-07)

Cloud Run's request log would keep every visitor's IP address, browser and
the page or link they opened, which notice v1.8 says we do not record. It
must be excluded **before the service is public**:

```sh
gcloud logging sinks update _Default --project=$P \
  '--add-exclusion=name=ppi-ie-tree-requests,description=Tree request logs hold visitor IPs and pages (GDPR-07),filter=resource.type="cloud_run_revision" AND resource.labels.service_name="ppi-ie-tree" AND log_id("run.googleapis.com/requests")'
```

Check: listed and not disabled in
`gcloud logging sinks describe _Default --project=$P --format='yaml(exclusions)'`.

## 3. Domain (done)

`tree.ppiirlandia.com` mapped to `ppi-ie-tree`, with the DNS record it asks
for (normally `tree  CNAME  ghs.googlehosted.com.`).

## 4. Database: tables and role (after PASS, before the merge)

The same steps as [SSO setup, section 8f](../../sso/docs/setup.md#8f-link-pages-notice-v18).
From the PR branch (`feat/tree`), as `logto` with `psql`, **not** the Neon
SQL editor (roles made there get `neon_superuser` powers), in this order
(the IT panel, the backup and the daily clean-up get their rights on the
new tables only when their files run after it):

```sh
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/tree.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/it-panel.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/backup-role.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/purge-role.sql   # deletes old handles after 90 days
```

Each must end without an error (`ON_ERROR_STOP` stops at the first one; the
files' own checks stop them if a role has more rights than it should).
`tree.sql` ends with "Done: the tree tables are ready; ...". If it prints
"Now run ... again", run the named file again. All four are safe to run
again; an existing role keeps its password.

Then reset the password in Neon (Roles > `ppi_tree` > Reset password) and
copy it straight into step 5, nowhere else. The role made by `tree.sql` has
a random password nobody knows until then.

The IT panel keeps working before its new version is deployed: the old
panel does not read the new tables.

## 5. The one secret (after PASS, before the merge)

Secret Manager is at 4 of 6; this makes it **5 of 6**. Never add a 7th
without asking (guardrail MEM-15).

Create it in Ireland only, then add the JSON as its first version from a
file only you can read, then delete the file:

```sh
gcloud secrets create ppi-ie-tree-config --project=$P \
  --replication-policy=user-managed --locations=$R

umask 077
cat > tree.json   # paste, then Ctrl-D:
# {"dbUrl":"postgresql://ppi_tree:PASSWORD_FROM_4@DIRECT_HOST/logto?sslmode=require"}
gcloud secrets versions add ppi-ie-tree-config --project=$P --data-file=tree.json
shred -u tree.json   # or rm on macOS

gcloud secrets add-iam-policy-binding ppi-ie-tree-config --project=$P \
  --member="serviceAccount:$RUN" --role=roles/secretmanager.secretAccessor
```

- `PASSWORD_FROM_4` and `DIRECT_HOST` are placeholders. The real string
  goes only into the secret, never into the repo, a chat or a log.
- One key only, `dbUrl`. Use the Neon **direct** host, as for Logto and the
  IT panel. Only `sslmode`, `sslrootcert` and `channel_binding` may follow
  `?`.
- The server always uses TLS with a certificate check, accepts only the
  role `ppi_tree`, and refuses to start otherwise (the error names the key,
  never the value).
- Nobody else gets access to this secret; the deploy account does not need
  it.

## 6. After the merge: Logto, then `TREE_APP_ID`

One `production` approval in the release run starts everything below in
order ([docs/release.md](../../../docs/release.md)).

1. Read the release run's **preview** (sso-config check) before approving.
   It must show only: the permission `app:tree` on "PPI Platform apps",
   `app:tree` added to the roles `student`, `alumni`, `alumni-network`,
   `board` and `it` (their other permissions stay), and the application
   "PPI Tree" (SPA).
2. After **`sso-config apply`**: Logto console > **Applications** >
   **PPI Tree**: check redirect URI `https://tree.ppiirlandia.com/callback`,
   post sign-out URI `https://tree.ppiirlandia.com/`, token exchange off.
   Copy the **App ID**.
3. Put it on the service (only this setting changes; nothing else is
   replaced; Cloud Run starts a new revision with it, no re-run needed):

   ```sh
   gcloud run services update ppi-ie-tree --project=$P --region=$R \
     --update-env-vars=TREE_APP_ID=APP_ID_FROM_6.2
   ```

   The App ID is public (it is in every sign-in link), not a secret.

## 7. The deploy

The release run's **`tree-deploy`** job (or Actions > tree-deploy > **Run
workflow** on `main`). It may run before step 6.3: then it warns "no
TREE_APP_ID yet: public pages work, sign-in waits" and deploys anyway; public pages work, the editor says
"Layanan halaman tree belum siap. Coba lagi nanti." until step 6.3. It stops
and changes nothing if the service does not exist or has an invalid
`TREE_APP_ID`: fix that, then Actions > the failed run > **Re-run failed
jobs**.

The same release run also deploys the IT panel (**`it-deploy`**, tabs
"Halaman tree" and "Nama dicadangkan") and the platform
(**`platform-deploy`**, step 10).

## 8. First check (still private)

```sh
gcloud run services proxy ppi-ie-tree --project=$P --region=$R --port=8081
# in a second terminal:
curl -s http://localhost:8081/config.json      # endpoint, appId, resource, platformUrl
curl -si http://localhost:8081/api/me          # 401
curl -si http://localhost:8081/tidak-ada       # 404, "Halaman tidak ditemukan."
```

The service log must show
`{"severity":"NOTICE","event":"ready","port":8080,"signIn":true}`
(`"signIn":false` before step 6.3). If it shows
`ppi-tree: cannot start: ...` instead, it names the setting that is wrong.
A `server_error` with `"sqlstate":"28P01"` means the password in the secret
is wrong; `42501` means step 4 did not run completely.

## 9. Make it public

Pages must open without a sign-in, so the service is public. The API still
needs a member token with `app:tree`.

```sh
gcloud run services add-iam-policy-binding ppi-ie-tree --project=$P \
  --region=$R --member=allUsers --role=roles/run.invoker
```

Check step 2 again first: the request-log exclusion must be on.

## 10. Notice v1.8, the tile, then a try

1. The release run deploys the SSO (**`sso-deploy`**) first. It publishes
   privacy notice v1.8 at `https://sso.ppiirlandia.com/ppi/privacy`.
2. Then **`platform-deploy`** adds the "Halaman Link" tile and the
   "(versi 1.8)" acknowledgement, so members confirm the new notice once.
3. Try it with **fake or IT test accounts only**:
   - Any of the five roles: the tile opens the editor; saving without
     ticking the consent box is refused; with it, the page opens in a
     private window (no sign-in) and a link click raises its count; change
     the handle: the old address forwards; delete the page: both addresses
     show the 404 page.
   - An account waiting for verification: no tile; the editor shows
     "Aplikasi ini belum tersedia untuk akun Anda."
   - IT panel > "Nama dicadangkan": reserve a test name with a test
     account as assignee; that account edits the page, which shows "Halaman
     resmi PPI Irlandia". IT panel > "Halaman tree": hide it with a reason
     (404 for visitors within a minute, the notice in the editor), show it
     again; all show in the change log.
   - Delete the test pages and the test name afterwards.

## Taking it down

Remove `allUsers` from the service: every page stops at once and the editor
closes. The pages stay in the database until the IT lead decides what
happens to them (plan that change in a task, as for any member data).
