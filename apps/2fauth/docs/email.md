# Email (Brevo)

2FAuth sends email for password resets (sent by an admin) and the admin's
test email. Nothing else.

## Settings

| Setting | Value | Where |
| --- | --- | --- |
| Server | `smtp-relay.brevo.com:587`, STARTTLS required (`require_tls=true`) | `deploy/env.yaml` (`MAIL_URL`) |
| Certificate check | on (`MAIL_VERIFY_SSL_PEER=true`) | `deploy/env.yaml` |
| From | `PPI Irlandia <noreply@ppiirlandia.com>` | `deploy/env.yaml` |
| SMTP login | `MAIL_USERNAME` (not a secret: useless without the SMTP key) | `deploy/env.yaml` |
| SMTP key | `MAIL_PASSWORD` | Secret Manager (`ppi-ie-2fauth-config`, JSON key `mailPassword`) |

`ppiirlandia.com` is authenticated in Brevo and the sender exists.

CI checks that mail is **never** sent without TLS: the production mail
settings, pointed at a server that offers no STARTTLS, refuse to send, while
the same server without `require_tls` accepts (`T05PasskeyOnly`,
`tests/php/mail_tls_check.php`). It also checks the From address and that the
reset link uses `https://2fa.ppiirlandia.com`.

## Brevo account settings

| Setting | Choice |
| --- | --- |
| Click tracking | Cannot be turned off on our plan. Set to **anonymous** tracking. |
| Open tracking | Anonymous |
| Stored copies of messages (previews) | **Off** |
| Log retention | **1 month** |

## Residual risk (accepted, recorded)

Because click tracking cannot be turned off, Brevo rewrites the links in our
emails to go through its own redirect. For a password reset this means:

- Brevo's systems see the full reset link, which contains a one-time token
  **and the user's email address** (2FAuth puts the email in the link).
- Brevo keeps its logs for 1 month. The link itself expires after 60 minutes
  and works only once.
- Anyone at Brevo, or anyone who breaks into Brevo, who uses the link within
  60 minutes before the user could set a new password. Completing a reset
  also signs the person in once, **even if the user has "passkey only" on**
  (upstream 2FAuth behaviour). After that, "passkey only" still blocks
  password sign-in.
- The user would notice: their own link would no longer work.

Mitigations in place:

- Only admins can send reset links. The self-service routes are blocked
  (`/user/password/lost`, `/webauthn/lost`, `/webauthn/recover` return 403).
- Admins send a reset only after confirming the user's identity, and tell
  the user to use it at once.
- Links expire after 60 minutes, single use. Expired tokens are deleted from
  the database at every start.
- `Referrer-Policy: no-referrer` on every page, so the link is not passed on
  to other sites.
- Every user turns on "passkey only" ([setup.md](setup.md), section 5).
- Brevo is an EU processor under a data processing agreement; listed in
  [data-map.md](data-map.md).

GDPR-07 ("no personal data in URLs"): the email in the reset link comes from
upstream 2FAuth and cannot be removed without changing its code. It is
accepted as a recorded exception in
[`GUARDRAIL-EXCEPTIONS.md`](../../../GUARDRAIL-EXCEPTIONS.md) (approved by
adityaldy, 2026-12-17, review by 2027-06-30), on the conditions listed
there, including the required Cloud Run request log exclusion
([setup.md](setup.md), section 3 step 5).

## Changing provider

Use an EU-hosted SMTP provider with a data processing agreement and click
tracking turned off if possible. Change `MAIL_URL` (keep
`require_tls=true`) and `MAIL_USERNAME` in `deploy/env.yaml`, add a new
version of `ppi-ie-2fauth-config` with only `mailPassword` changed (see
[setup.md](setup.md#secrets-secret-manager)) and pin it in `deploy/secrets.txt`,
update [data-map.md](data-map.md),
then send the admin test email from the admin settings.
