-- PPI Irlandia SSO: the IT-held member tables (schema ppi) and their one
-- limited role, ppi_member_data, for the KPU import tool (the lifecycle job
-- has its own role: lifecycle-role.sql). Data model and rules: docs/member-data.md section 3 (MEM-01 to MEM-14).
--
-- Run as role logto (the owner of Logto's tables), by the admin session, with
-- psql, NOT in the Neon console: roles made in the Neon console get
-- neon_superuser powers.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/ppi-members.sql
--
-- The role gets a random throwaway password made inside the database, so no
-- password is typed, sent or logged. When a tool needs it, the admin session
-- resets it in the Neon console (Roles > ppi_member_data > Reset password) or
-- with `neon roles reset-password ppi_member_data`, and hands the connection
-- string only to where it is used (docs/member-data.md section 3).
--
-- What the role can do: read and write these five tables, as listed in the
-- grants below, and run ppi.import_lookup() and ppi.import_verified(). It
-- cannot read or change Logto's own tables. Consents are only added, never
-- changed or deleted (deleted only with the account).
--
-- Every row belongs to a Logto user and is deleted with it (foreign key to
-- public.users, on delete cascade): deleting an account in the console or
-- through the Management API also deletes its rows here. Only
-- ppi.member_stats has no link to anyone (MEM-11).
--
-- Holds no member data by itself. Safe to run again: tables are only created
-- when missing, the functions are replaced, the grants and checks are applied
-- again, and an existing role's password is never changed.

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'ppi_member_data') then
    raise notice 'Role ppi_member_data exists; keeping its password.';
  else
    execute format(
      'create role ppi_member_data login password %L nosuperuser nocreatedb nocreaterole noinherit nobypassrls noreplication connection limit 3',
      'Tmp-' || replace(gen_random_uuid()::text, '-', '') || '-' || upper(replace(gen_random_uuid()::text, '-', ''))
    );
  end if;
end $$;

alter role ppi_member_data set statement_timeout = '60s';
alter role ppi_member_data set search_path = pg_catalog;

begin;

create schema if not exists ppi;
revoke all on schema ppi from public;

-- One row per Logto user (member-data.md section 3). No phone, county or
-- anything MEM-05 forbids: eligible is the only eligibility field.
create table if not exists ppi.members (
  user_id text primary key references public.users (id) on delete cascade,
  source text not null check (source in ('imported', 'self_signup')),
  verified_at timestamptz,
  eligible boolean not null default false,
  membership_type text check (membership_type in ('biasa', 'luar_biasa')),
  university text check (char_length(university) between 1 and 200),
  study_level text check (study_level in ('foundation', 'bachelor', 'master', 'phd', 'other')),
  -- programme_name (Program studi, privacy notice v1.14) is added below.
  expected_graduation date check (extract(day from expected_graduation) = 1),
  -- Lama program studi (privacy notice v1.5), the member's choice: a
  -- category, never months.
  programme_length text check (programme_length in ('under_1_year', '1_year_or_more')),
  status text not null default 'active' check (status in ('active', 'ended', 'alumni_network', 'deleting')),
  ireland_confirmed_at timestamptz,
  status_override boolean not null default false,
  ended_at timestamptz,
  alumni_asked_at timestamptz,
  inactive_warned_at timestamptz,
  delete_after timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One row per address, unique across all accounts (section 1a). Which one
-- signs in is Logto's primaryEmail, not stored here. personal: the sign-in
-- email of an account without a campus email (alumni, privacy notice v1.12);
-- never recorded as campus.
create table if not exists ppi.member_emails (
  email text primary key check (
    email = lower(email) and char_length(email) between 3 and 128 and email ~ '^[^@[:space:]]+@[^@[:space:]]+$'
  ),
  user_id text not null references ppi.members (user_id) on delete cascade,
  kind text not null check (kind in ('campus', 'alternative', 'personal')),
  source text not null check (source in ('imported', 'self_signup', 'member')),
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, kind)
);

