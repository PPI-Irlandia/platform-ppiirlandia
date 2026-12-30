-- PPI Irlandia SSO: Blast Mail of blast.ppiirlandia.com (schema blast) and
-- its limited role ppi_blast (apps/blast). Rules: privacy notice v1.9, and
-- v1.13 for names and the member list (sections 3, 5 and 6),
-- apps/blast/docs/data-map.md.
--
-- Run as role logto (the owner of Logto's tables), by the admin session, with
-- psql, NOT in the Neon console (roles made there get neon_superuser powers),
-- in this order (backup-role.sql lets the backup read the tables,
-- purge-role.sql lets the daily clean-up delete addresses after 30 days,
-- unsent drafts after 30 days and everything else after 1 year). The member
-- list reads ppi.members (ppi-members.sql) when it is opened:
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/blast.sql
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/backup-role.sql
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/purge-role.sql
--
-- The role gets a random throwaway password made inside the database, so no
-- password is typed, sent or logged. The admin session then resets it in the
-- Neon console (Roles > ppi_blast > Reset password) and puts the connection
-- string only into the secret ppi-ie-blast-config (apps/blast/docs/setup.md).
--
-- blast.blasts: one email to many people. A draft (status draft) can be
--   changed by every board and IT member (version: the number of saves, so
--   two people cannot overwrite each other unseen). The confirmation (status
--   confirmed) locks the subject, content and recipients and records who sent
--   it (sender_id, sender_name). The totals stay after the addresses are
--   deleted.
-- blast.recipients: one row per address and blast (never twice), with a
--   keyed fingerprint (fp, HMAC-SHA256 with the app's stopKey) to compare with
--   the stop list, and the name for "Halo {nama}" if the sender gave one. The
--   name is only here, so it is deleted together with the address. status:
--     waiting    not sent yet
--     sending    taken by a batch (claim); after 5 minutes without a report
--                it becomes uncertain
--     sent       the SMTP server accepted the message (its final OK)
--     failed     the SMTP server refused it: nothing was accepted, so trying
--                again is safe
--     uncertain  handed over, but no final answer came: never sent again,
--                only skipped
--     skipped    a person pressed "Lewati"
--     stopped    the address is on the stop list
-- blast.daily_usage: emails taken per day (Dublin calendar day), at most 200
--   for all users together (Brevo allows 300; 100 stay for sign-in codes).
-- blast.stop_list: keyed fingerprints of people who replied BERHENTI, never
--   their addresses.
-- blast.member_list_opens: who opened the member list and when (an account
--   ID and a time; never a name or an email), kept for 1 year
--   (purge-role.sql). The ID goes when the account is deleted.
--
-- What ppi_blast can do, and nothing else:
--   blast.blasts, blast.recipients      read
--   blast.whoami(account)               the account's name and sign-in email
--                                       (the test email goes only there)
--   blast.save_draft(...)               create or change a draft
--   blast.delete_draft(...)             delete a draft
--   blast.confirm(...)                  lock a draft and start sending
--   blast.claim(...)                    take the next people (at most 10)
--                                       within today's limit
--   blast.report(...)                   the result for each taken person
--   blast.retry_failed(...)             failed back to waiting
--   blast.skip(...)                     failed or uncertain to skipped
--   blast.use_quota(account)            one email of today's limit (test email)
--   blast.quota()                       today's use
--   blast.stop_add / stop_remove / stop_has / stop_count / stopped_in
--   blast.active_members(account)       the member list: name, sign-in email,
--                                       student or alumni, nothing else; only
--                                       for an account that may use Blast
--                                       Mail now, and every call is logged
--   blast.stops_among(account, fps)     which of these fingerprints are on
--                                       the stop list
-- Every function checks the account ID it is given. The role cannot read the
-- stop list or the log, cannot reach Logto's tables or the ppi member tables,
-- and is not a member of any role.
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
  if exists (select 1 from pg_roles where rolname = 'ppi_blast') then
    raise notice 'Role ppi_blast exists; keeping its password.';
  else
    execute format(
      'create role ppi_blast login password %L nosuperuser nocreatedb nocreaterole noinherit nobypassrls noreplication connection limit 3',
      'Tmp-' || replace(gen_random_uuid()::text, '-', '') || '-' || upper(replace(gen_random_uuid()::text, '-', ''))
    );
  end if;
end $$;

alter role ppi_blast set statement_timeout = '30s';
alter role ppi_blast set idle_in_transaction_session_timeout = '30s';
alter role ppi_blast set search_path = pg_catalog;

begin;

create schema if not exists blast;
revoke all on schema blast from public;

-- A recipient's name: 1 to 128 characters, no space around it, no control
-- characters, line breaks, or characters that hide or turn text around (the
-- same rule as apps/blast/web/address.js). Null: no name.
create or replace function blast.name_ok(p_name text)
returns boolean
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select p_name is null or (
    char_length(p_name) between 1 and 128 and p_name = btrim(p_name)
    and p_name !~ '[\u0001-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]')
$$;

create table if not exists blast.blasts (
  id bigint generated always as identity primary key,
  status text not null default 'draft' check (status in ('draft', 'confirmed')),
  version integer not null default 1 check (version >= 1),
  subject text not null check (char_length(subject) between 1 and 150 and subject !~ '[[:cntrl:]]'),
  template text not null check (template in ('announcement', 'event', 'newsletter', 'plain')),
  -- The checked blocks (apps/blast/web/blocks.js); the server builds the
  -- HTML and the plain text from them.
  content jsonb not null check (jsonb_typeof(content) = 'array' and octet_length(content::text) <= 100000),
  created_by text references public.users (id) on delete set null,
  updated_by text references public.users (id) on delete set null,
  sender_id text references public.users (id) on delete set null,
  sender_name text check (char_length(sender_name) <= 128 and sender_name !~ '[[:cntrl:]]'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz,
  last_sent_at timestamptz,
  finished_at timestamptz,
  addresses_deleted_at timestamptz,
  total_count integer not null default 0,
  waiting_count integer not null default 0,
  sending_count integer not null default 0,
  sent_count integer not null default 0,
  failed_count integer not null default 0,
  uncertain_count integer not null default 0,
  skipped_count integer not null default 0,
  stopped_count integer not null default 0,
  constraint blasts_state check (
       (status = 'draft' and started_at is null and sender_name is null and finished_at is null)
    or (status = 'confirmed' and started_at is not null))
);

create index if not exists blasts_created on blast.blasts (created_at desc);

create table if not exists blast.recipients (
  blast_id bigint not null references blast.blasts (id) on delete cascade,
  address text not null check (
    char_length(address) between 3 and 254 and address = lower(address)
    and address ~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]{1,64}@[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'),
  fp bytea not null check (octet_length(fp) = 32),
  status text not null default 'waiting' check (status in ('waiting', 'sending', 'sent', 'failed', 'uncertain', 'skipped', 'stopped')),
  claim uuid,
  claimed_at timestamptz,
  claim_day date,
  error text check (error ~ '^[a-z0-9-]{1,24}$'),
  updated_at timestamptz not null default now(),
  primary key (blast_id, address),
  constraint recipients_claim check ((status = 'sending') <= (claim is not null and claimed_at is not null and claim_day is not null))
);

create index if not exists recipients_status on blast.recipients (blast_id, status);
create index if not exists recipients_fp on blast.recipients (fp);

-- The recipient's name for {nama} (privacy notice v1.13). Tables made before
-- it get the column; their rows have no name.
alter table blast.recipients add column if not exists name text;
alter table blast.recipients drop constraint if exists recipients_name;
alter table blast.recipients add constraint recipients_name check (blast.name_ok(name));

create table if not exists blast.daily_usage (
  day date primary key,
  used integer not null default 0 check (used between 0 and 200)
);

create table if not exists blast.stop_list (
  fp bytea primary key check (octet_length(fp) = 32),
  added_at timestamptz not null default now(),
  added_by text references public.users (id) on delete set null
);

create table if not exists blast.member_list_opens (
  id bigint generated always as identity primary key,
  account_id text references public.users (id) on delete set null,
  opened_at timestamptz not null default now()
);

-- Errors the functions raise (the app maps them to messages):
--   BL001 no such blast, or not in the right state
--   BL002 someone else changed the draft first (version)
--   BL003 no account
--   BL004 the typed recipient count does not match
--   BL005 today's limit is used up
--   BL006 invalid input
--   BL007 the account may not use Blast Mail (now)

-- The Dublin calendar day of a time (summer time included).
create or replace function blast.dublin_day(p_at timestamptz)
returns date
language sql
stable
set search_path = pg_catalog, pg_temp
as $$ select (p_at at time zone 'Europe/Dublin')::date $$;

create or replace function blast.check_account(p_account text)
returns void
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
begin
  if p_account is null or p_account !~ '^[A-Za-z0-9_-]{1,64}$'
     or not exists (select 1 from public.users where id = p_account and tenant_id = 'default') then
    raise exception 'blast: no account' using errcode = 'BL003';
  end if;
end
$$;

-- Recounts a blast's totals from its recipients and marks it finished when
-- nobody is waiting, being sent, failed or uncertain. Once the daily
-- clean-up deleted the addresses (purge-role.sql), the totals stay as they
-- were.
create or replace function blast.recount(p_id bigint)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  b blast.blasts%rowtype;
begin
  update blast.blasts t set
    total_count = c.total, waiting_count = c.waiting, sending_count = c.sending,
    sent_count = c.sent, failed_count = c.failed, uncertain_count = c.uncertain,
    skipped_count = c.skipped, stopped_count = c.stopped
  from (
    select count(*)::int as total,
           (count(*) filter (where status = 'waiting'))::int as waiting,
           (count(*) filter (where status = 'sending'))::int as sending,
           (count(*) filter (where status = 'sent'))::int as sent,
           (count(*) filter (where status = 'failed'))::int as failed,
           (count(*) filter (where status = 'uncertain'))::int as uncertain,
           (count(*) filter (where status = 'skipped'))::int as skipped,
           (count(*) filter (where status = 'stopped'))::int as stopped
      from blast.recipients where blast_id = p_id
  ) c
  where t.id = p_id and t.addresses_deleted_at is null;
  update blast.blasts set finished_at = now()
   where id = p_id and status = 'confirmed' and finished_at is null
     and waiting_count + sending_count + failed_count + uncertain_count = 0;
  select * into b from blast.blasts where id = p_id;
  return jsonb_build_object(
    'total', b.total_count, 'waiting', b.waiting_count, 'sending', b.sending_count,
    'sent', b.sent_count, 'failed', b.failed_count, 'uncertain', b.uncertain_count,
    'skipped', b.skipped_count, 'stopped', b.stopped_count,
    'finished', b.finished_at is not null);
end
$$;

-- Today's use (Dublin day) of the shared limit.
create or replace function blast.quota()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select jsonb_build_object('day', d.day, 'used', coalesce(u.used, 0), 'limit', 200)
    from (select blast.dublin_day(now()) as day) d
    left join blast.daily_usage u on u.day = d.day
$$;

-- Locks today's row of the limit and returns what is left.
create or replace function blast.lock_quota()
returns integer
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  d date := blast.dublin_day(now());
  u integer;
begin
  insert into blast.daily_usage (day, used) values (d, 0) on conflict (day) do nothing;
  select used into u from blast.daily_usage where day = d for update;
  return 200 - u;
end
$$;

-- The signed-in account's name and sign-in email. The test email goes only
-- to this address, so the app never needs an email scope (MEM-06).
create or replace function blast.whoami(p_account text)
returns table (name text, email text)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  perform blast.check_account(p_account);
  return query
    select u.name::text, u.primary_email::text from public.users u
     where u.id = p_account and u.tenant_id = 'default';
end
$$;

-- Creates (p_id null) or changes a draft and replaces its recipients.
-- p_recipients: a JSON array of at most 2000 {"a": address, "f": the
-- fingerprint as 64 hex digits, "n": the name (left out without one)}.
-- Returns the id and the new version.
create or replace function blast.save_draft(
  p_account text, p_id bigint, p_version integer, p_subject text, p_template text,
  p_content jsonb, p_recipients jsonb)
returns table (id bigint, version integer)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  b blast.blasts%rowtype;
  n integer;
begin
  perform blast.check_account(p_account);
  if p_recipients is null or jsonb_typeof(p_recipients) <> 'array' or jsonb_array_length(p_recipients) > 2000
     or exists (
       select 1 from jsonb_array_elements(p_recipients) e
        where jsonb_typeof(e) <> 'object' or jsonb_typeof(e -> 'a') <> 'string' or jsonb_typeof(e -> 'f') <> 'string'
           or (e ->> 'f') !~ '^[0-9a-f]{64}$'
           or (e ? 'n' and (jsonb_typeof(e -> 'n') <> 'string' or not blast.name_ok(e ->> 'n'))))
  then
    raise exception 'blast: invalid recipients' using errcode = 'BL006';
  end if;
  select count(*) into n from (select distinct e ->> 'a' from jsonb_array_elements(p_recipients) e) x;
  if n <> jsonb_array_length(p_recipients) then
    raise exception 'blast: duplicate recipients' using errcode = 'BL006';
  end if;

  if p_id is null then
    insert into blast.blasts (subject, template, content, created_by, updated_by)
    values (p_subject, p_template, p_content, p_account, p_account)
    returning * into b;
  else
    select * into b from blast.blasts t where t.id = p_id for update;
    if not found or b.status <> 'draft' then
      raise exception 'blast: not a draft' using errcode = 'BL001';
    end if;
    if p_version is distinct from b.version then
      raise exception 'blast: changed by someone else' using errcode = 'BL002';
    end if;
    update blast.blasts t set subject = p_subject, template = p_template, content = p_content,
           updated_by = p_account, updated_at = now(), version = t.version + 1
     where t.id = p_id
     returning * into b;
    delete from blast.recipients r where r.blast_id = p_id;
  end if;

  insert into blast.recipients (blast_id, address, fp, name)
  select b.id, e ->> 'a', decode(e ->> 'f', 'hex'), e ->> 'n' from jsonb_array_elements(p_recipients) e;
  perform blast.recount(b.id);
  return query select b.id, b.version;
end
$$;

create or replace function blast.delete_draft(p_account text, p_id bigint, p_version integer)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  b blast.blasts%rowtype;
begin
  perform blast.check_account(p_account);
  select * into b from blast.blasts where id = p_id for update;
  if not found or b.status <> 'draft' then
    raise exception 'blast: not a draft' using errcode = 'BL001';
  end if;
  if p_version is distinct from b.version then
    raise exception 'blast: changed by someone else' using errcode = 'BL002';
  end if;
  delete from blast.blasts where id = p_id;
end
$$;

-- How many of a draft's recipients are on the stop list.
create or replace function blast.stopped_in(p_account text, p_id bigint)
returns integer
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  perform blast.check_account(p_account);
  return (select count(*) from blast.recipients r
           where r.blast_id = p_id and exists (select 1 from blast.stop_list s where s.fp = r.fp));
end
$$;

-- Locks a draft and starts sending. p_count: the number the sender typed;
-- it must match the recipients left after the stop list. The sender's name
-- comes from their account.
create or replace function blast.confirm(p_account text, p_id bigint, p_version integer, p_count integer)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  b blast.blasts%rowtype;
  n integer;
begin
  perform blast.check_account(p_account);
  select * into b from blast.blasts where id = p_id for update;
  if not found or b.status <> 'draft' then
    raise exception 'blast: not a draft' using errcode = 'BL001';
  end if;
  if p_version is distinct from b.version then
    raise exception 'blast: changed by someone else' using errcode = 'BL002';
  end if;
  update blast.recipients r set status = 'stopped', updated_at = now()
   where r.blast_id = p_id and r.status = 'waiting'
     and exists (select 1 from blast.stop_list s where s.fp = r.fp);
  select count(*) into n from blast.recipients where blast_id = p_id and status = 'waiting';
  if n = 0 or p_count is distinct from n then
    raise exception 'blast: count does not match' using errcode = 'BL004';
  end if;
  update blast.blasts set status = 'confirmed', started_at = now(), updated_at = now(),
         sender_id = p_account,
         sender_name = coalesce(nullif(left(regexp_replace(
           (select u.name from public.users u where u.id = p_account), '[[:cntrl:]]', '', 'g'), 128), ''), '(tanpa nama)')
   where id = p_id;
  return blast.recount(p_id);
end
$$;


-- Takes the next people of a confirmed blast for one batch: at most p_max
-- (1 to 10) and at most what is left of today's limit, which grows by the
-- same number in the same transaction. Before that, people left "sending" for
-- more than 5 minutes (a batch that never reported) become uncertain, and
-- people now on the stop list become stopped. The blast row is locked, so two
-- tabs never take the same person.
-- Returns {"claim": uuid or null, "addresses": [...], "names": {address:
-- name, only for people with one}, "quotaLeft": n, "reason": "ok" | "quota" |
-- "done", "counts": {...}}.
create or replace function blast.claim(p_account text, p_id bigint, p_max integer)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  b blast.blasts%rowtype;
  lft integer;
  n integer;
  waiting integer;
  c uuid := gen_random_uuid();
  picked text[];
  names jsonb;
begin
  perform blast.check_account(p_account);
  if p_max is null or p_max not between 1 and 10 then
    raise exception 'blast: batch size' using errcode = 'BL006';
  end if;
  select * into b from blast.blasts where id = p_id for update;
  if not found or b.status <> 'confirmed' or b.finished_at is not null then
    raise exception 'blast: not sending' using errcode = 'BL001';
  end if;
  update blast.recipients set status = 'uncertain', error = 'no-report', updated_at = now()
   where blast_id = p_id and status = 'sending' and claimed_at < now() - interval '5 minutes';
  update blast.recipients r set status = 'stopped', updated_at = now()
   where r.blast_id = p_id and r.status = 'waiting'
     and exists (select 1 from blast.stop_list s where s.fp = r.fp);
  select count(*) into waiting from blast.recipients where blast_id = p_id and status = 'waiting';

  lft := blast.lock_quota();
  n := least(p_max, lft, waiting);
  if n > 0 then
    with p as (
      select address from blast.recipients
       where blast_id = p_id and status = 'waiting'
       order by address limit n
    ), u as (
      update blast.recipients r set status = 'sending', claim = c, claimed_at = now(),
             claim_day = blast.dublin_day(now()), error = null, updated_at = now()
        from p where r.blast_id = p_id and r.address = p.address
      returning r.address, r.name
    )
    select array_agg(u.address order by u.address),
           jsonb_object_agg(u.address, u.name) filter (where u.name is not null)
      into picked, names from u;
    update blast.daily_usage set used = used + n where day = blast.dublin_day(now());
    lft := lft - n;
  end if;
  return jsonb_build_object(
    'claim', case when n > 0 then c end,
    'addresses', to_jsonb(coalesce(picked, '{}'::text[])),
    'names', coalesce(names, '{}'::jsonb),
    'quotaLeft', lft,
    'reason', case when n > 0 then 'ok' when waiting > 0 then 'quota' else 'done' end,
    'counts', blast.recount(p_id));
end
$$;

-- The result for each person of a batch. p_results: a JSON array of
-- {"a": address, "s": "sent" | "failed" | "uncertain" | "release",
-- "e": short error code or null}. "release": the batch stopped before this
-- person's message was handed over, so they wait again and today's limit
-- gets the email back. Only rows of this claim that are still "sending"
-- change; a late "sent" also corrects a row that the 5-minute rule had made
-- uncertain.
create or replace function blast.report(p_account text, p_id bigint, p_claim uuid, p_results jsonb)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  b blast.blasts%rowtype;
  r record;
  done integer;
  released integer := 0;
  any_sent boolean := false;
begin
  perform blast.check_account(p_account);
  if p_claim is null or p_results is null or jsonb_typeof(p_results) <> 'array' or jsonb_array_length(p_results) > 10
     or exists (
       select 1 from jsonb_array_elements(p_results) e
        where jsonb_typeof(e) <> 'object' or jsonb_typeof(e -> 'a') <> 'string'
           or coalesce(e ->> 's', '') not in ('sent', 'failed', 'uncertain', 'release')
           or (e ? 'e' and jsonb_typeof(e -> 'e') <> 'null' and coalesce(e ->> 'e', '') !~ '^[a-z0-9-]{1,24}$'))
  then
    raise exception 'blast: invalid results' using errcode = 'BL006';
  end if;
  select * into b from blast.blasts where id = p_id for update;
  if not found or b.status <> 'confirmed' then
    raise exception 'blast: not sending' using errcode = 'BL001';
  end if;
  for r in select e ->> 'a' as a, e ->> 's' as s, e ->> 'e' as err from jsonb_array_elements(p_results) e loop
    if r.s = 'release' then
      update blast.recipients x set status = 'waiting', claim = null, claimed_at = null, error = null, updated_at = now()
       where x.blast_id = p_id and x.address = r.a and x.claim = p_claim and x.status = 'sending'
      returning 1 into done;
      if done = 1 then
        update blast.daily_usage u set used = greatest(u.used - 1, 0)
         where u.day = (select claim_day from blast.recipients where blast_id = p_id and address = r.a);
        released := released + 1;
      end if;
    else
      update blast.recipients x set status = r.s, error = case when r.s = 'sent' then null else r.err end, updated_at = now()
       where x.blast_id = p_id and x.address = r.a and x.claim = p_claim
         and (x.status = 'sending' or (x.status = 'uncertain' and x.error = 'no-report' and r.s = 'sent'));
      if found and r.s = 'sent' then
        any_sent := true;
      end if;
    end if;
    done := null;
  end loop;
  if any_sent then
    update blast.blasts set last_sent_at = now() where id = p_id;
  end if;
  return blast.recount(p_id);
end
$$;

-- "Coba lagi yang gagal": failed people wait again (the SMTP server refused
-- them, so nothing was accepted).
create or replace function blast.retry_failed(p_account text, p_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  b blast.blasts%rowtype;
begin
  perform blast.check_account(p_account);
  select * into b from blast.blasts where id = p_id for update;
  if not found or b.status <> 'confirmed' or b.finished_at is not null then
    raise exception 'blast: not sending' using errcode = 'BL001';
  end if;
  update blast.recipients set status = 'waiting', claim = null, claimed_at = null, error = null, updated_at = now()
   where blast_id = p_id and status = 'failed';
  return blast.recount(p_id);
end
$$;

-- "Lewati": failed or uncertain people are skipped (never sent again).
create or replace function blast.skip(p_account text, p_id bigint, p_status text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  b blast.blasts%rowtype;
begin
  perform blast.check_account(p_account);
  if p_status is null or p_status not in ('failed', 'uncertain') then
    raise exception 'blast: skip what' using errcode = 'BL006';
  end if;
  select * into b from blast.blasts where id = p_id for update;
  if not found or b.status <> 'confirmed' or b.finished_at is not null then
    raise exception 'blast: not sending' using errcode = 'BL001';
  end if;
  update blast.recipients set status = 'skipped', updated_at = now()
   where blast_id = p_id and status = p_status;
  return blast.recount(p_id);
end
$$;

-- One email of today's limit (the test email). Returns what is left.
create or replace function blast.use_quota(p_account text)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  lft integer;
begin
  perform blast.check_account(p_account);
  lft := blast.lock_quota();
  if lft < 1 then
    raise exception 'blast: limit reached' using errcode = 'BL005';
  end if;
  update blast.daily_usage set used = used + 1 where day = blast.dublin_day(now());
  return lft - 1;
end
$$;

-- The stop list: keyed fingerprints only (the app makes them with stopKey).
create or replace function blast.stop_add(p_account text, p_fp bytea)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  n integer;
begin
  perform blast.check_account(p_account);
  if p_fp is null or octet_length(p_fp) <> 32 then
    raise exception 'blast: invalid fingerprint' using errcode = 'BL006';
  end if;
  insert into blast.stop_list (fp, added_by) values (p_fp, p_account) on conflict (fp) do nothing;
  get diagnostics n = row_count;
  return n = 1;
end
$$;

create or replace function blast.stop_remove(p_account text, p_fp bytea)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  n integer;
begin
  perform blast.check_account(p_account);
  if p_fp is null or octet_length(p_fp) <> 32 then
    raise exception 'blast: invalid fingerprint' using errcode = 'BL006';
  end if;
  delete from blast.stop_list where fp = p_fp;
  get diagnostics n = row_count;
  return n = 1;
end
$$;

create or replace function blast.stop_has(p_account text, p_fp bytea)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  perform blast.check_account(p_account);
  return exists (select 1 from blast.stop_list where fp = p_fp);
end
$$;

create or replace function blast.stop_count()
returns bigint
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$ select count(*) from blast.stop_list $$;

-- Which of these fingerprints (64 hex digits each) are on the stop list, so
-- the member list can leave those people out (the app makes the
-- fingerprints: the key never comes to the database).
create or replace function blast.stops_among(p_account text, p_fps text[])
returns setof text
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  perform blast.check_account(p_account);
  if p_fps is null or cardinality(p_fps) > 20000
     or exists (select 1 from unnest(p_fps) f where f is null or f !~ '^[0-9a-f]{64}$') then
    raise exception 'blast: invalid fingerprints' using errcode = 'BL006';
  end if;
  return query
    select encode(s.fp, 'hex') from blast.stop_list s
     where s.fp in (select decode(f, 'hex') from unnest(p_fps) f);
end
$$;

-- The member list "Pilih dari Anggota Aktif" (privacy notice v1.13): members
-- verified by IT (verified_at) with the status active (not ended, not in the
-- alumni network, not being deleted) whose account is not suspended, has a
-- role and has a sign-in email. Only name, sign-in email and student/alumni
-- (from the role; null for someone with only another role) leave the
-- database. The app takes out the people on the stop list (stops_among).
--
-- The account that asks must have the permission app:blast at this moment (a
-- token can be up to 1 hour old). Every call writes its account ID and the
-- time first, in the same transaction: no list without a log row.
create or replace function blast.active_members(p_account text)
returns table (name text, email text, kind text)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  perform blast.check_account(p_account);
  if not exists (
    select 1
      from public.users u
      join public.users_roles ur on ur.user_id = u.id and ur.tenant_id = u.tenant_id
      join public.roles_scopes rs on rs.role_id = ur.role_id and rs.tenant_id = u.tenant_id
      join public.scopes s on s.id = rs.scope_id and s.tenant_id = u.tenant_id
      join public.resources r on r.id = s.resource_id and r.tenant_id = u.tenant_id
     where u.id = p_account and u.tenant_id = 'default' and not u.is_suspended
       and s.name = 'app:blast' and r.indicator = 'https://platform.ppiirlandia.com/apps')
  then
    raise exception 'blast: not allowed' using errcode = 'BL007';
  end if;
  insert into blast.member_list_opens (account_id) values (p_account);
  return query
    select x.name, x.email, x.kind
      from (
        select nullif(btrim(regexp_replace(u.name,
                 '[\u0001-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]', '', 'g')), '') as name,
               lower(u.primary_email::text) as email,
               k.kind
          from ppi.members m
          join public.users u on u.id = m.user_id and u.tenant_id = 'default'
          cross join lateral (
            select count(*) as roles,
                   case when bool_or(r.name = 'student') then 'student'
                        when bool_or(r.name = 'alumni') then 'alumni' end as kind
              from public.users_roles ur
              join public.roles r on r.id = ur.role_id and r.tenant_id = ur.tenant_id
             where ur.user_id = u.id and ur.tenant_id = u.tenant_id
          ) k
         where m.verified_at is not null and m.status = 'active'
           and not u.is_suspended and u.primary_email is not null and k.roles > 0
      ) x
     order by lower(x.name) nulls last, x.email;
end
$$;

comment on function blast.active_members(text) is
  'PPI Blast Mail: the active members (name, sign-in email, student or alumni) for a board or IT member; writes one row to blast.member_list_opens (apps/sso/sql/blast.sql, privacy notice v1.13).';
comment on function blast.claim(text, bigint, integer) is
  'PPI Blast Mail: takes the next people of a blast within today''s limit of 200 (apps/sso/sql/blast.sql).';

revoke all on all functions in schema blast from public;
revoke all on all tables in schema blast from public;
revoke all on all sequences in schema blast from public;

revoke all on all tables in schema blast from ppi_blast;
revoke all on all sequences in schema blast from ppi_blast;
revoke all on all functions in schema blast from ppi_blast;

grant usage on schema blast to ppi_blast;
grant select on blast.blasts, blast.recipients to ppi_blast;
grant execute on function blast.whoami(text) to ppi_blast;
grant execute on function blast.quota() to ppi_blast;
grant execute on function blast.save_draft(text, bigint, integer, text, text, jsonb, jsonb) to ppi_blast;
grant execute on function blast.delete_draft(text, bigint, integer) to ppi_blast;
grant execute on function blast.stopped_in(text, bigint) to ppi_blast;
grant execute on function blast.confirm(text, bigint, integer, integer) to ppi_blast;
grant execute on function blast.claim(text, bigint, integer) to ppi_blast;
grant execute on function blast.report(text, bigint, uuid, jsonb) to ppi_blast;
grant execute on function blast.retry_failed(text, bigint) to ppi_blast;
grant execute on function blast.skip(text, bigint, text) to ppi_blast;
grant execute on function blast.use_quota(text) to ppi_blast;
grant execute on function blast.stop_add(text, bytea) to ppi_blast;
grant execute on function blast.stop_remove(text, bytea) to ppi_blast;
grant execute on function blast.stop_has(text, bytea) to ppi_blast;
grant execute on function blast.stop_count() to ppi_blast;
grant execute on function blast.stops_among(text, text[]) to ppi_blast;
grant execute on function blast.active_members(text) to ppi_blast;

-- Checks: the role must stay this small.
do $$
declare
  r pg_roles%rowtype;
  problem text;
begin
  select * into r from pg_roles where rolname = 'ppi_blast';
  if r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolbypassrls or r.rolreplication or r.rolinherit then
    raise exception 'ppi_blast has more powers than it should';
  end if;
  if r.rolconnlimit <> 3 then
    raise exception 'ppi_blast must have a connection limit of 3';
  end if;
  if exists (select 1 from pg_auth_members m where m.member = r.oid) then
    raise exception 'ppi_blast must not be a member of any role';
  end if;

  -- Every table, view and column in every schema, also through PUBLIC:
  -- reading blasts and recipients, nothing else (not the stop list, the log
  -- of the member list or any member table).
  select string_agg(n.nspname || '.' || c.relname || '.' || a.attname || ' ' || p.priv, ', ') into problem
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(priv)
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
     and c.relkind in ('r', 'v', 'm', 'p', 'f')
     and has_column_privilege('ppi_blast', c.oid, a.attnum, p.priv)
     and not (n.nspname = 'blast' and c.relname in ('blasts', 'recipients') and p.priv = 'SELECT');
  if problem is not null then
    raise exception 'ppi_blast can use a column it must not: %', problem;
  end if;
  select string_agg(n.nspname || '.' || c.relname, ', ') into problem
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
     and c.relkind in ('r', 'v', 'm', 'p', 'f')
     and has_table_privilege('ppi_blast', c.oid, 'delete, truncate, trigger');
  if problem is not null then
    raise exception 'ppi_blast can delete or empty tables: %', problem;
  end if;
  -- case: has_sequence_privilege fails on anything that is not a sequence.
  if exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
       and case when c.relkind = 'S' then has_sequence_privilege('ppi_blast', c.oid, 'usage, select, update') else false end
  ) then
    raise exception 'ppi_blast must not use any sequence';
  end if;
  select string_agg(nspname, ', ') into problem
    from pg_namespace
   where nspname not in ('pg_catalog', 'information_schema') and nspname not like 'pg\_%'
     and has_schema_privilege('ppi_blast', oid, 'create');
  if problem is not null then
    raise exception 'ppi_blast can create objects in: %', problem;
  end if;
  select string_agg(n.nspname || '.' || p.proname, ', ') into problem
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
     and has_function_privilege('ppi_blast', p.oid, 'execute')
     and p.oid not in (
       'blast.whoami(text)'::regprocedure,
       'blast.quota()'::regprocedure,
       'blast.save_draft(text, bigint, integer, text, text, jsonb, jsonb)'::regprocedure,
       'blast.delete_draft(text, bigint, integer)'::regprocedure,
       'blast.stopped_in(text, bigint)'::regprocedure,
       'blast.confirm(text, bigint, integer, integer)'::regprocedure,
       'blast.claim(text, bigint, integer)'::regprocedure,
       'blast.report(text, bigint, uuid, jsonb)'::regprocedure,
       'blast.retry_failed(text, bigint)'::regprocedure,
       'blast.skip(text, bigint, text)'::regprocedure,
       'blast.use_quota(text)'::regprocedure,
       'blast.stop_add(text, bytea)'::regprocedure,
       'blast.stop_remove(text, bytea)'::regprocedure,
       'blast.stop_has(text, bytea)'::regprocedure,
       'blast.stop_count()'::regprocedure,
       'blast.stops_among(text, text[])'::regprocedure,
       'blast.active_members(text)'::regprocedure)
     -- Functions of extensions run with the caller's rights; only
     -- owner-rights functions matter.
     and p.prosecdef;
  if problem is not null then
    raise exception 'ppi_blast can run functions with their owner''s rights: %', problem;
  end if;
end $$;

commit;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'ppi_sso_backup')
     and not (has_table_privilege('ppi_sso_backup', 'blast.blasts', 'select')
              and has_table_privilege('ppi_sso_backup', 'blast.member_list_opens', 'select')) then
    raise notice 'Now run backup-role.sql again, so the daily backup can read the blast tables.';
  end if;
  -- (Nested: SQL does not promise to check the first condition first.)
  if to_regprocedure('ppi.purge_expired()') is not null then
    if position('blast.recipients' in pg_get_functiondef(to_regprocedure('ppi.purge_expired()'))) = 0 then
      raise notice 'Now run purge-role.sql again, so the daily clean-up deletes addresses after 30 days, unsent drafts after 30 days and blasts after 1 year.';
    elsif position('blast.member_list_opens' in pg_get_functiondef(to_regprocedure('ppi.purge_expired()'))) = 0 then
      raise notice 'Now run purge-role.sql again, so the daily clean-up deletes the log of the member list after 1 year.';
    end if;
  end if;
end $$;

\echo 'Done: the blast tables are ready; ppi_blast can read blasts and recipients and change them only through the blast functions, get the member list from blast.active_members, and nothing else.'
