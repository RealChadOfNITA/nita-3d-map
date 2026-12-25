"""Stylized 3D building builder with roof parapets, trims, bevels, and deterministic naming."""

from __future__ import annotations

import math

import bmesh
import bpy
from mathutils import Vector
from mathutils.geometry import tessellate_polygon

from config import (
    CATEGORY_PALETTE,
    DEFAULT_LEVELS_BY_CATEGORY,
    ENVIRONMENT_COLORS,
    LEVEL_HEIGHT_M,
    MAX_INFERRED_LEVELS,
    Z_BUILDING_PLAZA,
    blender_to_gltf_xyz,
    slugify_name,
)
from geo import (
    dominant_edge_angle,
    ensure_ccw,
    ensure_cw,
    make_rectangle_at,
    offset_ring_inset,
    point_in_ring,
    polygon_centroid,
    ring_bbox,
    ring_to_xy,
)
from scene_builder import get_material, link_object


def resolve_building_height(b: dict) -> tuple[float, float, str]:
    """Return (height_m, levels, height_source)."""
    cat = b.get("category", "other")
    area = float(b.get("area_m2") or 100.0)
    explicit_h = b.get("height_m")
    explicit_lvl = b.get("levels")

    if explicit_h is not None:
        h = max(3.5, min(36.0, float(explicit_h)))
        return round(h, 2), round(h / LEVEL_HEIGHT_M, 1), "osm_height"

    if explicit_lvl is not None:
        raw_lvl = float(explicit_lvl)
        if raw_lvl > MAX_INFERRED_LEVELS:
            # Known OSM quirk (e.g. Gargi Girls Hostel tagged building:levels=15)
            capped_lvl = 5.0
            return round(capped_lvl * LEVEL_HEIGHT_M, 2), capped_lvl, f"osm_levels_capped({raw_lvl})"
        h = max(3.5, raw_lvl * LEVEL_HEIGHT_M)
        return round(h, 2), raw_lvl, "osm_levels"

    # Sensible stylized defaults by category & footprint size
    if cat == "other":
        if area < 80:
            lvl = 1.1
        elif area < 250:
            lvl = 1.8
        elif area < 650:
            lvl = 2.6
        elif area < 1200:
            lvl = 3.2
        else:
            lvl = 4.0
        return round(lvl * LEVEL_HEIGHT_M, 2), lvl, "area_default"

    if cat == "food_canteen" and area > 1000:
        lvl = 2.8
    elif cat == "hostels" and area > 1800:
        lvl = 5.0
    elif cat == "academics" and area < 350:
        lvl = 2.6
    else:
        lvl = DEFAULT_LEVELS_BY_CATEGORY.get(cat, 2.0)

    return round(lvl * LEVEL_HEIGHT_M, 2), lvl, "category_default"


def _add_prism(
    bm: bmesh.types.BMesh,
    outer_ccw: list[tuple[float, float]],
    inners_cw: list[list[tuple[float, float]]],
    z0: float,
    z1: float,
    mat_top: int,
    mat_side: int,
    add_bottom: bool = False,
    mat_bottom: int = 0,
) -> list[bmesh.types.BMEdge]:
    loops_2d = [[Vector((x, y)) for x, y in outer_ccw]]
    flat = list(outer_ccw)
    for inn in inners_cw:
        loops_2d.append([Vector((x, y)) for x, y in inn])
        flat.extend(inn)

    tris = tessellate_polygon(loops_2d)
    if not tris:
        return []

    v_top = [bm.verts.new((x, y, z1)) for x, y in flat]
    v_bot = [bm.verts.new((x, y, z0)) for x, y in flat]

    for a, b, c in tris:
        if len({a, b, c}) < 3:
            continue
        try:
            f = bm.faces.new((v_top[a], v_top[b], v_top[c]))
            f.material_index = mat_top
        except ValueError:
            pass
        if add_bottom:
            try:
                fb = bm.faces.new((v_bot[a], v_bot[c], v_bot[b]))
                fb.material_index = mat_bottom
            except ValueError:
                pass

    side_top_edges: list[bmesh.types.BMEdge] = []
    offset = 0
    for ring in [outer_ccw, *inners_cw]:
        n = len(ring)
        for i in range(n):
            j = (i + 1) % n
            i0 = offset + i
            i1 = offset + j
            try:
                f = bm.faces.new((v_bot[i0], v_bot[i1], v_top[i1], v_top[i0]))
                f.material_index = mat_side
                for e in f.edges:
                    if v_top[i0] in e.verts and v_top[i1] in e.verts:
                        side_top_edges.append(e)
            except ValueError:
                pass
        offset += n
    return side_top_edges