-- A member's correction of the fields that decide membership type or
-- verification, waiting for IT. Deleted 30 days after IT decides.
create table if not exists ppi.member_corrections (
  id bigint generated always as identity primary key,
  user_id text not null references ppi.members (user_id) on delete cascade,
  field text not null check (field in ('university', 'study_level', 'expected_graduation', 'programme_length', 'campus_email')),
  proposed text not null check (char_length(proposed) between 1 and 200),
  requested_at timestamptz not null default now(),
  decided_at timestamptz,
  accepted boolean,
  check ((decided_at is null) = (accepted is null))
);

-- The official record of each consent, withdrawal and notice
-- acknowledgement ("Official consent time"). Only added to.
create table if not exists ppi.member_consents (
  id bigint generated always as identity primary key,
  user_id text not null references ppi.members (user_id) on delete cascade,
  choice text not null check (choice in ('notice', 'phone', 'county', 'alumniNetwork')),
  given boolean not null,
  version text not null check (version ~ '^[0-9]{1,2}\.[0-9]{1,2}$'),
  device_at timestamptz,
  recorded_at timestamptz not null,
  seen_at timestamptz not null default now()
);

-- Anonymous records, kept permanently (MEM-11): no ID, name, email, phone or
-- exact date. Only counts leave the database, small groups merged (MEM-12).
-- year is the graduation year; empty when the member never gave one.
create table if not exists ppi.member_stats (
  id bigint generated always as identity primary key,
  university text check (char_length(university) between 1 and 200),
  study_level text check (study_level in ('foundation', 'bachelor', 'master', 'phd', 'other')),
  year smallint check (year between 2000 and 2200),
  county text check (char_length(county) between 1 and 40)
);
-- Databases made before year could be empty.
alter table ppi.member_stats alter column year drop not null;

-- Databases made before privacy notice v1.5: the programme length is added
-- (programme-length-step1.sql may have done it already), and
-- programme_start and programme_months, never filled, are removed. Stops,
-- changing nothing, if one of them holds a value or a correction still names
-- programme_months: then nothing is lost without IT looking first.
alter table ppi.members add column if not exists programme_length text
  check (programme_length in ('under_1_year', '1_year_or_more'));
do $$
declare
  col text;
  filled boolean;
begin
  for col in
    select column_name from information_schema.columns
     where table_schema = 'ppi' and table_name = 'members' and column_name in ('programme_start', 'programme_months')
  loop
    execute format('select exists (select 1 from ppi.members where %I is not null)', col) into filled;
    if filled then
      raise exception 'ppi.members.% holds values: not removed. Ask IT before going on (member-data.md section 3)', col;
    end if;
  end loop;
  if exists (select 1 from ppi.member_corrections where field = 'programme_months') then
    raise exception 'ppi.member_corrections has programme_months corrections: not removed. Ask IT before going on (corrections.md)';
  end if;
end $$;
alter table ppi.members drop column if exists programme_start, drop column if exists programme_months;
alter table ppi.member_corrections drop constraint if exists member_corrections_field_check;
alter table ppi.member_corrections add constraint member_corrections_field_check
  check (field in ('university', 'study_level', 'expected_graduation', 'programme_length', 'campus_email'));

-- Program studi (privacy notice v1.14): free text the member typed. Empty
-- until they do (also after an import). The account page, the IT panel and
-- the lifecycle job check it first (normalizeProgrammeName in
-- apps/platform/web/notice.js); this check is never stricter than theirs, or
-- one name would stop the whole daily job. \m: start of a word.
alter table ppi.members add column if not exists programme_name text check (
  char_length(programme_name) between 2 and 100
  and programme_name = btrim(programme_name)
  and programme_name !~ '  |[\u0001-\u001f\u007f-\u009f]|@|://'
  and programme_name !~* '\mwww\.'
);

-- Databases made before privacy notice v1.12: the kind personal (alumni who
-- signed up with a personal email). Rows stay as they are.
alter table ppi.member_emails drop constraint if exists member_emails_kind_check;
alter table ppi.member_emails add constraint member_emails_kind_check
  check (kind in ('campus', 'alternative', 'personal'));

