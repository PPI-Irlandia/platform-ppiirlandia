-- Checks that twofauth_backup can read the 2FAuth tables and change nothing.
-- readonly-role.sql runs it at the end. Run it on its own at any time, with
-- psql connected to the 2FAuth database as any role:
--
--   psql "postgresql://OWNER@HOST/twofauth?sslmode=verify-full&sslrootcert=system" \
--     -v ON_ERROR_STOP=1 -f apps/2fauth/backup/check-readonly-role.sql
--
-- It prints "twofauth_backup: OK, read-only" or stops with an error that
-- names the problem. It reads only the role catalogue and privileges, never
-- table data.

\set ON_ERROR_STOP on

DO $check$
DECLARE
  r pg_roles%ROWTYPE;
  admin_role name;
  problem text;
BEGIN
  SELECT * INTO r FROM pg_roles WHERE rolname = 'twofauth_backup';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'twofauth_backup does not exist';
  END IF;
  IF NOT r.rolcanlogin THEN
    RAISE EXCEPTION 'twofauth_backup cannot log in';
  END IF;
  IF r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls THEN
    RAISE EXCEPTION 'twofauth_backup has an admin attribute (SUPERUSER, CREATEROLE, CREATEDB, REPLICATION or BYPASSRLS)';
  END IF;

  -- Neon makes roles created in its console, API or CLI members of
  -- neon_superuser, which holds pg_write_all_data. Direct or indirect
  -- membership of either is refused. (neon_superuser only exists on Neon.)
  FOREACH admin_role IN ARRAY ARRAY['neon_superuser', 'pg_write_all_data']::name[] LOOP
    IF to_regrole(admin_role) IS NOT NULL
       AND pg_has_role('twofauth_backup'::name, admin_role, 'MEMBER') THEN
      RAISE EXCEPTION 'twofauth_backup is a member of %: delete it and create it again with readonly-role.sql', admin_role;
    END IF;
  END LOOP;

  SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO problem
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
    AND has_table_privilege('twofauth_backup'::name, c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER');
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'twofauth_backup can change these tables: %', problem;
  END IF;

  SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO problem
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  -- CASE: PostgreSQL may evaluate WHERE conditions in any order, and
  -- has_sequence_privilege fails on anything that is not a sequence.
  WHERE n.nspname = 'public'
    AND CASE WHEN c.relkind = 'S'
             THEN has_sequence_privilege('twofauth_backup'::name, c.oid, 'USAGE, UPDATE')
             ELSE false END;
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'twofauth_backup can change these sequences: %', problem;
  END IF;

  IF has_schema_privilege('twofauth_backup'::name, 'public', 'CREATE') THEN
    RAISE EXCEPTION 'twofauth_backup can create objects in schema public';
  END IF;

  -- pg_dump needs to read every table, or the backup is incomplete.
  SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO problem
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
    AND NOT has_table_privilege('twofauth_backup'::name, c.oid, 'SELECT');
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'twofauth_backup cannot read these tables: %', problem;
  END IF;
END
$check$;

\echo 'twofauth_backup: OK, read-only'
