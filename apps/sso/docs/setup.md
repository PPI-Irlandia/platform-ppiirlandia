# SSO setup

How to take the SSO from "merged" to "in use", safely. Read it all once
before you start, then do the steps in order. Commands use `PROJECT` for the
Google Cloud project ID and `PROJECT_NUMBER` for its number.

The rules that matter most:

- **`ppi-ie-sso-admin` (the admin console) is never public.** Only IAP
  (Google sign-in plus an allow list) may let people in.
- **Member self-registration is turned off before `ppi-ie-sso` is public**
  (step 4). Logto's default is "anyone can create an account".
- **Request logs are excluded before `ppi-ie-sso` is public** (step 5).
- **No real member data until the blockers are cleared** ([README](../README.md#blockers-before-any-real-member-data)).

## 1. What the admin prepares (once)

These are managed by the PPI Irlandia admin, not by this repo. The deploy
never creates or deletes them.

| Resource | Name | Notes |
| --- | --- | --- |
| Cloud Run service | `ppi-ie-sso` (europe-west1) | Member sign-in. Private placeholder until step 6. |
| Cloud Run service | `ppi-ie-sso-admin` (europe-west1) | Admin console. **Never** an `allUsers` or `allAuthenticatedUsers` invoker. The deploy refuses to run if it has one. |
| Runtime service account | `ppi-ie-sso` | Secret Manager accessor on `ppi-ie-sso-db-url` only. Nothing else. |
| Deploy service account | `ppi-ie-sso-deploy` | Keyless (Workload Identity Federation, like 2FAuth). See below. |
| Neon | project `ppi-ie-sso`, PostgreSQL 17, Frankfurt | Database `logto`, owned by role `logto`. Use the **direct** host (not `-pooler`). |
| Secret Manager | `ppi-ie-sso-db-url`, version 1 | See below. |
| Log exclusion | `ppi-ie-sso-requests` | Step 5. |

### The database secret (`ppi-ie-sso-db-url`)

```
postgresql://logto:PASSWORD@HOST/logto?sslmode=require
```

**Use `sslmode=require`, not `verify-full`.** Logto's database library only
knows `disable`, `no-verify` and `require`. With `require` it uses TLS and
checks Neon's certificate and host name against the public certificate
authorities (the full check). Any other value, including `verify-full`, turns
TLS **off**, and Neon refuses the connection.

(For `psql` on your own computer it is the other way round: use
`sslmode=verify-full&sslrootcert=system`, because there `require` does not
check the certificate.)

The deploy uses the exact version in [`deploy/secrets.txt`](../deploy/secrets.txt).
A new version is only used after a pull request changes that file.

### The deploy service account (`ppi-ie-sso-deploy`)

- Cloud Run Developer (`roles/run.developer`) on the two services only.
- Service Account User (`roles/iam.serviceAccountUser`) on the runtime
  account `ppi-ie-sso` only.
- Workload Identity User for this repository's GitHub identity (same pool and
  provider as 2FAuth).
- **Nothing that can change IAM policies or IAP.** The workflow never passes
  `--allow-unauthenticated` or `--iap`/`--no-iap`, and gcloud leaves both as
  they are when those flags are missing.

### GitHub settings

In the `production` environment (it already has required reviewers), add the
variable `SSO_DEPLOY_SA` = `ppi-ie-sso-deploy@PROJECT.iam.gserviceaccount.com`.
`GCP_PROJECT_ID` and `GCP_WIF_PROVIDER` are reused from 2FAuth.

Step 8 adds a second environment, `sso-purge`.

## 2. First deploy (both services private)

A human merges the pull request, then approves the `release` run; its
`sso-deploy` job waits for `production` ([docs/release.md](../../../docs/release.md)).
The workflow:

1. checks that both services exist and that the admin service is not public,
2. deploys `ppi-ie-sso`. On its first start it creates Logto's tables
   (about a minute) and applies Logto's database upgrades,
3. deploys `ppi-ie-sso-admin`.

The summary says whether IAP is on for the admin service. Before step 3 it is
not, and the warning is expected: the service is private, so nobody can open
it yet.

Check the logs of `ppi-ie-sso` show `ppi-run: core ready on port 8080`, and
that the first start shows `base role password: [hidden]` (the real value is
never logged).

## 3. Admin console address and IAP

The admin console must be reached at exactly the address in `ADMIN_ENDPOINT`
([`deploy/env.yaml`](../deploy/env.yaml)). Logto only shows the console for
that host name, and `run.js` refuses every other host on the admin service.

We have not confirmed whether Cloud Run's own IAP works through a custom
domain mapping (domain mappings are a Preview feature). Try option A first.
If its check fails, use option B.

### Turn on IAP (both options)

If this project has never used IAP and has no organisation, Google asks you
to turn it on once in the Cloud console (Cloud Run > `ppi-ie-sso-admin` >
Security > Identity-Aware Proxy), because the OAuth client cannot be made
from the command line. Otherwise:

```sh
gcloud run services update ppi-ie-sso-admin --region=europe-west1 --project=PROJECT --iap

gcloud run services add-iam-policy-binding ppi-ie-sso-admin --region=europe-west1 --project=PROJECT \
  --member=serviceAccount:service-PROJECT_NUMBER@gcp-sa-iap.iam.gserviceaccount.com \
  --role=roles/run.invoker
```

Then allow each admin (their Google account), one command per person:

```sh
gcloud iap web add-iam-policy-binding --resource-type=cloud-run --service=ppi-ie-sso-admin \
  --region=europe-west1 --project=PROJECT \
  --member=user:ADMIN_GOOGLE_EMAIL --role=roles/iap.httpsResourceAccessor
```

`gcloud run services describe ppi-ie-sso-admin --region=europe-west1 --project=PROJECT`
must show `Iap Enabled: true`. Later deploys keep IAP as it is.

### Option A: `https://super-sso.ppiirlandia.com` (current setting)

1. Map the domain to the admin service, if not done yet (Cloud Run > Manage
   custom domains, or `gcloud beta run domain-mappings create
   --service=ppi-ie-sso-admin --domain=super-sso.ppiirlandia.com
   --region=europe-west1 --project=PROJECT`), add the DNS record it shows,
   and wait for the certificate.
2. **Check that IAP really protects it.** In a private browser window, open
   `https://super-sso.ppiirlandia.com/console`. You must get a Google sign-in
   page first. And from a terminal (no Google sign-in):

   ```sh
   curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' https://super-sso.ppiirlandia.com/console
   ```

   This must **not** be `200` or a redirect to `/console/welcome`. A redirect
   to `accounts.google.com`, or `401`/`403`, is correct.
3. After signing in with an allowed Google account you see Logto's welcome
   page. With a Google account that is not allowed, you get an IAP error.

If step 2 or 3 does not behave like that, remove the domain mapping and use
option B. Do not create the first admin on an address IAP does not protect.

### Option B: the admin service's `run.app` address

1. Remove the `super-sso.ppiirlandia.com` mapping, if any.
2. Find the address:

   ```sh
   gcloud run services describe ppi-ie-sso-admin --region=europe-west1 --project=PROJECT --format='value(status.url)'
   ```

3. Open a pull request that sets `ADMIN_ENDPOINT` in
   [`deploy/env.yaml`](../deploy/env.yaml) to exactly that address (the
   other `run.app` address form will be refused with "Misdirected request").
   Both services must have the same value, and the file is shared, so one
   change covers both. Merge and approve the release run.
4. Do the checks of option A step 2 and 3 on the `run.app` address.

If the console was already used with the old address, sign out first. The
admin's Logto session belongs to the old address.

## 4. Turn member self-registration off and link the privacy page

Needs `psql` 16 or newer and the `logto` connection string. Keep the string
out of your shell history:

```sh
read -rs DB_URL && export DB_URL   # paste: postgresql://logto:...@HOST/logto?sslmode=verify-full&sslrootcert=system
psql "$DB_URL" -v ON_ERROR_STOP=1 \
  -v privacy_url=https://sso.ppiirlandia.com/ppi/privacy -f apps/sso/sql/setup.sql
```

It must end with `Done: member self-registration is off and the privacy page
is linked.` Logto's sign-in page will no longer show "Create account", and
links to the privacy page. Only admins create member accounts.

Sign-up opens later, only through a reviewed change: `config/logto.yaml`
sets `signInMode: SignInAndRegister` (self sign-up with an email code, no
role until IT verifies, MEM-14), and the `sso-config` workflow applies it.
Re-running `setup.sql` closes sign-up again until the next `sso-config` run.
Don't open it in the console.

## 5. Exclude the request logs (required before step 6)

Cloud Run's request logs record the visitor's IP address and the full URL of
every request. Sign-in URLs can hold email addresses (`login_hint`) and
one-time values. `run.js` already keeps Logto's own request lines and email
addresses out of the app logs. Exclude Cloud Run's request logs for both
services:

```sh
gcloud logging sinks update _Default --project=PROJECT \
  '--add-exclusion=name=ppi-ie-sso-requests,description=SSO request logs hold IPs and sign-in URLs (GDPR-07),filter=resource.type="cloud_run_revision" AND (resource.labels.service_name="ppi-ie-sso" OR resource.labels.service_name="ppi-ie-sso-admin") AND log_id("run.googleapis.com/requests")'
```

Check it, as for 2FAuth:

1. `gcloud logging sinks describe _Default --project=PROJECT --format='yaml(exclusions)'`
   lists it, not disabled.
2. `gcloud logging sinks list --project=PROJECT`: no other sink copies these
   logs elsewhere.
3. Open the admin console once (through IAP), wait two minutes, and check no
   new request log arrived (the output must be empty):

   ```sh
   gcloud logging read --project=PROJECT --freshness=10m --limit=1 \
     'resource.type="cloud_run_revision" AND (resource.labels.service_name="ppi-ie-sso" OR resource.labels.service_name="ppi-ie-sso-admin") AND log_id("run.googleapis.com/requests")'
   ```

Never remove or disable it while the services run.

## 6. Make the member sign-in public

The admin console's pages call Logto's management API at `ENDPOINT` from the
admin's browser, so `ppi-ie-sso` must be reachable before the first admin can
use the console.

```sh
gcloud run services add-iam-policy-binding ppi-ie-sso --region=europe-west1 --project=PROJECT \
  --member=allUsers --role=roles/run.invoker
```

Map `sso.ppiirlandia.com` to `ppi-ie-sso` if not done yet, and wait for the
certificate. Then check:

```sh
# issuer must be https://sso.ppiirlandia.com/oidc
curl -s https://sso.ppiirlandia.com/oidc/.well-known/openid-configuration | grep -o '"issuer":"[^"]*"'
# a forged header must NOT change it (run.js removes the header)
curl -s -H 'X-Forwarded-Host: super-sso.ppiirlandia.com' \
  https://sso.ppiirlandia.com/oidc/.well-known/openid-configuration | grep -o '"issuer":"[^"]*"'
# member registration is off: must print "SignIn"
curl -s https://sso.ppiirlandia.com/api/.well-known/sign-in-exp | grep -o '"signInMode":"[^"]*"'
# privacy page loads
curl -s -o /dev/null -w '%{http_code}\n' https://sso.ppiirlandia.com/ppi/privacy
```

If the forged header shows the admin issuer, make `ppi-ie-sso` private again
at once (`remove-iam-policy-binding`, same arguments) and tell the IT team.

## 7. First admin (IAP + Google 2-Step Verification)

Follow [first-admin.md](first-admin.md). Do it right after step 6: until the
first admin exists, anyone that IAP lets in could register as the admin.
Every Google account on the IAP allow list must have 2-Step Verification on:
that is the console's second factor (no Logto MFA).

## 8. Daily clean-up job

Logto never deletes its activity logs, used email codes or expired sessions.
The `sso-log-purge` workflow does, daily, as a role that can do nothing else.
Webhook call logs (key `TriggerHook.*`, they carry the whole account) go at
every run; other activity logs after 30 days. After a change to
`purge-role.sql`, run step 1 again: it updates the function and keeps the
password.

1. Create the role and function (as `logto`, with `psql`, **not** in the Neon
   SQL editor, which keeps query history):

   ```sh
   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/purge-role.sql
   ```

   It must end with `Done: logto_purge can run ppi.purge_expired() and nothing else.`
   The role gets a random throwaway password nobody knows.
2. Reset its password in Neon (Console: Roles > `logto_purge` > Reset
   password, or `neon roles reset-password logto_purge`). This changes only
   the password, not the role's rights. Copy the new password straight into
   step 3, nowhere else.
3. In GitHub, create the environment `sso-purge`: deployment branches
   **`main` only**, no required reviewers (the job must run unattended). Add
   the environment secret `SSO_PURGE_DB_URL`:

   ```
   postgresql://logto_purge:PASSWORD@HOST/logto?sslmode=verify-full&sslrootcert=system
   ```

   (direct host, as for Logto). The job refuses any other role or `sslmode`.
4. Run the workflow once by hand (Actions > sso-log-purge > Run workflow). The
   summary shows how many rows it deleted.

Until the secret exists, the daily run only prints a warning.

### 8a. Member tables (before the first import)

The tables IT keeps about members (schema `ppi`, [member-data.md](member-data.md)
section 3) and their one limited role. Holds no member data by itself.

1. As `logto`, with `psql` (not the Neon SQL editor):

   ```sh
   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/ppi-members.sql
   ```

   It must end with `Done: ppi tables ready; ppi_member_data can use them and nothing else.`
   Safe to run again (also after a change to the file); an existing role keeps
   its password.
2. Nothing else now. The password of `ppi_member_data` is reset only when
   the KPU import needs it ([tools/import/README.md](../tools/import/README.md),
   on the IT lead's computer). The lifecycle job has its own role (step 8b).

### 8b. Lifecycle job (after 8a)

The daily `sso-lifecycle` workflow ([tools/lifecycle/README.md](../tools/lifecycle/README.md),
[member-data.md](member-data.md) section 5). It starts in **dry run**: counts
only, nothing changed.

1. As `logto`, with `psql` (not the Neon SQL editor), after `ppi-members.sql`:

   ```sh
   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/lifecycle-role.sql
   ```

   It must end with `Done: ppi_lifecycle can use the ppi member tables as the lifecycle job needs, and nothing else.`
   Safe to run again; an existing role keeps its password.
2. Reset its password in Neon (Roles > `ppi_lifecycle` > Reset password).
   Copy it straight into step 4, nowhere else.
3. In the Logto admin console: Applications > Create > **Machine-to-machine**,
   name `ppi-lifecycle-ci`, and give it the role **Logto Management API
   access**. Copy its App ID and App secret straight into step 4.
4. In GitHub, create the environment `sso-lifecycle`: deployment branches
   **`main` only**, no required reviewers (the job runs unattended). Add:
   - secret `SSO_LIFECYCLE_APP_ID`: the App ID from step 3;
   - secret `SSO_LIFECYCLE_APP_SECRET`: the App secret from step 3;
   - secret `SSO_LIFECYCLE_DB_URL` (direct host, as for Logto):

     ```
     postgresql://ppi_lifecycle:PASSWORD@HOST/logto?sslmode=verify-full&sslrootcert=system
     ```

   - variable `SSO_LIFECYCLE_MODE` = `dry-run`.
5. Run the workflow once by hand (Actions > sso-lifecycle > Run workflow,
   `confirm_deletions` empty), between 12:00 and 22:00 Dublin time. The
   summary shows the counts.
6. After at least 2 weeks of daily dry runs whose counts IT checked, IT sets
   `SSO_LIFECYCLE_MODE` to `apply`. Back to `dry-run` at any time stops all
   changes from the next run.

Until the secrets exist, the daily run only prints a warning.

### 8c. Backup job (after 8a)

The daily encrypted backup, `sso-backup` ([backup-restore.md](backup-restore.md)).
The bucket, its service account, the Workload Identity provider and the
variable `SSO_BACKUP_AGE_RECIPIENT` (the IT lead's age public key) are made
by the admin session.

1. As `logto`, with `psql` (not the Neon SQL editor), after `ppi-members.sql`:

   ```sh
   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/backup-role.sql
   ```

   It must end with `Done: ppi_sso_backup can read every table (both Logto tenants and the ppi schema) and change nothing.`
   Safe to run again; an existing role keeps its password.
2. Reset its password in Neon (Roles > `ppi_sso_backup` > Reset password).
   Copy it straight into step 3, nowhere else.
3. In GitHub, environment `sso-backup` (deployment branches **`main` only**,
   no required reviewers), secret `SSO_BACKUP_DB_URL` (direct host, as for
   Logto):

   ```
   postgresql://ppi_sso_backup:PASSWORD@HOST/logto?sslmode=verify-full&sslrootcert=system
   ```

   The job refuses any other role or `sslmode`.
4. Run the workflow once by hand (Actions > sso-backup > Run workflow),
   between 12:00 and 22:00 Dublin time. The summary shows the file name and
   size.
5. The IT lead does the first restore test ([backup-restore.md](backup-restore.md#restore-test-it-lead)).

Until the secret and the variable exist, the daily run only prints a warning.

### 8d. IT panel (after 8b)

The change log and the IT panel's own role, then the panel's service:
[apps/it/docs/setup.md](../../it/docs/setup.md). In short, as `logto` with
`psql`:

```sh
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/it-panel.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/lifecycle-role.sql   # again: deletes old log rows
```

Then reset the password of `ppi_it_panel` in Neon and copy it only into the
secret `ppi-ie-it-config`.

### 8e. Link shortener (notice v1.7)

The short links and their role, then the shortener's service:
[apps/shortlink/docs/setup.md](../../shortlink/docs/setup.md). As `logto`
with `psql`, in this order (the IT panel and the backup get their rights on
the new table only when their files run after it):

```sh
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/shortlink.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/it-panel.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/backup-role.sql
```

Then reset the password of `ppi_shortlink` in Neon and copy it only into the
secret `ppi-ie-shortlink-config`.

### 8f. Link pages (notice v1.8)

The link pages' tables and their role, then the service `ppi-ie-tree`:
[apps/tree/docs/setup.md](../../tree/docs/setup.md). Run after the
Reviewer's PASS and before the merge. As `logto` with `psql`, NOT in the
Neon console, in this order (the IT panel, the backup and the daily
clean-up get their rights on the new tables only when their files run
after it):

```sh
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/tree.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/it-panel.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/backup-role.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/purge-role.sql   # deletes old handles after 90 days
```

`tree.sql` gives `ppi_tree` a random throwaway password made inside the
database. Then:

1. In the Neon console, **Roles > `ppi_tree` > Reset password**. Copy the
   new password straight into the next step; do not paste it anywhere else.
2. Create the Secret Manager secret `ppi-ie-tree-config` with one JSON
   value, readable (Secret Manager accessor) only by the service account
   `ppi-ie-tree`:

   ```json
   {"dbUrl": "postgresql://ppi_tree:PASSWORD@HOST/logto?sslmode=require"}
   ```

   `PASSWORD` and `HOST` are placeholders: the real string goes only into
   the secret, never into the repo, a chat or a log. Secret Manager is then
   at 5 of 6; never add a 7th.

### 8g. Blast Mail (notice v1.9)

Blast Mail's tables and their role, then the service `ppi-ie-blast`:
[apps/blast/docs/setup.md](../../blast/docs/setup.md). Run after the
Reviewer's PASS and before the merge. As `logto` with `psql`, NOT in the
Neon console, in this order (the backup and the daily clean-up get their
rights on the new tables only when their files run after it; the IT panel
does not read them):

```sh
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/blast.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/backup-role.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/purge-role.sql   # addresses and drafts after 30 days, blasts after 1 year
```

`blast.sql` gives `ppi_blast` a random throwaway password made inside the
database. Then:

1. In the Neon console, **Roles > `ppi_blast` > Reset password**. Copy the
   new password straight into the next step; do not paste it anywhere else.
2. Create the Secret Manager secret `ppi-ie-blast-config` with one JSON
   value, readable (Secret Manager accessor) only by the service account
   `ppi-ie-blast`:

   ```json
   {"dbUrl": "postgresql://ppi_blast:PASSWORD@HOST/logto?sslmode=require",
    "smtpLogin": "SMTP_LOGIN", "smtpKey": "SMTP_KEY", "stopKey": "STOP_KEY"}
   ```

   All values are placeholders: a new Brevo SMTP key only for Blast Mail
   and a stop-list key from `openssl rand -base64 32`
   ([apps/blast/docs/setup.md](../../blast/docs/setup.md) step 5). The
   real values go only into the secret, never into the repo, a chat or a
   log. Secret Manager is then at 6 of 6, the last free one; never add a
   7th.

**Names and the member list (notice v1.13).** No new role, secret or service:
two of the files again, because `blast.recipients` gets the names,
`blast.member_list_opens` is new, and the daily clean-up deletes that log after
1 year. Run after the Reviewer's PASS and before the merge, from the reviewed
commit, as `logto` with `psql`, NOT in the Neon console, in this order. The
live code works with the old and the new tables; the backup already gets its
rights on the new table (`backup-role.sql` is not needed again):

```sh
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/blast.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/purge-role.sql
```

### 8h. Tulis Artikel (notice v1.10)

Tulis Artikel's tables and their role, then the service `ppi-ie-artikel`:
[apps/artikel/docs/setup.md](../../artikel/docs/setup.md). Run after the
Reviewer's PASS and before the merge. As `logto` with `psql`, NOT in the
Neon console, in this order (the backup and the daily clean-up get their
rights on the new tables only when their files run after it; the IT panel
does not read them):

```sh
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/artikel.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/backup-role.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/purge-role.sql   # drafts after 12 months, rejected and old versions after 90 days, unused photos after 7 days
```

`artikel.sql` makes the schema `artikel` and gives the role `ppi_artikel` a
random throwaway password made inside the database (run again, it keeps an
existing role's password). Then:

1. In the Neon console, **Roles > `ppi_artikel` > Reset password**. Copy the
   new password straight into the next step; do not paste it anywhere else.
2. Create the Secret Manager secret `ppi-ie-artikel-config` with one JSON
   value, readable (Secret Manager accessor) only by the service account
   `ppi-ie-artikel`:

   ```json
   {"dbUrl": "postgresql://ppi_artikel:PASSWORD@HOST/logto?sslmode=require",
    "discordUrl": "https://discord.com/api/webhooks/ID/TOKEN"}
   ```

   All values are placeholders: `discordUrl` is a webhook of the board's
   private Discord channel, made only for Tulis Artikel (it gets one fixed
   line per article sent for review, never a name or title). The real
   values go only into the secret, never into the repo, a chat or a log.
   This is the 7th secret, one past Secret Manager's free six: its small
   monthly cost was approved by the IT lead with the plan (26 Dec 2026,
   task #artikel, guardrail MEM-15). Add no further secret without asking.

The photos go into the bucket `ppi-ie-artikel-images` (europe-west1, public
access prevention enforced, uniform bucket-level access, soft delete 7 days,
versioning off), not into Neon; only the service account `ppi-ie-artikel`
has rights on it, and the SSO backup does not copy it
([backup-restore.md](backup-restore.md)). The bucket and the service are
set up in [apps/artikel/docs/setup.md](../../artikel/docs/setup.md). After
the merge, the release run's `sso-config apply` job creates the API resource "PPI
Artikel review" and the app "PPI Artikel"; the admin then puts the app's ID
into the Cloud Run setting `ARTIKEL_APP_ID` of `ppi-ie-artikel`.

### 8i. Jastip Market (notice v1.11)

Jastip Market's tables and their role, then the service `ppi-ie-jastip`:
[apps/jastip/docs/setup.md](../../jastip/docs/setup.md). Run after the
Reviewer's PASS and before the merge. As `logto` with `psql`, NOT in the
Neon console, in this order (the backup and the daily clean-up get their
rights on the new tables only when their files run after it; the IT panel
does not read them):

```sh
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/jastip.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/backup-role.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/purge-role.sql   # unsent drafts after the receive date, contacts after 30 days, details after 6 months
```

`jastip.sql` makes the schema `jastip` and gives the role `ppi_jastip` a
random throwaway password made inside the database (run again, it keeps an
existing role's password). Then:

1. In the Neon console, **Roles > `ppi_jastip` > Reset password**. Copy the
   new password straight into the next step; do not paste it anywhere else.
2. Create the Secret Manager secret `ppi-ie-jastip-config` with one JSON
   value, readable (Secret Manager accessor) only by the service account
   `ppi-ie-jastip`:

   ```json
   {"dbUrl": "postgresql://ppi_jastip:PASSWORD@HOST/logto?sslmode=require",
    "discordUrl": "https://discord.com/api/webhooks/ID/TOKEN"}
   ```

   All values are placeholders: `discordUrl` is a webhook of the board's
   private Discord channel, made only for Jastip Market (it gets one fixed
   line per post sent for review or reported, never a name, route or
   contact). The real values go only into the secret, never into the repo,
   a chat or a log. This is the 8th secret: its small monthly cost was
   approved by the IT lead with the plan (27 Dec 2026, task #jastip,
   guardrail MEM-15). Add no further secret without asking.

Jastip Market has no bucket. After the merge, the release run's
`sso-config apply` job creates the API resource "PPI Jastip review" and the
app "PPI Jastip"; the admin then puts the app's ID into the Cloud Run
setting `JASTIP_APP_ID` of `ppi-ie-jastip`.

### 8j. Alumni sign-up (notice v1.12)

No new role, secret or service: three files again, because `ppi.member_emails`
gets the kind `personal`, the change log gets `sistem`, and the lifecycle job
may write its own rows there (MEM-02, MEM-16). Run after the Reviewer's PASS
and before the merge, from the reviewed commit. The live code works with the
old and the new tables.

1. In GitHub, set the variable `SSO_LIFECYCLE_MODE` of the environment
   `sso-lifecycle` to `dry-run`, so that the first run only counts.
2. As `logto` with `psql`, NOT in the Neon console, in this order
   (`lifecycle-role.sql` stops with "Run it-panel.sql first" otherwise):

   ```sh
   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/ppi-members.sql
   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/it-panel.sql
   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/lifecycle-role.sql
   ```

3. After the merge, run the workflow once by hand (Actions > sso-lifecycle >
   Run workflow) and check the number behind "Student to alumni". If it is
   right, set `SSO_LIFECYCLE_MODE` back to `apply`.

### 8k. Program studi (notice v1.14)

No new role, secret or service. Two files again: `ppi.members` gets the empty
column `programme_name`, and the IT panel may fill it. Run as `logto` with
`psql`, NOT in the Neon console, after the Reviewer's PASS and **before the
merge**, from the reviewed commit, in this order:

```sh
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/ppi-members.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/it-panel.sql
```

The live code works with and without the column. Without it the new lifecycle
job and the new IT panel fail, so the SQL comes first. `lifecycle-role.sql` and
`backup-role.sql` need no new run: their rights cover the whole table.
`SSO_LIFECYCLE_MODE` stays as it is: the job deletes nothing new and changes no
role or membership type because of this field.

## 9. Email and branding

- [email.md](email.md): connect Brevo and switch sign-in to email codes.
- [branding.md](branding.md): logo, colours, texts.

## 10. Before the first real member

- The blockers in the [README](../README.md#blockers-before-any-real-member-data) are cleared.
- [data-map.md](data-map.md) is up to date.
- The backup job runs daily and one restore test passed ([backup-restore.md](backup-restore.md)).

## Rolling back

Revert the pull request and approve the deploy. **But:** each Logto version
upgrades the database on start. An older Logto may not run on a newer
database, so a version rollback needs the database restored from before the
upgrade. See [updates.md](updates.md).

## Differences between CI and production

The tests run the same image, the same `run.js`, the same rendered settings
and the same SQL files, except:

- local PostgreSQL 17 without TLS instead of Neon (the `logto` role there can
  create roles but is not a superuser, like on Neon),
- test addresses `http://sso.test:18080` and `http://super-sso.test:18081`
  instead of the real HTTPS ones, and no IAP or Cloud Run in front,
- made-up passwords and accounts, generated for each run.
