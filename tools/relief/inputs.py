"""The seafloor build's inputs (part P4): pin them, fetch them, check them.

- `lock`: writes tools/relief/inputs.lock.json (tools/relief/README.md C5.1): the
  BlueTopo tile scheme's name and SHA-256; every BlueTopo tile over the charts'
  box, sorted by tile name (the lock order), with its GeoTIFF and attribute
  table (RAT) SHA-256, delivery date, resolution, UTM zone, box and links; the
  SHA-256 of every group's chart file; and the box. It reads the scheme in the
  cache (or --scheme), or asks NOAA for the newest one with --newest: the only
  network read of the scheme, so nothing floats to NOAA's newest data unless
  asked. The tiles and the box are chosen by tools/depth/build-depth.py's own
  helpers (chart_files, chart_box, gpkg_envelope, the bay_tiles rule), which are
  never edited.
- `fetch`: puts every file the lock names in the cache (default
  ~/nvr-depth-cache, shared with tools/depth): a file already there and right is
  kept; one in a --from folder that is right is moved in (a rename on the same
  disk, no copy); else it is downloaded from the lock's link to <file>.part,
  checked, then moved into place. A file whose download does not match the lock,
  or that NOAA no longer serves, has been replaced by NOAA: the build stops with
  "run lock". A file that still cannot be downloaded after 3 tries stops fetch
  at once (the network or the bucket host is down, so the next file would fail
  too); the files already in place are kept, and fetch run again carries on.
  With --offline nothing is downloaded.
- `check`: every GeoTIFF, attribute table and chart SHA-256 in the lock (the
  scheme's is a record for `lock`, which reads the scheme; the build does not)
  and the licence rules (licence.py); prints the tally; writes nothing.

    python -I tools/relief/inputs.py lock [--newest | --scheme FILE.gpkg] [--cache DIR]
    python -I tools/relief/inputs.py fetch [--from DIR ...] [--offline] [--cache DIR]
    python -I tools/relief/inputs.py check [--cache DIR] [--json]

build-relief.py's lock, fetch and check commands call lock(), fetch() and
check() here. `lock` needs the build's Python (numpy and pmtiles, for
build-depth.py's helpers); fetch and check need only the standard library.
Exit codes are tools/relief/README.md C10's.
"""
import argparse
import errno
import http.client
import json
import os
import re
import shutil
import sqlite3
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import contract as C  # noqa: E402
import licence as L  # noqa: E402

RUN = L.RUN
GONE = (403, 404, 410)    # NOAA's bucket answers these for a file it no longer serves
TRIES = 3                 # downloads of one file before it counts as replaced (or the network as down: fetch stops)
TIMEOUT_S = 300
_HEX64 = re.compile(r'^[0-9a-fA-F]{64}$')
_SCHEME_COLUMNS = ('tile', 'geom', 'GeoTIFF_Link', 'RAT_Link', 'Delivered_Date', 'Resolution', 'UTM',
                   'GeoTIFF_SHA256_Checksum', 'RAT_SHA256_Checksum')

load_lock = L.load_lock
validate_lock = L.validate_lock


# --- lock ------------------------------------------------------------------------------

def read_scheme(path: str) -> list:
    """Every feature of a BlueTopo tile scheme (.gpkg), read only, as dicts of the
    columns the lock needs. The file is opened read-only and is never changed."""
    uri = 'file:' + urllib.request.pathname2url(os.path.abspath(path)) + '?mode=ro&immutable=1'
    try:
        con = sqlite3.connect(uri, uri=True)
    except sqlite3.Error as e:
        raise C.BuildStop(C.EXIT_MISSING, f'cannot open the tile scheme {path}: {e}')
    try:
        row = con.execute("select table_name from gpkg_contents where data_type='features'").fetchall()
        if len(row) != 1: raise C.BuildStop(C.EXIT_CHECK, f'the tile scheme {path} has {len(row)} feature tables, not 1')
        table = row[0][0]
        have = {r[1] for r in con.execute(f'pragma table_info("{table}")')}
        lost = [c for c in _SCHEME_COLUMNS if c not in have]
        if lost: raise C.BuildStop(C.EXIT_CHECK, f'the tile scheme {path} has no {", ".join(lost)} column')
        cols = ', '.join(f'"{c}"' for c in _SCHEME_COLUMNS)
        return [dict(zip(_SCHEME_COLUMNS, r)) for r in con.execute(f'select {cols} from "{table}"')]
    except sqlite3.Error as e:
        raise C.BuildStop(C.EXIT_CHECK, f'cannot read the tile scheme {path}: {e}')
    finally:
        con.close()


