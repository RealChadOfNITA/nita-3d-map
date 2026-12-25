import { Scene } from "./common.wgsl";

@group(0) @binding(1) var<uniform> scene: Scene;

struct CampusShadowInput {
  @location(0) position: vec3f,
  @location(1) normal: vec3f,
  @location(2) wallUv: vec4f,
  @location(3) tint: vec3f,
  @location(4) trimTint: vec3f,
  @location(5) bmeta: vec4u,
  @location(6) extra: vec4f,
  @location(7) outlineNormal: vec3f,
}

@vertex
fn vs_main(input: CampusShadowInput) -> @builtin(position) vec4f {
  var wp = input.position;
  let mat = input.bmeta.y;
  let category = input.bmeta.w & 0xffffu;
  if (mat == 0u || mat == 1u || mat == 10u) {
    let baseY = input.extra.z;
    wp.y = baseY + (wp.y - baseY) * scene.heightScaleRatio;
    if (category < 9u) {
      wp.y += scene.neighborhoodLift[category].y;
    }
  }
  return scene.lightViewProjection * vec4f(wp, 1.0);
}

@fragment
fn fs_main() -> @location(0) vec4f {
  return vec4f(0.0);
}
