# Who sees which app

The IT team decides this in the Logto console (`super-sso.ppiirlandia.com`).
There is no separate admin panel. Every app on the dashboard has a
**permission** `app:<id>` in the API resource **PPI Platform apps**
(`https://platform.ppiirlandia.com/apps`). A member sees an app when one of
their roles has its permission.

| Role | Who | Apps now |
| --- | --- | --- |
| `student` | Active Indonesian students in Ireland | as ticked |
| `alumni` | Former students (limited apps) | as ticked |
| `board` | PPI Irlandia board | as ticked |

A member with no role, or a role without permissions, sees no apps.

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

Logto console > **User management** > the member > **Roles** > **Assign
roles**. Same timing as above. To stop all access at once, suspend or delete
the account in Logto.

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
- Leave **Allow token exchange** off for the "PPI Platform" app in Logto
  (the end-to-end tests turn it on, only in their own test Logto).
