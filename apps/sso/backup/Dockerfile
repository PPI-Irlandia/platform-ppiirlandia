# Backup image for the SSO database: pg_dump 17 (the major version of Neon's
# server, so a dump also restores into a Neon branch) + age 1.4.0 (post-quantum
# recipients, age1pq1...). Built by the sso-backup workflow on each run and by
# the CI tests; never pushed to a registry. See ../docs/backup-restore.md.

# Stage 1: age 1.4.0 from the official release source (FiloSottile/age,
# release v1.4.0, age-v1.4.0-source.tar.gz), pinned by version and SHA-256
# (the same digest GitHub shows for the release asset). The source includes
# its dependencies (vendor/), so nothing else is downloaded. It is built with
# a patched Go: the release binaries use Go 1.27.0, which has a known high
# vulnerability (GO-2026-7038, fixed in 1.27.5); the scan in sso-ci would
# fail on them (SEC-15).
FROM docker.io/library/golang:1.27.5-alpine3.25@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS age
ARG AGE_VERSION=v1.4.0
ARG AGE_SOURCE_SHA256=402c8a0881b9fa797334e4d3243ea3435885f64ef313c57fcbba962b7625ff3e
ENV CGO_ENABLED=0 GOTOOLCHAIN=local GOFLAGS="-trimpath -mod=vendor"
WORKDIR /src
RUN wget -q -O age.tar.gz "https://github.com/FiloSottile/age/releases/download/${AGE_VERSION}/age-${AGE_VERSION}-source.tar.gz" \
 && echo "${AGE_SOURCE_SHA256}  age.tar.gz" | sha256sum -c - \
 && tar -xzf age.tar.gz \
 && cd age \
 && go build -ldflags "-X main.Version=${AGE_VERSION}" -o /out/ ./cmd/age ./cmd/age-keygen \
 && /out/age --version | grep -qx "${AGE_VERSION}"

# Stage 2: the job image (the same PostgreSQL 17 image as the CI tests).
FROM docker.io/library/postgres:17.12-alpine3.25@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325

# apk upgrade: Alpine security fixes published after the base image was built.
# ca-certificates: sslrootcert=system checks Neon's certificate against them.
# gosu is only used by the postgres server entrypoint, which this job never
# runs; it is a Go binary with known stdlib vulnerabilities, so remove it.
# hadolint ignore=DL3017,DL3018
RUN apk upgrade --no-cache \
 && apk add --no-cache ca-certificates \
 && rm -f /usr/local/bin/gosu

COPY --from=age --chmod=0555 /out/age /out/age-keygen /usr/local/bin/
COPY --chmod=0555 backup.sh /usr/local/bin/ppi-sso-backup.sh
COPY --chmod=0555 restore.sh /usr/local/bin/ppi-sso-restore.sh

# The postgres image's own entrypoint starts a database server; only the
# client tools are needed here.
USER postgres
WORKDIR /tmp
ENTRYPOINT ["/usr/local/bin/ppi-sso-backup.sh"]
