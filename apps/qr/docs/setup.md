# Setup (admin, one time)

What the admin session prepares for the QR app, `ppi-ie-qr`
(`qr.ppiirlandia.com`). Agents have no cloud access; every step here is done
by a human. $0: Cloud Run with no minimum instance, the existing Artifact
Registry repositories, the existing Logto. **No secret, no database, no
member data**: the QR codes and their history stay in the member's browser.

The deploy workflow (`.github/workflows/qr-deploy.yml`) never creates the
service, never changes who may call it and sets no secret. It adds or
updates only the settings in [`deploy/env.yaml`](../deploy/env.yaml)
(`--update-env-vars`), so `QR_APP_ID` (step 4) stays on the service.

Order: 1 to 3 before the merge; 4 to 8 after it.

## 1. Cloud Run service and accounts

```sh
P=ppi-ie-dev
R=europe-west1
RUN=ppi-ie-qr@$P.iam.gserviceaccount.com
DEPLOY=ppi-ie-qr-deploy@$P.iam.gserviceaccount.com

# The runtime account: no project roles (the app calls nothing in Google
# Cloud and reads no secret).
gcloud iam service-accounts create ppi-ie-qr --project=$P \
  --display-name="PPI QR app (runtime)"
# The keyless deploy account. Its address is written in qr-deploy.yml
# (no GitHub variable), so the name must be exactly this.
gcloud iam service-accounts create ppi-ie-qr-deploy --project=$P \
  --display-name="PPI QR app (deploy from GitHub)"

# The service, private, at most 1 instance, with Google's sample image until
# the first deploy. No --allow-unauthenticated: it stays private until step 7.
gcloud run deploy ppi-ie-qr --project=$P --region=$R \
  --image=us-docker.pkg.dev/cloudrun/container/hello \
  --service-account=$RUN --no-allow-unauthenticated \
  --min-instances=0 --max-instances=1 --cpu-throttling

# What the deploy account needs, and nothing more:
gcloud run services add-iam-policy-binding ppi-ie-qr --project=$P --region=$R \
  --member="serviceAccount:$DEPLOY" --role=roles/run.developer
gcloud artifacts repositories add-iam-policy-binding ppi-ie-apps --project=$P \
  --location=$R --member="serviceAccount:$DEPLOY" --role=roles/artifactregistry.writer
gcloud artifacts repositories add-iam-policy-binding ppi-ie-dockerhub --project=$P \
  --location=$R --member="serviceAccount:$DEPLOY" --role=roles/artifactregistry.reader
gcloud iam service-accounts add-iam-policy-binding $RUN --project=$P \
  --member="serviceAccount:$DEPLOY" --role=roles/iam.serviceAccountUser
```

Let this repository's `production` environment use `ppi-ie-qr-deploy`
through Workload Identity Federation, the same way it does for
`ppi-ie-it-deploy` (`roles/iam.workloadIdentityUser` on the account for the
repository's principal set). No GitHub variable is needed: the workflow uses
the existing `GCP_PROJECT_ID` and `GCP_WIF_PROVIDER`.

## 2. Request-log exclusion (GDPR-07)

Cloud Run request logs would keep every visitor's IP address, browser and
the sign-in callback URL. Exclude them **before the service is public**:

```sh
gcloud logging sinks update _Default --project=$P \
  '--add-exclusion=name=ppi-ie-qr-requests,description=QR app request logs hold IPs and sign-in URLs (GDPR-07),filter=resource.type="cloud_run_revision" AND resource.labels.service_name="ppi-ie-qr" AND log_id("run.googleapis.com/requests")'
```

Check: listed and not disabled in
`gcloud logging sinks describe _Default --project=$P --format='yaml(exclusions)'`.

## 3. Domain

Map `qr.ppiirlandia.com` to `ppi-ie-qr` (as for the IT panel) and add the
DNS record it asks for, normally:

```
qr    CNAME    ghs.googlehosted.com.
```

The certificate is issued by Google once the record is visible (can take up
to an hour).

## 4. After the merge: Logto, then `QR_APP_ID`

1. Read the release run's **preview** (sso-config check), then approve the
   run in `production`. The check must show only:
   the permission `app:qr` on "PPI Platform apps", `app:qr` added to the
   roles `student`, `alumni`, `alumni-network`, `board` and `it` (board keeps
   `app:2fauth`, it keeps `app:it` and `it:panel`), and the application
   "PPI QR" (SPA).
2. Logto console > **Applications** > **PPI QR**: check redirect URI
   `https://qr.ppiirlandia.com/callback`, post sign-out URI
   `https://qr.ppiirlandia.com/`, token exchange off. Copy the **App ID**.
3. Put it on the service (only this setting changes; nothing else is
   replaced):

   ```sh
   gcloud run services update ppi-ie-qr --project=$P --region=$R \
     --update-env-vars=QR_APP_ID=APP_ID_FROM_4.2
   ```

   The App ID is public (it is in every sign-in link), not a secret.

## 5. The deploy

The release run's **`qr-deploy`** job (or Actions > qr-deploy > **Run
workflow**), after approval in `production`. It stops and changes
nothing if the service does not exist or has no valid `QR_APP_ID`: fix that,
then re-run it (Actions > the failed run > **Re-run all jobs**, or Actions >
qr-deploy > **Run workflow** on `main`).

## 6. First check (still private)

```sh
gcloud run services proxy ppi-ie-qr --project=$P --region=$R --port=8081
# in a second terminal:
curl -s http://localhost:8081/config.json    # endpoint, appId, resource, platformUrl
curl -si http://localhost:8081/api/access    # 401
```

The service log must show one line
`{"severity":"NOTICE","event":"ready","port":8080,"logos":11}`. If it shows
`ppi-qr: cannot start: ...` instead, it names the setting that is wrong.

## 7. Make it public

```sh
gcloud run services add-iam-policy-binding ppi-ie-qr --project=$P \
  --region=$R --member=allUsers --role=roles/run.invoker
```

Nobody sees a link to it yet; it still needs a sign-in with `app:qr`.

## 8. Privacy notice v1.6, then the dashboard tile

1. The release run deploys the SSO (**`sso-deploy`**) first. It publishes
   privacy notice v1.6
   at `https://sso.ppiirlandia.com/ppi/privacy` (section 9 names browser
   storage such as the QR history). Check its date
   ([SSO README](../../sso/README.md#privacy-notice-versions)).
2. Then **`platform-deploy`** (it waits for the SSO in the same run). It
   adds the "Kode QR" tile,
   the new information bar text and the "(versi 1.6)" acknowledgement, which
   links to the page from step 1, so it must not go live before it.

## 9. Try it

With **fake or IT test accounts only**:

- An account with any of the five roles: the "Kode QR" tile on the
  dashboard opens the app; a QR code is made, downloads as PNG and SVG, and
  shows in "Riwayat".
- An account waiting for verification (no role): no tile, and the app shows
  "Aplikasi ini belum tersedia untuk akun Anda."
- Scan a downloaded code with a phone camera: it opens the link.

## Taking it down

Remove `allUsers` (or delete the domain mapping). Nothing is stored on the
server side; members' history stays in their own browsers until they clear
it.
