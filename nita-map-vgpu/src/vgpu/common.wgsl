import { linearToSrgb3, tonemapAces } from "@vgpu/wgsl-std/color";

// Shared by every NIT Agartala city/campus shader (adapted from vgpu example:modular-city).
// Supports 9 categories (bitmask filtering + lift) and dynamic expanded boardHalf extents.

export struct Camera {
  viewProjection: mat4x4f,
  eye: vec3f,
  pixelScale: f32,
}

export struct Scene {
  lightViewProjection: mat4x4f,
  sunDirection: vec3f,
  nightBlend: f32,
  sunColor: vec3f,
  selectedBuilding: u32,
  skyColor: vec3f,
  selectedNeighborhood: u32,
  fogColor: vec3f,
  exposure: f32,
  highlightColor: vec3f,
  outlineWidth: f32,
  activeCategoryMask: u32,
  goldenBlend: f32,
  heightScaleRatio: f32,
  hoveredBuilding: u32,
  boardHalf: vec4f, // xy = BOARD_HALF (XZ), zw = OUTER_HALF (XZ)
  selectedRing: vec4f, // xy = selected center XZ, z = ring radius (0 = none), w = elapsed seconds
  neighborhoodLift: array<vec4f, 10>,
}

export const MATERIAL_FACADE: u32 = 0u;
export const MATERIAL_GLASS: u32 = 1u;
export const MATERIAL_ROOF: u32 = 2u;
export const MATERIAL_PLAIN: u32 = 3u;
export const MATERIAL_SLAB: u32 = 4u;
export const MATERIAL_FOLIAGE: u32 = 5u;
export const MATERIAL_TRUNK: u32 = 6u;
export const MATERIAL_ROAD: u32 = 7u;
export const MATERIAL_ROAD_STRIPE: u32 = 8u;
export const MATERIAL_CAMPUS_LAWN: u32 = 9u;
export const MATERIAL_ROOF_TOP: u32 = 10u;
export const MATERIAL_ZONE_OVERLAY: u32 = 11u;
export const MATERIAL_WATER_POOL: u32 = 12u;
export const MATERIAL_SPORTS_TURF: u32 = 13u;

export const MAX_CATEGORY_COUNT: u32 = 9u;
export const SHADOW_TEXEL: f32 = 1.0 / 2048.0;

export fn axisLengths(world: mat4x4f) -> vec3f {
  return vec3f(length(world[0].xyz), length(world[1].xyz), length(world[2].xyz));
}

export fn isCategoryVisible(category: u32, activeMask: u32) -> bool {
  if (category >= MAX_CATEGORY_COUNT) {
    return true;
  }
  return (activeMask & (1u << category)) != 0u;
}

export fn sunShadow(
  map: texture_depth_2d,
  comparison: sampler_comparison,
  lightViewProjection: mat4x4f,
  worldPosition: vec3f,
  normal: vec3f,
) -> f32 {
  let offsetPosition = worldPosition + normal * 0.06;
  let clip = lightViewProjection * vec4f(offsetPosition, 1.0);
  let ndc = clip.xyz / clip.w;
  let uv = vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0)) || ndc.z > 1.0) {
    return 1.0;
  }
  var lit = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let offset = vec2f(f32(x), f32(y)) * SHADOW_TEXEL * 1.25;
      lit += textureSampleCompareLevel(map, comparison, uv + offset, ndc.z - 0.002);
    }
  }
  return lit / 9.0;
}

export fn hemisphere(normal: vec3f, sky: vec3f, nightBlend: f32) -> vec3f {
  let up = normal.y * 0.5 + 0.5;
  let groundBounce = mix(vec3f(0.30, 0.25, 0.20) * 0.55, vec3f(0.04, 0.06, 0.11), nightBlend);
  return mix(groundBounce, sky, up);
}

export fn shade(
  albedo: vec3f,
  normal: vec3f,
  sunDirection: vec3f,
  sunColor: vec3f,
  sky: vec3f,
  shadow: f32,
  occlusion: f32,
  nightBlend: f32,
) -> vec3f {
  let diffuse = max(dot(normal, sunDirection), 0.0) * shadow;
  return albedo * (sunColor * diffuse + hemisphere(normal, sky, nightBlend) * occlusion);
}

