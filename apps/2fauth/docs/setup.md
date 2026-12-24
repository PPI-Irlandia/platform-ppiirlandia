# 2FAuth setup

How to take `ppi-ie-2fauth` from "deployed" to "in use", safely. Read it all
once before you start. Commands use `PROJECT` for the Google Cloud project ID.

The rules that matter most: **the service stays private until the first
admin exists, the registration lock has survived a restart, and the Cloud Run
request logs are excluded.** Until then, anyone who can reach it could
register and become the admin, and request logs would keep visitor IP
addresses and password reset links.

## 1. What the admin prepares (once)

These resources are managed by the PPI Irlandia admin, not by this repo.

| Resource | Name | Notes |
| --- | --- | --- |
| Cloud Run service | `ppi-ie-2fauth` (europe-west1) | 1 vCPU, 512 MB, min 0, max 1. **No `allUsers` invoker yet.** Invoker IAM check must stay on. |
| Artifact Registry | `ppi-ie-dockerhub` | Remote repository (Docker Hub mirror) in europe-west1. |
| Artifact Registry | `ppi-ie-apps` | Our built images, with automatic cleanup of old images. |
| Neon | PostgreSQL 18, Frankfurt | Database `twofauth`, owner role for the app. Use the **direct** host (not `-pooler`). |
| Secret Manager | see the table below | Values never go into the repo, chat or logs. |
| Deploy identity | Workload Identity Federation + a deployer service account | For GitHub Actions. No stored Google keys. |
| Backups | see [backup-restore.md](backup-restore.md) | GitHub Actions workflow `2fauth-backup` (environment `2fauth-backup`), bucket, service account, Workload Identity provider `twofauth-backup`, read-only role, age key. |
| Log exclusion | `ppi-ie-2fauth-requests` on the `_Default` sink | **Required before the service is public** ([section 3, step 5](#3-first-admin-private-through-the-proxy)). Needs `roles/logging.configWriter`. |

### Secrets (Secret Manager)

All four 2FAuth secrets live in **one** Secret Manager secret,
`ppi-ie-2fauth-config`, as a JSON object. Cloud Run passes it to the
container as `TWOFAUTH_CONFIG`; at every start
[`config/twofauth-config.php`](../config/twofauth-config.php) (run by
`start.sh`) unpacks it into the four settings 2FAuth reads. One secret
instead of four leaves Secret Manager slots for other apps.

The deploy workflow mounts it with the exact version in
[`deploy/secrets.txt`](../deploy/secrets.txt). A new version is only used
after a pull request changes that file.

| JSON key | Becomes | How to make the value |
| --- | --- | --- |
| `appKey` | `APP_KEY` | `echo "base64:$(openssl rand -base64 32)"`. Also put it in the offline escrow: [app-key-recovery.md](app-key-recovery.md). |
| `dbUrl` | `DB_URL` | `pgsql://USER:PASSWORD@HOST:5432/twofauth?sslmode=verify-full&sslrootcert=system` |
| `passportPrivateKey` | `PASSPORT_PRIVATE_KEY` | `openssl genrsa -out oauth-private.key 4096` (whole file, PEM; JSON keeps its line breaks as `\n`) |
| `mailPassword` | `MAIL_PASSWORD` | Brevo SMTP key |

The service **refuses to start** (fail closed) if `TWOFAUTH_CONFIG` is
missing or not a JSON object, if a key is missing, empty or not text, if
there is any other key (a typo such as `dbURL`), or if one of the four
settings is also set on its own. The log line names the key, never a value.
While the service refuses to start, the revision that was serving before
keeps serving.

**Never type or paste the values into a command line, chat or file.** Build
the JSON in Cloud Shell from files or other secrets, and pipe it straight
into Secret Manager, as below. `jq` and `gcloud` are already in Cloud Shell.

**A new setup** (after making the four values as in the table, each in a file
in a private folder):

```sh
set -o pipefail
jq -cn --rawfile appKey app-key.txt --rawfile dbUrl db-url.txt \
  --rawfile passportPrivateKey oauth-private.key --rawfile mailPassword mail-password.txt \
  '{appKey: ($appKey | rtrimstr("\n")), dbUrl: ($dbUrl | rtrimstr("\n")),
    passportPrivateKey: $passportPrivateKey, mailPassword: ($mailPassword | rtrimstr("\n"))}' \
| gcloud secrets create ppi-ie-2fauth-config --project=PROJECT \
    --replication-policy=user-managed --locations=europe-west1 --data-file=-
shred -u app-key.txt db-url.txt oauth-private.key mail-password.txt
```

Then let the Cloud Run runtime service account read it (and nothing else):

```sh
RUNTIME_SA="$(gcloud run services describe ppi-ie-2fauth --region=europe-west1 \
  --project=PROJECT --format='value(spec.template.spec.serviceAccountName)')"
gcloud secrets add-iam-policy-binding ppi-ie-2fauth-config --project=PROJECT \
  --member="serviceAccount:$RUNTIME_SA" --role=roles/secretmanager.secretAccessor
```

**Changing one value** (for example a new Brevo SMTP key, or a new database
password): add a new version of the whole JSON with only that key changed,
then open a pull request that changes the version number in
`deploy/secrets.txt`. The value is read without echo and goes to `jq`
through an environment variable, never as a command argument:

```sh
set -o pipefail
read -rs NEW && export NEW
gcloud secrets versions access CURRENT_VERSION --secret=ppi-ie-2fauth-config --project=PROJECT \
  | jq -c '.mailPassword = env.NEW' \
  | gcloud secrets versions add ppi-ie-2fauth-config --project=PROJECT --data-file=-
unset NEW
```

After the deploy with the new version works, destroy the old version
(`gcloud secrets versions destroy OLD_VERSION --secret=ppi-ie-2fauth-config --project=PROJECT`):
a disabled version still counts as an active (billed) version. After that,
roll back by fixing forward, not by pinning the old version again.

### Moving from the four old secrets (once)

Until this change, the service read four secrets:
`ppi-ie-2fauth-app-key`, `ppi-ie-2fauth-db-url`,
`ppi-ie-2fauth-passport-private-key` and `ppi-ie-2fauth-mail-password`
(all at version 1). The deploy uses `gcloud run deploy --set-secrets`, which
removes every secret variable not in `deploy/secrets.txt`, so the deploy
drops the four old references by itself. The admin does the rest, in this
order:

1. **After the merge, while the deploy waits for `production` approval**,
   copy the four values into the new secret, on the server, without printing
   them. Use the same replication as the old secrets (check with
   `gcloud secrets describe ppi-ie-2fauth-app-key --project=PROJECT --format='yaml(replication)'`;
   if it is not user-managed in europe-west1, change the two flags below to
   match):

   ```sh
   set -o pipefail
   old() { gcloud secrets versions access 1 --project=PROJECT --secret="$1"; }
   CONFIG="$(jq -cn \
     --rawfile appKey <(old ppi-ie-2fauth-app-key) \
     --rawfile dbUrl <(old ppi-ie-2fauth-db-url) \
     --rawfile passportPrivateKey <(old ppi-ie-2fauth-passport-private-key) \
     --rawfile mailPassword <(old ppi-ie-2fauth-mail-password) \
     '{appKey: $appKey, dbUrl: $dbUrl, passportPrivateKey: $passportPrivateKey, mailPassword: $mailPassword}')" \
   && printf '%s' "$CONFIG" | jq -e 'length == 4 and all(.[]; type == "string" and length > 0)' >/dev/null \
   && printf '%s' "$CONFIG" | gcloud secrets create ppi-ie-2fauth-config --project=PROJECT \
        --replication-policy=user-managed --locations=europe-west1 --data-file=- \
   || echo "STOPPED: nothing created, or a value was empty"
   unset CONFIG
   ```

   The values are copied byte for byte, so the app behaves exactly as with
   the old secrets.

2. Check that each value matches its old secret. This prints only "same" or
   "DIFFERENT":

   ```sh
   for pair in appKey:ppi-ie-2fauth-app-key dbUrl:ppi-ie-2fauth-db-url \
               passportPrivateKey:ppi-ie-2fauth-passport-private-key mailPassword:ppi-ie-2fauth-mail-password; do
     a="$(gcloud secrets versions access 1 --project=PROJECT --secret=ppi-ie-2fauth-config | jq -j ".${pair%%:*}" | sha256sum)"
     b="$(old "${pair#*:}" | sha256sum)"
     [ "$a" = "$b" ] && echo "${pair%%:*} same" || echo "${pair%%:*} DIFFERENT"
   done
   ```

3. Give the runtime service account read access to the new secret (the
   `add-iam-policy-binding` command above).
4. **Approve the deploy.** If the secret or the access is missing, the new
   revision does not start, the old one keeps serving, and the run fails:
   fix it, then "Re-run failed jobs".
5. **Check the new revision**:
   - it serves 100% of traffic and has only `TWOFAUTH_CONFIG` as a secret
     variable:
     `gcloud run services describe ppi-ie-2fauth --region=europe-west1 --project=PROJECT --format='yaml(spec.template.spec.containers[0].env)'`
     (names only, never values);
   - sign-in works and a 2FA code shows correctly (proves `APP_KEY` and
     `DB_URL`);
   - an API token still works (proves `PASSPORT_PRIVATE_KEY`);
   - the admin test email arrives (proves `MAIL_PASSWORD`).
6. **Only then delete the four old secrets**:
   `gcloud secrets delete ppi-ie-2fauth-app-key --project=PROJECT`, and the
   same for `ppi-ie-2fauth-db-url`, `ppi-ie-2fauth-passport-private-key` and
   `ppi-ie-2fauth-mail-password`. Keep the offline `APP_KEY` escrow as it is
   ([app-key-recovery.md](app-key-recovery.md)).

Between steps 1 and 6 there is one secret more than before (a few hours at
most; approved). After step 6, older revisions (and a revert of this pull
request) point to deleted secrets and cannot start: fix forward with a new
pull request instead.

There is **no secret for the OAuth public key**. `start.sh` derives
`PASSPORT_PUBLIC_KEY` from `PASSPORT_PRIVATE_KEY` at every start (and
replaces any value set from outside), and stops if the private key is not a
valid RSA key of at least 2048 bits. The test
`test_api_token_uses_derived_public_key_after_restart` checks that API tokens
keep working across restarts.

**If `ppi-ie-2fauth-passport-public-key` exists from an earlier setup:**
after the first deploy without it, check that an API token still works
(or that the service starts and sign-in works), then delete the secret so it
stops using a Secret Manager slot:
`gcloud secrets delete ppi-ie-2fauth-passport-public-key --project=PROJECT`.
Older Cloud Run revisions still point to it, so after that, roll back by
reverting the pull request, not by sending traffic to an old revision.

There is **no secret for the Brevo SMTP login** either. `MAIL_USERNAME` is a
plain setting in [`deploy/env.yaml`](../deploy/env.yaml): it identifies the
Brevo SMTP account and is useless without the SMTP key, which stays a secret
(`MAIL_PASSWORD`). A test checks that no setting is in both `env.yaml` and
`secrets.txt`.

**If `ppi-ie-2fauth-mail-username` exists from an earlier setup:** Cloud Run
cannot turn a secret variable into a plain one in a single deploy, so the
deploy workflow first removes the `MAIL_USERNAME` secret from the live
service (a short-lived revision with the current image), then deploys with
the plain value. Email cannot be sent during that minute or two, so do not
send password resets while the deploy runs. After the deploy:

1. Check that the new revision is serving and has `MAIL_USERNAME` as a plain
   value:
   `gcloud run services describe ppi-ie-2fauth --region=europe-west1 --project=PROJECT --format='yaml(spec.template.spec.containers[0].env)'`
   (shows setting names and the secret names, never secret values).
2. Send the admin test email from the 2FAuth admin settings and check it
   arrives.
3. Then delete the secret so it stops using a Secret Manager slot:
   `gcloud secrets delete ppi-ie-2fauth-mail-username --project=PROJECT`.

After that, older revisions cannot start, so roll back by reverting the pull
request, not by sending traffic to an old revision.

`sslrootcert=system` makes the app check Neon's certificate against the
public certificate authorities, and `verify-full` checks the host name too.

### GitHub settings (the admin sets them)

In the `production` environment of the repository: required reviewers, and
these **variables** (they are identifiers, not secrets):

| Variable | Example |
| --- | --- |
| `GCP_PROJECT_ID` | `ppi-ie-...` |
| `GCP_WIF_PROVIDER` | `projects/NUMBER/locations/global/workloadIdentityPools/POOL/providers/PROVIDER` |
| `GCP_DEPLOY_SA` | `deployer@PROJECT.iam.gserviceaccount.com` |

The deployer service account needs: Artifact Registry writer on
`ppi-ie-apps`, reader on `ppi-ie-dockerhub`, Cloud Run developer on the
service, `iam.serviceAccountUser` on the runtime service account, and nothing
else (the backup runs in GitHub Actions with its own service account, see
[backup-restore.md](backup-restore.md)). It must **not** be allowed to change IAM
policies, so a deploy can never make the service public.

## 2. First deploy (private)

A human merges the pull request and approves the `release` run. Its
`2fauth-deploy` job builds the
image, pushes it to `ppi-ie-apps` and deploys it. It never uses
`--allow-unauthenticated`.

Check that the service is private (there must be no `allUsers` member):

```sh
gcloud run services get-iam-policy ppi-ie-2fauth --region=europe-west1 --project=PROJECT
```

The first start logs `registration=open (no user yet, service must stay private)`.

## 3. First admin (private, through the proxy)

Needs: `gcloud` signed in as someone with `run.invoker` on the service,
Python 3.10+, and a clone of this repo. Choose a strong, unique password
(12+ characters, from a password manager).

**Step 1.** Open the private proxy (keep it running in its own terminal):

```sh
gcloud run services proxy ppi-ie-2fauth --region=europe-west1 --project=PROJECT --port=8080
```

**Step 2.** Create the admin. The script asks for the password twice, without
showing it:

```sh
python3 apps/2fauth/scripts/first_admin.py create \
  --base-url http://localhost:8080 --name "Admin Name" --email admin@ppiirlandia.com
```

It registers the account (2FAuth makes the first account an admin), locks
registration straight away and checks there is exactly one user. Stop the
proxy (Ctrl+C).

**Step 3.** Restart: deploy a new revision with the same image. On every
start, `setup.php` locks registration again as soon as a user exists, so this
proves the lock does not depend on what happened in the old instance:

```sh
gcloud run services update ppi-ie-2fauth --region=europe-west1 --project=PROJECT \
  --update-labels=ppi-restart=$(date -u +%Y%m%d%H%M%S)
```

(Changing a label creates a new revision. Labels are not touched by later
deploys.)

**Step 4.** Start the proxy again (step 1), then verify:

```sh
python3 apps/2fauth/scripts/first_admin.py verify \
  --base-url http://localhost:8080 --email admin@ppiirlandia.com
```

All lines must say `OK`, including `a new registration is refused (HTTP 403)`.
If anything says `FAILED`, stop and ask the IT team. Do not make the
service public.

**Step 5 (required).** Exclude the Cloud Run request logs of this service.
They record the visitor's IP address and the full URL of every request,
including password reset links, which contain the user's email address. The
GDPR-07 exception in `GUARDRAIL-EXCEPTIONS.md` is only valid with this
exclusion in place. The app's own logs (warnings and errors) are not
affected.

```sh
gcloud logging sinks update _Default --project=PROJECT \
  '--add-exclusion=name=ppi-ie-2fauth-requests,description=2FAuth request logs hold IPs and reset links (GDPR-07),filter=resource.type="cloud_run_revision" AND resource.labels.service_name="ppi-ie-2fauth" AND log_id("run.googleapis.com/requests")'
```

Check it:

1. The exclusion is listed and not disabled:

   ```sh
   gcloud logging sinks describe _Default --project=PROJECT --format='yaml(exclusions)'
   ```

2. No other sink copies these logs elsewhere. In the output of the next
   command, every sink other than `_Default` and `_Required` must either
   exclude them or have a filter that cannot match `run.googleapis.com/requests`
   for `ppi-ie-2fauth`. `_Required` keeps only audit logs.

   ```sh
   gcloud logging sinks list --project=PROJECT
   ```

3. Open the proxy (step 1), load `http://localhost:8080/up` once, wait two
   minutes, and check that no new request log arrived (the output must be
   empty):

   ```sh
   gcloud logging read --project=PROJECT --freshness=10m --limit=1 \
     'resource.type="cloud_run_revision" AND resource.labels.service_name="ppi-ie-2fauth" AND log_id("run.googleapis.com/requests")'
   ```

If any check fails, stop and ask the IT team. Do not make the service
public. Request logs written before the exclusion (only your own proxy
requests) expire with the `_Default` bucket's retention (30 days by
default).

**Step 6.** Only now make it public and map the domain:

```sh
gcloud run services add-iam-policy-binding ppi-ie-2fauth --region=europe-west1 --project=PROJECT \
  --member=allUsers --role=roles/run.invoker
```

Then map `2fa.ppiirlandia.com` to the service and wait until
`https://2fa.ppiirlandia.com` loads with a valid certificate. **Nobody
registers a passkey before that address works** (passkeys are bound to it).

Never remove or disable the exclusion while the service is public.

CI tests this sequence against a real container (the log exclusion is a
Google Cloud setting and cannot be tested in CI): lock right after
`create`, lock after a new container, lock restored on start after it was
undone by hand, and `verify` passing each time (`tests/test_2fauth.py`,
class `T02FirstAdmin`).

## 4. Visitor IP addresses (`TRUSTED_PROXIES`)

Value: **`TRUSTED_PROXIES=169.254.0.0/16`** (in `deploy/env.yaml`).

Why:

- Cloud Run's front end connects to the container from a link-local address
  (169.254.x.x) and adds the visitor's real IP as the **last** entry of the
  `X-Forwarded-For` header. Anything earlier in that header was sent by the
  visitor and can be made up.
- Laravel reads `X-Forwarded-For` from right to left and skips trusted
  proxies. Trusting only the link-local range means the first entry it does
  not skip is the one Cloud Run added: the real visitor IP.
- The sign-in rate limits (10 attempts per minute per IP, and 5 per
  email and IP) and the sign-in history use that IP, so a visitor cannot
  dodge the limits by sending a fake header.
- `*` (trust everything) would make Laravel use the **first** entry, which
  the visitor controls: rate limits could be bypassed by changing it on each
  request, and the sign-in history would show fake IPs. `start.sh` refuses to
  start with a wildcard.
- If the assumption about the front end were wrong (the connection does not
  come from 169.254.x.x), Laravel would ignore the header and use the
  connecting address. All visitors would then share one IP for rate limiting:
  stricter, never bypassable.

CI checks both behaviours: a faked first entry does not change the logged IP,
and 12 sign-in attempts with a different fake first entry each still hit the
limit (`T04Security`).

**Check after go-live (admin):** sign in at `https://2fa.ppiirlandia.com`,
open the sign-in history (auth log) in the admin area and compare the IP
shown with your public IP (search "what is my IP"). If it shows a Google
address or a 169.254.x.x address instead, tell the IT team. If a Google
load balancer is ever put in front of the service, add its ranges:
`169.254.0.0/16,130.211.0.0/22,35.191.0.0/16`.

## 5. Every user: turn on "passkey only"

Each user, after their first sign-in at `https://2fa.ppiirlandia.com`:

1. Open **Settings**, go to the passkeys (WebAuthn) section and register a
   passkey (phone, laptop or security key). Register a second one as a
   backup if you can.
2. In the same section, turn on the option to **sign in with passkeys only**.
3. Sign out and sign in again with the passkey to check it works.

With this on, the account's password no longer works for signing in, even
after a password reset (tested in CI, `T05PasskeyOnly`). Admins: check the
user list from time to time and remind users who have not done it. 2FAuth
cannot force this setting for everyone, because users without a passkey would
be locked out.

Residual risk: completing a password reset signs the user in once, even with
"passkey only" on (upstream 2FAuth behaviour). Only admins can send reset
links (see below), the link works once and expires after 60 minutes. See
[email.md](email.md).

## 6. Account recovery (admins only)

The self-service routes `/user/password/lost`, `/webauthn/lost` and
`/webauthn/recover` are blocked in nginx (HTTP 403). They would let anyone
with access to a user's mailbox reset the password or switch "passkey only"
off. Recovery goes through an admin instead:

1. The user asks an admin through a channel the admin already knows (not a
   new email address). The admin confirms who they are.
2. If the passkey is lost: the admin revokes the user's passkeys from the
   user's page in the admin area. This also turns "passkey only" off.
3. The admin sends a password reset from the same page. The user has 60
   minutes to use the link.
4. The user sets a new password, signs in, registers a new passkey and turns
   "passkey only" on again (section 5).

## 7. Differences between CI and production

The tests run the same image with the same `deploy/env.yaml`, except:

- Mailpit (a fake mail server) instead of Brevo, with a fake SMTP login
  and a self-signed certificate (`MAIL_VERIFY_SSL_PEER=false` in CI only).
  TLS is still required.
- A local PostgreSQL 18 with a test certificate authority instead of Neon
  (`sslrootcert=/run/ppi-ci/ca.crt` instead of `system`).
- Fake keys, passwords and accounts, generated for each run.
