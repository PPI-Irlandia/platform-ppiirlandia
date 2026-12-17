# Backup job image for 2FAuth: pg_dump 18 + age (encryption) + curl (upload).
# Runs as a Cloud Run Job (ppi-ie-2fauth-backup), started daily by Cloud
# Scheduler. See ../docs/backup-restore.md.
FROM docker.io/library/postgres:18.7-alpine3.25@sha256:5a7b763f3942d5a6fb42d1d966db8b86de69dfb6ebe7a95670231bc110622a9d

# hadolint ignore=DL3018
RUN apk add --no-cache age curl

COPY --chmod=0555 backup.sh /usr/local/bin/ppi-backup.sh
COPY --chmod=0555 restore.sh /usr/local/bin/ppi-restore.sh

# The postgres image's own entrypoint starts a database server; we only need
# the client tools.
USER postgres
WORKDIR /tmp
ENTRYPOINT ["/usr/local/bin/ppi-backup.sh"]
