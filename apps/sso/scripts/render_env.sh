#!/usr/bin/env bash
# Prints the full Cloud Run settings file (gcloud --env-vars-file) for one
# service: deploy/env.yaml plus the role, the Logto version and the runtime
# files. Usage: render_env.sh core|admin > env.rendered.yaml
set -euo pipefail

role="${1:-}"
case "$role" in
  core | admin) ;;
  *)
    echo "usage: $0 core|admin" >&2
    exit 2
    ;;
esac

app_dir="$(cd "$(dirname "$0")/.." && pwd)"

image="$(grep -v '^#' "$app_dir/deploy/image.txt" | grep -v '^[[:space:]]*$' | head -n 1)"
if [[ ! "$image" =~ ^docker\.io/svhd/logto:([0-9]+\.[0-9]+\.[0-9]+)@sha256:[0-9a-f]{64}$ ]]; then
  echo "deploy/image.txt must hold docker.io/svhd/logto:X.Y.Z@sha256:<digest>" >&2
  exit 1
fi
version="${BASH_REMATCH[1]}"

# Cloud Run allows at most 32 KiB per setting.
block() {
  local file="$1" size
  size="$(wc -c < "$file")"
  if ((size > 30000)); then
    echo "$file is $size bytes; Cloud Run allows 32 KiB per setting" >&2
    exit 1
  fi
  if grep -q $'\t' "$file"; then
    echo "$file must not contain tabs (YAML block)" >&2
    exit 1
  fi
  sed 's/^/  /' "$file"
}

cat "$app_dir/deploy/env.yaml"
echo
echo "# Added by scripts/render_env.sh"
echo "PPI_ROLE: \"$role\""
echo "PPI_LOGTO_VERSION: \"$version\""
echo "PPI_RUN_JS: |"
block "$app_dir/runtime/run.js"
if [[ "$role" == core ]]; then
  echo "PPI_PRIVACY_HTML: |"
  block "$app_dir/runtime/privacy.html"
fi
