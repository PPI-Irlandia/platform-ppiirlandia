# SSO PPI-IE (Logto)

One sign-in for PPI Irlandia members (Indonesian students in Ireland and
alumni), using [Logto](https://logto.io) OSS. Members sign in with a one-time
code sent to their email (no passwords, never ID uploads). Later apps (the
dashboard at platform.ppiirlandia.com, article writing) will use the same
sign-in. 2FAuth keeps its own login.

**Phase 1 (this folder): Logto only, on existing infrastructure.** No member
data may be imported until the blockers below are cleared.

## Blockers before any real member data

1. **Lawful basis** for processing member data, decided and written into
   [docs/data-map.md](docs/data-map.md) by the board.
2. **Privacy notice**: the page at `https://sso.ppiirlandia.com/ppi/privacy`
   ([runtime/privacy.html](runtime/privacy.html)) is a placeholder. Replace it
   with the approved notice, matching the data map, including a contact
   address for data requests.
3. **Admin MFA decision**: the IT lead picks option A or B in
   [docs/first-admin.md](docs/first-admin.md#admin-mfa).

## How it runs

```
member ──HTTPS──> ppi-ie-sso (sso.ppiirlandia.com)          public after setup
                    └─ run.js front :8080 ─> Logto :3001 ─┐
admin ──IAP──────> ppi-ie-sso-admin (super-sso.ppiirlandia.com)  never public
                    └─ run.js front :8080 ─> Logto :3001 ─┤
                                                          └─> Neon PostgreSQL 17 (Frankfurt)
```

- Both Cloud Run services (europe-west1) run the official image
  `docker.io/svhd/logto`, unchanged, straight from Docker Hub and pinned by
  digest ([deploy/image.txt](deploy/image.txt)). Nothing is built or stored in
  Artifact Registry.
- [runtime/run.js](runtime/run.js) is the container's main process, passed in
  as a setting. It prepares and upgrades the database (core service only),
  starts Logto, and sits in front of it to:
  - remove `X-Forwarded-Host`/`Forwarded` headers. Logto picks the admin
    console by host name, and it trusts proxy headers. Without this, anyone
    could reach the admin console through the public service, around IAP.
  - refuse requests for the admin host on the public service, and anything
    else on the admin service.
  - keep only the visitor address Cloud Run adds to `X-Forwarded-For`.
  - serve the privacy notice page.
  - keep request URLs, email addresses and the database base-role password
    out of Cloud Logging.
- Logto runs on port 3001 with `ADMIN_DISABLE_LOCALHOST=1`, so the admin
  console exists only at `ADMIN_ENDPOINT`, never on a second port.
- A daily GitHub Actions job deletes old activity logs, used email codes and
  expired sessions ([sql/purge-role.sql](sql/purge-role.sql)).

## Files

| Path | What |
| --- | --- |
| `deploy/image.txt` | Logto image, tag and digest |
| `deploy/env.yaml` | Plain settings for both services |
| `deploy/secrets.txt` | Secret Manager references (names and versions only) |
| `runtime/run.js` | Container main process (see above) |
| `runtime/privacy.html` | Privacy notice page (placeholder) |
| `scripts/render_env.sh` | Builds the full settings file for one service |
| `scripts/check_image.sh` | Checks the tag still points to the pinned digest |
| `sql/setup.sql` | Turns member self-registration off, links the privacy page |
| `sql/admin-mfa.sql` | Makes two-step sign-in required for the admin account (decision pending) |
| `sql/purge-role.sql` | Limited role and function for the daily clean-up |
| `tests/` | Node unit tests for run.js, end-to-end tests with Docker |

Workflows: `.github/workflows/sso-ci.yml` (tests), `sso-deploy.yml` (deploy
after merge, needs `production` approval), `sso-log-purge.yml` (daily).

## Docs

1. [setup.md](docs/setup.md): from "deployed" to "in use", in order. Start here.
2. [first-admin.md](docs/first-admin.md): the first admin account and admin MFA.
3. [email.md](docs/email.md): Brevo SMTP and sign-in by email code.
4. [branding.md](docs/branding.md): logo, colours, texts.
5. [backup-plan.md](docs/backup-plan.md): what a backup must cover (plan only).
6. [updates.md](docs/updates.md): updating Logto.
7. [data-map.md](docs/data-map.md): personal data, where it goes, how long.

## Tests

```sh
node apps/sso/tests/test_runjs.js   # run.js helpers, no Docker
sh apps/sso/tests/run.sh            # end-to-end, needs Docker; fake data only
```
