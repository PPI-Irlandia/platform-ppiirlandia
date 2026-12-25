#!/bin/sh
# Builds the platform, QR and IT panel images, pulls the pinned Logto image
# and runs the sign-in end-to-end test in headless Chrome
# (tests/signin/signin.e2e.mjs). Needs docker, Node, Chrome and yq (or
# Python with PyYAML). Uses only made-up data. Run from anywhere:
#   sh tests/signin/run.sh
# SKIP_BUILD=1 uses images already built (PLATFORM_IMAGE, QR_IMAGE,
# IT_IMAGE); KEEP_CONTAINERS=1 leaves the containers running afterwards.
set -eu

root=$(cd "$(dirname "$0")/../.." && pwd)
apps="${root}/apps"

image=$(grep -v -e '^#' -e '^[[:space:]]*$' "${apps}/sso/deploy/image.txt" | head -n 1)
docker pull --quiet "${image}"

PLATFORM_IMAGE=${PLATFORM_IMAGE:-ppi-platform:ci}
QR_IMAGE=${QR_IMAGE:-ppi-qr:ci}
IT_IMAGE=${IT_IMAGE:-ppi-it:ci}
export PLATFORM_IMAGE QR_IMAGE IT_IMAGE
if [ "${SKIP_BUILD:-0}" != 1 ]; then
  # The same named build contexts as each app's own tests/run.sh.
  docker build --quiet --build-context "lists=${apps}/sso/docs" --build-context "brand=${root}/assets/brand" --build-context "ui=${root}/assets/ui" --tag "${PLATFORM_IMAGE}" "${apps}/platform"
  docker build --quiet --build-context "brand=${root}/assets/brand" --build-context "ui=${root}/assets/ui" --tag "${QR_IMAGE}" "${apps}/qr"
  docker build --quiet --build-context "lists=${apps}/sso/docs" --build-context "brand=${root}/assets/brand" --build-context "ui=${root}/assets/ui" --tag "${IT_IMAGE}" "${apps}/it"
fi

exec node --test --test-reporter=spec "${root}/tests/signin/signin.e2e.mjs"
