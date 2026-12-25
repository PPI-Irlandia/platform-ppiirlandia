#!/bin/sh
# End-to-end test of the link pages (apps/tree): PostgreSQL with
# apps/sso/sql/tree.sql, the pinned Logto image and the tree app image, all
# with made-up data (tests/e2e/test_tree.py).
# Needs docker, Python 3.10+ and yq or PyYAML.
#   SKIP_BUILD=1     use an existing ${TREE_IMAGE} instead of building it
#   TREE_IMAGE=name  image tag (default ppi-tree:ci)
#   KEEP_CONTAINERS=1  leave the containers running after the test
set -eu

app_dir=$(cd "$(dirname "$0")/.." && pwd)
sso_dir=$(cd "${app_dir}/../sso" && pwd)

image=$(grep -v -e '^#' -e '^[[:space:]]*$' "${sso_dir}/deploy/image.txt" | head -n 1)
docker pull --quiet "${image}"

TREE_IMAGE=${TREE_IMAGE:-ppi-tree:ci}
export TREE_IMAGE
if [ "${SKIP_BUILD:-0}" != 1 ]; then
  docker build --quiet --build-context "brand=${app_dir}/../../assets/brand" --build-context "ui=${app_dir}/../../assets/ui" --tag "${TREE_IMAGE}" "${app_dir}"
fi

exec python3 "${app_dir}/tests/e2e/test_tree.py"
