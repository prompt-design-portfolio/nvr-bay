"""The seafloor build's licence stop and input check (part P4). Standard library only.

It runs before any raster work and stops the build (exit 1) on:
- a file that does not match the SHA-256 in inputs.lock.json (every GeoTIFF, its
  attribute table (RAT, the .aux.xml) and the charts the lock names);
- any BlueTopo licence other than CC0 1.0 or CC BY 4.0;
- CC BY (or any licence but CC0) with no provider named, as it asks for credit;
- a blank licence, unless blank_licence is 'ocs_only' and the provider is NOAA's
  Office of Coast Survey (all data Coast Survey acquires is public domain:
  https://nauticalcharts.noaa.gov/data/data-licensing.html);
- a contributor id whose row differs between two tiles' RATs (its survey,
  provider, licence or any other field), or a RAT that is not as GDAL writes it.
A file missing from the cache stops it with exit 3.

The licence rules and the tally are exactly tools/depth/build-depth.py's
`licences()` (ALLOWED and OWN_SURVEYS are its text, which a test checks), so the
seafloor credits the same providers the depth tiles do. Only the RAT is trusted
for licences: the GeoTIFF's TIFFTAG_COPYRIGHT says CC0 even on CC BY tiles and is
never read.

The build calls `gate(ctx)` (the `licence` step, tools/relief/README.md C6). From
a shell, with no packages (the Node tests use this):

    python3 -I tools/relief/licence.py check --lock tools/relief/inputs.lock.json --cache ~/nvr-depth-cache
    python3 -I tools/relief/licence.py tally [--blank-licence never] A.aux.xml B.aux.xml ...

`check` verifies every GeoTIFF, attribute table and chart SHA-256 in the lock
(not the scheme's: the build never reads the scheme, and `inputs.py lock`
hashes whatever scheme it reads) and applies the rules; `tally` applies the
rules to the RATs given, with no lock. Both write nothing. Add --json for a result
object on stdout. Exit 0 passes, 1 a check stopped it, 2 a bad option or lock,
3 a file is missing.
"""
import argparse
import hashlib
import json
import os
import re
import sys
import xml.etree.ElementTree as ET

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import contract as C  # noqa: E402

# The same text as tools/depth/build-depth.py (tests/relief-licence.test.mjs checks it).
ALLOWED = {'cc0-1.0', 'cc-by-4.0'}
# The whole provider name, not a part of it: 'Acme (not NOAA/NOS/OCS)' is not Coast Survey.
OWN_SURVEYS = re.compile(r'(DOC/)?NOAA/NOS/OCS( -- Office of Coast Survey)?|(NOAA )?Office of Coast Survey')

NONE_GIVEN = 'none given'
CONTRIBUTOR_BAND = '3'          # BlueTopo's band 3 holds the contributor id the RAT describes
NOT_KEPT = ('value', 'count')   # left out of contributors.json: the id is the key, the count is per tile
NEEDED_FIELDS = ('value', 'count', 'license_name', 'source_institution', 'source_survey_id')
BLANK_LICENCE = ('ocs_only', 'never')
_ID = re.compile(r'^[0-9]+$')
_HEX64 = re.compile(r'^[0-9a-f]{64}$')
_TIFF = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_.-]*\.tiff?$')
_TILE = re.compile(r'^[A-Za-z0-9]+$')
LOCK_KEYS = {'format', 'box', 'scheme', 'charts', 'tiles'}
TILE_KEYS = {'tile', 'file', 'tiff_sha256', 'rat_sha256', 'delivered', 'resolution', 'utm', 'bbox', 'tiff_url', 'rat_url'}
RUN = 'build-relief.py'


def stop(code, message):
    return C.BuildStop(code, message)


# --- The lock --------------------------------------------------------------------

def _num(v): return isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and abs(v) != float('inf')


