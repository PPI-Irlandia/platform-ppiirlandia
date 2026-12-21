# SSO PPI-IE (Logto)

One sign-in for PPI Irlandia members (Indonesian students in Ireland and
alumni), using [Logto](https://logto.io) OSS. Members sign in with a one-time
code sent to their email (no passwords, never ID uploads). Later apps (the
dashboard at platform.ppiirlandia.com, article writing) will use the same
sign-in. 2FAuth keeps its own login.

**Phase 1 (this folder): Logto only, on existing infrastructure.** No member
data may be imported until the blockers below are cleared.

## Blockers before any real member data

1. ~~**Lawful basis**~~: decided in the approved privacy notice v1.0, written
   into [docs/data-map.md](docs/data-map.md#lawful-basis-privacy-notice-v10-3).
2. ~~**Privacy notice**~~: v1.0 at `https://sso.ppiirlandia.com/ppi/privacy`
   ([runtime/privacy.html](runtime/privacy.html)), word for word from
   [docs/privacy-notice/v1.0.md](docs/privacy-notice/v1.0.md) (checked by
   `tests/test_privacy.js`). New wording needs IT lead approval and a new
   version (MEM-01).

Still open before the first real member: the backup job, the logo off
logto.io, and the consent screen, Neon tables and lifecycle jobs of
[docs/member-data.md](docs/member-data.md). See the
[data map](docs/data-map.md).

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
- A daily GitHub Actions job deletes activity logs after 30 days, and used
  email codes and expired sessions after 1 day ([sql/purge-role.sql](sql/purge-role.sql)).

## Files

| Path | What |
| --- | --- |
| `deploy/image.txt` | Logto image, tag and digest |
| `deploy/env.yaml` | Plain settings for both services |
| `deploy/secrets.txt` | Secret Manager references (names and versions only) |
| `runtime/run.js` | Container main process (see above) |
| `runtime/privacy.html` | Privacy notice page, v1.0 (Bahasa Indonesia) |
| `scripts/render_env.sh` | Builds the full settings file for one service |
| `scripts/check_image.sh` | Checks the tag still points to the pinned digest |
| `sql/setup.sql` | Turns member self-registration off, links the privacy page |
| `sql/purge-role.sql` | Limited role and function for the daily clean-up |
| `config/logto.yaml` | Logto apps, API resources, roles, sign-in page and Account API settings, as code ([settings-as-code.md](docs/settings-as-code.md)) |
| `config/sync.mjs` | Applies `logto.yaml` through Logto's Management API (check or apply) |
| `tests/` | Node unit tests for run.js, end-to-end tests with Docker |

Workflows: `.github/workflows/sso-ci.yml` (tests), `sso-deploy.yml` (deploy
after merge, needs `production` approval), `sso-config.yml` (applies
`config/logto.yaml` after merge, check then apply, each needs `production`
approval), `sso-log-purge.yml` (daily).

## Docs

1. [setup.md](docs/setup.md): from "deployed" to "in use", in order. Start here.
2. [first-admin.md](docs/first-admin.md): the first admin account and its second factor (IAP + Google 2-Step Verification).
3. [email.md](docs/email.md): Brevo SMTP and sign-in by email code.
4. [branding.md](docs/branding.md): logo, colours, texts.
5. [backup-plan.md](docs/backup-plan.md): what a backup must cover (plan only).
6. [updates.md](docs/updates.md): updating Logto.
7. [data-map.md](docs/data-map.md): personal data, where it goes, how long.
8. [settings-as-code.md](docs/settings-as-code.md): changing Logto apps, roles and settings through `config/logto.yaml`.
9. [member-data.md](docs/member-data.md): member data model for all apps, Neon tables and lifecycle jobs (plan).
10. [privacy-notice/v1.0.md](docs/privacy-notice/v1.0.md): the approved notice, consent screens and information bar.

## Tests

```sh
node apps/sso/tests/test_runjs.js   # run.js helpers, no Docker
node apps/sso/tests/test_privacy.js # privacy page = approved notice, word for word
(cd apps/sso/config && npm ci --ignore-scripts && npm test)   # settings sync, no Docker
sh apps/sso/tests/run.sh            # end-to-end, needs Docker; fake data only
```
