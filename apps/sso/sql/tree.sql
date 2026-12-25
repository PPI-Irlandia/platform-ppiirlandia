-- PPI Irlandia SSO: the link pages of tree.ppiirlandia.com (schema tree) and
-- their limited role ppi_tree (apps/tree). Rules: privacy notice v1.8
-- (sections 3, 5 and 6), apps/tree/docs/data-map.md.
--
-- Run as role logto (the owner of Logto's tables), by the admin session, with
-- psql, NOT in the Neon console (roles made there get neon_superuser powers),
-- in this order (it-panel.sql gives the IT panel its rights on the pages and
-- the reserved names, backup-role.sql lets the backup read them, purge-role.sql
-- lets the daily clean-up delete old handles after their 90 days):
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/tree.sql
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/it-panel.sql
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/backup-role.sql
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/purge-role.sql
--
-- The role gets a random throwaway password made inside the database, so no
-- password is typed, sent or logged. The admin session then resets it in the
-- Neon console (Roles > ppi_tree > Reset password) and puts the connection
-- string only into the secret ppi-ie-tree-config (apps/tree/docs/setup.md).
--
-- tree.names: every taken name, so no two pages ever get the same one.
--   name           3-30 characters: a-z, 0-9 and "-", not at the start or end
--   kind           handle    the live name of a member's personal page
--                  old       a member's previous handle, blocked until
--                            blocked_until (90 days after the change) so
--                            nobody else takes it; its owner may take it
--                            back. Deleted by the daily clean-up after that
--                            (purge-role.sql), and treated as free at once.
--                  reserved  a name IT reserved for an organisation page
--                            (IT panel "Nama dicadangkan"), with or without
--                            an assignee who may edit that page
--                  system    a fixed name of the app (paths such as api,
--                            callback, brand); the list below and the one in
--                            apps/tree/server/names.js must match (test)
--   owner_id       handle and old: the member's Logto account. Foreign key
--                  to Logto's public.users with on delete cascade: when the
--                  account is deleted, its handles are free at once.
--   assignee_id    reserved: the member who manages the organisation page.
--                  On delete set null: the page stays and IT assigns it
--                  again.
--
-- tree.pages: one page per handle or reserved name.
--   kind personal  one per member (owner_id, on delete cascade: the page and
--                  its links go with the account); needs the member's consent
--                  (consent_version and consent_at, notice v1.8)
--   kind org       owned by PPI Irlandia; no owner, no consent; edited by the
--                  name's assignee
--   display_name (1-50), bio (max. 160), logo (one of the 10 colours of
--   assets/brand), handle_changed_at (the 30-day rule), hidden_at and
--   hidden_reason (set by the IT panel for a misused page)
--
-- tree.links: at most 20 per page (positions 1 to 20), each a title (1-80),
-- an http(s) link (max. 500 characters) and a click count: a number only,
-- no visitor data.
--
-- What ppi_tree can do, and nothing else:
--   tree.names, tree.pages, tree.links   read
--   tree.save_page(...)      create or change a page: the member's own
--                            personal page (with consent when new), or an
--                            organisation page whose name is assigned to them
--   tree.change_handle(...)  the 30-day and 90-day rules
--   tree.delete_page(...)    the member's own personal page (with its handle
--                            and old handles), or the content of an assigned
--                            organisation page (the name stays reserved)
--   tree.count_click(id)     adds 1 to a link of a visible page
-- Every function checks the account ID it is given, so even a bug in the app
-- cannot edit another member's page. It cannot hide or show pages, reserve
-- names, assign them (the IT panel's rights), reach Logto's tables or the ppi
-- member tables, and is not a member of any role.
--
-- Safe to run again: the schema, tables, indexes and triggers are only created
-- when missing (the functions are replaced), the system names are synced, the
-- grants and checks are applied again, and an existing role keeps its
-- password.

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
  if exists (select 1 from pg_roles where rolname = 'ppi_tree') then
    raise notice 'Role ppi_tree exists; keeping its password.';
  else
    execute format(
      'create role ppi_tree login password %L nosuperuser nocreatedb nocreaterole noinherit nobypassrls noreplication connection limit 3',
      'Tmp-' || replace(gen_random_uuid()::text, '-', '') || '-' || upper(replace(gen_random_uuid()::text, '-', ''))
    );
  end if;
end $$;

alter role ppi_tree set statement_timeout = '30s';
alter role ppi_tree set idle_in_transaction_session_timeout = '30s';
alter role ppi_tree set search_path = pg_catalog;

begin;

create schema if not exists tree;
revoke all on schema tree from public;

create table if not exists tree.names (
  name text primary key check (name ~ '^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$'),
  -- The IT panel may only add names with (name, assignee_id): the default
  -- makes them reserved names.
  kind text not null default 'reserved' check (kind in ('handle', 'old', 'reserved', 'system')),
  owner_id text references public.users (id) on delete cascade,
  assignee_id text references public.users (id) on delete set null,
  blocked_until timestamptz,
  created_at timestamptz not null default now(),
  constraint names_kind check (
       (kind = 'handle' and owner_id is not null and assignee_id is null and blocked_until is null)
    or (kind = 'old' and owner_id is not null and assignee_id is null and blocked_until is not null)
    or (kind = 'reserved' and owner_id is null and blocked_until is null)
    or (kind = 'system' and owner_id is null and assignee_id is null and blocked_until is null))
);

-- One live handle per member.
create unique index if not exists names_one_handle on tree.names (owner_id) where kind = 'handle';
create index if not exists names_owner on tree.names (owner_id);
create index if not exists names_assignee on tree.names (assignee_id);

create table if not exists tree.pages (
  id bigint generated always as identity primary key,
  name text not null unique references tree.names (name) on delete cascade,
  kind text not null check (kind in ('personal', 'org')),
  owner_id text references public.users (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 50 and display_name !~ '[[:cntrl:]]'),
  bio text not null default '' check (char_length(bio) <= 160 and replace(bio, E'\n', '') !~ '[[:cntrl:]]'),
  logo text not null check (logo in (
    'coral', 'tangerine', 'sunshine', 'lime', 'mint', 'teal', 'indigo', 'violet', 'magenta', 'pink')),
  consent_version text check (consent_version ~ '^[0-9]{1,3}\.[0-9]{1,3}$'),
  consent_at timestamptz,
  handle_changed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  hidden_at timestamptz,
  hidden_reason text check (char_length(hidden_reason) between 1 and 200),
  -- Personal: an owner and their consent. Organisation: neither.
  constraint pages_kind check (
       (kind = 'personal' and owner_id is not null and consent_version is not null and consent_at is not null)
    or (kind = 'org' and owner_id is null and consent_version is null and consent_at is null
        and handle_changed_at is null)),
  constraint pages_hidden check ((hidden_at is null) = (hidden_reason is null))
);

-- One personal page per member.
create unique index if not exists pages_one_personal on tree.pages (owner_id) where kind = 'personal';

create table if not exists tree.links (
  id bigint generated always as identity primary key,
  page_id bigint not null references tree.pages (id) on delete cascade,
  -- 1 to 20, unique per page: so at most 20 links.
  position smallint not null check (position between 1 and 20),
  title text not null check (char_length(title) between 1 and 80 and title !~ '[[:cntrl:]]'),
  url text not null check (char_length(url) between 1 and 500 and url ~ '^https?://'),
  clicks bigint not null default 0 check (clicks >= 0),
  constraint links_position unique (page_id, position) deferrable initially deferred
);

comment on table tree.names is
  'Every taken name of tree.ppiirlandia.com: live and old handles (privacy notice v1.8), reserved organisation names, system names. tree.sql';
comment on table tree.pages is
  'Link pages of tree.ppiirlandia.com: personal (consent, privacy notice v1.8; goes with the account) and organisation pages (owned by PPI). tree.sql';
comment on table tree.links is
  'Links of a tree page: title, link, click count (a number only). tree.sql';

-- ---------------------------------------------------------- the guards --
-- The rules no grant or check can express, for every role (the owner too).
-- Also runs for the foreign keys' cascade and "set null".
create or replace function tree.names_guard()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  is_owner boolean := exists (
    select 1 from pg_class c join pg_roles r on r.oid = c.relowner
     where c.oid = tg_relid and r.rolname = current_user);
begin
  if tg_op = 'DELETE' then
    if old.kind = 'reserved' and exists (select 1 from tree.pages where name = old.name) then
      raise exception 'tree.names: a reserved name with a page cannot be deleted (the page must be deleted first)';
    end if;
    -- The IT panel deletes reserved names only; handles and old handles go
    -- through the tree functions, the account deletion or the clean-up,
    -- system names through this file.
    if old.kind <> 'reserved' and not is_owner then
      raise exception 'tree.names: only reserved names can be deleted here (this is a % name)', old.kind;
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.kind <> 'reserved' and not is_owner then
      raise exception 'tree.names: only reserved names can be added here';
    end if;
    return new;
  end if;
  if new.name is distinct from old.name or new.owner_id is distinct from old.owner_id
     or new.created_at is distinct from old.created_at then
    raise exception 'tree.names: the name, its owner and its time never change';
  end if;
  if new.kind is distinct from old.kind
     and not (old.kind in ('handle', 'old') and new.kind in ('handle', 'old')) then
    raise exception 'tree.names: only a handle and an old handle can turn into each other';
  end if;
  return new;
end
$$;

comment on function tree.names_guard() is
  'Trigger: names never change, kinds change only between handle and old, only reserved names are added or deleted outside the tree functions, a reserved name with a page stays (tree.sql).';

create or replace function tree.pages_guard()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
begin
  if new.id is distinct from old.id or new.kind is distinct from old.kind
     or new.owner_id is distinct from old.owner_id or new.created_at is distinct from old.created_at then
    raise exception 'tree.pages: the kind, owner and time of a page never change';
  end if;
  if new.name is distinct from old.name and old.kind <> 'personal' then
    raise exception 'tree.pages: only a personal page changes its name (handle)';
  end if;
  return new;
end
$$;

comment on function tree.pages_guard() is
  'Trigger: a page''s kind, owner and time never change; only personal pages change their handle (tree.sql).';

do $$
begin
  if not exists (
    select 1 from pg_trigger where tgrelid = 'tree.names'::regclass and tgname = 'names_guard' and not tgisinternal
  ) then
    create trigger names_guard
      before insert or update or delete on tree.names
      for each row execute function tree.names_guard();
  end if;
  if not exists (
    select 1 from pg_trigger where tgrelid = 'tree.pages'::regclass and tgname = 'pages_guard' and not tgisinternal
  ) then
    create trigger pages_guard
      before update on tree.pages
      for each row execute function tree.pages_guard();
  end if;
end $$;

-- ------------------------------------------------------- system names --
-- The app's fixed names: the same list as SYSTEM_NAMES in
-- apps/tree/server/names.js (a test compares them). Names in the old list
-- that are gone from it are deleted; a name a member already uses stays
-- theirs (reported below).
-- system-names-start
create temporary table tree_system_names (name text primary key) on commit drop;
insert into tree_system_names (name) values
  ('admin'), ('akun'), ('api'), ('app'), ('assets'), ('bantuan'), ('brand'), ('callback'),
  ('config'), ('dashboard'), ('edit'), ('editor'), ('help'), ('home'), ('index'), ('keluar'),
  ('laporkan'), ('login'), ('logout'), ('masuk'), ('moderator'), ('null'), ('official'),
  ('privacy'), ('privasi'), ('resmi'), ('root'), ('settings'), ('signin'), ('signout'),
  ('sistem'), ('sso'), ('static'), ('support'), ('system'), ('tree'), ('undefined'), ('www');
-- system-names-end

delete from tree.names n
 where n.kind = 'system' and not exists (select 1 from tree_system_names s where s.name = n.name);
insert into tree.names (name, kind)
  select name, 'system' from tree_system_names
  on conflict (name) do nothing;

do $$
declare
  taken text;
begin
  select string_agg(s.name || ' (' || n.kind || ')', ', ' order by s.name) into taken
    from tree_system_names s join tree.names n on n.name = s.name
   where n.kind <> 'system';
  if taken is not null then
    raise notice 'These system names are already taken and stay as they are: %', taken;
  end if;
end $$;

-- ---------------------------------------------------------- functions --
-- Each runs with the owner's rights, because ppi_tree may not write any
-- table itself. Each one locks the account first, so two requests of the same
-- member run one after the other. Refusals carry their own error codes (the
-- app turns them into messages; nothing else is in the message):
--   TR001 the name is taken          TR005 the member already has a page
--   TR002 handle changed < 30 days   TR006 more than 20 links, or a bad list
--   TR003 no valid account ID        TR007 the member has no personal page
--   TR004 consent missing

create or replace function tree.lock_account(p_account text)
returns void
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
begin
  if p_account is null or p_account !~ '^[A-Za-z0-9_-]{1,64}$' then
    raise exception 'tree: no account' using errcode = 'TR003';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ppi-tree:' || p_account, 0));
end
$$;

comment on function tree.lock_account(text) is
  'Helper of the tree functions: checks the account ID and runs one change per account at a time (tree.sql).';

-- Creates or changes a page and replaces its links. p_links: a JSON array of
-- at most 20 {"id"?, "title", "url"}, in the order shown; a link with the id
-- of one of the page's links keeps its click count (reset when its link
-- changes), links not in the list are deleted. A new personal page needs
-- p_consent_version (the notice version the member agreed to); on a later
-- save, a given version renews the consent. Returns the page's id.
create or replace function tree.save_page(
  p_account text, p_name text, p_display_name text, p_bio text, p_logo text,
  p_links jsonb, p_consent_version text)
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_page tree.pages%rowtype;
  v_name tree.names%rowtype;
  v_item jsonb;
  v_pos int := 0;
  v_id bigint;
  v_keep bigint[];
