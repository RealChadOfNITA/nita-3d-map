"""Match all newly discovered Google Maps Satellite POIs against expanded OSM buildings."""

from __future__ import annotations

import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FEATURES = json.loads((ROOT / "data" / "campus_features.json").read_text(encoding="utf-8"))
OVERRIDES = json.loads((ROOT / "nita-map-vgpu" / "src" / "data" / "campus_overrides.json").read_text(encoding="utf-8"))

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


NEW_POIS = [
    ("Knowledge Park", 23.840909, 91.421407),
    ("KV NIT Agartala / Old Math Dept", 23.8429697, 91.4190146),
    ("Dept Of Mathematics (East wing KV)", 23.8429997, 91.4193861),
    ("SBI NITA (KV N annex)", 23.843430, 91.419140),
    ("KV Old Sheds", 23.842343, 91.418453),
    ("India Post NIT Agartala", 23.843550, 91.419288),
    ("M.Sc. Building / C-DAC Lab", 23.841155, 91.420730),
    ("Fine Arts Club / AB2", 23.84064, 91.42103),
    ("PNB Building / ATM", 23.841290, 91.422038),
    ("Maa Cafeteria / Virtual Classroom", 23.840890, 91.422240),
    ("NITA MahaDev Mandir", 23.841690, 91.422270),
    ("Canara Bank ATM", 23.842190, 91.422167),
    ("M.Tech Building", 23.841190, 91.420140),
    ("Laser Lab", 23.84102, 91.42008),
    ("Rahul Canteen", 23.840892, 91.420440),
    ("New Building", 23.840661, 91.420292),
    ("HOD Production / T&P", 23.840507, 91.420738),
    ("NIDHI iTBI / NIT Canteen", 23.839961, 91.421079),
    ("NIT Canteen South Shed", 23.839635, 91.421031),
    ("Old Central Library / NITA Canteen", 23.839819, 91.420454),
    ("SOM Building / Civil Engg", 23.842804, 91.422517),
    ("B. J Square (Zone P Clover)", 23.841770, 91.423741),
    ("B. J Square NW", 23.841957, 91.423076),
    ("Central Library NW annex", 23.841463, 91.424062),
    ("Dept of Management (MHSS)", 23.8414305, 91.4246654),
    ("SAINA CANTEEN", 23.840212, 91.423461),
    ("Circular Radial Garden", 23.840227, 91.423858),
    ("ECE East Shed", 23.839214, 91.423560),
    ("Civil Workshop", 23.838442, 91.423365),
    ("Civil Workshop Vaults", 23.838116, 91.423510),
    ("Power House Nita", 23.839506, 91.424697),
    ("Boys Dining Block (Aryabhatta)", 23.844493, 91.421983),
    ("Aryabhatta Supervisor Office", 23.844484, 91.421511),
    ("Canara Bank - Jirania (Aryabhatta SW)", 23.844160, 91.420368),
    ("Ganesh Temple (RNT SW)", 23.845298, 91.424450),
    ("RNT Center Courtyard", 23.845607, 91.424829),
    ("RNT Central Mess", 23.845338, 91.424964),
    ("RNT Block 4", 23.845509, 91.425849),
    ("RNT ENE Wing", 23.845804, 91.426653),
    ("1000 KVA Txr DT-11", 23.846098, 91.426439),
    ("Old Type 3 Quarter", 23.846785, 91.427351),
    ("Mannu Mess", 23.847153, 91.427834),
    ("Gargi West Solar", 23.844755, 91.428189),
    ("Gargi NE Wing", 23.844794, 91.428876),
    ("Gargi SE Wing", 23.844328, 91.428929),
    ("Gargi SW Annex", 23.843936, 91.428393),
    ("NIT Mandir", 23.844618, 91.427298),
    ("Health Centre New Solar", 23.842574, 91.425162),
    ("Amul Parlour", 23.843538, 91.426354),
    ("500 KVA Txr DT-13", 23.843313, 91.425882),
    ("Old Guest House", 23.842989, 91.426274),
    ("Hostel Shed (near Old GH)", 23.84290, 91.42578),
    ("Quarters 1", 23.845653, 91.429895),
    ("Quarters 2", 23.845996, 91.430404),
    ("Ganga Residential", 23.845422, 91.430324),
    ("LAB DEBBARMA", 23.848470, 91.429600),
    ("Welcome Sizzler", 23.849306, 91.4309653),
    ("Ayesha Juice Parlour", 23.8424674, 91.4177972),
    ("TSR Overhead Water Tower", 23.844951, 91.432270),
    ("TSR South Building", 23.843307, 91.432571),
    ("TSR Twin Villa", 23.846862, 91.430693),
    ("TSR West Barracks", 23.845368, 91.431900),
    ("TSR Central Hall", 23.845491, 91.432678),
    ("TSR HQ", 23.845123, 91.433617),
    ("TSR Zigzag Barracks", 23.847549, 91.433483),
    ("TSR Courtyard Barracks", 23.846813, 91.433215),
    ("Gym Khana (Visvesvaraya N)", 23.84186, 91.42183),
    ("Guest House area check", 23.84115, 91.42774),
]

ov = OVERRIDES.get("building_overrides", {})
buildings = FEATURES["buildings"]

for name, lat, lon in NEW_POIS:
    ranked = []
    for b in buildings:
        inside = point_in_ring(lat, lon, b["outer"])
        dc = dist_m((lat, lon), (b["centroid"][0], b["centroid"][1]))
        de = 0.0 if inside else min(dist_m((lat, lon), (p[0], p[1])) for p in b["outer"])
        ranked.append((0 if inside else 1, de, dc, b))
    ranked.sort(key=lambda x: (x[0], x[1], x[2]))
    ins, de, dc, best = ranked[0]
    cur = ov.get(best["osm_id"], {}).get("display_name") or best.get("name") or "(unnamed)"
    tag = "INSIDE" if ins == 0 else f"edge={de:4.1f}m"
    print(f"{name:38s} -> {best['osm_id']:12s} {tag:11s} dc={dc:5.1f}m area={best['area_m2']:6.0f}m2 cur={cur}")
