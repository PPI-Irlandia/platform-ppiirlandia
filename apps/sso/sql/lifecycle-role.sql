-- PPI Irlandia SSO: the limited role of the daily lifecycle job
-- (tools/lifecycle, workflow sso-lifecycle). Data model and rules:
-- docs/member-data.md sections 3 and 5 (MEM-07 to MEM-11).
--
-- Run as role logto (the owner of Logto's tables), by the admin session, with
-- psql, NOT in the Neon console (roles made there get neon_superuser powers),
-- AFTER ppi-members.sql (it needs the ppi tables):
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/lifecycle-role.sql
--
-- The role gets a random throwaway password made inside the database, so no
-- password is typed, sent or logged. The admin session then resets it in the
-- Neon console (Roles > ppi_lifecycle > Reset password) and puts the
-- connection string only into the GitHub secret SSO_LIFECYCLE_DB_URL
-- (docs/setup.md step 8b).
--
-- What the role can do, and nothing else:
--   ppi.members             read, add, change (no delete: a row goes with
--                           its Logto account, on delete cascade)
--   ppi.member_emails       read, add, change, delete
--   ppi.member_corrections  read, add, change, delete (30 days after IT decided)
--   ppi.member_consents     read, add (the official record is never changed)
--   ppi.member_stats        add only (it never reads the statistics)
-- No right on Logto's own tables, no truncate, cannot run ppi.purge_expired()
-- or the import tool's functions, not a member of any role.
--
-- Safe to run again: the grants and checks are applied again, and an existing
-- role keeps its password.

\set ON_ERROR_STOP on

do $$
begin
  if to_regclass('ppi.members') is null then
    raise exception 'Run ppi-members.sql first: the ppi tables are missing';
  end if;
  if exists (select 1 from pg_roles where rolname = 'ppi_lifecycle') then
    raise notice 'Role ppi_lifecycle exists; keeping its password.';
  else
    execute format(
      'create role ppi_lifecycle login password %L nosuperuser nocreatedb nocreaterole noinherit nobypassrls noreplication connection limit 2',
      'Tmp-' || replace(gen_random_uuid()::text, '-', '') || '-' || upper(replace(gen_random_uuid()::text, '-', ''))
    );
  end if;
end $$;

alter role ppi_lifecycle set statement_timeout = '60s';
alter role ppi_lifecycle set search_path = pg_catalog;

begin;

revoke all on all tables in schema ppi from ppi_lifecycle;
revoke all on all sequences in schema ppi from ppi_lifecycle;
revoke all on all functions in schema ppi from ppi_lifecycle;

grant usage on schema ppi to ppi_lifecycle;
grant select, insert, update on ppi.members to ppi_lifecycle;
grant select, insert, update, delete on ppi.member_emails to ppi_lifecycle;
grant select, insert, update, delete on ppi.member_corrections to ppi_lifecycle;
grant select, insert on ppi.member_consents to ppi_lifecycle;
grant insert on ppi.member_stats to ppi_lifecycle;

-- Checks: the role must stay this small.
do $$
declare
  r pg_roles%rowtype;
begin
  select * into r from pg_roles where rolname = 'ppi_lifecycle';
  if r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolbypassrls or r.rolreplication or r.rolinherit then
    raise exception 'ppi_lifecycle has more powers than it should';
  end if;
  if r.rolconnlimit <> 2 then
    raise exception 'ppi_lifecycle must have a connection limit of 2';
  end if;
  if exists (select 1 from pg_auth_members m where m.member = r.oid) then
    raise exception 'ppi_lifecycle must not be a member of any role';
  end if;
  if exists (
    select 1 from information_schema.role_table_grants
     where grantee = 'ppi_lifecycle'
       and not (table_schema = 'ppi' and table_name in ('members', 'member_emails', 'member_corrections', 'member_consents', 'member_stats'))
  ) then
    raise exception 'ppi_lifecycle has rights on a table outside the five ppi tables';
  end if;
  if exists (
    select 1 from information_schema.role_table_grants
     where grantee = 'ppi_lifecycle'
       and (privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER')
            or (table_name = 'member_consents' and privilege_type in ('UPDATE', 'DELETE'))
            or (table_name = 'member_stats' and privilege_type <> 'INSERT')
            or (table_name = 'members' and privilege_type = 'DELETE'))
  ) then
    raise exception 'ppi_lifecycle has a right it must not have';
  end if;
  -- Also counts rights given to PUBLIC, which the view above does not list.
  if exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'v', 'm', 'p', 'f')
       and has_table_privilege('ppi_lifecycle', c.oid, 'select, insert, update, delete, truncate')
  ) then
    raise exception 'ppi_lifecycle can reach Logto tables directly';
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'ppi' and has_function_privilege('ppi_lifecycle', p.oid, 'execute')
  ) then
    raise exception 'ppi_lifecycle must not run the ppi functions (clean-up, import)';
  end if;
end $$;

commit;

\echo 'Done: ppi_lifecycle can use the ppi member tables as the lifecycle job needs, and nothing else.'
