# Setup (admin, one time)

What the admin session prepares for Blast Mail, `ppi-ie-blast`
(`blast.ppiirlandia.com`). Agents have no cloud access; every step here is
done by a human. $0: Cloud Run with no minimum instance, the existing
Artifact Registry repositories, the existing Logto, the existing SSO
database (Neon) and the existing Brevo account (free plan, 300 emails a
day). **Fake or IT test accounts and test addresses only** until notice
v1.9 is live.

The deploy workflow (`.github/workflows/blast-deploy.yml`) never creates
the service or the secret and never changes who may call the service. It
adds or updates only the settings in [`deploy/env.yaml`](../deploy/env.yaml)
(`--update-env-vars`), so `BLAST_APP_ID` (step 6) stays on the service, and
it sets exactly one secret: `BLAST_CONFIG` from `ppi-ie-blast-config`.

Order: steps 1 to 3 are done (task #blastmail). Steps 4 and 5 come after
Reviewer's PASS and **before the merge** (the first deploy needs the
secret). Steps 6 to 10 come after the merge.

## 1. Cloud Run service and accounts (done)

```sh
P=ppi-ie-dev
R=europe-west1
RUN=ppi-ie-blast@$P.iam.gserviceaccount.com
DEPLOY=ppi-ie-blast-deploy@$P.iam.gserviceaccount.com

# The runtime account: no project roles (it reads only its own secret, step 5).
gcloud iam service-accounts create ppi-ie-blast --project=$P \
  --display-name="PPI Blast Mail (runtime)"
# The keyless deploy account. Its address is written in blast-deploy.yml
# (no GitHub variable), so the name must be exactly this.
gcloud iam service-accounts create ppi-ie-blast-deploy --project=$P \
  --display-name="PPI Blast Mail (deploy from GitHub)"

# The service, private, at most 1 instance (the database role allows 3
# connections; one instance uses 2), Google's sample image until the first
# deploy. No --allow-unauthenticated: it stays private until step 9.
gcloud run deploy ppi-ie-blast --project=$P --region=$R \
  --image=us-docker.pkg.dev/cloudrun/container/hello \
  --service-account=$RUN --no-allow-unauthenticated \
  --min-instances=0 --max-instances=1 --cpu-throttling

# What the deploy account needs, and nothing more:
gcloud run services add-iam-policy-binding ppi-ie-blast --project=$P --region=$R \
  --member="serviceAccount:$DEPLOY" --role=roles/run.developer
gcloud artifacts repositories add-iam-policy-binding ppi-ie-apps --project=$P \
  --location=$R --member="serviceAccount:$DEPLOY" --role=roles/artifactregistry.writer
gcloud artifacts repositories add-iam-policy-binding ppi-ie-dockerhub --project=$P \
  --location=$R --member="serviceAccount:$DEPLOY" --role=roles/artifactregistry.reader
gcloud iam service-accounts add-iam-policy-binding $RUN --project=$P \
  --member="serviceAccount:$DEPLOY" --role=roles/iam.serviceAccountUser
```

This repository's `production` environment uses `ppi-ie-blast-deploy`
through Workload Identity Federation, as for the other apps
(`roles/iam.workloadIdentityUser` on the account for the repository's
principal set). No GitHub variable: the workflow uses the existing
`GCP_PROJECT_ID` and `GCP_WIF_PROVIDER`.

## 2. Request-log exclusion (done, GDPR-07)

Cloud Run's request log would keep every sender's IP address, browser and
the pages they opened, which the privacy notice says we do not record. It
must be excluded **before the service is public**:

```sh
gcloud logging sinks update _Default --project=$P \
  '--add-exclusion=name=ppi-ie-blast-requests,description=Blast request logs hold sender IPs and pages (GDPR-07),filter=resource.type="cloud_run_revision" AND resource.labels.service_name="ppi-ie-blast" AND log_id("run.googleapis.com/requests")'
```

Check: listed and not disabled in
`gcloud logging sinks describe _Default --project=$P --format='yaml(exclusions)'`.

## 3. Domain (done)

`blast.ppiirlandia.com` mapped to `ppi-ie-blast`, with the DNS record it
asks for (normally `blast  CNAME  ghs.googlehosted.com.`).

## 4. Database: tables and role (after PASS, before the merge)

