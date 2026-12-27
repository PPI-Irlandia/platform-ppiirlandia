#!/bin/sh
# End-to-end test of Jastip Market (apps/jastip): PostgreSQL with
# apps/sso/sql/jastip.sql, the pinned Logto image, the jastip app image and a
# fake Discord webhook (tests/e2e/fakes.mjs), all with made-up data
# (tests/e2e/test_jastip.py). Nothing ever leaves the computer.
# Needs docker, Python 3.10+ and yq or PyYAML.
#   SKIP_BUILD=1         use an existing ${JASTIP_IMAGE} instead of building it
#   JASTIP_IMAGE=name    image tag (default ppi-jastip:ci)
#   KEEP_CONTAINERS=1    leave the containers running after the test
set -eu

app_dir=$(cd "$(dirname "$0")/.." && pwd)
sso_dir=$(cd "${app_dir}/../sso" && pwd)

image=$(grep -v -e '^#' -e '^[[:space:]]*$' "${sso_dir}/deploy/image.txt" | head -n 1)
docker pull --quiet "${image}"

JASTIP_IMAGE=${JASTIP_IMAGE:-ppi-jastip:ci}
export JASTIP_IMAGE
if [ "${SKIP_BUILD:-0}" != 1 ]; then
  docker build --quiet --build-context "brand=${app_dir}/../../assets/brand" --build-context "ui=${app_dir}/../../assets/ui" --tag "${JASTIP_IMAGE}" "${app_dir}"
fi

exec python3 "${app_dir}/tests/e2e/test_jastip.py"
