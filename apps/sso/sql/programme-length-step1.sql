-- PPI Irlandia SSO, privacy notice v1.5 (programme length), step 1 of 2.
-- One time, BEFORE the pull request that brings v1.5 is merged. Only adds:
-- the code running now keeps working, and the new code finds what it needs
-- (docs/member-data.md section 3).
--
--   ppi.members.programme_length       new column: 'under_1_year' or
--                                      '1_year_or_more' (the member's choice)
--   ppi.member_corrections, field      'programme_length' allowed too
--   ppi.it_changes, field              'programme_length' allowed too
--   ppi_it_panel                       may change programme_length
--
-- Run as role logto by the admin session, with psql:
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/programme-length-step1.sql
--
-- Step 2, after the deploy: run ppi-members.sql, it-panel.sql and
-- lifecycle-role.sql again from main. They remove programme_start and
-- programme_months (never filled) and allow only 'programme_length'.
--
-- Stops, changing nothing, if programme_start, programme_months or a
-- correction or log row for programme_months holds anything: then step 2
-- would lose it. Prints counts only, never a value. Safe to run again; after
-- step 2 it does nothing.

\set ON_ERROR_STOP on

select not exists (
  select 1 from information_schema.columns
   where table_schema = 'ppi' and table_name = 'members' and column_name = 'programme_months'
) as step2_done \gset
\if :step2_done
  \echo 'Nothing to do: step 2 is done (programme_months is gone).'
  \quit
\endif

begin;

do $$
declare
  n bigint;
begin
  select count(*) into n from ppi.members where programme_start is not null or programme_months is not null;
  if n > 0 then
    raise exception 'Stopped: % ppi.members rows have programme_start or programme_months. Nothing changed; tell IT and builder.', n;
  end if;
  select count(*) into n from ppi.member_corrections where field = 'programme_months';
  if n > 0 then
    raise exception 'Stopped: % ppi.member_corrections rows are for programme_months. Nothing changed; tell IT and builder.', n;
  end if;
  if to_regclass('ppi.it_changes') is not null then
    execute 'select count(*) from ppi.it_changes where field = ''programme_months''' into n;
    if n > 0 then
      raise exception 'Stopped: % ppi.it_changes rows are for programme_months. Nothing changed; tell IT and builder.', n;
    end if;
  end if;
end $$;

alter table ppi.members add column if not exists programme_length text
  check (programme_length in ('under_1_year', '1_year_or_more'));

alter table ppi.member_corrections drop constraint if exists member_corrections_field_check;
alter table ppi.member_corrections add constraint member_corrections_field_check check (field in (
  'university', 'study_level', 'expected_graduation', 'programme_months', 'programme_length', 'campus_email'));

do $$
begin
  if to_regclass('ppi.it_changes') is not null then
    alter table ppi.it_changes drop constraint if exists it_changes_field_check;
    alter table ppi.it_changes add constraint it_changes_field_check check (field in (
      'role', 'membership_type', 'university', 'study_level', 'expected_graduation', 'programme_months',
      'programme_length', 'campus_email'));
  end if;
  if exists (select 1 from pg_roles where rolname = 'ppi_it_panel') then
    grant update (programme_length) on ppi.members to ppi_it_panel;
  end if;
end $$;

commit;

\echo 'Done: step 1. programme_length is ready; after the deploy, run step 2 (ppi-members.sql, it-panel.sql, lifecycle-role.sql).'