The same steps as [SSO setup, section 8g](../../sso/docs/setup.md#8g-blast-mail-notice-v19).
From the PR branch (`feat/blast`), as `logto` with `psql`, **not** the Neon
SQL editor (roles made there get `neon_superuser` powers), in this order
(the backup and the daily clean-up get their rights on the new tables only
when their files run after it):

```sh
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/blast.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/backup-role.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/purge-role.sql   # addresses and drafts after 30 days, blasts after 1 year
```

Each must end without an error (`ON_ERROR_STOP` stops at the first one; the
files' own checks stop them if a role has more rights than it should).
`blast.sql` ends with "Done: the blast tables are ready; ...". If it prints
"Now run ... again", run the named file again. All three are safe to run
again; an existing role keeps its password. The IT panel does not read the
blast tables, so `it-panel.sql` is not needed.

**Update for names and the member list (notice v1.13):** run `blast.sql`, then
`purge-role.sql` again, from the reviewed commit, before the merge
([SSO setup, section 8g](../../sso/docs/setup.md#8g-blast-mail-notice-v19)).
Nothing else in this file changes.

Then reset the password in Neon (Roles > `ppi_blast` > Reset password) and
copy it straight into step 5, nowhere else. The role made by `blast.sql`
has a random password nobody knows until then.

## 5. The one secret (after PASS, before the merge)

Secret Manager is at 5 of 6; this makes it **6 of 6**, the last free one.
Never add a 7th without asking (guardrail MEM-15).

You need:

- the `ppi_blast` password from step 4;
- a **new Brevo SMTP key** only for Blast Mail: Brevo > SMTP & API > SMTP
  > Generate a new SMTP key, named `ppi-ie-blast`. The SMTP login is shown
  on the same page. Do not reuse Logto's key, so either can be revoked
  alone;
- a new random **stop-list key** (`stopKey`), made on your computer and
  shown only in your terminal:

  ```sh
  openssl rand -base64 32
  ```

  Keep it only in the secret. If it is ever lost or changed, the stop list
  no longer matches anyone, so the people on it would get emails again:
  never replace it without moving the list (plan that in a task).

Create the secret in Ireland only, then add the JSON as its first version
from a file only you can read, then delete the file:

```sh
gcloud secrets create ppi-ie-blast-config --project=$P \
  --replication-policy=user-managed --locations=$R

umask 077
cat > blast.json   # paste, then Ctrl-D (one line):
# {"dbUrl":"postgresql://ppi_blast:PASSWORD_FROM_4@DIRECT_HOST/logto?sslmode=require","smtpLogin":"SMTP_LOGIN","smtpKey":"SMTP_KEY","stopKey":"STOP_KEY"}
gcloud secrets versions add ppi-ie-blast-config --project=$P --data-file=blast.json
shred -u blast.json   # or rm on macOS

gcloud secrets add-iam-policy-binding ppi-ie-blast-config --project=$P \
  --member="serviceAccount:$RUN" --role=roles/secretmanager.secretAccessor
```

- `PASSWORD_FROM_4`, `DIRECT_HOST`, `SMTP_LOGIN`, `SMTP_KEY` and `STOP_KEY`
  are placeholders. The real values go only into the secret, never into
  the repo, a chat or a log.
- Exactly these four keys. Use the Neon **direct** host, as for Logto and
  the other apps. Only `sslmode`, `sslrootcert` and `channel_binding` may
  follow `?`. `stopKey` must be 32 to 64 random bytes in base64.
- The server always uses TLS with a certificate check for the database and
  for Brevo (`smtp-relay.brevo.com:587`, STARTTLS required; fixed in the
  code), accepts only the role `ppi_blast`, and refuses to start otherwise
  (the error names the key, never the value).
- Nobody else gets access to this secret; the deploy account does not need
  it.

## 6. After the merge: Logto, then `BLAST_APP_ID`

One `production` approval in the release run starts everything below in
order ([docs/release.md](../../../docs/release.md)).

1. Read the release run's **preview** (sso-config check) before approving.
   It must show only: the permission `app:blast` on "PPI Platform apps",
   `app:blast` added to the roles `board` and `it` (their other permissions
   stay), and the application "PPI Blast" (SPA).
2. After **`sso-config apply`**: Logto console > **Applications** >
   **PPI Blast**: check redirect URI `https://blast.ppiirlandia.com/callback`,
   post sign-out URI `https://blast.ppiirlandia.com/`, token exchange off.
   Copy the **App ID**.
3. Put it on the service (only this setting changes; nothing else is
   replaced; Cloud Run starts a new revision with it, no re-run needed):

   ```sh
   gcloud run services update ppi-ie-blast --project=$P --region=$R \
     --update-env-vars=BLAST_APP_ID=APP_ID_FROM_6.2
   ```

   The App ID is public (it is in every sign-in link), not a secret.

## 7. The deploy

The release run's **`blast-deploy`** job (or Actions > blast-deploy > **Run
workflow** on `main`). It may run before step 6.3: then it warns "no
BLAST_APP_ID yet: the page loads, sign-in waits" and deploys anyway; the
page says "Blast Mail belum siap. Coba lagi nanti." until step 6.3. It
stops and changes nothing if the service does not exist or has an invalid
`BLAST_APP_ID`: fix that, then Actions > the failed run > **Re-run failed
jobs**.

This pull request changes the release files themselves, so the same release
run also proposes every other app (one approval for all; they redeploy
their unchanged code). The platform (**`platform-deploy`**) adds the tile
and the SSO (**`sso-deploy`**) publishes notice v1.9 (step 10).

## 8. First check (still private)

```sh
gcloud run services proxy ppi-ie-blast --project=$P --region=$R --port=8081
# in a second terminal:
curl -s http://localhost:8081/config.json          # endpoint, appId, resource, platformUrl
curl -si http://localhost:8081/api/me              # 401
curl -sI http://localhost:8081/email/ppi-logo.png  # 200, image/png
```

The service log must show
`{"severity":"NOTICE","event":"ready","port":8080,"signIn":true}`
(`"signIn":false` before step 6.3). If it shows
`ppi-blast: cannot start: ...` instead, it names the setting that is wrong.
A `server_error` with `"sqlstate":"28P01"` means the database password in
the secret is wrong; `42501` or `42883` means step 4 did not run
completely. If "Kirim email tes ke saya" says "Server email Brevo sedang
tidak bisa dihubungi" and the log shows `"event":"test_email"` with
`"status":"release"`, the app could not connect or log in to Brevo: check
the SMTP login and key in the secret (the log never shows them).

## 9. Make it public

The page is a browser app: the sign-in, the page itself and the logo in
the emails (`/email/ppi-logo.png`, loaded by every recipient's mail app)
must open without a Google sign-in, so the service is public. Every
`/api` call still needs the access token of a `board` or `it` account with
`app:blast`; nobody else can read or send anything.

```sh
gcloud run services add-iam-policy-binding ppi-ie-blast --project=$P \
  --region=$R --member=allUsers --role=roles/run.invoker
```

Check step 2 again first: the request-log exclusion must be on.

## 10. Notice v1.9, the tile, then a try

1. The release run deploys the SSO (**`sso-deploy`**), which publishes
   privacy notice v1.9 at `https://sso.ppiirlandia.com/ppi/privacy`.
2. Then **`platform-deploy`** adds the "Blast Mail" tile (board and IT
   only) and the "(versi 1.9)" acknowledgement, so members confirm the new
   notice once.
3. Try it with **IT test accounts and your own or test addresses only**:
   - A `board` or `it` account: the tile opens Blast Mail. Write a short
     email with "Template PPI", check "Pratinjau" (light, dark, phone
     width, plain text), press "Kirim email tes ke saya" and check the
     email in your inbox (logo, footer, reply-to).
   - Paste 2 or 3 of your own addresses, save, confirm by typing the
     count; watch the progress reach 100%. Each address gets its own
     email, without the others in To or CC.
   - Add one of those addresses to "Daftar berhenti"; a new draft with it
     shows "1 alamat ada di daftar berhenti dan tidak akan dikirimi."
     Remove it again.
   - A `student` account: no tile; the page shows "Aplikasi ini belum
     tersedia untuk akun Anda."
   - Brevo > Transactional > Logs shows the emails; the quota line in the
     app shows the emails used today.
   - Delete the test drafts afterwards. Sent test blasts stay in "Riwayat"
     (addresses deleted after 30 days, the rest after 1 year).

## Taking it down

Remove `allUsers` from the service: the page stops at once and nothing can
be sent. To stop sending only, revoke the SMTP key `ppi-ie-blast` in Brevo
(the app then answers "Server email Brevo sedang tidak bisa dihubungi").
The blasts stay in the database until the daily clean-up deletes them.
