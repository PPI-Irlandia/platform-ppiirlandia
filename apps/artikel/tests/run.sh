#!/bin/sh
# End-to-end test of Tulis Artikel (apps/artikel): PostgreSQL with
# apps/sso/sql/artikel.sql, the pinned Logto image, the artikel app image and
# fake Google Cloud Storage, metadata server and Discord webhook
# (tests/e2e/fakes.mjs), all with made-up data (tests/e2e/test_artikel.py).
# Nothing ever leaves the computer.
# Needs docker, Python 3.10+ and yq or PyYAML.
#   SKIP_BUILD=1         use an existing ${ARTIKEL_IMAGE} instead of building it
#   ARTIKEL_IMAGE=name   image tag (default ppi-artikel:ci)
#   KEEP_CONTAINERS=1    leave the containers running after the test
set -eu

app_dir=$(cd "$(dirname "$0")/.." && pwd)
sso_dir=$(cd "${app_dir}/../sso" && pwd)

image=$(grep -v -e '^#' -e '^[[:space:]]*$' "${sso_dir}/deploy/image.txt" | head -n 1)
docker pull --quiet "${image}"

ARTIKEL_IMAGE=${ARTIKEL_IMAGE:-ppi-artikel:ci}
export ARTIKEL_IMAGE
if [ "${SKIP_BUILD:-0}" != 1 ]; then
  docker build --quiet --build-context "brand=${app_dir}/../../assets/brand" --build-context "ui=${app_dir}/../../assets/ui" --tag "${ARTIKEL_IMAGE}" "${app_dir}"
fi

exec python3 "${app_dir}/tests/e2e/test_artikel.py"