def validate_lock(lock) -> list:
    """Every way inputs.lock.json breaks its format (tools/relief/README.md C5.1); empty when good."""
    if not isinstance(lock, dict): return ['the lock must be an object']
    out = [f'{k} is not a lock key' for k in sorted(set(lock) - LOCK_KEYS)]
    out += [f'{k} is missing' for k in sorted(LOCK_KEYS - set(lock))]
    if out: return out
    if lock['format'] != 1 or isinstance(lock['format'], bool): out.append('format must be 1')
    b = lock['box']
    if not (isinstance(b, list) and len(b) == 4 and all(_num(v) for v in b) and b[0] < b[2] and b[1] < b[3]):
        out.append('box must be [west, south, east, north]')
    s = lock['scheme']
    if not (isinstance(s, dict) and set(s) == {'name', 'sha256'} and isinstance(s['name'], str)
            and re.match(r'^[A-Za-z0-9_.-]+\.gpkg$', s['name']) and isinstance(s['sha256'], str) and _HEX64.match(s['sha256'])):
        out.append('scheme must be {"name": "<file>.gpkg", "sha256": "<64 hex>"}')
    ch = lock['charts']
    if not isinstance(ch, dict): out.append('charts must map a chart file to its SHA-256')
    else:
        for k, v in sorted(ch.items()):
            if not (isinstance(k, str) and k and not k.startswith('/') and '..' not in k.split('/') and '\\' not in k):
                out.append(f'charts: {k!r} must be a path inside the repository')
            if not (isinstance(v, str) and _HEX64.match(v)): out.append(f'charts: {k} must have a 64-hex SHA-256')
    tiles = lock['tiles']
    if not isinstance(tiles, list) or not tiles: return out + ['tiles must list the BlueTopo tiles']
    names = []
    for i, t in enumerate(tiles):
        w = f'tiles[{i}]'
        if not isinstance(t, dict) or set(t) != TILE_KEYS:
            out.append(f'{w} must have exactly {", ".join(sorted(TILE_KEYS))}'); continue
        if not (isinstance(t['tile'], str) and _TILE.match(t['tile'])): out.append(f'{w}.tile must be letters and digits'); continue
        names.append(t['tile'])
        if not (isinstance(t['file'], str) and _TIFF.match(t['file'])): out.append(f'{w}.file must be a GeoTIFF file name')
        for k in ('tiff_sha256', 'rat_sha256'):
            if not (isinstance(t[k], str) and _HEX64.match(t[k])): out.append(f'{w}.{k} must be 64 lower-case hex')
        for k in ('delivered', 'resolution', 'utm'):
            if not isinstance(t[k], str): out.append(f'{w}.{k} must be text')
        bb = t['bbox']
        if not (isinstance(bb, list) and len(bb) == 4 and all(_num(v) for v in bb)): out.append(f'{w}.bbox must be [west, south, east, north]')
        if not (isinstance(t['tiff_url'], str) and t['tiff_url'].startswith('https://') and isinstance(t['file'], str)
                and t['tiff_url'].endswith('/' + t['file'])):
            out.append(f'{w}.tiff_url must be an https address ending in its file name')
        if not (isinstance(t['rat_url'], str) and t['rat_url'] == f'{t["tiff_url"]}.aux.xml'):
            out.append(f'{w}.rat_url must be the tiff_url with .aux.xml added')
    if names != sorted(names): out.append('tiles must be sorted by tile (the lock order)')
    if len(set(names)) != len(names): out.append('each tile must be listed once')
    files = [t.get('file') for t in tiles if isinstance(t, dict)]
    if len(set(files)) != len(files): out.append('each file must be listed once')
    return out


def load_lock(path: str = None) -> dict:
    """inputs.lock.json, checked. Missing: exit 3; not in its format: exit 2."""
    path = path or C.LOCK_PATH
    if not os.path.exists(path): raise stop(C.EXIT_MISSING, f'no {path}: run `{RUN} lock` first')
    try:
        with open(path, encoding='utf-8') as f: lock = json.load(f)
    except (OSError, ValueError) as e:
        raise stop(C.EXIT_USAGE, f'cannot read {path}: {e}; run `{RUN} lock` to write it again')
    problems = validate_lock(lock)
    if problems: raise stop(C.EXIT_USAGE, f'{path} is not right: ' + '; '.join(problems[:5]) + f'. Run `{RUN} lock` to write it again')
    return lock


def tiff_path(cache, t): return os.path.join(cache, t['file'])
def rat_path(cache, t): return tiff_path(cache, t) + '.aux.xml'


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''): h.update(chunk)
    return h.hexdigest()


def _example(xs, n=3): return ', '.join(xs[:n]) + (f' and {len(xs) - n} more' if len(xs) > n else '')


