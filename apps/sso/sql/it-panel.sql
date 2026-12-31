-- PPI Irlandia SSO: the IT change log (ppi.it_changes), the sign-up alert
-- list (ppi.signup_alerts), the approval email list (ppi.approval_emails) and
-- the limited role of the IT panel (apps/it, it.ppiirlandia.com),
-- ppi_it_panel. Rules:
-- guardrails/03-ppi-membership.md MEM-15, docs/member-data.md, privacy notice
-- v1.4 (IT change log, kept 1 year), v1.7 (short links: IT can disable a
-- misused link; every disable and re-enable is logged), v1.8 (tree pages: IT
-- can hide a misused page and manage the reserved names; every change is
-- logged).
--
-- Run as role logto (the owner of Logto's tables), by the admin session, with
-- psql, NOT in the Neon console (roles made there get neon_superuser powers),
-- AFTER ppi-members.sql (it needs the ppi tables), shortlink.sql (the
-- short links; without them the panel gets no right on links) and tree.sql
-- (the tree pages; without them the panel gets no right on them), THEN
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
-- docs/corrections.md) and one per student the lifecycle job changed to
-- alumni (privacy notice v1.12, MEM-16; actor_id "sistem", the column's
-- default): who (actor_id, the IT member's Logto ID), what
-- (action, field, old and new value), when (at), for which member (user_id)
-- or which short link (link_code: disable_link and enable_link rows, without
-- member, field or values; the reason stays on the link itself) or which tree
-- name (tree_name: hide_page, unhide_page, reserve_name, assign_name and
-- unreserve_name rows, without field or values; user_id is the page's owner
-- or the new assignee when they have a member record, else empty; the reason
-- stays on the page).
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
-- The approval email list (apps/it/docs/approval-email.md): one row per account
-- whose first approval in the panel gets the one email "Akun PPI Irlandia Anda
-- sudah aktif": the account ID, the state of that email, and when it changed.
-- No name and no email address. The panel adds the row together with the
-- approval, and may only send after it changed the state itself, so two clicks
-- never send two emails. A row goes with its account (on delete cascade from
-- public.users). Accounts approved before this table have no row: no email.
--
-- What the role can do, and nothing else:
--   ppi.members             read; change only verified_at, eligible,
--                           membership_type, status_override, university,
--                           study_level, programme_name, expected_graduation,
--                           programme_length, updated_at; add (user_id only:
--                           the row of a new self sign-up IT approves before
--                           the daily lifecycle job has recorded it; every
--                           other column gets its default, so source is always
--                           "self_signup" and never "imported")
--   ppi.member_emails       read
--   ppi.member_corrections  read; change only decided_at, accepted
--   ppi.member_consents     read only id, user_id, choice, given, recorded_at
--   ppi.it_changes          read; add (actor_id, user_id, action, field,
--                           old_value, new_value, link_code, tree_name: id
--                           and at are set by the database, so a row cannot
--                           be back-dated)
--   shortlink.links         read (when shortlink.sql ran first); change only
--                           disabled_at and disabled_reason (disable with a
--                           reason, enable again)
--   tree.pages, tree.links  read (when tree.sql ran first); change only
--                           hidden_at and hidden_reason of a page (hide with
--                           a reason, show again)
--   tree.names              read; add a reserved name (name, assignee_id
--                           only: the kind is always "reserved"); change
--                           only assignee_id; delete a reserved name without
--                           a page (tree.names_guard stops every other
--                           delete)
--   ppi.signup_alerts       add (user_id only; cannot read, change or
--                           delete, cannot set the time)
--   ppi.approval_emails     read; add (user_id only: every row starts as
--                           "pending"); change only status and at; no delete
-- No other delete, no right on ppi.member_stats or Logto's own tables, no
-- truncate, cannot run any ppi, shortlink or tree function (so it cannot
-- delete a member's link or page, or add one), not a member of any role.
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

-- ------------------------------------------------------- ppi.members --
-- The source of a row that does not name one: only the IT panel's, whose role
-- has no right on this column. The lifecycle job and the import name it.
-- First in this transaction, so ppi.members is locked before the log, in the
-- same order as an approval in the panel (no deadlock).
alter table ppi.members alter column source set default 'self_signup';

-- ------------------------------------------------------------ the log --
create table if not exists ppi.it_changes (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  -- Logto ID of the IT member; no foreign key: kept for the year even after
  -- that account is deleted. "sistem": the lifecycle job, which has no right
  -- on this column and so can only ever get the default.
  actor_id text not null default 'sistem' check (char_length(actor_id) between 1 and 64),
  user_id text references ppi.members (user_id) on delete set null,
  action text not null check (action in (
    'approve_signup', 'set_role', 'set_membership_type', 'set_automatic', 'accept_correction', 'refuse_correction',
    'disable_link', 'enable_link', 'hide_page', 'unhide_page', 'reserve_name', 'assign_name', 'unreserve_name')),
  -- campus_email: only from SQL in the admin session (docs/corrections.md),
  -- logged without old and new value.
  field text check (field in (
    'role', 'membership_type', 'university', 'study_level', 'expected_graduation', 'programme_length', 'campus_email')),
  old_value text check (char_length(old_value) <= 200),
  new_value text check (char_length(new_value) <= 200),
  -- The short link of a disable_link or enable_link row (shortlink.links);
  -- no foreign key: the row stays for the year whatever happens to the link.
  link_code text check (link_code ~ '^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$'),
  -- The tree name of a page or reserved-name row (tree.names); no foreign
  -- key either.
  tree_name text check (tree_name ~ '^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$'),
  -- A row without a member carries no value of theirs.
  check (user_id is not null or (old_value is null and new_value is null))
);

-- Logs made before the short links (privacy notice v1.7): the link column and
-- the two link actions. A link row names a link and nothing else.
alter table ppi.it_changes add column if not exists link_code text
  check (link_code ~ '^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$');
-- Logs made before the tree pages (privacy notice v1.8): the tree name column
-- and the five tree actions. A tree row names a tree name (and at most the
-- member it is about), no field and no values.
alter table ppi.it_changes add column if not exists tree_name text
  check (tree_name ~ '^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$');
alter table ppi.it_changes drop constraint if exists it_changes_action_check;
alter table ppi.it_changes add constraint it_changes_action_check check (action in (
  'approve_signup', 'set_role', 'set_membership_type', 'set_automatic', 'accept_correction', 'refuse_correction',
  'disable_link', 'enable_link', 'hide_page', 'unhide_page', 'reserve_name', 'assign_name', 'unreserve_name'));
alter table ppi.it_changes drop constraint if exists it_changes_link_check;
alter table ppi.it_changes add constraint it_changes_link_check check (
  case when action in ('disable_link', 'enable_link')
       then link_code is not null and user_id is null and field is null and old_value is null and new_value is null
       else link_code is null end);
alter table ppi.it_changes drop constraint if exists it_changes_tree_check;
alter table ppi.it_changes add constraint it_changes_tree_check check (
  case when action in ('hide_page', 'unhide_page', 'reserve_name', 'assign_name', 'unreserve_name')
       then tree_name is not null and field is null and old_value is null and new_value is null
       else tree_name is null end);

-- Logs made before privacy notice v1.12: the default "sistem". Such a row
-- can only say one thing: a member's role went from student to alumni
-- (without the member and the values once the account is deleted).
alter table ppi.it_changes alter column actor_id set default 'sistem';
alter table ppi.it_changes drop constraint if exists it_changes_sistem_check;
alter table ppi.it_changes add constraint it_changes_sistem_check check (
  actor_id <> 'sistem'
  or (action = 'set_role' and field = 'role'
      and (user_id is null or (old_value = 'student' and new_value = 'alumni'))) is true);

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
  'IT change log (privacy notice v1.4; v1.12: "sistem" for the automatic change to alumni): who, what, old and new value, when. Deleted after 1 year by the lifecycle job; a deleted account''s rows keep only actor_id, action, field and at.';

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

-- --------------------------------------------------- approval emails --
create table if not exists ppi.approval_emails (
  user_id text primary key references public.users (id) on delete cascade,
  -- pending: approved, not sent yet. sending: one request is sending it now.
  -- sent: accepted by the mail server. failed: certainly not sent. uncertain:
  -- the connection broke while sending, so it may have arrived.
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'sent', 'failed', 'uncertain')),
  at timestamptz not null default now()
);

