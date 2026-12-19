#!/usr/bin/env bash
# Puts back forecast folders, whole, from the latest successful Bay report
# run's own upload (what that update published), for the publish job and for
# a Bay report update whose forecast is not whole (18 Dec 2026: a forecast
# copied file by file from the live page went out with its tables missing).
#
#   bash tools/forecast-from-report.sh site/map/fc site/map/fc-va
#
# Each folder given that is whole in that upload (forecast/whole.py) replaces
# the one here; a folder that is not is left as it was. Exits 0 only when
# every folder given was put back. Needs GH_TOKEN with actions: read.
set -uo pipefail
REPO="${GITHUB_REPOSITORY:?run it in GitHub Actions}"
rep="${RUNNER_TEMP:-/tmp}/report"
run=""
for r in $(gh api "repos/$REPO/actions/workflows/bay-report.yml/runs?status=success&per_page=40" --jq '.workflow_runs[].id'); do
  [ "$r" = "${GITHUB_RUN_ID:-}" ] && continue
  # One lookup failing does not end the search; the next run is tried.
  n=$(gh api "repos/$REPO/actions/runs/$r/artifacts" --jq '[.artifacts[] | select(.name == "github-pages" and (.expired | not))] | length') || continue
  if [ "$n" != "0" ]; then run="$r"; break; fi
done
if [ -z "$run" ]; then echo "No Bay report upload to take the forecast from."; exit 1; fi
rm -rf "$rep" && mkdir -p "$rep/site"
if ! gh run download "$run" -R "$REPO" -n github-pages -D "$rep" || ! tar -xf "$rep/artifact.tar" -C "$rep/site"; then
  echo "The upload of Bay report run $run could not be read."; exit 1
fi
all=0
for fc in "$@"; do
  if python3 forecast/whole.py "$rep/$fc"; then
    rm -rf "$fc" && mkdir -p "$(dirname "$fc")" && cp -R "$rep/$fc" "$fc" && echo "$fc: put back from Bay report run $run"
  else
    all=1
  fi
done
exit $all
