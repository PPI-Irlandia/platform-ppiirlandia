-- PPI Irlandia SSO: the limited role of the daily lifecycle job
-- (tools/lifecycle, workflow sso-lifecycle). Data model and rules:
-- docs/member-data.md sections 3 and 5 (MEM-07 to MEM-11).
--
-- Run as role logto (the owner of Logto's tables), by the admin session, with
-- psql, NOT in the Neon console (roles made there get neon_superuser powers),
-- AFTER ppi-members.sql (it needs the ppi tables), and once more after
-- it-panel.sql (for the IT change log):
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
--   ppi.it_changes          delete rows older than 1 year: reads only id and
--                           at (only when it-panel.sql made the table; before
--                           that, the job skips this step)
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
do $$
begin
  if to_regclass('ppi.it_changes') is not null then
    grant select (id, at), delete on ppi.it_changes to ppi_lifecycle;
  end if;
end $$;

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
       and not (table_schema = 'ppi' and table_name in ('members', 'member_emails', 'member_corrections', 'member_consents', 'member_stats', 'it_changes'))
  ) then
    raise exception 'ppi_lifecycle has rights on a table outside the six ppi tables';
  end if;
  if exists (
    select 1 from information_schema.role_table_grants
     where grantee = 'ppi_lifecycle'
       and (privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER')
            or (table_name = 'member_consents' and privilege_type in ('UPDATE', 'DELETE'))
            or (table_name = 'member_stats' and privilege_type <> 'INSERT')
            or (table_name = 'it_changes' and privilege_type <> 'DELETE')
            or (table_name = 'members' and privilege_type = 'DELETE'))
  ) then
    raise exception 'ppi_lifecycle has a right it must not have';
  end if;
  -- On the change log only the columns the clean-up needs (the view above
  -- does not list column rights).
  if exists (
    select 1 from information_schema.column_privileges
     where grantee = 'ppi_lifecycle' and table_schema = 'ppi' and table_name = 'it_changes'
       and not (privilege_type = 'SELECT' and column_name in ('id', 'at'))
  ) then
    raise exception 'ppi_lifecycle may only read id and at of ppi.it_changes';
  end if;
  -- The same, also through PUBLIC.
  if exists (
    select 1 from pg_attribute a
      cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(priv)
     where a.attrelid = to_regclass('ppi.it_changes') and a.attnum > 0 and not a.attisdropped
       and has_column_privilege('ppi_lifecycle', a.attrelid, a.attnum, p.priv)
       and not (p.priv = 'SELECT' and a.attname in ('id', 'at'))
  ) then
    raise exception 'ppi_lifecycle may only read id and at of ppi.it_changes';
  end if;
  -- Also counts rights given to PUBLIC, which the views above do not list.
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
