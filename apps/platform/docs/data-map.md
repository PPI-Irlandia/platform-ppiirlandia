# Data map: platform dashboard (`platform.ppiirlandia.com`)

Controller: PPI Irlandia. Contact for data questions: ppi.irlandia@ppi.id
(the PPI Irlandia IT team).

**Purposes.**

1. Show a signed-in member the PPI apps their role allows (the dashboard, `/`).
2. Show the privacy notice consent screen (part B1) after sign-in, and let
   members give, change or withdraw their optional data in Pengaturan
   (the account pages, `/akun/`).

Member data model and lawful basis: [member-data.md](../../sso/docs/member-data.md).
Wording shown to members: [privacy notice v1.0](../../sso/docs/privacy-notice/v1.0.md),
word for word (guardrail MEM-01).

## Personal data held by this service: none

The server has no database and no files it writes to. For each request to
`/api/apps` it checks the member's access token **in memory** and answers with
the list of allowed apps. It never stores or logs the token, the member ID,
the name, the email or the IP address. All member data (accounts, roles,
sessions, the member's own choices) stays in Logto
([SSO data map](../../sso/docs/data-map.md)).

The account pages save straight from the member's browser to Logto's Account
API (`sso.ppiirlandia.com/api/my-account`) with the member's own sign-in. Their
data never passes through this server, and the service still has no secret.

## Two Logto apps, so the dashboard never gets more than roles

| Logto app | Pages | Asks Logto for | Gets |
| --- | --- | --- | --- |
| PPI Platform (`LOGTO_APP_ID`) | `/` dashboard | `openid profile offline_access roles` + `app:<id>` permissions of the API resource | ID token, and an access token with the member ID and allowed `app:<id>` permissions (1 hour). Only when the member has no apps: the role names from Logto's userinfo endpoint, held in the page's memory to choose message E1 or E2 |
| PPI Akun (`ACCOUNT_APP_ID`) | `/akun/` consent screen, `/akun/pengaturan` settings | `openid profile offline_access custom_data` (+ `email` once the sign-in email switcher, notice part D, is built) | ID token, and an access token for Logto's Account API |

Only PPI Akun asks for `custom_data`, so the dashboard's tokens carry roles
only (guardrail MEM-06, privacy notice section 5). Logto's Account API lets a
member change **only their own** `customData` and **their own sign-in email**
(with a code to the current address and a code to the new one); every other
field is Off ([logto.yaml](../../sso/config/logto.yaml)).

## "No apps" messages (privacy notice v1.1, part E)

A member whose roles allow no app sees one of two fixed texts, chosen by role
names only (MEM-06): **E1** when the account has no role yet (a self sign-up
waiting for IT, MEM-14), **E2** when it has a role but no app is open for it.
The dashboard reads the role names from Logto's userinfo endpoint at that
moment, keeps them in memory only, and reads nothing else from that answer. If
Logto gives no role list, the page shows "Layanan masuk sedang tidak
tersedia" rather than guess.

## What the account pages read and save (Logto `customData`)

| Data | Lawful basis | Who changes it | Notes |
| --- | --- | --- | --- |
| `noticeRead` (notice version, device time) | Art. 6(1)(f), record that the notice was shown | The member, by ticking "Saya telah membaca…" | An acknowledgement, not consent (MEM-02) |
| `consents.phone`, `consents.county` (given yes/no, notice version, device time) | Art. 7(1), proof of consent | The member | Kept with the account |
| `phone` (E.164), `county` (one of the 26 counties) | Art. 6(1)(a), consent | The member | Optional, unticked by default. Untick and save: the value is deleted in that save (MEM-10) |

The device time is what the member's device says. The **official** consent
time is Logto's own server time of the save; see
[member-data.md](../../sso/docs/member-data.md) section 2.

Name, email, university, study level, expected graduation and programme length
are not editable here. "Periksa dan perbaiki data saya" opens an email to
ppi.irlandia@ppi.id with a fixed subject and an empty form; the page puts no
personal data in the link.

Every app that reads `customData` checks it again (it is what the member says,
not proof): [GUARDRAIL-EXCEPTIONS.md](../../../GUARDRAIL-EXCEPTIONS.md), SEC-03.

## In the member's browser

Set for the sign-in, which the member asks for, so **strictly necessary** (no
consent banner needed; the information bar, privacy notice part C, says so
once per browser, MEM-04). No cookies, no analytics, no other sites (the
pages' Content-Security-Policy allows only this site and
`sso.ppiirlandia.com`).

| Where | What | Kept until |
| --- | --- | --- |
| `localStorage` `logto:<appId>:*` | Dashboard app: ID token (member ID, name, username, picture URL if set), access and refresh tokens | Sign-out, or the tokens expire |
| `localStorage` `logto:<accountAppId>:*` | Account pages app: the same kinds of tokens | Sign-out or "Tidak sekarang", or the tokens expire |
| `sessionStorage` `logto:<appId>:*`, `logto:<accountAppId>:*` | Sign-in state during the redirect to Logto | The tab closes |
| `sessionStorage` `ppi-akun:after` | Which account page to open after sign-in (no personal data) | Read once after sign-in, or the tab closes |
| `localStorage` `ppi-platform:scopes` | The permission names asked for at sign-in (no personal data) | Sign-out |
| `localStorage` `ppi-akun:notice` | `<member ID>:<notice version>` once the member has read this version, so the dashboard skips the consent screen on later visits | Sign-out or "Tidak sekarang" |
| `localStorage` `ppi:infobar` | `1` after "Mengerti" on the information bar (no personal data) | The member clears browser data |

The optional data itself (`customData`) is only held in the page's memory
while the account page is open; it is never written to browser storage.

## Logs

| Where | What | Kept for |
| --- | --- | --- |
| Cloud Run request logs (IP, full URL, browser) | Every request | **Not kept**: excluded before the service is public ([setup.md](setup.md) step 4) |
| Cloud Logging, app output | `ready`, `token_rejected` (reason only, for example "expired"), `sso_unavailable` (reason only). No token, member ID, IP or `customData` | Bucket default (30 days) |
| Logto (SSO) | Account API saves: see the SSO data map | See the SSO data map |
| GitHub Actions | Builds and fake test data only | GitHub's default (90 days) |

## Access

| Who | Can access | How |
| --- | --- | --- |
| Each member | Their own app list; their own consents, phone and county | The dashboard and Pengaturan, after sign-in |
| IT team (Logto admin) | Which role sees which app; member roles; `customData` | Logto console ([access-rules.md](access-rules.md)) |
| Google Cloud project owners | Service, app logs | Google Cloud console, audited |
| GitHub / CI | Code and **fake** test data only | Public repository |

## Third parties

| Who | What for | Location | Personal data |
| --- | --- | --- | --- |
| Google Cloud Run | Runs the service | europe-west1 (Belgium) | Requests pass through; nothing stored (request logs excluded) |
| Logto (our own, `apps/sso`) | Sign-in, roles, the member's choices (`customData`) | See the SSO data map | See the SSO data map |

## Member rights

- **Withdraw consent / change phone or county:** Pengaturan
  (`/akun/pengaturan`), as easily as giving it. Withdrawing deletes the value
  in the same save (MEM-10).
- **Access, correction of IT-held data, erasure:** "Periksa dan perbaiki data
  saya" (email to ppi.irlandia@ppi.id), handled in the SSO process
  ([SSO data map](../../sso/docs/data-map.md)).
- The dashboard server itself holds nothing to export, correct or delete.
  Signing out removes the tokens from the browser.
