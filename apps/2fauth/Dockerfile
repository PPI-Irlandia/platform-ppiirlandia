# 2FAuth for PPI Irlandia: the official image (2FAuth itself unchanged), plus
# a thin start wrapper and security updates for the tools around it.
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

FROM docker.io/2fauth/2fauth:9.1.0@sha256:7560d3d5e7a35c2d1b7751b52ee7d10df8e53961cd5f6a1f72e2fdf41eeb57a2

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

USER 1000:1000
ENTRYPOINT ["/usr/local/bin/ppi-start.sh"]