def verify_files(lock: dict, cache: str, repo: str = C.REPO) -> dict:
    """Checks every file the lock names against its SHA-256: each GeoTIFF and RAT
    in the cache, and each chart in the repository. Returns {tile: RAT bytes}
    (the bytes that were checked, so the RATs are parsed from exactly them).
    A mismatch stops with exit 1, a missing file with exit 3."""
    missing, wrong, charts_wrong, rats = [], [], [], {}
    for t in lock['tiles']:
        tif, rat = tiff_path(cache, t), rat_path(cache, t)
        for p in (tif, rat):
            if not os.path.isfile(p): missing.append(os.path.basename(p))
        if os.path.isfile(tif) and sha256_file(tif) != t['tiff_sha256']: wrong.append(t['file'])
        if os.path.isfile(rat):
            with open(rat, 'rb') as f: data = f.read()
            if hashlib.sha256(data).hexdigest() != t['rat_sha256']: wrong.append(os.path.basename(rat))
            else: rats[t['tile']] = data
    for rel, sha in sorted(lock['charts'].items()):
        p = os.path.join(repo, *rel.split('/'))
        if not os.path.isfile(p): missing.append(rel)
        elif sha256_file(p) != sha: charts_wrong.append(rel)
    if charts_wrong:
        raise stop(C.EXIT_CHECK, f'the charts changed since inputs.lock.json was made ({_example(charts_wrong)}): '
                                 f'run `{RUN} lock` to lock the charts as they are now, then build again')
    if wrong:
        more = f' ({len(missing)} more are missing)' if missing else ''
        raise stop(C.EXIT_CHECK, f'{len(wrong)} BlueTopo files in {cache} do not match the SHA-256 in inputs.lock.json: '
                                 f'{_example(wrong)}{more}. Run `{RUN} fetch` to download them again; '
                                 f'if NOAA has replaced them, run `{RUN} lock --newest` first')
    if missing:
        raise stop(C.EXIT_MISSING, f'{len(missing)} input files are not there: {_example(missing)}. '
                                   f'Run `{RUN} fetch` (BlueTopo cache: {cache})')
    return rats


# --- The attribute tables (RATs) -------------------------------------------------------

def read_rat(data: bytes, name: str) -> list:
    """The rows of a BlueTopo RAT (.aux.xml bytes), each a dict of field name to its
    text (None for an empty cell), in the file's order. A RAT that is not one table
    on band 3 with the fields the licence needs, one cell per field, stops the build."""
    bad = lambda why: stop(C.EXIT_CHECK, f'the attribute table {name} is not as BlueTopo writes it: {why}. '
                                         f'Run `{RUN} fetch` to download it again')
    try:
        root = ET.fromstring(data)
    except ET.ParseError as e:
        raise bad(f'not XML ({e})')
    rats = root.findall('.//GDALRasterAttributeTable')
    if len(rats) != 1: raise bad(f'{len(rats)} attribute tables, not 1')
    bands = [b.get('band') for b in root.iter('PAMRasterBand') if any(r is rats[0] for r in b.findall('GDALRasterAttributeTable'))]
    if bands != [CONTRIBUTOR_BAND]: raise bad(f'the table is not on band {CONTRIBUTOR_BAND} (the contributor band)')
    names = []
    for fd in rats[0].findall('FieldDefn'):
        n = fd.find('Name')
        names.append(n.text if n is not None else None)
    if None in names or len(set(names)) != len(names): raise bad('a field with no name, or a name used twice')
    lost = [f for f in NEEDED_FIELDS if f not in names]
    if lost: raise bad(f'no {", ".join(lost)} field')
    rows = []
    for i, row in enumerate(rats[0].findall('Row')):
        cells = [c.text for c in row.findall('F')]
        if len(cells) != len(names): raise bad(f'row {i} has {len(cells)} values for {len(names)} fields')
        rows.append(dict(zip(names, cells)))
    return rows


def _count(d, name):
    try:
        return int(float(d.get('count') or 0))
    except ValueError:
        raise stop(C.EXIT_CHECK, f'the attribute table {name}: count {d.get("count")!r} of contributor {d.get("value")!r} is not a number')


