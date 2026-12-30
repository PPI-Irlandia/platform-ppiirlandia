# Setup (admin, one time)

What the admin session prepares for the IT panel, `ppi-ie-it`
(`it.ppiirlandia.com`, guardrail MEM-15). Agents have no cloud or database
access; every step here is done by a human. $0: Cloud Run with no minimum
instance, the existing Neon database, the existing Logto.

The service has **exactly one secret**, `ppi-ie-it-config` (Secret Manager is
then at 6 of 6; never add a 7th). The deploy workflow never creates the
service or the secret and never changes who may call the service.

Order: 1 to 3 any time; 4 needs 2 and 3; 5 needs 3; 6 to 9 after the merge.

Already done in the admin session (23 Dec 2026): the Cloud Run service
`ppi-ie-it` (europe-west1), the service accounts `ppi-ie-it` and
`ppi-ie-it-deploy`, the secret `ppi-ie-it-config` (no version yet: step 4
adds it), the domain `it.ppiirlandia.com` and its DNS record.

## 1. Cloud Run service and accounts

The service and both accounts exist. The commands below are what they need;
run the `add-iam-policy-binding` lines (safe to run again) if the bindings
are not there yet, and check the service:

```sh
P=PROJECT
R=europe-west1
RUN=ppi-ie-it@$P.iam.gserviceaccount.com
DEPLOY=ppi-ie-it-deploy@$P.iam.gserviceaccount.com

# Done: the runtime account ppi-ie-it (no project roles: it calls nothing in
# Google Cloud except reading its one secret, step 4), the keyless deploy
# account ppi-ie-it-deploy, and the service. The service must run as
# ppi-ie-it, stay private until step 9, and have at most 1 instance:
gcloud run services describe ppi-ie-it --project=$P --region=$R \
  --format='value(spec.template.spec.serviceAccountName)'   # ppi-ie-it@...
gcloud run services get-iam-policy ppi-ie-it --project=$P --region=$R   # no allUsers
# If not: gcloud run services update ppi-ie-it --project=$P --region=$R \
#   --service-account=$RUN --min-instances=0 --max-instances=1

# What the deploy account needs, and nothing more:
gcloud run services add-iam-policy-binding ppi-ie-it --project=$P --region=$R \
  --member="serviceAccount:$DEPLOY" --role=roles/run.developer
gcloud artifacts repositories add-iam-policy-binding ppi-ie-apps --project=$P \
  --location=$R --member="serviceAccount:$DEPLOY" --role=roles/artifactregistry.writer
gcloud artifacts repositories add-iam-policy-binding ppi-ie-dockerhub --project=$P \
  --location=$R --member="serviceAccount:$DEPLOY" --role=roles/artifactregistry.reader
gcloud iam service-accounts add-iam-policy-binding $RUN --project=$P \
  --member="serviceAccount:$DEPLOY" --role=roles/iam.serviceAccountUser
```

Let this repository's `production` environment use `ppi-ie-it-deploy`
through Workload Identity Federation, the same way it does for
`ppi-ie-platform-deploy`.

Domain: `it.ppiirlandia.com` is mapped to `ppi-ie-it` and its DNS record is
in place (done).

## 2. Neon: the change log and the panel's role

As `logto`, with `psql` (not the Neon SQL editor: roles made there get
`neon_superuser` powers), after `ppi-members.sql`
([SSO setup](../../sso/docs/setup.md) step 8a):

```sh
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/it-panel.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/lifecycle-role.sql
```

The first must end with its `Done:` line; the second runs again so the
lifecycle job may delete change-log rows older than 1 year. Both are safe to
run again; an existing role keeps its password.

Then reset the password in Neon (Roles > `ppi_it_panel` > Reset password)
and copy it straight into step 4, nowhere else.

## 3. Logto (console at `super-sso.ppiirlandia.com`)

1. **Multi-factor auth**: factors: only **Authenticator app (TOTP)**
   (backup codes, passkeys, email and SMS codes off). Policy: **do not ask
   users to set up MFA** (`NoPrompt`), so ordinary members are never asked.
   Without the TOTP factor, the panel's sign-in (it asks Logto for
   `acr_values=urn:logto:acr:mfa`) cannot finish for anyone. With it, an IT
   member without an authenticator is offered to set one up during that
   sign-in. Anyone who has set one up is asked for its code at every
   sign-in, on any PPI app.
