// Multi-pass WebGPU pipeline adapted verbatim from vgpu example:modular-city,
// extended with custom triangulated real NIT Agartala footprints + campus boundary + roads.

import {
  draw,
  effect,
  geometry,
  sampler,
  target,
  uniforms,
  type Draw,
  type Frame,
  type FramePass,
  type Gpu,
  type Target,
} from "vgpu";
import {
  box,
  cone,
  group,
  icosphere,
  orthographic,
  perspective,
  plane,
  rigPose,
  srgb,
  viewMatrices,
  worldPerPixel,
  type CameraMatrices,
  type Lens,
  type OrbitRig,
  type Pose,
} from "vgpu/scene";
import { instanceGeometry, type InstanceGeometry } from "vgpu/scene/gpu";

import { MESHES, type CampusCity, type MeshKind } from "../campus/campus_city";
import { CAMPUS_VERTEX_STRIDE, patchBuildingStyle, type BuiltCampusMesh } from "../campus/geometry";
import {
  BOARD_HALF_X,
  BOARD_HALF_Z,
  HERO_FOCUS_WORLD_XZ,
  OUTER_HALF_X,
  OUTER_HALF_Z,
  type CategoryId,
  type MoodId,
} from "../campus/types";
import campusMeshShader from "./campus_mesh.wgsl";
import campusPickShader from "./campus_pick.wgsl";
import campusShadowShader from "./campus_shadow.wgsl";
import cityShader from "./city.wgsl";
import groundShader from "./ground.wgsl";
import pickShader from "./pick.wgsl";
import { PICK_FORMAT, PICK_SIZE, pickViewProjection, type PickPoint } from "./picking";
import presentShader from "./present.wgsl";
import shadowShader from "./shadow.wgsl";

export const LENS: Lens = { fov: 30, near: 2, far: 1400 };
const LENS_RISE = 0.08;
// Centered on Google Maps focal point (23.8408767, 91.4214196 — NIT Agartala Academic Core)
export const HOME_VIEW = {
  target: [HERO_FOCUS_WORLD_XZ[0], 0.8, HERO_FOCUS_WORLD_XZ[1]] as [number, number, number],
  yaw: 0.72,
  pitch: 0.62,
  distance: 146,
};
export const SHADOW_SIZE = 2048;
const OUTLINE_CSS_PX = 4.8;
const GHOST_BIAS = -16;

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

const MOOD_PRESETS: Record<MoodId, MoodPreset> = {
  morning: {
    sunDirection: normalize([0.78, 0.34, 0.50]), // Low eastern sunrise casting long crisp morning shadows
    sunColor: [2.75, 2.15, 1.72],
    skyColor: [0.58, 0.72, 0.92],
    fogColor: [0.87, 0.86, 0.90], // Soft peach-blue airy morning mist
    highlightColor: srgb("#ff4d2e") as [number, number, number],
    exposure: 0.96,
    nightBlend: 0,
    goldenBlend: 0.22,
  },
  day: {
    sunDirection: normalize([-0.22, 0.88, 0.42]), // High overhead midday sun
    sunColor: [2.85, 2.66, 2.38],
    skyColor: [0.50, 0.68, 0.92],
    fogColor: [0.83, 0.89, 0.95], // Clear crisp sky-tinted daylight horizon
    highlightColor: srgb("#ff4d2e") as [number, number, number],
    exposure: 0.94,
    nightBlend: 0,
    goldenBlend: 0,
  },
  golden: {
    sunDirection: normalize([-0.82, 0.25, 0.48]), // Low western sunset golden hour
    sunColor: [3.25, 1.68, 0.96],
    skyColor: [0.46, 0.34, 0.54], // Amber-coral-violet dusk sky
    fogColor: [0.86, 0.63, 0.52],
    highlightColor: srgb("#22f3ff") as [number, number, number],
    exposure: 0.98,
    nightBlend: 0.20,
    goldenBlend: 1,
  },
  night: {
    sunDirection: normalize([0.38, 0.72, -0.58]), // Cool pale-blue moonlight
    sunColor: [0.56, 0.71, 1.0],
    skyColor: [0.14, 0.21, 0.38],
    fogColor: [0.03, 0.05, 0.10], // Deep midnight-navy
    highlightColor: srgb("#22f3ff") as [number, number, number],
    exposure: 1.08,
    nightBlend: 1,
    goldenBlend: 0,
  },
};

