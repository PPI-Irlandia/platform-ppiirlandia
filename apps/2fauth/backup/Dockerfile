# Backup job image for 2FAuth: pg_dump 18 + age (encryption) + curl (upload).
# Runs as a Cloud Run Job (ppi-ie-2fauth-backup), started daily by Cloud
# Scheduler. See ../docs/backup-restore.md.

# Stage 1: build age (same version Alpine ships, 1.4.0) with a patched Go
# toolchain. Alpine's age package is built with an older Go that has known
# vulnerabilities. `go install module@version` checks the source against the
# Go checksum database.
FROM docker.io/library/golang:1.27.5-alpine3.25@sha256:5f45016684b61f62471a0fb44e9f5db16a4583df2cd2897c8e601123415c124d AS age
ENV CGO_ENABLED=0 GOBIN=/out GOFLAGS=-trimpath
RUN go install filippo.io/age/cmd/age@v1.4.0 \
 && go install filippo.io/age/cmd/age-keygen@v1.4.0

# Stage 2: the job image.
FROM docker.io/library/postgres:18.7-alpine3.25@sha256:5a7b763f3942d5a6fb42d1d966db8b86de69dfb6ebe7a95670231bc110622a9d

# apk upgrade: Alpine security fixes published after the base image was built.
# gosu is only used by the postgres server entrypoint, which this job never
# runs; it is a Go binary with known stdlib vulnerabilities, so remove it.
# hadolint ignore=DL3017,DL3018
RUN apk upgrade --no-cache \
 && apk add --no-cache curl \
 && rm -f /usr/local/bin/gosu

COPY --from=age --chmod=0555 /out/age /out/age-keygen /usr/local/bin/
COPY --chmod=0555 backup.sh /usr/local/bin/ppi-backup.sh
COPY --chmod=0555 restore.sh /usr/local/bin/ppi-restore.sh

# The postgres image's own entrypoint starts a database server; we only need
# the client tools.
USER postgres
WORKDIR /tmp
ENTRYPOINT ["/usr/local/bin/ppi-backup.sh"]
