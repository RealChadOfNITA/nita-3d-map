"""Spatially match verified Google Maps POIs against expanded OSM building footprints."""

from __future__ import annotations

import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FEATURES = json.loads((ROOT / "data" / "campus_features.json").read_text(encoding="utf-8"))

LAT0, LON0 = 23.8418, 91.4238
MPD_LAT = 110540.0
MPD_LON = 111320.0 * math.cos(math.radians(LAT0))


def dist_m(a: tuple[float, float], b: tuple[float, float]) -> float:
    return math.hypot((a[1] - b[1]) * MPD_LON, (a[0] - b[0]) * MPD_LAT)


def point_in_ring(lat: float, lon: float, ring: list[list[float]]) -> bool:
    px, py = (lon - LON0) * MPD_LON, (lat - LAT0) * MPD_LAT
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = (ring[i][1] - LON0) * MPD_LON, (ring[i][0] - LAT0) * MPD_LAT
        xj, yj = (ring[j][1] - LON0) * MPD_LON, (ring[j][0] - LAT0) * MPD_LAT
        if ((yi > py) != (yj > py)) and (px < (xj - xi) * (py - yi) / ((yj - yi) + 1e-18) + xi):
            inside = not inside
        j = i
    return inside


GMAPS_POIS = [
    # Gates
    ("Main Gate (Gate 1)", "admin", 23.8373309, 91.4221614),
    ("Gate 2 (Sankar Bazar Gate)", "admin", 23.8420943, 91.4176232),
    ("Gate 3 (NE Gate)", "admin", 23.8486352, 91.4289277),
    # Gate 2 Outside Market Strip
    ("Jhon Restaurant", "food_canteen", 23.8422758, 91.4174592),
    ("Bazar Samrat", "shops", 23.8423128, 91.4173651),
    ("Anisha Varieties", "shops", 23.8423097, 91.4173423),
    ("Usha Juice & Fastfood Point", "food_canteen", 23.8424383, 91.4171068),
    ("Abhijit Das Store", "shops", 23.8424266, 91.4171257),
    ("Uncle Aunty's Samosa Hub", "food_canteen", 23.8418074, 91.4171609),
    ("Flavour Burst", "food_canteen", 23.8418123, 91.4172139),
    ("Ganpati Stores", "shops", 23.8425585, 91.4168864),
    ("Larima Hotel & Restaurant", "food_canteen", 23.8437041, 91.4156176),
    # Gate 3 / Shopping Complex Strip
    ("Loknath Medical", "medical", 23.8491745, 91.4310085),
    ("Maa Fast Food", "food_canteen", 23.8494239, 91.4310976),
    ("Sharmila Groceries Shop", "shops", 23.8497762, 91.432189),
    # Inside-Campus Eateries & ATMs
    ("Arun Thakurer Hotel", "food_canteen", 23.8416476, 91.4207718),
    ("Rahul Canteen", "food_canteen", 23.8408587, 91.4204477),
    ("Coffee House (ZDSA)", "food_canteen", 23.8396471, 91.4237056),
    ("Nescafe (Aryabhatta)", "food_canteen", 23.8442314, 91.421612),
    ("SBI ATM (Admin)", "admin", 23.84045, 91.42153),
    ("PNB ATM", "admin", 23.8413015, 91.4220128),
    ("SBI ATM (Aryabhatta/KV)", "admin", 23.8420306, 91.4219502),
    ("Canara Bank / ATM", "admin", 23.8421579, 91.4221649),
    # TSR Camp
    ("10 Battalion TSR Park", "other", 23.847009, 91.4316274),
    # Sports Complex & SAC
    ("Atal Bihari Vajpayee Sports Complex", "sports", 23.8491992, 91.4268754),
    ("NIT Agartala Integrated Sport Complex", "sports", 23.8488287, 91.4269352),
    ("Swimming Pool (NITA)", "sports", 23.8492117, 91.4262932),
    ("NITA Stadium / Sports Ground", "sports", 23.849411, 91.4254425),
    ("SAC Building", "sports", 23.8408449, 91.4208863),
    # Hostels
    ("Aryabhatta Hostel (Block B)", "hostels", 23.8443049, 91.4215195),
    ("Dhalai Hostel", "hostels", 23.8449317, 91.423333),
    ("Gomati Hostel (IIITA)", "hostels", 23.8437066, 91.4239613),
    ("RNT Hostel — Block 3", "hostels", 23.8450915, 91.4241792),
    ("RNT Hostel — Block 4", "hostels", 23.8454506, 91.4258523),
    ("Old Howrah Hostel", "hostels", 23.8459636, 91.4241874),
    # Academic / Temple
    ("M. Sc. Building", "academics", 23.8411052, 91.4206685),
    ("NIT Agartala Temple", "other", 23.8441583, 91.4280609),
]


