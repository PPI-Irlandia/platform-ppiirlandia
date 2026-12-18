#!/usr/bin/env bash
# Checks that the tag in deploy/image.txt still points to the pinned digest on
# Docker Hub. A changed tag means someone re-published it: stop and look.
# Needs docker (buildx). Used by CI.
set -euo pipefail

app_dir="$(cd "$(dirname "$0")/.." && pwd)"
image="$(grep -v '^#' "$app_dir/deploy/image.txt" | grep -v '^[[:space:]]*$' | head -n 1)"
tag_ref="${image%@*}"
pinned="${image#*@}"

actual="sha256:$(docker buildx imagetools inspect --raw "$tag_ref" | sha256sum | cut -d' ' -f1)"
if [[ "$actual" != "$pinned" ]]; then
  echo "::error::$tag_ref now points to $actual, not the pinned $pinned. Check the release before changing deploy/image.txt (docs/updates.md)." >&2
  exit 1
fi
echo "$tag_ref still points to $pinned"
