import { instanceWorldMatrix, transformNormal, transformPosition } from "@vgpu/wgsl-std/scene";
import { pcg3d } from "@vgpu/wgsl-std/hash";
import { saturate } from "@vgpu/wgsl-std/math";
import {
  Camera,
  Scene,
  applyCategoryDim,
  axisLengths,
  finish,
  moonlitWallTint,
  shade,
  sunShadow,
  windowEmissionStrength,
  windowLitProbability,
  MATERIAL_FACADE,
  MATERIAL_GLASS,
  MATERIAL_ROOF,
  MATERIAL_PLAIN,
  MATERIAL_SLAB,
  MATERIAL_FOLIAGE,
  MATERIAL_TRUNK,
} from "./common.wgsl";

@group(0) @binding(0) var<uniform> camera: Camera;
@group(0) @binding(1) var<uniform> scene: Scene;
@group(0) @binding(2) var shadowMap: texture_depth_2d;
@group(0) @binding(3) var shadowSampler: sampler_comparison;

const FLOOR: f32 = 0.42;
const FACADE_HOUSE: u32 = 0u;
const FACADE_RIBBON: u32 = 2u;
const FACADE_STOREFRONT: u32 = 3u;

struct PartInput {
  @location(0) position: vec3f,
  @location(1) normal: vec3f,
  @location(3) world0: vec4f,
  @location(4) world1: vec4f,
  @location(5) world2: vec4f,
  @location(6) world3: vec4f,
  @location(7) pickId: u32,
  @location(8) tint: vec3f,
  @location(9) style: vec4u,
}

struct PartVarying {
  @builtin(position) clip: vec4f,
  @location(0) worldPosition: vec3f,
  @location(1) worldNormal: vec3f,
  @location(2) localPosition: vec3f,
  @location(3) localNormal: vec3f,
  @location(4) @interpolate(flat, either) dims: vec3f,
  @location(5) @interpolate(flat, either) tint: vec3f,
  @location(6) @interpolate(flat, either) style: vec4u,
  @location(7) @interpolate(flat, either) pickId: u32,
}

fn liftedWorldPosition(input: PartInput) -> vec3f {
  let world = instanceWorldMatrix(input.world0, input.world1, input.world2, input.world3);
  var wp = transformPosition(world, input.position);
  let category = input.style.z;
  if (category < 9u) {
    wp.y += scene.neighborhoodLift[category].y;
  }
  if (scene.selectedBuilding != 0u && input.pickId == scene.selectedBuilding) {
    wp.y += 0.14;
  }
  return wp;
}

@vertex
fn vs_main(input: PartInput) -> PartVarying {
  let world = instanceWorldMatrix(input.world0, input.world1, input.world2, input.world3);
  let worldPosition = liftedWorldPosition(input);
  var output: PartVarying;
  output.clip = camera.viewProjection * vec4f(worldPosition, 1.0);
  output.worldPosition = worldPosition;
  output.worldNormal = transformNormal(world, input.normal);
  output.localPosition = input.position;
  output.localNormal = input.normal;
  output.dims = axisLengths(world);
  output.tint = input.tint;
  output.style = input.style;
  output.pickId = input.pickId;
  return output;
}

fn isSelected(pickId: u32) -> bool {
  return scene.selectedBuilding != 0u && pickId == scene.selectedBuilding;
}

@vertex
fn vs_outline(input: PartInput) -> @builtin(position) vec4f {
  if (!isSelected(input.pickId)) {
    return vec4f(2.0, 2.0, 2.0, 1.0);
  }
  let world = instanceWorldMatrix(input.world0, input.world1, input.world2, input.world3);
  let dims = max(axisLengths(world), vec3f(1e-3));
  var center = transformPosition(world, vec3f(0.0));
  let category = input.style.z;
  if (category < 9u) {
    center.y += scene.neighborhoodLift[category].y;
  }
  let width = scene.outlineWidth * (0.88 + 0.22 * sin(scene.selectedRing.w * 4.5)) * camera.pixelScale * length(center - camera.eye);
  let grown = input.position * (dims + vec3f(2.0 * width)) / dims;
  var wp = transformPosition(world, grown);
  if (category < 9u) {
    wp.y += scene.neighborhoodLift[category].y;
  }
  if (isSelected(input.pickId)) {
    wp.y += 0.14;
  }
  return camera.viewProjection * vec4f(wp, 1.0);
}

