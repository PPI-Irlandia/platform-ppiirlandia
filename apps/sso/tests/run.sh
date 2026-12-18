#!/bin/sh
# Pulls the pinned images and runs the end-to-end tests. Needs docker, yq (or
# PyYAML), Node is not needed (the Logto image has it). Uses only made-up
# data. Run from anywhere:
#   sh apps/sso/tests/run.sh
set -eu

app_dir=$(cd "$(dirname "$0")/.." && pwd)

image=$(grep -v -e '^#' -e '^[[:space:]]*$' "${app_dir}/deploy/image.txt" | head -n 1)
docker pull --quiet "${image}"

exec python3 "${app_dir}/tests/test_sso.py"
