#!/bin/sh
# Checks the grype ignore file (SEC-15): every rule has an expiry date and a
# recorded exception, and no rule is past its expiry date.
# Usage: check_scan_ignores.sh IGNORE_FILE EXCEPTIONS_FILE [TODAY as YYYY-MM-DD]
set -eu

file="$1"
exceptions="$2"
today="${3:-$(date -u +%Y-%m-%d)}"
status=0

rules="$(grep -c '^  - vulnerability:' "$file" || true)"
dates="$(grep -c '^  # ppi-expires: [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]$' "$file" || true)"
if [ "$rules" != "$dates" ]; then
  echo "$file: $rules ignore rule(s) but $dates expiry line(s); every rule needs '# ppi-expires: YYYY-MM-DD'"
  status=1
fi

while IFS= read -r id; do
  [ -n "$id" ] || continue
  if ! grep -qF -- "$id" "$exceptions"; then
    echo "$file: $id has no recorded exception in $exceptions"
    status=1
  fi
done <<IDS
$(sed -n 's/^  - vulnerability: *//p' "$file")
IDS

while IFS= read -r expiry; do
  [ -n "$expiry" ] || continue
  # ISO dates compare correctly as text.
  if [ "$(printf '%s\n%s\n' "$expiry" "$today" | sort | tail -n 1)" = "$today" ] && [ "$today" != "$expiry" ]; then
    echo "$file: an ignore rule expired on $expiry (today is $today). Remove it, or ask a human to renew the exception."
    status=1
  fi
done <<DATES
$(sed -n 's/^  # ppi-expires: *//p' "$file")
DATES

[ "$status" -eq 0 ] && echo "scan ignores OK ($rules rule(s), today $today)"
exit "$status"