@fragment
fn fs_outline() -> @location(0) vec4f {
  let darkMode = saturate(max(scene.nightBlend, scene.goldenBlend * 0.75));
  let dayRim = mix(scene.highlightColor, vec3f(0.10, 0.04, 0.03), 0.16);
  let nightRim = mix(scene.highlightColor, vec3f(1.0), 0.28);
  return vec4f(mix(dayRim, nightRim, darkMode), 1.0);
}

@vertex
fn vs_ghost(input: PartInput) -> @builtin(position) vec4f {
  if (!isSelected(input.pickId)) {
    return vec4f(2.0, 2.0, 2.0, 1.0);
  }
  return camera.viewProjection * vec4f(liftedWorldPosition(input), 1.0);
}

@fragment
fn fs_ghost() -> @location(0) vec4f {
  return vec4f(scene.highlightColor, 0.36);
}

fn cellHash(cell: vec3i, seed: u32) -> vec3f {
  let h = pcg3d(vec3u(cell + vec3i(4096)) ^ vec3u(seed, seed * 3u, seed * 7u));
  return vec3f(f32(h.x), f32(h.y), f32(h.z)) / 4294967295.0;
}

fn cellRect(coord: vec2f, spacing: vec2f, half: vec2f, footprint: vec2f) -> f32 {
  let local = abs((fract(coord / spacing) - 0.5) * spacing);
  let edge = max(footprint, vec2f(1e-4));
  let inside = vec2f(1.0) - smoothstep(half - edge, half + edge, local);
  let detail = inside.x * inside.y;
  let average = (half.x * 2.0 / spacing.x) * (half.y * 2.0 / spacing.y);
  let density = max(footprint.x / spacing.x, footprint.y / spacing.y);
  return mix(detail, average, saturate(density * 3.0 - 0.6));
}

fn skyReflection(direction: vec3f, nightBlend: f32) -> vec3f {
  let up = saturate(direction.y * 0.5 + 0.5);
  let horizon = mix(vec3f(1.0, 0.78, 0.55), vec3f(0.14, 0.22, 0.42), nightBlend);
  let zenith = mix(vec3f(0.32, 0.48, 0.72), vec3f(0.05, 0.08, 0.18), nightBlend);
  return mix(horizon, zenith, pow(up, 0.6));
}

struct Surface {
  albedo: vec3f,
  emission: vec3f,
  specular: f32,
  occlusion: f32,
}