begin
  perform tree.lock_account(p_account);
  if p_links is null or jsonb_typeof(p_links) <> 'array' or jsonb_array_length(p_links) > 20 then
    raise exception 'tree: at most 20 links' using errcode = 'TR006';
  end if;

  select * into v_page from tree.pages where name = p_name for update;
  if found then
    if not ((v_page.kind = 'personal' and v_page.owner_id = p_account)
            or (v_page.kind = 'org' and exists (
                  select 1 from tree.names where name = p_name and kind = 'reserved' and assignee_id = p_account))) then
      -- Someone else's page: for this account, the name is taken.
      raise exception 'tree: the name is taken' using errcode = 'TR001';
    end if;
    update tree.pages
       set display_name = p_display_name, bio = coalesce(p_bio, ''), logo = p_logo, updated_at = now(),
           consent_version = case when kind = 'personal' then coalesce(p_consent_version, consent_version) end,
           consent_at = case when kind = 'personal' and p_consent_version is not null then now()
                             when kind = 'personal' then consent_at end
     where id = v_page.id;
  else
    select * into v_name from tree.names where name = p_name for update;
    if found and v_name.kind = 'reserved' then
      if v_name.assignee_id is distinct from p_account then
        raise exception 'tree: the name is taken' using errcode = 'TR001';
      end if;
      insert into tree.pages (name, kind, display_name, bio, logo)
        values (p_name, 'org', p_display_name, coalesce(p_bio, ''), p_logo)
        returning * into v_page;
    else
      if exists (select 1 from tree.pages where owner_id = p_account and kind = 'personal') then
        raise exception 'tree: the account already has a page' using errcode = 'TR005';
      end if;
      if p_consent_version is null then
        raise exception 'tree: consent missing' using errcode = 'TR004';
      end if;
      -- An old handle whose 90 days are over is free.
      delete from tree.names where name = p_name and kind = 'old' and blocked_until <= now();
      insert into tree.names (name, kind, owner_id) values (p_name, 'handle', p_account)
        on conflict (name) do nothing;
      if not found then
        raise exception 'tree: the name is taken' using errcode = 'TR001';
      end if;
      insert into tree.pages (name, kind, owner_id, display_name, bio, logo, consent_version, consent_at)
        values (p_name, 'personal', p_account, p_display_name, coalesce(p_bio, ''), p_logo, p_consent_version, now())
        returning * into v_page;
    end if;
  end if;

  -- The links: keep the listed ones (in their new order), add new ones,
  -- delete the rest.
  select coalesce(array_agg((e ->> 'id')::bigint), '{}') into v_keep
    from jsonb_array_elements(p_links) e
   where jsonb_typeof(e) = 'object' and jsonb_typeof(e -> 'id') = 'number';
  delete from tree.links where page_id = v_page.id and id <> all (v_keep);
  for v_item in select value from jsonb_array_elements(p_links) loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'tree: a link must be an object' using errcode = 'TR006';
    end if;
    v_pos := v_pos + 1;
    v_id := null;
    if jsonb_typeof(v_item -> 'id') = 'number' then
      update tree.links
         set position = v_pos, title = v_item ->> 'title', url = v_item ->> 'url',
             clicks = case when url = v_item ->> 'url' then clicks else 0 end
       where id = (v_item ->> 'id')::bigint and page_id = v_page.id
      returning id into v_id;
    end if;
    if v_id is null then
      insert into tree.links (page_id, position, title, url)
        values (v_page.id, v_pos, v_item ->> 'title', v_item ->> 'url');
    end if;
  end loop;
  return v_page.id;
