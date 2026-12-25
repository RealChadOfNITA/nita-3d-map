import { Camera, Scene } from "./common.wgsl";

@group(0) @binding(0) var<uniform> camera: Camera;
@group(0) @binding(1) var<uniform> scene: Scene;

struct CampusPickInput {
  @location(0) position: vec3f,
  @location(1) normal: vec3f,
  @location(2) wallUv: vec4f,
  @location(3) tint: vec3f,
  @location(4) trimTint: vec3f,
  @location(5) bmeta: vec4u,
  @location(6) extra: vec4f,
  @location(7) outlineNormal: vec3f,
}

struct CampusPickVarying {
  @builtin(position) clip: vec4f,
  @location(0) @interpolate(flat, either) pickId: u32,
}

@vertex
fn vs_main(input: CampusPickInput) -> CampusPickVarying {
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
  var out: CampusPickVarying;
  out.clip = camera.viewProjection * vec4f(wp, 1.0);
  out.pickId = input.bmeta.x;
  return out;
}

@fragment
fn fs_main(input: CampusPickVarying) -> @location(0) vec4f {
  let id = input.pickId;
  let bytes = vec4u(id & 0xffu, (id >> 8u) & 0xffu, (id >> 16u) & 0xffu, id >> 24u);
  return vec4f(bytes) / 255.0;
}
