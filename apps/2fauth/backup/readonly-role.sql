-- Read-only role for the nightly backup job (docs/backup-restore.md).
--
-- 1. Create the login role first, in the Neon console (Roles > New role),
--    named twofauth_backup. Neon generates its password; it goes straight
--    into Secret Manager as part of ppi-ie-2fauth-backup-pgurl.
-- 2. If the database is not named twofauth, change the name in the GRANT
--    CONNECT line. Then run this file as the role that owns the 2FAuth tables (the role in
--    ppi-ie-2fauth-db-url), connected to the 2FAuth database.
--
-- The role can read everything (pg_dump needs that) but change nothing.

GRANT CONNECT ON DATABASE twofauth TO twofauth_backup;
GRANT USAGE ON SCHEMA public TO twofauth_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO twofauth_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO twofauth_backup;

-- Tables added by future 2FAuth updates (created by the owner role).
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO twofauth_backup;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON SEQUENCES TO twofauth_backup;
