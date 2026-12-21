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
- Logto insists on all four templates. Members only get `SignIn` (and
  `Generic` for some account changes). Plain text only: no tracking pixels
  or links in the email.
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
