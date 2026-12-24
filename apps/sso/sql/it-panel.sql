-- PPI Irlandia SSO: the IT change log (ppi.it_changes), the sign-up alert
-- list (ppi.signup_alerts) and the limited role of the IT panel (apps/it,
-- it.ppiirlandia.com), ppi_it_panel. Rules:
-- guardrails/03-ppi-membership.md MEM-15, docs/member-data.md, privacy notice
-- v1.4 (IT change log, kept 1 year), v1.7 (short links: IT can disable a
-- misused link; every disable and re-enable is logged).
--
-- Run as role logto (the owner of Logto's tables), by the admin session, with
-- psql, NOT in the Neon console (roles made there get neon_superuser powers),
-- AFTER ppi-members.sql (it needs the ppi tables) and shortlink.sql (the
-- short links; without them the panel gets no right on links), THEN
-- lifecycle-role.sql again (it gives the lifecycle job its right to delete
-- old log rows):
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/it-panel.sql
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/lifecycle-role.sql
--
-- The role gets a random throwaway password made inside the database, so no
-- password is typed, sent or logged. The admin session then resets it in the
-- Neon console (Roles > ppi_it_panel > Reset password) and puts the
-- connection string only into the IT panel's one secret.
--
-- The change log: one row per change IT makes (panel or SQL,
-- docs/corrections.md): who (actor_id, the IT member's Logto ID), what
-- (action, field, old and new value), when (at), for which member (user_id)
-- or which short link (link_code: disable_link and enable_link rows, without
-- member, field or values; the reason stays on the link itself).
-- The lifecycle job deletes rows older than 1 year. When a member's account is
-- deleted, their rows stay (IT stays accountable for the year) but the member
-- is taken out: user_id, old_value and new_value become empty; actor_id,
-- action, field and at stay (trigger ppi.it_changes_strip below).
--
-- The sign-up alert list (apps/it/docs/signup-alert.md): the account IDs that
-- already had their one Discord alert, and when. It stops a second alert
-- when the member saves the form again. A row goes with its account (on
-- delete cascade from public.users). Made only once: the accounts that
-- already activated in the form at that moment are put in, so they never get
-- an alert late.
--
-- What the role can do, and nothing else:
--   ppi.members             read; change only verified_at, eligible,
--                           membership_type, status_override, university,
--                           study_level, expected_graduation,
--                           programme_length, updated_at
--   ppi.member_emails       read
--   ppi.member_corrections  read; change only decided_at, accepted
--   ppi.member_consents     read only id, user_id, choice, given, recorded_at
--   ppi.it_changes          read; add (actor_id, user_id, action, field,
--                           old_value, new_value, link_code: id and at are
--                           set by the database, so a row cannot be
--                           back-dated)
--   shortlink.links         read (when shortlink.sql ran first); change only
--                           disabled_at and disabled_reason (disable with a
--                           reason, enable again)
--   ppi.signup_alerts       add (user_id only; cannot read, change or
--                           delete, cannot set the time)
-- No delete anywhere, no right on ppi.member_stats or Logto's own tables, no
-- truncate, cannot run any ppi or shortlink function (so it cannot delete a
-- member's link or add one), not a member of any role.
--
-- Safe to run again: the tables, index and trigger are only created when
-- missing (the function is replaced), the grants and checks are applied
-- again, and an existing role keeps its password.

\set ON_ERROR_STOP on

do $$
begin
  if to_regclass('ppi.members') is null then
    raise exception 'Run ppi-members.sql first: the ppi tables are missing';
  end if;
  if exists (select 1 from pg_roles where rolname = 'ppi_it_panel') then
    raise notice 'Role ppi_it_panel exists; keeping its password.';
  else
    execute format(
      'create role ppi_it_panel login password %L nosuperuser nocreatedb nocreaterole noinherit nobypassrls noreplication connection limit 3',
      'Tmp-' || replace(gen_random_uuid()::text, '-', '') || '-' || upper(replace(gen_random_uuid()::text, '-', ''))
    );
  end if;
end $$;

alter role ppi_it_panel set statement_timeout = '60s';
alter role ppi_it_panel set idle_in_transaction_session_timeout = '60s';
alter role ppi_it_panel set search_path = pg_catalog;

begin;

-- ------------------------------------------------------------ the log --
create table if not exists ppi.it_changes (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  -- Logto ID of the IT member; no foreign key: kept for the year even after
  -- that account is deleted.
  actor_id text not null check (char_length(actor_id) between 1 and 64),
  user_id text references ppi.members (user_id) on delete set null,
  action text not null check (action in (
    'approve_signup', 'set_role', 'set_membership_type', 'set_automatic', 'accept_correction', 'refuse_correction',
    'disable_link', 'enable_link')),
  -- campus_email: only from SQL in the admin session (docs/corrections.md),
  -- logged without old and new value.
  field text check (field in (
    'role', 'membership_type', 'university', 'study_level', 'expected_graduation', 'programme_length', 'campus_email')),
  old_value text check (char_length(old_value) <= 200),
  new_value text check (char_length(new_value) <= 200),
  -- The short link of a disable_link or enable_link row (shortlink.links);
  -- no foreign key: the row stays for the year whatever happens to the link.
  link_code text check (link_code ~ '^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$'),
  -- A row without a member carries no value of theirs.
  check (user_id is not null or (old_value is null and new_value is null))
);

-- Logs made before the short links (privacy notice v1.7): the link column and
-- the two link actions. A link row names a link and nothing else.
alter table ppi.it_changes add column if not exists link_code text
  check (link_code ~ '^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$');
alter table ppi.it_changes drop constraint if exists it_changes_action_check;
alter table ppi.it_changes add constraint it_changes_action_check check (action in (
  'approve_signup', 'set_role', 'set_membership_type', 'set_automatic', 'accept_correction', 'refuse_correction',
  'disable_link', 'enable_link'));
alter table ppi.it_changes drop constraint if exists it_changes_link_check;
alter table ppi.it_changes add constraint it_changes_link_check check (
  case when action in ('disable_link', 'enable_link')
       then link_code is not null and user_id is null and field is null and old_value is null and new_value is null
       else link_code is null end);

-- Logs made before privacy notice v1.5 allowed programme_months (removed,
-- never filled). Stops, changing nothing, if a log row still names it: log
-- rows are never changed, so IT decides first.
do $$
begin
  if exists (select 1 from ppi.it_changes where field = 'programme_months') then
    raise exception 'ppi.it_changes has programme_months rows: the field list is not changed. Ask IT before going on';
  end if;
end $$;
alter table ppi.it_changes drop constraint if exists it_changes_field_check;
alter table ppi.it_changes add constraint it_changes_field_check check (field in (
  'role', 'membership_type', 'university', 'study_level', 'expected_graduation', 'programme_length', 'campus_email'));

create index if not exists it_changes_user_id on ppi.it_changes (user_id);
create index if not exists it_changes_at on ppi.it_changes (at);
create index if not exists it_changes_actor_id on ppi.it_changes (actor_id);

comment on table ppi.it_changes is
  'IT change log (privacy notice v1.4): who, what, old and new value, when. Deleted after 1 year by the lifecycle job; a deleted account''s rows keep only actor_id, action, field and at.';

-- Takes the member out of their log rows before their ppi.members row goes,
-- also when Logto deletes the account (on delete cascade from public.users,
-- run as the table owner). Without it the foreign key's "set null" would
-- break the check above and the deletion would stop.
create or replace function ppi.it_changes_strip()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
begin
  update ppi.it_changes
     set user_id = null, old_value = null, new_value = null
   where user_id = old.user_id;
  return old;
end
$$;

comment on function ppi.it_changes_strip() is
  'Trigger: strips a member out of ppi.it_changes before their ppi.members row is deleted (it-panel.sql).';

do $$
begin
  if not exists (
    select 1 from pg_trigger
     where tgrelid = 'ppi.members'::regclass and tgname = 'it_changes_strip' and not tgisinternal
  ) then
    create trigger it_changes_strip
      before delete on ppi.members
      for each row execute function ppi.it_changes_strip();
  end if;
end $$;

-- ---------------------------------------------------- sign-up alerts --
do $$
begin
  if to_regclass('ppi.signup_alerts') is null then
    create table ppi.signup_alerts (
      user_id text primary key references public.users (id) on delete cascade,
      at timestamptz not null default now()
    );
    -- Accounts that already activated in the pendataan form (B1 saves
    -- customData.noticeRead): no alert for them.
    insert into ppi.signup_alerts (user_id)
      select id from public.users where tenant_id = 'default' and custom_data ? 'noticeRead';
  end if;
end $$;

comment on table ppi.signup_alerts is
  'Sign-up alert to Discord (apps/it/docs/signup-alert.md): accounts that had their one alert, and when. Goes with the account.';

-- ------------------------------------------------------------- grants --
-- A new function can be run by everyone (PUBLIC) until revoked; the trigger
-- does not need that right.
revoke all on function ppi.it_changes_strip() from public;
revoke all on ppi.it_changes from public;
revoke all on ppi.signup_alerts from public;

revoke all on all tables in schema ppi from ppi_it_panel;
revoke all on all sequences in schema ppi from ppi_it_panel;
revoke all on all functions in schema ppi from ppi_it_panel;

grant usage on schema ppi to ppi_it_panel;
grant select on ppi.members, ppi.member_emails, ppi.member_corrections, ppi.it_changes to ppi_it_panel;
grant select (id, user_id, choice, given, recorded_at) on ppi.member_consents to ppi_it_panel;
grant update (verified_at, eligible, membership_type, status_override, university, study_level,
              expected_graduation, programme_length, updated_at) on ppi.members to ppi_it_panel;
grant update (decided_at, accepted) on ppi.member_corrections to ppi_it_panel;
grant insert (actor_id, user_id, action, field, old_value, new_value, link_code) on ppi.it_changes to ppi_it_panel;
grant insert (user_id) on ppi.signup_alerts to ppi_it_panel;

-- The short links (shortlink.sql): list them, disable with a reason, enable
-- again. Nothing else: no new links, no deletes, no target changes.
do $$
begin
  if to_regclass('shortlink.links') is null then
    raise notice 'shortlink.links is missing: the IT panel gets no right on short links. Run shortlink.sql, then this file again.';
  else
    revoke all on all tables in schema shortlink from ppi_it_panel;
    revoke all on all functions in schema shortlink from ppi_it_panel;
    grant usage on schema shortlink to ppi_it_panel;
    grant select on shortlink.links to ppi_it_panel;
    grant update (disabled_at, disabled_reason) on shortlink.links to ppi_it_panel;
  end if;
end $$;

-- Checks: the role must stay this small.
do $$
declare
  r pg_roles%rowtype;
  problem text;
begin
  select * into r from pg_roles where rolname = 'ppi_it_panel';
  if r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolbypassrls or r.rolreplication or r.rolinherit then
    raise exception 'ppi_it_panel has more powers than it should';
  end if;
  if r.rolconnlimit <> 3 then
    raise exception 'ppi_it_panel must have a connection limit of 3';
  end if;
  if exists (select 1 from pg_auth_members m where m.member = r.oid) then
    raise exception 'ppi_it_panel must not be a member of any role';
  end if;

  -- Whole-table rights: read only, on four tables.
  select string_agg(table_schema || '.' || table_name || ' ' || privilege_type, ', ') into problem
    from information_schema.role_table_grants
   where grantee = 'ppi_it_panel'
     and not (table_schema = 'ppi'
              and table_name in ('members', 'member_emails', 'member_corrections', 'it_changes')
              and privilege_type = 'SELECT')
     and not (table_schema = 'shortlink' and table_name = 'links' and privilege_type = 'SELECT');
  if problem is not null then
    raise exception 'ppi_it_panel has a table right it must not have: %', problem;
  end if;

  -- Column rights (the view above does not list them).
  select string_agg(table_schema || '.' || table_name || '.' || column_name || ' ' || privilege_type, ', ') into problem
    from information_schema.column_privileges
   where grantee = 'ppi_it_panel'
     and not (table_schema = 'shortlink' and table_name = 'links' and (
           privilege_type = 'SELECT'
        or (privilege_type = 'UPDATE' and column_name in ('disabled_at', 'disabled_reason'))))
     and not (table_schema = 'ppi' and (
           (privilege_type = 'SELECT' and table_name in ('members', 'member_emails', 'member_corrections', 'it_changes'))
        or (privilege_type = 'SELECT' and table_name = 'member_consents'
            and column_name in ('id', 'user_id', 'choice', 'given', 'recorded_at'))
        or (privilege_type = 'UPDATE' and table_name = 'members'
            and column_name in ('verified_at', 'eligible', 'membership_type', 'status_override', 'university',
                                'study_level', 'expected_graduation', 'programme_length', 'updated_at'))
        or (privilege_type = 'UPDATE' and table_name = 'member_corrections' and column_name in ('decided_at', 'accepted'))
        or (privilege_type = 'INSERT' and table_name = 'it_changes'
            and column_name in ('actor_id', 'user_id', 'action', 'field', 'old_value', 'new_value', 'link_code'))
        or (privilege_type = 'INSERT' and table_name = 'signup_alerts' and column_name = 'user_id')));
  if problem is not null then
    raise exception 'ppi_it_panel has a column right it must not have: %', problem;
  end if;

  -- Also counts rights given to PUBLIC, which the views above do not list.
  if exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'v', 'm', 'p', 'f')
       and (has_table_privilege('ppi_it_panel', c.oid, 'select, insert, update, delete, truncate, references, trigger')
            or has_any_column_privilege('ppi_it_panel', c.oid, 'select, insert, update, references'))
  ) then
    raise exception 'ppi_it_panel can reach Logto tables directly';
  end if;
  select string_agg(c.relname, ', ') into problem
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'ppi' and c.relkind in ('r', 'v', 'm', 'p', 'f')
     and (has_table_privilege('ppi_it_panel', c.oid, 'delete, truncate, references, trigger')
          or (c.relname = 'member_stats' and has_any_column_privilege('ppi_it_panel', c.oid, 'select, insert, update, references'))
          or (c.relname = 'member_consents' and has_any_column_privilege('ppi_it_panel', c.oid, 'insert, update, references')));
  if problem is not null then
    raise exception 'ppi_it_panel can delete or write where it must not: %', problem;
  end if;
  -- Every column of every ppi table, also through PUBLIC.
  select string_agg(c.relname || '.' || a.attname || ' ' || p.priv, ', ') into problem
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(priv)
   where n.nspname = 'ppi' and c.relkind in ('r', 'v', 'm', 'p', 'f')
     and has_column_privilege('ppi_it_panel', c.oid, a.attnum, p.priv)
     and not (
           (p.priv = 'SELECT' and c.relname in ('members', 'member_emails', 'member_corrections', 'it_changes'))
        or (p.priv = 'SELECT' and c.relname = 'member_consents'
            and a.attname in ('id', 'user_id', 'choice', 'given', 'recorded_at'))
        or (p.priv = 'UPDATE' and c.relname = 'members'
            and a.attname in ('verified_at', 'eligible', 'membership_type', 'status_override', 'university',
                              'study_level', 'expected_graduation', 'programme_length', 'updated_at'))
        or (p.priv = 'UPDATE' and c.relname = 'member_corrections' and a.attname in ('decided_at', 'accepted'))
        or (p.priv = 'INSERT' and c.relname = 'it_changes'
            and a.attname in ('actor_id', 'user_id', 'action', 'field', 'old_value', 'new_value', 'link_code'))
        or (p.priv = 'INSERT' and c.relname = 'signup_alerts' and a.attname = 'user_id'));
  if problem is not null then
    raise exception 'ppi_it_panel can use a column it must not: %', problem;
  end if;
  -- case: has_sequence_privilege fails on anything that is not a sequence.
  if exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'ppi'
       and case when c.relkind = 'S' then has_sequence_privilege('ppi_it_panel', c.oid, 'usage, select, update') else false end
  ) then
    raise exception 'ppi_it_panel must not use the ppi sequences';
  end if;
  if has_schema_privilege('ppi_it_panel', 'ppi', 'create') then
    raise exception 'ppi_it_panel must not create objects in schema ppi';
  end if;
  -- The short links: read, and change only the two disable columns.
  if to_regnamespace('shortlink') is not null then
    select string_agg(c.relname || '.' || a.attname || ' ' || p.priv, ', ') into problem
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      cross join (values ('INSERT'), ('UPDATE'), ('REFERENCES')) p(priv)
     where n.nspname = 'shortlink' and c.relkind in ('r', 'v', 'm', 'p', 'f')
       and has_column_privilege('ppi_it_panel', c.oid, a.attnum, p.priv)
       and not (c.relname = 'links' and p.priv = 'UPDATE' and a.attname in ('disabled_at', 'disabled_reason'));
    if problem is not null then
      raise exception 'ppi_it_panel can change a short link column it must not: %', problem;
    end if;
    if exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'shortlink' and c.relkind in ('r', 'v', 'm', 'p', 'f')
         and has_table_privilege('ppi_it_panel', c.oid, 'delete, truncate, trigger')
    ) then
      raise exception 'ppi_it_panel must not delete short links';
    end if;
    if has_schema_privilege('ppi_it_panel', 'shortlink', 'create') then
      raise exception 'ppi_it_panel must not create objects in schema shortlink';
    end if;
    if exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'shortlink' and has_function_privilege('ppi_it_panel', p.oid, 'execute')
    ) then
      raise exception 'ppi_it_panel must not run the shortlink functions (deleting a member''s link)';
    end if;
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'ppi' and has_function_privilege('ppi_it_panel', p.oid, 'execute')
  ) then
    raise exception 'ppi_it_panel must not run the ppi functions (clean-up, import, triggers)';
  end if;
end $$;

commit;

-- The lifecycle job deletes log rows older than 1 year; its role gets that
-- right from lifecycle-role.sql.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'ppi_lifecycle')
     and not has_table_privilege('ppi_lifecycle', 'ppi.it_changes', 'delete') then
    raise notice 'Now run lifecycle-role.sql again, so the lifecycle job can delete log rows older than 1 year.';
  end if;
end $$;

\echo 'Done: ppi.it_changes and ppi.signup_alerts ready; ppi_it_panel can use the ppi member tables and the short links as the IT panel needs, and nothing else.'