def make_lock(scheme: str, box, charts: dict, repo: str = C.REPO) -> dict:
    """The lock for a scheme file, a box (west, south, east, north) and the charts
    ({repository path: SHA-256}). The tiles are those build-depth.py's bay_tiles()
    picks: a GeoTIFF link, and a box that overlaps the box."""
    bd = C.load_build_depth(repo)
    box = [float(v) for v in box]
    picked = []
    for r in read_scheme(scheme):
        if not r['GeoTIFF_Link']: continue
        x0, y0, x1, y1 = (float(v) for v in bd.gpkg_envelope(r['geom']))
        if x1 > box[0] and x0 < box[2] and y1 > box[1] and y0 < box[3]: picked.append((r, [x0, y0, x1, y1]))
    names = sorted(r['tile'] or '' for r, _ in picked)
    dup = sorted({n for n in names if names.count(n) > 1})
    if dup: raise C.BuildStop(C.EXIT_CHECK, f'the tile scheme lists tiles more than once ({L._example(dup)}): it cannot be locked')
    tiles = []
    for r, bb in sorted(picked, key=lambda p: p[0]['tile'] or ''):
        why = [c for c in ('tile', 'RAT_Link', 'Delivered_Date', 'Resolution', 'UTM') if not r[c]]
        why += [c for c in ('GeoTIFF_SHA256_Checksum', 'RAT_SHA256_Checksum') if not (r[c] and _HEX64.match(r[c].strip()))]
        if why: raise C.BuildStop(C.EXIT_CHECK, f'the tile scheme has no {", ".join(why)} for tile {r["tile"]!r}: it cannot be locked')
        link = r['GeoTIFF_Link'].strip()
        tiles.append({'tile': r['tile'], 'file': link.rsplit('/', 1)[-1], 'tiff_sha256': r['GeoTIFF_SHA256_Checksum'].strip().lower(),
                      'rat_sha256': r['RAT_SHA256_Checksum'].strip().lower(), 'delivered': str(r['Delivered_Date']),
                      'resolution': str(r['Resolution']), 'utm': str(r['UTM']), 'bbox': bb, 'tiff_url': link, 'rat_url': r['RAT_Link'].strip()})
    if not tiles: raise C.BuildStop(C.EXIT_CHECK, f'the tile scheme {scheme} has no BlueTopo tile over {box}')
    lock = {'format': 1, 'box': box, 'scheme': {'name': os.path.basename(scheme), 'sha256': L.sha256_file(scheme)},
            'charts': dict(sorted(charts.items())), 'tiles': tiles}
    problems = validate_lock(lock)
    if problems: raise C.BuildStop(C.EXIT_CHECK, 'the tile scheme does not make a good lock: ' + '; '.join(problems[:5]))
    return lock


def scheme_in(cache: str):
    """The newest tile scheme (.gpkg) in the cache by name, or None."""
    if not os.path.isdir(cache): return None
    names = sorted(f for f in os.listdir(cache) if f.endswith('.gpkg') and f.startswith('BlueTopo_Tile_Scheme'))
    return os.path.join(cache, names[-1]) if names else None


def chart_hashes(repo: str = C.REPO) -> dict:
    """{repository path: SHA-256} of every group's chart file (build-depth.py chart_files)."""
    bd = C.load_build_depth(repo)
    return {os.path.relpath(p, repo).replace(os.sep, '/'): L.sha256_file(p) for p in bd.chart_files()}