end
$$;

comment on function tree.save_page(text, text, text, text, text, jsonb, text) is
  'Creates or changes a member''s own personal page (consent when new) or an organisation page assigned to them, with its links (tree.sql).';

-- Changes the handle of the member's personal page, at most once in 30 days.
-- The old handle stays blocked for 90 days; during that time its owner may
-- take it back. Returns the new handle.
create or replace function tree.change_handle(p_account text, p_new text)
returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_page tree.pages%rowtype;
  v_name tree.names%rowtype;
  v_take_back boolean;
begin
  perform tree.lock_account(p_account);
  select * into v_page from tree.pages where owner_id = p_account and kind = 'personal' for update;
  if not found then
    raise exception 'tree: no personal page' using errcode = 'TR007';
  end if;
  if v_page.name = p_new then
    return p_new;
  end if;
  if v_page.handle_changed_at > now() - interval '30 days' then
    raise exception 'tree: handle changed less than 30 days ago' using errcode = 'TR002';
  end if;
  select * into v_name from tree.names where name = p_new for update;
  if found and not (v_name.kind = 'old' and (v_name.owner_id = p_account or v_name.blocked_until <= now())) then
    raise exception 'tree: the name is taken' using errcode = 'TR001';
  end if;
  v_take_back := coalesce(v_name.kind = 'old' and v_name.owner_id = p_account, false);
  -- One live handle per member: the current one becomes old first.
  update tree.names set kind = 'old', blocked_until = now() + interval '90 days'
   where name = v_page.name and kind = 'handle' and owner_id = p_account;
  if v_take_back then
    -- Taking an own old handle back.
    update tree.names set kind = 'handle', blocked_until = null where name = p_new;
  else
    delete from tree.names where name = p_new and kind = 'old' and blocked_until <= now();
    insert into tree.names (name, kind, owner_id) values (p_new, 'handle', p_account)
      on conflict (name) do nothing;
    if not found then
      raise exception 'tree: the name is taken' using errcode = 'TR001';
    end if;
  end if;
  update tree.pages set name = p_new, handle_changed_at = now(), updated_at = now() where id = v_page.id;
  return p_new;