comment on table ppi.approval_emails is
  'Email after the first approval (apps/it/docs/approval-email.md): account, state and when; no name or email address. Goes with the account.';

-- ------------------------------------------------------------- grants --
-- A new function can be run by everyone (PUBLIC) until revoked; the trigger
-- does not need that right.
revoke all on function ppi.it_changes_strip() from public;
revoke all on ppi.it_changes from public;
revoke all on ppi.signup_alerts from public;
revoke all on ppi.approval_emails from public;

revoke all on all tables in schema ppi from ppi_it_panel;
revoke all on all sequences in schema ppi from ppi_it_panel;
revoke all on all functions in schema ppi from ppi_it_panel;

grant usage on schema ppi to ppi_it_panel;
grant select on ppi.members, ppi.member_emails, ppi.member_corrections, ppi.it_changes to ppi_it_panel;
grant select (id, user_id, choice, given, recorded_at) on ppi.member_consents to ppi_it_panel;
grant update (verified_at, eligible, membership_type, status_override, university, study_level,
              programme_name, expected_graduation, programme_length, updated_at) on ppi.members to ppi_it_panel;
grant insert (user_id) on ppi.members to ppi_it_panel;
grant update (decided_at, accepted) on ppi.member_corrections to ppi_it_panel;
grant insert (actor_id, user_id, action, field, old_value, new_value, link_code, tree_name) on ppi.it_changes to ppi_it_panel;
grant insert (user_id) on ppi.signup_alerts to ppi_it_panel;
grant select on ppi.approval_emails to ppi_it_panel;
grant insert (user_id), update (status, at) on ppi.approval_emails to ppi_it_panel;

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

