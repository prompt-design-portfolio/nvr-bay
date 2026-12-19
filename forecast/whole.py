"""Is a forecast folder whole? Every frame meta.json names, the table index
and every table it names, and (when meta.json says they were built) the
water squares' index and every file it names must be there. A page is
never published with a forecast that is not (18 Dec 2026: a publish once
went out with its tables missing after one file failed to copy).

    python3 forecast/whole.py site/map/fc [site/map/fc-va ...]
"""
import json
import os
import sys


def missing(folder):
    """The files the forecast in `folder` names but does not have (empty when whole)."""
    try:
        with open(os.path.join(folder, 'meta.json')) as f:
            meta = json.load(f)
    except (OSError, ValueError):
        return ['meta.json']
    gone = [f'{name}/{int(k):02d}.png' for name, lay in (meta.get('layers') or {}).items()
            for k in lay.get('frames') or [] if not os.path.isfile(os.path.join(folder, name, f'{int(k):02d}.png'))]
    try:
        with open(os.path.join(folder, 'tables', 'index.json')) as f:
            index = json.load(f)
    except (OSError, ValueError):
        return gone + ['tables/index.json']
    gone += [f'tables/{t}.json' for t in sorted(set(index.values())) if not os.path.isfile(os.path.join(folder, 'tables', f'{t}.json'))]
    # The water squares' tables (a tap on the water), when meta.json says the
    # build made them: their index and every file it names, as for the
    # tables. A forecast built before they existed has no "water" entry.
    if (meta.get('water') or {}).get('ok'):
        try:
            with open(os.path.join(folder, 'water', 'index.json')) as f:
                keys = json.load(f)
        except (OSError, ValueError):
            return gone + ['water/index.json']
        gone += [f'water/{k}.json' for k in keys if not os.path.isfile(os.path.join(folder, 'water', f'{k}.json'))]
    return gone


if __name__ == '__main__':
    bad = False
    for folder in sys.argv[1:]:
        gone = missing(folder)
        if gone:
            bad = True
            print(f'{folder}: not whole, {len(gone)} missing (first: {", ".join(gone[:5])})')
        else:
            print(f'{folder}: whole')
    sys.exit(1 if bad or not sys.argv[1:] else 0)
