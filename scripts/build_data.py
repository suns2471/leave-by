#!/usr/bin/env python3
"""Builds public/data/stations.json from the MTA's public datasets.

Sources (all free, no key):
  - Subway static GTFS (stops.txt, transfers.txt, feed_info.txt)
  - MTA Subway Stations            data.ny.gov 39hk-dx4f
  - MTA Subway Stations/Complexes  data.ny.gov 5f5g-n3cz
  - MTA Subway Entrances and Exits data.ny.gov i9wp-a4ja

The data.ny.gov tables are read through the portal's /resource/ API. Its
older /api/views/<id>/rows.csv export was retired in December 2026 and now
answers 410 Gone.

Standard library only. Run:  python3 scripts/build_data.py
Downloads are kept in --cache so a rerun with --offline reuses them. The
output file is only written once every check has passed, so a failed run
leaves the previous station data in place.
"""

import argparse
import csv
import datetime
import io
import json
import math
import os
import re
import sys
import urllib.error
import urllib.request
import zipfile

# The /resource/ API returns 1,000 rows unless told otherwise. The largest
# table here has about 2,100, and the build stops if a table reaches the limit.
ROW_LIMIT = 50000
SOURCES = {
    "gtfs_subway.zip": "https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip",
    "stations.csv": f"https://data.ny.gov/resource/39hk-dx4f.csv?$limit={ROW_LIMIT}&$order=:id",
    "complexes.csv": f"https://data.ny.gov/resource/5f5g-n3cz.csv?$limit={ROW_LIMIT}&$order=:id",
    "entrances.csv": f"https://data.ny.gov/resource/i9wp-a4ja.csv?$limit={ROW_LIMIT}&$order=:id",
}

# Columns each table must have. A rename upstream stops the build with a
# message that names the column, instead of a KeyError deep in the script.
REQUIRED = {
    "stations.csv": [
        "gtfs_stop_id", "complex_id", "stop_name", "daytime_routes",
        "north_direction_label", "south_direction_label",
    ],
    "complexes.csv": ["complex_id", "stop_name", "borough", "daytime_routes", "latitude", "longitude"],
    "entrances.csv": ["complex_id", "gtfs_stop_id", "entry_allowed", "entrance_latitude", "entrance_longitude"],
}

# Boroughs whose stations can be picked as a start or end.
SELECTABLE = {"M", "Bk"}

# An entrance farther than this from every platform of its station is a mistake in the table.
MAX_ENTRANCE_M = 600

# Used when transfers.txt has no entry.
DEFAULT_SAME_STATION_SEC = 180
DEFAULT_IN_COMPLEX_SEC = 300

# Everyday names people type that are not in the official station name.
# Keyed by the GTFS stop id of any one station in the complex.
NICKNAMES = {
    "635": ["Union Square"],
    "235": ["Barclays Center", "Atlantic Terminal"],
    "D17": ["Herald Square", "Macys"],
    "127": ["Times Square", "Port Authority", "PABT"],
    "631": ["GCT"],
    "A28": ["MSG", "Madison Square Garden"],
    "128": ["MSG", "Madison Square Garden"],
    "D15": ["Rockefeller Center", "Rock Center", "30 Rock"],
    "D16": ["Bryant Park", "NYPL"],
    "A32": ["West 4th", "West Fourth", "Washington Square"],
    "A36": ["World Trade Center", "WTC", "Oculus"],
    "138": ["World Trade Center", "WTC"],
    "229": ["Fulton Center"],
    "142": ["Staten Island Ferry", "Battery Park"],
    "420": ["Battery Park"],
    "726": ["Javits Center"],
    "A21": ["AMNH", "Natural History Museum"],
    "F18": ["DUMBO"],
    "A40": ["DUMBO"],
    "L08": ["Williamsburg"],
    "R14": ["Carnegie Hall"],
    "R11": ["Bloomingdales"],
    "A31": ["Meatpacking", "Chelsea Market"],
    "A15": ["Harlem"],
    "621": ["Harlem"],
    "225": ["Harlem"],
}


