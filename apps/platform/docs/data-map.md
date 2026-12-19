# Data map: platform dashboard (`platform.ppiirlandia.com`)

Controller: PPI Irlandia. Contact for data questions: the PPI Irlandia IT team.

**Purpose.** Show a signed-in member the PPI apps their role allows.

> **Same blockers as the SSO** before any real member signs in: the lawful
> basis and the approved privacy notice ([SSO data map](../../sso/docs/data-map.md)).
> The page links to the SSO privacy notice; it must also cover the dashboard.

## Personal data held by this service: none

The server has no database and no files it writes to. For each request to
`/api/apps` it checks the member's access token **in memory** and answers with
the list of allowed apps. It never stores or logs the token, the member ID,
the name, the email or the IP address. All member data (accounts, roles,
sessions) stays in Logto ([SSO data map](../../sso/docs/data-map.md)).

The access token holds: member ID (`sub`), Logto app ID, the API resource,
the allowed `app:<id>` permissions, issue and expiry time (1 hour).

## In the member's browser

Set by the Logto browser SDK for the sign-in, which the member asks for, so
**strictly necessary** (no consent banner needed). No cookies, no analytics,
no other sites (the page's Content-Security-Policy allows only this site and
`sso.ppiirlandia.com`).

| Where | What | Kept until |
| --- | --- | --- |
| `localStorage` `logto:<appId>:*` | ID token (member ID, name, username, picture URL if set), access and refresh tokens | Sign-out, or the tokens expire |
| `sessionStorage` `logto:<appId>:*` | Sign-in state during the redirect to Logto | The tab closes |
| `localStorage` `ppi-platform:scopes` | The permission names asked for at sign-in (no personal data) | Sign-out |

## Logs

| Where | What | Kept for |
| --- | --- | --- |
| Cloud Run request logs (IP, full URL, browser) | Every request | **Not kept**: excluded before the service is public ([setup.md](setup.md) step 4) |
| Cloud Logging, app output | `ready`, `token_rejected` (reason only, for example "expired"), `sso_unavailable` (reason only). No token, member ID or IP | Bucket default (30 days) |
| GitHub Actions | Builds and fake test data only | GitHub's default (90 days) |

## Access

| Who | Can access | How |
| --- | --- | --- |
| Each member | Their own app list | The dashboard, after sign-in |
| IT team (Logto admin) | Which role sees which app; member roles | Logto console ([access-rules.md](access-rules.md)) |
| Google Cloud project owners | Service, app logs | Google Cloud console, audited |
| GitHub / CI | Code and **fake** test data only | Public repository |

## Third parties

| Who | What for | Location | Personal data |
| --- | --- | --- | --- |
| Google Cloud Run | Runs the service | europe-west1 (Belgium) | Requests pass through; nothing stored (request logs excluded) |
| Logto (our own, `apps/sso`) | Sign-in, roles | See the SSO data map | See the SSO data map |

## Member rights

Nothing to export, correct or delete here: the dashboard holds no member
data. Requests go to the SSO (Logto) process in the SSO data map. Signing out
removes the tokens from the browser.
