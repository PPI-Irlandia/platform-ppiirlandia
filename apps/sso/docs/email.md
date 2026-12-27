# Email: Brevo SMTP and sign-in by email code

Members sign in with a 6-digit code that Logto emails them. No passwords.
Logto sends the email through Brevo (EU), with **its own SMTP key**, separate
from 2FAuth's, so either can be revoked alone.

The SMTP key is entered by the IT lead in the admin console. It is stored in
Logto's database (table `connectors`), not in Secret Manager and never in
this repo. That is why backups must be encrypted ([backup-plan.md](backup-plan.md)).

## 1. Brevo

1. In Brevo, create a new SMTP key named `ppi-ie-sso`. Copy it straight into
   step 2. Do not paste it anywhere else.
2. The sender `noreply@ppiirlandia.com` is already verified (used by 2FAuth).

## 2. SMTP connector

Admin console > **Connectors** > **Email and SMS connectors** > **SMTP**.
Fill in the form, or paste this JSON into the configuration field and then
replace `SMTP_KEY`:

```json
{
  "host": "smtp-relay.brevo.com",
  "port": 587,
  "secure": false,
  "requireTLS": true,
  "auth": { "user": "c916be001@smtp-brevo.com", "pass": "SMTP_KEY" },
  "fromEmail": "PPI Irlandia <noreply@ppiirlandia.com>",
  "templates": [
    { "usageType": "SignIn", "contentType": "text/plain",
      "subject": "Your PPI Irlandia sign-in code",
      "content": "Your sign-in code is {{code}}. It expires in 10 minutes.\n\nKode masuk Anda: {{code}}. Berlaku 10 menit.\n\nIf you did not ask for this code, ignore this email." },
    { "usageType": "Register", "contentType": "text/plain",
      "subject": "Your PPI Irlandia code",
      "content": "Your code is {{code}}. It expires in 10 minutes.\n\nKode Anda: {{code}}. Berlaku 10 menit." },
    { "usageType": "ForgotPassword", "contentType": "text/plain",
      "subject": "Your PPI Irlandia code",
      "content": "Your code is {{code}}. It expires in 10 minutes.\n\nKode Anda: {{code}}. Berlaku 10 menit." },
    { "usageType": "Generic", "contentType": "text/plain",
      "subject": "Your PPI Irlandia code",
      "content": "Your code is {{code}}. It expires in 10 minutes.\n\nKode Anda: {{code}}. Berlaku 10 menit." }
  ]
}
```

- `requireTLS: true` on port 587: never send without STARTTLS (same as 2FAuth).
- **Never** set `logger` or `debug` to `true`. They write the SMTP
  conversation, with recipient addresses, to Cloud Logging.
- Logto insists on all four templates. Members do not get these: the HTML
  code emails from the repo come first ([part 4](#4-the-code-emails)).
  These plain-text ones are the backup, used only if the repo's templates
  were deleted in Logto. Keep them plain text, without links.
- Use **Send test email** with an IT team address, not a member's.

The Brevo SMTP login above is an account identifier, not a secret (same as
for 2FAuth). Brevo keeps 1 month of sending logs ([data-map.md](data-map.md)).

## 3. Sign in by email code, no passwords

Admin console > **Sign-in experience** > **Sign-up and sign-in**:

- **Sign-up identifier**: Email address. **Create your password**: off.
  **Verify at sign-up**: on.
- **Sign-in identifier**: Email address, with **Verification code** only.
  Remove Username and Password.
- No social sign-in or enterprise SSO connectors.

Save. Then check the sign-in mode. Before `config/logto.yaml` opens
sign-up it prints `"signInMode":"SignIn"` (`setup.sql`); after the
`sso-config` run that opens it, `"signInMode":"SignInAndRegister"`:

```sh
curl -s https://sso.ppiirlandia.com/api/.well-known/sign-in-exp | grep -o '"signInMode":"[^"]*"'
```

The sign-in identifier must keep **Verification code** on: with sign-up by
code and no password, Logto needs it. `config/logto.yaml` sets the sign-up
part (email, code, no password) and the code screen text B3; the sign-in
methods and this connector stay here.

## 4. Adding members (later, after the blockers)

Members come in three ways: the KPU import tool (IT lead, MEM-13), self
sign-up once `config/logto.yaml` opens it (no role until IT verifies,
MEM-14), or an admin (console > **Users** > **Add user**, email address only). Logto may show a generated password for
the new user: **close it without copying**. It is never used, because
password sign-in is off.

Until the blockers in the [README](../README.md#blockers-before-any-real-member-data)
are cleared, add test accounts only, with IT team addresses.

## 4. The code emails

Every email with a one-time code is HTML from this repo:
[`config/email-templates.mjs`](../config/email-templates.mjs), sent to
Logto by the `sso-config` workflow (`emailTemplates` in
[`config/logto.yaml`](../config/logto.yaml),
[settings-as-code.md](settings-as-code.md)). Wording approved by the IT
lead (task #design); do not change a text without that approval.

- **Look:** Blast Mail's "Opsi 3": the gold band with the ochre edge, the
  official logo and the full PPI name, a cream card, a dark version, the
  code large in Courier Prime. No links at all: members learn that a code
  email never asks them to click anything.
- **One email, both languages:** the full Indonesian text first (heading
  `Kode OTP Anda`, the code, the notes, the sign-off), a thin line, then the
  full English text (heading `Your OTP code`, the same code again), then one
  footer in both languages. Subject `Kode OTP PPI Irlandia Anda`. Logto puts
  the code in every `{{code}}`, so both code boxes show the same code.
- **Three templates:** `SignIn` (signing in), `Register` (creating an
  account) and `Generic` (confirming a change to the account). Logto looks
  for a template in the member's language, then the same type in the sign-in
  page's fallback language, then `Generic` in the fallback language, and
  only then uses the connector's plain-text templates above. The script
  stores the three under the fallback language, so they reach every member,
  and every other code email (adding or changing a sign-in email, confirming
  it is you before a change, **Send test email** in the console) gets
  `Generic`.
- **Logo:** `assets/brand/ppi-logo-main-email.png` (the same PNG Blast Mail
  uses), served by the SSO itself at
  `https://sso.ppiirlandia.com/ppi/brand/ppi-logo-main-email.png`
  ([branding.md](branding.md#files-as-settings)). The release run deploys the
  SSO before it applies `logto.yaml`, so the address works before the first
  email uses it. An email app that loads images asks our own site for it,
  as a browser does for the sign-in page; Cloud Run request logs are not
  kept ([data-map.md](data-map.md)).
- **Brevo tracking:** Brevo can count opens and clicks only in HTML emails,
  so with these emails it now records whether a code email was opened (there
  are no links to click). Privacy notice v1.10 part 5 already says this for
  sign-in codes, and PPI looks only at totals in Brevo
  ([data-map.md](data-map.md), Brevo).
- **Checked in CI:** `npm test` in `config/` checks every text word for word,
  the order (Indonesian, line, English, footer), one `{{code}}` per
  language, no links and the logo; the end-to-end tests store
  them in a real Logto 1.47, then ask for a sign-in code and a Generic code
  through a mail catcher inside the test container and check that each email
  is the stored template with the real code in both places (`tests/test_sso.py`,
  test_72 and test_79a).
