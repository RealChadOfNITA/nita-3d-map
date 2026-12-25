"""Daylight lighting, verification cameras, .blend/.glb export, and metadata JSON."""

from __future__ import annotations

import json
import math
from pathlib import Path

import bpy
from mathutils import Vector

from config import (
    BLEND_PATH,
    CATEGORY_PALETTE,
    GLB_PATH,
    LOCATIONS_JSON_PATH,
    METERS_PER_DEG_LAT,
    METERS_PER_DEG_LON,
    ORIGIN_LAT,
    ORIGIN_LON,
    PREVIEW_DIR,
    blender_to_gltf_xyz,
    hex_to_linear_rgba,
    latlon_to_xy,
)
from scene_builder import link_object


def _pick_eevee_engine() -> str:
    enum_items = bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items
    available = {item.identifier for item in enum_items}
    for candidate in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"):
        if candidate in available:
            return candidate
    return "BLENDER_WORKBENCH"


def setup_lighting_and_world(coll: bpy.types.Collection) -> None:
    scene = bpy.context.scene

    # Clean daylight sky background
    world = scene.world or bpy.data.worlds.new("NITA_World")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Color"].default_value = hex_to_linear_rgba("#CFE4F7")
    bg.inputs["Strength"].default_value = 0.72
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])

    # Key warm sunlight (crisp directional shadows across miniature diorama)
    sun_data = bpy.data.lights.new("LIGHT_Sun", type="SUN")
    sun_data.energy = 4.6
    sun_data.color = (1.0, 0.96, 0.88)
    sun_data.angle = math.radians(1.6)
    sun_obj = bpy.data.objects.new("LIGHT_Sun", sun_data)
    sun_obj.rotation_euler = (math.radians(46.0), math.radians(10.0), math.radians(-38.0))
    link_object(sun_obj, coll)

    # Gentle cool fill sun (no shadows) so shaded building faces stay crisp & legible
    fill_data = bpy.data.lights.new("LIGHT_SkyFill", type="SUN")
    fill_data.energy = 0.42
    fill_data.color = (0.76, 0.89, 1.0)
    fill_data.use_shadow = False
    fill_obj = bpy.data.objects.new("LIGHT_SkyFill", fill_data)
    fill_obj.rotation_euler = (math.radians(55.0), 0.0, math.radians(145.0))
    link_object(fill_obj, coll)

    # Color management for vibrant, readable miniature colors
    scene.render.engine = _pick_eevee_engine()
    if hasattr(scene, "eevee"):
        if hasattr(scene.eevee, "taa_render_samples"):
            scene.eevee.taa_render_samples = 32
        if hasattr(scene.eevee, "use_gtao"):
            scene.eevee.use_gtao = True
    try:
        scene.view_settings.view_transform = "AgX"
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        scene.view_settings.view_transform = "Standard"
        scene.view_settings.look = "None"
    scene.view_settings.exposure = -0.35


def _aim_camera(cam_obj: bpy.types.Object, target: tuple[float, float, float]) -> None:
    direction = Vector(target) - cam_obj.location
    rot_quat = direction.to_track_quat("-Z", "Y")
    cam_obj.rotation_euler = rot_quat.to_euler()


def create_cameras(
    campus_center: tuple[float, float],
    campus_span: float,
    academics_center: tuple[float, float],
    coll: bpy.types.Collection,
) -> dict[str, bpy.types.Object]:
    cx, cy = campus_center
    cams: dict[str, bpy.types.Object] = {}

    # 1. Overview isometric camera framing the ENTIRE beveled diorama (~315 deg heading, ~41 deg tilt)
    cam_iso_d = bpy.data.cameras.new("CAM_OverviewIso")
    cam_iso_d.lens = 45.0
    cam_iso_d.clip_start = 25.0
    cam_iso_d.clip_end = 6500.0
    cam_iso = bpy.data.objects.new("CAM_OverviewIso", cam_iso_d)
    dist = campus_span * 1.68
    heading = math.radians(135.0)  # camera positioned SE looking NW (~315 deg)
    pitch = math.radians(41.0)
    cam_iso.location = (
        cx + dist * math.cos(pitch) * math.sin(heading),
        cy + dist * math.cos(pitch) * math.cos(heading),
        dist * math.sin(pitch),
    )
    _aim_camera(cam_iso, (cx, cy, -12.0))
    link_object(cam_iso, coll)
    cams["overview_isometric"] = cam_iso

    # 2. Straight-down orthographic camera for exact Mapcarta / OSM verification
    cam_top_d = bpy.data.cameras.new("CAM_TopDown")
    cam_top_d.type = "ORTHO"
    cam_top_d.ortho_scale = campus_span * 1.08
    cam_top_d.clip_start = 1.0
    cam_top_d.clip_end = 5000.0
    cam_top = bpy.data.objects.new("CAM_TopDown", cam_top_d)
    cam_top.location = (cx, cy, 1200.0)
    cam_top.rotation_euler = (0.0, 0.0, 0.0)
    link_object(cam_top, coll)
    cams["top_down"] = cam_top

    # 3. Hero close-up on the core Academic cluster
    ax, ay = academics_center
    cam_close_d = bpy.data.cameras.new("CAM_CloseupAcademics")
    cam_close_d.lens = 48.0
    cam_close_d.clip_start = 1.0
    cam_close_d.clip_end = 6000.0
    cam_close = bpy.data.objects.new("CAM_CloseupAcademics", cam_close_d)
    c_dist = 420.0
    c_heading = math.radians(145.0)
    c_pitch = math.radians(30.0)
    cam_close.location = (
        ax + c_dist * math.cos(c_pitch) * math.sin(c_heading),
        ay + c_dist * math.cos(c_pitch) * math.cos(c_heading),
        c_dist * math.sin(c_pitch),
    )
    _aim_camera(cam_close, (ax, ay, 8.0))
    link_object(cam_close, coll)
    cams["closeup_academics"] = cam_close

    bpy.context.scene.camera = cam_iso
    return cams


