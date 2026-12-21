#!/usr/bin/env bash
# Published privacy notice versions never change (guardrail MEM-01).
# Fails when a notice or page that exists on the base branch was changed or
# deleted, or when an entry of docs/privacy-notice/versions.json on the base
# branch was changed or removed. New versions are added as new files.
# Usage: check_privacy_versions.sh [base-ref]   (default: origin/main)
set -euo pipefail

base="${1:-origin/main}"
repo="$(git rev-parse --show-toplevel)"
cd "$repo"

if ! git rev-parse --verify --quiet "$base^{commit}" > /dev/null; then
  echo "base $base not found (CI checks out with fetch-depth: 0)" >&2
  exit 1
fi

failed=0
while IFS= read -r file; do
  if [[ ! -f "$file" ]]; then
    echo "$file is published on $base and was deleted" >&2
    failed=1
  elif [[ "$file" != */versions.json ]] && ! git diff --quiet "$base" -- "$file"; then
    echo "$file is published on $base and was changed; publish a new version instead" >&2
    failed=1
  fi
done < <(git ls-tree -r --name-only "$base" -- apps/sso/docs/privacy-notice apps/sso/runtime/privacy)

manifest=apps/sso/docs/privacy-notice/versions.json
if git cat-file -e "$base:$manifest" 2> /dev/null; then
  if ! jq -e --slurpfile old <(git show "$base:$manifest") \
    '.[0:($old[0] | length)] == $old[0]' "$manifest" > /dev/null; then
    echo "$manifest: entries published on $base were changed or removed; only add new ones" >&2
    failed=1
  fi
fi

if ((failed)); then exit 1; fi
echo "published privacy notice versions unchanged"
