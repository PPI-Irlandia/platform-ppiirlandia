# Setup (admin, one time)

What the admin session prepares for the PDF Tool, `ppi-ie-pdf`
(`pdf.ppiirlandia.com`). Agents have no cloud access; every step here is
done by a human. $0: Cloud Run with no minimum instance, the existing
Artifact Registry repositories, the existing Logto. **No secret, no
database, no member data**: the files stay in the member's browser.

The deploy workflow (`.github/workflows/pdf-deploy.yml`) never creates the
service, never changes who may call it and sets no secret. It adds or
updates only the settings in [`deploy/env.yaml`](../deploy/env.yaml)
(`--update-env-vars`), so `PDF_APP_ID` (step 4) stays on the service.

Order: steps 1 to 3 are done (task #pdf). Steps 4 to 8 come after the
merge. **One** `production` approval: the first deploy succeeds without
`PDF_APP_ID` (sign-in off), so the admin sets it afterwards and no second
run is needed.

## 1. Cloud Run service and accounts (done)

```sh
P=ppi-ie-dev
R=europe-west1
RUN=ppi-ie-pdf@$P.iam.gserviceaccount.com
DEPLOY=ppi-ie-pdf-deploy@$P.iam.gserviceaccount.com

# The runtime account: no project roles (the app calls nothing in Google
# Cloud and reads no secret).
gcloud iam service-accounts create ppi-ie-pdf --project=$P \
  --display-name="PPI PDF Tool (runtime)"
# The keyless deploy account. Its address is written in pdf-deploy.yml
# (no GitHub variable), so the name must be exactly this.
gcloud iam service-accounts create ppi-ie-pdf-deploy --project=$P \
  --display-name="PPI PDF Tool (deploy from GitHub)"

# The service, private, at most 1 instance, with Google's sample image until
# the first deploy. No --allow-unauthenticated: it stays private until step 7.
gcloud run deploy ppi-ie-pdf --project=$P --region=$R \
  --image=us-docker.pkg.dev/cloudrun/container/hello \
  --service-account=$RUN --no-allow-unauthenticated \
  --min-instances=0 --max-instances=1 --cpu-throttling

# What the deploy account needs, and nothing more:
gcloud run services add-iam-policy-binding ppi-ie-pdf --project=$P --region=$R \
  --member="serviceAccount:$DEPLOY" --role=roles/run.developer
gcloud artifacts repositories add-iam-policy-binding ppi-ie-apps --project=$P \
  --location=$R --member="serviceAccount:$DEPLOY" --role=roles/artifactregistry.writer
gcloud artifacts repositories add-iam-policy-binding ppi-ie-dockerhub --project=$P \
  --location=$R --member="serviceAccount:$DEPLOY" --role=roles/artifactregistry.reader
gcloud iam service-accounts add-iam-policy-binding $RUN --project=$P \
  --member="serviceAccount:$DEPLOY" --role=roles/iam.serviceAccountUser
```

This repository's `production` environment uses `ppi-ie-pdf-deploy`
through Workload Identity Federation, as for the other apps
(`roles/iam.workloadIdentityUser` on the account for the repository's
principal set). No GitHub variable: the workflow uses the existing
`GCP_PROJECT_ID` and `GCP_WIF_PROVIDER`.

## 2. Request-log exclusion (done, GDPR-07)

Cloud Run request logs would keep every visitor's IP address, browser and
the sign-in callback URL. They must be excluded **before the service is
public**:

```sh
gcloud logging sinks update _Default --project=$P \
  '--add-exclusion=name=ppi-ie-pdf-requests,description=PDF Tool request logs hold IPs and sign-in URLs (GDPR-07),filter=resource.type="cloud_run_revision" AND resource.labels.service_name="ppi-ie-pdf" AND log_id("run.googleapis.com/requests")'
```

Check: listed and not disabled in
`gcloud logging sinks describe _Default --project=$P --format='yaml(exclusions)'`.

## 3. Domain (done)

`pdf.ppiirlandia.com` mapped to `ppi-ie-pdf`, with the DNS record it asks
for (normally `pdf  CNAME  ghs.googlehosted.com.`).

## 4. After the merge: the release run, then `PDF_APP_ID`

One `production` approval in the release run starts everything below in
order ([docs/release.md](../../../docs/release.md)).

1. Read the release run's **preview** (sso-config check) before approving.
   It must show only: the permission `app:pdf` on "PPI Platform apps",
   `app:pdf` added to the roles `student`, `alumni`, `alumni-network`,
   `board` and `it` (their other permissions stay), and the application
   "PPI PDF" (SPA).
2. **`pdf-deploy`** runs in the same release run. Without `PDF_APP_ID` it
   warns "has no PDF_APP_ID yet: the app starts with sign-in off" and deploys
   anyway; the page then says "PDF Tool belum siap. Coba lagi nanti."
3. After **`sso-config apply`**: Logto console > **Applications** >
   **PPI PDF**: check redirect URI `https://pdf.ppiirlandia.com/callback`,
   post sign-out URI `https://pdf.ppiirlandia.com/`, token exchange off.
   Copy the **App ID**.
4. Put it on the service (only this setting changes; nothing else is
   replaced; Cloud Run starts a new revision with it, no re-run needed):

   ```sh
   gcloud run services update ppi-ie-pdf --project=$P --region=$R \
     --update-env-vars=PDF_APP_ID=APP_ID_FROM_4.3
   ```

   The App ID is public (it is in every sign-in link), not a secret.
   Later deploys keep it.

## 5. If the deploy stops

`pdf-deploy` stops and changes nothing if the service does not exist or has
an invalid `PDF_APP_ID` (not 8 to 64 lower-case letters and digits). Fix
that, then Actions > the failed run > **Re-run failed jobs** (or Actions >
pdf-deploy > **Run workflow** on `main`).

## 6. First check (still private)

```sh
gcloud run services proxy ppi-ie-pdf --project=$P --region=$R --port=8081
# in a second terminal:
curl -s http://localhost:8081/config.json    # endpoint, appId, resource, platformUrl
curl -si http://localhost:8081/api/access    # 401 (503 "not_ready" before step 4.4)
```

The service log must show
`{"severity":"NOTICE","event":"ready","port":8080,"signIn":true}`
(`"signIn":false` before step 4.4). If it shows `ppi-pdf: cannot start: ...`
instead, it names the setting that is wrong.

## 7. Make it public

```sh
gcloud run services add-iam-policy-binding ppi-ie-pdf --project=$P \
  --region=$R --member=allUsers --role=roles/run.invoker
```

Check step 2 again first: the request-log exclusion must be on. The tools
still need a sign-in with `app:pdf`.

## 8. The tile, then a try

1. The same release run deploys the platform (**`platform-deploy`**) with
   the "PDF Tool" tile. Until step 7 the tile opens Google's "403
   Forbidden" page, so do steps 4.3 to 7 soon after the run.
2. No privacy notice change: v1.8 section 9 already covers device-only
   apps (MEM-04, [data-map.md](data-map.md)).
3. Try it with **fake or IT test accounts only**, and with test files, not
   members' documents:
   - Any of the five roles: the tile opens the tools; merge two PDFs,
     split one, rotate a page, make a PDF from a phone photo, add page
     numbers and a watermark, compress a PDF with photos, sign a page.
   - An account waiting for verification: no tile; the app shows
     "Aplikasi ini belum tersedia untuk akun Anda."
   - A PDF with a password to open it: "PDF ini dilindungi kata sandi. ..."

## Taking it down

Remove `allUsers` (or delete the domain mapping). Nothing is stored on the
server side or in members' browsers.
