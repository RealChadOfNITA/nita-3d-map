"""Fetch and parse OpenStreetMap data for NIT Agartala into clean JSON."""

from __future__ import annotations

import json
import math
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
RAW_PATH = DATA_DIR / "nita_osm.json"
PARSED_PATH = DATA_DIR / "campus_features.json"

CENTER_LAT = 23.8418
CENTER_LON = 91.4238
# Expanded bbox covering NIT Agartala + Gate 1/2/3 + Gate 2 market strip + TSR Camp (10 Battalion)
BBOX = (23.8330, 91.4135, 23.8520, 91.4368)  # south, west, north, east

OVERPASS_URLS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://lz4.overpass-api.de/api/interpreter",
]

METERS_PER_DEG_LAT = 110540.0
METERS_PER_DEG_LON = 111320.0 * math.cos(math.radians(CENTER_LAT))


def project_xy(lat: float, lon: float) -> tuple[float, float]:
    """Project WGS84 lat/lon to local meters centered at NIT Agartala."""
    x = (lon - CENTER_LON) * METERS_PER_DEG_LON
    y = (lat - CENTER_LAT) * METERS_PER_DEG_LAT
    return x, y


def build_query() -> str:
    s, w, n, e = BBOX
    bb = f"({s},{w},{n},{e})"
    return f"""
[out:json][timeout:60];
(
  way["building"]{bb};
  relation["building"]{bb};
  way["highway"]{bb};
  way["natural"="water"]{bb};
  relation["natural"="water"]{bb};
  way["waterway"]{bb};
  way["leisure"~"^(pitch|park|stadium|playground|sports_centre|track)$"]{bb};
  relation["leisure"~"^(pitch|park|stadium|playground|sports_centre|track)$"]{bb};
  way["landuse"~"^(grass|forest|meadow|recreation_ground|basin|reservoir|military|commercial|retail)$"]{bb};
  relation["landuse"~"^(grass|forest|meadow|recreation_ground|basin|reservoir|military|commercial|retail)$"]{bb};
  way["military"]{bb};
  relation["military"]{bb};
  way["amenity"="university"]{bb};
  relation["amenity"="university"]{bb};
  node["barrier"="gate"]{bb};
  node["shop"]{bb};
  node["amenity"]{bb};
  node["name"]{bb};
);
out geom;
""".strip()


def fetch_overpass(query: str) -> dict:
    data = urllib.parse.urlencode({"data": query}).encode("utf-8")
    last_err: Exception | None = None
    for url in OVERPASS_URLS:
        print(f"Querying {url} ...")
        req = urllib.request.Request(
            url,
            data=data,
            headers={
                "User-Agent": "NITA-3D-Campus-Pipeline/1.0 (educational 3D map project)",
                "Content-Type": "application/x-www-form-urlencoded",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=75) as resp:
                raw = resp.read().decode("utf-8")
                parsed = json.loads(raw)
                if "elements" in parsed:
                    print(f"Fetched {len(parsed['elements'])} elements from {url}")
                    return parsed
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            print(f"  Failed on {url}: {exc}")
            last_err = exc
    raise RuntimeError(f"All Overpass endpoints failed: {last_err}")


def normalize_ring(points: list[tuple[float, float]]) -> list[tuple[float, float]]:
    if len(points) < 3:
        return []
    out: list[tuple[float, float]] = []
    for pt in points:
        if not out or math.hypot(pt[0] - out[-1][0], pt[1] - out[-1][1]) > 1e-9:
            out.append(pt)
    if len(out) >= 2 and math.hypot(out[0][0] - out[-1][0], out[0][1] - out[-1][1]) < 1e-9:
        out.pop()
    return out if len(out) >= 3 else []


def ring_area_signed(ring: list[tuple[float, float]]) -> float:
    """Signed area in m^2 (positive = CCW in local XY)."""
    if len(ring) < 3:
        return 0.0
    total = 0.0
    n = len(ring)
    for i in range(n):
        x1, y1 = project_xy(ring[i][0], ring[i][1])
        x2, y2 = project_xy(ring[(i + 1) % n][0], ring[(i + 1) % n][1])
        total += x1 * y2 - x2 * y1
    return 0.5 * total


def ring_centroid(ring: list[tuple[float, float]]) -> tuple[float, float]:
    """Centroid in (lat, lon) via polygon area formula, falling back to mean."""
    if not ring:
        return CENTER_LAT, CENTER_LON
    pts = [project_xy(lat, lon) for lat, lon in ring]
    cx = cy = a = 0.0
    n = len(pts)
    for i in range(n):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % n]
        cross = x1 * y2 - x2 * y1
        a += cross
        cx += (x1 + x2) * cross
        cy += (y1 + y2) * cross
    if abs(a) < 1e-5:
        mean_lat = sum(p[0] for p in ring) / len(ring)
        mean_lon = sum(p[1] for p in ring) / len(ring)
        return mean_lat, mean_lon
    a *= 0.5
    cx /= 6.0 * a
    cy /= 6.0 * a
    lat = CENTER_LAT + cy / METERS_PER_DEG_LAT
    lon = CENTER_LON + cx / METERS_PER_DEG_LON
    return lat, lon