def lock(cache: str, newest: bool = False, scheme: str = None, repo: str = C.REPO, out: str = C.LOCK_PATH,
         log=C.default_log) -> dict:
    """Write inputs.lock.json from a tile scheme: --scheme, NOAA's newest (newest=True,
    downloaded into the cache), or the newest in the cache. The box is the charts' box."""
    bd = C.load_build_depth(repo)
    if newest:
        os.makedirs(cache, exist_ok=True)
        try:
            path = bd.newest_scheme(cache)
        except SystemExit as e:
            raise C.BuildStop(C.EXIT_MISSING, f'NOAA\'s newest tile scheme: {e}')
        except (OSError, urllib.error.URLError, http.client.HTTPException) as e:
            raise C.BuildStop(C.EXIT_MISSING, f'could not ask NOAA for its newest tile scheme ({e}): check the network and run lock again')
    else:
        path = scheme or scheme_in(cache)
        if not path or not os.path.isfile(path):
            raise C.BuildStop(C.EXIT_MISSING, f'no BlueTopo tile scheme (.gpkg) in {cache}: give --scheme FILE, '
                                              f'or run `{RUN} lock --newest` to take NOAA\'s newest')
    charts = bd.chart_files()
    if not charts: raise C.BuildStop(C.EXIT_MISSING, 'no group chart files (config/groups/*.json files.tiles) in the repository')
    lk = make_lock(path, bd.chart_box(charts), chart_hashes(repo), repo)
    old = None
    if os.path.exists(out):
        try:
            with open(out, encoding='utf-8') as f: old = json.load(f)
        except (OSError, ValueError):
            old = None
    C.write_json(out, lk)
    log(f'lock: {len(lk["tiles"])} BlueTopo tiles from {lk["scheme"]["name"]}, {len(lk["charts"])} charts, box {lk["box"]}')
    was_scheme = old.get('scheme') if isinstance(old, dict) else None
    if isinstance(was_scheme, dict) and was_scheme.get('name') == lk['scheme']['name'] and was_scheme.get('sha256') != lk['scheme']['sha256']:
        log(f'lock: {lk["scheme"]["name"]} is not the file the old lock was made from (same name, another SHA-256); '
            f'the lock now pins this one')
    if isinstance(old, dict) and isinstance(old.get('tiles'), list):
        was = {t.get('tile'): t for t in old['tiles'] if isinstance(t, dict)}
        now = {t['tile']: t for t in lk['tiles']}
        changed = sorted(k for k in now if k in was and (was[k].get('tiff_sha256'), was[k].get('rat_sha256')) != (now[k]['tiff_sha256'], now[k]['rat_sha256']))
        added, gone = sorted(set(now) - set(was)), sorted(set(was) - set(now))
        log(f'lock: against the old lock, {len(changed)} tiles re-delivered, {len(added)} new, {len(gone)} gone'
            + (f' ({L._example(changed + added + gone)})' if changed or added or gone else ''))
    return lk


# --- fetch -----------------------------------------------------------------------------

class Gone(Exception):
    """NOAA no longer serves the file at this link."""


def urllib_download(url: str, part: str):
    """Download url into the file part (default downloader). HTTP 403, 404 or 410 raise Gone."""
    try:
        with urllib.request.urlopen(url, timeout=TIMEOUT_S) as r, open(part, 'wb') as f:
            for chunk in iter(lambda: r.read(1 << 20), b''): f.write(chunk)
            f.flush(); os.fsync(f.fileno())
    except urllib.error.HTTPError as e:
        if e.code in GONE: raise Gone(f'HTTP {e.code}')
        raise


def _files(lk):
    """(name in the cache, SHA-256, link) of every file the lock names, in lock order."""
    for t in lk['tiles']:
        yield t['file'], t['tiff_sha256'], t['tiff_url']
        yield t['file'] + '.aux.xml', t['rat_sha256'], t['rat_url']


def _same(a, b):
    try:
        return os.path.samefile(a, b)
    except OSError:
        return False


def _move(src: str, dst: str, sha: str):
    """Move src to dst: a rename on the same disk; across disks a checked copy, then src removed."""
    try:
        os.replace(src, dst)
        return
    except OSError as e:
        if e.errno != errno.EXDEV: raise
    part = dst + '.part'
    shutil.copyfile(src, part)
    with open(part, 'rb') as f: os.fsync(f.fileno())
    if L.sha256_file(part) != sha:
        os.remove(part)
        raise C.BuildStop(C.EXIT_CHECK, f'{src} changed while it was copied into the cache: run fetch again')
    os.replace(part, dst)
    os.remove(src)


def _n(n, word): return f'{n} {word}' + ('' if n == 1 else 's')


def _free_gb(path):
    return shutil.disk_usage(path).free / 1e9


