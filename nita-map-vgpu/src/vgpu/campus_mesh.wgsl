import { pcg3d } from "@vgpu/wgsl-std/hash";
import { saturate } from "@vgpu/wgsl-std/math";
import {
  Camera,
  Scene,
  applyCategoryDim,
  applySelectionHaloColor,
  finish,
  moonlitWallTint,
  selectionHalo,
  shade,
  sunShadow,
  windowEmissionStrength,
  windowLitProbability,
  MATERIAL_CAMPUS_LAWN,
  MATERIAL_FACADE,
  MATERIAL_GLASS,
  MATERIAL_ROAD,
  MATERIAL_ROAD_STRIPE,
  MATERIAL_ROOF_TOP,
  MATERIAL_SLAB,
  MATERIAL_SPORTS_TURF,
  MATERIAL_WATER_POOL,
  MATERIAL_ZONE_OVERLAY,
} from "./common.wgsl";

@group(0) @binding(0) var<uniform> camera: Camera;
@group(0) @binding(1) var<uniform> scene: Scene;
@group(0) @binding(2) var shadowMap: texture_depth_2d;
@group(0) @binding(3) var shadowSampler: sampler_comparison;

// One 3.4 m storey at HEIGHT_SCALE (types.ts); window sizes below were tuned for 0.36 and follow it.
const FLOOR: f32 = 0.204;
const DETAIL: f32 = FLOOR / 0.36;
const FACADE_HOUSE: u32 = 0u;
const FACADE_RIBBON: u32 = 2u;
const FACADE_STOREFRONT: u32 = 3u;

struct CampusInput {
  @location(0) position: vec3f,
  @location(1) normal: vec3f,
  @location(2) wallUv: vec4f,        // (u, v, faceWidth, buildingHeight)
  @location(3) tint: vec3f,          // Modular City warm wall color
  @location(4) trimTint: vec3f,      // Category parapet / accent color
  @location(5) bmeta: vec4u,          // (pickId, material, facadeKind, category | (isNamed << 16))
  @location(6) extra: vec4f,         // (roofEdgeDist, seedF, baseY, roadKind)
  @location(7) outlineNormal: vec3f, // smoothed outward normal for clean L-shape/curved outlines
}

struct CampusVarying {
  @builtin(position) clip: vec4f,
  @location(0) worldPosition: vec3f,
  @location(1) worldNormal: vec3f,
  @location(2) wallUv: vec4f,
  @location(3) @interpolate(flat, either) tint: vec3f,
  @location(4) @interpolate(flat, either) trimTint: vec3f,
  @location(5) @interpolate(flat, either) bmeta: vec4u,
  @location(6) extra: vec4f,
}

fn buildingWorldPos(input: CampusInput) -> vec3f {
  var wp = input.position;
  let mat = input.bmeta.y;
  let category = input.bmeta.w & 0xffffu;
  if (mat == MATERIAL_FACADE || mat == MATERIAL_GLASS || mat == MATERIAL_ROOF_TOP) {
    let baseY = input.extra.z;
    let relY = wp.y - baseY;
    wp.y = baseY + relY * scene.heightScaleRatio;
    if (category < 9u) {
      wp.y += scene.neighborhoodLift[category].y;
    }
    if (scene.selectedBuilding != 0u && input.bmeta.x == scene.selectedBuilding) {
      wp.y += 0.14;
    }
  }
  return wp;
}

@vertex
fn vs_main(input: CampusInput) -> CampusVarying {
  let wp = buildingWorldPos(input);
  var out: CampusVarying;
  out.clip = camera.viewProjection * vec4f(wp, 1.0);
  out.worldPosition = wp;
  out.worldNormal = input.normal;
  out.wallUv = vec4f(input.wallUv.x, input.wallUv.y * scene.heightScaleRatio, input.wallUv.z, input.wallUv.w * scene.heightScaleRatio);
  out.tint = input.tint;
  out.trimTint = input.trimTint;
  out.bmeta = input.bmeta;
  out.extra = input.extra;
  return out;
}

fn isSelected(pickId: u32) -> bool {
  return scene.selectedBuilding != 0u && pickId == scene.selectedBuilding;
}