export interface LightingSettings {
  tiltShift: number;
  mood: MoodId;
  heightScale: number;
}

export interface CityCamera {
  readonly pose: Pose;
  readonly projection: Float32Array;
  readonly matrices: CameraMatrices;
}

export interface RenderOptions {
  readonly pick?: PickPoint;
}

export interface CampusPipeline {
  readonly camera: CityCamera;
  readonly lighting: LightingSettings;
  readonly pickTarget: Target;
  resize(size: readonly [number, number], pixelRatio: number): void;
  updateCamera(rig: OrbitRig, lensShift?: number): void;
  setMood(mood: MoodId): void;
  setTiltShift(value: number): void;
  setHeightScale(multiplier: number): void;
  setNeighborhoodLift(categoryIndex: number, lift: number): void;
  setSelectedRing(cx: number, cz: number, radius: number): void;
  patchBuilding(pickId: number, category: CategoryId, isNamed: boolean): void;
  stepMood(dt: number, instant: boolean): void;
  render(currentFrame: Frame, output: Target, options?: RenderOptions): void;
  readPick(): Promise<Uint8Array>;
  projectToScreen(wx: number, wy: number, wz: number, cssWidth: number, cssHeight: number): { x: number; y: number; visible: boolean };
}

function normalize(vector: readonly [number, number, number]): [number, number, number] {
  const l = Math.hypot(vector[0], vector[1], vector[2]) || 1;
  return [vector[0] / l, vector[1] / l, vector[2] / l];
}

function lerp3(a: readonly [number, number, number], b: readonly [number, number, number], t: number): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function sunViewProjection(sunDir: readonly [number, number, number]): Float32Array {
  const dist = 180;
  const half = 76;
  const node = group({
    position: [sunDir[0] * dist, 4 + sunDir[1] * dist, sunDir[2] * dist],
  }).lookAt([0, 4, 0]);
  const pose: Pose = { position: new Float32Array(node.worldPosition), quaternion: new Float32Array(node.quaternion) };
  const projection = orthographic(
    { left: -half, right: half, bottom: -half, top: half, near: dist - 110, far: dist + 110 },
    new Float32Array(16)
  );
  const matrices: CameraMatrices = { view: new Float32Array(16), viewProjection: new Float32Array(16) };
  viewMatrices(pose, projection, matrices);
  return matrices.viewProjection;
}

