#!/bin/sh
# PPI Irlandia start wrapper for the official 2FAuth image.
#
# 1. Unpacks the secrets from TWOFAUTH_CONFIG, then refuses to start with
#    unsafe or missing settings (fail closed).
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

# The four secrets come from ONE Secret Manager secret, a JSON object passed
# as TWOFAUTH_CONFIG (see docs/setup.md). They are never set one by one, so a
# stale copy from an old secret can never win over the JSON.
for name in APP_KEY DB_URL PASSPORT_PRIVATE_KEY MAIL_PASSWORD; do
  eval "outside=\${$name+set}"
  [ -z "$outside" ] || fail "$name must not be set directly; it comes from TWOFAUTH_CONFIG"
done
unset outside
[ -n "${TWOFAUTH_CONFIG:-}" ] || fail "required setting TWOFAUTH_CONFIG is missing"
# The PHP script prints four single-quoted shell assignments, or exits 1 with
# a line that names the problem key (never a value).
config_sh="$(php /usr/local/share/ppi/twofauth-config.php)" \
  || fail "TWOFAUTH_CONFIG is not usable (see the ppi-config line above)"
eval "$config_sh"
unset config_sh
export APP_KEY DB_URL PASSPORT_PRIVATE_KEY MAIL_PASSWORD
# The app reads the four settings above; the JSON copy goes no further.
unset TWOFAUTH_CONFIG

for name in APP_KEY APP_URL PASSPORT_PRIVATE_KEY; do
  eval "value=\${$name:-}"
  [ -n "$value" ] || fail "required setting $name is missing"
done
unset value

# The OAuth public key is derived from the private key on every start, so it
# needs no secret of its own and can never be a mismatched pair. Any value
# set from outside is replaced. Stops if the private key is not usable.
PASSPORT_PUBLIC_KEY="$(php /usr/local/share/ppi/passport-public-key.php)" \
  || fail "could not derive PASSPORT_PUBLIC_KEY from PASSPORT_PRIVATE_KEY"
[ -n "$PASSPORT_PUBLIC_KEY" ] || fail "derived PASSPORT_PUBLIC_KEY is empty"
export PASSPORT_PUBLIC_KEY

# Everything important lives in PostgreSQL, never on the container disk.
[ "${DB_CONNECTION:-}" = "pgsql" ] || fail "DB_CONNECTION must be pgsql"
[ -n "${DB_URL:-}" ] || fail "DB_URL is missing"
[ "${SESSION_DRIVER:-}" = "database" ] || fail "SESSION_DRIVER must be database"
[ "${CACHE_STORE:-}" = "database" ] || fail "CACHE_STORE must be database"
[ "${APP_DEBUG:-}" = "false" ] || fail "APP_DEBUG must be false"
[ "${LOG_CHANNEL:-}" = "stderr" ] || fail "LOG_CHANNEL must be stderr"
case "${LOG_LEVEL:-}" in
  warning|error|critical|alert|emergency) ;;
  *) fail "LOG_LEVEL must be warning or higher (lower levels log email and IP addresses)" ;;
esac
# 2FAuth's Content-Security-Policy on the app page (SEC-13). nginx only adds
# a fallback for other responses, so the app page must keep its own policy.
[ "${CONTENT_SECURITY_POLICY:-}" = "true" ] || fail "CONTENT_SECURITY_POLICY must be true"
# A wildcard trusts every X-Forwarded-For value, so anyone could fake their IP
# address and get around the sign-in rate limits. See docs/setup.md.
case "${TRUSTED_PROXIES:-}" in
  *'*'*) fail "TRUSTED_PROXIES must not contain a wildcard" ;;
esac

# The upstream entrypoint runs `passport:install` when /2fauth/installed is
# missing. On Cloud Run every cold start has an empty disk, so that would
# create a new OAuth client each time. Our OAuth private key comes from
# Secret Manager (the public key is derived above) and setup.php manages the
# client instead.
printf '%s\n' "${COMMIT}" > /2fauth/installed

php artisan config:clear --quiet
# Some old 2FAuth migrations read settings through the cache, but the cache
# table is only created by a later migration. Migrate with an in-memory cache,
# then clear the database cache so no setting cached before a migration
# survives it.
CACHE_STORE=array php artisan migrate --force --no-interaction
php artisan cache:clear --quiet
php /usr/local/share/ppi/setup.php

exec /usr/local/bin/entrypoint.sh
