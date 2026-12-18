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
import shutil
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


# GitHub Pages now and then answers a moment's 5xx or drops a connection. A
# file is asked for again after 2, 4 and 8 seconds before the copy gives up.
TRIES = 4
WAIT = 2


def fetch(S, url):
    for n in range(TRIES):
        try:
            r = S.get(url, timeout=60)
            if r.status_code < 500:
                r.raise_for_status()
                return r.content
            err = requests.HTTPError(f'{r.status_code} for url: {url}', response=r)
        except (requests.ConnectionError, requests.Timeout) as e:
            err = e
        if n < TRIES - 1:
            time.sleep(WAIT * 2 ** n)
    raise err


def main(out, base=BASE, session=None):
    """All or nothing (Corey, 18 Dec 2026: a 503 on one picture once left
    a forecast without its tables on the page): every file is copied into a
    folder beside `out`, which takes `out`'s place only once all are in. If
    any file cannot be had, `out` is left as it was (the job removes it
    first, so the page then says the forecast is not available) and no part
    of a forecast is shown as if whole."""
    S = session or requests.Session()
    S.headers['User-Agent'] = 'nvr-bay-forecast (public Chesapeake Bay page)'
    out = os.path.normpath(out)
    tmp = out + '.keeping'
    shutil.rmtree(tmp, ignore_errors=True)
    try:
        meta = copy_all(S, base, tmp)
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    shutil.rmtree(out, ignore_errors=True)
    os.replace(tmp, out)
    print(f"kept the live forecast made {meta['made']}, built for update {meta.get('run') or 'unknown (made before updates had ids)'}")


def copy_all(S, base, out):
    def get(rel):
        content = fetch(S, base + rel)
        dest = os.path.join(out, rel)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        with open(dest, 'wb') as f:
            f.write(content)
        return content

    meta = json.loads(get('meta.json'))
    for name, lay in meta['layers'].items():
        for k in lay.get('frames') or []:
            get(f'{name}/{int(k):02d}.png')
    index = json.loads(get('tables/index.json'))
    for tile in sorted(set(index.values())):
        get(f'tables/{tile}.json')
    try:
        get('measured.json')
    except requests.HTTPError as e:
        # Not there (an older forecast without one) is fine; the site failing is not.
        if e.response is None or e.response.status_code >= 500:
            raise
    return meta


if __name__ == '__main__':
    args = sys.argv[1:]
    gid = None
    if '--group' in args:
        i = args.index('--group')
        gid = args[i + 1]
        del args[i:i + 2]
    main(args[0] if args else 'site/map/fc', base_for(gid))
