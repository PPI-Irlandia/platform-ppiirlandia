#!/bin/sh
# Encrypted daily backup of the 2FAuth database.
#
# pg_dump (custom format) -> age encryption to a public key -> one new object
# in a Cloud Storage bucket. The age private key and APP_KEY are never here.
#
# Settings (environment):
#   PGURL          read-only connection string (secret), e.g.
#                  postgresql://USER:PASSWORD@HOST/DB?sslmode=verify-full&sslrootcert=system
#   AGE_RECIPIENT  age public key (age1...), not a secret
#   BACKUP_BUCKET  bucket name, e.g. ppi-ie-2fauth-backups
#   BACKUP_DIR     (tests only) write the file to this folder instead of
#                  uploading it
#
# Prints only the object name and size, never the connection string.
set -eu

fail() {
  echo "ppi-backup: $*" >&2
  exit 1
}

[ -n "${PGURL:-}" ] || fail "PGURL is missing"
case "${AGE_RECIPIENT:-}" in
  age1*) ;;
  *) fail "AGE_RECIPIENT must be an age public key (age1...)" ;;
esac
if [ -z "${BACKUP_DIR:-}" ]; then
  [ -n "${BACKUP_BUCKET:-}" ] || fail "BACKUP_BUCKET is missing"
fi

# Refuse to run as a role that can change data. On Neon, roles made in the
# console, API or CLI are members of neon_superuser (docs/backup-restore.md).
can_write="$(psql --dbname="$PGURL" --no-psqlrc --quiet --tuples-only --no-align \
  --set=ON_ERROR_STOP=1 --command="
    SELECT r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls
        OR coalesce(pg_has_role(current_user, to_regrole('neon_superuser')::oid, 'MEMBER'), false)
        OR pg_has_role(current_user, 'pg_write_all_data', 'MEMBER')
    FROM pg_roles r WHERE r.rolname = current_user")" || fail "could not check the database role"
[ "$can_write" = "f" ] || fail "the database role is not read-only (admin attribute, neon_superuser or pg_write_all_data); create it with backup/readonly-role.sql"

umask 077
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
name="2fauth-${stamp}.dump.age"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Fail if pg_dump fails even though its output is piped.
if ! { pg_dump --format=custom --no-owner --no-privileges --dbname="$PGURL" || echo "pg_dump failed" > "$work/error"; } \
    | age --encrypt --recipient "$AGE_RECIPIENT" --output "$work/$name"; then
  fail "encryption failed"
fi
[ ! -e "$work/error" ] || fail "pg_dump failed"
size="$(wc -c < "$work/$name" | tr -d ' ')"
[ "$size" -gt 0 ] || fail "backup file is empty"

if [ -n "${BACKUP_DIR:-}" ]; then
  cp "$work/$name" "$BACKUP_DIR/$name"
  echo "ppi-backup: wrote $name ($size bytes)"
  exit 0
fi

# Access token of the job's service account from the metadata server. The
# account can only create objects (roles/storage.objectCreator).
token="$(curl --silent --show-error --fail \
  --header 'Metadata-Flavor: Google' \
  'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token' \
  | sed -n 's/.*"access_token" *: *"\([^"]*\)".*/\1/p')"
[ -n "$token" ] || fail "could not get an access token"

# ifGenerationMatch=0: never overwrite an existing object.
curl --silent --show-error --fail --output /dev/null \
  --header "Authorization: Bearer $token" \
  --header 'Content-Type: application/octet-stream' \
  --data-binary "@$work/$name" \
  "https://storage.googleapis.com/upload/storage/v1/b/${BACKUP_BUCKET}/o?uploadType=media&ifGenerationMatch=0&name=${name}" \
  || fail "upload failed"

echo "ppi-backup: uploaded $name ($size bytes)"
