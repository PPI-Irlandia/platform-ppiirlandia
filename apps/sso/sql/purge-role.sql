-- PPI Irlandia SSO: the limited database role for the daily clean-up job
-- (.github/workflows/sso-log-purge.yml).
--
-- Run ONCE as role logto (the owner of Logto's tables), by the admin session,
-- with psql, NOT in the Neon console: roles made in the Neon console get
-- neon_superuser powers.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/purge-role.sql
--
-- The role gets a random throwaway password made inside the database, so no
-- password is typed, sent or logged. Then the admin session resets it in the
-- Neon console (Roles > logto_purge > Reset password) or with
-- `neon roles reset-password logto_purge`, and puts the resulting connection
-- string in the GitHub environment secret SSO_PURGE_DB_URL only
-- (docs/setup.md, step 8). Neon does not accept \password (hashed).

-- What the role can do: run ppi.purge_expired() and nothing else. It cannot
-- read or change any table. The function runs with the owner's rights and
-- deletes only:
--   - webhook calls, at every run                  (public.logs, keys
--     TriggerHook.*): Logto keeps each call's request body, the whole
--     account (name, email, phone, custom data), so they are kept at most
--     until the next daily run (about 1 day)
--   - activity logs older than 30 days             (public.logs)
--   - one-time email codes older than 1 day        (public.passcodes, valid 10 minutes)
--   - sign-in sessions/tokens expired over 1 day   (public.oidc_model_instances)
--   - "other": per-session sign-in data whose session is gone, expired
--     verification records and one-time tokens, rate-limit records (hashed
--     email) over 1 day old, daily active user records over 90 days old, and
--     old tree handles whose 90 days are over (tree.names, once tree.sql
--     made it; privacy notice v1.8 section 6).
-- Logto never deletes any of these itself. Retention: docs/data-map.md and
-- the GDPR-07 exception in GUARDRAIL-EXCEPTIONS.md (logs: 30 days; webhook
-- calls: about 1 day). Logto's console can resend a webhook call only while
-- its log row exists, so only on the day it was made.
--
-- Safe to run again: it updates the function and checks the role again, and
-- never changes an existing role's password.

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'logto_purge') then
    raise notice 'Role logto_purge exists; keeping its password.';
  else
    execute format(
      'create role logto_purge login password %L nosuperuser nocreatedb nocreaterole noinherit nobypassrls noreplication connection limit 2',
      'Tmp-' || replace(gen_random_uuid()::text, '-', '') || '-' || upper(replace(gen_random_uuid()::text, '-', ''))
    );
  end if;
end $$;

alter role logto_purge set statement_timeout = '60s';
alter role logto_purge set search_path = pg_catalog;

begin;

create schema if not exists ppi;
revoke all on schema ppi from public;

-- Dropped first: the result columns may change between versions.
drop function if exists ppi.purge_expired();

create function ppi.purge_expired(
  out logs_deleted bigint,
  out codes_deleted bigint,
  out sessions_deleted bigint,
  out other_deleted bigint
)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  n bigint;
begin
  -- Webhook calls carry the whole account (Logto 1.47 writes one row per call,
  -- key 'TriggerHook.<event>', with payload.hookRequest.body). All of them go,
  -- whatever their age; counted with the other logs.
  delete from public.logs where starts_with(key, 'TriggerHook.');
  get diagnostics logs_deleted = row_count;

  delete from public.logs where created_at < now() - interval '30 days';
  get diagnostics n = row_count;
  logs_deleted := logs_deleted + n;

  delete from public.passcodes where created_at < now() - interval '1 day';
  get diagnostics codes_deleted = row_count;

  delete from public.oidc_model_instances where expires_at < now() - interval '1 day';
  get diagnostics sessions_deleted = row_count;

  other_deleted := 0;

  -- Logto removes these when a member signs out, not when a session expires.
  delete from public.oidc_session_extensions e
   where e.updated_at < now() - interval '1 day'
     and not exists (
       select 1 from public.oidc_model_instances s
        where s.tenant_id = e.tenant_id
          and s.model_name = 'Session'
          and s.payload_uid = e.session_uid
     );
  get diagnostics n = row_count;
  other_deleted := other_deleted + n;

  delete from public.verification_records where expires_at < now() - interval '1 day';
  get diagnostics n = row_count;
  other_deleted := other_deleted + n;

  delete from public.one_time_tokens where expires_at < now() - interval '1 day';
  get diagnostics n = row_count;
  other_deleted := other_deleted + n;

  -- Rate limits and lock-outs, keyed by a hash of the email. Kept while a
  -- lock-out is still running.
  delete from public.sentinel_activities
   where created_at < now() - interval '1 day'
     and decision_expires_at < now() - interval '1 day';
  get diagnostics n = row_count;
  other_deleted := other_deleted + n;

  delete from public.daily_active_users where date < now() - interval '90 days';
  get diagnostics n = row_count;
  other_deleted := other_deleted + n;

  -- A member's previous tree handle is blocked for 90 days after a change
  -- (apps/sso/sql/tree.sql), then deleted. The tree app already treats it as
  -- free when the time is over; this removes the row and its account ID.
  if to_regclass('tree.names') is not null then
    delete from tree.names where kind = 'old' and blocked_until <= now();
    get diagnostics n = row_count;
    other_deleted := other_deleted + n;
  end if;
end;
$$;

comment on function ppi.purge_expired() is
  'PPI Irlandia: deletes webhook call logs (TriggerHook.*) at every run, other logs > 30 days, email codes > 1 day, sessions expired > 1 day, related sign-in records and old tree handles after their 90 days. apps/sso/sql/purge-role.sql';

revoke all on function ppi.purge_expired() from public;
grant usage on schema ppi to logto_purge;
grant execute on function ppi.purge_expired() to logto_purge;

-- Checks: the role must stay this small.
do $$
declare
  r pg_roles%rowtype;
begin
  select * into r from pg_roles where rolname = 'logto_purge';
  if r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolbypassrls or r.rolreplication then
    raise exception 'logto_purge has more powers than it should';
  end if;
  if exists (select 1 from pg_auth_members m join pg_roles g on g.oid = m.roleid where m.member = r.oid) then
    raise exception 'logto_purge must not be a member of any role';
  end if;
  if exists (
    select 1 from information_schema.role_table_grants where grantee = 'logto_purge'
  ) then
    raise exception 'logto_purge must not have table rights';
  end if;
  if has_table_privilege('logto_purge', 'public.users', 'select')
     or has_table_privilege('logto_purge', 'public.logs', 'select')
     or has_table_privilege('logto_purge', 'public.logs', 'delete') then
    raise exception 'logto_purge can reach Logto tables directly';
  end if;
end $$;

commit;

\echo 'Done: logto_purge can run ppi.purge_expired() and nothing else.'
