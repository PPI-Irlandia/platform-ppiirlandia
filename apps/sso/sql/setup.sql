-- PPI Irlandia SSO: one-time settings for the member sign-in (tenant "default").
-- Run as role logto, after the first start of ppi-ie-sso created the tables and
-- BEFORE the sign-in service is made public (docs/setup.md, step 5):
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 \
--     -v privacy_url=https://sso.ppiirlandia.com/ppi/privacy -f apps/sso/sql/setup.sql
--
-- 1. Turns member self-registration OFF (Logto's default is ON): only admins
--    create member accounts.
-- 2. Links the privacy notice page from the sign-in page.
-- Safe to run again.

\set ON_ERROR_STOP on

\if :{?privacy_url}
\else
  \echo 'Give the privacy page address: -v privacy_url=https://sso.ppiirlandia.com/ppi/privacy'
  select 1 / 0 as missing_privacy_url;
\endif

select set_config('ppi.privacy_url', :'privacy_url', false);

begin;

do $$
begin
  if current_setting('ppi.privacy_url') !~ '^https?://[^/@\s]+/ppi/privacy$' then
    raise exception 'privacy_url must look like https://<sign-in host>/ppi/privacy';
  end if;
end $$;

update public.sign_in_experiences
   set sign_in_mode = 'SignIn',
       privacy_policy_url = current_setting('ppi.privacy_url')
 where tenant_id = 'default'
   and id = 'default';

do $$
begin
  if not exists (
    select 1
      from public.sign_in_experiences
     where tenant_id = 'default'
       and id = 'default'
       and sign_in_mode = 'SignIn'
       and privacy_policy_url = current_setting('ppi.privacy_url')
  ) then
    raise exception 'member sign-in settings were not changed; is this the right database?';
  end if;
end $$;

commit;

\echo 'Done: member self-registration is off and the privacy page is linked.'
