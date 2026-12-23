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
  # A file without a final line break would run into the next setting.
  if [[ -n "$(tail -c 1 "$file")" ]]; then
    echo
  fi
}

cat "$app_dir/deploy/env.yaml"
echo
echo "# Added by scripts/render_env.sh"
echo "PPI_ROLE: \"$role\""
echo "PPI_LOGTO_VERSION: \"$version\""
echo "PPI_RUN_JS: |"
block "$app_dir/runtime/run.js"
if [[ "$role" == core ]]; then
  # One setting per privacy notice version: runtime/privacy/v1.1.html becomes
  # PPI_PRIVACY_V1_1. run.js serves the newest at /ppi/privacy.
  found=0
  for file in "$app_dir"/runtime/privacy/*; do
    name="$(basename "$file")"
    if [[ ! "$name" =~ ^v([1-9][0-9]*)\.(0|[1-9][0-9]*)\.html$ ]]; then
      echo "runtime/privacy/$name: expected v<major>.<minor>.html" >&2
      exit 1
    fi
    echo "PPI_PRIVACY_V${BASH_REMATCH[1]}_${BASH_REMATCH[2]}: |"
    block "$file"
    found=1
  done
  if ((found == 0)); then
    echo "runtime/privacy/ has no privacy notice" >&2
    exit 1
  fi
  # The sign-in page's logo and favicon (one folder for the whole repo:
  # assets/brand). run.js serves it at /ppi/brand/ppi-8bit-sky-blue.svg.
  echo "PPI_BRAND_LOGO: |"
  block "$app_dir/../../assets/brand/ppi-8bit-sky-blue.svg"
fi
