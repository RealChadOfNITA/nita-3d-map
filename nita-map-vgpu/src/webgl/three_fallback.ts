// High-parity Three.js (WebGL2) fallback renderer for Android WebView & WebGPU-blocked browsers.
// Builds geometry directly from the live WebGPU data pipeline (buildCampusMesh + createCampusCity:
// all 247 refined buildings, 170 roads, 13 hero structures, Knowledge Park, RNT Hostel radial hub,
// auditorium roofs, 3 gates, TSR Camp, Gate 2 Market, swimming pool, and ~1,100 instanced trees).
// Zero dependency on the old Phase 1 nita_campus.glb or Draco WASM.

import * as THREE from "three";
import { orbitRig, rigPose, smoothRig, srgb, type OrbitRig, type Pose } from "vgpu/scene";

import { createCampusCity, MESHES, type CampusCity, type MeshKind } from "../campus/campus_city";
import type { OverrideMap } from "../campus/dev_overrides";
import {
  buildCampusMesh,
  CAMPUS_VERTEX_STRIDE,
  patchBuildingStyle,
  type BuiltCampusMesh,
} from "../campus/geometry";
import {
  BOARD_HALF_X,
  BOARD_HALF_Z,
  CAMPUS_DATA,
  CATEGORY_INDEX,
  HERO_FOCUS_WORLD_XZ,
  OUTER_HALF_X,
  OUTER_HALF_Z,
  SLAB_TOP_Y,
  WORLD_SCALE,
  buildingWorldHeight,
  categoryMaskForFilter,
  gpsToWorldXZ,
  metersToWorldXZ,
  type CategoryId,
  type FilterPillId,
  type MoodId,
} from "../campus/types";
import { installOrbitInput, type HoverEvent, type OrbitInput, type TapEvent } from "../vgpu/orbit-input";
import { HOME_VIEW, LENS } from "../vgpu/pipeline";
import type {
  CampusRendererCallbacks,
  CampusRendererHandle,
  LiveMarkerInput,
  ProjectedPin,
} from "../vgpu/renderer";

interface MoodPreset {
  readonly sunDirection: readonly [number, number, number];
  readonly sunColor: readonly [number, number, number];
  readonly skyColor: readonly [number, number, number];
  readonly fogColor: readonly [number, number, number];
  readonly highlightColor: readonly [number, number, number];
  readonly exposure: number;
  readonly nightBlend: number;
  readonly goldenBlend: number;
}

