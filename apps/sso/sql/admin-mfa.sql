-- PPI Irlandia SSO: make two-step sign-in (MFA) required for admin console
-- accounts (tenant "admin"). Logto's seed turns the MFA methods on for the
-- admin tenant but never asks for them, and the console has no screen for the
-- admin tenant's settings, so this is SQL.
--
-- DECISION PENDING (docs/first-admin.md, "Admin MFA"): in Logto 1.47 the
-- console's own switch "require MFA for console members" needs a paid
-- self-hosted licence. This script reaches a similar result through the admin
-- tenant's general MFA policy instead. The IT lead decides whether to use it.
--
-- Run as role logto, right AFTER the first admin account exists
-- (docs/first-admin.md, "Admin MFA"):
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/admin-mfa.sql
--
-- Then sign out of the console and in again: Logto asks every admin to set up
-- an authenticator app (or passkey) before they get in, and offers backup codes.
-- Safe to run again.

\set ON_ERROR_STOP on

begin;

do $$
begin
  if not exists (select 1 from public.users where tenant_id = 'admin') then
    raise exception 'no admin account yet: create the first admin (docs/first-admin.md) before running this';
  end if;
end $$;

update public.sign_in_experiences
   set mfa = jsonb_set(
         jsonb_set(mfa, '{policy}', '"Mandatory"'),
         '{factors}', '["Totp", "WebAuthn", "BackupCode"]'
       )
 where tenant_id = 'admin'
   and id = 'default';

do $$
begin
  if not exists (
    select 1
      from public.sign_in_experiences
     where tenant_id = 'admin'
       and id = 'default'
       and mfa ->> 'policy' = 'Mandatory'
       and mfa -> 'factors' ? 'Totp'
  ) then
    raise exception 'admin MFA was not switched on; is this the right database?';
  end if;
end $$;

commit;

\echo 'Done: admin console accounts must now use two-step sign-in. Sign out and in again to set it up.'
