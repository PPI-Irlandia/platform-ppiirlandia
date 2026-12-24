-- PPI Irlandia SSO: the link shortener's table (shortlink.links) and its
-- limited role ppi_shortlink (apps/shortlink, s.ppiirlandia.com). Rules:
-- privacy notice v1.7 (sections 3, 5 and 6), apps/shortlink/docs/data-map.md.
--
-- Run as role logto (the owner of Logto's tables), by the admin session, with
-- psql, NOT in the Neon console (roles made there get neon_superuser powers),
-- in this order (it-panel.sql gives the IT panel its rights on the table,
-- backup-role.sql lets the backup read it):
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/shortlink.sql
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/it-panel.sql
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/backup-role.sql
--
-- The role gets a random throwaway password made inside the database, so no
-- password is typed, sent or logged. The admin session then resets it in the
-- Neon console (Roles > ppi_shortlink > Reset password) and puts the
-- connection string only into the secret ppi-ie-shortlink-config
-- (apps/shortlink/docs/setup.md).
--
-- One row per short link:
--   code        the short code (s.ppiirlandia.com/<code>), never reused
--   target      the link it opens (http/https, max. 500 characters)
--   creator_id  the Logto account that made it. Foreign key to Logto's
--               public.users: when the account is deleted, the ID is removed
--               at once (on delete set null) and the link keeps working.
--   created_at  when it was made (the daily limit counts these)
--   clicks      how often it was opened: a number only, no visitor data
--   disabled_at, disabled_reason   set by the IT panel for a misused link
--
-- A deleted link keeps only its code (notice v1.7 section 6), so the code is
-- never used again for another target: every other column becomes empty
-- (check links_tombstone). A deleted link never comes back, the target of a
-- live link never changes, and the click count only goes up (trigger
-- shortlink.links_guard).
--
-- What ppi_shortlink can do, and nothing else:
--   shortlink.links   read; add a link (code, target, creator_id only: the
--                     time and count are set by the database); change only
--                     clicks
--   shortlink.delete_link(code, creator_id)   delete one of the member's own
--                     links (keeps only the code)
-- It cannot disable or re-enable links (the IT panel's right), cannot delete
-- rows, cannot reach Logto's tables or the ppi member tables, and is not a
-- member of any role.
--
-- Safe to run again: the schema, table, index and trigger are only created
-- when missing (the functions are replaced), the grants and checks are
-- applied again, and an existing role keeps its password.

\set ON_ERROR_STOP on

do $$
begin
  if to_regclass('public.users') is null then
    raise exception 'Logto''s tables are missing: start the sign-in service once first';
  end if;
  if not exists (
    select 1 from pg_tables where schemaname = 'public' and tablename = 'users' and tableowner = current_user
  ) then
    raise exception 'Run this file as role logto, the owner of Logto''s tables';
  end if;
  if exists (select 1 from pg_roles where rolname = 'ppi_shortlink') then
    raise notice 'Role ppi_shortlink exists; keeping its password.';
  else
    execute format(
      'create role ppi_shortlink login password %L nosuperuser nocreatedb nocreaterole noinherit nobypassrls noreplication connection limit 3',
      'Tmp-' || replace(gen_random_uuid()::text, '-', '') || '-' || upper(replace(gen_random_uuid()::text, '-', ''))
    );
  end if;
end $$;

alter role ppi_shortlink set statement_timeout = '30s';
alter role ppi_shortlink set idle_in_transaction_session_timeout = '30s';
alter role ppi_shortlink set search_path = pg_catalog;

begin;

create schema if not exists shortlink;
revoke all on schema shortlink from public;

create table if not exists shortlink.links (
  -- 3-30 characters: a-z, 0-9 and "-", not at the start or the end.
  code text primary key check (code ~ '^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$'),
  target text check (char_length(target) between 1 and 500),
  creator_id text references public.users (id) on delete set null,
  created_at timestamptz default now(),
  clicks bigint default 0 check (clicks >= 0),
  disabled_at timestamptz,
  disabled_reason text check (char_length(disabled_reason) between 1 and 200),
  -- Live: target, time and count. Deleted: nothing but the code.
  constraint links_tombstone check (
    (target is not null and created_at is not null and clicks is not null)
    or (target is null and creator_id is null and created_at is null and clicks is null
        and disabled_at is null and disabled_reason is null)),
  constraint links_disabled check ((disabled_at is null) = (disabled_reason is null))
);

-- "Link saya" and the daily limit (20 new links per account in 24 hours).
create index if not exists links_creator on shortlink.links (creator_id, created_at);

comment on table shortlink.links is
  'Short links of s.ppiirlandia.com (privacy notice v1.7). A deleted link keeps only its code; the creator ID goes when the account is deleted.';

-- The rules no grant can express. Also runs for the foreign key's
-- "set null" when Logto deletes an account.
create or replace function shortlink.links_guard()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
begin
  if new.code is distinct from old.code then
    raise exception 'shortlink.links: a code never changes';
  end if;
  if old.target is null then
    if new.target is not null then
      raise exception 'shortlink.links: a deleted link never comes back (its code is not reused)';
    end if;
    return new;
  end if;
  if new.target is null then
    return new; -- deleted: links_tombstone checks that only the code is left
  end if;
  if new.target is distinct from old.target or new.created_at is distinct from old.created_at then
    raise exception 'shortlink.links: the target and the time of a link never change';
  end if;
  if new.creator_id is distinct from old.creator_id and new.creator_id is not null then
    raise exception 'shortlink.links: the creator of a link never changes (it can only be removed)';
  end if;
  if new.clicks < old.clicks then
    raise exception 'shortlink.links: the click count only goes up';
  end if;
  return new;
end
$$;

comment on function shortlink.links_guard() is
  'Trigger: codes never change or come back, targets and times never change, clicks only go up (shortlink.sql).';

do $$
begin
  if not exists (
    select 1 from pg_trigger
     where tgrelid = 'shortlink.links'::regclass and tgname = 'links_guard' and not tgisinternal
  ) then
    create trigger links_guard
      before update on shortlink.links
      for each row execute function shortlink.links_guard();
  end if;
end $$;

-- Deletes one of the member's own links: only the code stays. Runs with the
-- owner's rights, because ppi_shortlink may not change those columns itself
-- (it could otherwise re-enable a link IT disabled). True when a link went.
create or replace function shortlink.delete_link(p_code text, p_creator_id text)
returns boolean
language sql
security definer
set search_path = pg_catalog, pg_temp
as $$
  with gone as (
    update shortlink.links
       set target = null, creator_id = null, created_at = null, clicks = null,
           disabled_at = null, disabled_reason = null
     where code = p_code and creator_id = p_creator_id and target is not null
    returning 1
  )
  select exists (select 1 from gone)
$$;

comment on function shortlink.delete_link(text, text) is
  'Deletes a member''s own short link, keeping only its code (privacy notice v1.7 section 6).';

-- ------------------------------------------------------------- grants --
revoke all on function shortlink.links_guard() from public;
revoke all on function shortlink.delete_link(text, text) from public;
revoke all on shortlink.links from public;

revoke all on all tables in schema shortlink from ppi_shortlink;
revoke all on all functions in schema shortlink from ppi_shortlink;

grant usage on schema shortlink to ppi_shortlink;
grant select on shortlink.links to ppi_shortlink;
grant insert (code, target, creator_id) on shortlink.links to ppi_shortlink;
grant update (clicks) on shortlink.links to ppi_shortlink;
grant execute on function shortlink.delete_link(text, text) to ppi_shortlink;

-- Checks: the role must stay this small.
do $$
declare
  r pg_roles%rowtype;
  problem text;
begin
  select * into r from pg_roles where rolname = 'ppi_shortlink';
  if r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolbypassrls or r.rolreplication or r.rolinherit then
    raise exception 'ppi_shortlink has more powers than it should';
  end if;
  if r.rolconnlimit <> 3 then
    raise exception 'ppi_shortlink must have a connection limit of 3';
  end if;
  if exists (select 1 from pg_auth_members m where m.member = r.oid) then
    raise exception 'ppi_shortlink must not be a member of any role';
  end if;

  -- Every table, view and column in every schema, also through PUBLIC.
  select string_agg(n.nspname || '.' || c.relname || '.' || a.attname || ' ' || p.priv, ', ') into problem
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(priv)
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
     and c.relkind in ('r', 'v', 'm', 'p', 'f')
     and has_column_privilege('ppi_shortlink', c.oid, a.attnum, p.priv)
     and not (n.nspname = 'shortlink' and c.relname = 'links' and (
           p.priv = 'SELECT'
        or (p.priv = 'INSERT' and a.attname in ('code', 'target', 'creator_id'))
        or (p.priv = 'UPDATE' and a.attname = 'clicks')));
  if problem is not null then
    raise exception 'ppi_shortlink can use a column it must not: %', problem;
  end if;
  select string_agg(n.nspname || '.' || c.relname, ', ') into problem
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
     and c.relkind in ('r', 'v', 'm', 'p', 'f')
     and has_table_privilege('ppi_shortlink', c.oid, 'delete, truncate, trigger');
  if problem is not null then
    raise exception 'ppi_shortlink can delete or empty tables: %', problem;
  end if;
  -- case: has_sequence_privilege fails on anything that is not a sequence.
  if exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
       and case when c.relkind = 'S' then has_sequence_privilege('ppi_shortlink', c.oid, 'usage, select, update') else false end
  ) then
    raise exception 'ppi_shortlink must not use any sequence';
  end if;
  select string_agg(nspname, ', ') into problem
    from pg_namespace
   where nspname not in ('pg_catalog', 'information_schema') and nspname not like 'pg\_%'
     and has_schema_privilege('ppi_shortlink', oid, 'create');
  if problem is not null then
    raise exception 'ppi_shortlink can create objects in: %', problem;
  end if;
  select string_agg(n.nspname || '.' || p.proname, ', ') into problem
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
     and has_function_privilege('ppi_shortlink', p.oid, 'execute')
     and p.oid <> 'shortlink.delete_link(text, text)'::regprocedure
     -- Functions of extensions (for example pgcrypto) run with the caller's
     -- rights; only owner-rights functions matter.
     and p.prosecdef;
  if problem is not null then
    raise exception 'ppi_shortlink can run functions with their owner''s rights: %', problem;
  end if;
end $$;

commit;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'ppi_it_panel')
     and not has_table_privilege('ppi_it_panel', 'shortlink.links', 'select') then
    raise notice 'Now run it-panel.sql again, so the IT panel can list and disable links.';
  end if;
  if exists (select 1 from pg_roles where rolname = 'ppi_sso_backup')
     and not has_table_privilege('ppi_sso_backup', 'shortlink.links', 'select') then
    raise notice 'Now run backup-role.sql again, so the daily backup can read shortlink.links.';
  end if;
end $$;

\echo 'Done: shortlink.links ready; ppi_shortlink can read links, add links, count clicks and delete its members'' own links, and nothing else.'
