"""If this run could not build the forecast, copy the one already on the
live page, so the map keeps the last good forecast (labelled with its own
issue and run times) instead of losing it. Reads the live page only."""
import json
import os
import sys

import requests

BASE = 'https://prompt-design-portfolio.github.io/nvr-bay/map/fc/'


def main(out):
    S = requests.Session()
    S.headers['User-Agent'] = 'nvr-bay-forecast (public Chesapeake Bay page)'

    def get(rel):
        r = S.get(BASE + rel, timeout=60)
        r.raise_for_status()
        dest = os.path.join(out, rel)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        with open(dest, 'wb') as f:
            f.write(r.content)
        return r.content

    meta = json.loads(get('meta.json'))
    for name, lay in meta['layers'].items():
        for k in lay.get('frames') or []:
            get(f'{name}/{int(k):02d}.png')
    index = json.loads(get('tables/index.json'))
    for tile in sorted(set(index.values())):
        get(f'tables/{tile}.json')
    try:
        get('measured.json')
    except requests.HTTPError:
        pass
    print(f"kept the live forecast made {meta['made']}")


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else 'site/map/fc')
