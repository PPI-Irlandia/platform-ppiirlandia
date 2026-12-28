-- PPI Irlandia SSO: the read-only role of the daily backup job
-- (backup/backup.sh, workflow sso-backup, docs/backup-restore.md).
--
-- Run as role logto (the owner of Logto's tables), by the admin session, with
-- psql, NOT in the Neon console (roles made there get neon_superuser powers,
-- which can change every table), AFTER ppi-members.sql, shortlink.sql,
-- tree.sql, blast.sql, artikel.sql and jastip.sql (run it again after
-- shortlink.sql, tree.sql, blast.sql, artikel.sql or jastip.sql made their
-- schema, or the backup stops: it cannot read their tables):
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/backup-role.sql
--
-- The role gets a random throwaway password made inside the database, so no
-- password is typed, sent or logged. The admin session then resets it in the
-- Neon console (Roles > ppi_sso_backup > Reset password) and puts the
-- connection string only into the GitHub secret SSO_BACKUP_DB_URL
-- (docs/setup.md step 8c).
--
-- Why BYPASSRLS: every Logto table has row-level security with a
-- "restrictive" rule that shows a role only the rows of the tenant whose
-- db_user it is (Logto's packages/schemas/tables/_after_each.sql). Only the
-- table owner (logto) sees everything. Without BYPASSRLS a backup role sees
-- no rows of either tenant, and pg_dump stops. BYPASSRLS only skips those
-- filters; it gives no right to change anything. Only a role that has
-- BYPASSRLS itself can give it; on Neon the logto role has it (checked by
-- the admin session, 2026-12-22).
--
-- What the role can do, and nothing else:
--   read every table and sequence in the schemas public (Logto, both
--   tenants), ppi (member tables), shortlink (short links, once
--   shortlink.sql made it), tree (tree pages, once tree.sql made it), blast
--   (Blast Mail, once blast.sql made it), artikel (Tulis Artikel, once
--   artikel.sql made it) and jastip (Jastip Market, once jastip.sql made
--   it), now and after Logto updates.
-- It cannot change, create or delete anything, cannot run the ppi
-- functions, is not a member of any role, and every transaction it starts
-- is read-only.
--
-- Safe to run again: the grants and checks are applied again, and an existing
-- role keeps its password.

\set ON_ERROR_STOP on

do $$
begin
  if to_regclass('public.tenants') is null then
    raise exception 'Logto''s tables are missing: start the sign-in service once first';
  end if;
  if not exists (
    select 1 from pg_tables where schemaname = 'public' and tablename = 'tenants' and tableowner = current_user
  ) then
    raise exception 'Run this file as role logto, the owner of Logto''s tables';
  end if;
  if to_regclass('ppi.members') is null then
    raise exception 'Run ppi-members.sql first: the ppi tables are missing';
  end if;
  if exists (select 1 from pg_roles where rolname = 'ppi_sso_backup') then
    raise notice 'Role ppi_sso_backup exists; keeping its password.';
  else
    if not (select rolbypassrls from pg_roles where rolname = current_user) then
      raise exception 'Role % has no BYPASSRLS, so it cannot give it to ppi_sso_backup (docs/backup-restore.md)', current_user;
    end if;
    execute format(
      'create role ppi_sso_backup login password %L nosuperuser nocreatedb nocreaterole noinherit bypassrls noreplication connection limit 2',
      'Tmp-' || replace(gen_random_uuid()::text, '-', '') || '-' || upper(replace(gen_random_uuid()::text, '-', ''))
    );
  end if;
end $$;

-- A second lock: even a mistaken grant could not be used to write.
alter role ppi_sso_backup set default_transaction_read_only = on;
alter role ppi_sso_backup set statement_timeout = '15min';
alter role ppi_sso_backup set search_path = pg_catalog;

begin;

-- Every role can usually connect already (PUBLIC); grant it only if not.
do $$
begin
  if not has_database_privilege('ppi_sso_backup', current_database(), 'connect') then
    execute format('grant connect on database %I to ppi_sso_backup', current_database());
  end if;
end $$;

revoke all on all tables in schema public, ppi from ppi_sso_backup;
revoke all on all sequences in schema public, ppi from ppi_sso_backup;
revoke all on all functions in schema public, ppi from ppi_sso_backup;

grant usage on schema public, ppi to ppi_sso_backup;
grant select on all tables in schema public, ppi to ppi_sso_backup;
grant select on all sequences in schema public, ppi to ppi_sso_backup;

-- Tables that Logto updates or ppi-members.sql add later (made by logto).
alter default privileges in schema public, ppi grant select on tables to ppi_sso_backup;
alter default privileges in schema public, ppi grant select on sequences to ppi_sso_backup;

-- The short links (shortlink.sql), when that schema exists.
do $$
begin
  if to_regnamespace('shortlink') is not null then
    revoke all on all tables in schema shortlink from ppi_sso_backup;
    revoke all on all sequences in schema shortlink from ppi_sso_backup;
    revoke all on all functions in schema shortlink from ppi_sso_backup;
    grant usage on schema shortlink to ppi_sso_backup;
    grant select on all tables in schema shortlink to ppi_sso_backup;
    grant select on all sequences in schema shortlink to ppi_sso_backup;
    alter default privileges in schema shortlink grant select on tables to ppi_sso_backup;
    alter default privileges in schema shortlink grant select on sequences to ppi_sso_backup;
  end if;
end $$;

-- The tree pages (tree.sql), when that schema exists.
do $$
begin
  if to_regnamespace('tree') is not null then
    revoke all on all tables in schema tree from ppi_sso_backup;
    revoke all on all sequences in schema tree from ppi_sso_backup;
    revoke all on all functions in schema tree from ppi_sso_backup;
    grant usage on schema tree to ppi_sso_backup;
    grant select on all tables in schema tree to ppi_sso_backup;
    grant select on all sequences in schema tree to ppi_sso_backup;
    alter default privileges in schema tree grant select on tables to ppi_sso_backup;
    alter default privileges in schema tree grant select on sequences to ppi_sso_backup;
  end if;
end $$;

-- Blast Mail (blast.sql), when that schema exists. The backup keeps what the
-- tables hold on the day (addresses for at most 30 days, docs/backup-restore.md).
do $$
begin
  if to_regnamespace('blast') is not null then
    revoke all on all tables in schema blast from ppi_sso_backup;
    revoke all on all sequences in schema blast from ppi_sso_backup;
    revoke all on all functions in schema blast from ppi_sso_backup;
    grant usage on schema blast to ppi_sso_backup;
    grant select on all tables in schema blast to ppi_sso_backup;
    grant select on all sequences in schema blast to ppi_sso_backup;
    alter default privileges in schema blast grant select on tables to ppi_sso_backup;
    alter default privileges in schema blast grant select on sequences to ppi_sso_backup;
  end if;
end $$;

-- Tulis Artikel (artikel.sql), when that schema exists. The photos are in the
-- bucket ppi-ie-artikel-images, not in the database, so the backup holds
-- the article texts and the names of the photo files only.
do $$
begin
  if to_regnamespace('artikel') is not null then
    revoke all on all tables in schema artikel from ppi_sso_backup;
    revoke all on all sequences in schema artikel from ppi_sso_backup;
    revoke all on all functions in schema artikel from ppi_sso_backup;
    grant usage on schema artikel to ppi_sso_backup;
    grant select on all tables in schema artikel to ppi_sso_backup;
    grant select on all sequences in schema artikel to ppi_sso_backup;
    alter default privileges in schema artikel grant select on tables to ppi_sso_backup;
    alter default privileges in schema artikel grant select on sequences to ppi_sso_backup;
  end if;
end $$;

-- Jastip Market (jastip.sql), when that schema exists: the posts, contacts,
-- change and review logs, reports and daily contact counts.
do $$
begin
  if to_regnamespace('jastip') is not null then
    revoke all on all tables in schema jastip from ppi_sso_backup;
    revoke all on all sequences in schema jastip from ppi_sso_backup;
    revoke all on all functions in schema jastip from ppi_sso_backup;
    grant usage on schema jastip to ppi_sso_backup;
    grant select on all tables in schema jastip to ppi_sso_backup;
    grant select on all sequences in schema jastip to ppi_sso_backup;
    alter default privileges in schema jastip grant select on tables to ppi_sso_backup;
    alter default privileges in schema jastip grant select on sequences to ppi_sso_backup;
  end if;
end $$;

-- Checks: read everything, change nothing.
do $$
declare
  r pg_roles%rowtype;
  problem text;
begin
  select * into r from pg_roles where rolname = 'ppi_sso_backup';
  if not r.rolcanlogin then
    raise exception 'ppi_sso_backup cannot log in';
  end if;
  if r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolreplication or r.rolinherit then
    raise exception 'ppi_sso_backup has more powers than it should (only LOGIN and BYPASSRLS are allowed)';
  end if;
  if not r.rolbypassrls then
    raise exception 'ppi_sso_backup has no BYPASSRLS: the backup would miss rows of both tenants';
  end if;
  if r.rolconnlimit <> 2 then
    raise exception 'ppi_sso_backup must have a connection limit of 2';
  end if;
  if exists (select 1 from pg_auth_members m where m.member = r.oid) then
    raise exception 'ppi_sso_backup must not be a member of any role';
  end if;
  if not exists (
    select 1 from pg_db_role_setting s
     where s.setrole = r.oid and s.setdatabase = 0
       and 'default_transaction_read_only=on' = any (s.setconfig)
  ) then
    raise exception 'ppi_sso_backup must start every transaction read-only';
  end if;

  -- Also counts rights given to PUBLIC.
  select string_agg(n.nspname || '.' || c.relname, ', ' order by n.nspname, c.relname) into problem
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
     and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and has_table_privilege('ppi_sso_backup', c.oid, 'insert, update, delete, truncate, references, trigger');
  if problem is not null then
    raise exception 'ppi_sso_backup can change these tables: %', problem;
  end if;

  -- case: has_sequence_privilege fails on anything that is not a sequence.
  select string_agg(n.nspname || '.' || c.relname, ', ' order by n.nspname, c.relname) into problem
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
     and case when c.relkind = 'S' then has_sequence_privilege('ppi_sso_backup', c.oid, 'usage, update') else false end;
  if problem is not null then
    raise exception 'ppi_sso_backup can change these sequences: %', problem;
  end if;

  select string_agg(nspname, ', ' order by nspname) into problem
    from pg_namespace
   where nspname not in ('pg_catalog', 'information_schema') and nspname not like 'pg\_%'
     and has_schema_privilege('ppi_sso_backup', oid, 'create');
  if problem is not null then
    raise exception 'ppi_sso_backup can create objects in these schemas: %', problem;
  end if;

  -- A security definer function runs with its owner's rights (for example
  -- ppi.purge_expired() deletes rows).
  select string_agg(n.nspname || '.' || p.proname, ', ' order by n.nspname, p.proname) into problem
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
     and p.prosecdef and has_function_privilege('ppi_sso_backup', p.oid, 'execute');
  if problem is not null then
    raise exception 'ppi_sso_backup can run these functions that have their owner''s rights: %', problem;
  end if;

  -- pg_dump must read every table and sequence, or the backup is incomplete.
  select string_agg(n.nspname || '.' || c.relname, ', ' order by n.nspname, c.relname) into problem
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
     and c.relkind in ('r', 'p', 'S')
     and not has_table_privilege('ppi_sso_backup', c.oid, 'select');
  if problem is not null then
    raise exception 'ppi_sso_backup cannot read these tables: %', problem;
  end if;
end $$;

commit;

\echo 'Done: ppi_sso_backup can read every table (both Logto tenants, the ppi, shortlink, tree, blast, artikel and jastip schemas) and change nothing.'
