"""Material factory and environment/terrain/road builders."""

from __future__ import annotations

import math

import bmesh
import bpy
from mathutils import Vector
from mathutils.geometry import tessellate_polygon

from config import (
    ENVIRONMENT_COLORS,
    ROAD_STYLES,
    Z_BASEPLATE_BOTTOM,
    Z_BASEPLATE_TOP,
    Z_CAMPUS_LAWN,
    Z_GREEN_AREA,
    Z_SPORTS_FIELD,
    Z_WATER_SURFACE,
    hex_to_linear_rgba,
)
from geo import clip_polyline_to_rect, ensure_ccw, ensure_cw, ring_to_xy

_MAT_CACHE: dict[str, bpy.types.Material] = {}


def clear_material_cache() -> None:
    _MAT_CACHE.clear()


def get_material(
    name: str,
    hex_color: str,
    roughness: float = 0.72,
    metallic: float = 0.0,
    coat_weight: float = 0.0,
    specular: float = 0.35,
) -> bpy.types.Material:
    if name in _MAT_CACHE and _MAT_CACHE[name].name in bpy.data.materials:
        return _MAT_CACHE[name]
    existing = bpy.data.materials.get(name)
    if existing:
        _MAT_CACHE[name] = existing
        return existing

    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = hex_to_linear_rgba(hex_color)
        bsdf.inputs["Roughness"].default_value = roughness
        bsdf.inputs["Metallic"].default_value = metallic
        if "Specular IOR Level" in bsdf.inputs:
            bsdf.inputs["Specular IOR Level"].default_value = specular
        if "Coat Weight" in bsdf.inputs and coat_weight > 0:
            bsdf.inputs["Coat Weight"].default_value = coat_weight
    mat.diffuse_color = hex_to_linear_rgba(hex_color)
    _MAT_CACHE[name] = mat
    return mat


def get_collection(name: str, parent: bpy.types.Collection | None = None) -> bpy.types.Collection:
    coll = bpy.data.collections.get(name)
    if coll is None:
        coll = bpy.data.collections.new(name)
        target = parent if parent else bpy.context.scene.collection
        target.children.link(coll)
    return coll


def link_object(obj: bpy.types.Object, coll: bpy.types.Collection) -> None:
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    coll.objects.link(obj)


def _extrude_polygon_into_bm(
    bm: bmesh.types.BMesh,
    outer_xy: list[tuple[float, float]],
    inners_xy: list[list[tuple[float, float]]],
    z_bottom: float,
    z_top: float,
    mat_top: int = 0,
    mat_side: int = 0,
) -> None:
    outer = ensure_ccw(outer_xy)
    if len(outer) < 3:
        return
    inners = [ensure_cw(r) for r in inners_xy if len(r) >= 3]

    loops_2d = [[Vector((x, y)) for x, y in outer]]
    flat_xy = list(outer)
    for inn in inners:
        loops_2d.append([Vector((x, y)) for x, y in inn])
        flat_xy.extend(inn)

    tris = tessellate_polygon(loops_2d)
    if not tris:
        return

    top_verts = [bm.verts.new((x, y, z_top)) for x, y in flat_xy]
    bot_verts = [bm.verts.new((x, y, z_bottom)) for x, y in flat_xy]

    for a, b, c in tris:
        va, vb, vc = top_verts[a], top_verts[b], top_verts[c]
        if va == vb or vb == vc or va == vc:
            continue
        try:
            f = bm.faces.new((va, vb, vc))
            f.material_index = mat_top
        except ValueError:
            pass

    # Side walls for outer + inner loops
    offset = 0
    for ring in [outer, *inners]:
        n = len(ring)
        for i in range(n):
            j = (i + 1) % n
            i0 = offset + i
            i1 = offset + j
            try:
                f = bm.faces.new((bot_verts[i0], bot_verts[i1], top_verts[i1], top_verts[i0]))
                f.material_index = mat_side
            except ValueError:
                pass
        offset += n