-- The tree pages (tree.sql): list them, hide with a reason, show again;
-- reserved names: add, assign, delete when no page exists (tree.names_guard
-- refuses every other name). Read rights by column: what the two tabs show
-- (name, kind, owner, assignee, display name, dates, hidden reason, how many
-- links). Nothing else: no bio, logo, links, click counts or consent time,
-- no handles, no tree functions.
do $$
begin
  if to_regclass('tree.names') is null then
    raise notice 'tree.names is missing: the IT panel gets no right on tree pages. Run tree.sql, then this file again.';
  else
    revoke all on all tables in schema tree from ppi_it_panel;
    revoke all on all sequences in schema tree from ppi_it_panel;
    revoke all on all functions in schema tree from ppi_it_panel;
    grant usage on schema tree to ppi_it_panel;
    grant select (name, kind, assignee_id, created_at) on tree.names to ppi_it_panel;
    grant select (id, name, kind, owner_id, display_name, created_at, hidden_at, hidden_reason) on tree.pages to ppi_it_panel;
    grant select (page_id) on tree.links to ppi_it_panel;
    grant update (hidden_at, hidden_reason) on tree.pages to ppi_it_panel;
    grant insert (name, assignee_id), update (assignee_id), delete on tree.names to ppi_it_panel;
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

  -- Whole-table rights: read only, on these tables; delete on tree.names.
  select string_agg(table_schema || '.' || table_name || ' ' || privilege_type, ', ') into problem
    from information_schema.role_table_grants
   where grantee = 'ppi_it_panel'
     and not (table_schema = 'ppi'
              and table_name in ('members', 'member_emails', 'member_corrections', 'it_changes', 'approval_emails')
              and privilege_type = 'SELECT')
     and not (table_schema = 'shortlink' and table_name = 'links' and privilege_type = 'SELECT')
     and not (table_schema = 'tree' and table_name = 'names' and privilege_type = 'DELETE');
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
     and not (table_schema = 'tree' and privilege_type = 'SELECT' and (
           (table_name = 'names' and column_name in ('name', 'kind', 'assignee_id', 'created_at'))
        or (table_name = 'pages' and column_name in ('id', 'name', 'kind', 'owner_id', 'display_name', 'created_at',
                                                     'hidden_at', 'hidden_reason'))
        or (table_name = 'links' and column_name = 'page_id')))
     and not (table_schema = 'tree' and table_name = 'pages' and privilege_type = 'UPDATE'
              and column_name in ('hidden_at', 'hidden_reason'))
     and not (table_schema = 'tree' and table_name = 'names' and column_name = 'assignee_id'
              and privilege_type in ('INSERT', 'UPDATE'))
     and not (table_schema = 'tree' and table_name = 'names' and column_name = 'name' and privilege_type = 'INSERT')
     and not (table_schema = 'ppi' and (
           (privilege_type = 'SELECT' and table_name in ('members', 'member_emails', 'member_corrections', 'it_changes', 'approval_emails'))
        or (privilege_type = 'SELECT' and table_name = 'member_consents'
            and column_name in ('id', 'user_id', 'choice', 'given', 'recorded_at'))
        or (privilege_type = 'UPDATE' and table_name = 'members'
            and column_name in ('verified_at', 'eligible', 'membership_type', 'status_override', 'university',
                                'study_level', 'programme_name', 'expected_graduation', 'programme_length', 'updated_at'))
        or (privilege_type = 'INSERT' and table_name = 'members' and column_name = 'user_id')
        or (privilege_type = 'UPDATE' and table_name = 'member_corrections' and column_name in ('decided_at', 'accepted'))
        or (privilege_type = 'INSERT' and table_name = 'it_changes'
            and column_name in ('actor_id', 'user_id', 'action', 'field', 'old_value', 'new_value', 'link_code', 'tree_name'))
        or (privilege_type = 'INSERT' and table_name = 'signup_alerts' and column_name = 'user_id')
        or (privilege_type = 'INSERT' and table_name = 'approval_emails' and column_name = 'user_id')
        or (privilege_type = 'UPDATE' and table_name = 'approval_emails' and column_name in ('status', 'at'))));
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
           (p.priv = 'SELECT' and c.relname in ('members', 'member_emails', 'member_corrections', 'it_changes', 'approval_emails'))
        or (p.priv = 'SELECT' and c.relname = 'member_consents'
            and a.attname in ('id', 'user_id', 'choice', 'given', 'recorded_at'))
        or (p.priv = 'UPDATE' and c.relname = 'members'
            and a.attname in ('verified_at', 'eligible', 'membership_type', 'status_override', 'university',
                              'study_level', 'programme_name', 'expected_graduation', 'programme_length', 'updated_at'))
        or (p.priv = 'INSERT' and c.relname = 'members' and a.attname = 'user_id')
        or (p.priv = 'UPDATE' and c.relname = 'member_corrections' and a.attname in ('decided_at', 'accepted'))
        or (p.priv = 'INSERT' and c.relname = 'it_changes'
            and a.attname in ('actor_id', 'user_id', 'action', 'field', 'old_value', 'new_value', 'link_code', 'tree_name'))
        or (p.priv = 'INSERT' and c.relname = 'signup_alerts' and a.attname = 'user_id')
        or (p.priv = 'INSERT' and c.relname = 'approval_emails' and a.attname = 'user_id')
        or (p.priv = 'UPDATE' and c.relname = 'approval_emails' and a.attname in ('status', 'at')));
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
  -- The tree: read; change only the two hide columns and the assignee; add
  -- only a name and its assignee; delete only names (the guard keeps it to
  -- reserved names without a page).
  if to_regnamespace('tree') is not null then
    select string_agg(c.relname || '.' || a.attname || ' ' || p.priv, ', ') into problem
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      cross join (values ('INSERT'), ('UPDATE'), ('REFERENCES')) p(priv)
     where n.nspname = 'tree' and c.relkind in ('r', 'v', 'm', 'p', 'f')
       and has_column_privilege('ppi_it_panel', c.oid, a.attnum, p.priv)
       and not (c.relname = 'pages' and p.priv = 'UPDATE' and a.attname in ('hidden_at', 'hidden_reason'))
       and not (c.relname = 'names' and p.priv = 'UPDATE' and a.attname = 'assignee_id')
       and not (c.relname = 'names' and p.priv = 'INSERT' and a.attname in ('name', 'assignee_id'));
    if problem is not null then
      raise exception 'ppi_it_panel can change a tree column it must not: %', problem;
    end if;
    select string_agg(c.relname, ', ') into problem
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'tree' and c.relkind in ('r', 'v', 'm', 'p', 'f')
       and (has_table_privilege('ppi_it_panel', c.oid, 'truncate, trigger')
            or (c.relname <> 'names' and has_table_privilege('ppi_it_panel', c.oid, 'delete')));
    if problem is not null then
      raise exception 'ppi_it_panel must not delete or empty these tree tables: %', problem;
    end if;
    if exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'tree'
         and case when c.relkind = 'S' then has_sequence_privilege('ppi_it_panel', c.oid, 'usage, select, update') else false end
    ) then
      raise exception 'ppi_it_panel must not use the tree sequences';
    end if;
    if has_schema_privilege('ppi_it_panel', 'tree', 'create') then
      raise exception 'ppi_it_panel must not create objects in schema tree';
    end if;
    if exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'tree' and has_function_privilege('ppi_it_panel', p.oid, 'execute')
    ) then
      raise exception 'ppi_it_panel must not run the tree functions (changing or deleting a member''s page)';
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

\echo 'Done: ppi.it_changes, ppi.signup_alerts and ppi.approval_emails ready; ppi_it_panel can use the ppi member tables, the short links and the tree pages as the IT panel needs, and nothing else.'