def export_blend_and_glb() -> dict:
    BLEND_PATH.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND_PATH))

    # Export web-ready Draco-compressed glTF Binary (.glb)
    # Try standard Draco flags cleanly across Blender 4.x / 5.x
    export_kwargs = dict(
        filepath=str(GLB_PATH),
        export_format="GLB",
        export_yup=True,
        export_apply=False,
        export_materials="EXPORT",
        export_cameras=False,
        export_lights=False,
        export_extras=True,
        export_draco_mesh_compression_enable=True,
        export_draco_mesh_compression_level=6,
    )
    try:
        bpy.ops.export_scene.gltf(**export_kwargs)
        draco_used = True
    except TypeError:
        export_kwargs.pop("export_draco_mesh_compression_level", None)
        export_kwargs.pop("export_draco_mesh_compression_enable", None)
        bpy.ops.export_scene.gltf(**export_kwargs)
        draco_used = False

    size_bytes = GLB_PATH.stat().st_size if GLB_PATH.exists() else 0
    return {
        "blend_path": str(BLEND_PATH),
        "glb_path": str(GLB_PATH),
        "glb_size_mb": round(size_bytes / (1024 * 1024), 3),
        "draco_compressed": draco_used,
    }


def export_locations_json(
    buildings_meta: list[dict],
    unmatched_pois: list[dict],
    stats: dict,
) -> Path:
    poi_markers = []
    for nd in unmatched_pois:
        x, y = latlon_to_xy(nd["lat"], nd["lon"])
        poi_markers.append(
            {
                "osm_id": nd["osm_id"],
                "display_name": nd["name"],
                "category": nd.get("category", "other"),
                "lat": nd["lat"],
                "lon": nd["lon"],
                "position_blender": [round(x, 3), round(y, 3), 12.0],
                "position_gltf": blender_to_gltf_xyz(x, y, 12.0),
                "note": "OSM named node with no separate traced building footprint",
            }
        )

    payload = {
        "campus": "National Institute of Technology Agartala",
        "projection": {
            "type": "local_equirectangular_meters",
            "origin_lat": ORIGIN_LAT,
            "origin_lon": ORIGIN_LON,
            "meters_per_deg_lat": METERS_PER_DEG_LAT,
            "meters_per_deg_lon": round(METERS_PER_DEG_LON, 4),
            "blender_to_gltf": "gltf(x, y, z) = blender(x, z, -y)",
            "gps_to_gltf_formula": {
                "x": "(lon - origin_lon) * meters_per_deg_lon",
                "y": "elevation_m",
                "z": "-(lat - origin_lat) * meters_per_deg_lat",
            },
        },
        "palette": CATEGORY_PALETTE,
        "stats": stats,
        "buildings": sorted(
            buildings_meta,
            key=lambda b: (0 if b["is_named"] else 1, b["category"], b["mesh_name"]),
        ),
        "poi_markers": poi_markers,
    }

    LOCATIONS_JSON_PATH.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    return LOCATIONS_JSON_PATH


def render_previews(cams: dict[str, bpy.types.Object]) -> list[str]:
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"

    specs = [
        ("overview_isometric", 1600, 1000),
        ("top_down", 1400, 1400),
        ("closeup_academics", 1600, 1000),
    ]
    outputs: list[str] = []
    for key, w, h in specs:
        scene.camera = cams[key]
        scene.render.resolution_x = w
        scene.render.resolution_y = h
        scene.render.resolution_percentage = 100
        out_path = PREVIEW_DIR / f"{key}.png"
        scene.render.filepath = str(out_path)
        bpy.ops.render.render(write_still=True)
        outputs.append(str(out_path))
    return outputs
