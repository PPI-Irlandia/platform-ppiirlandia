#!/bin/sh
# End-to-end test of Blast Mail (apps/blast): PostgreSQL with
# apps/sso/sql/blast.sql, the pinned Logto image, the blast app image and a
# fake Brevo SMTP relay (tests/e2e/fake-smtp.mjs), all with made-up data
# (tests/e2e/test_blast.py). No email ever leaves the computer.
# Needs docker, Python 3.10+ and yq or PyYAML.
#   SKIP_BUILD=1       use an existing ${BLAST_IMAGE} instead of building it
#   BLAST_IMAGE=name   image tag (default ppi-blast:ci)
#   KEEP_CONTAINERS=1  leave the containers running after the test
set -eu

app_dir=$(cd "$(dirname "$0")/.." && pwd)
sso_dir=$(cd "${app_dir}/../sso" && pwd)

image=$(grep -v -e '^#' -e '^[[:space:]]*$' "${sso_dir}/deploy/image.txt" | head -n 1)
docker pull --quiet "${image}"

BLAST_IMAGE=${BLAST_IMAGE:-ppi-blast:ci}
export BLAST_IMAGE
if [ "${SKIP_BUILD:-0}" != 1 ]; then
  docker build --quiet --build-context "brand=${app_dir}/../../assets/brand" --build-context "ui=${app_dir}/../../assets/ui" --tag "${BLAST_IMAGE}" "${app_dir}"
fi

exec python3 "${app_dir}/tests/e2e/test_blast.py"
