#!/bin/sh
# Waits until other jobs of this workflow run have finished, for the release
# workflow (.github/workflows/release.yml). Every job of a release is approved
# with one click, then each waits here for the jobs that must go first:
#   sso-deploy (the SSO service)  ->  sso-config apply  ->  the other apps
#
# Usage: wait-for-job.sh "<job name>" ["<job name>" ...]
#   A name also matches the jobs of a called workflow ("<name> / deploy").
#   Empty names are ignored; with none, there is nothing to wait for.
# Exit 0: every job succeeded, or was skipped.
# Exit 1: a job failed or was cancelled, does not exist, or took too long.
# Needs GH_TOKEN (the run's own token, permission actions: read),
# GITHUB_REPOSITORY and GITHUB_RUN_ID. Reads job names and states only.
set -eu

limit="${WAIT_LIMIT_SECONDS:-3000}" # the SSO deploy may take 30 min, apply 10
step="${WAIT_STEP_SECONDS:-15}"
missing_limit="${WAIT_MISSING_SECONDS:-120}"

waited=0
for name in "$@"; do
  [ -n "$name" ] || continue
  while :; do
    # filter=latest: after "Re-run failed jobs", the newest try of each job.
    # The worst state of the matching jobs: running, then failed, then done.
    state="$(gh api "repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/jobs?filter=latest&per_page=100" |
      jq -r --arg n "$name" '[.jobs[] | select(.name == $n or (.name | startswith($n + " / ")))]
        | if length == 0 then "missing"
          elif any(.status != "completed") then "running"
          elif any(.conclusion != "success" and .conclusion != "skipped")
            then "completed " + ([.[] | select(.conclusion != "success" and .conclusion != "skipped") | .conclusion // "none"][0])
          else "done" end')"
    case "$state" in
      done)
        echo "\"$name\" finished."
        break
        ;;
      completed*)
        echo "::error::\"$name\" ended as ${state#completed }, so this job does not go on. Fix that first, then re-run this run's failed jobs."
        exit 1
        ;;
      missing)
        if [ "$waited" -ge "$missing_limit" ]; then
          echo "::error::No job named \"$name\" in this run; not going on."
          exit 1
        fi
        ;;
    esac
    if [ "$waited" -ge "$limit" ]; then
      echo "::error::\"$name\" did not finish within ${limit} s; not going on."
      exit 1
    fi
    sleep "$step"
    waited=$((waited + step))
  done
done
echo "Done waiting; going on."