def point_in_ring(lat: float, lon: float, ring: list[tuple[float, float]]) -> bool:
    """Ray-casting test in local XY."""
    px, py = project_xy(lat, lon)
    pts = [project_xy(a, b) for a, b in ring]
    inside = False
    j = len(pts) - 1
    for i in range(len(pts)):
        xi, yi = pts[i]
        xj, yj = pts[j]
        if ((yi > py) != (yj > py)) and (
            px < (xj - xi) * (py - yi) / ((yj - yi) + 1e-18) + xi
        ):
            inside = not inside
        j = i
    return inside


def stitch_rings(segments: list[list[tuple[float, float]]]) -> list[list[tuple[float, float]]]:
    """Stitch relation member segments into closed rings."""
    def same(a: tuple[float, float], b: tuple[float, float]) -> bool:
        return abs(a[0] - b[0]) < 1e-7 and abs(a[1] - b[1]) < 1e-7

    remaining = [list(s) for s in segments if len(s) >= 2]
    rings: list[list[tuple[float, float]]] = []
    while remaining:
        current = remaining.pop(0)
        changed = True
        while changed and not same(current[0], current[-1]):
            changed = False
            for idx, seg in enumerate(remaining):
                if same(current[-1], seg[0]):
                    current.extend(seg[1:])
                    remaining.pop(idx)
                    changed = True
                    break
                if same(current[-1], seg[-1]):
                    current.extend(reversed(seg[:-1]))
                    remaining.pop(idx)
                    changed = True
                    break
                if same(current[0], seg[-1]):
                    current = seg[:-1] + current
                    remaining.pop(idx)
                    changed = True
                    break
                if same(current[0], seg[0]):
                    current = list(reversed(seg[1:])) + current
                    remaining.pop(idx)
                    changed = True
                    break
        if same(current[0], current[-1]) or len(current) >= 3:
            norm = normalize_ring(current)
            if norm:
                rings.append(norm)
    return rings


def element_polygons(el: dict) -> list[dict]:
    """Return list of {'outer': [[lat, lon], ...], 'inners': [[[lat, lon], ...]]}."""
    if el["type"] == "way":
        geom = el.get("geometry") or []
        if len(geom) < 4:
            return []
        if (
            abs(geom[0]["lat"] - geom[-1]["lat"]) > 1e-6
            or abs(geom[0]["lon"] - geom[-1]["lon"]) > 1e-6
        ):
            return []
        outer = normalize_ring([(p["lat"], p["lon"]) for p in geom])
        if not outer or abs(ring_area_signed(outer)) < 1.0:
            return []
        return [{"outer": outer, "inners": []}]

    if el["type"] == "relation":
        outer_segs: list[list[tuple[float, float]]] = []
        inner_segs: list[list[tuple[float, float]]] = []
        for member in el.get("members") or []:
            geom = member.get("geometry")
            if not geom or len(geom) < 2:
                continue
            pts = [(p["lat"], p["lon"]) for p in geom]
            role = member.get("role", "outer")
            if role == "inner":
                inner_segs.append(pts)
            else:
                outer_segs.append(pts)
        outers = stitch_rings(outer_segs)
        inners = stitch_rings(inner_segs)
        polys: list[dict] = []
        for outer in outers:
            if abs(ring_area_signed(outer)) < 1.0:
                continue
            matched_inners = []
            for inner in inners:
                ic = ring_centroid(inner)
                if point_in_ring(ic[0], ic[1], outer):
                    matched_inners.append(inner)
            polys.append({"outer": outer, "inners": matched_inners})
        return polys
    return []


