#!/bin/sh
# Prints the settings that deploy/env.yaml sets as plain values but the live
# Cloud Run service still reads from Secret Manager, comma-separated (empty
# when there are none).
#
# Usage: moved_secrets.sh deploy/env.yaml < service.json
#   service.json: `gcloud run services describe SERVICE --format=json`
#
# Why: gcloud refuses to turn a secret variable into a plain one in a single
# deploy ("already been set with a different type"). The deploy workflow
# removes these secrets from the live service first, then deploys.
# It prints names only, never values.
set -eu

env_file="$1"
plain="$(sed -n 's/^\([A-Z0-9_][A-Z0-9_]*\):.*/\1/p' "$env_file")"

jq -r --arg plain "$plain" '
  ($plain | split("\n")) as $p
  | [ .spec.template.spec.containers[0].env[]?
      | select(.valueFrom.secretKeyRef != null)
      | .name
      | select(IN($p[])) ]
  | join(",")
'