def build_baseplate(
    bounds: tuple[float, float, float, float],
    coll: bpy.types.Collection,
) -> bpy.types.Object:
    """Create a beveled diorama baseplate slab + soft outer ground."""
    xmin, ymin, xmax, ymax = bounds
    mesh = bpy.data.meshes.new("ENV_Baseplate")
    bm = bmesh.new()

    # Main slab
    corners = [(xmin, ymin), (xmax, ymin), (xmax, ymax), (xmin, ymax)]
    _extrude_polygon_into_bm(
        bm, corners, [], Z_BASEPLATE_BOTTOM, Z_BASEPLATE_TOP, mat_top=0, mat_side=1
    )

    # Crisp outer perimeter bevel ONLY (exclude interior top triangulation diagonal!)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    top_edges = [
        e for e in bm.edges
        if len(e.link_faces) == 2
        and any(f.normal.z > 0.9 for f in e.link_faces)
        and any(abs(f.normal.z) < 0.1 for f in e.link_faces)
    ]
    if top_edges:
        bmesh.ops.bevel(
            bm,
            geom=top_edges,
            offset=5.5,
            segments=2,
            profile=0.55,
            affect="EDGES",
            clamp_overlap=True,
        )

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new("ENV_Baseplate", mesh)
    obj.data.materials.append(get_material("MAT_OuterGround", ENVIRONMENT_COLORS["outer_ground"], roughness=0.88))
    obj.data.materials.append(get_material("MAT_BaseplateSide", ENVIRONMENT_COLORS["baseplate_side"], roughness=0.82))
    link_object(obj, coll)

    # Subtle stepped pedestal lip around bottom perimeter for miniature look
    rim_mesh = bpy.data.meshes.new("ENV_BaseplateRim")
    bm_r = bmesh.new()
    pad = 12.0
    rim_outer = [(xmin - pad, ymin - pad), (xmax + pad, ymin - pad), (xmax + pad, ymax + pad), (xmin - pad, ymax + pad)]
    _extrude_polygon_into_bm(
        bm_r, rim_outer, [], Z_BASEPLATE_BOTTOM - 10.0, Z_BASEPLATE_BOTTOM + 2.0, mat_top=0, mat_side=0
    )
    bmesh.ops.recalc_face_normals(bm_r, faces=bm_r.faces)
    bm_r.to_mesh(rim_mesh)
    bm_r.free()
    rim_obj = bpy.data.objects.new("ENV_BaseplateRim", rim_mesh)
    rim_obj.data.materials.append(get_material("MAT_BaseplateRim", ENVIRONMENT_COLORS["baseplate_rim"], roughness=0.78))
    link_object(rim_obj, coll)

    return obj


def build_campus_lawn(
    boundaries: list[dict],
    coll: bpy.types.Collection,
) -> list[list[tuple[float, float]]]:
    """Render real OSM campus boundary polygon as rich manicured lawn + crisp border."""
    lawn_rings: list[list[tuple[float, float]]] = []
    if not boundaries:
        return lawn_rings

    bm_lawn = bmesh.new()
    bm_border = bmesh.new()
    for bnd in boundaries:
        outer = ring_to_xy(bnd.get("outer") or [])
        if len(outer) < 3:
            continue
        inners = [ring_to_xy(r) for r in (bnd.get("inners") or [])]
        inners = [r for r in inners if len(r) >= 3]
        _extrude_polygon_into_bm(bm_lawn, outer, inners, -0.1, Z_CAMPUS_LAWN, mat_top=0, mat_side=0)
        lawn_rings.append(ensure_ccw(outer))

        # Subtle raised border strip tracing campus perimeter
        _append_polyline_ribbon(bm_border, outer + [outer[0]], width=3.2, z_bottom=0.0, z_top=Z_CAMPUS_LAWN + 0.04, mat_idx=0)

    bmesh.ops.recalc_face_normals(bm_lawn, faces=bm_lawn.faces)
    mesh_lawn = bpy.data.meshes.new("ENV_CampusLawn")
    bm_lawn.to_mesh(mesh_lawn)
    bm_lawn.free()
    obj_lawn = bpy.data.objects.new("ENV_CampusLawn", mesh_lawn)
    obj_lawn.data.materials.append(get_material("MAT_CampusLawn", ENVIRONMENT_COLORS["campus_lawn"], roughness=0.86))
    link_object(obj_lawn, coll)

    bmesh.ops.recalc_face_normals(bm_border, faces=bm_border.faces)
    mesh_border = bpy.data.meshes.new("ENV_CampusBorder")
    bm_border.to_mesh(mesh_border)
    bm_border.free()
    obj_border = bpy.data.objects.new("ENV_CampusBorder", mesh_border)
    obj_border.data.materials.append(get_material("MAT_CampusBorder", ENVIRONMENT_COLORS["campus_border"], roughness=0.75))
    link_object(obj_border, coll)

    return lawn_rings