fn facadeSurface(
  base: vec3f,
  glass: bool,
  facade: u32,
  u: f32,
  v: f32,
  faceWidth: f32,
  height: f32,
  footprint: vec2f,
  cellSeed: u32,
  face: i32,
  nightBlend: f32,
  goldenBlend: f32,
) -> Surface {
  var surface: Surface;
  surface.albedo = base;
  surface.emission = vec3f(0.0);
  surface.specular = 0.0;
  surface.occlusion = 1.0;

  let floorCount = max(1.0, round(height / FLOOR));
  let floorHeight = height / floorCount;
  var spacing = 0.42;
  var half = vec2f(0.1, 0.11);
  if (facade == FACADE_HOUSE) {
    spacing = 0.48;
    half = vec2f(0.075, 0.1);
  } else if (facade == FACADE_RIBBON) {
    spacing = 0.3;
    half = vec2f(0.13, 0.085);
  } else if (facade == FACADE_STOREFRONT) {
    spacing = 0.6;
    half = vec2f(0.24, 0.14);
  }
  let columns = max(1.0, round(faceWidth / spacing));
  let cell = vec2f(faceWidth / columns, floorHeight);
  let coord = vec2f(u + faceWidth * 0.5, v);
  var windowMask = cellRect(coord, cell, half, footprint);

  let top = height - v;
  let cornice = 1.0 - smoothstep(0.06 - footprint.y, 0.06 + footprint.y, top);
  windowMask *= 1.0 - smoothstep(0.02, 0.1, cornice);
  if (top < floorHeight * 0.32) {
    windowMask *= saturate(top / (floorHeight * 0.32) - 0.3);
  }

  let id = vec3i(i32(floor(coord.x / cell.x)), i32(floor(v / cell.y)), face);
  let random = cellHash(id, cellSeed);
  let litProb = windowLitProbability(nightBlend, goldenBlend);
  let lit = select(0.0, 1.0, random.x < litProb);
  let warmGlow = mix(vec3f(1.0, 0.78, 0.48), vec3f(0.68, 0.85, 1.0), select(0.0, 0.45, random.z > 0.58));
  let cellDensity = max(footprint.x / max(cell.x, 1e-4), footprint.y / max(cell.y, 1e-4));
  let zoomEmissiveFade = mix(1.0, 0.26, saturate(cellDensity * 2.2 - 0.35));
  let wallBase = moonlitWallTint(base, nightBlend);

  if (glass) {
    let mullion = cellRect(coord, vec2f(cell.x * 0.5, floorHeight), vec2f(cell.x * 0.23, floorHeight * 0.42), footprint);
    surface.albedo = mix(wallBase * 0.55 + vec3f(0.04, 0.05, 0.08), wallBase * 0.22, mullion);
    surface.specular = mix(0.35, 0.9, mullion);
    surface.emission = warmGlow * lit * mullion * windowEmissionStrength(nightBlend, goldenBlend, 0.35) * zoomEmissiveFade;
  } else {
    let glassColor = mix(vec3f(0.11, 0.16, 0.24), vec3f(0.18, 0.23, 0.30), random.y);
    surface.albedo = mix(wallBase, glassColor, windowMask);
    surface.albedo = mix(surface.albedo, wallBase * 1.08 + vec3f(0.03), cornice);
    surface.specular = windowMask * 0.5;
    surface.emission = warmGlow * lit * windowMask * windowEmissionStrength(nightBlend, goldenBlend, 0.55) * zoomEmissiveFade;
    let floorPhase = fract(v / floorHeight);
    let floorLine = 1.0 - smoothstep(0.012, 0.03 + footprint.y, min(floorPhase, 1.0 - floorPhase) * floorHeight);
    surface.albedo *= 1.0 - floorLine * 0.12 * (1.0 - windowMask);
  }
  surface.occlusion = mix(0.55, 1.0, smoothstep(0.0, 0.5, v));
  return surface;
}

