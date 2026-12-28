# Who sees which app

The IT team decides which role sees which app in the Logto console
(`super-sso.ppiirlandia.com`), or in `apps/sso/config/logto.yaml` for the
roles listed there. Every app on the dashboard has a
**permission** `app:<id>` in the API resource **PPI Platform apps**
(`https://platform.ppiirlandia.com/apps`). A member sees an app when one of
their roles has its permission.

| Role | Who | Apps now (all set in `logto.yaml`) |
| --- | --- | --- |
| `student` | Active Indonesian students in Ireland | Tulis Artikel (`app:artikel`), Jastip Market (`app:jastip`), Kode QR (`app:qr`), Link Pendek (`app:shortlink`), Pohon Link (`app:tree`), PDF Tool (`app:pdf`) |
| `alumni` | Former students (limited apps) | Tulis Artikel (`app:artikel`), Jastip Market (`app:jastip`), Kode QR (`app:qr`), Link Pendek (`app:shortlink`), Pohon Link (`app:tree`), PDF Tool (`app:pdf`) |
| `alumni-network` | Jaringan Alumni (MEM-08: only apps IT names) | Tulis Artikel (`app:artikel`), Jastip Market (`app:jastip`), Kode QR (`app:qr`), Link Pendek (`app:shortlink`), Pohon Link (`app:tree`), PDF Tool (`app:pdf`) |
| `board` | PPI Irlandia board | 2FAuth (`app:2fauth`), Blast Mail (`app:blast`), Tulis Artikel (`app:artikel`, reviews with `artikel:review`), Jastip Market (`app:jastip`, reviews with `jastip:review`), Kode QR (`app:qr`), Link Pendek (`app:shortlink`), Pohon Link (`app:tree`), PDF Tool (`app:pdf`) |
| `it` | PPI IT team | IT panel (`app:it`), Blast Mail (`app:blast`), Tulis Artikel (`app:artikel`), Jastip Market (`app:jastip`), Kode QR (`app:qr`), Link Pendek (`app:shortlink`), Pohon Link (`app:tree`), PDF Tool (`app:pdf`) |

All five roles list their app permissions in `apps/sso/config/logto.yaml`,
so a tick made in the console on **PPI Platform apps** is removed at the next
config apply. Change them in a pull request instead (the console steps below
are for a role the file does not list).

A member with no role, or a role without permissions, sees no apps. With no
role yet (waiting for verification), the dashboard shows only 10 faded
placeholder tiles named "Hidden" (no links). Everyone else sees 3 such tiles
after their apps (or after the "no apps" message), named "Coming soon", in
3 random colours.

## Give a role an app (or take it away)

1. Logto console > **Roles** (left menu) > open the role (for example
   `alumni`).
2. Tab **Permissions** > **Assign permissions** > API resource
   **PPI Platform apps** > tick `app:<id>` > **Assign**.
   To take it away: remove the permission from the list.
3. Done. Members get the change the next time the dashboard asks Logto for a
   token: at once after a new sign-in, otherwise **within 1 hour** (the token
   lifetime).

## Give a member a role

- `student`, `alumni`, `alumni-network`: in the IT panel at
  `it.ppiirlandia.com` (guardrail MEM-15, `apps/it/README.md`). The panel logs
  every change.
- `it` and `board`: only in the Logto console, by the IT lead: **User
  management** > the member > **Roles** > **Assign roles**. The IT panel can
  never give or remove them.

Same timing as above. To stop all access at once, suspend or delete the
account in the Logto console.

## Add a new app to the dashboard

1. **IT, Logto console**: **API resources** > **PPI Platform apps** >
   **Permissions** > **Create permission**. Name `app:<id>` (lower-case
   letters, digits and `-`, for example `app:articles`), and a short
   description. Then tick it on the roles that should see it (above).
2. **Pull request** (the builder can do it) in `apps/platform`:
   - `config/apps.json`: add `{"id": "<id>", "name": "...", "description":
     "...", "url": "https://..."}`. Rules are checked by the unit tests and at
     start-up: `id` as above, name up to 40 characters, description up to
     120, `url` must be `https://`.
   - `web/icons/<id>.svg`: a simple SVG icon, up to 20 kB, no scripts, no
     links to other sites (checked at start-up). Use only artwork PPI may use.
3. After the merge and the deploy, members' dashboards notice the new app and
   sign in again once (no code needed if they are still signed in to the SSO).

The order matters only a little: if the pull request goes live before the
permission exists, nobody sees the new app until IT creates and ticks it.

## Remove an app

Pull request that removes it from `config/apps.json` and its icon, then
delete the permission in Logto. Removing only the permission already hides
it from everyone.

## Rules to keep

- The permission name must be exactly `app:<id>`, with the same `id` as in
  `apps.json`.
- Roles must be **user** roles, not machine-to-machine roles, and must not
  be set as **default roles** (a default role is given to every new account).
- `app:it` stays on the role `it` only; `apps/sso/config` refuses it on any
  other role (MEM-15).
- Reviewing articles in Tulis Artikel is a separate permission,
  `artikel:review`, on its own API resource **PPI Artikel review**
  (`https://artikel.ppiirlandia.com/api`), held by the role `board` only (set
  in `logto.yaml`). The other four roles list no permission there. Opening
  the app needs `app:artikel` (all five roles); `artikel.ppiirlandia.com`
  checks both on the server.
- Reviewing posts in Jastip Market is a separate permission, `jastip:review`,
  on its own API resource **PPI Jastip review**
  (`https://jastip.ppiirlandia.com/api`), held by the role `board` only (set
  in `logto.yaml`). The other four roles list no permission there. Opening
  the app needs `app:jastip` (all five roles); `jastip.ppiirlandia.com`
  checks both on the server.
- Leave **Allow token exchange** off for the "PPI Platform" app in Logto
  (the end-to-end tests turn it on, only in their own test Logto).
