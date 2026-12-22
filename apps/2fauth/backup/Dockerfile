# Backup image for 2FAuth: pg_dump 18 + age 1.4.0 (encryption, post-quantum
# recipients age1pq1...). Built by the 2fauth-backup workflow on each run and
# by the CI tests; never pushed to a registry. The workflow uploads the file.
# See ../docs/backup-restore.md.

# Stage 1: age 1.4.0 from the official release source (FiloSottile/age,
# release v1.4.0, age-v1.4.0-source.tar.gz), pinned by version and SHA-256,
# as in apps/sso/backup/Dockerfile. The source includes its dependencies
# (vendor/), so nothing else is downloaded. It is built with a patched Go:
# the release binaries use Go 1.27.0, which has a known high vulnerability
# (GO-2026-7038, fixed in 1.27.5).
FROM docker.io/library/golang:1.27.5-alpine3.25@sha256:5f45016684b61f62471a0fb44e9f5db16a4583df2cd2897c8e601123415c124d AS age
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

# Stage 2: the job image.
FROM docker.io/library/postgres:18.7-alpine3.25@sha256:5a7b763f3942d5a6fb42d1d966db8b86de69dfb6ebe7a95670231bc110622a9d

# apk upgrade: Alpine security fixes published after the base image was built.
# ca-certificates: sslrootcert=system checks Neon's certificate against them.
# gosu is only used by the postgres server entrypoint, which this job never
# runs; it is a Go binary with known stdlib vulnerabilities, so remove it.
# hadolint ignore=DL3017,DL3018
RUN apk upgrade --no-cache \
 && apk add --no-cache ca-certificates \
 && rm -f /usr/local/bin/gosu

COPY --from=age --chmod=0555 /out/age /out/age-keygen /usr/local/bin/
COPY --chmod=0555 backup.sh /usr/local/bin/ppi-backup.sh
COPY --chmod=0555 restore.sh /usr/local/bin/ppi-restore.sh

# The postgres image's own entrypoint starts a database server; we only need
# the client tools.
USER postgres
WORKDIR /tmp
ENTRYPOINT ["/usr/local/bin/ppi-backup.sh"]