def licences(tables, blank_licence: str = 'ocs_only'):
    """(tally, bad) over [(name, rows)] in lock order. The tally is exactly
    tools/depth/build-depth.py licences(tifs)[0]['licences']; bad lists what the
    rules refuse (empty: the build may go on). blank_licence 'never' also refuses
    Coast Survey's own blank-licence surveys."""
    if blank_licence not in BLANK_LICENCE: raise stop(C.EXIT_USAGE, f'blank_licence must be one of {", ".join(BLANK_LICENCE)}')
    tally, who = {}, {}
    for name, rows in tables:
        for d in rows:
            lic = (d.get('license_name') or '').strip().lower() or NONE_GIVEN
            n = _count(d, name)
            tally[lic] = tally.get(lic, 0) + n
            if lic != 'cc0-1.0':
                who.setdefault(lic, {}).setdefault((d.get('source_institution') or '').strip(), set()).add((d.get('source_survey_id') or '').strip())
    total = sum(tally.values()) or 1
    out = [{'licence': k, 'share_of_cells': round(v / total, 6),
            'providers': sorted([{'provider': p, 'surveys': sorted(s)} for p, s in who.get(k, {}).items()], key=lambda x: x['provider'])}
           for k, v in sorted(tally.items(), key=lambda kv: -kv[1])]
    bad = [k for k in tally if k not in ALLOWED and k != NONE_GIVEN]
    # A licence that asks for credit needs a name to credit.
    bad += [f'{k} (a survey with no provider named)' for k in who if k != NONE_GIVEN and '' in who[k]]
    # A survey with no licence named: only Coast Survey's own, and only under ocs_only.
    if blank_licence == 'never':
        bad += [f'{NONE_GIVEN} ({p}; blank_licence is never)' for p in who.get(NONE_GIVEN, {})]
    else:
        bad += [f'{NONE_GIVEN} ({p})' for p in who.get(NONE_GIVEN, {}) if not OWN_SURVEYS.fullmatch(p)]
    return out, bad


def contributors(tables) -> dict:
    """{id: {field: text}} over every RAT row, every field but value and count ('' for
    an empty cell). An id whose row differs between two tables stops the build."""
    out, seen = {}, {}
    for name, rows in tables:
        for d in rows:
            raw = (d.get('value') or '').strip()
            if not _ID.match(raw):
                raise stop(C.EXIT_CHECK, f'the attribute table {name} has a contributor id {d.get("value")!r} that is not a whole number')
            key = str(int(raw))
            rec = {k: ('' if v is None else v) for k, v in d.items() if k not in NOT_KEPT}
            if key in out and out[key] != rec:
                diff = sorted(k for k in set(rec) | set(out[key]) if rec.get(k) != out[key].get(k))
                k0 = diff[0]
                raise stop(C.EXIT_CHECK, f'contributor {key} is not the same in {seen[key]} and {name}: '
                                         f'{", ".join(diff)} {"differs" if len(diff) == 1 else "differ"} ({k0} is {out[key].get(k0)!r} in one, {rec.get(k0)!r} in the other). '
                                         f'NOAA\'s tables disagree, so its survey and licence are not certain: tell the owners, '
                                         f'and build again only after `{RUN} lock --newest` brings tables that agree')
            if key not in out: out[key], seen[key] = rec, name
    return out


def assess(tables, blank_licence: str) -> dict:
    """The rules over [(name, rows)]: contributor ids first, then the licences.
    Returns {'licences', 'contributors'}; anything refused stops with exit 1."""
    table = contributors(tables)
    tally, bad = licences(tables, blank_licence)
    if bad:
        raise stop(C.EXIT_CHECK, f'BlueTopo cells under a licence this build does not allow: {bad}. Allowed: CC0 1.0, and '
                                 f'CC BY 4.0 with a provider named; a survey with no licence only from NOAA\'s Office of '
                                 f'Coast Survey, and only while blank_licence is ocs_only (it is {blank_licence}). '
                                 f'Tell the owners, and do not build until they have checked the licence allows a public commercial site')
    return {'licences': tally, 'contributors': table}


# --- The check and the build step -----------------------------------------------------------

def check(lock: dict, cache: str, blank_licence: str, repo: str = C.REPO) -> dict:
    """Every GeoTIFF, attribute table and chart SHA-256 in the lock (the scheme's
    is a record for `lock`, not checked here), then the rules over every tile's RAT
    in lock order. Writes nothing. Returns what the gate would record."""
    problems = validate_lock(lock)
    if problems: raise stop(C.EXIT_USAGE, 'inputs.lock.json is not right: ' + '; '.join(problems[:5]) + f'. Run `{RUN} lock` to write it again')
    rats = verify_files(lock, cache, repo)
    tables = [(os.path.basename(rat_path(cache, t)), read_rat(rats[t['tile']], t['file'] + '.aux.xml')) for t in lock['tiles']]
    res = assess(tables, blank_licence)
    return {'tiles': len(lock['tiles']), 'charts': len(lock['charts']), 'blank_licence': blank_licence,
            'licences': res['licences'], 'contributors': res['contributors']}