def fetch(name, cache, offline):
    path = os.path.join(cache, name)
    if not offline:
        req = urllib.request.Request(SOURCES[name], headers={"User-Agent": "leaveby-data-build"})
        try:
            with urllib.request.urlopen(req, timeout=120) as res:
                data = res.read()
        except urllib.error.HTTPError as err:
            detail = err.read(300).decode("utf-8", "replace").strip()
            sys.exit(f"Could not download {name}: HTTP {err.code} from {SOURCES[name]}\n{detail}")
        except urllib.error.URLError as err:
            sys.exit(f"Could not download {name}: {err.reason} ({SOURCES[name]})")
        with open(path, "wb") as f:
            f.write(data)
    elif not os.path.exists(path):
        sys.exit(f"--offline was given but {path} is missing. Run once without --offline.")
    with open(path, "rb") as f:
        return f.read()


def rows(data):
    return list(csv.DictReader(io.StringIO(data.decode("utf-8-sig"))))


def table(name, cache, offline):
    """A data.ny.gov table as a list of dicts, checked for completeness."""
    out = rows(fetch(name, cache, offline))
    if not out:
        sys.exit(f"{name} came back empty")
    if len(out) >= ROW_LIMIT:
        sys.exit(f"{name} has {len(out)} rows, which is the download limit: raise ROW_LIMIT")
    missing = [c for c in REQUIRED[name] if c not in out[0]]
    if missing:
        sys.exit(f"{name} no longer has the column(s) {missing}. It has: {sorted(out[0])}")
    return out


