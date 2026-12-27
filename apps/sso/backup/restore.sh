#!/bin/sh
# Restore an encrypted SSO backup into a NEW, EMPTY database.
#
# Usage (see ../docs/backup-restore.md):
#   ppi-sso-restore.sh BACKUP_FILE AGE_IDENTITY_FILE
# Environment:
#   TARGET_PGURL           connection string of the empty database to restore
#                          INTO, as role logto (a database on a temporary Neon
#                          branch, never production)
#   RESTORE_NO_PRIVILEGES  set to 1 when the target server does not have the
#                          SSO roles (for example a new Neon project). It
#                          skips ALL grants and default privileges, so run
#                          the role files in sql/ again afterwards
#
# It refuses a database that already has tables, so it can never overwrite
# the live data. The decrypted copy exists only in a private temporary folder
# and is deleted at the end.
set -eu

fail() {
  echo "ppi-sso-restore: $*" >&2
  exit 1
}

[ "$#" -eq 2 ] || fail "usage: ppi-sso-restore.sh BACKUP_FILE AGE_IDENTITY_FILE"
backup="$1"
identity="$2"
[ -r "$backup" ] || fail "cannot read the backup file"
[ -r "$identity" ] || fail "cannot read the age identity file"
[ -n "${TARGET_PGURL:-}" ] || fail "TARGET_PGURL is missing"

export PGCONNECT_TIMEOUT=30 PGAPPNAME=ppi-sso-restore

tables="$(psql --dbname="$TARGET_PGURL" --no-psqlrc --quiet --tuples-only --no-align \
  --set=ON_ERROR_STOP=1 --command="
    SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND n.nspname NOT LIKE 'pg\_%'")" || fail "could not connect to the target database"
[ "$tables" = "0" ] || fail "the target database is not empty; restore only into a new, empty database"

umask 077
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

age --decrypt --identity "$identity" --output "$work/db.dump" "$backup" \
  || fail "decryption failed (wrong key or damaged file)"
pg_restore --list "$work/db.dump" > "$work/all.list" || fail "not a valid pg_dump file"

# Neon's own role cloud_admin keeps default privileges in the database
# (production: public tables and sequences). The logto role may not change
# them ("permission denied to change default privileges"), and they belong
# to Neon, not to the SSO. Skip ONLY those "DEFAULT ACL" entries; logto's
# default privileges and every grant are restored. A list line is
# "<id>; <catalog> <oid> DEFAULT ACL <schema> DEFAULT PRIVILEGES FOR <kind> <owner>".
# shellcheck disable=SC2016 # an awk condition: $1, $4... are awk fields
neon_default_acl='$1 ~ /^[0-9]+;$/ && $4 == "DEFAULT" && $5 == "ACL" && $NF == "cloud_admin"'
awk "$neon_default_acl { print \";\" \$0; next } { print }" "$work/all.list" > "$work/use.list" \
  || fail "could not prepare the restore list"
skipped="$(awk "$neon_default_acl { n++ } END { print n + 0 }" "$work/all.list")"

set -- --no-owner --single-transaction --exit-on-error --use-list="$work/use.list"
if [ "${RESTORE_NO_PRIVILEGES:-}" = "1" ]; then
  set -- "$@" --no-privileges
fi
pg_restore "$@" --dbname="$TARGET_PGURL" "$work/db.dump" || fail "pg_restore failed"
echo "ppi-sso-restore: skipped $skipped default privilege entries of Neon's role cloud_admin"
if [ "${RESTORE_NO_PRIVILEGES:-}" = "1" ]; then
  echo "ppi-sso-restore: RESTORE_NO_PRIVILEGES=1: no grants or default privileges were restored; run the role files in sql/ now"
fi

tables="$(psql --dbname="$TARGET_PGURL" --no-psqlrc --quiet --tuples-only --no-align \
  --set=ON_ERROR_STOP=1 --command="
    SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'ppi', 'shortlink', 'tree', 'blast', 'artikel', 'jastip')")" \
  || fail "could not count the restored tables"
echo "ppi-sso-restore: restore finished ($tables tables)"
