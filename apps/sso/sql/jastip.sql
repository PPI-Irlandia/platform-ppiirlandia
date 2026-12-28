-- PPI Irlandia SSO: the members' jastip posts of jastip.ppiirlandia.com
-- (schema jastip) and their limited role ppi_jastip (apps/jastip). Rules:
-- privacy notice v1.11 (sections 3, 5 and 6), apps/jastip/docs/data-map.md.
--
-- Run as role logto (the owner of Logto's tables), by the admin session, with
-- psql, NOT in the Neon console (roles made there get neon_superuser powers),
-- in this order (backup-role.sql lets the backup read the tables,
-- purge-role.sql lets the daily clean-up delete old contacts, details and
-- unsent drafts):
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/jastip.sql
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/backup-role.sql
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/purge-role.sql
--
-- The role gets a random throwaway password made inside the database, so no
-- password is typed, sent or logged. The admin session then resets it in the
-- Neon console (Roles > ppi_jastip > Reset password) and puts the connection
-- string only into the secret ppi-ie-jastip-config (apps/jastip/docs/setup.md).
--
-- jastip.posts: one jastip post.
--   state      draft       "Draf": the poster edits it
--              submitted   "Menunggu tinjauan": locked; the poster may withdraw it
--              revision    "Perlu revisi": the poster edits it again
--              rejected    "Ditolak" (final)
--              approved    "Disetujui": in the market at once, until the end
--                          of the Irish day of receive_by; the poster may
--                          change anything (changes are logged for the board)
--              closed      "Ditutup" by the poster (final; contact deleted)
--              removed     "Diturunkan" by the board (final; contact deleted)
--   author_id  the poster's Logto account; on delete cascade: a deleted
--              account takes all its posts with it at once
--   from_*, to_*  a GeoNames city (id, name, country); exactly one end is
--              Ireland (IE)
--   receive_by "Terima barang sampai"; handover "Barang diserahkan"
--   author_name  the poster's account name, copied at submission (consent);
--              deleted on Tutup, Turunkan, and 30 days after handover
--   customs_ack_at, contact_consent_at, notice_version  the two ticks
-- jastip.contacts: the poster's WhatsApp number and/or email. The role
--   cannot read this table: only jastip.reveal (counted, 20 a day) and the
--   poster's own jastip.my_post return a contact.
-- jastip.changes: what the poster changed after approval, old and new (for
--   the contact only that it changed).
-- jastip.decisions: the review log: who did what, why, and when.
-- jastip.reports: members' reports; the reporter is never shown.
-- jastip.contact_counts: how many contacts a member opened on an Irish day;
--   never which post. Deleted the next day.
--
-- A post is in the market while: state approved, receive_by is today or
-- later (Europe/Dublin), and its poster may still use Jastip Market: the
-- account exists, is not suspended, and holds a role with app:jastip on the
-- platform's API resource (Logto's users_roles, roles_scopes, scopes and
-- resources). A poster who loses the role leaves the market at once.
--
-- What ppi_jastip can do, and nothing else (it reads no table directly):
--   jastip.whoami / my_posts / my_post / create_post / save_post / set_left /
--     submit / withdraw / close_post / delete_post      the poster's own posts
--   jastip.market / market_post / reveal / report       the market
--   jastip.review_list / review_post / decide / remove_post / handle_reports
--     / seen_changes                                    the board (the app
--                                                       checks jastip:review;
--                                                       never on one's own post)
-- Every function checks the account ID it is given. The role cannot reach
-- Logto's tables, and is not a member of any role.
--
-- Safe to run again: the schema, tables and indexes are only created when
-- missing (the functions are replaced), the grants and checks are applied
-- again, and an existing role keeps its password.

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
  if to_regclass('public.users_roles') is null or to_regclass('public.roles_scopes') is null
     or to_regclass('public.scopes') is null or to_regclass('public.resources') is null then
    raise exception 'Logto''s role tables are missing: start the sign-in service once first';
  end if;
  if exists (select 1 from pg_roles where rolname = 'ppi_jastip') then
    raise notice 'Role ppi_jastip exists; keeping its password.';
  else
    execute format(
      'create role ppi_jastip login password %L nosuperuser nocreatedb nocreaterole noinherit nobypassrls noreplication connection limit 3',
      'Tmp-' || replace(gen_random_uuid()::text, '-', '') || '-' || upper(replace(gen_random_uuid()::text, '-', ''))
    );
  end if;
end $$;

alter role ppi_jastip set statement_timeout = '30s';
alter role ppi_jastip set idle_in_transaction_session_timeout = '30s';
alter role ppi_jastip set search_path = pg_catalog;

begin;

create schema if not exists jastip;
revoke all on schema jastip from public;

create table if not exists jastip.posts (
  id bigint generated always as identity primary key,
  author_id text not null references public.users (id) on delete cascade,
  state text not null default 'draft'
    check (state in ('draft', 'submitted', 'revision', 'rejected', 'approved', 'closed', 'removed')),
  rev integer not null default 1 check (rev >= 1),
  from_city integer check (from_city > 0),
  from_name text check (char_length(from_name) between 1 and 200 and from_name !~ '[[:cntrl:]]'),
  from_country text check (from_country ~ '^[A-Z]{2}$'),
  to_city integer check (to_city > 0),
  to_name text check (char_length(to_name) between 1 and 200 and to_name !~ '[[:cntrl:]]'),
  to_country text check (to_country ~ '^[A-Z]{2}$'),
  receive_by date not null,
  handover date not null,
  fee_amount numeric(11, 2) check (fee_amount > 0),
  fee_currency text check (fee_currency in ('EUR', 'IDR')),
  fee_unit text check (fee_unit in ('kg', 'item', 'total')),
  max_kg numeric(4, 1) check (max_kg between 0.5 and 100 and max_kg * 2 = trunc(max_kg * 2)),
  left_kg numeric(4, 1) check (left_kg >= 0 and left_kg * 2 = trunc(left_kg * 2)),
  left_updated_at timestamptz,
  -- Plain text; line breaks and tabs only.
  details text check (char_length(details) between 1 and 1000 and details !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'),
  author_name text check (char_length(author_name) between 1 and 128 and author_name !~ '[[:cntrl:]]'),
  customs_ack_at timestamptz,
  contact_consent_at timestamptz,
  notice_version text check (notice_version ~ '^[0-9]{1,3}\.[0-9]{1,3}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  submitted_at timestamptz,
  decided_at timestamptz,
  -- The last change after approval ("Diubah setelah ditinjau"), and when
  -- the board last looked at the changes.
  changed_at timestamptz,
  changes_seen_at timestamptz,
  closed_at timestamptz,
  -- When the clean-up deleted the details, fee and logs (6 months after
  -- handover); what stays is the short history.
  trimmed_at timestamptz,
  constraint posts_dates check (receive_by <= handover),
  constraint posts_from check ((from_city is null) = (from_name is null) and (from_city is null) = (from_country is null)),
  constraint posts_to check ((to_city is null) = (to_name is null) and (to_city is null) = (to_country is null)),
  -- One end is Ireland, the other is not.
  constraint posts_route check (from_country is null or to_country is null or ((from_country = 'IE') <> (to_country = 'IE'))),
  constraint posts_fee check ((fee_amount is null) = (fee_currency is null) and (fee_amount is null) = (fee_unit is null)),
  constraint posts_fee_eur check (fee_currency is distinct from 'EUR' or fee_amount <= 10000),
  constraint posts_fee_idr check (fee_currency is distinct from 'IDR' or (fee_amount = trunc(fee_amount) and fee_amount <= 100000000)),
  constraint posts_left check (left_kg is null or (max_kg is not null and left_kg <= max_kg)),
  -- Everything but a draft (and "perlu revisi") was sent complete, with
  -- both ticks; the clean-up may delete the fee later.
  constraint posts_sent check (state in ('draft', 'revision') or (
        from_city is not null and to_city is not null and max_kg is not null and left_kg is not null
    and submitted_at is not null and customs_ack_at is not null and contact_consent_at is not null
    and notice_version is not null and (fee_amount is not null or trimmed_at is not null))),
  constraint posts_draft check (state <> 'draft' or (author_name is null and customs_ack_at is null and contact_consent_at is null))
);

create index if not exists posts_author on jastip.posts (author_id);
create index if not exists posts_market on jastip.posts (state, receive_by);

create table if not exists jastip.contacts (
  post_id bigint primary key references jastip.posts (id) on delete cascade,
  whatsapp text check (whatsapp ~ '^\+[1-9][0-9]{7,14}$'),
  email text check (char_length(email) between 3 and 254 and email ~ '^[^[:space:][:cntrl:]@]+@[^[:space:][:cntrl:]@]+\.[^[:space:][:cntrl:]@]+$'),
  constraint contacts_one check (whatsapp is not null or email is not null)
);

create table if not exists jastip.changes (
  id bigint generated always as identity primary key,
  post_id bigint not null references jastip.posts (id) on delete cascade,
  field text not null check (field in ('from', 'to', 'receive_by', 'handover', 'fee', 'max_kg', 'details', 'contact')),
  old_value jsonb check (octet_length(old_value::text) <= 4000),
  new_value jsonb check (octet_length(new_value::text) <= 4000),
  changed_at timestamptz not null default now(),
  -- Never the old or new contact: only that it changed.
  constraint changes_contact check (field <> 'contact' or (old_value is null and new_value is null))
);

create index if not exists changes_post on jastip.changes (post_id, changed_at);

create table if not exists jastip.decisions (
  id bigint generated always as identity primary key,
  post_id bigint not null references jastip.posts (id) on delete cascade,
  decision text not null check (decision in ('submitted', 'withdrawn', 'revision', 'rejected', 'approved', 'closed', 'removed')),
  reason text check (char_length(reason) between 10 and 1000 and reason !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'),
  decided_by text references public.users (id) on delete set null,
  decided_at timestamptz not null default now(),
  constraint decisions_reason check ((decision in ('revision', 'rejected', 'removed')) = (reason is not null))
);

create index if not exists decisions_post on jastip.decisions (post_id, decided_at);

create table if not exists jastip.reports (
  id bigint generated always as identity primary key,
  post_id bigint not null references jastip.posts (id) on delete cascade,
  reporter_id text not null references public.users (id) on delete cascade,
  reason text not null check (reason in ('prohibited', 'scam', 'wrong', 'other')),
  note text check (char_length(note) between 1 and 500 and note !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'),
  created_at timestamptz not null default now(),
  handled_at timestamptz,
  handled_by text references public.users (id) on delete set null,
  unique (post_id, reporter_id)
);

create index if not exists reports_reporter on jastip.reports (reporter_id, created_at);

create table if not exists jastip.contact_counts (
  account_id text not null references public.users (id) on delete cascade,
  day date not null,
  n integer not null check (n between 1 and 20),
  primary key (account_id, day)
);

-- Errors the functions raise (the app maps them to messages):
--   JA001 no such post, or not one the account may see
--   JA002 changed elsewhere first (rev)
--   JA003 no account
--   JA004 not possible in this state
--   JA005 5 drafts (with "perlu revisi") already
--   JA006 3 open posts (waiting and live) already
--   JA007 20 contacts today already
--   JA008 5 reports today already
--   JA009 invalid input
--   JA010 one's own post (review, take-down, report)
--   JA011 the account has no name
--   JA012 already reported

-- Today in Ireland: posts leave the market at the end of the Irish day.
create or replace function jastip.today()
returns date
language sql
stable
set search_path = pg_catalog, pg_temp
as $$
  select (now() at time zone 'Europe/Dublin')::date
$$;

create or replace function jastip.check_account(p_account text)
returns void
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
begin
  if p_account is null or p_account !~ '^[A-Za-z0-9_-]{1,64}$'
     or not exists (select 1 from public.users where id = p_account and tenant_id = 'default') then
    raise exception 'jastip: no account' using errcode = 'JA003';
  end if;
end
$$;

-- May this account use Jastip Market now? Exists, not suspended, and one of
-- its roles holds app:jastip on the platform's API resource.
create or replace function jastip.member_ok(p_account text)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1
      from public.users u
      join public.users_roles ur on ur.user_id = u.id and ur.tenant_id = u.tenant_id
      join public.roles_scopes rs on rs.role_id = ur.role_id and rs.tenant_id = u.tenant_id
      join public.scopes s on s.id = rs.scope_id and s.tenant_id = u.tenant_id
      join public.resources r on r.id = s.resource_id and r.tenant_id = u.tenant_id
     where u.id = p_account and u.tenant_id = 'default' and not u.is_suspended
       and s.name = 'app:jastip' and r.indicator = 'https://platform.ppiirlandia.com/apps')
$$;

create or replace function jastip.live(p jastip.posts)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $$
  select p.state = 'approved' and p.receive_by >= jastip.today()
$$;

create or replace function jastip.in_market(p jastip.posts)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $$
  select jastip.live(p) and jastip.member_ok(p.author_id)
$$;

-- What the page shows as the status: the state, or for a post whose
-- receive_by passed, "done" (was live) or "expired" (never approved).
create or replace function jastip.status(p jastip.posts)
returns text
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $$
  select case
    when p.state in ('approved', 'submitted') and p.receive_by < jastip.today()
      then case p.state when 'approved' then 'done' else 'expired' end
    else p.state end
$$;

-- An unsent draft whose receive_by passed: hidden at once, deleted by the
-- daily clean-up.
create or replace function jastip.gone(p jastip.posts)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $$
  select p.state in ('draft', 'revision') and p.receive_by < jastip.today()
$$;

create or replace function jastip.clean_name(p_name text)
returns text
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select nullif(btrim(left(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', '', 'g'), 128)), '')
$$;

create or replace function jastip.city(p_id integer, p_name text, p_country text)
returns jsonb
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select case when p_id is null then null
              else jsonb_build_object('id', p_id, 'name', p_name, 'country', p_country) end
$$;

create or replace function jastip.fee(p jastip.posts)
returns jsonb
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select case when p.fee_amount is null then null
              else jsonb_build_object('amount', p.fee_amount, 'currency', p.fee_currency, 'unit', p.fee_unit) end
$$;

-- A post as the page sees it in a list (never the name or the contact).
create or replace function jastip.card(p jastip.posts)
returns jsonb
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $$
  select jsonb_build_object(
    'id', p.id,
    'status', jastip.status(p),
    'from', jastip.city(p.from_city, p.from_name, p.from_country),
    'to', jastip.city(p.to_city, p.to_name, p.to_country),
    'receiveBy', p.receive_by,
    'handover', p.handover,
    'fee', jastip.fee(p),
    'maxKg', p.max_kg,
    'leftKg', p.left_kg,
    'leftUpdatedAt', p.left_updated_at,
    'changedAt', p.changed_at)
$$;

-- The account's own name (Logto), for "Buka jastip".
create or replace function jastip.whoami(p_account text)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  perform jastip.check_account(p_account);
  return (select jsonb_build_object('name', jastip.clean_name(u.name))
            from public.users u where u.id = p_account and u.tenant_id = 'default');
end
$$;

-- The poster's own post, locked; an unsent draft whose date passed is gone.
create or replace function jastip.own(p_account text, p_id bigint)
returns jastip.posts
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  p jastip.posts%rowtype;
begin
  perform jastip.check_account(p_account);
  select * into p from jastip.posts where id = p_id for update;
  if not found or p.author_id is distinct from p_account or jastip.gone(p) then
    raise exception 'jastip: no such post' using errcode = 'JA001';
  end if;
  return p;
end
$$;

-- A post for the board, locked: anything once sent; never the board
-- member's own (p_own_ok lets the board read their own).
create or replace function jastip.board(p_account text, p_id bigint, p_own_ok boolean default false)
returns jastip.posts
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  p jastip.posts%rowtype;
begin
  perform jastip.check_account(p_account);
  select * into p from jastip.posts where id = p_id for update;
  if not found or p.state = 'draft' or jastip.gone(p) then
    raise exception 'jastip: no such post' using errcode = 'JA001';
  end if;
  if not p_own_ok and p.author_id = p_account then
    raise exception 'jastip: own post' using errcode = 'JA010';
  end if;
  return p;
end
$$;

create or replace function jastip.bad(p_what text)
returns void
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  raise exception 'jastip: %', p_what using errcode = 'JA009';
end
$$;

-- Reads and checks the fields of a post (the app checked them first and
-- looked the cities up in its GeoNames list). Dates: today to 12 months
-- ahead in Ireland, receive_by on or before handover.
create or replace function jastip.fields(p jsonb,
  out from_city integer, out from_name text, out from_country text,
  out to_city integer, out to_name text, out to_country text,
  out receive_by date, out handover date,
  out fee_amount numeric, out fee_currency text, out fee_unit text,
  out max_kg numeric, out left_kg numeric, out details text,
  out whatsapp text, out email text)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  today date := jastip.today();
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    perform jastip.bad('fields');
  end if;
  if jsonb_typeof(p -> 'from') = 'object' then
    from_city := (p #>> '{from,id}')::integer;
    from_name := p #>> '{from,name}';
    from_country := p #>> '{from,country}';
  end if;
  if jsonb_typeof(p -> 'to') = 'object' then
    to_city := (p #>> '{to,id}')::integer;
    to_name := p #>> '{to,name}';
    to_country := p #>> '{to,country}';
  end if;
  receive_by := (p ->> 'receiveBy')::date;
  handover := (p ->> 'handover')::date;
  if receive_by is null or handover is null then
    perform jastip.bad('dates');
  end if;
  if receive_by < today or handover > (today + interval '12 months')::date or receive_by > handover then
    perform jastip.bad('dates');
  end if;
  if jsonb_typeof(p -> 'fee') = 'object' then
    fee_amount := (p #>> '{fee,amount}')::numeric;
    fee_currency := p #>> '{fee,currency}';
    fee_unit := p #>> '{fee,unit}';
    if fee_currency = 'EUR' and fee_amount <> round(fee_amount, 2) then
      perform jastip.bad('fee');
    end if;
  end if;
  max_kg := (p ->> 'maxKg')::numeric;
  left_kg := (p ->> 'leftKg')::numeric;
  details := nullif(p ->> 'details', '');
  whatsapp := nullif(p ->> 'whatsapp', '');
  email := nullif(p ->> 'email', '');
end
$$;

-- The poster's own posts: open ones and the history ("Riwayat jastip saya").
create or replace function jastip.my_posts(p_account text)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  perform jastip.check_account(p_account);
  return coalesce((
    select jsonb_agg(jastip.card(p) || jsonb_build_object('updatedAt', p.updated_at, 'trimmed', p.trimmed_at is not null)
                     order by p.receive_by, p.id)
      from jastip.posts p
     where p.author_id = p_account and not jastip.gone(p)), '[]'::jsonb);
end
$$;

-- One of the poster's own posts, with its contact and the board's reasons
-- (never who decided).
create or replace function jastip.my_post(p_account text, p_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  p jastip.posts%rowtype;
  c jastip.contacts%rowtype;
begin
  p := jastip.own(p_account, p_id);
  select * into c from jastip.contacts where post_id = p.id;
  return jastip.card(p) || jsonb_build_object(
    'rev', p.rev,
    'details', p.details,
    'whatsapp', c.whatsapp,
    'email', c.email,
    'authorName', p.author_name,
    'submittedAt', p.submitted_at,
    'decidedAt', p.decided_at,
    'closedAt', p.closed_at,
    'updatedAt', p.updated_at,
    'trimmed', p.trimmed_at is not null,
    'decisions', coalesce((
      select jsonb_agg(jsonb_build_object('decision', d.decision, 'reason', d.reason, 'at', d.decided_at)
                       order by d.decided_at, d.id)
        from jastip.decisions d where d.post_id = p.id), '[]'::jsonb));
end
$$;

create or replace function jastip.put_contact(p_id bigint, p_whatsapp text, p_email text)
returns void
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
begin
  if p_whatsapp is null and p_email is null then
    delete from jastip.contacts where post_id = p_id;
  else
    insert into jastip.contacts (post_id, whatsapp, email) values (p_id, p_whatsapp, p_email)
      on conflict (post_id) do update set whatsapp = excluded.whatsapp, email = excluded.email;
  end if;
end
$$;

-- A new draft. At most 5 drafts (and "perlu revisi") per member. Both
-- dates are needed from the start: an unsent draft goes when receive_by
-- passes.
create or replace function jastip.create_post(p_account text, p jsonb)
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  f record;
  new_id bigint;
begin
  perform jastip.check_account(p_account);
  perform 1 from public.users where id = p_account for update;
  if (select count(*) from jastip.posts x where x.author_id = p_account and x.state in ('draft', 'revision')
        and not jastip.gone(x)) >= 5 then
    raise exception 'jastip: too many drafts' using errcode = 'JA005';
  end if;
  f := jastip.fields(p);
  insert into jastip.posts (author_id, from_city, from_name, from_country, to_city, to_name, to_country,
                            receive_by, handover, fee_amount, fee_currency, fee_unit, max_kg, left_kg, details)
  values (p_account, f.from_city, f.from_name, f.from_country, f.to_city, f.to_name, f.to_country,
          f.receive_by, f.handover, f.fee_amount, f.fee_currency, f.fee_unit, f.max_kg, f.left_kg, f.details)
  returning id into new_id;
  perform jastip.put_contact(new_id, f.whatsapp, f.email);
  return new_id;
end
$$;

-- Saves a post. A draft or "perlu revisi": any field. A live post: any
-- field, live at once; each change is logged for the board (the contact
-- only as "changed") and the post shows "Diubah setelah ditinjau". A change
-- of only the weight left is not a change. p_rev must be the copy the
-- poster has. Returns the new rev.
create or replace function jastip.save_post(p_account text, p_id bigint, p_rev integer, p jsonb)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  o jastip.posts%rowtype;
  oc jastip.contacts%rowtype;
  f record;
  n integer := 0;
  new_rev integer;
begin
  o := jastip.own(p_account, p_id);
  if not (o.state in ('draft', 'revision') or jastip.live(o)) then
    raise exception 'jastip: locked' using errcode = 'JA004';
  end if;
  if p_rev is distinct from o.rev then
    raise exception 'jastip: changed elsewhere' using errcode = 'JA002';
  end if;
  f := jastip.fields(p);
  select * into oc from jastip.contacts where post_id = p_id;

  if o.state = 'approved' then
    -- Live: still complete, with a contact.
    if f.from_city is null or f.to_city is null or f.fee_amount is null or f.max_kg is null or f.left_kg is null
       or (f.whatsapp is null and f.email is null) then
      perform jastip.bad('incomplete');
    end if;
    if (o.from_city, o.from_name, o.from_country) is distinct from (f.from_city, f.from_name, f.from_country) then
      insert into jastip.changes (post_id, field, old_value, new_value)
      values (p_id, 'from', jastip.city(o.from_city, o.from_name, o.from_country), jastip.city(f.from_city, f.from_name, f.from_country));
      n := n + 1;
    end if;
    if (o.to_city, o.to_name, o.to_country) is distinct from (f.to_city, f.to_name, f.to_country) then
      insert into jastip.changes (post_id, field, old_value, new_value)
      values (p_id, 'to', jastip.city(o.to_city, o.to_name, o.to_country), jastip.city(f.to_city, f.to_name, f.to_country));
      n := n + 1;
    end if;
    if o.receive_by is distinct from f.receive_by then
      insert into jastip.changes (post_id, field, old_value, new_value) values (p_id, 'receive_by', to_jsonb(o.receive_by), to_jsonb(f.receive_by));
      n := n + 1;
    end if;
    if o.handover is distinct from f.handover then
      insert into jastip.changes (post_id, field, old_value, new_value) values (p_id, 'handover', to_jsonb(o.handover), to_jsonb(f.handover));
      n := n + 1;
    end if;
    if (o.fee_amount, o.fee_currency, o.fee_unit) is distinct from (f.fee_amount, f.fee_currency, f.fee_unit) then
      insert into jastip.changes (post_id, field, old_value, new_value)
      values (p_id, 'fee', jastip.fee(o),
              jsonb_build_object('amount', f.fee_amount::numeric(11, 2), 'currency', f.fee_currency, 'unit', f.fee_unit));
      n := n + 1;
    end if;
    if o.max_kg is distinct from f.max_kg then
      insert into jastip.changes (post_id, field, old_value, new_value) values (p_id, 'max_kg', to_jsonb(o.max_kg), to_jsonb(f.max_kg::numeric(4, 1)));
      n := n + 1;
    end if;
    if o.details is distinct from f.details then
      insert into jastip.changes (post_id, field, old_value, new_value) values (p_id, 'details', to_jsonb(o.details), to_jsonb(f.details));
      n := n + 1;
    end if;
    if (oc.whatsapp, oc.email) is distinct from (f.whatsapp, f.email) then
      insert into jastip.changes (post_id, field) values (p_id, 'contact');
      n := n + 1;
    end if;
  end if;

  update jastip.posts
     set from_city = f.from_city, from_name = f.from_name, from_country = f.from_country,
         to_city = f.to_city, to_name = f.to_name, to_country = f.to_country,
         receive_by = f.receive_by, handover = f.handover,
         fee_amount = f.fee_amount, fee_currency = f.fee_currency, fee_unit = f.fee_unit,
         max_kg = f.max_kg, left_kg = f.left_kg, details = f.details,
         left_updated_at = case when left_kg is distinct from f.left_kg::numeric(4, 1) and state = 'approved'
                                then now() else left_updated_at end,
         changed_at = case when n > 0 then now() else changed_at end,
         rev = rev + 1, updated_at = now()
   where id = p_id
   returning rev into new_rev;
  perform jastip.put_contact(p_id, f.whatsapp, f.email);
  return new_rev;
end
$$;

-- "Sisa berat" of a live post: not a change for the board. Returns the new rev.
create or replace function jastip.set_left(p_account text, p_id bigint, p_left numeric)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  o jastip.posts%rowtype;
  new_rev integer;
begin
  o := jastip.own(p_account, p_id);
  if not jastip.live(o) then
    raise exception 'jastip: not live' using errcode = 'JA004';
  end if;
  if p_left is null or p_left < 0 or p_left > o.max_kg or p_left * 2 <> trunc(p_left * 2) then
    perform jastip.bad('left');
  end if;
  update jastip.posts set left_kg = p_left, left_updated_at = now(), rev = rev + 1, updated_at = now()
   where id = p_id returning rev into new_rev;
  return new_rev;
end
$$;

-- Sends a draft (or "perlu revisi") for review with the two ticks. The name
-- is the account's name now. At most 3 open posts (waiting and live).
create or replace function jastip.submit(p_account text, p_id bigint, p_rev integer, p_customs boolean,
                                         p_consent boolean, p_notice_version text)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  o jastip.posts%rowtype;
  who text;
  new_rev integer;
begin
  o := jastip.own(p_account, p_id);
  perform 1 from public.users where id = p_account for update;
  if o.state not in ('draft', 'revision') then
    raise exception 'jastip: locked' using errcode = 'JA004';
  end if;
  if p_rev is distinct from o.rev then
    raise exception 'jastip: changed elsewhere' using errcode = 'JA002';
  end if;
  if p_customs is not true or p_consent is not true or p_notice_version is null
     or p_notice_version !~ '^[0-9]{1,3}\.[0-9]{1,3}$' then
    perform jastip.bad('ticks');
  end if;
  if o.from_city is null or o.to_city is null or o.fee_amount is null or o.max_kg is null or o.left_kg is null
     or not exists (select 1 from jastip.contacts where post_id = p_id) then
    perform jastip.bad('incomplete');
  end if;
  if o.receive_by < jastip.today() then
    perform jastip.bad('dates');
  end if;
  if (select count(*) from jastip.posts x
       where x.author_id = p_account and x.state in ('submitted', 'approved') and x.receive_by >= jastip.today()) >= 3 then
    raise exception 'jastip: too many open posts' using errcode = 'JA006';
  end if;
  select jastip.clean_name(name) into who from public.users where id = p_account;
  if who is null then
    raise exception 'jastip: no name' using errcode = 'JA011';
  end if;
  update jastip.posts
     set state = 'submitted', author_name = who, customs_ack_at = now(), contact_consent_at = now(),
         notice_version = p_notice_version, submitted_at = now(), rev = rev + 1, updated_at = now()
   where id = p_id
   returning rev into new_rev;
  insert into jastip.decisions (post_id, decision, decided_by) values (p_id, 'submitted', p_account);
  return new_rev;
end
$$;

-- "Tarik kembali": a waiting post back to Draf (the ticks are asked again).
create or replace function jastip.withdraw(p_account text, p_id bigint)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  o jastip.posts%rowtype;
  new_rev integer;
begin
  o := jastip.own(p_account, p_id);
  if o.state <> 'submitted' or o.receive_by < jastip.today() then
    raise exception 'jastip: not waiting' using errcode = 'JA004';
  end if;
  update jastip.posts
     set state = 'draft', author_name = null, customs_ack_at = null, contact_consent_at = null,
         rev = rev + 1, updated_at = now()
   where id = p_id
   returning rev into new_rev;
  insert into jastip.decisions (post_id, decision, decided_by) values (p_id, 'withdrawn', p_account);
  return new_rev;
end
$$;

-- "Tutup jastip": final. The contact is deleted and the name hidden at once.
create or replace function jastip.close_post(p_account text, p_id bigint)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  o jastip.posts%rowtype;
begin
  o := jastip.own(p_account, p_id);
  if o.state <> 'approved' then
    raise exception 'jastip: not approved' using errcode = 'JA004';
  end if;
  delete from jastip.contacts where post_id = p_id;
  update jastip.posts set state = 'closed', author_name = null, closed_at = now(), rev = rev + 1, updated_at = now()
   where id = p_id;
  insert into jastip.decisions (post_id, decision, decided_by) values (p_id, 'closed', p_account);
end
$$;

-- Deletes a draft (or "perlu revisi"), or a post from the history. A
-- waiting post is withdrawn first, a live one closed first.
create or replace function jastip.delete_post(p_account text, p_id bigint)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  o jastip.posts%rowtype;
begin
  o := jastip.own(p_account, p_id);
  if o.state in ('submitted', 'approved') and o.receive_by >= jastip.today() then
    raise exception 'jastip: still open' using errcode = 'JA004';
  end if;
  delete from jastip.posts where id = p_id;
end
$$;

-- The market: every live post, as cards (no name, no contact).
create or replace function jastip.market(p_account text)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  perform jastip.check_account(p_account);
  return coalesce((
    select jsonb_agg(jastip.card(p) || jsonb_build_object('own', p.author_id = p_account) order by p.receive_by, p.id)
      from jastip.posts p
     where jastip.in_market(p)), '[]'::jsonb);
end
$$;

-- One live post: the card, the details and the poster's name; never the
-- contact (jastip.reveal).
create or replace function jastip.market_post(p_account text, p_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  p jastip.posts%rowtype;
begin
  perform jastip.check_account(p_account);
  select * into p from jastip.posts where id = p_id;
  if not found or not jastip.in_market(p) then
    raise exception 'jastip: no such post' using errcode = 'JA001';
  end if;
  return jastip.card(p) || jsonb_build_object(
    'details', p.details,
    'authorName', p.author_name,
    'own', p.author_id = p_account,
    'reported', exists (select 1 from jastip.reports r where r.post_id = p.id and r.reporter_id = p_account));
end
$$;

-- "Hubungi": the poster's name and contact for one live post, counted: at
-- most 20 a day per member (Irish day). Only the number is kept, never the
-- post. One's own post is not counted.
create or replace function jastip.reveal(p_account text, p_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  p jastip.posts%rowtype;
  c jastip.contacts%rowtype;
  today date := jastip.today();
  used integer;
begin
  perform jastip.check_account(p_account);
  select * into p from jastip.posts where id = p_id;
  if not found or not jastip.in_market(p) then
    raise exception 'jastip: no such post' using errcode = 'JA001';
  end if;
  select * into c from jastip.contacts where post_id = p_id;
  if not found then
    raise exception 'jastip: no contact' using errcode = 'JA001';
  end if;
  if p.author_id <> p_account then
    delete from jastip.contact_counts where account_id = p_account and day < today;
    insert into jastip.contact_counts (account_id, day, n) values (p_account, today, 1)
      on conflict (account_id, day) do update set n = jastip.contact_counts.n + 1
      where jastip.contact_counts.n < 20
    returning n into used;
    if used is null then
      raise exception 'jastip: contact limit' using errcode = 'JA007';
    end if;
  end if;
  return jsonb_build_object('name', p.author_name, 'whatsapp', c.whatsapp, 'email', c.email,
                            'left', case when p.author_id = p_account then null else 20 - used end);
end
$$;

-- "Laporkan": one report per post per member, 5 a day, never one's own post.
create or replace function jastip.report(p_account text, p_id bigint, p_reason text, p_note text)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  p jastip.posts%rowtype;
begin
  perform jastip.check_account(p_account);
  perform 1 from public.users where id = p_account for update;
  select * into p from jastip.posts where id = p_id;
  if not found or not jastip.in_market(p) then
    raise exception 'jastip: no such post' using errcode = 'JA001';
  end if;
  if p.author_id = p_account then
    raise exception 'jastip: own post' using errcode = 'JA010';
  end if;
  if p_reason is null or p_reason not in ('prohibited', 'scam', 'wrong', 'other') then
    perform jastip.bad('reason');
  end if;
  if exists (select 1 from jastip.reports where post_id = p_id and reporter_id = p_account) then
    raise exception 'jastip: already reported' using errcode = 'JA012';
  end if;
  if (select count(*) from jastip.reports
       where reporter_id = p_account
         and (created_at at time zone 'Europe/Dublin')::date = jastip.today()) >= 5 then
    raise exception 'jastip: report limit' using errcode = 'JA008';
  end if;
  insert into jastip.reports (post_id, reporter_id, reason, note) values (p_id, p_account, p_reason, nullif(p_note, ''));
end
$$;

-- The board's list: waiting posts (soonest receive_by first, with the days
-- left), live posts with open reports, and live posts changed since the
-- board last looked. The board's own posts are marked.
create or replace function jastip.review_list(p_account text)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  today date := jastip.today();
begin
  perform jastip.check_account(p_account);
  return jsonb_build_object(
    'waiting', coalesce((
      select jsonb_agg(jastip.card(p) || jsonb_build_object(
               'submittedAt', p.submitted_at, 'daysLeft', p.receive_by - today, 'own', p.author_id = p_account)
             order by p.receive_by, p.submitted_at, p.id)
        from jastip.posts p
       where p.state = 'submitted' and p.receive_by >= today and jastip.member_ok(p.author_id)), '[]'::jsonb),
    'reported', coalesce((
      select jsonb_agg(jastip.card(p) || jsonb_build_object('reports', r.n, 'lastReportAt', r.last, 'own', p.author_id = p_account)
             order by r.last desc, p.id)
        from jastip.posts p
        join (select post_id, count(*) as n, max(created_at) as last from jastip.reports
               where handled_at is null group by post_id) r on r.post_id = p.id
       where jastip.in_market(p)), '[]'::jsonb),
    'changed', coalesce((
      select jsonb_agg(jastip.card(p) || jsonb_build_object('own', p.author_id = p_account) order by p.changed_at desc, p.id)
        from jastip.posts p
       where jastip.in_market(p) and p.changed_at > coalesce(p.changes_seen_at, '-infinity'::timestamptz)), '[]'::jsonb));
end
$$;

-- One post for the board: everything but the contact (only which kinds it
-- has), the poster's name, the review log with the board members' names,
-- the changes after approval, the reports (never the reporter) and the
-- poster's other posts (short history).
create or replace function jastip.review_post(p_account text, p_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  p jastip.posts%rowtype;
begin
  p := jastip.board(p_account, p_id, true);
  return jastip.card(p) || jsonb_build_object(
    'details', p.details,
    'authorName', p.author_name,
    'own', p.author_id = p_account,
    'inMarket', jastip.in_market(p),
    'posterActive', jastip.member_ok(p.author_id),
    'daysLeft', p.receive_by - jastip.today(),
    'hasWhatsapp', exists (select 1 from jastip.contacts c where c.post_id = p.id and c.whatsapp is not null),
    'hasEmail', exists (select 1 from jastip.contacts c where c.post_id = p.id and c.email is not null),
    'submittedAt', p.submitted_at,
    'decidedAt', p.decided_at,
    'closedAt', p.closed_at,
    'trimmed', p.trimmed_at is not null,
    'changesSeenAt', p.changes_seen_at,
    'decisions', coalesce((
      select jsonb_agg(jsonb_build_object(
               'decision', d.decision, 'reason', d.reason, 'at', d.decided_at,
               'by', case when d.decided_by is null then null
                          when d.decided_by = p.author_id then 'poster'
                          else coalesce(jastip.clean_name(u.name), 'board') end)
             order by d.decided_at, d.id)
        from jastip.decisions d left join public.users u on u.id = d.decided_by
       where d.post_id = p.id), '[]'::jsonb),
    'changes', coalesce((
      select jsonb_agg(jsonb_build_object('field', c.field, 'old', c.old_value, 'new', c.new_value, 'at', c.changed_at)
             order by c.changed_at desc, c.id desc)
        from jastip.changes c where c.post_id = p.id), '[]'::jsonb),
    'reports', coalesce((
      select jsonb_agg(jsonb_build_object('reason', r.reason, 'note', r.note, 'at', r.created_at, 'handled', r.handled_at is not null)
             order by r.created_at desc, r.id desc)
        from jastip.reports r where r.post_id = p.id), '[]'::jsonb),
    'history', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', x.id, 'status', jastip.status(x),
               'from', jastip.city(x.from_city, x.from_name, x.from_country),
               'to', jastip.city(x.to_city, x.to_name, x.to_country),
               'receiveBy', x.receive_by, 'handover', x.handover, 'maxKg', x.max_kg)
             order by x.receive_by desc, x.id desc)
        from jastip.posts x
       where x.author_id = p.author_id and x.id <> p.id and x.state <> 'draft' and not jastip.gone(x)), '[]'::jsonb));
end
$$;

-- The board's decision on a waiting post: revision and rejected need a
-- reason (10 to 1000 characters); approved puts it in the market at once.
-- Never on one's own post.
create or replace function jastip.decide(p_account text, p_id bigint, p_decision text, p_reason text)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  p jastip.posts%rowtype;
  why text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  p := jastip.board(p_account, p_id);
  if p.state <> 'submitted' or p.receive_by < jastip.today() or not jastip.member_ok(p.author_id) then
    raise exception 'jastip: not waiting' using errcode = 'JA004';
  end if;
  if p_decision is null or p_decision not in ('revision', 'rejected', 'approved') then
    perform jastip.bad('decision');
  end if;
  if p_decision = 'approved' then
    why := null;
  elsif why is null or char_length(why) not between 10 and 1000 then
    perform jastip.bad('reason');
  end if;
  update jastip.posts
     set state = p_decision, decided_at = now(), rev = rev + 1, updated_at = now(),
         left_updated_at = case when p_decision = 'approved' then now() else left_updated_at end,
         -- "Perlu revisi" is a draft again: the ticks are asked again.
         author_name = case when p_decision = 'revision' then null else author_name end,
         customs_ack_at = case when p_decision = 'revision' then null else customs_ack_at end,
         contact_consent_at = case when p_decision = 'revision' then null else contact_consent_at end
   where id = p_id;
  if p_decision = 'rejected' then
    -- Never shown: the contact goes now.
    delete from jastip.contacts where post_id = p_id;
    update jastip.posts set author_name = null where id = p_id;
  end if;
  insert into jastip.decisions (post_id, decision, reason, decided_by) values (p_id, p_decision, why, p_account);
end
$$;

-- "Turunkan": the board takes an approved post down, with a reason. Final;
-- the contact is deleted and the name hidden at once.
create or replace function jastip.remove_post(p_account text, p_id bigint, p_reason text)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  p jastip.posts%rowtype;
  why text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  p := jastip.board(p_account, p_id);
  if p.state <> 'approved' then
    raise exception 'jastip: not approved' using errcode = 'JA004';
  end if;
  if why is null or char_length(why) not between 10 and 1000 then
    perform jastip.bad('reason');
  end if;
  delete from jastip.contacts where post_id = p_id;
  update jastip.posts set state = 'removed', author_name = null, decided_at = now(), rev = rev + 1, updated_at = now()
   where id = p_id;
  insert into jastip.decisions (post_id, decision, reason, decided_by) values (p_id, 'removed', why, p_account);
end
$$;

-- The board marks a post's open reports as dealt with.
create or replace function jastip.handle_reports(p_account text, p_id bigint)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  n integer;
begin
  perform jastip.board(p_account, p_id);
  update jastip.reports set handled_at = now(), handled_by = p_account where post_id = p_id and handled_at is null;
  get diagnostics n = row_count;
  return n;
end
$$;

-- The board saw the changes made after approval.
create or replace function jastip.seen_changes(p_account text, p_id bigint)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  perform jastip.board(p_account, p_id);
  update jastip.posts set changes_seen_at = now() where id = p_id;
end
$$;

-- The daily clean-up (privacy notice v1.11 section 6), run by
-- ppi.purge_expired() (purge-role.sql) as the owner. Returns the number of
-- rows deleted or emptied.
create or replace function jastip.purge_expired()
returns integer
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  today date := jastip.today();
  total integer := 0;
  n integer;
begin
  -- Unsent drafts (and "perlu revisi") once receive_by passed.
  delete from jastip.posts where state in ('draft', 'revision') and receive_by < today;
  get diagnostics n = row_count;
  total := total + n;

  -- Yesterday's contact counts.
  delete from jastip.contact_counts where day < today;
  get diagnostics n = row_count;
  total := total + n;

  -- 30 days after handover: the contact and the copy of the name.
  delete from jastip.contacts c using jastip.posts p
   where p.id = c.post_id and p.handover + 30 < today;
  get diagnostics n = row_count;
  total := total + n;
  update jastip.posts set author_name = null where author_name is not null and handover + 30 < today;
  get diagnostics n = row_count;
  total := total + n;

  -- 6 months after handover: the details, the fee, the change log, the
  -- review log and the reports. The short history stays (route, dates,
  -- maximum weight, status) until the member deletes it.
  with old as (
    select id from jastip.posts where trimmed_at is null and (handover + interval '6 months')::date < today
  ), c as (
    delete from jastip.changes where post_id in (select id from old) returning 1
  ), d as (
    delete from jastip.decisions where post_id in (select id from old) returning 1
  ), r as (
    delete from jastip.reports where post_id in (select id from old) returning 1
  ), u as (
    update jastip.posts p
       set details = null, fee_amount = null, fee_currency = null, fee_unit = null, trimmed_at = now()
     where p.id in (select id from old)
    returning 1
  )
  select (select count(*) from c) + (select count(*) from d) + (select count(*) from r) + (select count(*) from u) into n;
  total := total + n;
  return total;
end
$$;

comment on function jastip.purge_expired() is
  'PPI Jastip Market: deletes unsent drafts after receive_by, contact counts after the day, contacts and names 30 days after handover, details, fees and logs 6 months after handover (apps/sso/sql/jastip.sql, privacy notice v1.11).';

revoke all on all functions in schema jastip from public;
revoke all on all tables in schema jastip from public;
revoke all on all sequences in schema jastip from public;

revoke all on all tables in schema jastip from ppi_jastip;
revoke all on all sequences in schema jastip from ppi_jastip;
revoke all on all functions in schema jastip from ppi_jastip;

grant usage on schema jastip to ppi_jastip;
grant execute on function jastip.whoami(text) to ppi_jastip;
grant execute on function jastip.my_posts(text) to ppi_jastip;
grant execute on function jastip.my_post(text, bigint) to ppi_jastip;
grant execute on function jastip.create_post(text, jsonb) to ppi_jastip;
grant execute on function jastip.save_post(text, bigint, integer, jsonb) to ppi_jastip;
grant execute on function jastip.set_left(text, bigint, numeric) to ppi_jastip;
grant execute on function jastip.submit(text, bigint, integer, boolean, boolean, text) to ppi_jastip;
grant execute on function jastip.withdraw(text, bigint) to ppi_jastip;
grant execute on function jastip.close_post(text, bigint) to ppi_jastip;
grant execute on function jastip.delete_post(text, bigint) to ppi_jastip;
grant execute on function jastip.market(text) to ppi_jastip;
grant execute on function jastip.market_post(text, bigint) to ppi_jastip;
grant execute on function jastip.reveal(text, bigint) to ppi_jastip;
grant execute on function jastip.report(text, bigint, text, text) to ppi_jastip;
grant execute on function jastip.review_list(text) to ppi_jastip;
grant execute on function jastip.review_post(text, bigint) to ppi_jastip;
grant execute on function jastip.decide(text, bigint, text, text) to ppi_jastip;
grant execute on function jastip.remove_post(text, bigint, text) to ppi_jastip;
grant execute on function jastip.handle_reports(text, bigint) to ppi_jastip;
grant execute on function jastip.seen_changes(text, bigint) to ppi_jastip;

-- Checks: the role must stay this small.
do $$
declare
  r pg_roles%rowtype;
  problem text;
begin
  select * into r from pg_roles where rolname = 'ppi_jastip';
  if r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolbypassrls or r.rolreplication or r.rolinherit then
    raise exception 'ppi_jastip has more powers than it should';
  end if;
  if r.rolconnlimit <> 3 then
    raise exception 'ppi_jastip must have a connection limit of 3';
  end if;
  if exists (select 1 from pg_auth_members m where m.member = r.oid) then
    raise exception 'ppi_jastip must not be a member of any role';
  end if;

  -- Every table, view and column in every schema, also through PUBLIC: none
  -- at all. Everything goes through the functions below (the contacts
  -- table above all).
  select string_agg(n.nspname || '.' || c.relname || '.' || a.attname || ' ' || p.priv, ', ') into problem
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(priv)
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
     and c.relkind in ('r', 'v', 'm', 'p', 'f')
     and has_column_privilege('ppi_jastip', c.oid, a.attnum, p.priv);
  if problem is not null then
    raise exception 'ppi_jastip can use a column it must not: %', problem;
  end if;
  select string_agg(n.nspname || '.' || c.relname, ', ') into problem
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
     and c.relkind in ('r', 'v', 'm', 'p', 'f')
     and has_table_privilege('ppi_jastip', c.oid, 'delete, truncate, trigger');
  if problem is not null then
    raise exception 'ppi_jastip can delete or empty tables: %', problem;
  end if;
  -- case: has_sequence_privilege fails on anything that is not a sequence.
  if exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
       and case when c.relkind = 'S' then has_sequence_privilege('ppi_jastip', c.oid, 'usage, select, update') else false end
  ) then
    raise exception 'ppi_jastip must not use any sequence';
  end if;
  select string_agg(nspname, ', ') into problem
    from pg_namespace
   where nspname not in ('pg_catalog', 'information_schema') and nspname not like 'pg\_%'
     and has_schema_privilege('ppi_jastip', oid, 'create');
  if problem is not null then
    raise exception 'ppi_jastip can create objects in: %', problem;
  end if;
  select string_agg(n.nspname || '.' || p.proname, ', ') into problem
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
     and has_function_privilege('ppi_jastip', p.oid, 'execute')
     and p.oid not in (
       'jastip.whoami(text)'::regprocedure,
       'jastip.my_posts(text)'::regprocedure,
       'jastip.my_post(text, bigint)'::regprocedure,
       'jastip.create_post(text, jsonb)'::regprocedure,
       'jastip.save_post(text, bigint, integer, jsonb)'::regprocedure,
       'jastip.set_left(text, bigint, numeric)'::regprocedure,
       'jastip.submit(text, bigint, integer, boolean, boolean, text)'::regprocedure,
       'jastip.withdraw(text, bigint)'::regprocedure,
       'jastip.close_post(text, bigint)'::regprocedure,
       'jastip.delete_post(text, bigint)'::regprocedure,
       'jastip.market(text)'::regprocedure,
       'jastip.market_post(text, bigint)'::regprocedure,
       'jastip.reveal(text, bigint)'::regprocedure,
       'jastip.report(text, bigint, text, text)'::regprocedure,
       'jastip.review_list(text)'::regprocedure,
       'jastip.review_post(text, bigint)'::regprocedure,
       'jastip.decide(text, bigint, text, text)'::regprocedure,
       'jastip.remove_post(text, bigint, text)'::regprocedure,
       'jastip.handle_reports(text, bigint)'::regprocedure,
       'jastip.seen_changes(text, bigint)'::regprocedure)
     -- Functions of extensions run with the caller's rights; only
     -- owner-rights functions matter.
     and p.prosecdef;
  if problem is not null then
    raise exception 'ppi_jastip can run functions with their owner''s rights: %', problem;
  end if;
  -- Owner-rights functions in the jastip schema are exactly the granted ones.
  select string_agg(p.oid::regprocedure::text, ', ') into problem
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'jastip' and p.prosecdef and not has_function_privilege('ppi_jastip', p.oid, 'execute');
  if problem is not null then
    raise exception 'jastip has owner-rights functions nobody should call: %', problem;
  end if;
end $$;

commit;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'ppi_sso_backup')
     and not has_table_privilege('ppi_sso_backup', 'jastip.posts', 'select') then
    raise notice 'Now run backup-role.sql again, so the daily backup can read the jastip tables.';
  end if;
  -- (Nested: SQL does not promise to check the first condition first.)
  if to_regprocedure('ppi.purge_expired()') is not null then
    if position('jastip.purge_expired' in pg_get_functiondef(to_regprocedure('ppi.purge_expired()'))) = 0 then
      raise notice 'Now run purge-role.sql again, so the daily clean-up deletes old contacts, details and unsent drafts.';
    end if;
  end if;
end $$;

\echo 'Done: the jastip tables are ready; ppi_jastip reads and changes them only through the jastip functions (never the contacts table directly), and nothing else.'
