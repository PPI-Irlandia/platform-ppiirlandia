# 2FAuth for PPI Irlandia: the official image (2FAuth itself unchanged), plus
# a thin start wrapper, security updates for the tools around it, and the PPI
# logo and favicons in place of 2FAuth's own image files.
#
# Build from the repository root (the logo files come from assets/brand):
#   docker build --build-context brand=assets/brand apps/2fauth
#
# The base image is pinned to an exact version AND digest. Dependabot proposes
# updates as pull requests (see docs/updates.md). The deploy workflow only
# swaps the registry host for the Artifact Registry Docker Hub mirror and
# checks that the digest stays the same.

# Build stage: the process manager (ochinchina supervisord, which starts
# php-fpm and nginx). The copy in the upstream image is built with an old Go
# and old libraries that have known high and critical vulnerabilities. We
# build the official release from a pinned commit with a patched Go; Go checks
# every dependency against go.sum. Same build command as the project's own
# Dockerfile. Update SUPERVISORD_VERSION and SUPERVISORD_COMMIT together.
FROM docker.io/library/golang:1.27.5-alpine3.25@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS supervisord
ARG SUPERVISORD_VERSION=v0.7.7
ARG SUPERVISORD_COMMIT=6fd3c4c35cd977b298cfc739ea941050821c8e10
# hadolint ignore=DL3018
RUN apk add --no-cache git \
 && git clone --quiet --depth 1 --branch "${SUPERVISORD_VERSION}" https://github.com/ochinchina/supervisord.git /src \
 && test "$(git -C /src rev-parse HEAD)" = "${SUPERVISORD_COMMIT}"
WORKDIR /src
RUN CGO_ENABLED=0 go build -trimpath -tags release -ldflags "-s -w" -o /out/supervisord .

# The PPI logo files (one folder for the whole repo: assets/brand), as the
# named build context "brand", which replaces this empty stage:
#   docker build --build-context brand=assets/brand apps/2fauth
# Without the flag the COPY below finds nothing and the build stops; nothing
# is ever pulled for it.
FROM scratch AS brand

# Build stage: the PPI logo and favicons that replace 2FAuth's own files of
# the same names (2FAuth's code, templates and wording stay unchanged). The
# official logo is copied unaltered and checked against its fingerprint
# (assets/brand/README.md); the favicons are rendered from the 8-bit logo by
# scripts/favicons.sh. The Go image above is reused only for its Alpine
# package manager, so no extra base image is pulled.
FROM docker.io/library/golang:1.27.5-alpine3.25@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS favicons
# hadolint ignore=DL3018
RUN apk add --no-cache rsvg-convert
COPY --from=brand ppi-logo-main.svg ppi-8bit-sky-blue.svg /brand/
COPY scripts/favicons.sh /favicons.sh
RUN echo "e1dd0c715436922435a5dbc2583bcdbebb83369dd2236b590c731838debf7fca  /brand/ppi-logo-main.svg" | sha256sum -c - \
 && mkdir /out \
 && cp /brand/ppi-logo-main.svg /out/logo.svg \
 && sh /favicons.sh /brand/ppi-8bit-sky-blue.svg /out

FROM docker.io/2fauth/2fauth:10.0.0@sha256:b32d2096ea02496bd90d152e2f05f57fff8a048a363589823c554a9e07b55795

# Safe defaults baked into the image, so a missing deploy setting fails safe.
# deploy/env.yaml sets the same values explicitly for production.
ENV \
    APP_ENV=production \
    APP_DEBUG=false \
    DB_CONNECTION=pgsql \
    DB_DATABASE="" \
    SESSION_DRIVER=database \
    SESSION_SECURE_COOKIE=true \
    SESSION_ENCRYPT=true \
    CACHE_STORE=database \
    QUEUE_CONNECTION=sync \
    LOG_CHANNEL=stderr \
    LOG_LEVEL=warning \
    AUTHENTICATION_LOG_RETENTION=90 \
    OTP_LOG_RETENTION=90 \
    CONTENT_SECURITY_POLICY=true

# Alpine security fixes published after the upstream image was built
# (busybox, sqlite, nginx, ...). Same Alpine release, patch updates only.
USER root
# Composer is a build tool; the running app never calls it, and the copy in
# the upstream image has known vulnerabilities. Remove it.
# hadolint ignore=DL3017
RUN apk upgrade --no-cache \
 && rm -f /usr/bin/composer

# nginx: no access log, security headers, self-service recovery routes blocked.
COPY --chown=1000:1000 --chmod=0444 config/nginx.conf /etc/nginx/nginx.conf
# php-fpm: fewer workers for 512 MB, worker logs to the container log.
COPY --chmod=0444 config/zz-ppi.conf /etc/php84/php-fpm.d/zz-ppi.conf
COPY --chmod=0444 setup.php /usr/local/share/ppi/setup.php
COPY --chmod=0444 passport-public-key.php /usr/local/share/ppi/passport-public-key.php
COPY --chmod=0444 config/twofauth-config.php /usr/local/share/ppi/twofauth-config.php
COPY --chmod=0555 start.sh /usr/local/bin/ppi-start.sh
COPY --from=supervisord --chmod=0555 /out/supervisord /usr/local/bin/supervisord
# PPI logo (About page) and favicons, in place of 2FAuth's files.
COPY --from=favicons --chmod=0444 /out/logo.svg /out/favicon.ico /out/favicon.png /out/favicon_lg.png /srv/public/

USER 1000:1000
ENTRYPOINT ["/usr/local/bin/ppi-start.sh"]
