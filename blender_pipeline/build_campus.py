"""Headless Blender entrypoint to build NIT Agartala stylized 3D campus map.

Usage:
    blender --background --python blender_pipeline/build_campus.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

PIPELINE_DIR = Path(__file__).resolve().parent
if str(PIPELINE_DIR) not in sys.path:
    sys.path.insert(0, str(PIPELINE_DIR))

import bpy

from buildings import build_buildings
from config import DATA_PATH
from foliage import scatter_trees
from geo import ring_to_xy
from lighting_and_export import (
    create_cameras,
    export_blend_and_glb,
    export_locations_json,
    render_previews,
    setup_lighting_and_world,
)
from scene_builder import (
    build_baseplate,
    build_campus_lawn,
    build_roads,
    build_water_and_sports_and_green,
    clear_material_cache,
    get_collection,
)


def reset_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    clear_material_cache()


def compute_scene_bounds(data: dict) -> tuple[float, float, float, float]:
    xs: list[float] = []
    ys: list[float] = []

    def add_ring(latlons: list[list[float]]) -> None:
        for x, y in ring_to_xy(latlons):
            xs.append(x)
            ys.append(y)

    for bnd in data.get("campus_boundaries") or []:
        add_ring(bnd.get("outer") or [])
    for b in data.get("buildings") or []:
        add_ring(b.get("outer") or [])

    if not xs or not ys:
        return (-900.0, -900.0, 900.0, 900.0)

    pad = 85.0
    return (min(xs) - pad, min(ys) - pad, max(xs) + pad, max(ys) + pad)


def compute_mesh_stats() -> dict:
    total_verts = 0
    total_tris = 0
    mesh_objs = [o for o in bpy.data.objects if o.type == "MESH"]
    for obj in mesh_objs:
        me = obj.data
        total_verts += len(me.vertices)
        total_tris += sum(max(0, len(p.vertices) - 2) for p in me.polygons)
    unique_meshes = {o.data.name for o in mesh_objs}
    return {
        "total_objects": len(bpy.data.objects),
        "mesh_objects": len(mesh_objs),
        "unique_meshes": len(unique_meshes),
        "total_verts_instanced": total_verts,
        "total_tris_instanced": total_tris,
    }


def main() -> None:
    if not DATA_PATH.exists():
        raise FileNotFoundError(f"Missing {DATA_PATH}. Run scripts/fetch_osm.py first.")

    data = json.loads(DATA_PATH.read_text(encoding="utf-8"))
    reset_scene()

    env_coll = get_collection("Environment")
    bldg_coll = get_collection("Buildings")
    foliage_coll = get_collection("Foliage")
    rig_coll = get_collection("LightingAndCameras")

    bounds = compute_scene_bounds(data)
    xmin, ymin, xmax, ymax = bounds
    campus_center = ((xmin + xmax) * 0.5, (ymin + ymax) * 0.5)
    campus_span = max(xmax - xmin, ymax - ymin)

    print(f"[build] Bounds X=[{xmin:.1f}, {xmax:.1f}] Y=[{ymin:.1f}, {ymax:.1f}] span={campus_span:.1f}m")

    # 1. Ground diorama baseplate & real campus boundary lawn
    build_baseplate(bounds, env_coll)
    campus_lawns = build_campus_lawn(data.get("campus_boundaries") or [], env_coll)
    build_water_and_sports_and_green(
        data.get("water_areas") or [],
        data.get("sports_areas") or [],
        data.get("green_areas") or [],
        env_coll,
    )

    # 2. Layered roads & footpaths (clipped flush to baseplate edge)
    road_records = build_roads(data.get("roads") or [], bounds, env_coll)

    # 3. Stylized 3D buildings (separate BLDG_* objects)
    buildings_meta, footprints = build_buildings(data.get("buildings") or [], bldg_coll, env_coll)

    # 4. Instanced low-poly trees scattered safely off buildings/roads
    tree_count = scatter_trees(
        bounds,
        campus_lawns,
        footprints,
        road_records,
        foliage_coll,
        seed=42,
        max_trees=1350,
    )

    # Focus closeup camera on average center of named academic/admin buildings
    acad_pts = [
        (b["position_blender"][0], b["position_blender"][1])
        for b in buildings_meta
        if b["is_named"] and b["category"] in {"academics", "admin"}
    ]
    if acad_pts:
        acad_center = (
            sum(p[0] for p in acad_pts) / len(acad_pts),
            sum(p[1] for p in acad_pts) / len(acad_pts),
        )
    else:
        acad_center = campus_center

    setup_lighting_and_world(rig_coll)
    cams = create_cameras(campus_center, campus_span, acad_center, rig_coll)

    stats = compute_mesh_stats()
    stats["buildings_built"] = len(buildings_meta)
    stats["buildings_named"] = sum(1 for b in buildings_meta if b["is_named"])
    stats["trees_instanced"] = tree_count
    stats["roads_built"] = len(road_records)
    stats["campus_boundary_polygons"] = len(campus_lawns)
    stats["render_engine"] = bpy.context.scene.render.engine

    # 5. Export .blend, Draco .glb, and locations_3d.json
    export_info = export_blend_and_glb()
    stats.update(export_info)
    loc_path = export_locations_json(
        buildings_meta,
        data.get("unmatched_named_nodes") or [],
        stats,
    )
    stats["locations_json_path"] = str(loc_path)

    # 6. Render verification previews
    previews = render_previews(cams)
    stats["previews"] = previews

    print("\n=== BUILD & VERIFICATION SUMMARY ===")
    print(json.dumps(stats, indent=2))


if __name__ == "__main__":
    main()
