#!/bin/sh
# Restore an encrypted 2FAuth backup into a database.
#
# Usage (see ../docs/backup-restore.md):
#   ppi-restore.sh BACKUP_FILE AGE_IDENTITY_FILE
# Environment:
#   TARGET_PGURL   connection string of the database to restore INTO (an owner
#                  role). Use a new, empty Neon branch, never production first.
#
# The restored data stays encrypted with the APP_KEY of the instance that
# made the backup. The app needs that same APP_KEY to read the 2FA secrets.
set -eu

fail() {
  echo "ppi-restore: $*" >&2
  exit 1
}

[ "$#" -eq 2 ] || fail "usage: ppi-restore.sh BACKUP_FILE AGE_IDENTITY_FILE"
backup="$1"
identity="$2"
[ -r "$backup" ] || fail "cannot read the backup file"
[ -r "$identity" ] || fail "cannot read the age identity file"
[ -n "${TARGET_PGURL:-}" ] || fail "TARGET_PGURL is missing"

umask 077
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

age --decrypt --identity "$identity" --output "$work/db.dump" "$backup" \
  || fail "decryption failed (wrong key or damaged file)"
pg_restore --list "$work/db.dump" > /dev/null || fail "not a valid pg_dump file"

pg_restore --clean --if-exists --no-owner --no-privileges --single-transaction \
  --exit-on-error --dbname="$TARGET_PGURL" "$work/db.dump" \
  || fail "pg_restore failed"

echo "ppi-restore: restore finished"