end
$$;

comment on function tree.change_handle(text, text) is
  'Changes a member''s handle: once in 30 days, the old one blocked 90 days (tree.sql, privacy notice v1.8 section 6).';

-- Deletes a page: the member's own personal page with its links, its handle
-- and its old handles (all free at once; this withdraws the consent), or the
-- content of an organisation page assigned to the member (the name stays
-- reserved). True when a page went.
create or replace function tree.delete_page(p_account text, p_name text)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_page tree.pages%rowtype;
begin
  perform tree.lock_account(p_account);
  select * into v_page from tree.pages where name = p_name for update;
  if not found then
    return false;
  end if;
  if v_page.kind = 'personal' and v_page.owner_id = p_account then
    -- The page and its links go with the handle (on delete cascade).
    delete from tree.names where owner_id = p_account and kind in ('handle', 'old');
    return true;
  end if;
  if v_page.kind = 'org' and exists (
       select 1 from tree.names where name = p_name and kind = 'reserved' and assignee_id = p_account) then
    delete from tree.pages where id = v_page.id;
    return true;
  end if;
  return false;
end
$$;

comment on function tree.delete_page(text, text) is
  'Deletes a member''s own personal page and frees its handles, or the content of an organisation page assigned to them (tree.sql).';

-- A visit through tree.ppiirlandia.com/go/<id>: adds 1 to the link of a
-- visible page and returns where it goes; null when there is no such link or
-- its page is hidden. Nothing about the visitor is kept.
create or replace function tree.count_click(p_link bigint)
returns text
language sql
security definer
set search_path = pg_catalog, pg_temp
as $$
  with hit as (
    update tree.links l set clicks = l.clicks + 1
      from tree.pages p
     where l.id = p_link and p.id = l.page_id and p.hidden_at is null
    returning l.url
  )
  select url from hit
