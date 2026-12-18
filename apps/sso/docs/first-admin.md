# First admin account

The admin console (`ppi-ie-sso-admin`) lets whoever registers first become
the admin. Do this right after [setup.md](setup.md) step 6, on an address
that IAP protects (setup.md step 3 checks). After the first account exists,
Logto closes registration on the console by itself.

## Limits of Logto OSS (version 1.47)

- **One console account.** Inviting more console members needs a paid
  Logto licence. The IT lead owns the account. Never share its password.
  A second person gets access only through a reviewed change (paid licence,
  or a handover that resets the password).
- **"Require MFA for console members"** is also a paid licence switch. We do
  not use Logto MFA on the console at all (see [Admin MFA](#admin-mfa)).

## Steps

1. Turn on 2-Step Verification for every Google account on the IAP allow
   list (Google account > Security > 2-Step Verification) **before** anyone
   opens the console. See [Admin MFA](#admin-mfa).
2. In a browser, open `ADMIN_ENDPOINT` + `/console` (now
   `https://super-sso.ppiirlandia.com/console`). Sign in to Google when IAP
   asks.
3. Logto shows its welcome page. Choose **Create account**.
4. Username: something that is not a person's name, for example
   `ppi-it-admin`. Password: at least 16 random characters from a password
   manager. Logto checks it against known leaked passwords (see
   [data-map.md](data-map.md), "Have I Been Pwned").
5. Finish the short onboarding questions with neutral answers. Skip any that
   ask for personal details.
6. Check registration is closed: open the console address in a private window
   (through IAP). There must be no "Create account".

## Admin MFA

**Decided (IT lead, 2026-12-18): IAP + Google 2-Step Verification.** No
Logto MFA on the admin console.

- **First factor:** IAP. Only Google accounts on the IAP allow list of
  `ppi-ie-sso-admin` reach the console at all.
- **Second factor:** Google 2-Step Verification, **required** on every
  allow-listed Google account. An account without it must not be on the
  allow list.
- **Then** the Logto console password.

Rules:

- Before adding a Google account to the IAP allow list, check it has 2-Step
  Verification on. For accounts in a Google Workspace we manage, enforce it
  in the Workspace admin console (Security > 2-Step Verification).
- Review the allow list at each IT handover and remove people who left.
- Logto's admin tenant has MFA methods switched on but its policy is "never
  ask"; leave it that way. Do not change MFA settings in the admin tenant's
  database.

## What the admin console must never be used for (until the blockers are cleared)

- Importing or typing in real member data.
- Turning member self-registration back on.
- Adding social sign-in or other identity providers (that changes the data map).
