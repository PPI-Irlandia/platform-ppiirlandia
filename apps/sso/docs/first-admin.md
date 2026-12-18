# First admin account

The admin console (`ppi-ie-sso-admin`) lets whoever registers first become
the admin. Do this right after [setup.md](setup.md) step 6, on an address
that IAP protects (setup.md step 3 checks). After the first account exists,
Logto closes registration on the console by itself.

## Limits of Logto OSS (version 1.47)

- **One console account.** Inviting more console members needs a paid
  Logto licence. The IT lead owns the account. Never share its password,
  authenticator or backup codes. A second person gets access only through a
  reviewed change (paid licence, or a handover that resets the password and
  MFA).
- **"Require MFA for console members"** is also a paid licence switch. See
  [Admin MFA](#admin-mfa) for what we can do without it.
- IAP stays the first lock either way: only the Google accounts on its allow
  list reach the console at all.

## Steps

1. In a browser, open `ADMIN_ENDPOINT` + `/console` (now
   `https://super-sso.ppiirlandia.com/console`). Sign in to Google when IAP
   asks.
2. Logto shows its welcome page. Choose **Create account**.
3. Username: something that is not a person's name, for example
   `ppi-it-admin`. Password: at least 16 random characters from a password
   manager. Logto checks it against known leaked passwords (see
   [data-map.md](data-map.md), "Have I Been Pwned").
4. Finish the short onboarding questions with neutral answers. Skip any that
   ask for personal details.
5. Check registration is closed: open the console address in a private window
   (through IAP). There must be no "Create account".
6. Admin MFA: see the next section.
7. Turn on two-step verification for every Google account on the IAP allow
   list (Google account > Security > 2-Step Verification).

## Admin MFA

Logto's admin tenant already has three MFA methods switched on (authenticator
app, passkey, backup codes) but its policy is "never ask". Two ways forward;
**the IT lead picks one** before real member data is imported:

| | A. SQL policy (prepared) | B. Google only |
| --- | --- | --- |
| How | [`sql/admin-mfa.sql`](../sql/admin-mfa.sql) sets the admin tenant's MFA policy to required | No Logto MFA. IAP plus Google 2-Step Verification is the second factor |
| Logto asks for a code | ✓ | — |
| Uses a paid Logto feature | — | — |
| Same as Logto's paid switch | Similar result by another route | — |
| Lock-out risk | Yes, see recovery below | — |

Option A uses only Logto's open-source code (MPL-2.0), but it reaches what
Logto sells as a licensed feature by a side route. That is a judgement call
for the IT lead, not for this repo.

### Option A steps

```sh
read -rs DB_URL && export DB_URL   # logto, sslmode=verify-full&sslrootcert=system
psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/admin-mfa.sql
```

It refuses to run before the first admin exists. Then:

1. Sign out of the console and sign in again.
2. Logto asks you to set up an authenticator app (or a passkey). Scan the
   code with an authenticator app on your phone.
3. Logto shows **backup codes**. Store them in the IT password manager, never
   in chat, email or this repo.
4. Sign out and in once more to check it asks for the code.

### Recovery (option A)

If the admin loses the phone and the backup codes, someone with the `logto`
database password clears the admin's MFA, then the admin sets it up again at
the next sign-in:

```sql
update public.users set mfa_verifications = '[]'::jsonb
 where tenant_id = 'admin' and username = 'ppi-it-admin';
```

Record who did it and why in the IT log.

## What the admin console must never be used for (until the blockers are cleared)

- Importing or typing in real member data.
- Turning member self-registration back on.
- Adding social sign-in or other identity providers (that changes the data map).
