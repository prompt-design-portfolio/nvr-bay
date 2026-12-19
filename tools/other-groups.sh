#!/bin/bash
# The same update for every other public group (Virginia): its own stations,
# places, rules and report, archived under archive/YYYY/MM/DD/groups/<id>/
# and written to its own files, with Maryland's update id ($RUN_ID). Each
# group runs on its own: a group that fails is reported and the next group
# still goes ahead. A group whose forecast cannot be built keeps its live
# one, as Maryland's does; its check is reported. With no other public
# group this does nothing.
#
# The update job (bay-report.yml) runs this in the background, at the same
# time as Maryland's forecast (owners, 18 Dec 2026), instead of after it:
#   bash tools/other-groups.sh --start DIR   starts it, writes DIR/pid
#   bash tools/other-groups.sh --wait DIR    waits for it, shows its log and
#                                            ends as it ended
# With no option it runs in the foreground, as the job used to.
set -u

# Virginia normally takes 3 to 4 minutes. If it is not done 20 minutes after
# it started, the wait stops it, removes what it had half written (its new
# archive files) and puts back the group's page from its last saved update,
# as the publish job does. So nothing half made is saved or published,
# Maryland's update still saves and publishes within the job's 45-minute
# limit, and the group shows as not updated, as any failed group does.
LIMIT=${OTHER_GROUPS_LIMIT:-1200}

if [ "${1:-}" = "--start" ]; then
  dir=$2; mkdir -p "$dir"; rm -f "$dir/status" "$dir/status.tmp" "$dir/log" "$dir/pid" "$dir/started"
  date +%s > "$dir/started"
  # In its own process group, detached from the step's output, so the step
  # ends at once and the wait can stop all of it. The status is written in
  # one move, so the wait never reads it half written.
  setsid nohup bash -c 'bash "$0"; echo $? > "$1/status.tmp"; mv "$1/status.tmp" "$1/status"' "$0" "$dir" > "$dir/log" 2>&1 < /dev/null &
  echo $! > "$dir/pid"
  echo "The other public groups started in the background."
  exit 0
fi

if [ "${1:-}" = "--wait" ]; then
  dir=$2
  [ -f "$dir/pid" ] || { echo "The other public groups were not started."; exit 1; }
  pid=$(cat "$dir/pid"); started=$(cat "$dir/started")
  while [ ! -f "$dir/status" ]; do
    if ! kill -0 "$pid" 2>/dev/null; then sleep 1; break; fi
    if [ $(( $(date +%s) - started )) -ge "$LIMIT" ]; then
      kill -TERM -- "-$pid" 2>/dev/null; sleep 5; kill -KILL -- "-$pid" 2>/dev/null
      cat "$dir/log" 2>/dev/null
      # Remove only what this run added or changed: untracked files under a
      # group's archive folders, and the groups' page files.
      for g in $(node src/groups.mjs --public); do
        [ "$g" = "md" ] && continue
        git clean -fdq -- "archive/*/*/*/groups/$g" 2>/dev/null
        git checkout -q -- "site/data/latest-$g.json" 2>/dev/null
        git checkout -q -- "site/map/about-$g.json" 2>/dev/null
        # Then the page as the publish job makes it (pages.yml): ratings from
        # the group's last saved update, its live forecast kept as it is.
        timeout 180 env GITHUB_OUTPUT= node src/run.mjs --group "$g" --rebuild-map || echo "Ratings for $g not rebuilt."
        fc=$(node src/groups.mjs --path "$g" forecast) && rm -rf "$fc" && { timeout 900 python3 forecast/keep_live.py "$fc" --group "$g" || echo "No live forecast for $g could be kept."; }
        [ -n "${fc:-}" ] && { timeout 60 node src/buoys.mjs --group "$g" --out "$fc" || echo "The buoys for $g could not be written."; }
      done
      echo "::warning::The other public groups did not finish in $((LIMIT / 60)) minutes; stopped, their half-made files removed and the last saved update put back. They did not update."
      exit 1
    fi
    sleep 5
  done
  cat "$dir/log" 2>/dev/null
  [ -f "$dir/status" ] || { echo "::warning::The other public groups stopped without a result."; exit 1; }
  exit "$(cat "$dir/status")"
fi

failed=""
for g in $(node src/groups.mjs --public); do
  [ "$g" = "md" ] && continue
  echo "::group::Group $g"
  if ! (
    # Maryland's update id, so every group is the same update as Maryland's.
    GITHUB_OUTPUT= node src/run.mjs --group "$g" --run "$RUN_ID" || exit 1
    fc=$(node src/groups.mjs --path "$g" forecast) || exit 1
    if python3 forecast/build.py --group "$g" --out "$fc" --run "$RUN_ID"; then
      python3 forecast/check.py "$fc" --group "$g" || echo "The forecast check for $g found differences (see above)."
    else
      echo "The forecast for $g could not be built; keeping its live one."
      rm -rf "$fc" && python3 forecast/keep_live.py "$fc" --group "$g" || echo "No live forecast for $g could be kept."
    fi
    node src/buoys.mjs --group "$g" --out "$fc" || echo "The buoys for $g could not be written."
  ); then failed="$failed $g"; fi
  echo "::endgroup::"
done
if [ -n "$failed" ]; then echo "::warning::These groups did not update:$failed"; exit 1; fi
exit 0
