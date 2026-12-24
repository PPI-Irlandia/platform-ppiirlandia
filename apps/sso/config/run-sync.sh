#!/bin/sh
# Runs sync.mjs for the sso-config action (.github/actions/sso-config), used
# by the release and sso-config workflows (MODE=check or MODE=apply).
# Reads the Logto address from apps/sso/deploy/env.yaml, needs
# LOGTO_CONFIG_APP_ID and LOGTO_CONFIG_APP_SECRET from the job's environment
# (`production` for apply, `sso-preview` for the check). Writes the output to the job log and the run's summary page;
# with GITHUB_OUTPUT set, also writes changes=true|false.
# The script hides the secret and the token; the output names apps, roles
# and permissions only (no member data).
set -eu

config_dir=$(cd "$(dirname "$0")" && pwd)
mode="${MODE:-check}"
case "$mode" in
  check | apply) ;;
  *) echo "::error::MODE must be check or apply"; exit 2 ;;
esac

if [ -z "${LOGTO_CONFIG_APP_ID:-}" ] || [ -z "${LOGTO_CONFIG_APP_SECRET:-}" ]; then
  echo "::error::Secrets SSO_CONFIG_APP_ID and SSO_CONFIG_APP_SECRET are not set in the production environment (apps/sso/docs/settings-as-code.md)"
  exit 2
fi

endpoint=$(yq '.ENDPOINT' "${config_dir}/../deploy/env.yaml")
case "$endpoint" in
  https://*) ;;
  *) echo "::error::ENDPOINT in apps/sso/deploy/env.yaml must start with https://"; exit 2 ;;
esac
export LOGTO_ENDPOINT="$endpoint"

out="${RUNNER_TEMP:-/tmp}/sso-config-${mode}.txt"
status=0
(cd "$config_dir" && node sync.mjs "--${mode}") > "$out" 2>&1 || status=$?
cat "$out"

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    echo "### Logto settings: ${mode}"
    echo '```'
    cat "$out"
    echo '```'
    if [ "$mode" = check ] && [ "$status" = 0 ] && ! grep -q '^No changes: ' "$out"; then
      echo "Approve the **apply** job only if these changes are what you expect."
    fi
  } >> "$GITHUB_STEP_SUMMARY"
fi

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  if [ "$status" = 0 ] && grep -q '^No changes: ' "$out"; then
    echo "changes=false" >> "$GITHUB_OUTPUT"
  else
    echo "changes=true" >> "$GITHUB_OUTPUT"
  fi
fi
rm -f "$out"
exit "$status"