export function createCampusPipeline(
  gpu: Gpu,
  city: CampusCity,
  campusMesh: BuiltCampusMesh,
  size: readonly [number, number]
): CampusPipeline {
  // 1. Modular City instanced mesh prototypes (rooftops, HVAC, crowns, hip roofs, ~1,050 trees)
  const meshes: Record<MeshKind, ReturnType<typeof geometry>> = {
    box: geometry(gpu, box({ size: 1 })),
    roof: geometry(gpu, cone({ radius: Math.SQRT1_2, height: 1, radialSegments: 4, thetaStart: Math.PI / 4, shading: "flat" })),
    tree: geometry(gpu, icosphere({ radius: 0.5, subdivisions: 1, shading: "flat" })),
  };
  const bridges = Object.fromEntries(
    MESHES.map((m) => [m, instanceGeometry(gpu, city.collections[m], { mesh: meshes[m] })])
  ) as Record<MeshKind, InstanceGeometry>;

  // 2. Real NIT Agartala campus geometry (159 real building footprints + boundary slab + 134 roads)
  const campusGeom = geometry(gpu, {
    buffers: [
      {
        stride: CAMPUS_VERTEX_STRIDE,
        data: campusMesh.vertexBuffer,
        attributes: {
          position: { format: "float32x3", offset: 0, location: 0 },
          normal: { format: "float32x3", offset: 12, location: 1 },
          wallUv: { format: "float32x4", offset: 24, location: 2 },
          tint: { format: "float32x3", offset: 40, location: 3 },
          trimTint: { format: "float32x3", offset: 52, location: 4 },
          bmeta: { format: "uint32x4", offset: 64, location: 5 },
          extra: { format: "float32x4", offset: 80, location: 6 },
          outlineNormal: { format: "float32x3", offset: 96, location: 7 },
        },
      },
    ],
    indices: campusMesh.indices,
    label: "nita.campus-geometry",
  });

  const camera: CityCamera = {
    pose: { position: new Float32Array(3), quaternion: new Float32Array(4) },
    projection: new Float32Array(16),
    matrices: { view: new Float32Array(16), viewProjection: new Float32Array(16) },
  };
  const pickMatrix = new Float32Array(16);
  const outputSize: [number, number] = [size[0], size[1]];
  let pixelRatio = 1;

  const cameraValues = {
    viewProjection: camera.matrices.viewProjection,
    eye: camera.pose.position,
    pixelScale: 1,
  };
  const cameraUniforms = uniforms(gpu, cameraValues);
  const pickCameraUniforms = uniforms(gpu, { ...cameraValues, viewProjection: pickMatrix });

  const moodState = {
    current: { ...MOOD_PRESETS.day },
    target: MOOD_PRESETS.day,
    sunKey: "day",
  };
  const lighting: LightingSettings = { tiltShift: 0.85, mood: "day", heightScale: 1.0 };

  const neighborhoodLiftData: [number, number, number, number][] = Array.from(
    { length: 10 },
    () => [0, 0, 0, 0]
  );
  const selectedRing: [number, number, number, number] = [0, 0, 0, 0];
  const startedAt = performance.now();
  let lightMatrix = sunViewProjection(MOOD_PRESETS.day.sunDirection);

  const sceneUniforms = uniforms(gpu, {
    lightViewProjection: lightMatrix,
    sunDirection: MOOD_PRESETS.day.sunDirection,
    nightBlend: 0,
    sunColor: MOOD_PRESETS.day.sunColor,
    selectedBuilding: 0,
    skyColor: MOOD_PRESETS.day.skyColor,
    selectedNeighborhood: 0,
    fogColor: MOOD_PRESETS.day.fogColor,
    exposure: MOOD_PRESETS.day.exposure,
    highlightColor: MOOD_PRESETS.day.highlightColor,
    outlineWidth: OUTLINE_CSS_PX,
    activeCategoryMask: 0xffffffff >>> 0,
    goldenBlend: 0,
    heightScaleRatio: 1.0,
    hoveredBuilding: 0,
    boardHalf: [BOARD_HALF_X, BOARD_HALF_Z, OUTER_HALF_X, OUTER_HALF_Z] as [number, number, number, number],
    selectedRing,
    neighborhoodLift: neighborhoodLiftData,
  });

  const shadowTarget = target(gpu, {
    size: [SHADOW_SIZE, SHADOW_SIZE],
    format: "r8unorm",
    depth: "depth32float",
    label: "nita.sun-shadow",
  });
  const sceneTarget = target(gpu, {
    size: outputSize,
    format: "rgba8unorm",
    depth: "depth24plus-stencil8",
    msaa: true,
    label: "nita.scene",
  });
  const pickTarget = target(gpu, {
    size: [PICK_SIZE, PICK_SIZE],
    format: PICK_FORMAT,
    depth: true,
    label: "nita.pick",
  });

  const shadowSampler = sampler(gpu, {
    compare: "less-equal",
    minFilter: "linear",
    magFilter: "linear",
    addressModeU: "clamp-to-edge",
    addressModeV: "clamp-to-edge",
  });
  const linearSampler = sampler(gpu, { minFilter: "linear", magFilter: "linear" });
  const lit = { camera: cameraUniforms, scene: sceneUniforms, shadowMap: shadowTarget, shadowSampler };

  const perMesh = <T>(build: (m: MeshKind) => T): Record<MeshKind, T> =>
    Object.fromEntries(MESHES.map((m) => [m, build(m)])) as Record<MeshKind, T>;

  // Shadow draws (instanced parts + real campus footprints)
  const shadowDraws = perMesh((m) =>
    draw(gpu, {
      shader: shadowShader,
      geometry: bridges[m].geometry,
      targets: [shadowTarget],
      writeMask: [],
      depth: { bias: 2, biasSlopeScale: 2.5 },
      set: { scene: sceneUniforms },
      label: `nita.shadow.${m}`,
    })
  );
  const campusShadowDraw = draw(gpu, {
    shader: campusShadowShader,
    geometry: campusGeom,
    targets: [shadowTarget],
    writeMask: [],
    depth: { bias: 2, biasSlopeScale: 2.5 },
    set: { scene: sceneUniforms },
    label: "nita.shadow.campus",
  });

  // Main color draws
  const partDraws = perMesh((m) =>
    draw(gpu, {
      shader: cityShader,
      geometry: bridges[m].geometry,
      targets: [sceneTarget],
      set: lit,
      label: `nita.parts.${m}`,
    })
  );
  const campusColorDraw = draw(gpu, {
    shader: campusMeshShader,
    geometry: campusGeom,
    targets: [sceneTarget],
    set: lit,
    label: "nita.campus.color",
  });

  // Inverted-hull selection outline (instanced parts + real footprints)
  const outlineDraws = perMesh((m) =>
    draw(gpu, {
      shader: cityShader,
      geometry: bridges[m].geometry,
      targets: [sceneTarget],
      entry: { vertex: "vs_outline", fragment: "fs_outline" },
      cull: "front",
      set: { camera: cameraUniforms, scene: sceneUniforms },
      label: `nita.outline.${m}`,
    })
  );
  const campusOutlineDraw = draw(gpu, {
    shader: campusMeshShader,
    geometry: campusGeom,
    targets: [sceneTarget],
    entry: { vertex: "vs_outline", fragment: "fs_outline" },
    cull: "front",
    set: { camera: cameraUniforms, scene: sceneUniforms },
    label: "nita.outline.campus",
  });

  // Stencil X-ray ghost pass (exact Modular City two-step complement bias)
  const maskDraws = perMesh((m) =>
    draw(gpu, {
      shader: cityShader,
      geometry: bridges[m].geometry,
      targets: [sceneTarget],
      entry: { vertex: "vs_ghost", fragment: "fs_ghost" },
      cull: "back",
      writeMask: [],
      depth: { write: false, compare: "less-equal", bias: GHOST_BIAS, biasSlopeScale: -1 },
      stencil: { front: { pass: "replace" }, ref: 1 },
      set: { camera: cameraUniforms, scene: sceneUniforms },
      label: `nita.mask.${m}`,
    })
  );
  const campusMaskDraw = draw(gpu, {
    shader: campusMeshShader,
    geometry: campusGeom,
    targets: [sceneTarget],
    entry: { vertex: "vs_ghost", fragment: "fs_ghost" },
    cull: "back",
    writeMask: [],
    depth: { write: false, compare: "less-equal", bias: GHOST_BIAS, biasSlopeScale: -1 },
    stencil: { front: { pass: "replace" }, ref: 1 },
    set: { camera: cameraUniforms, scene: sceneUniforms },
    label: "nita.mask.campus",
  });

  const ghostDraws = perMesh((m) =>
    draw(gpu, {
      shader: cityShader,
      geometry: bridges[m].geometry,
      targets: [sceneTarget],
      entry: { vertex: "vs_ghost", fragment: "fs_ghost" },
      cull: "back",
      depth: { write: false, compare: "greater", bias: GHOST_BIAS, biasSlopeScale: -1 },
      stencil: { front: { compare: "not-equal" }, ref: 1 },
      blend: "alpha",
      set: { camera: cameraUniforms, scene: sceneUniforms },
      label: `nita.ghost.${m}`,
    })
  );
  const campusGhostDraw = draw(gpu, {
    shader: campusMeshShader,
    geometry: campusGeom,
    targets: [sceneTarget],
    entry: { vertex: "vs_ghost", fragment: "fs_ghost" },
    cull: "back",
    depth: { write: false, compare: "greater", bias: GHOST_BIAS, biasSlopeScale: -1 },
    stencil: { front: { compare: "not-equal" }, ref: 1 },
    blend: "alpha",
    set: { camera: cameraUniforms, scene: sceneUniforms },
    label: "nita.ghost.campus",
  });

  // GPU ID picking draws (tight 32x32 sub-frustum at 1:1 output-pixel resolution)
  const pickDraws = perMesh((m) =>
    draw(gpu, {
      shader: pickShader,
      geometry: bridges[m].geometry,
      targets: [pickTarget],
      set: { camera: pickCameraUniforms, scene: sceneUniforms },
      label: `nita.pick.${m}`,
    })
  );
  const campusPickDraw = draw(gpu, {
    shader: campusPickShader,
    geometry: campusGeom,
    targets: [pickTarget],
    set: { camera: pickCameraUniforms, scene: sceneUniforms },
    label: "nita.pick.campus",
  });

  const ground = draw(gpu, {
    shader: groundShader,
    geometry: geometry(gpu, plane({ width: 1000, height: 1000 })),
    targets: [sceneTarget],
    set: lit,
    label: "nita.ground",
  });

  const presentValues = {
    resolution: [outputSize[0], outputSize[1]],
    tiltShift: lighting.tiltShift,
    focus: 0.54,
    pixelRatio: 1,
  };
  const present = effect(gpu, presentShader, {
    set: { present: presentValues, sceneColor: sceneTarget, linearSampler },
    label: "nita.present",
  });

  let shadowRevision = -1;
  let shadowDirty = true;

  function drawEach(pass: FramePass, draws: Record<MeshKind, Draw>, counts: Record<MeshKind, number>): void {
    for (const m of MESHES) {
      if (counts[m] > 0) pass.draw(draws[m], { instances: counts[m] });
    }
  }

  return {
    camera,
    lighting,
    pickTarget,
    resize(next, ratio) {
      outputSize[0] = next[0];
      outputSize[1] = next[1];
      pixelRatio = ratio;
      sceneTarget.resize(outputSize);
      presentValues.resolution = [next[0], next[1]];
      presentValues.pixelRatio = ratio;
      present.set({ present: presentValues });
    },
    updateCamera(rig, lensShift = 0) {
      rigPose(rig, camera.pose);
      perspective(LENS, outputSize[0] / Math.max(1, outputSize[1]), camera.projection);
      camera.projection[8]! -= lensShift;
      camera.projection[9]! -= LENS_RISE;
      viewMatrices(camera.pose, camera.projection, camera.matrices);
      cameraValues.pixelScale = worldPerPixel(1, LENS, outputSize[1]);
      cameraUniforms.set(cameraValues);
    },
    setMood(mood) {
      lighting.mood = mood;
      moodState.target = MOOD_PRESETS[mood];
      shadowDirty = true;
    },
    setTiltShift(value) {
      lighting.tiltShift = value;
      presentValues.tiltShift = value;
      present.set({ present: presentValues });
    },
    setHeightScale(multiplier) {
      lighting.heightScale = multiplier;
      city.updateHeightScale(multiplier);
      shadowDirty = true;
    },
    setNeighborhoodLift(categoryIndex, lift) {
      if (categoryIndex < 0 || categoryIndex >= 9) return;
      neighborhoodLiftData[categoryIndex]![1] = lift;
      shadowDirty = true;
    },
    setSelectedRing(cx, cz, radius) {
      selectedRing[0] = cx;
      selectedRing[1] = cz;
      selectedRing[2] = radius;
    },
    patchBuilding(pickId, category, isNamed) {
      const span = patchBuildingStyle(campusMesh, pickId, category, isNamed);
      if (span) {
        campusGeom.write(new Uint8Array(campusMesh.vertexBuffer, span.byteOffset, span.byteLength), span.byteOffset);
      }
      city.updateBuildingCategory(pickId, category);
    },
    stepMood(dt, instant) {
      const blend = instant ? 1 : 1 - Math.exp(-dt / 0.28);
      const cur = moodState.current;
      const tgt = moodState.target;
      const nextDir = normalize(lerp3(cur.sunDirection, tgt.sunDirection, blend));
      const changedSun =
        Math.abs(nextDir[0] - cur.sunDirection[0]) +
          Math.abs(nextDir[1] - cur.sunDirection[1]) +
          Math.abs(nextDir[2] - cur.sunDirection[2]) >
        0.001;
      cur.sunDirection = nextDir;
      cur.sunColor = lerp3(cur.sunColor, tgt.sunColor, blend);
      cur.skyColor = lerp3(cur.skyColor, tgt.skyColor, blend);
      cur.fogColor = lerp3(cur.fogColor, tgt.fogColor, blend);
      cur.highlightColor = lerp3(cur.highlightColor, tgt.highlightColor, blend);
      cur.exposure += (tgt.exposure - cur.exposure) * blend;
      cur.nightBlend += (tgt.nightBlend - cur.nightBlend) * blend;
      cur.goldenBlend += (tgt.goldenBlend - cur.goldenBlend) * blend;
      if (changedSun) {
        lightMatrix = sunViewProjection(cur.sunDirection);
        shadowDirty = true;
      }
    },
    render(currentFrame, output, options = {}) {
      city.sync();
      const counts = perMesh((m) => bridges[m].publish());
      const cur = moodState.current;
      sceneUniforms.set({
        lightViewProjection: lightMatrix,
        sunDirection: cur.sunDirection,
        nightBlend: cur.nightBlend,
        sunColor: cur.sunColor,
        selectedBuilding: city.selectedBuilding,
        skyColor: cur.skyColor,
        fogColor: cur.fogColor,
        exposure: cur.exposure,
        highlightColor: cur.highlightColor,
        outlineWidth: OUTLINE_CSS_PX * pixelRatio,
        activeCategoryMask: city.activeCategoryMask,
        goldenBlend: cur.goldenBlend,
        heightScaleRatio: lighting.heightScale,
        hoveredBuilding: city.hoveredBuilding,
        boardHalf: [BOARD_HALF_X, BOARD_HALF_Z, OUTER_HALF_X, OUTER_HALF_Z],
        selectedRing: [
          selectedRing[0],
          selectedRing[1],
          selectedRing[2],
          (performance.now() - startedAt) * 0.001,
        ],
        neighborhoodLift: neighborhoodLiftData,
      });

      if (shadowDirty || shadowRevision !== city.worldRevision) {
        shadowRevision = city.worldRevision;
        shadowDirty = false;
        currentFrame.pass({ target: shadowTarget, clear: [0, 0, 0, 0] }, (pass) => {
          pass.draw(campusShadowDraw);
          drawEach(pass, shadowDraws, counts);
        });
      }

      currentFrame.pass({ target: sceneTarget, clear: [...cur.fogColor, 1] }, (pass) => {
        pass.draw(ground);
        pass.draw(campusColorDraw);
        drawEach(pass, partDraws, counts);
        pass.draw(campusOutlineDraw);
        drawEach(pass, outlineDraws, counts);
        pass.draw(campusMaskDraw);
        drawEach(pass, maskDraws, counts);
        pass.draw(campusGhostDraw);
        drawEach(pass, ghostDraws, counts);
      });

      if (options.pick) {
        pickViewProjection(camera.matrices.viewProjection, options.pick, outputSize, pickMatrix);
        pickCameraUniforms.set({ viewProjection: pickMatrix, eye: camera.pose.position });
        currentFrame.pass({ target: pickTarget, clear: [0, 0, 0, 0] }, (pass) => {
          pass.draw(campusPickDraw);
          drawEach(pass, pickDraws, counts);
        });
      }

      currentFrame.pass(output, present);
    },
    readPick() {
      return pickTarget.color.read({ mipLevel: 0, region: "all" });
    },
    projectToScreen(wx, wy, wz, cssWidth, cssHeight) {
      const vp = camera.matrices.viewProjection;
      const cx = vp[0]! * wx + vp[4]! * wy + vp[8]! * wz + vp[12]!;
      const cy = vp[1]! * wx + vp[5]! * wy + vp[9]! * wz + vp[13]!;
      const cz = vp[2]! * wx + vp[6]! * wy + vp[10]! * wz + vp[14]!;
      const cw = vp[3]! * wx + vp[7]! * wy + vp[11]! * wz + vp[15]!;
      if (cw <= 0.01) return { x: -9999, y: -9999, visible: false };
      const nx = cx / cw;
      const ny = cy / cw;
      const nz = cz / cw;
      const visible = nx >= -1.08 && nx <= 1.08 && ny >= -1.08 && ny <= 1.08 && nz >= 0 && nz <= 1;
      return {
        x: (nx * 0.5 + 0.5) * cssWidth,
        y: (0.5 - ny * 0.5) * cssHeight,
        visible,
      };
    },
  };
}