def element_polyline(el: dict) -> list[list[float]]:
    if el["type"] != "way":
        return []
    geom = el.get("geometry") or []
    return [[p["lat"], p["lon"]] for p in geom]


def parse_number(value: str | None) -> float | None:
    if not value:
        return None
    m = re.search(r"(\d+(?:\.\d+)?)", str(value))
    return float(m.group(1)) if m else None


def classify_building(tags: dict, name: str, area_m2: float) -> str:
    btype = (tags.get("building") or "").lower()
    amenity = (tags.get("amenity") or "").lower()
    leisure = (tags.get("leisure") or "").lower()
    office = (tags.get("office") or "").lower()
    text = f"{name} {btype} {amenity} {leisure} {office} {tags.get('description', '')}".lower()

    # Medical first (e.g., "hospital", "medical unit")
    if any(
        kw in text
        for kw in [
            "hospital",
            "medical",
            "clinic",
            "health centre",
            "health center",
            "dispensary",
            "pharmacy",
        ]
    ):
        return "medical"

    # Food / Canteen / Mess (check before shops so canteens with shop tags stay food_canteen)
    if amenity in {"cafe", "restaurant", "fast_food", "food_court", "canteen"} or any(
        kw in text
        for kw in [
            "canteen",
            "cateen",
            "mess",
            "cafe",
            "cafeteria",
            "nescafe",
            "amul",
            "food",
            "dining",
            "tea stall",
            "restaurant",
            "hotel",
            "juice",
            "samosa",
            "dhaba",
            "coffee",
            "flavour",
            "bhairab",
        ]
    ):
        return "food_canteen"

    # Shops / Student Market / Stationery / Pharmacy / Grocery
    shop_tag = (tags.get("shop") or "").lower()
    if shop_tag or any(
        kw in text
        for kw in [
            "xerox",
            "stationery",
            "store",
            "stores",
            "bazar",
            "market",
            "grocery",
            "groceries",
            "variety",
            "varieties",
            "bakery",
            "shopping complex",
            "super market",
            "cosmetic",
            "cycle repair",
            "print",
        ]
    ):
        return "shops"

    # Sports & SAC
    if leisure in {"sports_centre", "stadium", "fitness_centre", "swimming_pool"} or any(
        kw in text
        for kw in [
            "sport",
            "stadium",
            "gym",
            "swimming",
            "pool",
            "sac",
            "student activity",
            "pavilion",
            "indoor",
            "badminton",
            "basketball",
            "football",
            "cricket",
            "tennis",
            "volleyball",
            "table tennis",
        ]
    ):
        return "sports"

    # Hostels (including known NIT Agartala hostel names)
    if btype in {"dormitory", "hostel"} or any(
        kw in text
        for kw in [
            "hostel",
            "dormitory",
            "bhawan",
            "bhavan",
            "rnt",
            "gargi",
            "aryabhatta",
            "dhalai",
            "gomati",
            "howrah",
            "manu",
            "kanchenjunga",
            "barak",
            "dima",
            "khasi",
            "garo",
            "jaintia",
            "tripura hostel",
            "international hostel",
            "girls hostel",
            "boys hostel",
            "married scholar",
            "pg hostel",
            "b.tech hostel",
        ]
    ):
        return "hostels"

    # Residential / Staff Quarters / Guest House
    if btype in {"residential", "house", "apartments", "detached", "semidetached_house", "bungalow"} or any(
        kw in text
        for kw in [
            "quarter",
            "quarters",
            "faculty housing",
            "staff housing",
            "residential",
            "apartment",
            "bungalow",
            "villa",
            "guest house",
            "director's residence",
            "directors residence",
            "type-i",
            "type-ii",
            "type-iii",
            "type-iv",
            "type-v",
            "type i",
            "type ii",
            "type iii",
            "type iv",
            "type v",
            "type 1",
            "type 2",
            "type 3",
            "type 4",
            "type 5",
            "housing",
        ]
    ):
        return "residential"

    # Admin / Gate / Utilities-offices / Banks
    if office or amenity in {"bank", "post_office", "atm", "townhall", "police"} or any(
        kw in text
        for kw in [
            "admin",
            "administrative",
            "registrar",
            "director",
            "dean",
            "placement",
            "training & placement",
            "t&p",
            "bank",
            "sbi",
            "canara",
            "post office",
            "security",
            "main gate",
            "gate",
            "accounts",
            "senate",
            "store",
            "maintenance",
            "estate",
        ]
    ):
        return "admin"

    # Academics
    if btype in {"university", "college", "school", "academic", "library", "civic"} or amenity in {
        "university",
        "college",
        "school",
        "library",
        "research_institute",
        "lecture_hall",
    } or any(
        kw in text
        for kw in [
            "department",
            "dept",
            "academic",
            "knowledge centre",
            "knowledge center",
            "central library",
            "library",
            "lecture",
            "classroom",
            "lab",
            "laboratory",
            "workshop",
            "seminar",
            "auditorium",
            "visvesvaraya",
            "block",
            "cse",
            "ece",
            "eee",
            "ee",
            "civil",
            "mechanical",
            "chemical",
            "bio",
            "physics",
            "chemistry",
            "mathematics",
            "mba",
            "mca",
            "school of",
            "centre",
            "center",
            "institute",
            "research",
            "incubation",
            "science",
            "engineering",
            "computer",
            "class room",
            "hall",
            "complex",
            "nita",
            "nit agartala",
            "kv ",
            "kendriya",
        ]
    ):
        return "academics"

    # Temple / Shrine / Misc explicit
    if amenity in {"place_of_worship", "parking", "toilets", "shelter"} or any(
        kw in text
        for kw in [
            "temple",
            "mandir",
            "shrine",
            "masjid",
            "mosque",
            "church",
            "substation",
            "power",
            "water tank",
            "overhead tank",
            "pump",
            "garage",
            "shed",
            "parking",
            "toilet",
        ]
    ):
        return "other"

    return "other"


