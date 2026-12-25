"""Shared configuration, projection math, palette, and naming helpers."""

from __future__ import annotations

import math
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_PATH = ROOT / "data" / "campus_features.json"
OUTPUT_DIR = ROOT / "output"
PREVIEW_DIR = OUTPUT_DIR / "previews"
BLEND_PATH = OUTPUT_DIR / "nita_campus.blend"
GLB_PATH = OUTPUT_DIR / "nita_campus.glb"
LOCATIONS_JSON_PATH = OUTPUT_DIR / "locations_3d.json"

# Projection origin centered on NIT Agartala (matches Google Earth & OSM fetch)
ORIGIN_LAT = 23.8418
ORIGIN_LON = 91.4238
METERS_PER_DEG_LAT = 110540.0
METERS_PER_DEG_LON = 111320.0 * math.cos(math.radians(ORIGIN_LAT))

# Vertical layering heights (meters) — generous separation for zero z-fighting
# in both Blender EEVEE and WebGL/WebGPU depth buffers at campus distances
Z_BASEPLATE_BOTTOM = -36.0
Z_BASEPLATE_TOP = 0.0
Z_CAMPUS_LAWN = 0.22
Z_GREEN_AREA = 0.30
Z_WATER_SURFACE = 0.28
Z_SPORTS_FIELD = 0.36
Z_BUILDING_PLAZA = 0.32

ROAD_STYLES: dict[str, dict[str, float | str]] = {
    "tertiary": {"width": 9.5, "z": 0.68, "stripe": True, "mat": "road_main"},
    "secondary": {"width": 9.5, "z": 0.68, "stripe": True, "mat": "road_main"},
    "primary": {"width": 11.0, "z": 0.72, "stripe": True, "mat": "road_main"},
    "unclassified": {"width": 7.2, "z": 0.58, "stripe": False, "mat": "road_secondary"},
    "residential": {"width": 5.8, "z": 0.52, "stripe": False, "mat": "road_secondary"},
    "service": {"width": 4.4, "z": 0.46, "stripe": False, "mat": "road_service"},
    "track": {"width": 3.6, "z": 0.42, "stripe": False, "mat": "road_path"},
    "path": {"width": 2.4, "z": 0.38, "stripe": False, "mat": "road_path"},
    "footway": {"width": 2.4, "z": 0.38, "stripe": False, "mat": "road_path"},
}

# Stylized insti.app-inspired color palette (sRGB hex)
CATEGORY_PALETTE: dict[str, dict[str, str]] = {
    "academics": {
        "wall": "#F5E4CA",     # warm sunlit cream
        "trim": "#C95B3D",     # crisp terracotta accent
        "roof": "#DFC29B",     # warm sandstone roof
        "plinth": "#7F6D5E",   # grounded warm stone
    },
    "hostels": {
        "wall": "#CFE3EE",     # crisp pale sky-teal
        "trim": "#2D7399",     # rich slate-blue
        "roof": "#8FB8CC",     # cool blue-teal roof
        "plinth": "#546E7A",
    },
    "sports": {
        "wall": "#FAE6D8",     # warm ivory
        "trim": "#E86343",     # vibrant coral
        "roof": "#2FA3A3",     # crisp turquoise
        "plinth": "#6E6762",
    },
    "food_canteen": {
        "wall": "#FCEBC0",     # warm butter cream
        "trim": "#DC8B1E",     # rich amber / mustard
        "roof": "#E3BA5E",
        "plinth": "#786855",
    },
    "admin": {
        "wall": "#F0E2D0",     # clean sandstone
        "trim": "#8E2E42",     # rich burgundy
        "roof": "#C7AB8C",
        "plinth": "#645B56",
    },
    "medical": {
        "wall": "#F6FCFA",     # crisp clinical white
        "trim": "#239B87",     # fresh mint-teal
        "roof": "#C2E3DC",
        "plinth": "#6F837E",
    },
    "residential": {
        "wall": "#E3E7D8",     # soft sage cream
        "trim": "#6B8260",     # richer olive-sage
        "roof": "#BDC4AE",
        "plinth": "#6D7166",
    },
    "other": {
        "wall": "#E7E2DA",     # neutral warm stone
        "trim": "#9C9488",     # clean taupe-grey
        "roof": "#CDC6BA",
        "plinth": "#7D776E",
    },
}

ENVIRONMENT_COLORS = {
    "baseplate_side": "#DDD5C6",
    "baseplate_rim": "#EFEAE0",
    "outer_ground": "#C2D4A9",
    "campus_lawn": "#78B55B",
    "campus_border": "#ECE4D5",
    "green_forest": "#559143",
    "green_grass": "#6FA954",
    "water": "#4B9EC2",
    "sports_turf": "#4DA35D",
    "sports_line": "#F5F5F0",
    "plaza": "#DCD3C4",
    "road_main": "#424A54",
    "road_secondary": "#59626C",
    "road_service": "#757E88",
    "road_path": "#D1C4AC",
    "road_stripe": "#F4CC5A",
    "window_glass": "#4A647A",
    "tree_trunk": "#704F38",
    "tree_leaf_1": "#3F8241",
    "tree_leaf_2": "#58A04E",
    "tree_leaf_3": "#326B38",
    "tree_leaf_accent": "#76B859",
}

LEVEL_HEIGHT_M = 3.4
DEFAULT_LEVELS_BY_CATEGORY = {
    "academics": 4.0,
    "hostels": 4.0,
    "sports": 2.8,
    "food_canteen": 1.8,
    "admin": 3.5,
    "medical": 2.0,
    "residential": 2.0,
    "other": 2.0,
}

# Sanity cap when OSM tags have obvious level typos without explicit height_m
MAX_INFERRED_LEVELS = 7.0


def hex_to_linear_rgba(hex_str: str, alpha: float = 1.0) -> tuple[float, float, float, float]:
    """Convert sRGB hex string to Blender linear RGBA."""
    h = hex_str.lstrip("#")
    srgb = [int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4)]

    def to_linear(c: float) -> float:
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    return (to_linear(srgb[0]), to_linear(srgb[1]), to_linear(srgb[2]), alpha)


def latlon_to_xy(lat: float, lon: float) -> tuple[float, float]:
    """Project WGS84 [lat, lon] to local meters (X East, Y North)."""
    return (
        (lon - ORIGIN_LON) * METERS_PER_DEG_LON,
        (lat - ORIGIN_LAT) * METERS_PER_DEG_LAT,
    )


def blender_to_gltf_xyz(x: float, y: float, z: float) -> list[float]:
    """Convert Blender Z-up (x, y, z) to standard glTF Y-up (x, z, -y)."""
    return [round(x, 3), round(z, 3), round(-y, 3)]


def slugify_name(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_")
    slug = re.sub(r"_+", "_", slug)
    return slug[:48] or "building"