def main() -> None:
    buildings = FEATURES["buildings"]
    print(f"Total OSM buildings: {len(buildings)}")
    print("\n=== SPATIAL MATCHES (Google Maps pin -> nearest OSM building) ===")
    for name, cat, lat, lon in GMAPS_POIS:
        ranked = []
        for b in buildings:
            inside = point_in_ring(lat, lon, b["outer"])
            dc = dist_m((lat, lon), (b["centroid"][0], b["centroid"][1]))
            de = 0.0 if inside else min(dist_m((lat, lon), (p[0], p[1])) for p in b["outer"])
            ranked.append((0 if inside else 1, de, dc, b))
        ranked.sort(key=lambda x: (x[0], x[1], x[2]))
        inside_flag, de, dc, best = ranked[0]
        tag = "INSIDE" if inside_flag == 0 else f"edge={de:.1f}m"
        print(
            f"  {name:38s} [{cat:12s}] -> {best['osm_id']:12s} "
            f"({tag:10s}, dc={dc:5.1f}m, area={best['area_m2']:6.0f}m2, cur={best['name']!r})"
        )

    print("\n=== TSR CAMP REGION BUILDINGS (east of 91.4308, lat 23.8440-23.8505) ===")
    tsr = [
        b for b in buildings
        if b["centroid"][1] >= 91.4308 and 23.8440 <= b["centroid"][0] <= 23.8505
    ]
    print(f"  Found {len(tsr)} OSM buildings in TSR Camp zone:")
    for b in sorted(tsr, key=lambda x: (x["centroid"][0], x["centroid"][1])):
        print(f"    {b['osm_id']:12s} area={b['area_m2']:6.0f}m2 latlon=({b['centroid'][0]:.5f},{b['centroid'][1]:.5f}) cur={b['name']!r}")

    print("\n=== NORTHERN HOSTEL CLUSTER (lat 23.8430-23.8465, lon 91.4198-91.4268) ===")
    hostel_c = [
        b for b in buildings
        if 23.8430 <= b["centroid"][0] <= 23.8465 and 91.4198 <= b["centroid"][1] <= 91.4268
    ]
    for b in sorted(hostel_c, key=lambda x: -x["area_m2"]):
        print(f"    {b['osm_id']:12s} area={b['area_m2']:6.0f}m2 latlon=({b['centroid'][0]:.5f},{b['centroid'][1]:.5f}) cur={b['name']!r}")

    print("\n=== ACADEMIC CORE (lat 23.8398-23.8425, lon 91.4198-91.4228) ===")
    acad_c = [
        b for b in buildings
        if 23.8398 <= b["centroid"][0] <= 23.8425 and 91.4198 <= b["centroid"][1] <= 91.4228
    ]
    for b in sorted(acad_c, key=lambda x: -x["area_m2"]):
        print(f"    {b['osm_id']:12s} area={b['area_m2']:6.0f}m2 latlon=({b['centroid'][0]:.5f},{b['centroid'][1]:.5f}) cur={b['name']!r}")

    print("\n=== GATE 2 MARKET STRIP BUILDINGS (lon 91.4140-91.4182, lat 23.8408-23.8448) ===")
    g2 = [
        b for b in buildings
        if 91.4140 <= b["centroid"][1] <= 91.4182 and 23.8408 <= b["centroid"][0] <= 23.8448
    ]
    print(f"  Found {len(g2)} OSM buildings in Gate 2 strip:")
    for b in sorted(g2, key=lambda x: (x["centroid"][0], x["centroid"][1])):
        print(f"    {b['osm_id']:12s} area={b['area_m2']:6.0f}m2 latlon=({b['centroid'][0]:.5f},{b['centroid'][1]:.5f}) cur={b['name']!r}")


if __name__ == "__main__":
    main()
