import { saturate } from "@vgpu/wgsl-std/math";
import { Camera, Scene, applySelectionHaloColor, finish, selectionHalo, shade, sunShadow } from "./common.wgsl";

@group(0) @binding(0) var<uniform> camera: Camera;
@group(0) @binding(1) var<uniform> scene: Scene;
@group(0) @binding(2) var shadowMap: texture_depth_2d;
@group(0) @binding(3) var shadowSampler: sampler_comparison;

struct GroundVarying {
  @builtin(position) clip: vec4f,
  @location(0) worldPosition: vec3f,
}

@vertex
fn vs_main(@location(0) position: vec3f) -> GroundVarying {
  var output: GroundVarying;
  output.worldPosition = position;
  output.clip = camera.viewProjection * vec4f(position, 1.0);
  return output;
}

fn band(distance: f32, half: f32, footprint: f32) -> f32 {
  return 1.0 - smoothstep(half - footprint, half + footprint, distance);
}

@fragment
fn fs_main(input: GroundVarying) -> @location(0) vec4f {
  let p = input.worldPosition.xz;
  let footprint = max(fwidth(p.x), fwidth(p.y)) * 0.75;
  let boardHalf = scene.boardHalf.xy;
  let outerHalf = scene.boardHalf.zw;

  let edgeDist = max(abs(p.x) - boardHalf.x, abs(p.y) - boardHalf.y);
  let outerEdgeDist = max(abs(p.x) - outerHalf.x, abs(p.y) - outerHalf.y);

  let cell = vec2u(vec2i(floor(p * 6.0)) + vec2i(4096));
  let grain = f32(((cell.x * 73856093u) ^ (cell.y * 19349663u)) % 1024u) / 1024.0;

  // Distinct muted outer terrain (clearly separates TSR Camp & Gate 2 surrounds from the lush campus lawn).
  let outerDay = vec3f(0.68, 0.69, 0.57);
  let outerNight = vec3f(0.09, 0.11, 0.15);
  let outerGround = mix(outerDay, outerNight, scene.nightBlend) * (0.95 + 0.08 * grain);

  let plinthDay = vec3f(0.78, 0.74, 0.67);
  let plinthNight = vec3f(0.14, 0.16, 0.21);
  let plinth = mix(plinthDay, plinthNight, scene.nightBlend);

  let floorDay = mix(vec3f(0.84, 0.87, 0.91), vec3f(0.95, 0.78, 0.64), scene.goldenBlend * 0.65);
  let floorNight = vec3f(0.04, 0.06, 0.12);
  let studioFloor = mix(floorDay, floorNight, scene.nightBlend);

  let baseMix = smoothstep(-footprint, footprint, edgeDist);
  let floorMix = smoothstep(-footprint, footprint, outerEdgeDist);
  var albedo = mix(outerGround, plinth, baseMix);
  albedo = mix(albedo, studioFloor, floorMix);

  let innerBevel = band(abs(edgeDist), 0.14, footprint);
  let outerBevel = band(abs(outerEdgeDist), 0.16, footprint);
  albedo *= 1.0 - max(innerBevel * 0.18, outerBevel * 0.28);

  let normal = vec3f(0.0, 1.0, 0.0);
  let shadow = sunShadow(shadowMap, shadowSampler, scene.lightViewProjection, input.worldPosition, normal);
  let occlusion = mix(1.0, 0.94, saturate(outerBevel));
  var radiance = shade(
    albedo,
    normal,
    scene.sunDirection,
    scene.sunColor,
    scene.skyColor,
    shadow,
    occlusion,
    scene.nightBlend,
  );
  let halo = selectionHalo(p, scene.selectedRing, footprint);
  radiance = applySelectionHaloColor(radiance, halo, scene.highlightColor, scene.nightBlend, scene.goldenBlend);
  return finish(radiance, input.worldPosition, scene.fogColor, scene.exposure);
}
