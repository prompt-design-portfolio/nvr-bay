#!/bin/bash
# Machine probe for the five-way seafloor render. Run from anywhere inside the repository.
set -u
K=$(cd "$(dirname "$0")" && pwd); REPO=$(git -C "$K" rev-parse --show-toplevel)
NAME=${1:-$(hostname | tr -c 'a-zA-Z0-9-\n' _ | cut -c1-24)}
UV=$(command -v uv || true)
if [ -z "$UV" ]; then python3 -m pip install -q --user uv >/dev/null 2>&1 || python3 -m pip install -q uv; UV=$(command -v uv || echo "$HOME/.local/bin/uv"); fi
T0=$(date +%s)
"$UV" venv -q -p /usr/bin/python3.11 "$K/venv" || { echo "venv failed"; exit 1; }
"$UV" pip install -q --python "$K/venv/bin/python" -r "$K/requirements.txt" || { echo "install failed"; exit 1; }
T1=$(date +%s)
nice -n 5 "$K/venv/bin/python" -I "$K/probe_render.py" "$REPO/tools/relief/prototype/render_chunk.py" "$K/chunk-bb.npz" "$K/cfg.json" "$K/result-$NAME.json" $((T1 - T0))