def main():
    ap = argparse.ArgumentParser()
    here = os.path.dirname(os.path.abspath(__file__))
    ap.add_argument("--cache", default=os.path.join(here, "..", ".data-cache"))
    ap.add_argument("--out", default=os.path.join(here, "..", "public", "data", "stations.json"))
    ap.add_argument("--offline", action="store_true", help="reuse files already in --cache")
    args = ap.parse_args()
    os.makedirs(args.cache, exist_ok=True)
    os.makedirs(os.path.dirname(args.out), exist_ok=True)

    zf = zipfile.ZipFile(io.BytesIO(fetch("gtfs_subway.zip", args.cache, args.offline)))
    stops = rows(zf.read("stops.txt"))
    transfers = rows(zf.read("transfers.txt"))
    feed_info = rows(zf.read("feed_info.txt"))[0]
    stations = table("stations.csv", args.cache, args.offline)
    complexes = table("complexes.csv", args.cache, args.offline)
    entrances = table("entrances.csv", args.cache, args.offline)

    parents = {s["stop_id"] for s in stops if s["location_type"] == "1"}
    station_ids = {s["gtfs_stop_id"] for s in stations}
    if parents != station_ids:
        sys.exit(
            "Station list and GTFS stops disagree: "
            f"only in GTFS {sorted(parents - station_ids)}, only in CSV {sorted(station_ids - parents)}"
        )

    # --- transfers -----------------------------------------------------
    self_sec = {}
    pair_sec = {}
    for t in transfers:
        a, b = t["from_stop_id"], t["to_stop_id"]
        sec = int(t["min_transfer_time"] or 0)
        if a not in parents or b not in parents:
            continue
        if a == b:
            self_sec[a] = sec
        else:
            pair_sec[(a, b)] = sec

    station_complex = {s["gtfs_stop_id"]: s["complex_id"] for s in stations}
    by_complex = {}
    for s in stations:
        by_complex.setdefault(s["complex_id"], []).append(s["gtfs_stop_id"])
    added = []
    for cid, ids in by_complex.items():
        for a in ids:
            for b in ids:
                if a != b and (a, b) not in pair_sec:
                    pair_sec[(a, b)] = DEFAULT_IN_COMPLEX_SEC
                    added.append((a, b))

    # --- entrances -----------------------------------------------------
    # The table's complex_id is wrong on some rows. In December 2026 four Union Sq
    # stairs were filed under Herald Sq's complex and one Herald Sq stair under
    # Union Sq's, which made each station look like a one-minute walk from the
    # other. The stop id on those rows was right, so the complex is taken from the
    # stop id and the row's own complex_id is only the fallback. Whatever is still
    # farther than MAX_ENTRANCE_M from every platform of its complex is left out.
    platform = {
        s["stop_id"]: (float(s["stop_lat"]), float(s["stop_lon"])) for s in stops if s["location_type"] == "1"
    }

    def metres(a, b):
        dy = (a[0] - b[0]) * 111320
        dx = (a[1] - b[1]) * 111320 * math.cos(math.radians(a[0]))
        return math.hypot(dx, dy)

    ent_by_complex = {}
    refiled = []
    dropped = []
    for e in entrances:
        if e["entry_allowed"].strip().upper() != "YES":
            continue
        try:
            spot = (float(e["entrance_latitude"]), float(e["entrance_longitude"]))
        except ValueError:
            continue
        # A row can name several stops ("A12; D13"). They share a complex when the table is right.
        stop_ids = [x for x in re.split(r"[;,\s]+", e["gtfs_stop_id"]) if x]
        from_stops = {station_complex[x] for x in stop_ids if x in station_complex}
        cid = from_stops.pop() if len(from_stops) == 1 else e["complex_id"]
        label = f"{e.get('stop_name', '').strip()} ({e['gtfs_stop_id']})"
        if cid != e["complex_id"]:
            refiled.append(f"{label}: complex {e['complex_id']} -> {cid}")
        near = [metres(spot, platform[x]) for x in by_complex.get(cid, []) if x in platform]
        if near and min(near) > MAX_ENTRANCE_M:
            dropped.append(f"{label}: {min(near):.0f} m from complex {cid}")
            continue
        ent_by_complex.setdefault(cid, set()).add((round(spot[0], 5), round(spot[1], 5)))

    # --- output ---------------------------------------------------------
    out_stations = []
    for s in sorted(stations, key=lambda s: s["gtfs_stop_id"]):
        sid = s["gtfs_stop_id"]
        out_stations.append(
            {
                "id": sid,
                "cx": s["complex_id"],
                "name": s["stop_name"].strip(),
                "routes": s["daytime_routes"].split(),
                "n": s["north_direction_label"].strip(),
                "s": s["south_direction_label"].strip(),
                "x": self_sec.get(sid, DEFAULT_SAME_STATION_SEC),
            }
        )

    nick_by_complex = {}
    for sid, names in NICKNAMES.items():
        if sid not in station_complex:
            sys.exit(f"Nickname table names unknown stop id {sid}")
        nick_by_complex.setdefault(station_complex[sid], [])
        for n in names:
            if n not in nick_by_complex[station_complex[sid]]:
                nick_by_complex[station_complex[sid]].append(n)

    out_complexes = []
    no_entrances = []
    for c in sorted(complexes, key=lambda c: int(c["complex_id"])):
        cid = c["complex_id"]
        ids = sorted(by_complex.get(cid, []))
        if not ids:
            sys.exit(f"Complex {cid} ({c['stop_name']}) has no stations")
        boro = c["borough"].strip()
        item = {
            "id": cid,
            "name": c["stop_name"].strip(),
            "boro": boro,
            "lat": round(float(c["latitude"]), 5),
            "lon": round(float(c["longitude"]), 5),
            "routes": c["daytime_routes"].split(),
            "stations": ids,
        }
        if boro in SELECTABLE:
            item["sel"] = True
            ents = sorted(ent_by_complex.get(cid, []))
            if not ents:
                no_entrances.append(c["stop_name"])
                ents = [(item["lat"], item["lon"])]
            item["ent"] = [list(e) for e in ents]
        if cid in nick_by_complex:
            item["aka"] = nick_by_complex[cid]
        out_complexes.append(item)

    missing = set(by_complex) - {c["complex_id"] for c in complexes}
    if missing:
        sys.exit(f"Stations reference unknown complexes: {sorted(missing)}")

    out = {
        "version": 1,
        "built": datetime.date.today().isoformat(),
        "gtfs": feed_info.get("feed_version", ""),
        "complexes": out_complexes,
        "stations": out_stations,
        "transfers": [[a, b, sec] for (a, b), sec in sorted(pair_sec.items())],
    }
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"), ensure_ascii=False)

    sel = [c for c in out_complexes if c.get("sel")]
    print(f"GTFS version        {out['gtfs']}")
    print(f"Stations            {len(out_stations)}")
    print(f"Complexes           {len(out_complexes)} ({len(sel)} selectable in Manhattan and Brooklyn)")
    print(f"Transfers           {len(out['transfers'])} ({len(added)} filled with the {DEFAULT_IN_COMPLEX_SEC}s default: {added})")
    print(f"Entrances           {sum(len(c['ent']) for c in sel)}")
    if refiled:
        print(f"Entrances refiled   {len(refiled)} rows filed under the wrong complex, moved by stop id: {refiled}")
    if dropped:
        print(f"Entrances dropped   {len(dropped)} rows too far from their station: {dropped}")
    if no_entrances:
        print(f"No entrance data    {no_entrances} (station centre used)")
    print(f"Wrote               {os.path.normpath(args.out)} ({os.path.getsize(args.out) / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
