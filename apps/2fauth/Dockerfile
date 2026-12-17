# 2FAuth for PPI Irlandia: the official image, unchanged, plus a thin start wrapper.
#
# The base image is pinned to an exact version AND digest. Dependabot proposes
# updates as pull requests (see docs/updates.md). The deploy workflow only
# swaps the registry host for the Artifact Registry Docker Hub mirror and
# checks that the digest stays the same.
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
    OTP_LOG_RETENTION=90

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
COPY --chmod=0555 start.sh /usr/local/bin/ppi-start.sh

USER 1000:1000
ENTRYPOINT ["/usr/local/bin/ppi-start.sh"]
