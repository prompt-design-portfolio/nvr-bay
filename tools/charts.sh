#!/usr/bin/env bash
# Builds the Hot Map's base map and named places from official data.
# Needs GDAL (ogr2ogr) and tippecanoe. Run by hand or by a weekly job:
# charts change rarely. Usage: tools/charts.sh <work-folder>
# Another group (Virginia): tools/charts.sh <work-folder> --group va, which
# runs tools/charts-group.sh; with no group, Maryland's, exactly as before.
set -euo pipefail
if [ "${2:-}" = "--group" ] && [ "${3:-md}" != md ]; then exec "$(dirname "$0")/charts-group.sh" "$1" "$3"; fi
W=${1:?work folder}; HERE=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$W/enc" "$W/nd"
if [ ! -f "$W/enc/MD_ENCs.zip" ]; then curl -sS -m 300 -o "$W/enc/MD_ENCs.zip" https://charts.noaa.gov/ENCs/MD_ENCs.zip; fi
[ -d "$W/enc/cells" ] || unzip -q -o "$W/enc/MD_ENCs.zip" -d "$W/enc/cells"
export OGR_S57_OPTIONS="SPLIT_MULTIPOINT=ON,ADD_SOUNDG_DEPTH=ON"
if [ -z "${TILES_ONLY:-}" ]; then
for L in DEPARE DEPCNT LNDARE BRIDGE RESARE MIPARE SEAARE LNDRGN COALNE SLCONS; do
  for S in 4 5; do
    : > "$W/nd/$L$S.ndjson"
    for f in "$W"/enc/cells/ENC_ROOT/US$S*/US$S*.000; do
      c=$(basename "$f" .000)
      ogr2ogr -q -f GeoJSONSeq -spat -77.4 37.88 -75.8 39.65 /vsistdout/ "$f" $L 2>/dev/null \
        | sed "s/\"properties\": *{/\"properties\":{\"cell\":\"$c\",/" >> "$W/nd/$L$S.ndjson" || true
    done
  done
done
B=https://mdgeodata.md.gov/imap/rest/services/Biota/MD_Finfish/FeatureServer
for l in 8 10; do curl -sS -m 120 -o "$W/nd/md-$l.geojson" "$B/$l/query?where=1%3D1&outFields=*&outSR=4326&f=geojson"; done
A=https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json
curl -sS -m 120 -o "$W/nd/tide-stations.json" "$A?type=tidepredictions"
curl -sS -m 120 -o "$W/nd/current-stations.json" "$A?type=currentpredictions"
node "$HERE/tools/build-places.mjs" "$W/nd" "$HERE/site/map"
fi
# The base map: land, depth and the shoreline (NOAA's coastline lines, so
# the edges where chart sheets meet are not drawn as shore), with land and
# depth from coarse and fine charts as separate layers so
# the fine chart draws over the coarse one where both exist.
T=${TIPPECANOE:-tippecanoe}
"$T" -q -f -o "$HERE/site/map/bay.pmtiles" -Z5 -z14 --drop-densest-as-needed --coalesce-densest-as-needed \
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
ls -la "$HERE/site/map"
