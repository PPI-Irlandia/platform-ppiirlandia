-- Read-only role twofauth_backup for the nightly backup job
-- (docs/backup-restore.md, setup step 3).
--
-- Create this role ONLY with SQL, never in the Neon console, API or CLI:
-- Neon makes roles created there members of neon_superuser, which can
-- change and delete every table. A role created with SQL gets only the
-- rights granted below.
--
-- Run it with psql 16 or newer, connected to the 2FAuth database as the role
-- that owns the 2FAuth tables (the role in dbUrl of ppi-ie-2fauth-config), with the
-- new role's password in the environment variable TWOFAUTH_BACKUP_PASSWORD.
-- Do not use the Neon SQL Editor: it keeps a query history, which would
-- then hold the password.
--
-- If twofauth_backup already exists it is kept as it is, password included;
-- the grants and the checks still run, so running this again is safe.
-- It ends with check-readonly-role.sql and stops on any problem.

\set ON_ERROR_STOP on
\set ECHO none
-- Terse errors never repeat the statement, which holds the password.
\set VERBOSITY terse

SELECT NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'twofauth_backup') AS ppi_create_role \gset
\if :ppi_create_role
  \getenv ppi_password TWOFAUTH_BACKUP_PASSWORD
  \if :{?ppi_password}
    CREATE ROLE twofauth_backup WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
      PASSWORD :'ppi_password';
    \unset ppi_password
    \echo 'twofauth_backup: created with SQL'
  \else
    DO $$ BEGIN RAISE EXCEPTION 'TWOFAUTH_BACKUP_PASSWORD is not set (see docs/backup-restore.md)'; END $$;
  \endif
\else
  \echo 'twofauth_backup: already exists, kept as it is (password unchanged)'
\endif
\set VERBOSITY default

SELECT current_database() AS ppi_database \gset
GRANT CONNECT ON DATABASE :"ppi_database" TO twofauth_backup;
GRANT USAGE ON SCHEMA public TO twofauth_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO twofauth_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO twofauth_backup;

-- Tables added by future 2FAuth updates (created by the owner role).
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO twofauth_backup;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON SEQUENCES TO twofauth_backup;

\ir check-readonly-role.sql
