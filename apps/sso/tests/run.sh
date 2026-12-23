#!/bin/sh
# Pulls the pinned images and runs the end-to-end tests. Needs docker, yq (or
# PyYAML), and `npm ci --ignore-scripts` done in apps/sso/config (the tests
# run config/sync.mjs with the Node of the Logto image), and Node 22+ on this
# computer (tests 80+ run tools/import/kpu-import.mjs here). Test 79 needs
# Chrome (google-chrome or chromium on the PATH, or $CHROME) and is skipped
# without it outside CI. Uses only made-up data. Run from anywhere:
#   sh apps/sso/tests/run.sh
set -eu

app_dir=$(cd "$(dirname "$0")/.." && pwd)

image=$(grep -v -e '^#' -e '^[[:space:]]*$' "${app_dir}/deploy/image.txt" | head -n 1)
docker pull --quiet "${image}"

if ! command -v node > /dev/null; then
  echo "run: Node 22 or newer is needed (tests 80+ run tools/import)" >&2
  exit 2
fi

config_dir="${app_dir}/config"
if [ ! -f "${config_dir}/node_modules/yaml/package.json" ]; then
  echo "run: (cd apps/sso/config && npm ci --ignore-scripts) first" >&2
  exit 2
fi

exec python3 "${app_dir}/tests/test_sso.py"