2. **Applications** > **Create application** > **Machine-to-machine**, name
   `ppi-it-panel`, and give it the role **Logto Management API access** (the
   whole Management API: Logto 1.47 needs scope `all` to give a role; risk
   accepted by the IT lead. The panel's code allows only the calls listed in
   [`server/logto.js`](../server/logto.js)). Copy its App ID and App secret
   straight into step 4.

The rest of Logto comes from [`apps/sso/config/logto.yaml`](../../sso/config/logto.yaml)
(step 6): API resource "PPI IT panel", permission `app:it`, role `it` and the
Single page app "PPI IT".

## 4. The one secret

The secret `ppi-ie-it-config` exists and is empty. First check that it is
kept in Ireland only:

```sh
gcloud secrets describe ppi-ie-it-config --project=$P --format='yaml(replication)'
# want: userManaged, replicas: location europe-west1
```

If it shows `automatic`, Google may store it outside the EU: delete the
empty secret and create it again with
`gcloud secrets create ppi-ie-it-config --project=$P --replication-policy=user-managed --locations=$R`
(still one secret; nothing is lost while it has no version).

On your own computer, write the JSON into a file only you can read, add it
as the secret's first version, then delete the file:

```sh
umask 077
cat > it-panel.json   # paste, then Ctrl-D:
# {"logtoAppId":"APP_ID_FROM_3.2",
#  "logtoAppSecret":"APP_SECRET_FROM_3.2",
#  "databaseUrl":"postgresql://ppi_it_panel:PASSWORD_FROM_2@DIRECT_HOST/logto"}
gcloud secrets versions add ppi-ie-it-config --project=$P --data-file=it-panel.json
shred -u it-panel.json   # or rm on macOS

gcloud secrets add-iam-policy-binding ppi-ie-it-config --project=$P \
  --member="serviceAccount:$RUN" --role=roles/secretmanager.secretAccessor
```

Use the Neon **direct** host, as for Logto. The server always uses TLS with a
certificate check, accepts only the role `ppi_it_panel` and only the keys
below, and refuses to start otherwise (the error names the key, never the
value). Nobody else gets access to this secret; the deploy account does not
need it.

**Sign-up alert to Discord** ([signup-alert.md](signup-alert.md)): two more
keys, both or neither, added after `sso-config` has created the Logto
webhook. The full JSON, keys in this order:

```json
{"logtoAppId":"APP_ID_FROM_3.2",
 "logtoAppSecret":"APP_SECRET_FROM_3.2",
 "databaseUrl":"postgresql://ppi_it_panel:PASSWORD_FROM_2@DIRECT_HOST/logto",
 "discordWebhookUrl":"https://discord.com/api/webhooks/ID/TOKEN",
 "logtoHookSigningKey":"SIGNING_KEY_FROM_LOGTO"}
```

- `discordWebhookUrl`: Discord, the verifiers' channel > Edit Channel >
  Integrations > Webhooks > Copy Webhook URL. Only
  `https://discord.com/api/webhooks/<id>/<token>` is accepted.
- `logtoHookSigningKey`: Logto console > Webhooks > "IT panel sign-up
  alert" > Signing key.

Add it as a new version the same way (`umask 077`, file, `gcloud secrets
versions add`, `shred -u`), then re-run `it-deploy`. Without the two keys the
panel runs as before, without the alert.

**Email after the first approval** ([approval-email.md](approval-email.md)):
two more keys, both or neither, added **only after the version that knows
them is live** (an older version refuses to start with them):

```json
{"logtoAppId":"APP_ID_FROM_3.2",
 "logtoAppSecret":"APP_SECRET_FROM_3.2",
 "databaseUrl":"postgresql://ppi_it_panel:PASSWORD_FROM_2@DIRECT_HOST/logto",
 "discordWebhookUrl":"https://discord.com/api/webhooks/ID/TOKEN",
 "logtoHookSigningKey":"SIGNING_KEY_FROM_LOGTO",
 "smtpLogin":"BREVO_SMTP_LOGIN",
 "smtpKey":"BREVO_SMTP_KEY"}
```

