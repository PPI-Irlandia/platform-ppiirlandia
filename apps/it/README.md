# IT panel (`it.ppiirlandia.com`)

Member administration for the PPI Irlandia IT team, without the Logto
console (guardrail MEM-15): approve self sign-ups, switch student / alumni /
alumni-network, set the membership type and its override, decide study
corrections, disable misused short links of `s.ppiirlandia.com` (and enable
them again), hide misused pages of `tree.ppiirlandia.com` (and show them
again), manage the reserved tree names of organisation pages, and read the
change log. UI in Bahasa Indonesia.

```
browser ──sign in (PKCE, acr_values=urn:logto:acr:mfa)──> sso.ppiirlandia.com (Logto)
   │   <── access token (10 min): aud=https://it.ppiirlandia.com/api,
   │       scope it:panel (role it only), acr=mfa (authenticator used)
   └──/api/* (Bearer token)──> ppi-ie-it (this app), on EVERY request:
          1. token valid, scope it:panel, acr = urn:logto:acr:mfa
          2. live checks in Logto: role it, an authenticator app (TOTP)
          then:  Logto Management API (allowlisted calls only, server/logto.js)
                 Neon, role ppi_it_panel (apps/sso/sql/it-panel.sql):
                   ppi member tables (read; change a few columns; add the
                   row of a sign-up being approved),
                   shortlink.links (read; disable/enable),
                   tree.pages/names (read; hide/show; reserved names)
                 every change -> ppi.it_changes (kept 1 year)
```

- **The server decides everything.** The page only shows what the server
  allows. A missing role, a missing authenticator or a sign-in without it
  is refused on every request, not only at sign-in.
- **Sign-in** as in every PPI member app
  ([sign-in](../platform/docs/sign-in.md), `web/signin.js`): straight to
  Logto and back to the panel, signed out when the Logto session ends, and
  one more sign-in before "Akses ditolak" when the token has no `it:panel`.
