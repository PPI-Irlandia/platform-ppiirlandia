# Data map: platform dashboard (`platform.ppiirlandia.com`)

Controller: PPI Irlandia. Contact for data questions: ppi.irlandia@ppi.id
(the PPI Irlandia IT team).

**Purposes.**

1. Show a signed-in member the PPI apps their role allows (the dashboard, `/`).
2. Show the pendataan form (privacy notice part B1) after sign-in, and let
   members check and change their own account data, alternative email,
   sign-in email and optional data in Pengaturan (the account pages,
   `/akun/`).

Member data model and lawful basis: [member-data.md](../../sso/docs/member-data.md)
(this service follows it; it has no data model of its own).
Wording shown to members: [privacy notice v1.14](../../sso/docs/privacy-notice/v1.14.md),
parts B1, B3, C, D and E, word for word (guardrail MEM-01).

The account data in the form (name, email, study details, since v1.14 also
Program studi) is used for administration, verification, communication, member
services, the organisation's activities and its statistics (ART Pasal 4 ayat
(2), legitimate interest). Phone and county keep their own purposes and ticks.

## Personal data held by this service: none

The server has no database and no files it writes to. For each request to
`/api/apps` it checks the member's access token **in memory** and answers with
the list of allowed apps. It never stores or logs the token, the member ID,
the name, the email or the IP address. All member data (accounts, roles,
sessions, the member's own choices) stays in Logto
([SSO data map](../../sso/docs/data-map.md)).

The account pages save straight from the member's browser to Logto's Account
API (`sso.ppiirlandia.com/api/my-account`, and `/api/verifications` for the
codes) with the member's own sign-in. Their data never passes through this
server, the service still has no secret, and it never connects to Neon (the
official member record, kept by IT and the lifecycle job).

## Two Logto apps, so the dashboard never gets more than roles

| Logto app | Pages | Asks Logto for | Gets |
| --- | --- | --- | --- |
| PPI Platform (`LOGTO_APP_ID`) | `/` dashboard | `openid profile roles` + `app:<id>` permissions of the API resource | ID token, and an access token with the member ID and allowed `app:<id>` permissions (1 hour). Only when the member has no apps: the role names from Logto's userinfo endpoint, held in the page's memory to choose message E1 or E2 |
| PPI Akun (`ACCOUNT_APP_ID`) | `/akun/` pendataan form, `/akun/pengaturan` settings | `openid profile custom_data email roles` | ID token, and an access token for Logto's Account API and verification codes. The role names from Logto's userinfo endpoint, held in the page's memory to show "terverifikasi" or "menunggu verifikasi" and to offer the switcher |

Only PPI Akun asks for `custom_data` and `email`, so the dashboard's tokens
carry roles only (guardrail MEM-06, privacy notice section 5). Logto's Account
API lets a member change **only their own** `customData`, **name** and
**sign-in email** (with a code to the current address and a code to the new
one); every other field is Off ([logto.yaml](../../sso/config/logto.yaml)).
The page asks for these scopes at sign-in and signs in again (usually without
a prompt) when the list changes. Neither app asks for `offline_access`: the
refresh token ends with the member's Logto session, so signing out of any
PPI app signs out of all of them ([sign-in.md](sign-in.md)).

## "No apps" messages (privacy notice v1.4, part E)

A member whose roles allow no app sees one of two fixed texts, chosen by role
names only (MEM-06): **E1** when the account has no role yet (a self sign-up
waiting for IT, MEM-14), **E2** when it has a role but no app is open for it.
The dashboard reads the role names from Logto's userinfo endpoint at that
moment, keeps them in memory only, and reads nothing else from that answer. If
Logto gives no role list, the page shows "Layanan masuk sedang tidak
tersedia" rather than guess.

## What the account pages read and save

All in Logto, for the signed-in member only. Shape and rules:
[member-data.md](../../sso/docs/member-data.md) sections 1a, 1b and 2.

| Data | Where in Logto | Lawful basis | Who changes it | Notes |
| --- | --- | --- | --- | --- |
| Name | `name` | Art. 6(1)(f), membership administration (notice section 2) | The member, straight away (MEM-02) | Required. Pre-filled |
| Sign-in email | `primaryEmail` | Art. 6(1)(f) | The member, with the switcher (part D): a code to the current address, then a code to the new one | Read to show it and to choose the reminder. Never written to `customData` |
| Study details for display: campus email, university, study level, expected graduation, programme length (notice v1.5) | `customData.display` | Art. 6(1)(f) | The import tool (from verification data), the member (straight away, see the next row), the lifecycle job | **Not official**: Neon is. Pre-fills B1 and Pengaturan. The campus email is not editable here |
| Changes that wait for IT: a later expected graduation, a different study level, a different programme length | `customData.requests` | Art. 6(1)(f) | The member asks; the lifecycle job queues them, IT decides | MEM-02, notice v1.2 section 4 (programme length since v1.5). The page shows "Menunggu pemeriksaan tim IT" and what applies now |
| Alternative email | `customData.alternativeEmail` | Art. 6(1)(f), optional | The member, after typing the code Logto sent to it | Not proof (anyone can write their own `customData`). It can become the sign-in email only after the campus email is verified (the account has a role). The page cannot see other accounts: when another account signs in with the address, Logto refuses the switch and the page says so; duplicates with other accounts' alternative emails are the lifecycle job's check ([member-data.md](../../sso/docs/member-data.md), "Emails are unique across accounts") |
| `noticeRead` (notice version, device time) | `customData` | Art. 6(1)(f), record that the notice was shown | The member, by ticking "Saya telah membaca…" | An acknowledgement, not consent (MEM-02) |
| `consents.phone`, `consents.county` (given yes/no, notice version, device time) | `customData` | Art. 7(1), proof of consent | The member | Kept with the account. v1.2 widened the phone purpose ("... dan verifikasi akun"), so a phone consent given before v1.2 is asked again; not ticked means withdrawn |
| `phone` (E.164), `county` (one of the 26 counties) | `customData` | Art. 6(1)(a), consent | The member | Optional, unticked by default, **never pre-filled** (never imported). Untick and save: the value is deleted in that save (MEM-10) |

The device time is what the member's device says. The **official** consent
time is Logto's own server time of the save; see
[member-data.md](../../sso/docs/member-data.md) section 2.

**Codes.** Logto sends every code (alternative email, switcher) from the SSO's
email service; the page only passes the address and the code the member
typed, and keeps the verification IDs in memory. Each place a code is sent
shows warning B3. No upload, photo capture or any other way to send proof
exists on these pages (MEM-14): IT verifies face to face or by video call.

**Status line.** "✓ Data Anda sudah terverifikasi" when the account has any
role, "⏳ Menunggu verifikasi oleh tim IT" when it has none (role names from
Logto's userinfo endpoint, in memory only).

**Graduation reminder** (part D): shown in Pengaturan from 6 months before
the expected graduation in the display copy, while the campus email is the
sign-in email; without a date, whenever it is.

The campus email is corrected by IT: "Periksa dan perbaiki data saya" in
Pengaturan opens an email to ppi.irlandia@ppi.id with a fixed subject and an
empty form; the page puts no personal data in the link. The programme length is a required question in B1 and
Pengaturan since notice v1.5: a first answer applies, a different one waits
for IT like the rows above.

**University.** Chosen from the list of higher-education institutions in
Ireland, [institutions.json](../../sso/docs/institutions.json) (official
names, from HEA and QQI sources), with a searchable list in B1 and
Pengaturan. The page stores the official name only; there is no free text and
no "Lainnya". A campus that is not on the list stays empty: "Kampus saya tidak
ada di daftar" asks the member to email ppi.irlandia@ppi.id, and IT adds the
campus to the list by pull request. The list is part of the page's code
(bundled at build time), so choosing a campus sends nothing anywhere.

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
| `localStorage` `logto:<appId>:*` | Dashboard app: ID token (member ID, name, username, picture URL if set), access and refresh tokens. The refresh token works only while the member's Logto session lasts | Sign-out (in any PPI app: the page deletes them at its next session check), another account signs in on the account pages, or the tokens expire |
| `localStorage` `logto:<accountAppId>:*` | Account pages app: the same kinds of tokens | Sign-out or "Tidak sekarang", another account signs in on the dashboard, or the tokens expire |
| `sessionStorage` `logto:<appId>:*`, `logto:<accountAppId>:*` | Sign-in state during the redirect to Logto | The tab closes |
| `sessionStorage` `ppi-platform:signin`, `ppi-akun:signin` | The page to open after sign-in, and when this tab last went to Logto (so a sign-in that cannot finish never loops). No personal data | The page works, sign-out, or the tab closes |
| `localStorage` `ppi-platform:scopes` | The permission names asked for at sign-in (no personal data) | Sign-out |
| `localStorage` `ppi-akun:scopes` | The scope names the account pages asked for at sign-in (no personal data) | Sign-out or "Tidak sekarang" |
| `localStorage` `ppi-akun:notice` | `<member ID>:<notice version>` once the member has read this version, so the dashboard skips the pendataan form on later visits | Sign-out or "Tidak sekarang" |
| `localStorage` `ppi-akun:status` | `<member ID>:student` or `<member ID>:alumni`, from the graduation month the member saved, so the dashboard's waiting message names the right proof (student card or LoA, or ijazah or transcript). Wording only: it opens nothing, and the dashboard still gets roles only (MEM-06) | Sign-out or "Tidak sekarang" |
| `sessionStorage` `ppi-akun:back` | When the account pages last sent this tab to the dashboard (a time), so two accounts in one browser never send the tab back and forth. No personal data | The dashboard works, sign-out, or the tab closes |
| `sessionStorage` `ppi-akun:signout` | `1` from "Keluar" on an account page that is still loading until that page has loaded again and signs out. No personal data | The page has loaded again, or the tab closes |
| `localStorage` `ppi:infobar` | `1` after "Mengerti" on the information bar (no personal data) | The member clears browser data |
| `localStorage` `ppi:theme` | `light` or `dark` after the member presses the theme button ("Mode gelap" / "Mode terang", `assets/ui/theme.js`). Not personal data; stays on the device, never sent (MEM-04, privacy notice section 9). Without it the pages follow the device setting | The member clears browser data |

The member's data itself (`customData`, name, sign-in email, role names,
codes and verification IDs) is only held in the page's memory while the
account page is open; it is never written to browser storage.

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
| Each member | Their own app list; their own name, sign-in email, display copy, requests, alternative email, consents, phone and county | The dashboard and Pengaturan, after sign-in |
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
- **Rectification:** name, university, study level, expected graduation,
  alternative email and sign-in email in Pengaturan; a later graduation, a
  different study level or a different programme length waits for IT
  (MEM-02).
- **Access, correction of IT-held data, erasure:** "Periksa dan perbaiki data
  saya" (email to ppi.irlandia@ppi.id), handled in the SSO process
  ([SSO data map](../../sso/docs/data-map.md)).
- The dashboard server itself holds nothing to export, correct or delete.
  Signing out removes the tokens from the browser.
