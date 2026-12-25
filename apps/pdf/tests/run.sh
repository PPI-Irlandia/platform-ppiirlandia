#!/bin/sh
# End-to-end test of the PDF Tool (apps/pdf): PostgreSQL, the pinned Logto
# image and the PDF Tool image, all with made-up data (tests/e2e/test_pdf.py).
# Needs docker, Python 3.10+ and yq or PyYAML.
#   SKIP_BUILD=1      use an existing ${PDF_IMAGE} instead of building it
#   PDF_IMAGE=name     image tag (default ppi-pdf:ci)
#   KEEP_CONTAINERS=1 leave the containers running after the test
set -eu

app_dir=$(cd "$(dirname "$0")/.." && pwd)
sso_dir=$(cd "${app_dir}/../sso" && pwd)

image=$(grep -v -e '^#' -e '^[[:space:]]*$' "${sso_dir}/deploy/image.txt" | head -n 1)
docker pull --quiet "${image}"

PDF_IMAGE=${PDF_IMAGE:-ppi-pdf:ci}
export PDF_IMAGE
if [ "${SKIP_BUILD:-0}" != 1 ]; then
  # The PPI logo files (assets/brand) and the design foundation (assets/ui),
  # as the named build contexts the Dockerfile expects.
  docker build --quiet --build-context "brand=${app_dir}/../../assets/brand" --build-context "ui=${app_dir}/../../assets/ui" --tag "${PDF_IMAGE}" "${app_dir}"
fi

exec python3 "${app_dir}/tests/e2e/test_pdf.py"
