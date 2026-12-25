"""Lightweight instanced low-poly tree scattering with building/road exclusion."""

from __future__ import annotations

import math
import random

import bmesh
import bpy
from mathutils import Matrix

from config import ENVIRONMENT_COLORS, Z_CAMPUS_LAWN
from geo import point_in_ring, point_to_segment_dist, ring_bbox
from scene_builder import get_material, link_object


def _make_tree_prototype(name: str, variant: int) -> bpy.types.Mesh:
    """Create a stylized low-poly faceted tree mesh with trunk + foliage slots."""
    bm = bmesh.new()

    if variant == 0:
        # Classic puffball canopy
        trunk_h = 3.2
        bmesh.ops.create_cone(
            bm,
            cap_ends=True,
            cap_tris=False,
            segments=6,
            radius1=0.42,
            radius2=0.28,
            depth=trunk_h,
            matrix=Matrix.Translation((0.0, 0.0, trunk_h * 0.5)),
        )
        for f in bm.faces:
            f.material_index = 0
        before = set(bm.faces)
        bmesh.ops.create_icosphere(
            bm,
            subdivisions=1,
            radius=2.9,
            matrix=Matrix.Translation((0.0, 0.0, trunk_h + 2.1)) @ Matrix.Diagonal((1.05, 1.05, 0.92, 1.0)),
        )
        for f in bm.faces:
            if f not in before:
                f.material_index = 1

    elif variant == 1:
        # Layered twin-puff canopy
        trunk_h = 3.8
        bmesh.ops.create_cone(
            bm,
            cap_ends=True,
            cap_tris=False,
            segments=6,
            radius1=0.46,
            radius2=0.26,
            depth=trunk_h,
            matrix=Matrix.Translation((0.0, 0.0, trunk_h * 0.5)),
        )
        for f in bm.faces:
            f.material_index = 0
        before = set(bm.faces)
        bmesh.ops.create_icosphere(
            bm,
            subdivisions=1,
            radius=2.6,
            matrix=Matrix.Translation((0.0, 0.0, trunk_h + 1.4)) @ Matrix.Diagonal((1.15, 1.15, 0.72, 1.0)),
        )
        bmesh.ops.create_icosphere(
            bm,
            subdivisions=1,
            radius=1.9,
            matrix=Matrix.Translation((0.35, -0.25, trunk_h + 3.2)) @ Matrix.Diagonal((1.0, 1.0, 0.85, 1.0)),
        )
        for f in bm.faces:
            if f not in before:
                f.material_index = 1

    else:
        # Stylized conical / cypress-ish accent tree for variety
        trunk_h = 2.6
        bmesh.ops.create_cone(
            bm,
            cap_ends=True,
            cap_tris=False,
            segments=6,
            radius1=0.36,
            radius2=0.24,
            depth=trunk_h,
            matrix=Matrix.Translation((0.0, 0.0, trunk_h * 0.5)),
        )
        for f in bm.faces:
            f.material_index = 0
        before = set(bm.faces)
        bmesh.ops.create_cone(
            bm,
            cap_ends=True,
            cap_tris=False,
            segments=7,
            radius1=2.6,
            radius2=0.25,
            depth=4.4,
            matrix=Matrix.Translation((0.0, 0.0, trunk_h + 1.8)),
        )
        bmesh.ops.create_cone(
            bm,
            cap_ends=True,
            cap_tris=False,
            segments=7,
            radius1=1.9,
            radius2=0.2,
            depth=3.6,
            matrix=Matrix.Translation((0.0, 0.0, trunk_h + 4.1)),
        )
        for f in bm.faces:
            if f not in before:
                f.material_index = 1

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    leaf_hex = [
        ENVIRONMENT_COLORS["tree_leaf_1"],
        ENVIRONMENT_COLORS["tree_leaf_2"],
        ENVIRONMENT_COLORS["tree_leaf_3"],
    ][variant % 3]
    mesh.materials.append(get_material("MAT_TreeTrunk", ENVIRONMENT_COLORS["tree_trunk"], roughness=0.9))
    mesh.materials.append(get_material(f"MAT_TreeLeaf_{variant}", leaf_hex, roughness=0.82))
    return mesh


def _build_spatial_index(
    items: list[tuple[float, float, float, float]], cell_size: float = 40.0
) -> dict[tuple[int, int], list[int]]:
    grid: dict[tuple[int, int], list[int]] = {}
    for idx, (x0, y0, x1, y1) in enumerate(items):
        for gx in range(int(math.floor(x0 / cell_size)), int(math.floor(x1 / cell_size)) + 1):
            for gy in range(int(math.floor(y0 / cell_size)), int(math.floor(y1 / cell_size)) + 1):
                grid.setdefault((gx, gy), []).append(idx)
    return grid