def fetch(lk: dict, cache: str, sources=(), offline: bool = False, download=None, tries: int = TRIES,
          min_free_gb: float = None, sleep=None, log=C.default_log) -> dict:
    """Make the cache hold every file the lock names, each matching its SHA-256.
    Returns counts {'kept', 'moved', 'downloaded'}. Stops (BuildStop) when a file
    NOAA has replaced (exit 1, "run lock"), a file is missing with offline (exit 3),
    or the disk is short of min_free_gb (exit 74). The first file that still
    cannot be downloaded after `tries` tries stops it at once (exit 3): with the
    network or the bucket host down every file would fail, and trying each of the
    lock's files in turn would take hours before the one line that says so."""
    problems = validate_lock(lk)
    if problems: raise C.BuildStop(C.EXIT_USAGE, 'inputs.lock.json is not right: ' + '; '.join(problems[:5]) + f'. Run `{RUN} lock`')
    download, sleep = download or urllib_download, sleep or time.sleep
    os.makedirs(cache, exist_ok=True)
    counts = {'kept': 0, 'moved': 0, 'downloaded': 0}
    missing, wrong, replaced = [], [], []
    files = list(_files(lk))
    for name, _, _ in files:                      # a .part left by a stopped fetch
        if os.path.exists(os.path.join(cache, name + '.part')): os.remove(os.path.join(cache, name + '.part'))
    lock_scheme = lk['scheme']                    # first, so a stop below still leaves it moved in
    if not os.path.isfile(os.path.join(cache, lock_scheme['name'])):  # the scheme is only kept for `lock`
        for d in sources:
            p = os.path.join(d, lock_scheme['name'])
            if os.path.isfile(p) and L.sha256_file(p) == lock_scheme['sha256']:
                _move(p, os.path.join(cache, lock_scheme['name']), lock_scheme['sha256']); break
    for i, (name, sha, url) in enumerate(files):
        dst = os.path.join(cache, name)
        if os.path.isfile(dst) and L.sha256_file(dst) == sha:
            counts['kept'] += 1; continue
        src = next((os.path.join(d, name) for d in sources
                    if os.path.isfile(os.path.join(d, name)) and not _same(os.path.join(d, name), dst)
                    and L.sha256_file(os.path.join(d, name)) == sha), None)
        if src:
            _move(src, dst, sha); counts['moved'] += 1; continue
        if offline:
            (wrong if os.path.exists(dst) else missing).append(name); continue
        if min_free_gb is not None and _free_gb(cache) < min_free_gb:
            raise C.BuildStop(C.EXIT_GUARD, f'only {_free_gb(cache):.1f} GB free on the disk of {cache} '
                                            f'(the build keeps {min_free_gb} GB free): make room, then run `{RUN} fetch` again')
        part = dst + '.part'
        outcome, err = None, None
        for k in range(tries):
            try:
                download(url, part)
            except Gone:
                outcome = 'gone'; break
            except (OSError, urllib.error.URLError, http.client.HTTPException) as e:   # a network hiccup: try again, then give up
                outcome, err = 'failed', e
                if os.path.exists(part): os.remove(part)
                if k < tries - 1: sleep(3 * (k + 1))
                continue
            if L.sha256_file(part) == sha:
                os.replace(part, dst); outcome = 'ok'; break
            os.remove(part); outcome = 'different'
        if os.path.exists(part): os.remove(part)
        if outcome == 'ok':
            counts['downloaded'] += 1
            log(f'fetch {i + 1}/{len(files)}: {name}')
        elif outcome == 'failed':   # the network or the host is down: every next file would wait out its tries too
            n = counts['downloaded']
            before = f'the {_n(n, "file")} downloaded before it {"is" if n == 1 else "are"} kept' if n else 'nothing was downloaded before it'
            also = (f'; NOAA has also replaced {_n(len(replaced), "file")} since the lock was made ({L._example(replaced)}), '
                    f'so once the network is back run `{RUN} lock --newest` and check what changed' if replaced else '')
            raise C.BuildStop(C.EXIT_MISSING, f'{name} could not be downloaded after {tries} tries ({err}), and {before}. '
                                              f'Check the network (is the NOAA bucket host allowed?), then run `{RUN} fetch` again{also}')
        else:
            replaced.append(f'{name} ({"no longer served" if outcome == "gone" else "different from the lock"})')
    if replaced:
        raise C.BuildStop(C.EXIT_CHECK, f'{len(replaced)} BlueTopo files have been replaced by NOAA since the lock was made: '
                                        f'{L._example(replaced)}. Run `{RUN} lock --newest`, check what changed, then fetch again')
    if wrong:
        raise C.BuildStop(C.EXIT_CHECK, f'{len(wrong)} files in {cache} do not match the lock: {L._example(wrong)}. '
                                        f'Run `{RUN} fetch` without --offline to download them again')
    if missing:
        raise C.BuildStop(C.EXIT_MISSING, f'{len(missing)} files are not in {cache}: {L._example(missing)}. '
                                          f'Run `{RUN} fetch` without --offline to download them')
    log(f'fetch: {len(files)} files in {cache}: {counts["kept"]} kept, {counts["moved"]} moved in, {counts["downloaded"]} downloaded')
    return counts