create index if not exists member_corrections__user_id on ppi.member_corrections (user_id);
create index if not exists member_consents__user_id on ppi.member_consents (user_id);

-- ------------------------------------------------------- KPU import tool --
-- tools/import (MEM-13). Both functions run with the caller's rights: they
-- reach only what ppi_member_data may reach. Errors name a row number, never
-- a value.

-- What the tool needs before it changes anything: which of the file's
-- addresses are already in ppi.member_emails (and whose), and the campus
-- address of the accounts it matched in Logto.
--   in:  {"emails": ["a@x.ie", ...], "user_ids": ["abc", ...]}
--   out: {"emails": [{"email", "user_id", "kind"}], "campus": [{"user_id", "email"}]}
create or replace function ppi.import_lookup(wanted jsonb)
returns jsonb
language sql
stable
set search_path = pg_catalog, pg_temp
as $$
  select jsonb_build_object(
    'emails', coalesce((
      select jsonb_agg(jsonb_build_object('email', e.email, 'user_id', e.user_id, 'kind', e.kind) order by e.email)
        from ppi.member_emails e
       where e.email in (select lower(x) from jsonb_array_elements_text(wanted -> 'emails') as x)
    ), '[]'::jsonb),
    'campus', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', e.user_id, 'email', e.email) order by e.user_id)
        from ppi.member_emails e
       where e.kind = 'campus'
         and e.user_id in (select x from jsonb_array_elements_text(wanted -> 'user_ids') as x)
    ), '[]'::jsonb)
  );
$$;

-- Records imported, verified members: one ppi.members row and one campus
-- address each. Existing rows are updated, never duplicated; source and
-- membership status stay as they were. Stops (and the caller's transaction
-- rolls back) if an address belongs to another account, is someone's
-- alternative address, or the account already has another campus address.
--   in: [{"user_id", "email", "university", "study_level", "expected_graduation": "YYYY-MM-01"}]
--   "university" is an official name from docs/institutions.json, or null
--   when the KPU name was not on the list (an existing value is then kept).
create or replace function ppi.import_verified(
  rows jsonb,
  out members_added integer,
  out members_updated integer,
  out emails_added integer,
  out emails_verified integer
)
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
declare
  r record;
  existing ppi.member_emails%rowtype;
  had_email boolean;
  addr text;
begin
  members_added := 0;
  members_updated := 0;
  emails_added := 0;
  emails_verified := 0;
  if jsonb_typeof(rows) is distinct from 'array' then
    raise exception 'import_verified: expected a JSON array';
  end if;
  for r in select value as v, ordinality as n from jsonb_array_elements(rows) with ordinality loop
    addr := lower(r.v ->> 'email');
    if r.v ->> 'user_id' is null or addr is null then
      raise exception 'import_verified: row % has no user_id or email', r.n;
    end if;

    select * into existing from ppi.member_emails where email = addr;
    had_email := found;
    if had_email and (existing.user_id <> r.v ->> 'user_id' or existing.kind <> 'campus') then
      raise exception 'import_verified: row %: the email is already used by another account, or as an alternative email', r.n;
    end if;
    if exists (
      select 1 from ppi.member_emails
       where user_id = r.v ->> 'user_id' and kind = 'campus' and email <> addr
    ) then
      raise exception 'import_verified: row %: the account already has another campus email', r.n;
    end if;

    if exists (select 1 from ppi.members where user_id = r.v ->> 'user_id') then
      update ppi.members
         set verified_at = coalesce(verified_at, now()),
             eligible = true,
             -- No university: the KPU name was not on docs/institutions.json;
             -- keep the one recorded.
             university = coalesce(r.v ->> 'university', university),
             study_level = r.v ->> 'study_level',
             expected_graduation = (r.v ->> 'expected_graduation')::date,
             updated_at = now()
       where user_id = r.v ->> 'user_id';
      members_updated := members_updated + 1;
    else
      insert into ppi.members (user_id, source, verified_at, eligible, university, study_level, expected_graduation)
      values (
        r.v ->> 'user_id', 'imported', now(), true,
        r.v ->> 'university', r.v ->> 'study_level', (r.v ->> 'expected_graduation')::date
      );
      members_added := members_added + 1;
    end if;

    if not had_email then
      insert into ppi.member_emails (email, user_id, kind, source, verified_at)
      values (addr, r.v ->> 'user_id', 'campus', 'imported', now());
      emails_added := emails_added + 1;
    elsif existing.verified_at is null then
      update ppi.member_emails set verified_at = now() where email = addr;
      emails_verified := emails_verified + 1;
    end if;
  end loop;
