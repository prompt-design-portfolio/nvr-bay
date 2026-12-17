"""The map's groups, for the forecast build: the same reading as src/groups.mjs.

A group is one state's part of the Bay, with its own file in config/groups/.
Maryland ("md") keeps its regions in config/stations.json, read unchanged,
plus each region's agency from md.json. A group that is not public writes
under preview/site/, never under site/.
"""
import json
import os


def _read(p):
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def _groups_dir(root):
    return os.path.join(root, "config", "groups")


def list_groups(root):
    """Every group's file, Maryland first, then by id."""
    d = _groups_dir(root)
    if not os.path.isdir(d):
        return []
    out = [_read(os.path.join(d, f)) for f in sorted(os.listdir(d)) if f.endswith(".json")]
    return sorted(out, key=lambda g: (g["id"] != "md", g["id"]))


def load_group(root, gid):
    """{"group": ..., "config": ...}; config has the shape of config/stations.json."""
    path = os.path.join(_groups_dir(root), gid + ".json")
    if not os.path.exists(path):
        raise ValueError('No group "%s" (config/groups/%s.json).' % (gid, gid))
    group = _read(path)
    if group.get("id") != gid:
        raise ValueError('config/groups/%s.json names itself "%s".' % (gid, group.get("id")))
    stations = _read(os.path.join(root, "config", "stations.json"))
    ag_file = os.path.join(root, "config", "agencies.json")
    agencies = _read(ag_file)["agencies"] if os.path.exists(ag_file) else {}
    regions = [_read(os.path.join(root, r)) if isinstance(r, str) else r for r in group.get("regions", [])]
    for r in regions:
        if r.get("agency") and r["agency"] not in agencies:
            raise ValueError('Region %s names agency "%s", which config/agencies.json does not list.' % (r["id"], r["agency"]))
    if group.get("legacy_config"):
        config = _read(os.path.join(root, group["legacy_config"]))
        agency_of = {r["id"]: r.get("agency") for r in regions}
        for r in config["regions"]:
            if agency_of.get(r["id"]):
                r["agency"] = agency_of[r["id"]]
    else:
        links = dict(stations["links"])
        links["agencies"] = {k: a["link"] for k, a in agencies.items()}
        config = {
            "regions": regions,
            "fresh_minutes": stations["fresh_minutes"],
            "ranges": stations["ranges"],
            "agree": group.get("agree", []),
            "links": links,
            "page_address": stations.get("page_address"),
        }
    return {"group": group, "config": config}


def out_paths(root, group):
    """Each of the group's files: under site/ if public, else under preview/site/."""
    base = os.path.join(root, "site") if group.get("public") is True else os.path.join(root, "preview", "site")
    return {k: os.path.join(base, rel) for k, rel in group.get("files", {}).items()}