def gate(ctx) -> dict:
    """The `licence` step (unit 'all'): check() over the lock and the cache, then write
    inputs/licences.json and inputs/contributors.json (C5.2). Reads blank_licence."""
    if not ctx.lock: raise stop(C.EXIT_MISSING, f'no inputs.lock.json: run `{RUN} lock` first')
    blank = ctx.cfg['blank_licence']
    res = check(ctx.lock, ctx.cache, blank, ctx.repo)
    lic = {'format': C.FORMAT, 'blank_licence': blank, 'tiles': res['tiles'], 'licences': res['licences']}
    con = {'format': C.FORMAT, 'contributors': res['contributors']}
    outputs = {C.LICENCES_FILE: C.write_json(ctx.path(C.LICENCES_FILE), lic),
               C.CONTRIBUTORS_FILE: C.write_json(ctx.path(C.CONTRIBUTORS_FILE), con)}
    ctx.log(f'licence: {res["tiles"]} tiles and {res["charts"]} charts match the lock; {len(res["contributors"])} contributors; '
            + '; '.join(f'{x["licence"]} {x["share_of_cells"]}' for x in res['licences']))
    return {'outputs': outputs,
            'info': {'tiles': res['tiles'], 'charts': res['charts'], 'contributors': len(res['contributors']),
                     'blank_licence': blank, 'licences': res['licences']}}


def format_tally(licences_list, blank_licence) -> str:
    """The tally as plain lines, for `check`."""
    lines = [f'Licences of the BlueTopo cells (share of cells; blank_licence {blank_licence}):']
    for x in licences_list:
        who = '; '.join(f'{p["provider"] or "(no provider named)"}: {", ".join(p["surveys"])}' for p in x['providers'])
        lines.append(f'  {x["licence"]:<12} {x["share_of_cells"]:.6f}' + (f'  {who}' if who else ''))
    return '\n'.join(lines)


# --- Command line ------------------------------------------------------------------------------

def _blank_from(a):
    if a.blank_licence: return a.blank_licence
    return C.load_config(a.config)['blank_licence']


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog='licence.py', description='The seafloor build\'s licence stop and input check.')
    sub = ap.add_subparsers(dest='cmd', required=True)
    for name, about in (('check', 'check every GeoTIFF, attribute table and chart SHA-256 in the lock, then the licence rules over every RAT'),
                        ('tally', 'the licence rules over the RATs given (no lock, no SHA-256)')):
        p = sub.add_parser(name, help=about)
        p.add_argument('--blank-licence', choices=BLANK_LICENCE, help='default: blank_licence in --config')
        p.add_argument('--config', help='settings file (default tools/relief/config.json)')
        p.add_argument('--json', action='store_true', help='print a result object on stdout')
        if name == 'check':
            p.add_argument('--lock', default=C.LOCK_PATH)
            p.add_argument('--cache', default=C.DEFAULT_CACHE)
            p.add_argument('--repo', default=C.REPO, help='where the lock\'s chart paths are (default: this repository)')
        else:
            p.add_argument('rats', nargs='+', help='.aux.xml files, in lock order')
    try:
        a = ap.parse_args(argv)
    except SystemExit as e:
        return C.EXIT_USAGE if e.code else C.EXIT_OK
    try:
        blank = _blank_from(a)
        if a.cmd == 'check':
            cache = os.path.expanduser(a.cache)
            res = check(load_lock(a.lock), cache, blank, a.repo)
        else:
            tables = []
            for p in a.rats:
                if not os.path.isfile(p): raise stop(C.EXIT_MISSING, f'no file {p}')
                with open(p, 'rb') as f: tables.append((os.path.basename(p), read_rat(f.read(), os.path.basename(p))))
            r = assess(tables, blank)
            res = {'tiles': len(tables), 'charts': 0, 'blank_licence': blank, 'licences': r['licences'], 'contributors': r['contributors']}
    except C.BuildStop as e:
        if a.json: print(json.dumps({'ok': False, 'code': e.code, 'message': e.message}, ensure_ascii=False))
        print(f'Stopped: {e.message}', file=sys.stderr)
        return e.code
    if a.json:
        print(json.dumps({'ok': True, 'tiles': res['tiles'], 'charts': res['charts'], 'blank_licence': res['blank_licence'],
                          'contributors': len(res['contributors']), 'licences': res['licences']}, ensure_ascii=False, sort_keys=True))
    else:
        if a.cmd == 'check':
            print(f'{res["tiles"]} BlueTopo tiles: every GeoTIFF and attribute table matches its SHA-256 in the lock; '
                  f'{res["charts"]} charts match.')
        print(format_tally(res['licences'], res['blank_licence']))
        print(f'The licence check passes. {len(res["contributors"])} contributors, each the same in every tile.')
    return C.EXIT_OK


if __name__ == '__main__':
    sys.exit(main())