- **Authenticator set-up is Logto's.** The panel's sign-in asks for
  `acr_values=urn:logto:acr:mfa`; an IT member without an authenticator
  app is asked by Logto to set one up during that sign-in. The panel has no
  set-up page; when the gate refuses, it shows "Verifikasi dua langkah
  diperlukan…" and a "Masuk ulang" button that starts a fresh sign-in.
  Someone already signed in without two-step sign-in first sees Logto's
  step-up code screen; its title and text ("Verifikasi tambahan
  diperlukan") are `customPhrases` in `apps/sso/config/logto.yaml`.
- **Never:** delete accounts, give or remove `it` or `board` (Logto console,
  IT lead only), change the IT member's own account, more than 10 changes
  per action, phone, county or other `customData` (only whether
  `customData.noticeRead` is set, and the study details of a waiting
  sign-up; never written).
- **Every change is logged** in `ppi.it_changes`: who, what, old and new
  value, when; kept 1 year (lifecycle job). A short-link row names the link
  (`link_code`) and no member; the disable reason stays on the link, not in
  the log. A tree row names the tree name (`tree_name`) and, only when that
  account has a `ppi.members` row, the page owner or the name's (new)
  assignee; no field, no value, and the hide reason stays on the page.
  Each change is one database
  transaction and one Logto call; if one fails, the other is undone.
- **One secret** (`IT_PANEL_SECRET`, Secret Manager `ppi-ie-it-config`): the
  machine-to-machine Logto app and the `ppi_it_panel` connection string;
  optionally the Discord webhook URL and the Logto webhook signing key, and
  the Brevo SMTP login and key.
- **Sign-up alert** ([docs/signup-alert.md](docs/signup-alert.md)): Logto's
  signed webhook calls `POST /hooks/logto`; when an account without a role
  activates in the pendataan form, one Discord message (no personal data,
  only the role in `server/discord.json` is pinged), once per account
  (`ppi.signup_alerts`).
  No cookies; tokens only in the Authorization header.
- **Email after the first approval**
  ([docs/approval-email.md](docs/approval-email.md)): once the approval is
  saved, the member gets one email through Brevo. IT sees whether it was sent
  and can send a failed one again ("Kirim ulang"); a failure never changes
  the approval. One email per account (`ppi.approval_emails`: account ID,
  state, time).
- **Logs** carry event names and counts only, never a member ID, name,
  email or value (GDPR-07).

## Folders

| Path | What |
| --- | --- |
| `server/` | Node server (no framework): settings, token check, the gate and the actions (`panel.js`), Logto Management API allowlist (`logto.js`), Neon queries (`store.js`), what is read from a new sign-up and the rule "finished pendataan" (`signup-data.js`), routes and security headers, the sign-up alert (`signup-alert.js`, Discord role in `discord.json`), the approval email (`approval-email.js`, its text in `email.js`, and `mailer.js`, a copy of Blast Mail's) |
| `web/` | The page (`index.html`, `main.js` → `dist/app.js`, `style.css`), bundled with the Logto browser SDK by `npm run build`. `labels.js` holds every word the page shows, as approved by the IT lead in #it-panel |
| `deploy/env.yaml` | Plain Cloud Run settings (the deploy adds `LOGTO_APP_ID`; the secret comes from Secret Manager) |
| `tests/unit/` | Unit tests with fake Logto and database (`npm test`) |
| `tests/e2e/` | End-to-end tests with a real Logto, Postgres and fake users (`sh tests/run.sh`, needs Docker and Node) |
| `docs/setup.md` | What the admin session does, once |
| `docs/data-map.md` | What the panel reads, changes and logs |
| `docs/signup-alert.md` | The sign-up alert to Discord: how it works, turning it on |
| `docs/approval-email.md` | The email after the first approval: how it works, turning it on |

## Screens

Seven tabs, all text from `web/labels.js`:

- **Menunggu verifikasi (n):** everyone who finished pendataan and has no
  role, waiting for an in-person or video check. Read from Logto each time,
  with the same rule as the sign-up alert, so a new sign-up is there at once;
  an account that has not finished the form is not listed. Approving works
  before the daily lifecycle job has seen the account: it adds the
  `ppi.members` row with the study details the job would save, and the job
  adds the emails, consents and membership type at its next run. If the
  member changed something after the list was opened, the approval is refused
  and the list has to be loaded again. Each line shows Mahasiswa or Alumni
  (from the graduation month they gave; "—" without a valid one), the Program
  studi they typed (notice v1.14, to compare with their proof), the date
  the account is deleted if nobody verifies it,
  and a flag for emails outside the university list (not for alumni whose
  graduation month is over: they use a personal email). Select up to 10, then
  approve as Pelajar or Alumni (with a confirmation). The result says whether
  the member's email was sent.
- **Anggota:** search by name or email. A member's detail shows their Program
  studi (a change shows after the next daily job), switches the role
  (Jaringan Alumni only with the member's recorded consent) and sets the
  membership type by hand or back to automatic. Up to 10 role changes at
  once. The IT member's own account cannot be changed. The status also shows
  the state of the approval email, with "Kirim ulang" when it failed or is
  uncertain.
- **Koreksi (n):** study corrections waiting for IT, accept or refuse each
  one. Campus email corrections stay with the IT lead (SQL).
- **Link pendek:** every short link that is not deleted (newest first, up
  to 200, search by part of the code or the target): code, target (as text,
  never a clickable link), created date, clicks, the creator's name and
  sign-in email ("(akun sudah dihapus)" when the account is gone) and the
  status. "Nonaktifkan" asks for a reason (1–200 characters, "Jangan tulis
  data pribadi"); a disabled link answers visitors with the 404 page until
  "Aktifkan lagi". The panel cannot create, delete or change a link's
  target ([shortlink.sql](../sso/sql/shortlink.sql)).
- **Halaman tree:** every page of `tree.ppiirlandia.com` (newest first, up
  to 200, search by part of the name or the display name): name and display
  name (as text, never a clickable link), kind (Pribadi / Organisasi), the
  owner (personal page) or the name's assignee (organisation page) with name
  and sign-in email, link count, created date and status. "Sembunyikan" asks
  for a reason (1–200 characters); a hidden page is not shown to visitors
  until "Tampilkan lagi". The panel cannot create, change or delete a page
  or its links ([tree.sql](../sso/sql/tree.sql)).
- **Nama dicadangkan:** the reserved names for organisation pages (first)
  and the app's system names ("Sistem", never changed or deleted). A
  reserved name is given to one member as the manager of its organisation
  page, or to nobody (then it only blocks the name). "Cadangkan nama" adds
  one (same rule as the database: 3–30 characters, a–z, 0–9 and "-"; not a
  system or taken name), "Ubah pengelola" changes the assignee, chosen from
  accounts with one of the five member roles (checked again live in Logto,
  as the gate does), "Hapus" deletes a reserved name only when no page uses
  it (`tree.names_guard` refuses it too). Up to 10 names per action.
  Wording marked `#tree` in `web/labels.js` is a draft for the IT lead's
  approval.
- **Catatan perubahan:** the change log, filtered by member or by IT member,
  or by "sistem": students the lifecycle job changed to alumni after their
  graduation month (MEM-16);
  short-link rows show "Link: <kode>", tree rows "Tree: <nama>" (and the
  member, when there is one).

Every server value is put into the page as text, never as HTML; the
Content-Security-Policy allows no inline script or style. The header links
"Kembali ke platform" to the dashboard. The favicon is the PPI logo
(`assets/brand/ppi-8bit-sky-blue.svg`, copied into the image, served at
`/brand/ppi-8bit-sky-blue.svg`; the server refuses to start if it is not a
plain SVG).

**Design.** The page follows the board's design guideline through the
shared foundation in [`assets/ui/`](../../assets/ui) (tokens, self-hosted
fonts, components, light and dark mode), served at `/ui/ppi.css`,
`/ui/theme.js`, `/ui/fonts/<name>.woff2` and `/ui/icons/<name>.svg`.
`web/style.css` uses only its tokens and spacing scale
(`tests/unit/design.test.js`); buttons are `.btn` from `ppi.css`, and
messages show an icon and words, not colour alone. The header shows the
official logo (`assets/brand/ppi-logo-main.svg`, at
`/brand/ppi-logo-main.svg`, 40 px high, with its own Content-Security-Policy).
The server reads these files from fixed lists at start and refuses to start
if a font differs from `assets/ui/fonts/SHA256SUMS` or the logo from the
board's file (`server/assets.js`). The theme button ("Mode gelap" / "Mode
terang") keeps the choice in this browser only (`ppi:theme`,
[docs/data-map.md](docs/data-map.md)).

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
- `.github/workflows/it-deploy.yml`: called by the release run
  ([docs/release.md](../../docs/release.md)) after a merge to `main` that
  changes what the image holds (`apps/it` server, page, settings, the
  institution list, the logos or the design foundation; not tests or docs),
  waits for
  `production` approval, then deploys to `ppi-ie-it`.
  It never creates the service or the secret and never makes it public.

The end-to-end test uses a fake Brevo (Blast Mail's
`apps/blast/tests/e2e/fake-smtp.mjs`), never the real one. It runs `apps/sso/sql/shortlink.sql` and `tree.sql` before
`it-panel.sql` and `lifecycle-role.sql` after it, as the admin session does,
and the daily lifecycle job (`apps/sso/tools/lifecycle`) on the same fake
accounts, to show that approving before or after the job gives the same
records.

Related: [member-data.md](../sso/docs/member-data.md),
[corrections.md](../sso/docs/corrections.md), privacy notice
[v1.4](../sso/docs/privacy-notice/v1.4.md) (change log),
[v1.8](../sso/docs/privacy-notice/v1.8.md) (tree pages),
[v1.12](../sso/docs/privacy-notice/v1.12.md) (alumni sign-up, automatic
change to alumni).