@fragment
fn fs_main(input: PartVarying) -> @location(0) vec4f {
  let footprint = fwidth(input.localPosition * input.dims);
  let worldFootprint = fwidth(input.worldPosition);
  let normal = normalize(input.worldNormal);
  let view = normalize(camera.eye - input.worldPosition);
  let material = input.style.x;
  let facade = input.style.y;
  let category = input.style.z;
  let seed = input.style.w;
  let local = input.localPosition;
  let n = input.localNormal;
  let dims = input.dims;
  let selected = isSelected(input.pickId);
  let hovered = scene.hoveredBuilding != 0u && input.pickId == scene.hoveredBuilding;

  var surface: Surface;
  surface.albedo = input.tint;
  surface.emission = vec3f(0.0);
  surface.specular = 0.0;
  surface.occlusion = 1.0;

  if (material == MATERIAL_FACADE || material == MATERIAL_GLASS) {
    if (abs(n.y) < 0.5) {
      let alongX = abs(n.z) > 0.5;
      let u = select(local.z * dims.z, local.x * dims.x, alongX);
      let faceWidth = select(dims.z, dims.x, alongX);
      let fp = vec2f(select(footprint.z, footprint.x, alongX), footprint.y);
      let face = i32(select(0u, 1u, alongX)) + select(0, 2, n.x + n.z < 0.0);
      surface = facadeSurface(
        input.tint,
        material == MATERIAL_GLASS,
        facade,
        u,
        (local.y + 0.5) * dims.y,
        faceWidth,
        dims.y,
        fp,
        seed,
        face,
        scene.nightBlend,
        scene.goldenBlend,
      );
    } else {
      let edge = min(dims.x * 0.5 - abs(local.x * dims.x), dims.z * 0.5 - abs(local.z * dims.z));
      let parapet = 1.0 - smoothstep(0.04, 0.06 + footprint.x, edge);
      let parapetColor = mix(input.tint, vec3f(dot(input.tint, vec3f(0.3, 0.59, 0.11))), 0.35) * 0.72;
      surface.albedo = mix(mix(vec3f(0.56, 0.55, 0.52), vec3f(0.12, 0.16, 0.24), scene.nightBlend), parapetColor, parapet);
      surface.occlusion = mix(0.8, 1.0, smoothstep(0.06, 0.4, edge));
    }
  } else if (material == MATERIAL_ROOF) {
    let rows = abs(fract(input.worldPosition.y / 0.075) - 0.5);
    let line = 1.0 - smoothstep(0.08, 0.2 + worldFootprint.y / 0.075, rows);
    surface.albedo = input.tint * (1.0 - 0.28 * line * saturate(1.5 - worldFootprint.y * 30.0));
    let ridge = smoothstep(0.42, 0.5, local.y);
    surface.albedo *= 1.0 - ridge * 0.15;
  } else if (material == MATERIAL_PLAIN) {
    let grille = cellRect(vec2f(local.x * dims.x + local.z * dims.z, local.y * dims.y), vec2f(0.12, 0.5), vec2f(0.03, 0.2), footprint.xy);
    surface.albedo = input.tint * mix(1.0, 0.8, grille * (1.0 - abs(n.y)));
    surface.occlusion = mix(0.7, 1.0, smoothstep(0.0, 0.3, (local.y + 0.5) * dims.y));
  } else if (material == MATERIAL_SLAB) {
    surface.albedo = input.tint;
  } else if (material == MATERIAL_FOLIAGE) {
    let leaf = cellHash(vec3i(floor(input.worldPosition * 3.0)), seed).x;
    surface.albedo = input.tint * (0.82 + 0.3 * leaf) * mix(0.75, 1.1, saturate(local.y + 0.5));
    surface.occlusion = mix(0.55, 1.0, saturate(local.y + 0.6));
  } else if (material == MATERIAL_TRUNK) {
    surface.occlusion = 0.8;
  }

  // Category dimming applies only to building parts (category < 9), not trees/gates (category >= 9).
  if (category < 9u && input.pickId != 0u) {
    let dimmed = applyCategoryDim(surface.albedo, category, scene.activeCategoryMask, selected || hovered, scene.nightBlend);
    let dimMask = select(1.0, 0.2, (scene.activeCategoryMask & (1u << category)) == 0u && !selected && !hovered);
    surface.albedo = dimmed;
    surface.emission *= dimMask;
    if (scene.selectedBuilding != 0u && !selected && !hovered && dimMask > 0.5) {
      let luma = dot(surface.albedo, vec3f(0.299, 0.587, 0.114));
      let coolTint = mix(vec3f(0.56, 0.61, 0.69), vec3f(0.08, 0.10, 0.15), scene.nightBlend);
      surface.albedo = mix(mix(surface.albedo, vec3f(luma), mix(0.42, 0.26, scene.nightBlend)), coolTint, mix(0.32, 0.16, scene.nightBlend));
    }
  }

  let pulseGlow = 0.78 + 0.22 * sin(scene.selectedRing.w * 4.2);
  if (selected) {
    surface.emission += scene.highlightColor * 0.26 * pulseGlow;
  } else if (hovered) {
    surface.emission += scene.highlightColor * 0.12;
  }

  let shadow = sunShadow(shadowMap, shadowSampler, scene.lightViewProjection, input.worldPosition, normal);
  var radiance = shade(surface.albedo, normal, scene.sunDirection, scene.sunColor, scene.skyColor, shadow, surface.occlusion, scene.nightBlend);
  if (surface.specular > 0.0) {
    let fresnel = 0.04 + 0.96 * pow(1.0 - saturate(dot(normal, view)), 5.0);
    let reflected = skyReflection(reflect(-view, normal), scene.nightBlend);
    let highlight = pow(saturate(dot(reflect(-scene.sunDirection, normal), view)), 60.0) * shadow;
    radiance += surface.specular * (reflected * mix(0.12, 1.0, fresnel) * 0.6 + scene.sunColor * highlight);
  }
  radiance += surface.emission;
  return finish(radiance, input.worldPosition, scene.fogColor, scene.exposure);
}