def build_area_layer(
    items: list[dict],
    obj_name: str,
    mat: bpy.types.Material,
    z_top: float,
    coll: bpy.types.Collection,
) -> None:
    if not items:
        return
    bm = bmesh.new()
    for it in items:
        outer = ring_to_xy(it.get("outer") or [])
        if len(outer) < 3:
            continue
        inners = [ring_to_xy(r) for r in (it.get("inners") or [])]
        inners = [r for r in inners if len(r) >= 3]
        _extrude_polygon_into_bm(bm, outer, inners, -0.05, z_top, mat_top=0, mat_side=0)
    if not bm.faces:
        bm.free()
        return
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(obj_name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(obj_name, mesh)
    obj.data.materials.append(mat)
    link_object(obj, coll)


def _append_polyline_ribbon(
    bm: bmesh.types.BMesh,
    pts_xy: list[tuple[float, float]],
    width: float,
    z_bottom: float,
    z_top: float,
    mat_idx: int = 0,
    add_joint_discs: bool = True,
) -> None:
    hw = width * 0.5
    for i in range(len(pts_xy) - 1):
        ax, ay = pts_xy[i]
        bx, by = pts_xy[i + 1]
        dx, dy = bx - ax, by - ay
        seg_len = math.hypot(dx, dy)
        if seg_len < 0.05:
            continue
        nx, ny = -dy / seg_len * hw, dx / seg_len * hw
        quad = [
            (ax - nx, ay - ny),
            (bx - nx, by - ny),
            (bx + nx, by + ny),
            (ax + nx, ay + ny),
        ]
        _extrude_polygon_into_bm(bm, quad, [], z_bottom, z_top, mat_top=mat_idx, mat_side=mat_idx)

    if add_joint_discs:
        segs = 8
        for px, py in pts_xy:
            ring = [
                (px + hw * math.cos(2.0 * math.pi * k / segs), py + hw * math.sin(2.0 * math.pi * k / segs))
                for k in range(segs)
            ]
            _extrude_polygon_into_bm(bm, ring, [], z_bottom, z_top, mat_top=mat_idx, mat_side=mat_idx)


def _append_center_stripes(
    bm: bmesh.types.BMesh,
    pts_xy: list[tuple[float, float]],
    z_top: float,
    mat_idx: int,
    dash_len: float = 6.0,
    gap_len: float = 5.5,
    width: float = 0.28,
) -> None:
    hw = width * 0.5
    for i in range(len(pts_xy) - 1):
        ax, ay = pts_xy[i]
        bx, by = pts_xy[i + 1]
        dx, dy = bx - ax, by - ay
        seg_len = math.hypot(dx, dy)
        if seg_len < dash_len:
            continue
        ux, uy = dx / seg_len, dy / seg_len
        nx, ny = -uy * hw, ux * hw
        pos = 2.0
        while pos + dash_len < seg_len - 1.5:
            sx, sy = ax + ux * pos, ay + uy * pos
            ex, ey = ax + ux * (pos + dash_len), ay + uy * (pos + dash_len)
            quad = [(sx - nx, sy - ny), (ex - nx, ey - ny), (ex + nx, ey + ny), (sx + nx, sy + ny)]
            _extrude_polygon_into_bm(bm, quad, [], z_top - 0.02, z_top + 0.025, mat_top=mat_idx, mat_side=mat_idx)
            pos += dash_len + gap_len


def build_roads(
    roads: list[dict],
    clip_bounds: tuple[float, float, float, float],
    coll: bpy.types.Collection,
) -> list[tuple[list[tuple[float, float]], float]]:
    """Build layered roads/footpaths clipped flush to the diorama edge; return segments for tree avoidance."""
    from config import latlon_to_xy

    xmin, ymin, xmax, ymax = clip_bounds
    clip_rect = (xmin + 8.0, ymin + 8.0, xmax - 8.0, ymax - 8.0)

    grouped: dict[str, bmesh.types.BMesh] = {}
    stripe_bm = bmesh.new()
    road_records: list[tuple[list[tuple[float, float]], float]] = []

    for idx, road in enumerate(roads):
        hw_type = road.get("highway") or "service"
        style = ROAD_STYLES.get(hw_type, ROAD_STYLES["service"])
        width = float(road.get("width_m") or style["width"])
        width = max(2.0, min(14.0, width))
        # Micro-offset per road avoids coplanar intersection flicker
        z_top = float(style["z"]) + (idx % 7) * 0.008
        mat_key = str(style["mat"])

        raw_pts = [latlon_to_xy(p[0], p[1]) for p in (road.get("points") or [])]
        chains = clip_polyline_to_rect(raw_pts, clip_rect)
        for pts in chains:
            bm = grouped.setdefault(mat_key, bmesh.new())
            _append_polyline_ribbon(bm, pts, width=width, z_bottom=0.0, z_top=z_top, mat_idx=0, add_joint_discs=True)
            if style.get("stripe"):
                _append_center_stripes(stripe_bm, pts, z_top=z_top, mat_idx=0)
            road_records.append((pts, width))

    for mat_key, bm in grouped.items():
        if not bm.faces:
            bm.free()
            continue
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        obj_name = f"ENV_Roads_{mat_key.replace('road_', '').title()}"
        mesh = bpy.data.meshes.new(obj_name)
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new(obj_name, mesh)
        rough = 0.85 if "path" in mat_key else 0.78
        obj.data.materials.append(get_material(f"MAT_{mat_key}", ENVIRONMENT_COLORS[mat_key], roughness=rough))
        link_object(obj, coll)

    if stripe_bm.faces:
        bmesh.ops.recalc_face_normals(stripe_bm, faces=stripe_bm.faces)
        mesh_s = bpy.data.meshes.new("ENV_RoadStripes")
        stripe_bm.to_mesh(mesh_s)
        stripe_bm.free()
        obj_s = bpy.data.objects.new("ENV_RoadStripes", mesh_s)
        obj_s.data.materials.append(get_material("MAT_RoadStripe", ENVIRONMENT_COLORS["road_stripe"], roughness=0.7))
        link_object(obj_s, coll)
    else:
        stripe_bm.free()

    return road_records


def build_water_and_sports_and_green(
    water_areas: list[dict],
    sports_areas: list[dict],
    green_areas: list[dict],
    coll: bpy.types.Collection,
) -> None:
    if green_areas:
        forests = [g for g in green_areas if g.get("kind") == "forest"]
        grasses = [g for g in green_areas if g.get("kind") != "forest"]
        build_area_layer(
            grasses,
            "ENV_GreenGrass",
            get_material("MAT_GreenGrass", ENVIRONMENT_COLORS["green_grass"], roughness=0.88),
            Z_GREEN_AREA,
            coll,
        )
        build_area_layer(
            forests,
            "ENV_GreenForest",
            get_material("MAT_GreenForest", ENVIRONMENT_COLORS["green_forest"], roughness=0.9),
            Z_GREEN_AREA + 0.01,
            coll,
        )
    if water_areas:
        build_area_layer(
            water_areas,
            "ENV_WaterBodies",
            get_material("MAT_Water", ENVIRONMENT_COLORS["water"], roughness=0.14, coat_weight=0.55, specular=0.7),
            Z_WATER_SURFACE,
            coll,
        )
    if sports_areas:
        build_area_layer(
            sports_areas,
            "ENV_SportsFields",
            get_material("MAT_SportsTurf", ENVIRONMENT_COLORS["sports_turf"], roughness=0.82),
            Z_SPORTS_FIELD,
            coll,
        )
