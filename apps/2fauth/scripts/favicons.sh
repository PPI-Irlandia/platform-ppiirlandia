#!/bin/sh
# Renders the 2FAuth favicons from the PPI 8-bit logo
# (assets/brand/ppi-8bit-sky-blue.svg). Runs in a build stage of the
# Dockerfile; needs rsvg-convert. 2FAuth's page and manifest ask for exactly
# these three files, so its code and templates stay unchanged:
#   favicon.png     16 x 16   <link rel="icon">
#   favicon_lg.png  180 x 180 apple-touch-icon and the app manifest
#   favicon.ico     16 x 16   <link rel="shortcut icon"> and /favicon.ico
# Usage: sh favicons.sh SOURCE.svg OUT_DIR
set -eu

src=$1
out=$2

rsvg-convert --width=16 --height=16 --output="${out}/favicon.png" "${src}"
rsvg-convert --width=180 --height=180 --output="${out}/favicon_lg.png" "${src}"

# favicon.ico holds the 16 x 16 PNG as is (an ICO file may store PNG data;
# every current browser reads it). Layout: a 6-byte header (reserved 0,
# type 1 = icon, 1 image), one 16-byte entry (width 16, height 16, no
# palette, reserved 0, 1 colour plane, 32 bits per pixel, data size, data
# offset 22), then the PNG. All numbers little-endian.
# shellcheck disable=SC2059 # the octal escape for the byte is the format
byte() { printf "\\$(printf '%03o' "$(( $1 & 255 ))")"; }
le32() { byte "$1"; byte "$(( $1 >> 8 ))"; byte "$(( $1 >> 16 ))"; byte "$(( $1 >> 24 ))"; }
size=$(wc -c < "${out}/favicon.png")
{
  printf '\000\000\001\000\001\000'
  printf '\020\020\000\000\001\000\040\000'
  le32 "${size}"
  le32 22
  cat "${out}/favicon.png"
} > "${out}/favicon.ico"
