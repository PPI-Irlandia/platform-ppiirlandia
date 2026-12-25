# 2FAuth for PPI Irlandia

The official [2FAuth](https://github.com/Bubka/2FAuth) web app (AGPL-3.0),
packaged for Google Cloud Run. 2FAuth itself is not forked or changed: we
add settings, a start wrapper, an nginx configuration and tests around the
official image, and replace outdated tools around it (Alpine updates, a
rebuilt process manager, no composer; see [docs/updates.md](docs/updates.md)).

- **Version:** 2FAuth 9.1.0, pinned by digest in [`Dockerfile`](Dockerfile)
- **Address:** <https://2fa.ppiirlandia.com>
- **Runs on:** Cloud Run `ppi-ie-2fauth` (europe-west1, 1 vCPU, 512 MB,
  scales to zero), Neon PostgreSQL 18 (Frankfurt), Secret Manager, Brevo for
  email

## What this package adds

- Nothing important on the container disk: sessions, cache and data in
  PostgreSQL; keys and passwords from **one** Secret Manager secret,
  `ppi-ie-2fauth-config` (a JSON object, see
  [docs/setup.md](docs/setup.md#secrets-secret-manager)).
- At every start ([`setup.php`](setup.php)): encryption of stored 2FA
  secrets on, registration locked once an admin exists, update check and SSO
  off, old sign-in logs (90 days) and expired tokens purged.
- Refuses to start with unsafe settings ([`start.sh`](start.sh)). It unpacks
  the four secrets from that one JSON secret
  ([`config/twofauth-config.php`](config/twofauth-config.php)) and stops,
  naming the key but never a value, if one is missing or empty. It derives
  the OAuth public key from the private key at every start, so only the
  private key is a secret.
- nginx ([`config/nginx.conf`](config/nginx.conf)): no access log, security
  headers (2FAuth's nonce-based Content-Security-Policy on the app page, a
  strict fallback on everything else), self-service recovery routes blocked so "passkey only" cannot be
  switched off by email.
- PPI logo and favicons in place of 2FAuth's own image files, same names,
  so no 2FAuth code or wording changes: `logo.svg` (About page) is the
  official logo, copied unaltered from
  [`assets/brand/ppi-logo-main.svg`](../../assets/brand/ppi-logo-main.svg)
  and checked against its fingerprint at build; `favicon.ico`,
  `favicon.png` (16 px) and `favicon_lg.png` (180 px, home screen icon) are
  rendered at build from
  [`assets/brand/ppi-8bit-sky-blue.svg`](../../assets/brand/ppi-8bit-sky-blue.svg)
  by [`scripts/favicons.sh`](scripts/favicons.sh). The sign-in page itself
  shows no logo (2FAuth has none there).
- Logs: warning level and above only, no secrets or personal data (checked
  in CI).
- Encrypted daily backups ([`backup/`](backup)) by the GitHub Actions
  workflow `2fauth-backup`, with a read-only database role created with SQL
  and checked before every backup.

## Folder

```text
apps/2fauth/
├── Dockerfile            app image: official 2FAuth + our config and logo
├── start.sh              start wrapper: checks, migrations, setup.php
├── setup.php             security settings enforced at every start
├── passport-public-key.php  derives the OAuth public key at start
├── config/               nginx and php-fpm settings, twofauth-config.php
│                         (unpacks the one JSON secret at start)
├── deploy/               env.yaml (non-secret) and secrets.txt (one name)
├── backup/               backup image, backup and restore scripts, SQL role
├── scripts/              first_admin.py (first admin + lock check),
│                         favicons.sh (PPI favicons, run at build)
├── tests/                end-to-end tests (docker, fake data only)
└── docs/                 setup, updates, backups, APP_KEY, email, data map
```

## Docs

| Doc | For |
| --- | --- |
| [docs/setup.md](docs/setup.md) | First deploy, first admin while private, `TRUSTED_PROXIES`, passkey only, recovery |
| [docs/updates.md](docs/updates.md) | Updating 2FAuth, rolling back |
| [docs/backup-restore.md](docs/backup-restore.md) | Daily encrypted backups, restore, restore test |
| [docs/app-key-recovery.md](docs/app-key-recovery.md) | Keeping APP_KEY safe and recovering it |
| [docs/email.md](docs/email.md) | Brevo settings and the accepted click-tracking risk |
| [docs/data-map.md](docs/data-map.md) | Personal data, access, third parties, retention |

## Test

Needs docker, openssl and Python 3.10+. Uses made-up data only.

```sh
sh apps/2fauth/tests/run.sh
```

CI ([`2fauth-ci`](../../.github/workflows/2fauth-ci.yml)) runs this on every
pull request that touches `apps/2fauth/` or the two logo files it uses, plus
shellcheck and a vulnerability scan of both images. The app image is built
with the named build context `brand`
(`docker build --build-context brand=assets/brand apps/2fauth`, from the
repository root).

## Deploy

Only after a human merges to `main`: the release run
([docs/release.md](../../docs/release.md)) calls the
[`2fauth-deploy`](../../.github/workflows/2fauth-deploy.yml) workflow, which
builds the image, pushes it to Artifact Registry and deploys it to Cloud Run,
using Workload Identity Federation (no stored Google keys) and the
`production` environment approval. It only runs when a file the service uses
changes (not tests, docs or the backup), so other apps are never
redeployed. It never makes the service public; see
[docs/setup.md](docs/setup.md).

## Licence

2FAuth is AGPL-3.0. We run the unmodified official image; its source is at
<https://github.com/Bubka/2FAuth>. Our packaging files are in this public
repository.
