#!/bin/sh
# PPI Irlandia start wrapper for the official 2FAuth image.
#
# 1. Refuses to start with unsafe or missing settings (fail closed).
# 2. Runs database migrations and setup.php, which enforces the security
#    settings (encryption on, registration locked once an admin exists, ...)
#    on every start.
# 3. Hands over to the upstream entrypoint.
#
# It never prints setting values: some of them are secrets.
set -eu

cd /srv

fail() {
  echo "ppi-start: $*" >&2
  exit 1
}

for name in APP_KEY APP_URL PASSPORT_PRIVATE_KEY PASSPORT_PUBLIC_KEY; do
  eval "value=\${$name:-}"
  [ -n "$value" ] || fail "required setting $name is missing"
done
unset value

# Everything important lives in PostgreSQL, never on the container disk.
[ "${DB_CONNECTION:-}" = "pgsql" ] || fail "DB_CONNECTION must be pgsql"
[ -n "${DB_URL:-}" ] || [ -n "${DB_HOST:-}" ] || fail "DB_URL (or DB_HOST) is missing"
[ "${SESSION_DRIVER:-}" = "database" ] || fail "SESSION_DRIVER must be database"
[ "${CACHE_STORE:-}" = "database" ] || fail "CACHE_STORE must be database"
[ "${APP_DEBUG:-}" = "false" ] || fail "APP_DEBUG must be false"
[ "${LOG_CHANNEL:-}" = "stderr" ] || fail "LOG_CHANNEL must be stderr"
case "${LOG_LEVEL:-}" in
  warning|error|critical|alert|emergency) ;;
  *) fail "LOG_LEVEL must be warning or higher (lower levels log email and IP addresses)" ;;
esac
# A wildcard trusts every X-Forwarded-For value, so anyone could fake their IP
# address and get around the sign-in rate limits. See docs/setup.md.
case "${TRUSTED_PROXIES:-}" in
  *'*'*) fail "TRUSTED_PROXIES must not contain a wildcard" ;;
esac

# The upstream entrypoint runs `passport:install` when /2fauth/installed is
# missing. On Cloud Run every cold start has an empty disk, so that would
# create a new OAuth client each time. Our OAuth keys come from Secret
# Manager (PASSPORT_*_KEY) and setup.php manages the client instead.
printf '%s\n' "${COMMIT}" > /2fauth/installed

php artisan config:clear --quiet
php artisan migrate --force --no-interaction
php /usr/local/share/ppi/setup.php

exec /usr/local/bin/entrypoint.sh
