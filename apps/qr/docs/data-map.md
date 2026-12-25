# Data map: QR app (`qr.ppiirlandia.com`)

Controller: PPI Irlandia. Contact for data questions: ppi.irlandia@ppi.id
(the PPI Irlandia IT team). Member data model and lawful basis:
[member-data.md](../../sso/docs/member-data.md); wording shown to members:
[privacy notice v1.6](../../sso/docs/privacy-notice/v1.6.md), section 9
(data that PPI apps keep only on the member's device, such as this history).

**Purpose.** Let members make QR codes with the PPI logo for PPI events and
posts, and find the ones they made before.

**Who can use it.** Accounts with any of the roles `student`, `alumni`,
`alumni-network`, `board` or `it` (the permission `app:qr`, set for every
role in [`apps/sso/config/logto.yaml`](../../sso/config/logto.yaml)).
Accounts waiting for verification have no role, so no tile and no access.
The server checks the permission (`/api/access`); the page only shows what
the server allows.

## What the server receives

| Data | When | Kept |
| --- | --- | --- |
| The member's access token (account ID, client ID, permission names; no name or email) | `GET /api/access` | No. Checked against Logto's public keys, then dropped. Never logged |
| IP address, browser, the sign-in callback URL | Every request | Not by the app. Cloud Run's request log is excluded (docs/setup.md step 2, GDPR-07) |

The **link, the QR name and the QR code never reach the server**: the page
makes the code in the browser (library `qr`, bundled into `/app.js`). The
server logs only event names and fixed reasons (`ready`, `token_rejected`
with a reason such as `ERR_JWT_EXPIRED`, `logto_unavailable`,
`server_error`), never a token, account ID, link or IP address.

No database, no secret, no cookies, no analytics, no third-party requests
(the Content-Security-Policy allows only this site and Logto).

## What stays in the member's browser (localStorage, sessionStorage)

| Key | Holds | Removed |
| --- | --- | --- |
| `logto:<QR app ID>:*` | Logto's sign-in tokens for this app: ID token (account ID, name, username, picture URL if set), access and refresh tokens. No `offline_access`: the refresh token works only while the member's Logto session lasts ([sign-in](../../platform/docs/sign-in.md)) | "Keluar" or sign-out in any PPI app (the page deletes them at its next session check), or the tokens expire |
| `ppi-qr:scopes` | The scopes asked for at sign-in (no personal data) | "Keluar" |
| `ppi:theme` | `light` or `dark` after the member presses the theme button ("Mode gelap" / "Mode terang", `assets/ui/theme.js`). Not personal data; stays on the device, never sent (MEM-04, privacy notice section 9). Without it the page follows the device setting | The member clears browser data |
| `ppi-qr:history:<account ID>` | Up to 50 QRs: the name (max. 60 characters), the link (max. 500 characters, http/https only), the logo colour and the time made | "Hapus" (one), "Hapus riwayat" (all), or the member clears browser data. "Keluar" keeps it, so it is there at the next sign-in on this device |

Also, in **sessionStorage**, `ppi-qr:signin`: the page to open after
sign-in and when this tab last went to Logto (no personal data). Deleted
when the page works, at "Keluar", or when the tab closes.

One history per account and browser: another account signed in on the same
browser sees its own list only. The page says "Riwayat hanya disimpan di
perangkat ini." Nobody at PPI can see, copy or restore it.

A QR made with "Logo PPI di tengah" switched off is stored with no logo
colour (`null`); nothing else is added.

## What members download or share

PNG and SVG files made in the browser (download, or the phone's own share
sheet through the Web Share API). They hold the QR code, the PPI logo (unless
"Logo PPI di tengah" was switched off) and the link's domain printed under the code; the file name comes from the QR
name. They go where the member puts them; PPI receives nothing.

## Retention and deletion

Nothing to delete on the server side. When an account is deleted in Logto,
its tokens stop working at once; the history stays in that browser until
the member clears it (the app cannot reach it without a sign-in).
