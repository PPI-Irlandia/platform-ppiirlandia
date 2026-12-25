#!/bin/sh
# End-to-end test of the link shortener (apps/shortlink): PostgreSQL with
# apps/sso/sql/shortlink.sql, the pinned Logto image and the shortlink app
# image, all with made-up data (tests/e2e/test_shortlink.py).
# Needs docker, Python 3.10+ and yq or PyYAML.
#   SKIP_BUILD=1          use an existing ${SHORTLINK_IMAGE} instead of building it
#   SHORTLINK_IMAGE=name  image tag (default ppi-shortlink:ci)
#   KEEP_CONTAINERS=1     leave the containers running after the test
set -eu

app_dir=$(cd "$(dirname "$0")/.." && pwd)
sso_dir=$(cd "${app_dir}/../sso" && pwd)

image=$(grep -v -e '^#' -e '^[[:space:]]*$' "${sso_dir}/deploy/image.txt" | head -n 1)
docker pull --quiet "${image}"

SHORTLINK_IMAGE=${SHORTLINK_IMAGE:-ppi-shortlink:ci}
export SHORTLINK_IMAGE
if [ "${SKIP_BUILD:-0}" != 1 ]; then
  # The PPI logo files (assets/brand) and the design foundation (assets/ui),
  # as the named build contexts the Dockerfile expects.
  docker build --quiet --build-context "brand=${app_dir}/../../assets/brand" --build-context "ui=${app_dir}/../../assets/ui" --tag "${SHORTLINK_IMAGE}" "${app_dir}"
fi

exec python3 "${app_dir}/tests/e2e/test_shortlink.py"