@vertex
fn vs_outline(input: CampusInput) -> @builtin(position) vec4f {
  if (!isSelected(input.bmeta.x) || input.normal.y > 0.5) {
    return vec4f(2.0, 2.0, 2.0, 1.0);
  }
  let wp = buildingWorldPos(input);
  let pulse = 0.88 + 0.22 * sin(scene.selectedRing.w * 4.5);
  let width = scene.outlineWidth * pulse * camera.pixelScale * length(wp - camera.eye);
  let grown = wp + normalize(input.outlineNormal) * width;
  return camera.viewProjection * vec4f(grown, 1.0);
}

@fragment
fn fs_outline() -> @location(0) vec4f {
  let darkMode = saturate(max(scene.nightBlend, scene.goldenBlend * 0.75));
  let dayRim = mix(scene.highlightColor, vec3f(0.10, 0.04, 0.03), 0.16);
  let nightRim = mix(scene.highlightColor, vec3f(1.0), 0.28);
  return vec4f(mix(dayRim, nightRim, darkMode), 1.0);
}

@vertex
fn vs_ghost(input: CampusInput) -> @builtin(position) vec4f {
  if (!isSelected(input.bmeta.x)) {
    return vec4f(2.0, 2.0, 2.0, 1.0);
  }
  return camera.viewProjection * vec4f(buildingWorldPos(input), 1.0);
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

@fragment
fn fs_main(input: CampusVarying) -> @location(0) vec4f {
  // Derivatives computed unconditionally in uniform control flow.
  let uvFp = fwidth(input.wallUv.xy);
  let worldFp = fwidth(input.worldPosition);
  let normal = normalize(input.worldNormal);
  let view = normalize(camera.eye - input.worldPosition);

  let pickId = input.bmeta.x;
  let mat = input.bmeta.y;
  let facade = input.bmeta.z;
  let category = input.bmeta.w & 0xffffu;
  let isNamed = (input.bmeta.w >> 16u) != 0u;
  let seed = u32(max(1.0, input.extra.y));
  let selected = isSelected(pickId);
  let hovered = scene.hoveredBuilding != 0u && pickId == scene.hoveredBuilding;

  var albedo = input.tint;
  var emission = vec3f(0.0);
  var specular = 0.0;
  var occlusion = 1.0;

  if (mat == MATERIAL_FACADE || mat == MATERIAL_GLASS) {
    let u = input.wallUv.x;
    let v = input.wallUv.y;
    let faceWidth = max(0.35, input.wallUv.z);
    let height = max(0.16, input.wallUv.w);

    let floorCount = max(1.0, round(height / FLOOR));
    let floorHeight = height / floorCount;
    var spacing = 0.36;
    var half = vec2f(0.095, 0.095);
    if (facade == FACADE_HOUSE) {
      spacing = 0.42;
      half = vec2f(0.075, 0.085);
    } else if (facade == FACADE_RIBBON) {
      spacing = 0.28;
      half = vec2f(0.12, 0.075);
    } else if (facade == FACADE_STOREFRONT) {
      spacing = 0.50;
      half = vec2f(0.20, 0.11);
    }
    spacing *= DETAIL;
    half *= DETAIL;
    let columns = max(1.0, round(faceWidth / spacing));
    let cell = vec2f(faceWidth / columns, floorHeight);
    let coord = vec2f(u, v);
    var windowMask = cellRect(coord, cell, half, uvFp);

    // Architectural plinth + category cornice/accent strip at top edge!
    let topDist = height - v;
    let cornice = 1.0 - smoothstep(0.034 - uvFp.y, 0.034 + uvFp.y, topDist);
    let plinth = 1.0 - smoothstep(0.035 - uvFp.y, 0.035 + uvFp.y, v);
    windowMask *= (1.0 - smoothstep(0.02, 0.09, cornice)) * (1.0 - smoothstep(0.02, 0.07, plinth));

    let faceHash = i32(floor(input.extra.x * 13.0));
    let cellId = vec3i(i32(floor(coord.x / cell.x)), i32(floor(v / cell.y)), faceHash);
    let rnd = cellHash(cellId, seed);
    let litProb = windowLitProbability(scene.nightBlend, scene.goldenBlend);
    let lit = select(0.0, 1.0, rnd.x < litProb);
    let glowHue = mix(vec3f(1.0, 0.78, 0.48), vec3f(0.68, 0.85, 1.0), select(0.0, 0.45, rnd.z > 0.58));
    // Fade window emissive when zoomed out so filtered cell average never turns whole walls yellow!
    let cellDensity = max(uvFp.x / max(cell.x, 1e-4), uvFp.y / max(cell.y, 1e-4));
    let zoomEmissiveFade = mix(1.0, 0.26, saturate(cellDensity * 2.2 - 0.35));
    let wallBase = moonlitWallTint(input.tint, scene.nightBlend);

    if (mat == MATERIAL_GLASS) {
      let mullion = cellRect(coord, vec2f(cell.x * 0.5, floorHeight), vec2f(cell.x * 0.22, floorHeight * 0.40), uvFp);
      albedo = mix(wallBase * 0.55 + vec3f(0.04, 0.05, 0.08), wallBase * 0.22, mullion);
      albedo = mix(albedo, input.trimTint * mix(0.95, 0.72, scene.nightBlend), cornice);
      specular = mix(0.35, 0.92, mullion);
      emission = glowHue * lit * mullion * windowEmissionStrength(scene.nightBlend, scene.goldenBlend, 0.36) * zoomEmissiveFade;
    } else {
      let glassColor = mix(vec3f(0.11, 0.16, 0.24), vec3f(0.18, 0.23, 0.30), rnd.y);
      albedo = mix(wallBase, glassColor, windowMask);
      // Category-colored top cornice band gives crisp insti.app readability inside Modular City walls!
      albedo = mix(albedo, input.trimTint * mix(1.0, 0.68, scene.nightBlend), cornice * 0.90);
      // Dark grounded stone plinth at base
      albedo = mix(albedo, wallBase * 0.56, plinth);
      specular = windowMask * 0.55;
      emission = glowHue * lit * windowMask * windowEmissionStrength(scene.nightBlend, scene.goldenBlend, 0.55) * zoomEmissiveFade;

      // Subtle warm shopfront awnings & signage on restaurants/shops (Gate 2 Market + canteens)!
      if (facade == FACADE_STOREFRONT) {
        let awning = (1.0 - smoothstep(0.05, 0.15 + uvFp.y, v)) * smoothstep(0.02, 0.045 + uvFp.y, v);
        albedo = mix(albedo, input.trimTint * mix(1.0, 0.75, scene.nightBlend), awning * 0.72);
        emission += mix(vec3f(1.0, 0.78, 0.48), input.trimTint * 1.15, 0.50) * awning * mix(0.05, 0.52, scene.nightBlend) * zoomEmissiveFade;
      }

      // Subtle storey line between floors
      let floorPhase = fract(v / floorHeight);
      let floorLine = 1.0 - smoothstep(0.007, 0.017 + uvFp.y, min(floorPhase, 1.0 - floorPhase) * floorHeight);
      albedo *= 1.0 - floorLine * 0.14 * (1.0 - windowMask);
    }

    // Subtle crisp accent strip just under the roof cornice on named landmarks!
    if (isNamed) {
      let strip = 1.0 - smoothstep(0.008, 0.014 + uvFp.y, abs(topDist - 0.05));
      emission += input.trimTint * strip * mix(0.10, 0.48, scene.nightBlend);
      albedo = mix(albedo, input.trimTint * 1.08, strip * 0.58);
    }

    occlusion = mix(0.62, 1.0, smoothstep(0.0, 0.26, v));
  } else if (mat == MATERIAL_ROOF_TOP) {
    // Clean flat Modular City roof deck (real 3D parapet rim strips handle category edges — zero radial spokes!)
    let gravel = cellHash(vec3i(floor(input.worldPosition * 4.5)), seed).x;
    let isParapet = input.extra.w > 0.5;
    if (isParapet) {
      let parapetColor = mix(input.trimTint, vec3f(dot(input.trimTint, vec3f(0.3, 0.59, 0.11))), 0.18) * 0.90;
      albedo = parapetColor;
      if (isNamed) {
        emission += input.trimTint * scene.nightBlend * 0.30;
      }
      occlusion = 0.96;
    } else {
      let deckBase = mix(vec3f(0.56, 0.55, 0.52), vec3f(0.12, 0.16, 0.24), scene.nightBlend) * (0.93 + 0.12 * gravel);
      // Subtle category tint wash so roofs echo building category harmoniously
      albedo = mix(deckBase, input.trimTint * 0.72, 0.14);
      occlusion = 0.88;
    }
  } else if (mat == MATERIAL_CAMPUS_LAWN) {
    // Real NIT Agartala campus boundary lawn with Modular City park mowing stripes!
    let p = input.worldPosition.xz;
    let stripes = 0.5 + 0.5 * sin((p.x + p.y * 0.45) * 1.45);
    let micro = cellHash(vec3i(i32(floor(p.x * 3.0)), 0, i32(floor(p.y * 3.0))), 23u).x;
    let grassDay = mix(vec3f(0.32, 0.49, 0.21), vec3f(0.38, 0.56, 0.24), stripes) * (0.95 + 0.08 * micro);
    let grassNight = mix(vec3f(0.06, 0.11, 0.09), vec3f(0.08, 0.14, 0.10), stripes);
    albedo = mix(grassDay, grassNight, scene.nightBlend);
    occlusion = 0.98;
  } else if (mat == MATERIAL_SLAB) {
    // Earth strata on the campus boundary slab edge (signature Modular City look!)
    let depth = input.wallUv.y;
    var strata = vec3f(0.55, 0.38, 0.26);
    if (depth < 0.08) {
      strata = vec3f(0.36, 0.48, 0.22);
    } else if (depth < 0.22) {
      strata = vec3f(0.48, 0.33, 0.22);
    } else {
      strata = vec3f(0.62, 0.47, 0.32);
    }
    let grain = cellHash(vec3i(i32(floor(input.wallUv.x * 10.0)), i32(floor(depth * 24.0)), 0), 17u).x;
    albedo = mix(strata, strata * 0.28, scene.nightBlend) * (0.9 + 0.12 * grain);
  } else if (mat == MATERIAL_ROAD) {
    let p = input.worldPosition.xz;
    let cell = vec2u(vec2i(floor(p * 12.0)) + vec2i(4096));
    let grain = f32(((cell.x * 73856093u) ^ (cell.y * 19349663u)) % 1024u) / 1024.0;
    albedo = mix(input.tint, input.tint * 0.40, scene.nightBlend) * (0.93 + 0.10 * grain);
    // Subtle streetlamp pool feel on main roads at night
    let roadKind = input.extra.w;
    if (roadKind > 0.5 && scene.nightBlend > 0.05) {
      let pool = 0.5 + 0.5 * sin(input.wallUv.x * 1.45);
      emission += vec3f(0.86, 0.82, 0.68) * scene.nightBlend * pow(pool, 7.0) * 0.09;
    }
    occlusion = 0.96;
  } else if (mat == MATERIAL_ROAD_STRIPE) {
    albedo = mix(vec3f(0.92, 0.80, 0.44), vec3f(0.95, 0.82, 0.46), scene.nightBlend);
    emission = vec3f(0.95, 0.78, 0.35) * scene.nightBlend * 0.18;
  } else if (mat == MATERIAL_ZONE_OVERLAY) {
    // Subtle outer district zone surfaces (TSR Camp olive-stone compound & Gate 2 Market plaza)
    let p = input.worldPosition.xz;
    let grain = cellHash(vec3i(i32(floor(p.x * 4.0)), 0, i32(floor(p.y * 4.0))), 31u).x;
    albedo = mix(input.tint, input.tint * 0.24, scene.nightBlend) * (0.94 + 0.10 * grain);
    occlusion = 0.96;
  } else if (mat == MATERIAL_WATER_POOL) {
    // Glossy turquoise NITA Swimming Pool with crisp lane shimmer
    let p = input.worldPosition.xz;
    let lane = 0.5 + 0.5 * sin(input.wallUv.x * 9.0);
    let poolDay = mix(vec3f(0.14, 0.56, 0.72), vec3f(0.22, 0.68, 0.82), lane * 0.45);
    albedo = mix(poolDay, vec3f(0.06, 0.24, 0.36), scene.nightBlend);
    specular = 0.9;
    emission = vec3f(0.10, 0.45, 0.62) * scene.nightBlend * 0.35;
  } else if (mat == MATERIAL_SPORTS_TURF) {
    // Vibrant NITA Stadium turf with subtle mowing stripes
    let p = input.worldPosition.xz;
    let stripes = 0.5 + 0.5 * sin((p.x + p.y * 0.2) * 3.0);
    let turfDay = mix(vec3f(0.24, 0.52, 0.22), vec3f(0.29, 0.58, 0.25), stripes);
    albedo = mix(turfDay, vec3f(0.05, 0.12, 0.08), scene.nightBlend);
    occlusion = 0.98;
  }

  // Soft category dimming + gentle context muting around selected building (keeps full campus readable!)
  if ((mat == MATERIAL_FACADE || mat == MATERIAL_GLASS || mat == MATERIAL_ROOF_TOP) && category < 9u) {
    let isDimmed = (scene.activeCategoryMask & (1u << category)) == 0u && !selected && !hovered;
    albedo = applyCategoryDim(albedo, category, scene.activeCategoryMask, selected || hovered, scene.nightBlend);
    if (isDimmed) {
      emission *= 0.18;
      specular *= 0.25;
    } else if (scene.selectedBuilding != 0u && !selected && !hovered) {
      // Stronger cool/slate separation in Day mode so vermilion-rimmed selection pops instantly!
      let luma = dot(albedo, vec3f(0.299, 0.587, 0.114));
      let coolTint = mix(vec3f(0.56, 0.61, 0.69), vec3f(0.08, 0.10, 0.15), scene.nightBlend);
      let desat = mix(albedo, vec3f(luma), mix(0.42, 0.28, scene.nightBlend));
      albedo = mix(desat, coolTint, mix(0.32, 0.18, scene.nightBlend));
      emission *= 0.65;
    }
  }

  let pulseGlow = 0.80 + 0.20 * sin(scene.selectedRing.w * 4.2);
  let darkMode = saturate(max(scene.nightBlend, scene.goldenBlend * 0.75));
  if (selected) {
    emission += scene.highlightColor * mix(0.22, 0.28, darkMode) * pulseGlow;
    if (mat == MATERIAL_ROOF_TOP) {
      albedo = mix(albedo, scene.highlightColor, mix(0.24, 0.18, darkMode));
      emission += scene.highlightColor * mix(0.14, 0.22, darkMode) * pulseGlow;
    }
  } else if (hovered) {
    emission += scene.highlightColor * 0.14;
  }

  // Double-ring high-contrast ground halo (dark + white + vermilion in Day; neon cyan in Evening/Night)!
  if (mat == MATERIAL_CAMPUS_LAWN || mat == MATERIAL_ZONE_OVERLAY) {
    let halo = selectionHalo(input.worldPosition.xz, scene.selectedRing, max(worldFp.x, worldFp.z));
    if (halo.x > 0.001) {
      albedo = applySelectionHaloColor(albedo, halo, scene.highlightColor, scene.nightBlend, scene.goldenBlend);
      emission = mix(emission, select(vec3f(0.02), scene.highlightColor * 1.15, halo.y < 0.5 || darkMode > 0.5), halo.x * mix(0.45, 0.95, darkMode));
    }
  }

  let shadow = sunShadow(shadowMap, shadowSampler, scene.lightViewProjection, input.worldPosition, normal);
  var radiance = shade(albedo, normal, scene.sunDirection, scene.sunColor, scene.skyColor, shadow, occlusion, scene.nightBlend);
  if (specular > 0.0) {
    let fresnel = 0.04 + 0.96 * pow(1.0 - saturate(dot(normal, view)), 5.0);
    let reflected = skyReflection(reflect(-view, normal), scene.nightBlend);
    let highlight = pow(saturate(dot(reflect(-scene.sunDirection, normal), view)), 60.0) * shadow;
    radiance += specular * (reflected * mix(0.12, 1.0, fresnel) * 0.6 + scene.sunColor * highlight);
  }
  radiance += emission;
  return finish(radiance, input.worldPosition, scene.fogColor, scene.exposure);
}
