#!/bin/sh
# Builds the platform image, pulls the pinned Logto image and runs the
# end-to-end tests. Needs docker and yq (or PyYAML). Uses only made-up data.
# Run from anywhere:
#   sh apps/platform/tests/run.sh
set -eu

app_dir=$(cd "$(dirname "$0")/.." && pwd)
sso_dir=$(cd "${app_dir}/../sso" && pwd)

image=$(grep -v -e '^#' -e '^[[:space:]]*$' "${sso_dir}/deploy/image.txt" | head -n 1)
docker pull --quiet "${image}"

PLATFORM_IMAGE=${PLATFORM_IMAGE:-ppi-platform:ci}
export PLATFORM_IMAGE
if [ "${SKIP_BUILD:-0}" != 1 ]; then
  # The university field's list (apps/sso/docs/institutions.json), the
  # PPI logo files (assets/brand) and the design foundation (assets/ui), as
  # the named build contexts the Dockerfile expects.
  docker build --quiet --build-context "lists=${sso_dir}/docs" --build-context "brand=${app_dir}/../../assets/brand" --build-context "ui=${app_dir}/../../assets/ui" --tag "${PLATFORM_IMAGE}" "${app_dir}"
fi

exec python3 "${app_dir}/tests/e2e/test_platform.py"
