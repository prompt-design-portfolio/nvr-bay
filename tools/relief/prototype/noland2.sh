#!/bin/bash
# No-land renders for the even shore shadow in the other views.
cd /tmp/claude-0/s/032171818459/scratchpad/relief
export RELIEF_LAND=none
for job in "lower-potomac 768,5376,0,3584" "tangier 768,5376,1024,3584" "fullbox 0,6144,0,3584"; do
  set -- $job; v=$1; r=$2
  prep=dem/${v}_prep.npz
  t0=$(date +%s)
  venv/bin/python -I scripts/render_region.py $prep cfg.json out/$v-noland $r 2 > logs-noland-$v.log 2>&1
  echo "$(date +%H:%M:%S) $v done $(( $(date +%s) - t0 )) s exit $?"
done
echo ALLDONE