end;
$$;

comment on function ppi.import_lookup(jsonb) is
  'PPI Irlandia KPU import tool: existing addresses and campus addresses for a list. apps/sso/sql/ppi-members.sql';
comment on function ppi.import_verified(jsonb) is
  'PPI Irlandia KPU import tool: records imported, verified members. apps/sso/sql/ppi-members.sql';

-- ---------------------------------------------------------------- grants --
revoke all on all tables in schema ppi from ppi_member_data;
revoke all on all sequences in schema ppi from ppi_member_data;
revoke all on function ppi.import_lookup(jsonb) from public;
revoke all on function ppi.import_verified(jsonb) from public;
revoke all on ppi.members, ppi.member_emails, ppi.member_corrections, ppi.member_consents, ppi.member_stats from public;

grant usage on schema ppi to ppi_member_data;
-- No delete: a member's row goes with the Logto account (cascade).
grant select, insert, update on ppi.members to ppi_member_data;
grant select, insert, update, delete on ppi.member_emails to ppi_member_data;
grant select, insert, update, delete on ppi.member_corrections to ppi_member_data;
-- Only added to (official record).
grant select, insert on ppi.member_consents to ppi_member_data;
grant select, insert on ppi.member_stats to ppi_member_data;
grant execute on function ppi.import_lookup(jsonb) to ppi_member_data;
grant execute on function ppi.import_verified(jsonb) to ppi_member_data;

-- Checks: the role must stay this small.
do $$
declare
  r pg_roles%rowtype;
begin
  select * into r from pg_roles where rolname = 'ppi_member_data';
  if r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolbypassrls or r.rolreplication then
    raise exception 'ppi_member_data has more powers than it should';
  end if;
  if exists (select 1 from pg_auth_members m join pg_roles g on g.oid = m.roleid where m.member = r.oid) then
    raise exception 'ppi_member_data must not be a member of any role';
  end if;
  if exists (
    select 1 from information_schema.role_table_grants
     where grantee = 'ppi_member_data'
       and not (table_schema = 'ppi' and table_name in ('members', 'member_emails', 'member_corrections', 'member_consents', 'member_stats'))
  ) then
    raise exception 'ppi_member_data has rights on a table outside the five ppi tables';
  end if;
  if exists (
    select 1 from information_schema.role_table_grants
     where grantee = 'ppi_member_data'
       and (privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER')
            or (table_name in ('member_consents', 'member_stats') and privilege_type in ('UPDATE', 'DELETE'))
            or (table_name = 'members' and privilege_type = 'DELETE'))
  ) then
    raise exception 'ppi_member_data has a right it must not have';
  end if;
  -- Also counts rights given to PUBLIC, which the view above does not list.
  if exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'v', 'm', 'p', 'f')
       and has_table_privilege('ppi_member_data', c.oid, 'select, insert, update, delete, truncate')
  ) then
    raise exception 'ppi_member_data can reach Logto tables directly';
  end if;
  if to_regprocedure('ppi.purge_expired()') is not null then
    if has_function_privilege('ppi_member_data', 'ppi.purge_expired()', 'execute') then
      raise exception 'ppi_member_data must not run the clean-up function';
    end if;
  end if;
end $$;

commit;

\echo 'Done: ppi tables ready; ppi_member_data can use them and nothing else.'
