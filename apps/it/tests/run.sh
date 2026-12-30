#!/bin/sh
# End-to-end test of the IT panel (apps/it): PostgreSQL, the pinned Logto
# image and the panel image, all with made-up data (tests/e2e/test_it.py).
# Needs docker, Node 20+ (for the daily lifecycle job), Python 3.10+ and yq
# or PyYAML.
#   SKIP_BUILD=1      use an existing ${IT_IMAGE} instead of building it
#   IT_IMAGE=name     image tag (default ppi-it:ci)
#   KEEP_CONTAINERS=1 leave the containers running after the test
set -eu

app_dir=$(cd "$(dirname "$0")/.." && pwd)
sso_dir=$(cd "${app_dir}/../sso" && pwd)

image=$(grep -v -e '^#' -e '^[[:space:]]*$' "${sso_dir}/deploy/image.txt" | head -n 1)
docker pull --quiet "${image}"

IT_IMAGE=${IT_IMAGE:-ppi-it:ci}
export IT_IMAGE
if [ "${SKIP_BUILD:-0}" != 1 ]; then
  docker build --quiet --build-context "lists=${sso_dir}/docs" --build-context "brand=${app_dir}/../../assets/brand" --build-context "ui=${app_dir}/../../assets/ui" --tag "${IT_IMAGE}" "${app_dir}"
fi

exec python3 "${app_dir}/tests/e2e/test_it.py"
