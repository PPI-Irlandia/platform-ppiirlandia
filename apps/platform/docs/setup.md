# Setup (admin, one time)

What the admin session prepares for `ppi-ie-platform`. Agents have no cloud
access; every step here is done by a human. The service has **no secrets**:
nothing in Secret Manager.

## Already done

| Item | Value |
| --- | --- |
| Cloud Run service | `ppi-ie-platform`, europe-west1, private placeholder, runs as `ppi-ie-platform` |
| Runtime account | `ppi-ie-platform@PROJECT.iam.gserviceaccount.com`, no roles (it calls nothing in Google Cloud) |
| Deploy account | `ppi-ie-platform-deploy@PROJECT.iam.gserviceaccount.com`, keyless (same Workload Identity Federation as SSO), **Cloud Run Developer** on `ppi-ie-platform` |
| Domain | `platform.ppiirlandia.com` mapped to `ppi-ie-platform`, DNS added |

## 1. Deploy account access

The deploy builds the image, pushes it to `ppi-ie-apps` and deploys a service
that runs as `ppi-ie-platform`. It needs, and only needs:

```sh
P=PROJECT
DEPLOY=ppi-ie-platform-deploy@$P.iam.gserviceaccount.com
gcloud artifacts repositories add-iam-policy-binding ppi-ie-apps --project=$P \
  --location=europe-west1 --member="serviceAccount:$DEPLOY" --role=roles/artifactregistry.writer
gcloud artifacts repositories add-iam-policy-binding ppi-ie-dockerhub --project=$P \
  --location=europe-west1 --member="serviceAccount:$DEPLOY" --role=roles/artifactregistry.reader
gcloud iam service-accounts add-iam-policy-binding ppi-ie-platform@$P.iam.gserviceaccount.com \
  --project=$P --member="serviceAccount:$DEPLOY" --role=roles/iam.serviceAccountUser
```

Check that the Workload Identity Federation binding lets this repository's
`production` environment use `ppi-ie-platform-deploy` (the same way it does
for `ppi-ie-sso-deploy`).

## 2. Logto (console at `super-sso.ppiirlandia.com`)

1. **API resources** > **Create API resource**:
   - Name `PPI Platform apps`
   - API identifier `https://platform.ppiirlandia.com/apps` (exactly; it is
     `APPS_RESOURCE` in `deploy/env.yaml`)
   - Keep the token lifetime at 3600 seconds.
   - **Permissions** > **Create permission**: `app:2fauth`, description
     "Show 2FAuth on the dashboard".
2. **Roles** > **Create role**, type **User**, not a default role:
   `student`, `alumni`, `board`. Tick `app:2fauth` on the roles that should
   see it ([access-rules.md](access-rules.md)).
3. **Applications** > **Create application** > **Single page app**
   (any framework, for example "Vanilla JS"):
   - Name `PPI Platform`
   - Redirect URI `https://platform.ppiirlandia.com/callback`
   - Post sign-out redirect URI `https://platform.ppiirlandia.com/`
   - Leave CORS allowed origins empty (Logto allows the redirect URI's site).
   - Leave **Allow token exchange** off.
   - Copy the **App ID** for step 3 (it is public, not a secret).
4. Give the IT test accounts a role to try it. Fake or IT accounts only
   until the lawful basis and the privacy notice are done (SSO blockers).

## 3. GitHub variables (repository, not secrets)

| Variable | Value |
| --- | --- |
| `PLATFORM_DEPLOY_SA` | `ppi-ie-platform-deploy@PROJECT.iam.gserviceaccount.com` |
| `PLATFORM_LOGTO_APP_ID` | The App ID from step 2.3 |
| `PLATFORM_ACCOUNT_APP_ID` | The App ID of "PPI Akun" ([step 7](#7-account-pages-ppi-akun)) |

`GCP_PROJECT_ID` and `GCP_WIF_PROVIDER` are already set. The deploy stops
with a clear message if one is missing, or if both app IDs are the same.

## 4. Request-log exclusion (GDPR-07)

Cloud Run request logs would keep every visitor's IP address, browser and
the sign-in callback URL. Exclude them **before the service is public**:

```sh
gcloud logging sinks update _Default --project=PROJECT \
  '--add-exclusion=name=ppi-ie-platform-requests,description=Platform request logs hold IPs and sign-in URLs (GDPR-07),filter=resource.type="cloud_run_revision" AND resource.labels.service_name="ppi-ie-platform" AND log_id("run.googleapis.com/requests")'
```

Check it as for SSO: listed and not disabled in
`gcloud logging sinks describe _Default --project=PROJECT --format='yaml(exclusions)'`,
and no new request log after a visit:

```sh
gcloud logging read --project=PROJECT --freshness=10m --limit=1 \
  'resource.type="cloud_run_revision" AND resource.labels.service_name="ppi-ie-platform" AND log_id("run.googleapis.com/requests")'
```

## 5. First deploy and check (still private)

Merge the pull request, then approve the `release` run (its
`platform-deploy` job) in the `production` environment. Then, from your computer:

```sh
gcloud run services proxy ppi-ie-platform --project=PROJECT --region=europe-west1 --port=8081
# in a second terminal:
curl -s http://localhost:8081/config.json     # endpoint, appId, resource, scopes
curl -si http://localhost:8081/api/apps       # 401 {"error":"sign_in_required"}
```

The service log must show one line `{"severity":"NOTICE","event":"ready",...}`.

## 6. Make it public

```sh
gcloud run services add-iam-policy-binding ppi-ie-platform --project=PROJECT \
  --region=europe-west1 --member=allUsers --role=roles/run.invoker
```

Then open `https://platform.ppiirlandia.com`, sign in with an IT test
account and check that the icons match its role. The deploy workflow never
changes who may call the service.

## 7. Account pages (PPI Akun)

The pendataan form and Pengaturan at `/akun/` sign in with their own Logto
Single page app, **PPI Akun**, the only app that may ask for the member's
`customData` ([member-data.md](../../sso/docs/member-data.md)). It is in
[`apps/sso/config/logto.yaml`](../../sso/config/logto.yaml), together with
the Account API switch, so `sso-config` creates it. Order after the merge:

1. Read the release run's **preview** (sso-config check), then approve the
   run in `production`. The check must show
   exactly `+ application "PPI Akun" (SPA)` and
   `~ account API: turn on`.
2. Logto console > **Applications** > **PPI Akun**: copy the **App ID**
   (public, not a secret) into the GitHub variable `PLATFORM_ACCOUNT_APP_ID`.
   Check: redirect URI `https://platform.ppiirlandia.com/akun/callback`,
   post sign-out URI `https://platform.ppiirlandia.com/`, token exchange off.
3. The release run's **`platform-deploy`** job (same approval). Without the
   variable it stops with
   "Variable PLATFORM_ACCOUNT_APP_ID is missing" and changes nothing; set
   the variable, then re-run it.
4. Sign in with an IT test account: the pendataan form comes first, phone
   and county unticked and empty; "Simpan dan aktifkan akun" opens the
   dashboard; Pengaturan shows the data, and a code arrives when you add an
   alternative email. Fake or IT accounts only until real members are let in.