def scatter_trees(
    bounds: tuple[float, float, float, float],
    campus_lawns: list[list[tuple[float, float]]],
    footprints: list[tuple[list[tuple[float, float]], tuple[float, float, float, float]]],
    roads: list[tuple[list[tuple[float, float]], float]],
    coll: bpy.types.Collection,
    seed: int = 42,
    max_trees: int = 580,
) -> int:
    """Scatter instanced trees inside campus lawns, avenues, and gentle outer border."""
    rng = random.Random(seed)
    cell = 40.0

    # Spatial index for building footprint bboxes (expanded by clearance)
    b_pad = 7.5
    b_bboxes = [(bx0 - b_pad, by0 - b_pad, bx1 + b_pad, by1 + b_pad) for _, (bx0, by0, bx1, by1) in footprints]
    b_grid = _build_spatial_index(b_bboxes, cell)

    # Flatten road segments with bboxes for fast collision checks
    segs: list[tuple[float, float, float, float, float]] = []
    seg_bboxes: list[tuple[float, float, float, float]] = []
    for pts, w in roads:
        hw = w * 0.5 + 3.6
        for i in range(len(pts) - 1):
            ax, ay = pts[i]
            bx, by = pts[i + 1]
            segs.append((ax, ay, bx, by, hw))
            seg_bboxes.append((min(ax, bx) - hw, min(ay, by) - hw, max(ax, bx) + hw, max(ay, by) + hw))
    s_grid = _build_spatial_index(seg_bboxes, cell)

    placed: list[tuple[float, float]] = []
    p_grid: dict[tuple[int, int], list[int]] = {}
    p_cell = 16.0

    def is_clear(x: float, y: float, min_tree_spacing: float = 9.5) -> bool:
        xmin, ymin, xmax, ymax = bounds
        if not (xmin + 18.0 <= x <= xmax - 18.0 and ymin + 18.0 <= y <= ymax - 18.0):
            return False

        # Tree spacing
        cx, cy = int(math.floor(x / p_cell)), int(math.floor(y / p_cell))
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for idx in p_grid.get((cx + dx, cy + dy), ()):
                    tx, ty = placed[idx]
                    if math.hypot(x - tx, y - ty) < min_tree_spacing:
                        return False

        # Building footprints
        gx, gy = int(math.floor(x / cell)), int(math.floor(y / cell))
        for idx in b_grid.get((gx, gy), ()):
            bx0, by0, bx1, by1 = b_bboxes[idx]
            if bx0 <= x <= bx1 and by0 <= y <= by1:
                return False

        # Road segments
        for idx in s_grid.get((gx, gy), ()):
            ax, ay, bx, by, hw = segs[idx]
            if point_to_segment_dist(x, y, ax, ay, bx, by) < hw:
                return False

        return True

    def in_campus(x: float, y: float) -> bool:
        if not campus_lawns:
            return True
        return any(point_in_ring(x, y, r) for r in campus_lawns)

    def add_tree_pos(x: float, y: float) -> None:
        idx = len(placed)
        placed.append((x, y))
        p_grid.setdefault((int(math.floor(x / p_cell)), int(math.floor(y / p_cell))), []).append(idx)

    # 1. Avenue trees along wider roads inside campus
    for pts, w in roads:
        if len(placed) >= int(max_trees * 0.35):
            break
        if w < 5.5:
            continue
        offset = w * 0.5 + 4.8
        for i in range(len(pts) - 1):
            ax, ay = pts[i]
            bx, by = pts[i + 1]
            dx, dy = bx - ax, by - ay
            seg_len = math.hypot(dx, dy)
            if seg_len < 22.0:
                continue
            ux, uy = dx / seg_len, dy / seg_len
            nx, ny = -uy, ux
            d = 12.0
            while d < seg_len - 10.0 and len(placed) < int(max_trees * 0.35):
                side = 1.0 if rng.random() > 0.5 else -1.0
                tx = ax + ux * d + nx * offset * side
                ty = ay + uy * d + ny * offset * side
                if in_campus(tx, ty) and is_clear(tx, ty, min_tree_spacing=11.0):
                    add_tree_pos(tx, ty)
                d += rng.uniform(18.0, 26.0)

    # 2. Lush grove clusters inside the campus boundary
    xmin, ymin, xmax, ymax = bounds
    attempts = 0
    while len(placed) < int(max_trees * 0.85) and attempts < 18000:
        attempts += 1
        x = rng.uniform(xmin + 24.0, xmax - 24.0)
        y = rng.uniform(ymin + 24.0, ymax - 24.0)
        if not in_campus(x, y):
            continue
        if is_clear(x, y, min_tree_spacing=10.5):
            add_tree_pos(x, y)
            # Tiny grove companion (2–3 clustered trees read very natural in isometric!)
            for _ in range(rng.randint(1, 2)):
                if len(placed) >= int(max_trees * 0.85):
                    break
                ang = rng.uniform(0.0, 2.0 * math.pi)
                dist = rng.uniform(8.5, 16.0)
                nx, ny = x + math.cos(ang) * dist, y + math.sin(ang) * dist
                if in_campus(nx, ny) and is_clear(nx, ny, min_tree_spacing=8.0):
                    add_tree_pos(nx, ny)

    # 3. Light perimeter backdrop trees outside campus boundary (frames the diorama)
    attempts = 0
    while len(placed) < max_trees and attempts < 6000:
        attempts += 1
        x = rng.uniform(xmin + 24.0, xmax - 24.0)
        y = rng.uniform(ymin + 24.0, ymax - 24.0)
        if campus_lawns and in_campus(x, y):
            continue
        if is_clear(x, y, min_tree_spacing=16.0):
            add_tree_pos(x, y)

    # Create 3 shared low-poly tree mesh prototypes and instance objects
    prototypes = [_make_tree_prototype(f"MESH_TreeProto_{i}", i) for i in range(3)]
    for i, (tx, ty) in enumerate(placed):
        proto = prototypes[i % 3]
        obj = bpy.data.objects.new(f"TREE_{i:04d}", proto)
        z_base = Z_CAMPUS_LAWN if in_campus(tx, ty) else 0.0
        scale_xy = rng.uniform(1.45, 2.55)
        scale_z = scale_xy * rng.uniform(0.92, 1.28)
        obj.location = (tx, ty, z_base - 0.18)
        obj.rotation_euler = (0.0, 0.0, rng.uniform(0.0, 2.0 * math.pi))
        obj.scale = (scale_xy, scale_xy, scale_z)
        link_object(obj, coll)

    return len(placed)
