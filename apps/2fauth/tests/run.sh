#!/bin/sh
# Builds both images and runs the end-to-end tests. Needs docker, openssl and
# Python 3.10+. Uses only made-up data. Run from anywhere:
#   sh apps/2fauth/tests/run.sh
set -eu

app_dir=$(cd "$(dirname "$0")/.." && pwd)

docker build --pull --build-context "brand=${app_dir}/../../assets/brand" -t ppi-2fauth:ci "${app_dir}"
docker build --pull -t ppi-2fauth-backup:ci "${app_dir}/backup"

exec python3 "${app_dir}/tests/test_2fauth.py"
