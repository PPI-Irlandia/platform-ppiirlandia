# Logto settings as code

Logto's apps, API resources and permissions, roles, sign-in page
settings and Account API switches are written in [`config/logto.yaml`](../config/logto.yaml). A change
is a pull request: reviewed, tested, merged, then applied by the
`release` workflow after approval ([docs/release.md](../../../docs/release.md)).
Anyone (the builder too) can propose a change; only a human merges and
approves it.

```
pull request ─> CI (tests, file check) ─> human merges
   ─> release "preview" (sso-config check, no approval)
        ─> run summary shows what would change
   ─> one approval in production, only if the preview looks right
        ─> sso-deploy (if it changed too) ─> "sso-config apply" ─> Logto updated
        ─> then the app deploys of the same merge
```

## What it manages, and what never

| In `logto.yaml` | Never (stays in the console) |
| --- | --- |
| Apps of type SPA, Traditional, Native: name, description, redirect and sign-out URIs, CORS origins, token exchange, "Always issue refresh token" (SPA and Traditional) | Users, their roles, their data, activity logs |
| API resources, their permissions and token lifetime | Secrets of apps, the Brevo SMTP key, connectors ([email.md](email.md)) |
| User roles, their descriptions, and (if listed) their permissions | Machine-to-machine apps and roles, Logto's own Management API |
| Sign-in page: sign-in mode, privacy and terms links, logo and favicon, colours, custom CSS (no external files), languages, sign-in and sign-up methods | Admin console accounts, MFA, IAP |
| Sign-in page texts (`customPhrases`): only the texts the file names, per language; every other text stays Logto's own (English) | Languages the file does not name (listed, kept) |
| Code emails (`emailTemplates`): the HTML emails for sign-in, sign-up and account changes (texts in `email-templates.mjs`, only the logo address in the file), [email.md](email.md#4-the-code-emails) | The email connector, its Brevo key and its plain-text backup templates; email templates of other languages or types (listed, kept) |
| Account API (`accountCenter`): on or off, and which fields members may use about themselves | Other Account API settings (delete-account link, passkey origins, custom CSS) |
| Webhooks (`hooks`): name, events, address, on or off | A webhook's signing key and custom headers; webhooks the file does not name (listed, kept) |

Rules the script enforces:

- **Only what the file names is managed.** Apps, roles, resources or
  permissions that exist in Logto but not in the file are listed ("Not in
  logto.yaml, left as they are") and never changed.
- **Nothing is deleted** unless it is named under `remove:`. Removing a role
  takes it away from every member who has it.
- **Role permissions** are compared only for the API resources listed under
  that role. A role without `permissions:` keeps whatever is ticked in the
  console. Today all five roles list them, so every app tick on the
  dashboard's resource comes from the file: every role has the PDF Tool
  (`app:pdf`), the QR app (`app:qr`), the link shortener (`app:shortlink`),
  the link pages (`app:tree`), Tulis Artikel (`app:artikel`) and Jastip
  Market (`app:jastip`), board also `app:2fauth`, Blast Mail (`app:blast`),
  the article review (`artikel:review` of the API resource "PPI Artikel
  review", `https://artikel.ppiirlandia.com/api`) and the jastip review
  (`jastip:review` of the API resource "PPI Jastip review",
  `https://jastip.ppiirlandia.com/api`), it also `app:blast`, `app:it` and
  `it:panel`, and `alumni-network` only the PDF Tool, the QR app, the link
  shortener, the link pages, Tulis Artikel and Jastip Market, which IT named
  for it (MEM-08)
  ([access-rules.md](../../platform/docs/access-rules.md)). Every role
  other than board lists both review resources empty, so a console tick of
  `artikel:review` or `jastip:review` on another role is removed (IT lead,
  tasks #artikel and #jastip).
- **Account API:** every field the file does not name is set to `Off`, also
  fields a newer Logto adds. Only `customData` and `email` may be anything
  but `Off` (members change only their own consents, phone, county and
  sign-in email, [member-data.md](member-data.md)); the script refuses the
  rest.
- **Sign-in page texts:** each language in `customPhrases` is replaced whole
  with what the file says (Logto stores one set of texts per language). Use
  Logto's language tags (`id-ID`, not `id`: a browser asking for `id` still
  gets `id-ID`). The texts are never printed, only which keys changed. A
  text may have line breaks (`\n`), as the register title does
  ([branding.md](branding.md#register-page-hint)), but no empty lines.
- **Code emails:** the three templates `SignIn`, `Register` and `Generic`
  are placed under the sign-in page's fallback language (read from Logto,
  or from `signInExperience.languageInfo` if the file sets it) and replaced
  whole, so a reply-to or sender set in the console is removed. The logo
  must be a `.png` on `ppiirlandia.com` over https. Their texts are never
  printed, only `+ code email SignIn (en)` and which fields changed
  ([email.md](email.md#4-the-code-emails)).
- **Webhooks** are matched by name. Each call carries the account's profile
  (name, email, custom data), so the address must be on `ppiirlandia.com`
  (or `*.test` in the tests); the script refuses any other host. Events must
  be Logto 1.47 webhook events. Logto makes the signing key when it creates
  a webhook; the script never reads, prints or changes it (IT copies it from
  the console, [signup-alert.md](../../it/docs/signup-alert.md)). Headers set
  in the console are kept.
- Roles are always user roles and never default roles. With sign-up open,
  the script **stops** if a role the file does not list is a default role:
  every new account would get it (MEM-14).
- App settings the file does not mention (for example refresh-token
  rotation) are kept.
- Things are matched **by name** (apps, roles) or **API identifier**
  (resources). A name in the file that does not match the console exactly
  shows as a new item (`+`) in the check. Do not approve the release then
  (reject it): fix the name in the file first.
- The script refuses a bad file before it calls Logto (unknown settings,
  `http://` addresses, duplicates, permissions that do not exist, ...).
- It never prints the secret, the access token, Logto's error messages
  (they can repeat input) or member data. The output names apps, roles and
  permissions only.

## One-time setup (IT)

1. **Logto console** (`super-sso.ppiirlandia.com`): **Applications** >
   **Create application** > **Machine-to-Machine**, name `ppi-config-ci`.
   On the app's **Roles** tab: **Assign roles** > `Logto Management API
   access`. Under **Endpoints & Credentials**, copy the **App ID** and the
   **App secret**.
2. **GitHub** > repository **Settings** > **Environments** > `production`
   (it already has required reviewers) > **Environment secrets**:
   - `SSO_CONFIG_APP_ID`: the App ID
   - `SSO_CONFIG_APP_SECRET`: the App secret

   Put the secret nowhere else: not in the repo, chat, Secret Manager or the
   bot server.
3. First run: **Actions** > `sso-config` > **Run workflow** on `main`, mode
   `check`, and read the run's summary page. If it shows changes
   you did not expect (for example `+ application "PPI Platform"` because
   the console name is different), fix `logto.yaml` in a pull request first.

**Risk.** Logto OSS has no narrower key: the `Logto Management API access`
role can change every setting and every account. That is why this secret
lives only in the `production` environment, where every run waits for a
reviewer (the preview has its own, optional one: below), and why the script itself only changes the items listed above.
If the secret may have leaked: delete it in the console (app
`ppi-config-ci` > **Endpoints & Credentials**), make a new one and replace
`SSO_CONFIG_APP_SECRET`. To turn the whole thing off, delete the app
`ppi-config-ci`.

### The automatic preview

The release run's preview (sso-config **check**) runs without approval in
the GitHub environment **`sso-preview`** (no reviewers, deployment branches:
`main` only). It only reads Logto (`sync.mjs --check`) and only runs from
`main`, after a reviewed merge.

- **Without secrets in `sso-preview`**: the preview shows the change to
  `logto.yaml` in the merge, not a live comparison, and the apply always
  runs after approval (it changes nothing if Logto already matches).
- **With a live preview**: create a **separate** Machine-to-Machine app,
  `ppi-config-preview`, with the same `Logto Management API access` role,
  and put its App ID and secret in `sso-preview` as `SSO_CONFIG_APP_ID` and
  `SSO_CONFIG_APP_SECRET`. Never reuse the `production` secret there.

**Risk of the live preview.** Logto OSS has no read-only key: the preview
app's secret can change every setting and every account, the same as
`ppi-config-ci`. In `sso-preview` it is used without a reviewer's click, so
any workflow merged to `main` that names this environment could use it. A
separate app does not make it weaker, but it can be deleted on its own
(**Applications** > `ppi-config-preview` > delete) without stopping apply,
and its use shows in Logto under its own name. If that risk is not
acceptable, leave `sso-preview` without secrets.

## Making a change

Edit `config/logto.yaml` in a pull request. Examples:

```yaml
# a new app on the dashboard: permission app:<id> (apps/platform/docs/access-rules.md)
resources:
  - name: PPI Platform apps
    indicator: https://platform.ppiirlandia.com/apps
    permissions:
      - name: "app:2fauth"
        description: Show 2FAuth on the dashboard
      - name: "app:articles"
        description: Show Articles on the dashboard

# manage which apps a role sees from here instead of the console
roles:
  - name: alumni
    description: Former students (limited apps)
    permissions:
      https://platform.ppiirlandia.com/apps: ["app:2fauth"]

# delete something
remove:
  applications: ["Old app"]
```

CI checks the file on every pull request (`node sync.mjs --validate`). After
the merge, read the release run's **preview** summary, then approve the run
(one click for the apply and the app deploys of the same merge).
If Logto is cold (about 30 s to start), the script waits up to 90 s.

Run by hand (IT, with the two values in the environment, never on the bot
server):

```sh
cd apps/sso/config && npm ci --ignore-scripts
node sync.mjs --validate        # file only, no network
LOGTO_ENDPOINT=https://sso.ppiirlandia.com LOGTO_CONFIG_APP_ID=... \
LOGTO_CONFIG_APP_SECRET=... node sync.mjs --check   # or --apply
```

Exit codes: 0 done, 1 Logto refused or a conflict (nothing after the failed
step is changed; the output says how far it got), 2 bad file or settings.

## Tests

- `npm test` in `apps/sso/config`: unit tests against a fake Logto (bad files,
  idempotence, only listed items change, no secrets in the output), and the
  code emails word for word.
- `sh apps/sso/tests/run.sh` (tests 70+): the same script against the real
  Logto image with a made-up config app and `tests/logto-e2e.yaml`. Test 79
  opens the sign-in pages in Chrome ([branding.md](branding.md#checked-in-ci));
  without Chrome on your computer it is skipped (never in CI).
