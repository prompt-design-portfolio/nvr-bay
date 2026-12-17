#!/usr/bin/env bash
# Builds one group's base map and named places from official data, into
# that group's own files (config/groups/<id>.json, "files"). A group that is
# not public goes under preview/site/, never site/ (src/groups.mjs).
# Maryland is built by tools/charts.sh with no group, exactly as before.
# Needs GDAL (ogr2ogr), tippecanoe and the network (charts, station lists,
# marine zones). Usage: tools/charts-group.sh <work-folder> <group>
#   TILES_ONLY=1  skip the extracts and places, remake the tiles only
#   PLACES_ONLY=1 skip the tiles
set -euo pipefail
W=${1:?work folder}; G=${2:?group id}; HERE=$(cd "$(dirname "$0")/.." && pwd)
[ "$G" = md ] && { echo "Maryland is built by tools/charts.sh <work-folder>, unchanged." >&2; exit 2; }
# The group's chart set, box and output paths, from its own file.
eval "$(node --input-type=module -e "
import { loadGroup, outPaths } from '$HERE/src/groups.mjs';
const { group } = loadGroup('$HERE', '$G'); const o = outPaths('$HERE', group);
console.log('ENC_URL=' + JSON.stringify(group.charts.enc));
console.log('BOX=\"' + group.charts.box.join(' ') + '\"');
console.log('TILES=' + JSON.stringify(o.tiles));
")"
ZIP="$W/enc/$(basename "$ENC_URL")"
mkdir -p "$W/enc" "$W/nd" "$(dirname "$TILES")"
[ -f "$ZIP" ] || curl -sS -m 600 -o "$ZIP" "$ENC_URL"
[ -d "$W/enc/cells" ] || unzip -q -o "$ZIP" -d "$W/enc/cells"
export OGR_S57_OPTIONS="SPLIT_MULTIPOINT=ON,ADD_SOUNDG_DEPTH=ON"
if [ -z "${TILES_ONLY:-}" ]; then
# The Maryland layers, plus dredged channels (DRGARE, water for the
# group's water grid), fish havens (OBSTRN), anchorages (ACHARE), caution
# areas (CTNARE, which hold the James River Reserve Fleet) and tunnels:
# a group's exclusions are matched to these by regulation.
extract() {
  local L=$1 S=$2 f c
  : > "$W/nd/$L$S.ndjson"
  for f in "$W"/enc/cells/ENC_ROOT/US$S*/US$S*.000; do
    c=$(basename "$f" .000)
    # shellcheck disable=SC2086
    ogr2ogr -q -f GeoJSONSeq -spat $BOX /vsistdout/ "$f" "$L" 2>/dev/null \
      | sed "s/\"properties\": *{/\"properties\":{\"cell\":\"$c\",/" >> "$W/nd/$L$S.ndjson" || true
  done
}
for L in DEPARE DRGARE DEPCNT LNDARE BRIDGE RESARE MIPARE SEAARE LNDRGN COALNE SLCONS OBSTRN ACHARE CTNARE TUNNEL; do
  for S in 4 5; do extract "$L" "$S" & done
  wait
done
A=https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json
[ -s "$W/nd/tide-stations.json" ] || curl -sS -m 120 -o "$W/nd/tide-stations.json" "$A?type=tidepredictions"
[ -s "$W/nd/current-stations.json" ] || curl -sS -m 120 -o "$W/nd/current-stations.json" "$A?type=currentpredictions"
# Bar and spit names from USGS GNIS (tools/places/<group>.json, "gnis").
for S in $(node -e "console.log(require('$HERE/tools/places/$G.json').gnis.states.join(' '))"); do
  mkdir -p "$W/nd/gnis"
  if [ ! -f "$W/nd/gnis/DomesticNames_$S.txt" ]; then
    curl -sS -m 300 -o "$W/nd/gnis/$S.zip" "https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/DomesticNames/DomesticNames_${S}_Text.zip"
    unzip -q -o -j "$W/nd/gnis/$S.zip" "*DomesticNames_$S.txt" -d "$W/nd/gnis"
  fi
done
# The group's marine zone shapes (kept in config/zones/), then its places,
# then which zone each place is in.
[ -f "$HERE/config/zones/$G-zones.json" ] || NODE_USE_ENV_PROXY=1 node "$HERE/tools/build-marine-zones.mjs" --group "$G" --zones-only
node "$HERE/tools/build-places.mjs" "$W/nd" --group "$G"
node "$HERE/tools/build-marine-zones.mjs" --group "$G" --cached
fi
if [ -z "${PLACES_ONLY:-}" ]; then
# The base map, as Maryland's: land, depth and the shoreline, coarse and
# fine charts as separate layers, and the group's excluded areas.
T=${TIPPECANOE:-tippecanoe}
"$T" -q -f -o "$TILES" -Z5 -z14 --drop-densest-as-needed --coalesce-densest-as-needed \
  --simplification=6 --detect-shared-borders -y DRVAL1 -y VALDCO -y RESTRN -y OBJNAM \
  -L '{"file":"'"$W"'/nd/LNDARE4.ndjson","layer":"land4"}' \
  -L '{"file":"'"$W"'/nd/DEPARE4.ndjson","layer":"depth4"}' \
  -L '{"file":"'"$W"'/nd/LNDARE5.ndjson","layer":"land5","minzoom":11}' \
  -L '{"file":"'"$W"'/nd/DEPARE5.ndjson","layer":"depth5","minzoom":11}' \
  -L '{"file":"'"$W"'/nd/DEPCNT4.ndjson","layer":"contour","minzoom":10}' \
  -L '{"file":"'"$W"'/nd/COALNE4.ndjson","layer":"coast4"}' \
  -L '{"file":"'"$W"'/nd/COALNE5.ndjson","layer":"coast5","minzoom":11}' \
  -L '{"file":"'"$W"'/nd/SLCONS5.ndjson","layer":"piers","minzoom":12}' \
  -L '{"file":"'"$W"'/nd/restricted.ndjson","layer":"restricted","minzoom":8}'
ls -la "$(dirname "$TILES")"
fi