- `smtpLogin`: Brevo > SMTP & API > SMTP, the login shown on that page.
- `smtpKey`: a new SMTP key on the same page, named `ppi-ie-it`, only for
  this panel.

Keep the values of the other keys. Then restart the panel (approval-email.md,
"Turning it on" step 4). Without the two keys the panel approves as always and
shows "Email gagal dikirim".

## 5. GitHub variables (repository, not secrets)

| Variable | Value |
| --- | --- |
| `IT_DEPLOY_SA` | `ppi-ie-it-deploy@PROJECT.iam.gserviceaccount.com` |
| `IT_APP_ID` | The App ID of "PPI IT" (step 6.2; public, not a secret) |

`GCP_PROJECT_ID` and `GCP_WIF_PROVIDER` are already set. The deploy stops
with a clear message if one is missing.

## 6. After the merge: Logto settings, then the deploy

1. Read the release run's **preview** (sso-config check), then approve the
   run in `production`. The check must show only
   the IT panel's lines: the API resource "PPI IT panel" (`it:panel`), the
   permission `app:it`, the role `it` and the application "PPI IT" (SPA).
2. Logto console > **Applications** > **PPI IT**: copy the **App ID** into
   `IT_APP_ID`. Check: redirect URI `https://it.ppiirlandia.com/callback`,
   post sign-out URI `https://it.ppiirlandia.com/`, token exchange off.
3. The IT lead gives the role `it` in the console (Users > account > Roles),
   only to IT accounts. The panel can never give or remove `it` or `board`.
4. The release run's **`it-deploy`** job (same approval) stops and changes
   nothing without the variables; set them, then re-run it (**Re-run failed
   jobs**, or Actions > it-deploy > **Run workflow** on `main`).

## 7. Request-log exclusion (GDPR-07)

Cloud Run request logs would keep every visitor's IP address, browser and
the sign-in callback URL. Exclude them **before the service is public**:

```sh
gcloud logging sinks update _Default --project=PROJECT \
  '--add-exclusion=name=ppi-ie-it-requests,description=IT panel request logs hold IPs and sign-in URLs (GDPR-07),filter=resource.type="cloud_run_revision" AND resource.labels.service_name="ppi-ie-it" AND log_id("run.googleapis.com/requests")'
```

Check it as for the platform: listed and not disabled in
`gcloud logging sinks describe _Default --project=PROJECT --format='yaml(exclusions)'`,
and no request log after a visit.

## 8. First check (still private)

```sh
gcloud run services proxy ppi-ie-it --project=PROJECT --region=europe-west1 --port=8081
# in a second terminal:
curl -s http://localhost:8081/config.json      # endpoint, appId, resource, scopes
curl -si http://localhost:8081/api/session     # 401 {"error":"sign_in_required"}
```

The service log must show one line `{"severity":"NOTICE","event":"ready",...}`.
If it shows an error instead, it names the setting that is wrong.

## 9. Make it public and try it

```sh
gcloud run services add-iam-policy-binding ppi-ie-it --project=PROJECT \
  --region=europe-west1 --member=allUsers --role=roles/run.invoker
```

Then, with **fake or IT test accounts only**:

- An IT account without an authenticator app: Logto asks it to set one up
  during the panel's sign-in (scan the QR code, enter a code). If it skips
  that, the panel shows "Verifikasi dua langkah diperlukan…" with the button
  "Masuk ulang", which starts Logto's set-up again.
- An account without the role `it`: "Akses ditolak", and no "Panel IT" tile
  on the dashboard.
- An IT account with an authenticator app: the lists open; a change shows
  up in "Catatan perubahan".

Privacy notice v1.4 (the IT change log) goes live with the panel: check its
date ([SSO README](../../sso/README.md#privacy-notice-versions)).

## Lost phone or new IT member

- Lost authenticator: the IT lead removes the account's authenticator in the
  Logto console (Users > account > Multi-factor). At the next panel sign-in
  the member sets up a new one.
- Someone leaves IT: the IT lead removes the role `it` in the console. Their
  panel access ends at once (the server checks the role on every request).
- Secret rotation: add a new version to `ppi-ie-it-config` (same JSON shape,
  step 4), then re-run `it-deploy` or deploy a new revision. The Discord
  webhook and the Logto signing key: [signup-alert.md](signup-alert.md). The
  Brevo key: [approval-email.md](approval-email.md).