function norm3(v: readonly [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function lerp3(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  t: number
): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

// Exact same 4-stage lighting presets as src/vgpu/pipeline.ts
const MOOD_PRESETS: Record<MoodId, MoodPreset> = {
  morning: {
    sunDirection: norm3([0.78, 0.34, 0.50]),
    sunColor: [2.75, 2.15, 1.72],
    skyColor: [0.58, 0.72, 0.92],
    fogColor: [0.87, 0.86, 0.90],
    highlightColor: srgb("#ff4d2e") as [number, number, number],
    exposure: 0.96,
    nightBlend: 0,
    goldenBlend: 0.22,
  },
  day: {
    sunDirection: norm3([-0.22, 0.88, 0.42]),
    sunColor: [2.85, 2.66, 2.38],
    skyColor: [0.50, 0.68, 0.92],
    fogColor: [0.83, 0.89, 0.95],
    highlightColor: srgb("#ff4d2e") as [number, number, number],
    exposure: 0.94,
    nightBlend: 0,
    goldenBlend: 0,
  },
  golden: {
    sunDirection: norm3([-0.82, 0.25, 0.48]),
    sunColor: [3.25, 1.68, 0.96],
    skyColor: [0.46, 0.34, 0.54],
    fogColor: [0.86, 0.63, 0.52],
    highlightColor: srgb("#22f3ff") as [number, number, number],
    exposure: 0.98,
    nightBlend: 0.20,
    goldenBlend: 1,
  },
  night: {
    sunDirection: norm3([0.38, 0.72, -0.58]),
    sunColor: [0.56, 0.71, 1.0],
    skyColor: [0.14, 0.21, 0.38],
    fogColor: [0.03, 0.05, 0.10],
    highlightColor: srgb("#22f3ff") as [number, number, number],
    exposure: 1.08,
    nightBlend: 1,
    goldenBlend: 0,
  },
};

const HERO_CAMERA_PRESETS: Record<string, { distance: number; pitch: number; yaw?: number }> = {
  poi_knowledge_park: { distance: 15, pitch: 0.85, yaw: -0.25 },
  BLDG_visvesvaraya_auditorium: { distance: 19, pitch: 0.56, yaw: 0.85 },
  poi_visvesvaraya_audi: { distance: 19, pitch: 0.56, yaw: 0.85 },
  BLDG_new_auditorium: { distance: 17, pitch: 0.60, yaw: 0.25 },
  poi_new_audi: { distance: 17, pitch: 0.60, yaw: 0.25 },
  BLDG_kv_nit_agartala_math_dept: { distance: 18, pitch: 0.56, yaw: 0.78 },
  poi_kv_math: { distance: 18, pitch: 0.56, yaw: 0.78 },
  BLDG_golden_jubilee_knowledge_centre_central_library: { distance: 22, pitch: 0.54, yaw: 0.62 },
  BLDG_administrative_block_ab1: { distance: 22, pitch: 0.52, yaw: 0.42 },
  BLDG_integrated_sports_indoor_hall: { distance: 28, pitch: 0.58, yaw: 0.52 },
  BLDG_abv_sports_arena_dome: { distance: 26, pitch: 0.56, yaw: 0.55 },
  poi_sports_complex: { distance: 28, pitch: 0.58, yaw: 0.52 },
  BLDG_civil_workshop: { distance: 20, pitch: 0.58, yaw: 0.70 },
  BLDG_civil_workshop_vaulted_annex: { distance: 20, pitch: 0.58, yaw: 0.70 },
  poi_civil_workshop: { distance: 20, pitch: 0.58, yaw: 0.70 },
  poi_radial_garden: { distance: 17, pitch: 0.82, yaw: 0.12 },
  poi_bj_square: { distance: 18, pitch: 0.62, yaw: 0.58 },
  BLDG_bj_square_zone_p: { distance: 18, pitch: 0.62, yaw: 0.58 },
  poi_gate_2: { distance: 24, pitch: 0.54, yaw: -0.65 },
  poi_gate2_market: { distance: 24, pitch: 0.54, yaw: -0.65 },
  poi_tsr_camp: { distance: 32, pitch: 0.62, yaw: 0.45 },
  poi_rnt_hostel: { distance: 32, pitch: 0.68, yaw: 0.35 },
  BLDG_rnt_hostel_central_mess_hub: { distance: 32, pitch: 0.68, yaw: 0.35 },
  BLDG_rnt_hostel_nnw_tower: { distance: 28, pitch: 0.62, yaw: 0.42 },
  BLDG_rnt_hostel_block_4: { distance: 28, pitch: 0.62, yaw: 0.38 },
  BLDG_rnt_hostel_block_3: { distance: 28, pitch: 0.62, yaw: 0.32 },
  BLDG_rnt_hostel_sw_wing: { distance: 28, pitch: 0.62, yaw: 0.35 },
};

const SHADOW_SIZE = 1024;
const OUTLINE_CSS_PX = 4.6;
const CAMERA_TIME_CONSTANT = 0.18;
const FIT_ASPECT = 1.25;
const MAX_FIT = 2.25;
const LENS_RISE = 0.08;

const isTouchOnlyDevice = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(hover: none)").matches;

// ---- Shared GLSL ES 3.00 library (exact 1:1 port of src/vgpu/common.wgsl) ----
const GLSL_COMMON = /* glsl */ `
precision highp float;

const float MATERIAL_FACADE = 0.0;
const float MATERIAL_GLASS = 1.0;
const float MATERIAL_ROOF = 2.0;
const float MATERIAL_PLAIN = 3.0;
const float MATERIAL_SLAB = 4.0;
const float MATERIAL_FOLIAGE = 5.0;
const float MATERIAL_TRUNK = 6.0;
const float MATERIAL_ROAD = 7.0;
const float MATERIAL_ROAD_STRIPE = 8.0;
const float MATERIAL_CAMPUS_LAWN = 9.0;
const float MATERIAL_ROOF_TOP = 10.0;
const float MATERIAL_ZONE_OVERLAY = 11.0;
const float MATERIAL_WATER_POOL = 12.0;
const float MATERIAL_SPORTS_TURF = 13.0;

const float SHADOW_TEXEL = 1.0 / ${SHADOW_SIZE}.0;

uniform mat4 uLightVP;
uniform vec3 uSunDir;
uniform float uNightBlend;
uniform vec3 uSunColor;
uniform float uSelectedId;
uniform vec3 uSkyColor;
uniform vec3 uFogColor;
uniform float uExposure;
uniform vec3 uHighlightColor;
uniform float uOutlineWidth;
uniform float uGoldenBlend;
uniform float uHeightScale;
uniform float uHoveredId;
uniform float uPixelScale;
uniform vec4 uBoardHalf;
uniform vec4 uSelectedRing;
uniform float uCatVisible[9];
uniform float uCatLift[9];
uniform sampler2D uShadowMap;

float saturate(float x) { return clamp(x, 0.0, 1.0); }

float catVisible(float cat) {
  int i = int(floor(cat + 0.5));
  if (i < 0 || i >= 9) return 1.0;
  return uCatVisible[i];
}

float catLift(float cat) {
  int i = int(floor(cat + 0.5));
  if (i < 0 || i >= 9) return 0.0;
  return uCatLift[i];
}

float sunShadow(vec3 worldPos, vec3 n) {
  vec3 offsetPos = worldPos + n * 0.08;
  vec4 clip = uLightVP * vec4(offsetPos, 1.0);
  vec3 ndc = clip.xyz / clip.w;
  vec2 uv = ndc.xy * 0.5 + 0.5;
  float depthRef = ndc.z * 0.5 + 0.5;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || depthRef > 1.0) {
    return 1.0;
  }
  float lit = 0.0;
  float bias = 0.0024;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      float mapD = texture(uShadowMap, uv + vec2(float(x), float(y)) * SHADOW_TEXEL * 1.15).r;
      lit += (depthRef - bias <= mapD) ? 1.0 : 0.0;
    }
  }
  return lit / 9.0;
}

vec3 hemisphere(vec3 n, vec3 sky, float nightBlend) {
  float up = n.y * 0.5 + 0.5;
  vec3 groundBounce = mix(vec3(0.30, 0.25, 0.20) * 0.55, vec3(0.04, 0.06, 0.11), nightBlend);
  return mix(groundBounce, sky, up);
}

vec3 shade(vec3 albedo, vec3 n, vec3 sunDir, vec3 sunCol, vec3 sky, float shadow, float occlusion, float nightBlend) {
  float diff = max(dot(n, sunDir), 0.0) * shadow;
  return albedo * (sunCol * diff + hemisphere(n, sky, nightBlend) * occlusion);
}

vec3 linearToSrgb3(vec3 v) {
  vec3 lo = v * 12.92;
  vec3 hi = 1.055 * pow(max(v, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
  return mix(hi, lo, step(v, vec3(0.0031308)));
}

vec3 tonemapAces(vec3 v) {
  return clamp((v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14), 0.0, 1.0);
}

vec4 finish(vec3 radiance, vec3 worldPos, vec3 fogColor, float exposure) {
  vec3 mapped = linearToSrgb3(tonemapAces(radiance * exposure));
  float fog = smoothstep(98.0, 295.0, length(worldPos.xz));
  return vec4(mix(mapped, fogColor, fog), 1.0);
}

vec3 applyCategoryDim(vec3 albedo, float category, bool isHighlighted, float nightBlend) {
  if (catVisible(category) > 0.5 || isHighlighted) return albedo;
  float luma = dot(albedo, vec3(0.299, 0.587, 0.114));
  vec3 muted = mix(vec3(luma), albedo, 0.20);
  vec3 dimTarget = mix(vec3(0.46, 0.45, 0.44), vec3(0.08, 0.10, 0.15), nightBlend);
  return mix(muted, dimTarget, 0.60);
}

vec2 selectionHalo(vec2 worldXZ, vec4 selectedRing, float footprint) {
  float radius = selectedRing.z;
  if (radius <= 0.01) return vec2(0.0);
  float d = length(worldXZ - selectedRing.xy);
  if (d > radius * 2.25) return vec2(0.0);
  float aa = max(footprint * 1.4, 0.032);
  float darkOuter = 1.0 - smoothstep(0.075, 0.075 + aa, abs(d - radius * 1.08));
  float whiteMid = 1.0 - smoothstep(0.065, 0.065 + aa, abs(d - radius * 0.99));
  float pulsePhase = fract(selectedRing.w * 0.62);
  float pulseRadius = radius * (1.06 + pulsePhase * 0.95);
  float pulseRing = (1.0 - pulsePhase) * (1.0 - smoothstep(0.095, 0.095 + aa * 1.5, abs(d - pulseRadius)));
  float innerFill = (1.0 - smoothstep(radius * 0.50, radius * 1.05, d)) * 0.24;

  float best = max(pulseRing * 0.92, innerFill);
  float kind = 0.0;
  if (whiteMid * 0.98 > best) { best = whiteMid * 0.98; kind = 2.0; }
  if (darkOuter * 0.96 > best) { best = darkOuter * 0.96; kind = 1.0; }
  return vec2(saturate(best), kind);
}

vec3 applySelectionHaloColor(vec3 baseColor, vec2 halo, vec3 accent, float nightBlend, float goldenBlend) {
  if (halo.x <= 0.001) return baseColor;
  float darkMode = saturate(max(nightBlend, goldenBlend * 0.75));
  vec3 ringCol = accent;
  if (halo.y > 1.5) ringCol = mix(vec3(1.0), accent * 1.25, darkMode * 0.6);
  else if (halo.y > 0.5) ringCol = mix(vec3(0.06, 0.07, 0.09), accent, darkMode);
  return mix(baseColor, ringCol, halo.x * mix(0.95, 0.85, darkMode));
}

float windowLitProb(float nightBlend, float goldenBlend) {
  return mix(mix(0.12, 0.28, goldenBlend), 0.42, nightBlend);
}

float windowEmissionStr(float nightBlend, float goldenBlend, float baseDay) {
  return mix(mix(baseDay * 0.55, baseDay * 1.18, goldenBlend), baseDay * 1.42, nightBlend);
}

vec3 moonlitWallTint(vec3 base, float nightBlend) {
  float luma = dot(base, vec3(0.299, 0.587, 0.114));
  vec3 coolSlate = mix(vec3(0.11, 0.16, 0.26), vec3(0.20, 0.26, 0.36), saturate(luma * 1.15));
  vec3 preserved = mix(coolSlate, base * vec3(0.42, 0.50, 0.68), 0.28);
  return mix(base, preserved, saturate(nightBlend));
}

vec3 cellHash(vec3 p, float seed) {
  vec3 q = p + vec3(4096.0);
  float n = dot(q, vec3(127.1, 311.7, 74.7)) + seed * 19.19;
  return fract(sin(vec3(n, n + 269.5, n + 183.3)) * 43758.5453);
}

float cellRect(vec2 coord, vec2 spacing, vec2 halfSz, vec2 footprint) {
  vec2 local = abs((fract(coord / spacing) - 0.5) * spacing);
  vec2 edge = max(footprint, vec2(1e-4));
  vec2 inside = vec2(1.0) - smoothstep(halfSz - edge, halfSz + edge, local);
  float detail = inside.x * inside.y;
  float average = (halfSz.x * 2.0 / spacing.x) * (halfSz.y * 2.0 / spacing.y);
  float density = max(footprint.x / spacing.x, footprint.y / spacing.y);
  return mix(detail, average, saturate(density * 3.0 - 0.6));
}

vec3 skyReflection(vec3 dir, float nightBlend) {
  float up = saturate(dir.y * 0.5 + 0.5);
  vec3 horizon = mix(vec3(1.0, 0.78, 0.55), vec3(0.14, 0.22, 0.42), nightBlend);
  vec3 zenith = mix(vec3(0.32, 0.48, 0.72), vec3(0.05, 0.08, 0.18), nightBlend);
  return mix(horizon, zenith, pow(up, 0.6));
}
`;

// ---- 1. Ground plane shaders (1:1 port of src/vgpu/ground.wgsl) ----
const GROUND_VS = /* glsl */ `
precision highp float;
out vec3 vWorldPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const GROUND_FS = /* glsl */ `
${GLSL_COMMON}
in vec3 vWorldPos;
out vec4 fragColor;

float band(float d, float halfW, float fp) {
  return 1.0 - smoothstep(halfW - fp, halfW + fp, d);
}

void main() {
  vec2 p = vWorldPos.xz;
  float fp = max(fwidth(p.x), fwidth(p.y)) * 0.75;
  vec2 boardHalf = uBoardHalf.xy;
  vec2 outerHalf = uBoardHalf.zw;

  float edgeDist = max(abs(p.x) - boardHalf.x, abs(p.y) - boardHalf.y);
  float outerEdgeDist = max(abs(p.x) - outerHalf.x, abs(p.y) - outerHalf.y);
  float grain = fract(sin(dot(floor(p * 6.0), vec2(127.1, 311.7))) * 43758.5453);

  vec3 outerDay = vec3(0.68, 0.69, 0.57);
  vec3 outerNight = vec3(0.09, 0.11, 0.15);
  vec3 outerGround = mix(outerDay, outerNight, uNightBlend) * (0.95 + 0.08 * grain);

  vec3 plinthDay = vec3(0.78, 0.74, 0.67);
  vec3 plinthNight = vec3(0.14, 0.16, 0.21);
  vec3 plinth = mix(plinthDay, plinthNight, uNightBlend);

  vec3 floorDay = mix(vec3(0.84, 0.87, 0.91), vec3(0.95, 0.78, 0.64), uGoldenBlend * 0.65);
  vec3 floorNight = vec3(0.04, 0.06, 0.12);
  vec3 studioFloor = mix(floorDay, floorNight, uNightBlend);

  float baseMix = smoothstep(-fp, fp, edgeDist);
  float floorMix = smoothstep(-fp, fp, outerEdgeDist);
  vec3 albedo = mix(outerGround, plinth, baseMix);
  albedo = mix(albedo, studioFloor, floorMix);

  float innerBevel = band(abs(edgeDist), 0.14, fp);
  float outerBevel = band(abs(outerEdgeDist), 0.16, fp);
  albedo *= 1.0 - max(innerBevel * 0.18, outerBevel * 0.28);

  vec3 n = vec3(0.0, 1.0, 0.0);
  float shadow = sunShadow(vWorldPos, n);
  float occ = mix(1.0, 0.94, saturate(outerBevel));
  vec3 rad = shade(albedo, n, uSunDir, uSunColor, uSkyColor, shadow, occ, uNightBlend);
  vec2 halo = selectionHalo(p, uSelectedRing, fp);
  rad = applySelectionHaloColor(rad, halo, uHighlightColor, uNightBlend, uGoldenBlend);
  fragColor = finish(rad, vWorldPos, uFogColor, uExposure);
}
`;

// ---- 2. Campus mesh shaders (1:1 port of src/vgpu/campus_mesh.wgsl) ----
const CAMPUS_VS = /* glsl */ `
precision highp float;
in vec4 aWallUv;
in vec3 aTint;
in vec3 aTrimTint;
in float aPickId;
in float aMat;
in float aFacade;
in float aCat;
in float aIsNamed;
in vec4 aExtra;
in vec3 aOutlineNormal;

uniform float uHeightScale;
uniform float uSelectedId;
uniform float uCatLift[9];

out vec3 vWorldPos;
out vec3 vWorldNormal;
out vec4 vWallUv;
flat out vec3 vTint;
flat out vec3 vTrimTint;
flat out float vPickId;
flat out float vMat;
flat out float vFacade;
flat out float vCat;
flat out float vIsNamed;
out vec4 vExtra;

float liftOf(float cat) {
  int i = int(floor(cat + 0.5));
  if (i < 0 || i >= 9) return 0.0;
  return uCatLift[i];
}

void main() {
  vec3 wp = position;
  if (aMat < 1.5 || abs(aMat - 10.0) < 0.5) {
    float baseY = aExtra.z;
    wp.y = baseY + (wp.y - baseY) * uHeightScale;
    if (aCat < 8.5) wp.y += liftOf(aCat);
    if (uSelectedId > 0.5 && abs(aPickId - uSelectedId) < 0.5) wp.y += 0.14;
  }
  vWorldPos = wp;
  vWorldNormal = normal;
  vWallUv = vec4(aWallUv.x, aWallUv.y * uHeightScale, aWallUv.z, aWallUv.w * uHeightScale);
  vTint = aTint;
  vTrimTint = aTrimTint;
  vPickId = aPickId;
  vMat = aMat;
  vFacade = aFacade;
  vCat = aCat;
  vIsNamed = aIsNamed;
  vExtra = aExtra;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const CAMPUS_OUTLINE_VS = /* glsl */ `
precision highp float;
in float aPickId;
in float aMat;
in float aCat;
in vec4 aExtra;
in vec3 aOutlineNormal;

uniform float uHeightScale;
uniform float uSelectedId;
uniform float uCatLift[9];
uniform float uOutlineWidth;
uniform float uPixelScale;
uniform vec4 uSelectedRing;

float liftOf(float cat) {
  int i = int(floor(cat + 0.5));
  if (i < 0 || i >= 9) return 0.0;
  return uCatLift[i];
}

void main() {
  if (uSelectedId < 0.5 || abs(aPickId - uSelectedId) > 0.5 || normal.y > 0.5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec3 wp = position;
  if (aMat < 1.5 || abs(aMat - 10.0) < 0.5) {
    float baseY = aExtra.z;
    wp.y = baseY + (wp.y - baseY) * uHeightScale;
    if (aCat < 8.5) wp.y += liftOf(aCat);
    wp.y += 0.14;
  }
  float pulse = 0.88 + 0.22 * sin(uSelectedRing.w * 4.5);
  float width = uOutlineWidth * pulse * uPixelScale * length(wp - cameraPosition);
  vec3 on = length(aOutlineNormal) > 0.001 ? normalize(aOutlineNormal) : normal;
  vec3 grown = wp + on * width;
  gl_Position = projectionMatrix * viewMatrix * vec4(grown, 1.0);
}
`;

const OUTLINE_FS = /* glsl */ `
precision highp float;
uniform vec3 uHighlightColor;
uniform float uNightBlend;
uniform float uGoldenBlend;
out vec4 fragColor;
void main() {
  float darkMode = clamp(max(uNightBlend, uGoldenBlend * 0.75), 0.0, 1.0);
  vec3 dayRim = mix(uHighlightColor, vec3(0.10, 0.04, 0.03), 0.16);
  vec3 nightRim = mix(uHighlightColor, vec3(1.0), 0.28);
  fragColor = vec4(mix(dayRim, nightRim, darkMode), 1.0);
}
`;

const CAMPUS_FS = /* glsl */ `
${GLSL_COMMON}
// One 3.4 m storey at HEIGHT_SCALE; window sizes were tuned for 0.36 and follow it.
const float FLOOR = 0.204;
in vec3 vWorldPos;
in vec3 vWorldNormal;
in vec4 vWallUv;
flat in vec3 vTint;
flat in vec3 vTrimTint;
flat in float vPickId;
flat in float vMat;
flat in float vFacade;
flat in float vCat;
flat in float vIsNamed;
in vec4 vExtra;
out vec4 fragColor;

void main() {
  vec2 uvFp = fwidth(vWallUv.xy);
  vec3 worldFp = fwidth(vWorldPos);
  vec3 n = normalize(vWorldNormal);
  vec3 view = normalize(cameraPosition - vWorldPos);
  float seed = max(1.0, vExtra.y);
  bool selected = uSelectedId > 0.5 && abs(vPickId - uSelectedId) < 0.5;
  bool hovered = uHoveredId > 0.5 && abs(vPickId - uHoveredId) < 0.5;
  bool isNamed = vIsNamed > 0.5;

  vec3 albedo = vTint;
  vec3 emission = vec3(0.0);
  float specular = 0.0;
  float occlusion = 1.0;

  if (vMat < 1.5) {
    float u = vWallUv.x;
    float v = vWallUv.y;
    float faceWidth = max(0.35, vWallUv.z);
    float height = max(0.16, vWallUv.w);

    float floorCount = max(1.0, round(height / FLOOR));
    float floorHeight = height / floorCount;
    float spacing = 0.36;
    vec2 halfSz = vec2(0.095, 0.095);
    if (vFacade < 0.5) {
      spacing = 0.42;
      halfSz = vec2(0.075, 0.085);
    } else if (abs(vFacade - 2.0) < 0.5) {
      spacing = 0.28;
      halfSz = vec2(0.12, 0.075);
    } else if (abs(vFacade - 3.0) < 0.5) {
      spacing = 0.50;
      halfSz = vec2(0.20, 0.11);
    }
    spacing *= FLOOR / 0.36;
    halfSz *= FLOOR / 0.36;
    float columns = max(1.0, round(faceWidth / spacing));
    vec2 cell = vec2(faceWidth / columns, floorHeight);
    vec2 coord = vec2(u, v);
    float windowMask = cellRect(coord, cell, halfSz, uvFp);

    float topDist = height - v;
    float cornice = 1.0 - smoothstep(0.034 - uvFp.y, 0.034 + uvFp.y, topDist);
    float plinth = 1.0 - smoothstep(0.035 - uvFp.y, 0.035 + uvFp.y, v);
    windowMask *= (1.0 - smoothstep(0.02, 0.09, cornice)) * (1.0 - smoothstep(0.02, 0.07, plinth));

    float faceHash = floor(vExtra.x * 13.0);
    vec3 cellId = vec3(floor(coord.x / cell.x), floor(v / cell.y), faceHash);
    vec3 rnd = cellHash(cellId, seed);
    float litProb = windowLitProb(uNightBlend, uGoldenBlend);
    float lit = rnd.x < litProb ? 1.0 : 0.0;
    vec3 glowHue = mix(vec3(1.0, 0.78, 0.48), vec3(0.68, 0.85, 1.0), rnd.z > 0.58 ? 0.45 : 0.0);
    float cellDensity = max(uvFp.x / max(cell.x, 1e-4), uvFp.y / max(cell.y, 1e-4));
    float zoomFade = mix(1.0, 0.26, saturate(cellDensity * 2.2 - 0.35));
    vec3 wallBase = moonlitWallTint(vTint, uNightBlend);

    if (abs(vMat - MATERIAL_GLASS) < 0.5) {
      float mullion = cellRect(coord, vec2(cell.x * 0.5, floorHeight), vec2(cell.x * 0.22, floorHeight * 0.40), uvFp);
      albedo = mix(wallBase * 0.55 + vec3(0.04, 0.05, 0.08), wallBase * 0.22, mullion);
      albedo = mix(albedo, vTrimTint * mix(0.95, 0.72, uNightBlend), cornice);
      specular = mix(0.35, 0.92, mullion);
      emission = glowHue * lit * mullion * windowEmissionStr(uNightBlend, uGoldenBlend, 0.36) * zoomFade;
    } else {
      vec3 glassColor = mix(vec3(0.11, 0.16, 0.24), vec3(0.18, 0.23, 0.30), rnd.y);
      albedo = mix(wallBase, glassColor, windowMask);
      albedo = mix(albedo, vTrimTint * mix(1.0, 0.68, uNightBlend), cornice * 0.90);
      albedo = mix(albedo, wallBase * 0.56, plinth);
      specular = windowMask * 0.55;
      emission = glowHue * lit * windowMask * windowEmissionStr(uNightBlend, uGoldenBlend, 0.55) * zoomFade;

      if (abs(vFacade - 3.0) < 0.5) {
        float awning = (1.0 - smoothstep(0.05, 0.15 + uvFp.y, v)) * smoothstep(0.02, 0.045 + uvFp.y, v);
        albedo = mix(albedo, vTrimTint * mix(1.0, 0.75, uNightBlend), awning * 0.72);
        emission += mix(vec3(1.0, 0.78, 0.48), vTrimTint * 1.15, 0.50) * awning * mix(0.05, 0.52, uNightBlend) * zoomFade;
      }

      float floorPhase = fract(v / floorHeight);
      float floorLine = 1.0 - smoothstep(0.007, 0.017 + uvFp.y, min(floorPhase, 1.0 - floorPhase) * floorHeight);
      albedo *= 1.0 - floorLine * 0.14 * (1.0 - windowMask);
    }

    if (isNamed) {
      float strip = 1.0 - smoothstep(0.008, 0.014 + uvFp.y, abs(topDist - 0.05));
      emission += vTrimTint * strip * mix(0.10, 0.48, uNightBlend);
      albedo = mix(albedo, vTrimTint * 1.08, strip * 0.58);
    }
    occlusion = mix(0.62, 1.0, smoothstep(0.0, 0.26, v));
  } else if (abs(vMat - MATERIAL_ROOF_TOP) < 0.5) {
    float gravel = cellHash(floor(vWorldPos * 4.5), seed).x;
    if (vExtra.w > 0.5) {
      vec3 pc = mix(vTrimTint, vec3(dot(vTrimTint, vec3(0.3, 0.59, 0.11))), 0.18) * 0.90;
      albedo = pc;
      if (isNamed) emission += vTrimTint * uNightBlend * 0.30;
      occlusion = 0.96;
    } else {
      vec3 deckBase = mix(vec3(0.56, 0.55, 0.52), vec3(0.12, 0.16, 0.24), uNightBlend) * (0.93 + 0.12 * gravel);
      albedo = mix(deckBase, vTrimTint * 0.72, 0.14);
      occlusion = 0.88;
    }
  } else if (abs(vMat - MATERIAL_CAMPUS_LAWN) < 0.5) {
    vec2 p = vWorldPos.xz;
    float stripes = 0.5 + 0.5 * sin((p.x + p.y * 0.45) * 1.45);
    float micro = cellHash(vec3(floor(p.x * 3.0), 0.0, floor(p.y * 3.0)), 23.0).x;
    vec3 grassDay = mix(vec3(0.32, 0.49, 0.21), vec3(0.38, 0.56, 0.24), stripes) * (0.95 + 0.08 * micro);
    vec3 grassNight = mix(vec3(0.06, 0.11, 0.09), vec3(0.08, 0.14, 0.10), stripes);
    albedo = mix(grassDay, grassNight, uNightBlend);
    occlusion = 0.98;
  } else if (abs(vMat - MATERIAL_SLAB) < 0.5) {
    float depth = vWallUv.y;
    vec3 strata = vec3(0.62, 0.47, 0.32);
    if (depth < 0.08) strata = vec3(0.36, 0.48, 0.22);
    else if (depth < 0.22) strata = vec3(0.48, 0.33, 0.22);
    float grain = cellHash(vec3(floor(vWallUv.x * 10.0), floor(depth * 24.0), 0.0), 17.0).x;
    albedo = mix(strata, strata * 0.28, uNightBlend) * (0.9 + 0.12 * grain);
  } else if (abs(vMat - MATERIAL_ROAD) < 0.5) {
    vec2 p = vWorldPos.xz;
    float grain = fract(sin(dot(floor(p * 12.0), vec2(127.1, 311.7))) * 43758.5453);
    albedo = mix(vTint, vTint * 0.40, uNightBlend) * (0.93 + 0.10 * grain);
    if (vExtra.w > 0.5 && uNightBlend > 0.05) {
      float pool = 0.5 + 0.5 * sin(vWallUv.x * 1.45);
      emission += vec3(0.86, 0.82, 0.68) * uNightBlend * pow(pool, 7.0) * 0.09;
    }
    occlusion = 0.96;
  } else if (abs(vMat - MATERIAL_ROAD_STRIPE) < 0.5) {
    albedo = mix(vec3(0.92, 0.80, 0.44), vec3(0.95, 0.82, 0.46), uNightBlend);
    emission = vec3(0.95, 0.78, 0.35) * uNightBlend * 0.18;
  } else if (abs(vMat - MATERIAL_ZONE_OVERLAY) < 0.5) {
    vec2 p = vWorldPos.xz;
    float grain = cellHash(vec3(floor(p.x * 4.0), 0.0, floor(p.y * 4.0)), 31.0).x;
    albedo = mix(vTint, vTint * 0.24, uNightBlend) * (0.94 + 0.10 * grain);
    occlusion = 0.96;
  } else if (abs(vMat - MATERIAL_WATER_POOL) < 0.5) {
    float lane = 0.5 + 0.5 * sin(vWallUv.x * 9.0);
    vec3 poolDay = mix(vec3(0.14, 0.56, 0.72), vec3(0.22, 0.68, 0.82), lane * 0.45);
    albedo = mix(poolDay, vec3(0.06, 0.24, 0.36), uNightBlend);
    specular = 0.9;
    emission = vec3(0.10, 0.45, 0.62) * uNightBlend * 0.35;
  } else if (abs(vMat - MATERIAL_SPORTS_TURF) < 0.5) {
    vec2 p = vWorldPos.xz;
    float stripes = 0.5 + 0.5 * sin((p.x + p.y * 0.2) * 3.0);
    vec3 turfDay = mix(vec3(0.24, 0.52, 0.22), vec3(0.29, 0.58, 0.25), stripes);
    albedo = mix(turfDay, vec3(0.05, 0.12, 0.08), uNightBlend);
    occlusion = 0.98;
  }

  bool isBldgMat = vMat < 1.5 || abs(vMat - MATERIAL_ROOF_TOP) < 0.5;
  if (isBldgMat && vCat < 8.5) {
    bool isDimmed = catVisible(vCat) < 0.5 && !selected && !hovered;
    albedo = applyCategoryDim(albedo, vCat, selected || hovered, uNightBlend);
    if (isDimmed) {
      emission *= 0.18;
      specular *= 0.25;
    } else if (uSelectedId > 0.5 && !selected && !hovered) {
      float luma = dot(albedo, vec3(0.299, 0.587, 0.114));
      vec3 coolTint = mix(vec3(0.56, 0.61, 0.69), vec3(0.08, 0.10, 0.15), uNightBlend);
      vec3 desat = mix(albedo, vec3(luma), mix(0.42, 0.28, uNightBlend));
      albedo = mix(desat, coolTint, mix(0.32, 0.18, uNightBlend));
      emission *= 0.65;
    }
  }

  float pulseGlow = 0.80 + 0.20 * sin(uSelectedRing.w * 4.2);
  float darkMode = saturate(max(uNightBlend, uGoldenBlend * 0.75));
  if (selected) {
    emission += uHighlightColor * mix(0.22, 0.28, darkMode) * pulseGlow;
    if (abs(vMat - MATERIAL_ROOF_TOP) < 0.5) {
      albedo = mix(albedo, uHighlightColor, mix(0.24, 0.18, darkMode));
      emission += uHighlightColor * mix(0.14, 0.22, darkMode) * pulseGlow;
    }
  } else if (hovered) {
    emission += uHighlightColor * 0.14;
  }

  if (abs(vMat - MATERIAL_CAMPUS_LAWN) < 0.5 || abs(vMat - MATERIAL_ZONE_OVERLAY) < 0.5) {
    vec2 halo = selectionHalo(vWorldPos.xz, uSelectedRing, max(worldFp.x, worldFp.z));
    if (halo.x > 0.001) {
      albedo = applySelectionHaloColor(albedo, halo, uHighlightColor, uNightBlend, uGoldenBlend);
      vec3 haloEmit = (halo.y < 0.5 || darkMode > 0.5) ? uHighlightColor * 1.15 : vec3(0.02);
      emission = mix(emission, haloEmit, halo.x * mix(0.45, 0.95, darkMode));
    }
  }

  float shadow = sunShadow(vWorldPos, n);
  vec3 rad = shade(albedo, n, uSunDir, uSunColor, uSkyColor, shadow, occlusion, uNightBlend);
  if (specular > 0.0) {
    float fresnel = 0.04 + 0.96 * pow(1.0 - saturate(dot(n, view)), 5.0);
    vec3 reflected = skyReflection(reflect(-view, n), uNightBlend);
    float highlight = pow(saturate(dot(reflect(-uSunDir, n), view)), 60.0) * shadow;
    rad += specular * (reflected * mix(0.12, 1.0, fresnel) * 0.6 + uSunColor * highlight);
  }
  rad += emission;
  fragColor = finish(rad, vWorldPos, uFogColor, uExposure);
}
`;

// ---- 3. Instanced parts shaders (1:1 port of src/vgpu/city.wgsl) ----
const PARTS_VS = /* glsl */ `
precision highp float;
in float aPickId;
in vec3 aTint;
in vec4 aStyle;

uniform float uSelectedId;
uniform float uCatLift[9];

out vec3 vWorldPos;
out vec3 vWorldNormal;
out vec3 vLocalPos;
out vec3 vLocalNormal;
flat out vec3 vDims;
flat out vec3 vTint;
flat out vec4 vStyle;
flat out float vPickId;

float liftOf(float cat) {
  int i = int(floor(cat + 0.5));
  if (i < 0 || i >= 9) return 0.0;
  return uCatLift[i];
}

void main() {
  vec3 dims = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  vec4 wp4 = instanceMatrix * vec4(position, 1.0);
  vec3 wp = wp4.xyz;
  if (aStyle.z < 8.5) wp.y += liftOf(aStyle.z);
  if (uSelectedId > 0.5 && abs(aPickId - uSelectedId) < 0.5) wp.y += 0.14;
  vec3 d = max(dims, vec3(1e-4));
  vec3 wn = normalize(mat3(instanceMatrix) * (normal / (d * d)));

  vWorldPos = wp;
  vWorldNormal = wn;
  vLocalPos = position;
  vLocalNormal = normal;
  vDims = dims;
  vTint = aTint;
  vStyle = aStyle;
  vPickId = aPickId;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const PARTS_OUTLINE_VS = /* glsl */ `
precision highp float;
in float aPickId;
in vec4 aStyle;

uniform float uSelectedId;
uniform float uCatLift[9];
uniform float uOutlineWidth;
uniform float uPixelScale;
uniform vec4 uSelectedRing;

float liftOf(float cat) {
  int i = int(floor(cat + 0.5));
  if (i < 0 || i >= 9) return 0.0;
  return uCatLift[i];
}

void main() {
  if (uSelectedId < 0.5 || abs(aPickId - uSelectedId) > 0.5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec3 dims = max(vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz)), vec3(1e-3));
  vec3 center = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  if (aStyle.z < 8.5) center.y += liftOf(aStyle.z);
  float width = uOutlineWidth * (0.88 + 0.22 * sin(uSelectedRing.w * 4.5)) * uPixelScale * length(center - cameraPosition);
  vec3 grown = position * (dims + vec3(2.0 * width)) / dims;
  vec3 wp = (instanceMatrix * vec4(grown, 1.0)).xyz;
  if (aStyle.z < 8.5) wp.y += liftOf(aStyle.z);
  wp.y += 0.14;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const PARTS_FS = /* glsl */ `
${GLSL_COMMON}
in vec3 vWorldPos;
in vec3 vWorldNormal;
in vec3 vLocalPos;
in vec3 vLocalNormal;
flat in vec3 vDims;
flat in vec3 vTint;
flat in vec4 vStyle;
flat in float vPickId;
out vec4 fragColor;

void main() {
  vec3 fp = fwidth(vLocalPos * vDims);
  vec3 worldFp = fwidth(vWorldPos);
  vec3 n = normalize(vWorldNormal);
  vec3 view = normalize(cameraPosition - vWorldPos);
  float mat = vStyle.x;
  float cat = vStyle.z;
  float seed = vStyle.w;
  bool selected = uSelectedId > 0.5 && abs(vPickId - uSelectedId) < 0.5;
  bool hovered = uHoveredId > 0.5 && abs(vPickId - uHoveredId) < 0.5;

  vec3 albedo = vTint;
  vec3 emission = vec3(0.0);
  float specular = 0.0;
  float occ = 1.0;

  if (mat < 1.5) {
    if (abs(vLocalNormal.y) < 0.5) {
      bool alongX = abs(vLocalNormal.z) > 0.5;
      float u = alongX ? vLocalPos.x * vDims.x : vLocalPos.z * vDims.z;
      float faceW = alongX ? vDims.x : vDims.z;
      vec2 winFp = vec2(alongX ? fp.x : fp.z, fp.y);
      float height = max(0.3, vDims.y);
      float v = (vLocalPos.y + 0.5) * height;
      float floorCount = max(1.0, round(height / 0.42));
      float floorH = height / floorCount;
      float spacing = vStyle.y < 0.5 ? 0.48 : (abs(vStyle.y - 2.0) < 0.5 ? 0.30 : (abs(vStyle.y - 3.0) < 0.5 ? 0.60 : 0.42));
      vec2 halfSz = vStyle.y < 0.5 ? vec2(0.075, 0.10) : (abs(vStyle.y - 2.0) < 0.5 ? vec2(0.13, 0.085) : (abs(vStyle.y - 3.0) < 0.5 ? vec2(0.24, 0.14) : vec2(0.10, 0.11)));
      float cols = max(1.0, round(faceW / spacing));
      vec2 cell = vec2(faceW / cols, floorH);
      vec2 coord = vec2(u + faceW * 0.5, v);
      float wMask = cellRect(coord, cell, halfSz, winFp);
      vec3 wallBase = moonlitWallTint(vTint, uNightBlend);
      float cellDensity = max(winFp.x / max(cell.x, 1e-4), winFp.y / max(cell.y, 1e-4));
      float zoomFade = mix(1.0, 0.26, saturate(cellDensity * 2.2 - 0.35));
      float face = (alongX ? 1.0 : 0.0) + (vLocalNormal.x + vLocalNormal.z < 0.0 ? 2.0 : 0.0);
      vec3 rnd = cellHash(vec3(floor(coord.x / cell.x), floor(v / cell.y), face), seed);
      float lit = rnd.x < windowLitProb(uNightBlend, uGoldenBlend) ? 1.0 : 0.0;
      vec3 glowHue = mix(vec3(1.0, 0.78, 0.48), vec3(0.68, 0.85, 1.0), rnd.z > 0.58 ? 0.45 : 0.0);
      if (abs(mat - MATERIAL_GLASS) < 0.5) {
        albedo = mix(wallBase * 0.55 + vec3(0.04, 0.05, 0.08), wallBase * 0.22, wMask);
        specular = mix(0.35, 0.9, wMask);
        emission = glowHue * lit * wMask * windowEmissionStr(uNightBlend, uGoldenBlend, 0.35) * zoomFade;
      } else {
        albedo = mix(wallBase, vec3(0.12, 0.18, 0.25), wMask);
        specular = wMask * 0.5;
        emission = glowHue * lit * wMask * windowEmissionStr(uNightBlend, uGoldenBlend, 0.55) * zoomFade;
      }
      occ = mix(0.55, 1.0, smoothstep(0.0, 0.5, v));
    } else {
      float edge = min(vDims.x * 0.5 - abs(vLocalPos.x * vDims.x), vDims.z * 0.5 - abs(vLocalPos.z * vDims.z));
      float parapet = 1.0 - smoothstep(0.04, 0.06 + fp.x, edge);
      vec3 pCol = mix(vTint, vec3(dot(vTint, vec3(0.3, 0.59, 0.11))), 0.35) * 0.72;
      albedo = mix(mix(vec3(0.56, 0.55, 0.52), vec3(0.12, 0.16, 0.24), uNightBlend), pCol, parapet);
      occ = mix(0.8, 1.0, smoothstep(0.06, 0.4, edge));
    }
  } else if (abs(mat - MATERIAL_ROOF) < 0.5) {
    float rows = abs(fract(vWorldPos.y / 0.075) - 0.5);
    float line = 1.0 - smoothstep(0.08, 0.2 + worldFp.y / 0.075, rows);
    albedo = vTint * (1.0 - 0.28 * line * saturate(1.5 - worldFp.y * 30.0));
    albedo *= 1.0 - smoothstep(0.42, 0.5, vLocalPos.y) * 0.15;
  } else if (abs(mat - MATERIAL_PLAIN) < 0.5) {
    float grille = cellRect(vec2(vLocalPos.x * vDims.x + vLocalPos.z * vDims.z, vLocalPos.y * vDims.y), vec2(0.12, 0.5), vec2(0.03, 0.2), fp.xy);
    albedo = vTint * mix(1.0, 0.8, grille * (1.0 - abs(vLocalNormal.y)));
    occ = mix(0.7, 1.0, smoothstep(0.0, 0.3, (vLocalPos.y + 0.5) * vDims.y));
  } else if (abs(mat - MATERIAL_FOLIAGE) < 0.5) {
    float leaf = cellHash(floor(vWorldPos * 3.0), seed).x;
    albedo = vTint * (0.82 + 0.3 * leaf) * mix(0.75, 1.1, saturate(vLocalPos.y + 0.5));
    occ = mix(0.55, 1.0, saturate(vLocalPos.y + 0.6));
  } else if (abs(mat - MATERIAL_TRUNK) < 0.5) {
    occ = 0.8;
  }

  if (cat < 8.5 && vPickId > 0.5) {
    float dimMask = (catVisible(cat) < 0.5 && !selected && !hovered) ? 0.2 : 1.0;
    albedo = applyCategoryDim(albedo, cat, selected || hovered, uNightBlend);
    emission *= dimMask;
    if (uSelectedId > 0.5 && !selected && !hovered && dimMask > 0.5) {
      float luma = dot(albedo, vec3(0.299, 0.587, 0.114));
      vec3 coolTint = mix(vec3(0.56, 0.61, 0.69), vec3(0.08, 0.10, 0.15), uNightBlend);
      albedo = mix(mix(albedo, vec3(luma), mix(0.42, 0.26, uNightBlend)), coolTint, mix(0.32, 0.16, uNightBlend));
    }
  }

  float pulseGlow = 0.78 + 0.22 * sin(uSelectedRing.w * 4.2);
  if (selected) emission += uHighlightColor * 0.26 * pulseGlow;
  else if (hovered) emission += uHighlightColor * 0.12;

  float shadow = sunShadow(vWorldPos, n);
  vec3 rad = shade(albedo, n, uSunDir, uSunColor, uSkyColor, shadow, occ, uNightBlend);
  if (specular > 0.0) {
    float fresnel = 0.04 + 0.96 * pow(1.0 - saturate(dot(n, view)), 5.0);
    vec3 reflected = skyReflection(reflect(-view, n), uNightBlend);
    float highlight = pow(saturate(dot(reflect(-uSunDir, n), view)), 60.0) * shadow;
    rad += specular * (reflected * mix(0.12, 1.0, fresnel) * 0.6 + uSunColor * highlight);
  }
  rad += emission;
  fragColor = finish(rad, vWorldPos, uFogColor, uExposure);
}
`;

// ---- 4. Shadow depth shaders ----
const SHADOW_CAMPUS_VS = /* glsl */ `
precision highp float;
in float aMat;
in float aCat;
in float aPickId;
in vec4 aExtra;
uniform mat4 uLightVP;
uniform float uHeightScale;
uniform float uCatLift[9];
float liftOf(float cat) {
  int i = int(floor(cat + 0.5));
  if (i < 0 || i >= 9) return 0.0;
  return uCatLift[i];
}
void main() {
  vec3 wp = position;
  if (aMat < 1.5 || abs(aMat - 10.0) < 0.5) {
    float baseY = aExtra.z;
    wp.y = baseY + (wp.y - baseY) * uHeightScale;
    if (aCat < 8.5) wp.y += liftOf(aCat);
  }
  gl_Position = uLightVP * vec4(wp, 1.0);
}
`;

const SHADOW_PARTS_VS = /* glsl */ `
precision highp float;
in vec4 aStyle;
uniform mat4 uLightVP;
uniform float uCatLift[9];
float liftOf(float cat) {
  int i = int(floor(cat + 0.5));
  if (i < 0 || i >= 9) return 0.0;
  return uCatLift[i];
}
void main() {
  vec3 wp = (instanceMatrix * vec4(position, 1.0)).xyz;
  if (aStyle.z < 8.5) wp.y += liftOf(aStyle.z);
  gl_Position = uLightVP * vec4(wp, 1.0);
}
`;

const SHADOW_FS = /* glsl */ `
precision highp float;
out vec4 fragColor;
void main() { fragColor = vec4(1.0); }
`;

function unpackCampusBufferGeometry(campusMesh: BuiltCampusMesh): {
  geom: THREE.BufferGeometry;
  vertexPickIds: Uint32Array;
} {
  const n = campusMesh.vertexCount;
  const f = campusMesh.floatView;
  const u = campusMesh.uintView;
  const strideWords = CAMPUS_VERTEX_STRIDE / 4; // 27

  const positions = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  const wallUv = new Float32Array(n * 4);
  const tint = new Float32Array(n * 3);
  const trimTint = new Float32Array(n * 3);
  const pickId = new Float32Array(n);
  const mat = new Float32Array(n);
  const facade = new Float32Array(n);
  const cat = new Float32Array(n);
  const isNamed = new Float32Array(n);
  const extra = new Float32Array(n * 4);
  const outlineNormal = new Float32Array(n * 3);
  const vertexPickIds = new Uint32Array(n);

  for (let i = 0; i < n; i++) {
    const o = i * strideWords;
    positions[i * 3] = f[o]!;
    positions[i * 3 + 1] = f[o + 1]!;
    positions[i * 3 + 2] = f[o + 2]!;
    normals[i * 3] = f[o + 3]!;
    normals[i * 3 + 1] = f[o + 4]!;
    normals[i * 3 + 2] = f[o + 5]!;
    wallUv[i * 4] = f[o + 6]!;
    wallUv[i * 4 + 1] = f[o + 7]!;
    wallUv[i * 4 + 2] = f[o + 8]!;
    wallUv[i * 4 + 3] = f[o + 9]!;
    tint[i * 3] = f[o + 10]!;
    tint[i * 3 + 1] = f[o + 11]!;
    tint[i * 3 + 2] = f[o + 12]!;
    trimTint[i * 3] = f[o + 13]!;
    trimTint[i * 3 + 1] = f[o + 14]!;
    trimTint[i * 3 + 2] = f[o + 15]!;
    const pid = u[o + 16]!;
    vertexPickIds[i] = pid;
    pickId[i] = pid;
    mat[i] = u[o + 17]!;
    facade[i] = u[o + 18]!;
    const packed = u[o + 19]!;
    cat[i] = packed & 0xffff;
    isNamed[i] = packed >>> 16;
    extra[i * 4] = f[o + 20]!;
    extra[i * 4 + 1] = f[o + 21]!;
    extra[i * 4 + 2] = f[o + 22]!;
    extra[i * 4 + 3] = f[o + 23]!;
    outlineNormal[i * 3] = f[o + 24]!;
    outlineNormal[i * 3 + 1] = f[o + 25]!;
    outlineNormal[i * 3 + 2] = f[o + 26]!;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geom.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geom.setAttribute("aWallUv", new THREE.BufferAttribute(wallUv, 4));
  geom.setAttribute("aTint", new THREE.BufferAttribute(tint, 3));
  geom.setAttribute("aTrimTint", new THREE.BufferAttribute(trimTint, 3));
  geom.setAttribute("aPickId", new THREE.BufferAttribute(pickId, 1));
  geom.setAttribute("aMat", new THREE.BufferAttribute(mat, 1));
  geom.setAttribute("aFacade", new THREE.BufferAttribute(facade, 1));
  geom.setAttribute("aCat", new THREE.BufferAttribute(cat, 1));
  geom.setAttribute("aIsNamed", new THREE.BufferAttribute(isNamed, 1));
  geom.setAttribute("aExtra", new THREE.BufferAttribute(extra, 4));
  geom.setAttribute("aOutlineNormal", new THREE.BufferAttribute(outlineNormal, 3));
  geom.setIndex(new THREE.BufferAttribute(campusMesh.indices, 1));
  geom.computeBoundingSphere();
  return { geom, vertexPickIds };
}

function makePartPrototype(kind: MeshKind): THREE.BufferGeometry {
  if (kind === "box") return new THREE.BoxGeometry(1, 1, 1);
  if (kind === "roof") {
    const g = new THREE.ConeGeometry(Math.SQRT1_2, 1, 4);
    g.rotateY(Math.PI / 4);
    const nonIdx = g.toNonIndexed();
    g.dispose();
    nonIdx.computeVertexNormals();
    return nonIdx;
  }
  const tree = new THREE.IcosahedronGeometry(0.5, 1);
  tree.computeVertexNormals();
  return tree;
}

export function createThreeFallbackRenderer(
  canvas: HTMLCanvasElement,
  overrides: OverrideMap,
  callbacks: CampusRendererCallbacks
): CampusRendererHandle {
  let disposed = false;
  let rafId = 0;

  let renderer: THREE.WebGLRenderer | undefined;
  let scene: THREE.Scene | undefined;
  let shadowScene: THREE.Scene | undefined;
  let shadowRT: THREE.WebGLRenderTarget | undefined;
  let camera: THREE.PerspectiveCamera | undefined;
  let input: OrbitInput | undefined;

  let campusMeshData: BuiltCampusMesh | undefined;
  let campusGeom: THREE.BufferGeometry | undefined;
  let campusThreeMesh: THREE.Mesh | undefined;
  let vertexPickIds: Uint32Array | undefined;
  let city: CampusCity | undefined;
  const partMeshes: Partial<Record<MeshKind, THREE.InstancedMesh>> = {};
  const partPickIds: Partial<Record<MeshKind, Uint32Array>> = {};
  const partTintArrays: Partial<Record<MeshKind, Float32Array>> = {};
  const partStyleArrays: Partial<Record<MeshKind, Float32Array>> = {};
  const partWorldArrays: Partial<Record<MeshKind, ReturnType<CampusCity["getPartsSnapshot"]>[number][]>> = {};

  let gpsMesh: THREE.Mesh | undefined;
  let liveGroup: THREE.Group | undefined;
  const sosPulseMeshes: THREE.Mesh[] = [];

  const goal: OrbitRig = orbitRig(HOME_VIEW);
  const current: OrbitRig = orbitRig(HOME_VIEW);
  const framed: OrbitRig = orbitRig(HOME_VIEW);
  const camPose: Pose = { position: new Float32Array(3), quaternion: new Float32Array(4) };
  let shownFit = 1;
  let firstFrame = true;
  let idleOrbit = false;
  let userHasInteracted = false;
  let flyActive = false;
  let heightScale = 1.0;
  let gpsWorldXZ: [number, number] | null = null;
  let liveMarkers: { id: string; wx: number; wz: number; isSos: boolean }[] = [];
  let routeWorld: [number, number][] = [];
  let lastHoverAt = 0;
  let shadowDirty = true;
  let lastWorldRev = -1;
  const startedAt = performance.now();

  const moodState = {
    current: {
      sunDirection: [...MOOD_PRESETS.day.sunDirection] as [number, number, number],
      sunColor: [...MOOD_PRESETS.day.sunColor] as [number, number, number],
      skyColor: [...MOOD_PRESETS.day.skyColor] as [number, number, number],
      fogColor: [...MOOD_PRESETS.day.fogColor] as [number, number, number],
      highlightColor: [...MOOD_PRESETS.day.highlightColor] as [number, number, number],
      exposure: MOOD_PRESETS.day.exposure,
      nightBlend: MOOD_PRESETS.day.nightBlend,
      goldenBlend: MOOD_PRESETS.day.goldenBlend,
    },
    target: MOOD_PRESETS.day,
  };

  const lightVP = new THREE.Matrix4();
  const sunCam = new THREE.OrthographicCamera(-76, 76, 76, -76, 70, 290);
  const sharedUniforms = {
    uLightVP: { value: lightVP },
    uSunDir: { value: new THREE.Vector3(...MOOD_PRESETS.day.sunDirection) },
    uNightBlend: { value: 0 },
    uSunColor: { value: new THREE.Vector3(...MOOD_PRESETS.day.sunColor) },
    uSelectedId: { value: 0 },
    uSkyColor: { value: new THREE.Vector3(...MOOD_PRESETS.day.skyColor) },
    uFogColor: { value: new THREE.Vector3(...MOOD_PRESETS.day.fogColor) },
    uExposure: { value: MOOD_PRESETS.day.exposure },
    uHighlightColor: { value: new THREE.Vector3(...MOOD_PRESETS.day.highlightColor) },
    uOutlineWidth: { value: OUTLINE_CSS_PX },
    uGoldenBlend: { value: 0 },
    uHeightScale: { value: 1.0 },
    uHoveredId: { value: 0 },
    uPixelScale: { value: 0.001 },
    uBoardHalf: { value: new THREE.Vector4(BOARD_HALF_X, BOARD_HALF_Z, OUTER_HALF_X, OUTER_HALF_Z) },
    uSelectedRing: { value: new THREE.Vector4(0, 0, 0, 0) },
    uCatVisible: { value: new Array(9).fill(1) },
    uCatLift: { value: new Array(9).fill(0) },
    uShadowMap: { value: null as THREE.Texture | null },
  };

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const tempVec = new THREE.Vector3();
  const tempMat = new THREE.Matrix4();

  const poiPositions = CAMPUS_DATA.poi_markers.map((p) => ({
    id: p.id,
    xz: metersToWorldXZ(p.pos_xz[0], p.pos_xz[1]),
  }));

  function updateSunMatrix(): void {
    const d = moodState.current.sunDirection;
    sunCam.position.set(d[0] * 180, 4 + d[1] * 180, d[2] * 180);
    sunCam.lookAt(0, 4, 0);
    sunCam.updateMatrixWorld(true);
    sunCam.updateProjectionMatrix();
    lightVP.multiplyMatrices(sunCam.projectionMatrix, sunCam.matrixWorldInverse);
    shadowDirty = true;
  }

  function syncSelectionRing(pickId: number): void {
    if (!city || pickId <= 0) {
      sharedUniforms.uSelectedRing.value.set(0, 0, 0, (performance.now() - startedAt) * 0.001);
      return;
    }
    const b = city.buildingByPickId.get(pickId);
    if (!b) {
      sharedUniforms.uSelectedRing.value.set(0, 0, 0, (performance.now() - startedAt) * 0.001);
      return;
    }
    const [wx, wz] = metersToWorldXZ(b.center_xz[0], b.center_xz[1]);
    const radius = Math.max(0.75, Math.min(3.4, Math.sqrt(b.area_m2) * WORLD_SCALE * 0.72));
    sharedUniforms.uSelectedRing.value.set(wx, wz, radius, (performance.now() - startedAt) * 0.001);
  }

  function syncCityMatricesToThree(): void {
    if (!city) return;
    city.sync();
    for (const kind of MESHES) {
      const im = partMeshes[kind];
      const list = partWorldArrays[kind];
      if (!im || !list) continue;
      for (let i = 0; i < list.length; i++) {
        const w = list[i]!.node.worldMatrix;
        tempMat.fromArray(w as unknown as number[]);
        im.setMatrixAt(i, tempMat);
      }
      im.instanceMatrix.needsUpdate = true;
    }
    shadowDirty = true;
  }

  function pickAtClientPos(clientX: number, clientY: number): number {
    if (!camera || !campusThreeMesh || !vertexPickIds) return 0;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return 0;
    pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);

    const targets: THREE.Object3D[] = [campusThreeMesh];
    if (partMeshes.box) targets.push(partMeshes.box);
    if (partMeshes.roof) targets.push(partMeshes.roof);

    const hits = raycaster.intersectObjects(targets, false);
    for (const hit of hits) {
      if (hit.object === campusThreeMesh && hit.face) {
        const pid = vertexPickIds[hit.face.a] ?? 0;
        if (pid > 0) return pid;
      } else if (hit.object === partMeshes.box && hit.instanceId !== undefined) {
        const pid = partPickIds.box?.[hit.instanceId] ?? 0;
        if (pid > 0) return pid;
      } else if (hit.object === partMeshes.roof && hit.instanceId !== undefined) {
        const pid = partPickIds.roof?.[hit.instanceId] ?? 0;
        if (pid > 0) return pid;
      }
    }
    return 0;
  }

  function handleTap(event: TapEvent): void {
    if (!city) return;
    const pid = pickAtClientPos(event.clientX, event.clientY);
    city.selectedBuilding = pid;
    sharedUniforms.uSelectedId.value = pid;
    syncSelectionRing(pid);
    callbacks.onSelectBuilding(pid);
  }

  function handleHover(event: HoverEvent | null): void {
    if (isTouchOnlyDevice() || !event || event.pointerType !== "mouse") {
      if (city && city.hoveredBuilding !== 0) {
        city.hoveredBuilding = 0;
        sharedUniforms.uHoveredId.value = 0;
        callbacks.onHoverBuilding(null);
      }
      return;
    }
    const now = performance.now();
    if (now - lastHoverAt < 60) return;
    lastHoverAt = now;
    const pid = pickAtClientPos(event.clientX, event.clientY);
    if (city) city.hoveredBuilding = pid;
    sharedUniforms.uHoveredId.value = pid;
    if (pid > 0) callbacks.onHoverBuilding({ pickId: pid, x: event.clientX, y: event.clientY });
    else callbacks.onHoverBuilding(null);
  }

  function flyToWorldXZ(wx: number, wz: number, distance = 28, pitch = 0.56, yaw?: number): void {
    goal.target[0] = wx;
    goal.target[1] = 0.8;
    goal.target[2] = wz;
    goal.pan.fill(0);
    goal.distance = Math.max(12, Math.min(180, distance));
    goal.pitch = pitch;
    if (yaw !== undefined) goal.yaw = yaw;
    flyActive = true;
  }

  function flyToLandmark(key: string, wx: number, wz: number, fallbackDistance = 26): void {
    const preset = HERO_CAMERA_PRESETS[key];
    if (preset) flyToWorldXZ(wx, wz, preset.distance, preset.pitch, preset.yaw);
    else flyToWorldXZ(wx, wz, fallbackDistance, 0.56);
  }

  const onResize = () => {
    if (!renderer || !camera) return;
    const w = Math.max(1, canvas.clientWidth);
    const h = Math.max(1, canvas.clientHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, isTouchOnlyDevice() ? 1.75 : 2);
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    sharedUniforms.uOutlineWidth.value = OUTLINE_CSS_PX * dpr;
  };

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(rafId);
    window.removeEventListener("resize", onResize);
    input?.dispose();
    shadowRT?.depthTexture?.dispose();
    shadowRT?.dispose();
    const cleanScene = (s?: THREE.Scene) => {
      s?.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry?.dispose();
          const ms = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of ms) m?.dispose();
        }
      });
    };
    cleanScene(scene);
    cleanScene(shadowScene);
    renderer?.dispose();
  }

  const initialize = async (): Promise<void> => {
    const nextRenderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: "default",
    });
    const dpr = Math.min(window.devicePixelRatio || 1, isTouchOnlyDevice() ? 1.75 : 2);
    nextRenderer.setPixelRatio(dpr);
    nextRenderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    nextRenderer.toneMapping = THREE.NoToneMapping;
    const w = Math.max(1, canvas.clientWidth);
    const h = Math.max(1, canvas.clientHeight);
    nextRenderer.setSize(w, h, false);
    renderer = nextRenderer;
    sharedUniforms.uOutlineWidth.value = OUTLINE_CSS_PX * dpr;

    const nextScene = new THREE.Scene();
    scene = nextScene;
    const nextShadowScene = new THREE.Scene();
    shadowScene = nextShadowScene;

    const depthTex = new THREE.DepthTexture(SHADOW_SIZE, SHADOW_SIZE);
    depthTex.format = THREE.DepthFormat;
    depthTex.type = THREE.UnsignedIntType;
    const nextShadowRT = new THREE.WebGLRenderTarget(SHADOW_SIZE, SHADOW_SIZE, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: true,
      depthTexture: depthTex,
    });
    shadowRT = nextShadowRT;
    sharedUniforms.uShadowMap.value = depthTex;

    const nextCamera = new THREE.PerspectiveCamera(LENS.fov, w / h, LENS.near, LENS.far);
    camera = nextCamera;

    // 1. Build EXACT live campus mesh & instanced modular city props/trees used by WebGPU!
    campusMeshData = buildCampusMesh(overrides);
    city = createCampusCity(campusMeshData, overrides);
    city.sync();

    // 2. Ground plane
    const groundGeom = new THREE.PlaneGeometry(1000, 1000);
    groundGeom.rotateX(-Math.PI / 2);
    const groundMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: GROUND_VS,
      fragmentShader: GROUND_FS,
      uniforms: sharedUniforms,
      side: THREE.FrontSide,
    });
    nextScene.add(new THREE.Mesh(groundGeom, groundMat));

    // 3. Unpacked campus geometry (all 247 refined buildings, 170 roads, 13 hero structures, pools, turf, slab)
    const unpacked = unpackCampusBufferGeometry(campusMeshData);
    campusGeom = unpacked.geom;
    vertexPickIds = unpacked.vertexPickIds;

    const campusMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: CAMPUS_VS,
      fragmentShader: CAMPUS_FS,
      uniforms: sharedUniforms,
      side: THREE.FrontSide,
    });
    campusThreeMesh = new THREE.Mesh(campusGeom, campusMat);
    campusThreeMesh.frustumCulled = false;
    nextScene.add(campusThreeMesh);

    const campusOutlineMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: CAMPUS_OUTLINE_VS,
      fragmentShader: OUTLINE_FS,
      uniforms: sharedUniforms,
      side: THREE.BackSide,
    });
    const campusOutline = new THREE.Mesh(campusGeom, campusOutlineMat);
    campusOutline.frustumCulled = false;
    nextScene.add(campusOutline);

    const shadowCampusMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: SHADOW_CAMPUS_VS,
      fragmentShader: SHADOW_FS,
      uniforms: sharedUniforms,
      side: THREE.FrontSide,
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2.5,
    });
    const shadowCampus = new THREE.Mesh(campusGeom, shadowCampusMat);
    shadowCampus.frustumCulled = false;
    nextShadowScene.add(shadowCampus);

    // 4. Instanced modular rooftop details, crowns, hip roofs & ~1,100 trees (literally 3 draw calls!)
    const partsMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: PARTS_VS,
      fragmentShader: PARTS_FS,
      uniforms: sharedUniforms,
      side: THREE.FrontSide,
    });
    const partsOutlineMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: PARTS_OUTLINE_VS,
      fragmentShader: OUTLINE_FS,
      uniforms: sharedUniforms,
      side: THREE.BackSide,
    });
    const shadowPartsMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: SHADOW_PARTS_VS,
      fragmentShader: SHADOW_FS,
      uniforms: sharedUniforms,
      side: THREE.FrontSide,
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2.5,
    });

    const snapshots = city.getPartsSnapshot();
    const byKind: Record<MeshKind, typeof snapshots[number][]> = { box: [], roof: [], tree: [] };
    for (const s of snapshots) byKind[s.mesh].push(s);

    for (const kind of MESHES) {
      const list = byKind[kind];
      if (list.length === 0) continue;
      const proto = makePartPrototype(kind);
      const pids = new Float32Array(list.length);
      const pidsU32 = new Uint32Array(list.length);
      const tints = new Float32Array(list.length * 3);
      const styles = new Float32Array(list.length * 4);
      for (let i = 0; i < list.length; i++) {
        const s = list[i]!;
        pids[i] = s.pickId;
        pidsU32[i] = s.pickId;
        tints[i * 3] = s.tint[0];
        tints[i * 3 + 1] = s.tint[1];
        tints[i * 3 + 2] = s.tint[2];
        styles[i * 4] = s.style[0];
        styles[i * 4 + 1] = s.style[1];
        styles[i * 4 + 2] = s.style[2];
        styles[i * 4 + 3] = s.style[3];
      }
      proto.setAttribute("aPickId", new THREE.InstancedBufferAttribute(pids, 1));
      proto.setAttribute("aTint", new THREE.InstancedBufferAttribute(tints, 3));
      proto.setAttribute("aStyle", new THREE.InstancedBufferAttribute(styles, 4));

      const im = new THREE.InstancedMesh(proto, partsMat, list.length);
      im.frustumCulled = false;
      for (let i = 0; i < list.length; i++) {
        tempMat.fromArray(list[i]!.node.worldMatrix as unknown as number[]);
        im.setMatrixAt(i, tempMat);
      }
      im.instanceMatrix.needsUpdate = true;
      nextScene.add(im);

      const imOutline = new THREE.InstancedMesh(proto, partsOutlineMat, list.length);
      imOutline.frustumCulled = false;
      imOutline.instanceMatrix = im.instanceMatrix;
      nextScene.add(imOutline);

      const imShadow = new THREE.InstancedMesh(proto, shadowPartsMat, list.length);
      imShadow.frustumCulled = false;
      imShadow.instanceMatrix = im.instanceMatrix;
      nextShadowScene.add(imShadow);

      partMeshes[kind] = im;
      partPickIds[kind] = pidsU32;
      partTintArrays[kind] = tints;
      partStyleArrays[kind] = styles;
      partWorldArrays[kind] = list;
    }

    // 5. GPS marker + Live/SOS 3D beacons (in exact WebGPU world units!)
    gpsMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 14, 12),
      new THREE.MeshBasicMaterial({ color: "#0ea5e9" })
    );
    gpsMesh.visible = false;
    nextScene.add(gpsMesh);

    liveGroup = new THREE.Group();
    liveGroup.name = "live-and-sos-beacons";
    nextScene.add(liveGroup);

    // 6. Install the exact same OrbitInput touch/mouse physics as WebGPU!
    input = installOrbitInput(canvas, goal, {
      onTap: handleTap,
      onHover: handleHover,
      onUserInteract: () => {
        userHasInteracted = true;
        if (flyActive) {
          flyActive = false;
          goal.target.set(current.target);
          goal.pan.set(current.pan);
          goal.yaw = current.yaw;
          goal.pitch = current.pitch;
          goal.distance = current.distance;
        }
      },
    });
    window.addEventListener("resize", onResize);
    updateSunMatrix();

    callbacks.onReady?.({
      buildings: CAMPUS_DATA.buildings.length,
      trees: city.treeCount,
      roofParts: city.roofPartCount,
      roads: campusMeshData.roadCount,
    });

    const project = (wx: number, wy: number, wz: number, cssW: number, cssH: number) => {
      tempVec.set(wx, wy, wz).project(nextCamera);
      const visible =
        tempVec.z >= -1 && tempVec.z <= 1 && Math.abs(tempVec.x) <= 1.08 && Math.abs(tempVec.y) <= 1.08;
      return {
        x: (tempVec.x * 0.5 + 0.5) * cssW,
        y: (0.5 - tempVec.y * 0.5) * cssH,
        visible,
      };
    };

    let lastTime = performance.now();
    const tick = () => {
      if (disposed || !renderer || !scene || !shadowScene || !shadowRT || !camera || !city || !input) return;
      rafId = requestAnimationFrame(tick);

      const now = performance.now();
      const dt = Math.min(0.1, Math.max(0.001, (now - lastTime) * 0.001));
      lastTime = now;

      if (idleOrbit && !userHasInteracted && !input.engaged) {
        goal.yaw += dt * 0.032;
      }

      // Smooth 4-stage lighting interpolation (exact pipeline.ts behavior)
      const moodBlend = firstFrame ? 1 : 1 - Math.exp(-dt / 0.28);
      const curM = moodState.current;
      const tgtM = moodState.target;
      const nextDir = norm3(lerp3(curM.sunDirection, tgtM.sunDirection, moodBlend));
      const changedSun =
        Math.abs(nextDir[0] - curM.sunDirection[0]) +
          Math.abs(nextDir[1] - curM.sunDirection[1]) +
          Math.abs(nextDir[2] - curM.sunDirection[2]) >
        0.001;
      curM.sunDirection = nextDir;
      curM.sunColor = lerp3(curM.sunColor, tgtM.sunColor, moodBlend);
      curM.skyColor = lerp3(curM.skyColor, tgtM.skyColor, moodBlend);
      curM.fogColor = lerp3(curM.fogColor, tgtM.fogColor, moodBlend);
      curM.highlightColor = lerp3(curM.highlightColor, tgtM.highlightColor, moodBlend);
      curM.exposure += (tgtM.exposure - curM.exposure) * moodBlend;
      curM.nightBlend += (tgtM.nightBlend - curM.nightBlend) * moodBlend;
      curM.goldenBlend += (tgtM.goldenBlend - curM.goldenBlend) * moodBlend;
      if (changedSun) updateSunMatrix();

      sharedUniforms.uSunDir.value.set(...curM.sunDirection);
      sharedUniforms.uSunColor.value.set(...curM.sunColor);
      sharedUniforms.uSkyColor.value.set(...curM.skyColor);
      sharedUniforms.uFogColor.value.set(...curM.fogColor);
      sharedUniforms.uHighlightColor.value.set(...curM.highlightColor);
      sharedUniforms.uExposure.value = curM.exposure;
      sharedUniforms.uNightBlend.value = curM.nightBlend;
      sharedUniforms.uGoldenBlend.value = curM.goldenBlend;
      sharedUniforms.uSelectedRing.value.w = (now - startedAt) * 0.001;

      smoothRig(current, goal, dt, { timeConstant: firstFrame ? 0 : CAMERA_TIME_CONSTANT });
      if (flyActive) {
        const rem =
          Math.abs(goal.target[0]! - current.target[0]!) +
          Math.abs(goal.target[2]! - current.target[2]!) +
          Math.abs(goal.distance - current.distance) +
          Math.abs(goal.yaw - current.yaw) * 4;
        if (rem < 0.08) flyActive = false;
      }

      const cssW = Math.max(1, canvas.clientWidth);
      const cssH = Math.max(1, canvas.clientHeight);
      const wantedFit = Math.min(MAX_FIT, Math.max(1, (FIT_ASPECT * cssH) / cssW));
      const fitBlend = firstFrame ? 1 : 1 - Math.exp(-dt / CAMERA_TIME_CONSTANT);
      firstFrame = false;
      shownFit += (wantedFit - shownFit) * fitBlend;

      framed.target.set(current.target);
      framed.pan.set(current.pan);
      framed.yaw = current.yaw;
      framed.pitch = current.pitch;
      framed.distance = current.distance * shownFit;

      rigPose(framed, camPose);
      camera.position.set(camPose.position[0]!, camPose.position[1]!, camPose.position[2]!);
      camera.quaternion.set(
        camPose.quaternion[0]!,
        camPose.quaternion[1]!,
        camPose.quaternion[2]!,
        camPose.quaternion[3]!
      );
      camera.aspect = cssW / cssH;
      camera.updateProjectionMatrix();
      // Match WebGPU LENS_RISE vertical framing shift
      camera.projectionMatrix.elements[9]! -= LENS_RISE;
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      camera.updateMatrixWorld(true);

      const drawH = Math.max(1, canvas.height);
      sharedUniforms.uPixelScale.value = (2 * Math.tan((LENS.fov * Math.PI) / 360)) / drawH;

      // Render crisp directional shadow map ONLY when sun/height/lifts changed (fast 60fps!)
      if (shadowDirty || lastWorldRev !== city.worldRevision) {
        lastWorldRev = city.worldRevision;
        shadowDirty = false;
        renderer.setRenderTarget(shadowRT);
        renderer.clear(true, true, false);
        renderer.render(shadowScene, sunCam);
        renderer.setRenderTarget(null);
      }

      renderer.setClearColor(new THREE.Color(curM.fogColor[0], curM.fogColor[1], curM.fogColor[2]), 1);
      renderer.render(scene, camera);

      const pins: ProjectedPin[] = poiPositions.map((p) => ({
        id: p.id,
        ...project(p.xz[0], SLAB_TOP_Y + 1.35 * heightScale, p.xz[1], cssW, cssH),
      }));
      const gpsPin = gpsWorldXZ ? project(gpsWorldXZ[0], SLAB_TOP_Y + 0.85, gpsWorldXZ[1], cssW, cssH) : null;
      callbacks.onProjectPins(pins, gpsPin, framed.distance);
      if (routeWorld.length > 0) {
        callbacks.onProjectRoute?.(
          routeWorld.map(([x, z]) => {
            const p = project(x, SLAB_TOP_Y + 0.08, z, cssW, cssH);
            // After projecting, tempVec.z is outside -1..1 for points behind the camera.
            return { x: p.x, y: p.y, front: Math.abs(tempVec.z) <= 1 };
          })
        );
      }

      if (callbacks.onProjectLive) {
        const liveProjected: ProjectedPin[] = liveMarkers.map((m) => ({
          id: m.id,
          ...project(m.wx, SLAB_TOP_Y + (m.isSos ? 0.65 : 0.55), m.wz, cssW, cssH),
        }));
        if (city.selectedBuilding > 0) {
          const selB = city.buildingByPickId.get(city.selectedBuilding);
          if (selB) {
            const [sx, sz] = metersToWorldXZ(selB.center_xz[0], selB.center_xz[1]);
            const sy = SLAB_TOP_Y + buildingWorldHeight(selB, heightScale) + 0.5;
            liveProjected.push({ id: "__selected_badge__", ...project(sx, sy, sz, cssW, cssH) });
          }
        }
        callbacks.onProjectLive(liveProjected);
      }

      if (sosPulseMeshes.length > 0) {
        const s = 1 + 0.45 * Math.sin(now * 0.008);
        for (const ring of sosPulseMeshes) ring.scale.set(s, s, 1);
      }
    };

    tick();
  };

  const ready = initialize().catch((err: unknown) => {
    if (disposed) return;
    dispose();
    callbacks.onFatalError(err instanceof Error ? err.message : String(err));
  });

  return {
    ready,
    selectBuilding(pickId, fly = true) {
      if (!city) return;
      city.selectedBuilding = pickId;
      sharedUniforms.uSelectedId.value = pickId;
      syncSelectionRing(pickId);
      if (pickId > 0 && fly) {
        const b = city.buildingByPickId.get(pickId);
        if (b) {
          const [wx, wz] = metersToWorldXZ(b.center_xz[0], b.center_xz[1]);
          const h = buildingWorldHeight(b, heightScale);
          flyToLandmark(
            b.mesh_name,
            wx,
            wz,
            Math.max(18, Math.min(46, 15 + Math.sqrt(b.area_m2) * 0.26 + h * 2.2))
          );
        }
      }
    },
    flyToWorldXZ,
    flyToLandmark,
    resetView() {
      goal.target.set(HOME_VIEW.target);
      goal.pan.fill(0);
      goal.yaw = HOME_VIEW.yaw;
      goal.pitch = HOME_VIEW.pitch;
      goal.distance = HOME_VIEW.distance;
      flyActive = true;
    },
    setMood(mood) {
      moodState.target = MOOD_PRESETS[mood];
      shadowDirty = true;
    },
    setCategoryFilter(filter: FilterPillId) {
      if (!city) return;
      const mask = categoryMaskForFilter(filter);
      city.activeCategoryMask = mask;
      const arr = sharedUniforms.uCatVisible.value as number[];
      for (let i = 0; i < 9; i++) arr[i] = (mask & (1 << i)) !== 0 ? 1 : 0;
    },
    setTiltShift() {
      // Skipped on WebGL2 mobile fallback to preserve locked 60fps in Android WebView
    },
    setIdleOrbit(enabled) {
      idleOrbit = enabled;
      if (enabled) userHasInteracted = false;
    },
    setHeightScale(multiplier) {
      heightScale = multiplier;
      sharedUniforms.uHeightScale.value = multiplier;
      city?.updateHeightScale(multiplier);
      syncCityMatricesToThree();
    },
    setNeighborhoodLift(category: CategoryId, lift: number) {
      const idx = CATEGORY_INDEX[category];
      if (idx >= 0 && idx < 9) {
        (sharedUniforms.uCatLift.value as number[])[idx] = lift;
        shadowDirty = true;
      }
    },
    setGpsLocation(coords) {
      if (!coords) {
        gpsWorldXZ = null;
        if (gpsMesh) gpsMesh.visible = false;
        return;
      }
      const [wx, wz] = gpsToWorldXZ(coords.lat, coords.lon);
      gpsWorldXZ = [wx, wz];
      if (gpsMesh) {
        gpsMesh.position.set(wx, SLAB_TOP_Y + 0.35, wz);
        gpsMesh.visible = true;
      }
    },
    setRoute(points) {
      routeWorld = (points ?? []).map(([x, z]) => metersToWorldXZ(x, z));
    },
    setLiveMarkers(markers: readonly LiveMarkerInput[]) {
      liveMarkers = markers.map((m) => {
        const [wx, wz] = gpsToWorldXZ(m.lat, m.lon);
        return { id: m.id, wx, wz, isSos: m.isSos };
      });
      if (!liveGroup) return;
      while (liveGroup.children.length > 0) {
        const child = liveGroup.children.pop()!;
        if (child instanceof THREE.Mesh) {
          child.geometry.dispose();
          const m = child.material;
          if (Array.isArray(m)) m.forEach((x) => x.dispose());
          else m.dispose();
        }
      }
      sosPulseMeshes.length = 0;
      for (const mk of liveMarkers) {
        if (mk.isSos) {
          const beam = new THREE.Mesh(
            new THREE.CylinderGeometry(0.14, 0.24, 3.2, 12),
            new THREE.MeshBasicMaterial({ color: "#ef4444", transparent: true, opacity: 0.78 })
          );
          beam.position.set(mk.wx, SLAB_TOP_Y + 1.6, mk.wz);
          liveGroup.add(beam);

          const ring = new THREE.Mesh(
            new THREE.RingGeometry(0.55, 0.95, 24),
            new THREE.MeshBasicMaterial({
              color: "#ef4444",
              side: THREE.DoubleSide,
              transparent: true,
              opacity: 0.85,
            })
          );
          ring.rotation.x = -Math.PI / 2;
          ring.position.set(mk.wx, SLAB_TOP_Y + 0.08, mk.wz);
          liveGroup.add(ring);
          sosPulseMeshes.push(ring);
        } else {
          const orb = new THREE.Mesh(
            new THREE.SphereGeometry(0.28, 12, 10),
            new THREE.MeshBasicMaterial({ color: "#10b981" })
          );
          orb.position.set(mk.wx, SLAB_TOP_Y + 0.45, mk.wz);
          liveGroup.add(orb);
        }
      }
    },
    applyBuildingOverride(pickId, category, isNamed) {
      if (!campusMeshData || !campusGeom || !city) return;
      const span = patchBuildingStyle(campusMeshData, pickId, category, isNamed);
      if (span) {
        const strideWords = CAMPUS_VERTEX_STRIDE / 4;
        const startVert = span.byteOffset / CAMPUS_VERTEX_STRIDE;
        const vertCount = span.byteLength / CAMPUS_VERTEX_STRIDE;
        const f = campusMeshData.floatView;
        const u = campusMeshData.uintView;
        const tintAttr = campusGeom.getAttribute("aTint") as THREE.BufferAttribute;
        const trimAttr = campusGeom.getAttribute("aTrimTint") as THREE.BufferAttribute;
        const catAttr = campusGeom.getAttribute("aCat") as THREE.BufferAttribute;
        const namedAttr = campusGeom.getAttribute("aIsNamed") as THREE.BufferAttribute;
        for (let i = startVert; i < startVert + vertCount; i++) {
          const o = i * strideWords;
          tintAttr.setXYZ(i, f[o + 10]!, f[o + 11]!, f[o + 12]!);
          trimAttr.setXYZ(i, f[o + 13]!, f[o + 14]!, f[o + 15]!);
          const packed = u[o + 19]!;
          catAttr.setX(i, packed & 0xffff);
          namedAttr.setX(i, packed >>> 16);
        }
        tintAttr.needsUpdate = true;
        trimAttr.needsUpdate = true;
        catAttr.needsUpdate = true;
        namedAttr.needsUpdate = true;
      }
      city.updateBuildingCategory(pickId, category);
      for (const kind of MESHES) {
        const list = partWorldArrays[kind];
        const tints = partTintArrays[kind];
        const styles = partStyleArrays[kind];
        const im = partMeshes[kind];
        if (!list || !tints || !styles || !im) continue;
        let touched = false;
        for (let i = 0; i < list.length; i++) {
          const s = list[i]!;
          if (s.pickId !== pickId) continue;
          tints[i * 3] = s.tint[0];
          tints[i * 3 + 1] = s.tint[1];
          tints[i * 3 + 2] = s.tint[2];
          styles[i * 4] = s.style[0];
          styles[i * 4 + 1] = s.style[1];
          styles[i * 4 + 2] = s.style[2];
          styles[i * 4 + 3] = s.style[3];
          touched = true;
        }
        if (touched) {
          (im.geometry.getAttribute("aTint") as THREE.BufferAttribute).needsUpdate = true;
          (im.geometry.getAttribute("aStyle") as THREE.BufferAttribute).needsUpdate = true;
        }
      }
    },
    dispose,
  };
}

// Keep unused reference silenced without changing export shape
void HERO_FOCUS_WORLD_XZ;