def main() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    force_fetch = "--refetch" in sys.argv
    if RAW_PATH.exists() and not force_fetch:
        print(f"Using cached {RAW_PATH} (pass --refetch to re-download)")
        raw = json.loads(RAW_PATH.read_text(encoding="utf-8"))
    else:
        query = build_query()
        raw = fetch_overpass(query)
        RAW_PATH.write_text(json.dumps(raw, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"Saved raw OSM JSON to {RAW_PATH}")

    elements = raw.get("elements", [])
    named_nodes = [
        el
        for el in elements
        if el.get("type") == "node" and (el.get("tags") or {}).get("name")
    ]

    # Explicit NIT Agartala landmark overrides for known OSM tags/quirks
    OSM_OVERRIDES: dict[str, dict] = {
        # Mapcarta W361838658 — main Administrative Building tagged simply "NIT Agartala"
        "w361838658": {"category": "admin", "display_name": "NIT Agartala Admin Building"},
    }

    buildings: list[dict] = []
    roads: list[dict] = []
    water_areas: list[dict] = []
    waterways: list[dict] = []
    sports_areas: list[dict] = []
    green_areas: list[dict] = []
    campus_boundaries: list[dict] = []

    used_node_ids: set[int] = set()

    # Track ways already handled inside relations to avoid duplicates
    building_candidates = []
    for el in elements:
        tags = el.get("tags") or {}
        if "building" in tags and el["type"] in {"way", "relation"}:
            building_candidates.append(el)

    for el in building_candidates:
        tags = el.get("tags") or {}
        polys = element_polygons(el)
        if not polys:
            continue
        for idx, poly in enumerate(polys):
            outer = poly["outer"]
            area = abs(ring_area_signed(outer))
            clat, clon = ring_centroid(outer)
            name = (tags.get("name") or "").strip()
            name_source = "osm_tag" if name else "none"
            merged_tags = dict(tags)

            # Match a named node inside the footprint if building is unnamed
            if not name:
                inside_nodes = [
                    nd
                    for nd in named_nodes
                    if nd["id"] not in used_node_ids and point_in_ring(nd["lat"], nd["lon"], outer)
                ]
                if len(inside_nodes) == 1:
                    nd = inside_nodes[0]
                    name = (nd["tags"].get("name") or "").strip()
                    name_source = "nearby_node"
                    used_node_ids.add(nd["id"])
                    for k, v in (nd.get("tags") or {}).items():
                        merged_tags.setdefault(k, v)
                elif len(inside_nodes) > 1:
                    # Prefer amenity/office/shop/tourism nodes or first non-generic name
                    inside_nodes.sort(
                        key=lambda nd: (
                            0 if any(k in (nd.get("tags") or {}) for k in ("amenity", "office", "building", "leisure")) else 1,
                            len((nd.get("tags") or {}).get("name", "")),
                        )
                    )
                    nd = inside_nodes[0]
                    name = (nd["tags"].get("name") or "").strip()
                    name_source = "nearby_node"
                    used_node_ids.add(nd["id"])
                    for k, v in (nd.get("tags") or {}).items():
                        merged_tags.setdefault(k, v)

            category = classify_building(merged_tags, name, area)
            levels = parse_number(merged_tags.get("building:levels"))
            height = parse_number(merged_tags.get("height"))

            osm_key = f"{el['type'][0]}{el['id']}" + (f"_{idx}" if idx else "")
            override = OSM_OVERRIDES.get(osm_key)
            if override:
                category = override.get("category", category)
                if override.get("display_name"):
                    name = override["display_name"]

            # Sanity-note obvious OSM level typos (e.g., Gargi Girls Hostel tagged building:levels=15)
            height_note = ""
            if levels is not None and levels > 8 and height is None:
                height_note = f"osm_levels={levels}_capped_to_5_likely_meters_or_typo"

            buildings.append(
                {
                    "osm_id": osm_key,
                    "osm_type": el["type"],
                    "name": name,
                    "name_source": name_source,
                    "category": category,
                    "building_tag": merged_tags.get("building", "yes"),
                    "amenity": merged_tags.get("amenity", ""),
                    "levels": levels,
                    "height_m": height,
                    "height_note": height_note,
                    "area_m2": round(area, 2),
                    "centroid": [round(clat, 7), round(clon, 7)],
                    "outer": [[round(p[0], 7), round(p[1], 7)] for p in outer],
                    "inners": [
                        [[round(p[0], 7), round(p[1], 7)] for p in inn]
                        for inn in poly["inners"]
                    ],
                    "tags": merged_tags,
                }
            )

    # Roads, water, sports, green zones
    for el in elements:
        tags = el.get("tags") or {}
        osm_id = f"{el['type'][0]}{el['id']}"

        # Highways
        if "highway" in tags and el["type"] == "way":
            line = element_polyline(el)
            if len(line) >= 2:
                roads.append(
                    {
                        "osm_id": osm_id,
                        "name": tags.get("name", ""),
                        "highway": tags["highway"],
                        "surface": tags.get("surface", ""),
                        "width_m": parse_number(tags.get("width")),
                        "points": [[round(p[0], 7), round(p[1], 7)] for p in line],
                    }
                )
            continue

        # Water bodies (polygons)
        if (
            tags.get("natural") == "water"
            or tags.get("landuse") in {"basin", "reservoir"}
            or tags.get("water")
        ) and el["type"] in {"way", "relation"}:
            for idx, poly in enumerate(element_polygons(el)):
                outer = poly["outer"]
                water_areas.append(
                    {
                        "osm_id": osm_id + (f"_{idx}" if idx else ""),
                        "name": tags.get("name", ""),
                        "water_type": tags.get("water", tags.get("landuse", "water")),
                        "area_m2": round(abs(ring_area_signed(outer)), 2),
                        "outer": [[round(p[0], 7), round(p[1], 7)] for p in outer],
                        "inners": [
                            [[round(p[0], 7), round(p[1], 7)] for p in inn]
                            for inn in poly["inners"]
                        ],
                    }
                )
            continue

        # Waterways (lines)
        if "waterway" in tags and el["type"] == "way":
            line = element_polyline(el)
            if len(line) >= 2:
                waterways.append(
                    {
                        "osm_id": osm_id,
                        "name": tags.get("name", ""),
                        "waterway": tags["waterway"],
                        "width_m": parse_number(tags.get("width")),
                        "points": [[round(p[0], 7), round(p[1], 7)] for p in line],
                    }
                )
            continue

        # Sports / Leisure areas
        if tags.get("leisure") in {"pitch", "stadium", "sports_centre", "track", "playground"} and el["type"] in {"way", "relation"}:
            # Skip if already counted as a building
            if "building" in tags:
                continue
            for idx, poly in enumerate(element_polygons(el)):
                outer = poly["outer"]
                sports_areas.append(
                    {
                        "osm_id": osm_id + (f"_{idx}" if idx else ""),
                        "name": tags.get("name", ""),
                        "leisure": tags["leisure"],
                        "sport": tags.get("sport", ""),
                        "surface": tags.get("surface", ""),
                        "area_m2": round(abs(ring_area_signed(outer)), 2),
                        "outer": [[round(p[0], 7), round(p[1], 7)] for p in outer],
                        "inners": [
                            [[round(p[0], 7), round(p[1], 7)] for p in inn]
                            for inn in poly["inners"]
                        ],
                    }
                )
            continue

        # Campus boundary (amenity=university)
        if tags.get("amenity") == "university" and el["type"] in {"way", "relation"}:
            for idx, poly in enumerate(element_polygons(el)):
                outer = poly["outer"]
                campus_boundaries.append(
                    {
                        "osm_id": osm_id + (f"_{idx}" if idx else ""),
                        "name": tags.get("name", ""),
                        "area_m2": round(abs(ring_area_signed(outer)), 2),
                        "outer": [[round(p[0], 7), round(p[1], 7)] for p in outer],
                        "inners": [
                            [[round(p[0], 7), round(p[1], 7)] for p in inn]
                            for inn in poly["inners"]
                        ],
                    }
                )
            continue

        # Green / outer landuse zones (grass, forest, meadow, park, recreation_ground, military/TSR)
        if (
            tags.get("landuse") in {"grass", "forest", "meadow", "recreation_ground", "military", "commercial", "retail"}
            or tags.get("leisure") == "park"
            or "military" in tags
        ) and el["type"] in {"way", "relation"}:
            if "building" in tags:
                continue
            for idx, poly in enumerate(element_polygons(el)):
                outer = poly["outer"]
                green_areas.append(
                    {
                        "osm_id": osm_id + (f"_{idx}" if idx else ""),
                        "name": tags.get("name", ""),
                        "kind": tags.get("military") or tags.get("landuse") or tags.get("leisure") or "grass",
                        "area_m2": round(abs(ring_area_signed(outer)), 2),
                        "outer": [[round(p[0], 7), round(p[1], 7)] for p in outer],
                        "inners": [
                            [[round(p[0], 7), round(p[1], 7)] for p in inn]
                            for inn in poly["inners"]
                        ],
                    }
                )

    # Deduplicate overlapping identical buildings (rare relation+way duplicates)
    seen_keys: set[tuple] = set()
    dedup_buildings = []
    for b in buildings:
        key = (round(b["centroid"][0], 5), round(b["centroid"][1], 5), round(b["area_m2"], 0))
        if key in seen_keys:
            continue
        seen_keys.add(key)
        dedup_buildings.append(b)
    buildings = dedup_buildings

    # Build category counts
    by_cat: dict[str, int] = {}
    for b in buildings:
        by_cat[b["category"]] = by_cat.get(b["category"], 0) + 1

    named_buildings = [b for b in buildings if b["name"]]
    with_levels = [b for b in buildings if b["levels"] is not None]
    with_height = [b for b in buildings if b["height_m"] is not None]

    # Collect unmatched POI nodes as categorized markers (for Phase 2 pins)
    unmatched_pois = []
    for nd in named_nodes:
        if nd["id"] in used_node_ids:
            continue
        ntags = nd.get("tags") or {}
        nname = ntags.get("name", "")
        ncat = classify_building(ntags, nname, 0.0)
        unmatched_pois.append(
            {
                "osm_id": f"n{nd['id']}",
                "name": nname,
                "category": ncat,
                "lat": nd["lat"],
                "lon": nd["lon"],
                "tags": ntags,
            }
        )

    output = {
        "meta": {
            "source": "OpenStreetMap Overpass API",
            "center": {"lat": CENTER_LAT, "lon": CENTER_LON},
            "bbox": {
                "south": BBOX[0],
                "west": BBOX[1],
                "north": BBOX[2],
                "east": BBOX[3],
            },
            "projection": {
                "type": "local_equirectangular_meters",
                "origin_lat": CENTER_LAT,
                "origin_lon": CENTER_LON,
                "meters_per_deg_lat": METERS_PER_DEG_LAT,
                "meters_per_deg_lon": round(METERS_PER_DEG_LON, 4),
            },
            "counts": {
                "buildings_total": len(buildings),
                "buildings_named": len(named_buildings),
                "buildings_with_levels": len(with_levels),
                "buildings_with_height": len(with_height),
                "by_category": by_cat,
                "roads": len(roads),
                "water_areas": len(water_areas),
                "waterways": len(waterways),
                "sports_areas": len(sports_areas),
                "green_areas": len(green_areas),
                "campus_boundaries": len(campus_boundaries),
                "unmatched_named_nodes": len(unmatched_pois),
            },
        },
        "campus_boundaries": campus_boundaries,
        "buildings": buildings,
        "roads": roads,
        "water_areas": water_areas,
        "waterways": waterways,
        "sports_areas": sports_areas,
        "green_areas": green_areas,
        "unmatched_named_nodes": unmatched_pois,
    }

    PARSED_PATH.write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nSaved categorized campus features to {PARSED_PATH}")
    print("\n=== SUMMARY ===")
    print(json.dumps(output["meta"]["counts"], indent=2))
    print("\n=== NAMED BUILDINGS ===")
    for b in sorted(named_buildings, key=lambda x: (x["category"], x["name"])):
        print(
            f"  [{b['category']:12s}] {b['name']} "
            f"(id={b['osm_id']}, src={b['name_source']}, area={b['area_m2']}m2, "
            f"lvl={b['levels']}, h={b['height_m']})"
        )
    print("\n=== ROAD TYPES ===")
    rcounts: dict[str, int] = {}
    for r in roads:
        rcounts[r["highway"]] = rcounts.get(r["highway"], 0) + 1
    for k, v in sorted(rcounts.items(), key=lambda kv: -kv[1]):
        print(f"  {k:20s}: {v}")
    print("\n=== WATER AREAS ===")
    for w in water_areas:
        print(f"  {w['name'] or '(unnamed)'} ({w['water_type']}, {w['area_m2']} m2)")
    print("\n=== SPORTS AREAS ===")
    for s in sports_areas:
        print(f"  {s['name'] or '(unnamed)'} ({s['leisure']}/{s['sport']}, {s['area_m2']} m2)")
    print("\n=== GREEN AREAS ===")
    print(f"  {len(green_areas)} green polygons, total area={sum(g['area_m2'] for g in green_areas):.0f} m2")
    print("\n=== UNMATCHED NAMED NODES (sample) ===")
    for nd in unmatched_pois[:40]:
        t = nd["tags"]
        extra = t.get("amenity") or t.get("building") or t.get("leisure") or t.get("office") or t.get("shop") or ""
        print(f"  {nd['name']} ({extra}) @ {nd['lat']:.6f},{nd['lon']:.6f}")


if __name__ == "__main__":
    main()
