#!/bin/sh
# Decodes every QR code from make.js with zbar and checks it reads exactly
# its link. Needs rsvg-convert (librsvg2-bin) and zbarimg (zbar-tools); CI
# installs both (.github/workflows/qr-ci.yml).
set -eu
cd "$(dirname "$0")"
node make.js
failed=0
total=0
for svg in out/*.svg; do
  name=${svg%.svg}
  total=$((total + 1))
  rsvg-convert --background-color=white --zoom=1 "$svg" -o "$name.png"
  expected=$(cat "$name.txt")
  actual=$(zbarimg --raw -q "$name.png" || true)
  if [ "$actual" = "$expected" ]; then
    echo "ok   $(basename "$name")"
  else
    echo "FAIL $(basename "$name"): read '$(printf '%.60s' "$actual")'"
    failed=$((failed + 1))
  fi
done
echo "$((total - failed)) of $total QR codes read back as their link"
# 10 colours + no logo, each with a short and a long link.
[ "$total" -eq 22 ] && [ "$failed" -eq 0 ]