$$;

comment on function tree.count_click(bigint) is
  'Adds 1 to the click count of a link on a visible tree page and returns the link (tree.sql). No visitor data.';

-- ------------------------------------------------------------- grants --
revoke all on function tree.names_guard() from public;
revoke all on function tree.pages_guard() from public;
revoke all on function tree.lock_account(text) from public;
revoke all on function tree.save_page(text, text, text, text, text, jsonb, text) from public;
revoke all on function tree.change_handle(text, text) from public;
revoke all on function tree.delete_page(text, text) from public;
revoke all on function tree.count_click(bigint) from public;
revoke all on all tables in schema tree from public;
revoke all on all sequences in schema tree from public;

revoke all on all tables in schema tree from ppi_tree;
revoke all on all sequences in schema tree from ppi_tree;
revoke all on all functions in schema tree from ppi_tree;

grant usage on schema tree to ppi_tree;
grant select on tree.names, tree.pages, tree.links to ppi_tree;
grant execute on function tree.save_page(text, text, text, text, text, jsonb, text) to ppi_tree;
grant execute on function tree.change_handle(text, text) to ppi_tree;
grant execute on function tree.delete_page(text, text) to ppi_tree;
grant execute on function tree.count_click(bigint) to ppi_tree;

-- Checks: the role must stay this small.
do $$
declare
  r pg_roles%rowtype;
  problem text;