export fn applyCategoryDim(
  albedo: vec3f,
  category: u32,
  activeMask: u32,
  isHighlighted: bool,
  nightBlend: f32,
) -> vec3f {
  if (isCategoryVisible(category, activeMask) || isHighlighted) {
    return albedo;
  }
  let luma = dot(albedo, vec3f(0.299, 0.587, 0.114));
  let muted = mix(vec3f(luma), albedo, 0.20);
  let dimTarget = mix(vec3f(0.46, 0.45, 0.44), vec3f(0.08, 0.10, 0.15), nightBlend);
  return mix(muted, dimTarget, 0.60);
}

export fn selectionHalo(worldXZ: vec2f, selectedRing: vec4f, footprint: f32) -> vec2f {
  // Returns (alpha, styleCode): styleCode 0 = accent pulse, 1 = dark contrast ring, 2 = white inner ring.
  let radius = selectedRing.z;
  if (radius <= 0.01) {
    return vec2f(0.0, 0.0);
  }
  let d = length(worldXZ - selectedRing.xy);
  if (d > radius * 2.25) {
    return vec2f(0.0, 0.0);
  }
  let aa = max(footprint * 1.4, 0.032);
  let darkOuter = 1.0 - smoothstep(0.075, 0.075 + aa, abs(d - radius * 1.08));
  let whiteMid = 1.0 - smoothstep(0.065, 0.065 + aa, abs(d - radius * 0.99));
  let pulsePhase = fract(selectedRing.w * 0.62);
  let pulseRadius = radius * (1.06 + pulsePhase * 0.95);
  let pulseRing = (1.0 - pulsePhase) * (1.0 - smoothstep(0.095, 0.095 + aa * 1.5, abs(d - pulseRadius)));
  let innerFill = (1.0 - smoothstep(radius * 0.50, radius * 1.05, d)) * 0.24;

  var best = max(pulseRing * 0.92, innerFill);
  var kind = 0.0;
  if (whiteMid * 0.98 > best) {
    best = whiteMid * 0.98;
    kind = 2.0;
  }
  if (darkOuter * 0.96 > best) {
    best = darkOuter * 0.96;
    kind = 1.0;
  }
  return vec2f(saturate(best), kind);
}

export fn applySelectionHaloColor(
  baseColor: vec3f,
  halo: vec2f,
  accent: vec3f,
  nightBlend: f32,
  goldenBlend: f32,
) -> vec3f {
  if (halo.x <= 0.001) {
    return baseColor;
  }
  let darkMode = saturate(max(nightBlend, goldenBlend * 0.75));
  var ringCol = accent;
  if (halo.y > 1.5) {
    ringCol = mix(vec3f(1.0, 1.0, 1.0), accent * 1.25, darkMode * 0.6);
  } else if (halo.y > 0.5) {
    ringCol = mix(vec3f(0.06, 0.07, 0.09), accent, darkMode);
  }
  return mix(baseColor, ringCol, halo.x * mix(0.95, 0.85, darkMode));
}

export fn finish(radiance: vec3f, worldPosition: vec3f, fogColor: vec3f, exposure: f32) -> vec4f {
  let mapped = linearToSrgb3(tonemapAces(radiance * exposure));
  let fog = smoothstep(98.0, 295.0, length(worldPosition.xz));
  return vec4f(mix(mapped, fogColor, fog), 1.0);
}

export fn windowLitProbability(nightBlend: f32, goldenBlend: f32) -> f32 {
  return mix(mix(0.12, 0.28, goldenBlend), 0.42, nightBlend);
}

export fn windowEmissionStrength(nightBlend: f32, goldenBlend: f32, baseDay: f32) -> f32 {
  return mix(mix(baseDay * 0.55, baseDay * 1.18, goldenBlend), baseDay * 1.42, nightBlend);
}

export fn moonlitWallTint(base: vec3f, nightBlend: f32) -> vec3f {
  // Cool slate/indigo walls at night (#1e293b - #334155 feel) — never flat yellow!
  let luma = dot(base, vec3f(0.299, 0.587, 0.114));
  let coolSlate = mix(vec3f(0.11, 0.16, 0.26), vec3f(0.20, 0.26, 0.36), saturate(luma * 1.15));
  let preserved = mix(coolSlate, base * vec3f(0.42, 0.50, 0.68), 0.28);
  return mix(base, preserved, saturate(nightBlend));
}