def _add_parapet_ring(
    bm: bmesh.types.BMesh,
    outer_ccw: list[tuple[float, float]],
    z0: float,
    z1: float,
    thickness: float,
    mat_idx: int,
) -> None:
    inner = offset_ring_inset(outer_ccw, thickness)
    if not inner or len(inner) != len(outer_ccw):
        return
    inner_cw = ensure_cw(inner)
    _add_prism(bm, outer_ccw, [inner_cw], z0, z1, mat_top=mat_idx, mat_side=mat_idx)


def _category_materials(category: str) -> list[bpy.types.Material]:
    pal = CATEGORY_PALETTE.get(category, CATEGORY_PALETTE["other"])
    return [
        get_material(f"MAT_BLDG_{category}_Wall", pal["wall"], roughness=0.72),
        get_material(f"MAT_BLDG_{category}_Trim", pal["trim"], roughness=0.55),
        get_material(f"MAT_BLDG_{category}_Roof", pal["roof"], roughness=0.78),
        get_material(f"MAT_BLDG_{category}_Plinth", pal["plinth"], roughness=0.84),
        get_material("MAT_BLDG_WindowGlass", ENVIRONMENT_COLORS["window_glass"], roughness=0.25, specular=0.65),
    ]


def build_buildings(
    buildings: list[dict],
    coll: bpy.types.Collection,
    plaza_coll: bpy.types.Collection,
) -> tuple[list[dict], list[tuple[list[tuple[float, float]], tuple[float, float, float, float]]]]:
    """Build separate BLDG_* objects and return (metadata_list, collision_footprints)."""
    used_names: dict[str, int] = {}
    metadata: list[dict] = []
    footprints: list[tuple[list[tuple[float, float]], tuple[float, float, float, float]]] = []
    bm_plaza = bmesh.new()

    for b in buildings:
        outer_xy = ring_to_xy(b.get("outer") or [])
        if len(outer_xy) < 3:
            continue
        outer_ccw = ensure_ccw(outer_xy)
        inners_cw = [ensure_cw(r) for r in (ring_to_xy(inn) for inn in (b.get("inners") or [])) if len(r) >= 3]

        area = float(b.get("area_m2") or 100.0)
        cat = b.get("category", "other")
        display_name = (b.get("name") or "").strip()
        height_m, levels, h_source = resolve_building_height(b)

        # Deterministic object name: BLDG_<slug> for named, BLDG_unnamed_<osm_id> for unnamed
        if display_name:
            base = f"BLDG_{slugify_name(display_name)}"
        else:
            base = f"BLDG_unnamed_{b['osm_id']}"
        count = used_names.get(base, 0)
        used_names[base] = count + 1
        mesh_name = base if count == 0 else f"{base}_{count + 1}"

        # Center mesh vertices around building centroid (so object origin = building center at z=0!)
        cx, cy = polygon_centroid(outer_ccw)
        local_outer = [(x - cx, y - cy) for x, y in outer_ccw]
        local_inners = [[(x - cx, y - cy) for x, y in inn] for inn in inners_cw]

        bm = bmesh.new()
        plinth_top = 0.85 if height_m >= 5.5 else 0.45
        cornice_h = 0.45 if height_m >= 5.5 else 0.25
        parapet_h = 0.78 if height_m >= 6.0 else 0.35
        parapet_t = 0.55 if area >= 250 else 0.35

        # Material slots: 0=Wall, 1=Trim, 2=Roof, 3=Plinth
        # 1. Grounded plinth skirt (sinks below z=0 to avoid floating/flicker)
        _add_prism(bm, local_outer, local_inners, -0.35, plinth_top, mat_top=3, mat_side=3)

        # 2. Main facade volume
        body_top = max(plinth_top + 1.0, height_m - cornice_h)
        _add_prism(bm, local_outer, local_inners, plinth_top, body_top, mat_top=2, mat_side=0)

        # 3. Slight overhanging roof cornice band (trim color)
        overhang = offset_ring_inset(local_outer, -0.45 if area >= 150 else -0.22)
        if not overhang or len(overhang) != len(local_outer):
            overhang = local_outer
        overhang_ccw = ensure_ccw(overhang)
        cornice_edges = _add_prism(
            bm, overhang_ccw, local_inners, body_top, height_m, mat_top=2, mat_side=1
        )

        # 4. Raised parapet rim (trim color) for miniature crisp silhouette
        if area >= 60:
            _add_parapet_ring(bm, overhang_ccw, height_m, height_m + parapet_h, parapet_t, mat_idx=1)

        # 5. Subtle horizontal window ribbons per floor on named multi-story buildings
        if display_name and body_top - plinth_top >= 5.2 and area >= 250:
            n_floors = max(1, min(6, int(round((body_top - plinth_top) / LEVEL_HEIGHT_M))))
            floor_h = (body_top - plinth_top) / n_floors
            win_outer = offset_ring_inset(local_outer, -0.10)
            if win_outer and len(win_outer) == len(local_outer):
                win_ccw = ensure_ccw(win_outer)
                for fl in range(n_floors):
                    wz0 = plinth_top + fl * floor_h + floor_h * 0.34
                    wz1 = wz0 + min(1.2, floor_h * 0.36)
                    if wz1 < body_top - 0.35:
                        _add_prism(bm, win_ccw, local_inners, wz0, wz1, mat_top=0, mat_side=4)

        # 5b. Crisp mid-height architectural trim belt on taller named buildings (4+ levels)
        if display_name and levels >= 4.0 and body_top - plinth_top > 9.0:
            band_z = plinth_top + (body_top - plinth_top) * 0.50
            band_outer = offset_ring_inset(local_outer, -0.32)
            if band_outer and len(band_outer) == len(local_outer):
                _add_prism(bm, ensure_ccw(band_outer), local_inners, band_z, band_z + 0.34, mat_top=1, mat_side=1)

        # 6. Rooftop architectural penthouse / skylight box on large named buildings
        if display_name and area >= 850 and height_m >= 8.0 and not local_inners:
            ang = dominant_edge_angle(local_outer)
            pw = min(14.0, max(5.5, math.sqrt(area) * 0.22))
            pd = min(10.0, max(4.5, math.sqrt(area) * 0.16))
            ph = min(3.2, max(1.8, height_m * 0.18))
            p_rect = make_rectangle_at(0.0, 0.0, pw, pd, ang)
            # Only place if all corners lie safely inside footprint
            if all(point_in_ring(px, py, local_outer) for px, py in p_rect):
                _add_prism(bm, ensure_ccw(p_rect), [], height_m, height_m + ph, mat_top=2, mat_side=0)
                _add_parapet_ring(bm, ensure_ccw(p_rect), height_m + ph, height_m + ph + 0.35, 0.3, mat_idx=1)

        # Soft bevel on cornice/upper edges for crisp sunlight highlights
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        if cornice_edges:
            valid_edges = [e for e in cornice_edges if e.is_valid]
            if valid_edges:
                bmesh.ops.bevel(
                    bm,
                    geom=valid_edges,
                    offset=0.14,
                    segments=1,
                    profile=0.5,
                    affect="EDGES",
                    clamp_overlap=True,
                )
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

        mesh = bpy.data.meshes.new(mesh_name)
        bm.to_mesh(mesh)
        bm.free()

        obj = bpy.data.objects.new(mesh_name, mesh)
        obj.location = (cx, cy, 0.0)
        for mat in _category_materials(cat):
            obj.data.materials.append(mat)
        # Attach custom properties for downstream Blender inspection
        obj["osm_id"] = str(b["osm_id"])
        obj["category"] = cat
        obj["display_name"] = display_name or f"Building {b['osm_id']}"
        obj["height_m"] = height_m
        link_object(obj, coll)

        # Subtle plaza apron under named major academic/admin/medical/sports/food buildings
        if display_name and cat in {"academics", "admin", "medical", "sports", "food_canteen"} and area >= 300:
            apron = offset_ring_inset(outer_ccw, -3.2)
            if apron and len(apron) == len(outer_ccw):
                _add_prism(bm_plaza, ensure_ccw(apron), [], -0.05, Z_BUILDING_PLAZA, mat_top=0, mat_side=0)

        bbox = ring_bbox(outer_ccw)
        footprints.append((outer_ccw, bbox))

        metadata.append(
            {
                "mesh_name": mesh_name,
                "display_name": display_name or None,
                "osm_id": b["osm_id"],
                "category": cat,
                "is_named": bool(display_name),
                "lat": b["centroid"][0],
                "lon": b["centroid"][1],
                "position_blender": [round(cx, 3), round(cy, 3), round(height_m * 0.5, 3)],
                "position_gltf": blender_to_gltf_xyz(cx, cy, height_m * 0.5),
                "base_position_gltf": blender_to_gltf_xyz(cx, cy, 0.0),
                "area_m2": round(area, 2),
                "height_m": height_m,
                "levels": levels,
                "height_source": h_source,
                "bounds_blender": {
                    "min_x": round(bbox[0], 2),
                    "min_y": round(bbox[1], 2),
                    "max_x": round(bbox[2], 2),
                    "max_y": round(bbox[3], 2),
                    "max_z": round(height_m + parapet_h, 2),
                },
            }
        )

    if bm_plaza.faces:
        bmesh.ops.recalc_face_normals(bm_plaza, faces=bm_plaza.faces)
        mesh_p = bpy.data.meshes.new("ENV_BuildingPlazas")
        bm_plaza.to_mesh(mesh_p)
        bm_plaza.free()
        obj_p = bpy.data.objects.new("ENV_BuildingPlazas", mesh_p)
        obj_p.data.materials.append(get_material("MAT_Plaza", ENVIRONMENT_COLORS["plaza"], roughness=0.84))
        link_object(obj_p, plaza_coll)
    else:
        bm_plaza.free()

    return metadata, footprints
