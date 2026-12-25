# Data map: PDF Tool (`pdf.ppiirlandia.com`)

Controller: PPI Irlandia. Contact for data questions: ppi.irlandia@ppi.id
(the PPI Irlandia IT team). Member data model and lawful basis:
[member-data.md](../../sso/docs/member-data.md); wording shown to members:
[privacy notice v1.8](../../sso/docs/privacy-notice/v1.8.md), section 9
(cookies and browser storage needed to stay signed in and to run PPI apps).

**Purpose.** Let members merge, split and edit PDFs (and turn photos into
PDFs) for PPI work, without uploading their documents anywhere.

**Who can use it.** Accounts with any of the roles `student`, `alumni`,
`alumni-network`, `board` or `it` (the permission `app:pdf`, set for every
role in [`apps/sso/config/logto.yaml`](../../sso/config/logto.yaml)).
Accounts waiting for verification have no role, so no tile and no access.
The server checks the permission (`/api/access`); the page only shows the
tools after the server allows it.

## What the server receives

| Data | When | Kept |
| --- | --- | --- |
| The member's access token (account ID, client ID, permission names; no name or email) | `GET /api/access` | No. Checked against Logto's public keys, then dropped. Never logged |
| IP address, browser, the sign-in callback URL | Every request | Not by the app. Cloud Run's request log is excluded (docs/setup.md step 2, GDPR-07) |

**The files never reach the server.** The PDFs, photos, page images, the
drawn signature and every result are read and made in the browser (pdf-lib,
pdf.js and fflate, bundled and served from this site). There is no upload
route: the server accepts only `GET` and `HEAD` and has no request body to
read. The server logs only event names and fixed reasons (`ready`,
`token_rejected` with a reason such as `ERR_JWT_EXPIRED`,
`logto_unavailable`, `server_error`), never a token, account ID, file name
or IP address.

No database, no secret, no cookies, no analytics, no third-party requests
(the Content-Security-Policy allows only this site and Logto).

## What stays in the member's browser

**Nothing about the files.** They stay in the open tab's memory while a
tool works and are gone when the member presses "Mulai lagi", picks another
tool or closes the tab. No history, no IndexedDB, no cache of files. The
drawn signature is kept nowhere (the page says so). Downloads are made as
temporary blob links, released a minute after the click.

Only what sign-in and the theme need (no file data):

| Key | Holds | Removed |
| --- | --- | --- |
| `logto:<PDF app ID>:*` | Logto's sign-in tokens for this app: ID token (account ID, name, username, picture URL if set), access and refresh tokens. No `offline_access`: the refresh token works only while the member's Logto session lasts ([sign-in](../../platform/docs/sign-in.md)) | "Keluar" or sign-out in any PPI app (the page deletes them at its next session check), or the tokens expire |
| `ppi-pdf:scopes` | The scopes asked for at sign-in (no personal data) | "Keluar" |
| `ppi:theme` | `light` or `dark` after the member presses the theme button. Not personal data; stays on the device, never sent | The member clears browser data |

Also, in **sessionStorage**, `ppi-pdf:signin`: the page to open after
sign-in and when this tab last went to Logto (no personal data). Deleted
when the page works, at "Keluar", or when the tab closes.

## What members download

The files each tool makes (PDF, PNG, or a ZIP of several), named after the
original file. They go where the member saves them; PPI receives nothing.
A PDF that was protected only against editing (owner password, no password
to open it) comes out as an unlocked copy; a PDF that needs a password to
open is refused with "PDF dengan kata sandi belum didukung".

## Privacy notice: no change needed (MEM-04)

Notice v1.8 section 9 already covers this app in general terms: browser
storage "agar Anda tetap masuk dan agar aplikasi PPI yang Anda pakai
berjalan", data kept "hanya di perangkat Anda", "tidak dikirim ke PPI". The
PDF Tool keeps even less than that (no history at all), sends no file and
adds no new purpose, recipient or storage on PPI's side. So no new notice
version and no new acknowledgement.

## Retention and deletion

Nothing to delete: the server keeps nothing and the browser keeps no file.
When an account is deleted in Logto, its tokens stop working at once.
