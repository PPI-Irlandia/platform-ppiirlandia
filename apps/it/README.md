# IT panel (`it.ppiirlandia.com`)

Member administration for the PPI Irlandia IT team, without the Logto
console (guardrail MEM-15): approve self sign-ups, switch student / alumni /
alumni-network, set the membership type and its override, decide study
corrections, and read the change log. UI in Bahasa Indonesia.

```
browser ──sign in (PKCE, acr_values=urn:logto:acr:mfa)──> sso.ppiirlandia.com (Logto)
   │   <── access token (10 min): aud=https://it.ppiirlandia.com/api,
   │       scope it:panel (role it only), acr=mfa (authenticator used)
   └──/api/* (Bearer token)──> ppi-ie-it (this app), on EVERY request:
          1. token valid, scope it:panel, acr = urn:logto:acr:mfa
          2. live checks in Logto: role it, an authenticator app (TOTP)
          then:  Logto Management API (allowlisted calls only, server/logto.js)
                 Neon, role ppi_it_panel (apps/sso/sql/it-panel.sql)
                 every change -> ppi.it_changes (kept 1 year)
```

- **The server decides everything.** The page only shows what the server
  allows. A missing role, a missing authenticator or a sign-in without it
  is refused on every request, not only at sign-in.
- **Never:** delete accounts, give or remove `it` or `board` (Logto console,
  IT lead only), change the IT member's own account, more than 10 changes
  per action, phone, county or `customData`.
- **Every change is logged** in `ppi.it_changes`: who, what, old and new
  value, when; kept 1 year (lifecycle job). Each change is one database
  transaction and one Logto call; if one fails, the other is undone.
- **One secret** (`IT_PANEL_SECRET`, Secret Manager `ppi-ie-it-panel`): the
  machine-to-machine Logto app and the `ppi_it_panel` connection string.
  No cookies; tokens only in the Authorization header.
- **Logs** carry event names and counts only, never a member ID, name,
  email or value (GDPR-07).

## Folders

| Path | What |
| --- | --- |
| `server/` | Node server (no framework): settings, token check, the gate and the actions (`panel.js`), Logto Management API allowlist (`logto.js`), Neon queries (`store.js`), routes and security headers |
| `web/` | The page (`index.html`, `main.js` → `dist/app.js`, `style.css`), bundled with the Logto browser SDK by `npm run build` |
| `deploy/env.yaml` | Plain Cloud Run settings (the deploy adds `LOGTO_APP_ID`; the secret comes from Secret Manager) |
| `tests/unit/` | Unit tests with fake Logto and database (`npm test`) |
| `tests/e2e/` | End-to-end tests with a real Logto, Postgres and fake users (`sh tests/run.sh`, needs Docker) |
| `docs/setup.md` | What the admin session does, once |
| `docs/data-map.md` | What the panel reads, changes and logs |

The institution list (`apps/sso/docs/institutions.json`) is copied into the
image at build time to flag sign-up emails outside the universities; it
never verifies anyone (MEM-14).

## Run the tests

```sh
cd apps/it
npm ci
npm run check && npm test && npm run build
sh tests/run.sh        # end-to-end, needs Docker
```

## Workflows

- `.github/workflows/it-ci.yml`: lint, the one-secret check, unit tests,
  build, end-to-end tests and an image scan, on every pull request.
- `.github/workflows/it-deploy.yml`: after a merge to `main` that changes
  `apps/it`, waits for `production` approval, then deploys to `ppi-ie-it`.
  It never creates the service or the secret and never makes it public.

Related: [member-data.md](../sso/docs/member-data.md),
[corrections.md](../sso/docs/corrections.md), privacy notice
[v1.4](../sso/docs/privacy-notice/v1.4.md).
