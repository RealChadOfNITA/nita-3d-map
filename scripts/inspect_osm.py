"""Inspect extra OSM terrain/leisure tags and unmatched landmark nodes."""

from __future__ import annotations

import json
import math
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PARSED = json.loads((ROOT / "data" / "campus_features.json").read_text(encoding="utf-8"))

CENTER_LAT = 23.8418
CENTER_LON = 91.4238
MPD_LAT = 110540.0
MPD_LON = 111320.0 * math.cos(math.radians(CENTER_LAT))


def dist_m(a: tuple[float, float], b: tuple[float, float]) -> float:
    return math.hypot((a[1] - b[1]) * MPD_LON, (a[0] - b[0]) * MPD_LAT)


def main() -> None:
    print("=== NEAREST UNNAMED BUILDINGS TO UNMATCHED NODES ===")
    unnamed = [b for b in PARSED["buildings"] if not b["name"]]
    for nd in PARSED["unmatched_named_nodes"]:
        npt = (nd["lat"], nd["lon"])
        ranked = sorted(
            unnamed,
            key=lambda b: min(
                dist_m(npt, tuple(b["centroid"])),
                min(dist_m(npt, tuple(p)) for p in b["outer"]),
            ),
        )
        print(f"\nNode: {nd['name']} @ ({nd['lat']:.6f}, {nd['lon']:.6f}) tags={nd['tags']}")
        for b in ranked[:3]:
            dc = dist_m(npt, tuple(b["centroid"]))
            de = min(dist_m(npt, tuple(p)) for p in b["outer"])
            print(
                f"  -> {b['osm_id']} area={b['area_m2']}m2 dist_centroid={dc:.1f}m dist_edge={de:.1f}m "
                f"tag={b['building_tag']} h={b['height_m']} lvl={b['levels']} centroid={b['centroid']}"
            )

    print("\n=== LARGEST 25 UNNAMED BUILDINGS ===")
    for b in sorted(unnamed, key=lambda x: -x["area_m2"])[:25]:
        x = (b["centroid"][1] - CENTER_LON) * MPD_LON
        y = (b["centroid"][0] - CENTER_LAT) * MPD_LAT
        print(
            f"  {b['osm_id']:12s} area={b['area_m2']:7.1f}m2 xy=({x:6.1f},{y:6.1f}) "
            f"latlon=({b['centroid'][0]:.5f},{b['centroid'][1]:.5f}) "
            f"tag={b['building_tag']} lvl={b['levels']} h={b['height_m']}"
        )

    print("\n=== EXTRA OVERPASS TERRAIN / LEISURE CHECK ===")
    q = (
        "[out:json][timeout:45];("
        'way["natural"](23.8310,91.4130,23.8530,91.4350);'
        'relation["natural"](23.8310,91.4130,23.8530,91.4350);'
        'way["waterway"](23.8310,91.4130,23.8530,91.4350);'
        'way["leisure"](23.8310,91.4130,23.8530,91.4350);'
        'relation["leisure"](23.8310,91.4130,23.8530,91.4350);'
        'way["landuse"](23.8310,91.4130,23.8530,91.4350);'
        'relation["landuse"](23.8310,91.4130,23.8530,91.4350);'
        'way["amenity"](23.8310,91.4130,23.8530,91.4350);'
        'way["sport"](23.8310,91.4130,23.8530,91.4350);'
        ");out tags center;"
    )
    req = urllib.request.Request(
        "https://lz4.overpass-api.de/api/interpreter",
        data=urllib.parse.urlencode({"data": q}).encode("utf-8"),
        headers={"User-Agent": "NITA-3D-Campus-Pipeline/1.0"},
    )
    try:
        data = json.loads(urllib.request.urlopen(req, timeout=50).read().decode("utf-8"))
        els = [e for e in data.get("elements", []) if "building" not in (e.get("tags") or {})]
        print(f"Found {len(els)} non-building tagged ways/relations:")
        for el in els:
            t = el.get("tags") or {}
            c = el.get("center") or {}
            keep = {
                k: t[k]
                for k in ("name", "natural", "water", "waterway", "leisure", "landuse", "amenity", "sport", "surface")
                if k in t
            }
            print(f"  {el['type']} {el['id']} ({c.get('lat')}, {c.get('lon')}) {keep}")
    except Exception as exc:
        print("Extra Overpass query failed:", exc)


if __name__ == "__main__":
    main()