begin
  select * into r from pg_roles where rolname = 'ppi_tree';
  if r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolbypassrls or r.rolreplication or r.rolinherit then
    raise exception 'ppi_tree has more powers than it should';
  end if;
  if r.rolconnlimit <> 3 then
    raise exception 'ppi_tree must have a connection limit of 3';
  end if;
  if exists (select 1 from pg_auth_members m where m.member = r.oid) then
    raise exception 'ppi_tree must not be a member of any role';
  end if;

  -- Every table, view and column in every schema, also through PUBLIC:
  -- reading the three tree tables, nothing else.
  select string_agg(n.nspname || '.' || c.relname || '.' || a.attname || ' ' || p.priv, ', ') into problem
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(priv)
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
     and c.relkind in ('r', 'v', 'm', 'p', 'f')
     and has_column_privilege('ppi_tree', c.oid, a.attnum, p.priv)
     and not (n.nspname = 'tree' and c.relname in ('names', 'pages', 'links') and p.priv = 'SELECT');
  if problem is not null then
    raise exception 'ppi_tree can use a column it must not: %', problem;
  end if;
  select string_agg(n.nspname || '.' || c.relname, ', ') into problem
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
     and c.relkind in ('r', 'v', 'm', 'p', 'f')
     and has_table_privilege('ppi_tree', c.oid, 'delete, truncate, trigger');
  if problem is not null then
    raise exception 'ppi_tree can delete or empty tables: %', problem;
  end if;
  -- case: has_sequence_privilege fails on anything that is not a sequence.
  if exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
       and case when c.relkind = 'S' then has_sequence_privilege('ppi_tree', c.oid, 'usage, select, update') else false end
  ) then
    raise exception 'ppi_tree must not use any sequence';
  end if;
  select string_agg(nspname, ', ') into problem
    from pg_namespace
   where nspname not in ('pg_catalog', 'information_schema') and nspname not like 'pg\_%'
     and has_schema_privilege('ppi_tree', oid, 'create');
  if problem is not null then
    raise exception 'ppi_tree can create objects in: %', problem;
  end if;
  select string_agg(n.nspname || '.' || p.proname, ', ') into problem
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
     and has_function_privilege('ppi_tree', p.oid, 'execute')
     and p.oid not in (
       'tree.save_page(text, text, text, text, text, jsonb, text)'::regprocedure,
       'tree.change_handle(text, text)'::regprocedure,
       'tree.delete_page(text, text)'::regprocedure,
       'tree.count_click(bigint)'::regprocedure)
     -- Functions of extensions (for example pgcrypto) run with the caller's
     -- rights; only owner-rights functions matter.
     and p.prosecdef;
  if problem is not null then
    raise exception 'ppi_tree can run functions with their owner''s rights: %', problem;
  end if;
end $$;

commit;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'ppi_it_panel')
     and not has_column_privilege('ppi_it_panel', 'tree.pages', 'hidden_reason', 'select') then
    raise notice 'Now run it-panel.sql again, so the IT panel can list and hide pages and manage reserved names.';
  end if;
  if exists (select 1 from pg_roles where rolname = 'ppi_sso_backup')
     and not has_table_privilege('ppi_sso_backup', 'tree.pages', 'select') then
    raise notice 'Now run backup-role.sql again, so the daily backup can read the tree tables.';
  end if;
  -- (Nested: SQL does not promise to check the first condition first.)
  if to_regprocedure('ppi.purge_expired()') is not null then
    if position('tree.names' in pg_get_functiondef(to_regprocedure('ppi.purge_expired()'))) = 0 then
      raise notice 'Now run purge-role.sql again, so the daily clean-up deletes old handles after their 90 days.';
    end if;
  end if;
end $$;

\echo 'Done: the tree tables are ready; ppi_tree can read them and change pages only through the tree functions, and nothing else.'
