#!/bin/sh
# Encrypted backup of the SSO database (Logto's both tenants and the ppi
# schema), run daily by .github/workflows/sso-backup.yml.
#
# pg_dump (custom format) is piped straight into age, encrypting to a public
# key, so the database is never written unencrypted. The result is one file
# in BACKUP_DIR; the workflow uploads it (create-only). The age private key is
# never here. See ../docs/backup-restore.md.
#
# Settings (environment):
#   PGURL          connection string of the read-only role ppi_sso_backup
#                  (secret), e.g.
#                  postgresql://ppi_sso_backup:PASSWORD@HOST/logto?sslmode=verify-full&sslrootcert=system
#   AGE_RECIPIENT  post-quantum age public key (age1pq1...), not a secret
#   LOGTO_VERSION  the Logto version that made this database (X.Y.Z); it goes
#                  into the file name, because a backup restores only with
#                  that Logto version or a newer one
#   BACKUP_DIR     folder for the encrypted file
#
# Prints only the file name and size, never the connection string or data.
set -eu

fail() {
  echo "ppi-sso-backup: $*" >&2
  exit 1
}

[ -n "${PGURL:-}" ] || fail "PGURL is missing"
case "${AGE_RECIPIENT:-}" in
  age1pq1*) ;;
  *) fail "AGE_RECIPIENT must be a post-quantum age public key (age1pq1...)" ;;
esac
printf '%s' "${LOGTO_VERSION:-}" | grep -Eqx '[0-9]+\.[0-9]+\.[0-9]+' \
  || fail "LOGTO_VERSION must look like 1.2.3"
[ -d "${BACKUP_DIR:-/nonexistent}" ] || fail "BACKUP_DIR must be an existing folder"

export PGCONNECT_TIMEOUT=30 PGAPPNAME=ppi-sso-backup

# pg_dump must not be older than the server (it refuses, or misses new
# features). Neon runs PostgreSQL 17; when Neon is upgraded, update the
# image in backup/Dockerfile first (docs/updates.md).
dump_major="$(pg_dump --version | sed -n 's/^pg_dump (PostgreSQL) \([0-9]*\).*/\1/p')"
[ -n "$dump_major" ] || fail "could not read the pg_dump version"

# One query, one word back. Refuses a role that can change anything, and a
# role that cannot see every row: Logto's tables have row-level security
# that hides both tenants from every role except their owner, so the role
# needs BYPASSRLS (it skips those filters and gives no other right).
status="$(psql --dbname="$PGURL" --no-psqlrc --quiet --tuples-only --no-align \
  --set=ON_ERROR_STOP=1 --command="
    WITH me AS (SELECT * FROM pg_roles WHERE rolname = current_user),
    rels AS (
      SELECT c.oid, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\_%'
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S'))
    SELECT CASE
      WHEN current_setting('server_version_num')::int / 10000 > $dump_major THEN 'version'
      WHEN me.rolsuper OR me.rolcreaterole OR me.rolcreatedb OR me.rolreplication
        OR coalesce(pg_has_role(current_user, to_regrole('neon_superuser')::oid, 'MEMBER'), false)
        OR pg_has_role(current_user, 'pg_write_all_data', 'MEMBER') THEN 'admin'
      -- CASE: has_sequence_privilege fails on anything that is not a sequence.
      WHEN EXISTS (SELECT 1 FROM rels WHERE CASE WHEN relkind = 'S'
             THEN has_sequence_privilege(oid, 'UPDATE')
             ELSE has_table_privilege(oid, 'INSERT, UPDATE, DELETE, TRUNCATE') END) THEN 'writer'
      WHEN NOT me.rolbypassrls THEN 'rls'
      WHEN EXISTS (SELECT 1 FROM rels WHERE relkind IN ('r', 'p', 'S')
             AND NOT has_table_privilege(oid, 'SELECT')) THEN 'unreadable'
      WHEN NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'ppi' AND c.relname = 'members' AND has_schema_privilege(n.oid, 'USAGE'))
        OR (SELECT count(*) FROM public.tenants) < 2
        OR EXISTS (SELECT id FROM public.tenants EXCEPT SELECT tenant_id FROM public.sign_in_experiences)
        THEN 'incomplete'
      ELSE 'ok' END
    FROM me")" || fail "could not check the database role"

case "$status" in
  ok) ;;
  version) fail "the database server is newer than pg_dump $dump_major: update backup/Dockerfile (docs/updates.md)" ;;
  admin | writer) fail "the database role can change data; use ppi_sso_backup from sql/backup-role.sql" ;;
  rls) fail "the database role has no BYPASSRLS, so the backup would miss rows; run sql/backup-role.sql" ;;
  unreadable) fail "the database role cannot read every table; run sql/backup-role.sql again" ;;
  incomplete) fail "the database role does not see both Logto tenants and the ppi tables; run sql/backup-role.sql again" ;;
  *) fail "unexpected answer from the role check" ;;
esac

umask 077
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
name="sso-${stamp}-logto-${LOGTO_VERSION}.dump.age"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Fail if pg_dump fails even though its output is piped. The dump keeps owners
# and grants; restore.sh decides what to apply.
if ! { pg_dump --format=custom --lock-wait-timeout=120s --dbname="$PGURL" || echo "pg_dump failed" > "$work/error"; } \
    | age --encrypt --recipient "$AGE_RECIPIENT" --output "$work/$name"; then
  fail "encryption failed"
fi
[ ! -e "$work/error" ] || fail "pg_dump failed"
size="$(wc -c < "$work/$name" | tr -d ' ')"
[ "$size" -gt 0 ] || fail "backup file is empty"

cp "$work/$name" "$BACKUP_DIR/$name"
echo "ppi-sso-backup: wrote $name ($size bytes)"
