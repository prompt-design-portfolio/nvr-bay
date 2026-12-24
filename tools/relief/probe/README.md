# Machine probe for the five-way seafloor render (temporary, render branches only)

Before the whole-Bay render is shared across five cloud sessions, this checks that a
session's machine renders one real block (Bay Bridge, 4 m, no land step, 32 samples,
seed 1) to the same light values as the first build machine. If it does, the shares
join with no seam from the machines; if not, the numbers say how far apart they are.

Run `tools/relief/probe/probe.sh render-1` from the repository. It makes a Python 3.11
venv with Blender (bpy 5.0.1) from `requirements.txt`, renders the block twice with
`tools/relief/prototype/render_chunk.py`, and writes `result-render-1.json`:
the CPU, the setup and render times, checksums, and the difference from
`ref-light.npy` (rendered on the first build machine, `result-reference.json`).

Not used by the map. This folder is not merged into main.
