"""If this update could not build the forecast, or the page is published
between updates, copy the one already on the live page, so the map keeps
the last good forecast (labelled with its own issue and run times) instead
of losing it or building a newer one than the report. Reads the live page
only. Every file is copied byte for byte, so meta.json keeps the id of the
update it was built for ("run"), and the page can say it is from an earlier
update.

    python3 forecast/keep_live.py site/map/fc                 Maryland, as always
    python3 forecast/keep_live.py <out> --group <id>         a public group's
                                                             (its files.forecast)
"""
import json
import os
import sys
import time

import requests

SITE = 'https://prompt-design-portfolio.github.io/nvr-bay/'
BASE = SITE + 'map/fc/'


def base_for(group_id, root=None):
    """The live page's forecast folder for a group: Maryland's map/fc/, or
    the group's own files.forecast. A group that is not public has none."""
    if group_id in (None, 'md'):
        return BASE
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import groups  # noqa: E402
    root = root or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    g = groups.load_group(root, group_id)['group']
    if g.get('public') is not True:
        raise SystemExit(f'Group {group_id} is not public: it has no live forecast to keep.')
    return SITE + g['files']['forecast'].strip('/') + '/'


def main(out, base=BASE):
    S = requests.Session()
    S.headers['User-Agent'] = 'nvr-bay-forecast (public Chesapeake Bay page)'

    def get(rel):
        # GitHub Pages sometimes answers 503 or drops a connection for one
        # file; try again (4 tries, 2, 4 and 8 s apart) before giving up. A
        # file that is not there (404) fails at once.
        for i in range(4):
            try:
                r = S.get(base + rel, timeout=60)
                if r.status_code < 500 or i == 3:
                    break
            except requests.RequestException:  # a dropped connection, a timeout, a body cut short
                if i == 3:
                    raise
            time.sleep(2 ** (i + 1))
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
    # The water squares' tables, when the live forecast has them.
    if (meta.get('water') or {}).get('ok'):
        for key in json.loads(get('water/index.json')):
            get(f'water/{key}.json')
    try:
        get('measured.json')
    except requests.HTTPError:
        pass
    print(f"kept the live forecast made {meta['made']}, built for update {meta.get('run') or 'unknown (made before updates had ids)'}")


if __name__ == '__main__':
    args = sys.argv[1:]
    gid = None
    if '--group' in args:
        i = args.index('--group')
        gid = args[i + 1]
        del args[i:i + 2]
    main(args[0] if args else 'site/map/fc', base_for(gid))