# --- check -----------------------------------------------------------------------------

def check(lk: dict, cache: str, blank_licence: str, repo: str = C.REPO) -> dict:
    """Every GeoTIFF, attribute table and chart SHA-256 in the lock, then the licence
    rules (licence.check). Writes nothing."""
    return L.check(lk, cache, blank_licence, repo)


# --- Command line ------------------------------------------------------------------------

def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog='inputs.py', description='Pin, fetch and check the seafloor build\'s inputs.')
    ap.add_argument('--cache', default=C.DEFAULT_CACHE, help='the BlueTopo cache (default ~/nvr-depth-cache)')
    ap.add_argument('--lock', default=C.LOCK_PATH, help='the lock file (default tools/relief/inputs.lock.json)')
    ap.add_argument('--config', help='settings file (default tools/relief/config.json)')
    ap.add_argument('--repo', default=C.REPO, help='the repository whose charts are locked and checked (default: this one)')
    sub = ap.add_subparsers(dest='cmd', required=True)
    p = sub.add_parser('lock', help='write the lock from a tile scheme')
    g = p.add_mutually_exclusive_group()
    g.add_argument('--newest', action='store_true', help='ask NOAA for its newest tile scheme (network)')
    g.add_argument('--scheme', help='a tile scheme file (default: the newest .gpkg in the cache)')
    p = sub.add_parser('fetch', help='put every locked file in the cache, checked')
    p.add_argument('--from', dest='sources', action='append', default=[], help='a folder on the same disk to move files from (repeatable)')
    p.add_argument('--offline', action='store_true', help='download nothing')
    p = sub.add_parser('check', help='check every GeoTIFF, attribute table and chart SHA-256 and the licences; write nothing')
    p.add_argument('--json', action='store_true')
    try:
        a = ap.parse_args(argv)
    except SystemExit as e:
        return C.EXIT_USAGE if e.code else C.EXIT_OK
    cache = os.path.expanduser(a.cache)
    try:
        if a.cmd == 'lock':
            lock(cache, newest=a.newest, scheme=a.scheme, repo=a.repo, out=a.lock)
            return C.EXIT_OK
        cfg = C.load_config(a.config)
        lk = load_lock(a.lock)
        if a.cmd == 'fetch':
            fetch(lk, cache, [os.path.expanduser(d) for d in a.sources], offline=a.offline, min_free_gb=cfg['guards']['min_free_gb'])
            return C.EXIT_OK
        res = check(lk, cache, cfg['blank_licence'], a.repo)
    except C.BuildStop as e:
        print(f'Stopped: {e.message}', file=sys.stderr)
        return e.code
    if a.json:
        print(json.dumps({'ok': True, 'tiles': res['tiles'], 'charts': res['charts'], 'blank_licence': res['blank_licence'],
                          'contributors': len(res['contributors']), 'licences': res['licences']}, ensure_ascii=False, sort_keys=True))
    else:
        print(f'{res["tiles"]} BlueTopo tiles: every GeoTIFF and attribute table matches its SHA-256 in the lock; '
              f'{res["charts"]} charts match.')
        print(L.format_tally(res['licences'], res['blank_licence']))
        print(f'The licence check passes. {len(res["contributors"])} contributors, each the same in every tile.')
    return C.EXIT_OK


if __name__ == '__main__':
    sys.exit(main())
