import { clock, frameLoop, initFromDevice, surface, type Gpu, type Surface } from "vgpu";
import { orbitRig, smoothRig, type OrbitRig } from "vgpu/scene";

import { createCampusCity, type CampusCity } from "../campus/campus_city";
import type { OverrideMap } from "../campus/dev_overrides";
import { buildCampusMesh } from "../campus/geometry";
import {
  CAMPUS_DATA,
  CATEGORY_INDEX,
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
import { installOrbitInput, type HoverEvent, type OrbitInput, type TapEvent } from "./orbit-input";
import { PickQueue, pickRadius, type PickRequest } from "./picking";
import { createCampusPipeline, HOME_VIEW, type CampusPipeline } from "./pipeline";

export interface ProjectedPin {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly visible: boolean;
}

export interface HoverPayload {
  readonly pickId: number;
  readonly x: number;
  readonly y: number;
}

export interface LiveMarkerInput {
  readonly id: string;
  readonly lat: number;
  readonly lon: number;
  readonly isSos: boolean;
}

export interface CampusRendererCallbacks {
  onSelectBuilding(pickId: number): void; // 0 = cleared
  onHoverBuilding(payload: HoverPayload | null): void;
  onProjectPins(
    pins: ProjectedPin[],
    gpsPin: { x: number; y: number; visible: boolean } | null,
    cameraDistance: number
  ): void;
  onProjectLive?(points: ProjectedPin[]): void;
  /** `front` is false for points behind the camera, which have no screen position. */
  onProjectRoute?(points: { x: number; y: number; front: boolean }[]): void;
  onFatalError(message: string): void;
  onReady?(stats: { buildings: number; trees: number; roofParts: number; roads: number }): void;
}

export interface CampusRendererHandle {
  readonly ready: Promise<void>;
  selectBuilding(pickId: number, fly?: boolean): void;
  flyToWorldXZ(wx: number, wz: number, distance?: number, pitch?: number, yaw?: number): void;
  flyToLandmark(key: string, wx: number, wz: number, fallbackDistance?: number): void;
  resetView(): void;
  setMood(mood: MoodId): void;
  setCategoryFilter(filter: FilterPillId): void;
  setTiltShift(value: number): void;
  setIdleOrbit(enabled: boolean): void;
  setHeightScale(multiplier: number): void;
  setNeighborhoodLift(category: CategoryId, lift: number): void;
  setGpsLocation(coords: { lat: number; lon: number } | null): void;
  setLiveMarkers(markers: readonly LiveMarkerInput[]): void;
  /** Ground points in local metres, projected to the screen every frame. */
  setRoute(points: readonly (readonly [number, number])[] | null): void;
  applyBuildingOverride(pickId: number, category: CategoryId, isNamed: boolean): void;
  dispose(): void;
}

interface CameraPreset {
  readonly distance: number;
  readonly pitch: number;
  readonly yaw?: number;
}

const HERO_CAMERA_PRESETS: Record<string, CameraPreset> = {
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

const IDLE_ORBIT_SPEED = 0.032;
const CAMERA_TIME_CONSTANT = 0.18;
const FIT_ASPECT = 1.25;
const MAX_FIT = 2.25;

const isTouchOnlyDevice = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(hover: none)").matches;

export function createCampusRenderer(
  canvas: HTMLCanvasElement,
  overrides: OverrideMap,
  callbacks: CampusRendererCallbacks
): CampusRendererHandle {
  let disposed = false;
  let gpu: Gpu | undefined;
  let nativeDevice: GPUDevice | undefined;
  let output: Surface | undefined;
  let city: CampusCity | undefined;
  let pipeline: CampusPipeline | undefined;
  let input: OrbitInput | undefined;
  let loop: { stop(): void } | undefined;
  let unsubscribeResize: (() => void) | undefined;

  const picks = new PickQueue();
  const goal: OrbitRig = orbitRig(HOME_VIEW);
  const current: OrbitRig = orbitRig(HOME_VIEW);
  const framed: OrbitRig = orbitRig(HOME_VIEW);

  let idleOrbit = false;
  let userHasInteracted = false;
  let flyActive = false;
  let gpsWorldXZ: [number, number] | null = null;
  let liveMarkers: { id: string; wx: number; wz: number; isSos: boolean }[] = [];
  let routeWorld: [number, number][] = [];
  let lastHoverCss: { x: number; y: number } | null = null;
  let lastHoverPickAt = 0;
  let heightScale = 1.0;

  const motion =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : undefined;
  let reducedMotion = motion?.matches ?? false;
  const onMotionChange = (ev: MediaQueryListEvent) => {
    reducedMotion = ev.matches;
  };

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    const cleanups: (() => void)[] = [
      () => picks.dispose(),
      () => loop?.stop(),
      () => unsubscribeResize?.(),
      () => motion?.removeEventListener("change", onMotionChange),
      () => input?.dispose(),
      () => gpu?.dispose(),
      () => nativeDevice?.destroy(),
    ];
    for (const fn of cleanups) {
      try {
        fn();
      } catch {
        // Ensure every resource tears down even if one fails
      }
    }
  }

  function pixelRatio(): number {
    return output ? output.size[1] / Math.max(1, canvas.clientHeight) : 1;
  }

  function resize(): void {
    if (!output || !pipeline) return;
    pipeline.resize(output.size, pixelRatio());
  }

  function handleTap(event: TapEvent): void {
    if (!output || !city) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const point = {
      x: ((event.clientX - rect.left) * output.size[0]) / rect.width,
      y: ((event.clientY - rect.top) * output.size[1]) / rect.height,
    };
    picks.request(point, pickRadius(event.pointerType, pixelRatio()), city.generation, "click");
  }

  function handleHover(event: HoverEvent | null): void {
    if (isTouchOnlyDevice() || (event && event.pointerType !== "mouse")) {
      lastHoverCss = null;
      if (city && city.hoveredBuilding !== 0) {
        city.hoveredBuilding = 0;
        callbacks.onHoverBuilding(null);
      }
      return;
    }
    if (!event) {
      lastHoverCss = null;
      if (city) city.hoveredBuilding = 0;
      callbacks.onHoverBuilding(null);
      return;
    }
    lastHoverCss = { x: event.clientX, y: event.clientY };
    const now = performance.now();
    if (now - lastHoverPickAt < 55 || !output || !city) return;
    lastHoverPickAt = now;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const point = {
      x: ((event.clientX - rect.left) * output.size[0]) / rect.width,
      y: ((event.clientY - rect.top) * output.size[1]) / rect.height,
    };
    picks.request(point, pickRadius("mouse", pixelRatio()), city.generation, "hover");
  }

  function syncSelectionRing(pickId: number): void {
    if (!pipeline || !city || pickId <= 0) {
      pipeline?.setSelectedRing(0, 0, 0);
      return;
    }
    const b = city.buildingByPickId.get(pickId);
    if (!b) {
      pipeline.setSelectedRing(0, 0, 0);
      return;
    }
    const [wx, wz] = metersToWorldXZ(b.center_xz[0], b.center_xz[1]);
    const radius = Math.max(0.75, Math.min(3.4, Math.sqrt(b.area_m2) * WORLD_SCALE * 0.72));
    pipeline.setSelectedRing(wx, wz, radius);
  }

  function readPick(done: Promise<void>, request: PickRequest): void {
    done
      .then(() => (disposed ? undefined : pipeline!.readPick()))
      .then(
        (bytes) => {
          if (!bytes || disposed || !city) return;
          const id = picks.finish(request, bytes, city.generation);
          if (id === undefined) return;
          if (request.kind === "click") {
            city.selectedBuilding = id;
            syncSelectionRing(id);
            callbacks.onSelectBuilding(id);
          } else {
            city.hoveredBuilding = id;
            if (id > 0 && lastHoverCss) {
              callbacks.onHoverBuilding({ pickId: id, x: lastHoverCss.x, y: lastHoverCss.y });
            } else {
              callbacks.onHoverBuilding(null);
            }
          }
        },
        (error: unknown) => {
          picks.abandon(request);
          if (disposed) return;
          console.error("GPU pick readback failed:", error);
        }
      );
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
    if (preset) {
      flyToWorldXZ(wx, wz, preset.distance, preset.pitch, preset.yaw);
    } else {
      flyToWorldXZ(wx, wz, fallbackDistance, 0.56);
    }
  }

  const poiPositions = CAMPUS_DATA.poi_markers.map((p) => ({
    id: p.id,
    xz: metersToWorldXZ(p.pos_xz[0], p.pos_xz[1]),
  }));

  async function requestResilientAdapter(): Promise<GPUAdapter> {
    const attempts: { label: string; options?: GPURequestAdapterOptions }[] = [
      { label: "high-performance", options: { powerPreference: "high-performance" } },
      { label: "default (no options)" },
    ];
    const reasons: string[] = [];

    for (const attempt of attempts) {
      try {
        const adapter = attempt.options
          ? await navigator.gpu.requestAdapter(attempt.options)
          : await navigator.gpu.requestAdapter();
        if (adapter) {
          console.info(`[WebGPU] Adapter acquired via ${attempt.label}`);
          return adapter;
        }
        const msg = `${attempt.label} returned null`;
        reasons.push(msg);
        console.warn(`[WebGPU] requestAdapter(${attempt.label}) returned null`);
      } catch (err) {
        const msg = `${attempt.label} threw: ${err instanceof Error ? err.message : String(err)}`;
        reasons.push(msg);
        console.warn(`[WebGPU] requestAdapter(${attempt.label}) failed:`, err);
      }
    }

    throw new Error(`WEBGPU_ADAPTER_NULL: ${reasons.join("; ")}`);
  }

  const initialize = async (): Promise<void> => {
    if (typeof window !== "undefined" && !window.isSecureContext) {
      console.warn("[WebGPU] Insecure context — switching to WebGL2 fallback.");
      throw new Error("INSECURE_CONTEXT");
    }
    if (typeof navigator === "undefined" || !("gpu" in navigator) || !navigator.gpu) {
      console.warn("[WebGPU] navigator.gpu unavailable — switching to WebGL2 fallback.");
      throw new Error("WEBGPU_UNAVAILABLE");
    }

    const adapter = await requestResilientAdapter();
    if (disposed) return;

    let device: GPUDevice;
    try {
      device = await adapter.requestDevice();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn("[WebGPU] adapter.requestDevice() failed:", err);
      throw new Error(`WEBGPU_DEVICE_FAILED: ${msg}`);
    }
    if (disposed) {
      device.destroy();
      return;
    }
    nativeDevice = device;

    const nextGpu = await initFromDevice(device);
    if (disposed) {
      nextGpu.dispose();
      device.destroy();
      nativeDevice = undefined;
      return;
    }

    gpu = nextGpu;
    output = surface(gpu, canvas, { dpr: [1, 2] });
    const campusMesh = buildCampusMesh(overrides);
    city = createCampusCity(campusMesh, overrides);
    pipeline = createCampusPipeline(gpu, city, campusMesh, output.size);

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
    motion?.addEventListener("change", onMotionChange);
    unsubscribeResize = output.onResize(resize);

    const ticks = clock(gpu);
    let firstFrame = true;
    const shownFit = { value: 1 };

    pipeline.stepMood(0, true);
    callbacks.onReady?.({
      buildings: CAMPUS_DATA.buildings.length,
      trees: city.treeCount,
      roofParts: city.roofPartCount,
      roads: campusMesh.roadCount,
    });

    loop = frameLoop(gpu, (currentFrame) => {
      if (disposed || !output || !pipeline || !city || !input) return;
      const dt = Math.min(ticks.deltaTime, 0.1);
      if (idleOrbit && !userHasInteracted && !reducedMotion && !input.engaged) {
        goal.yaw += dt * IDLE_ORBIT_SPEED;
      }
      pipeline.stepMood(dt, firstFrame || reducedMotion);
      smoothRig(current, goal, dt, { timeConstant: firstFrame || reducedMotion ? 0 : CAMERA_TIME_CONSTANT });
      if (flyActive) {
        const rem =
          Math.abs(goal.target[0]! - current.target[0]!) +
          Math.abs(goal.target[2]! - current.target[2]!) +
          Math.abs(goal.distance - current.distance) +
          Math.abs(goal.yaw - current.yaw) * 4;
        if (rem < 0.08) flyActive = false;
      }

      const w = Math.max(1, canvas.clientWidth);
      const h = Math.max(1, canvas.clientHeight);
      const wantedFit = Math.min(MAX_FIT, Math.max(1, (FIT_ASPECT * h) / w));
      const blend = firstFrame || reducedMotion ? 1 : 1 - Math.exp(-dt / CAMERA_TIME_CONSTANT);
      firstFrame = false;
      shownFit.value += (wantedFit - shownFit.value) * blend;

      framed.target.set(current.target);
      framed.pan.set(current.pan);
      framed.yaw = current.yaw;
      framed.pitch = current.pitch;
      framed.distance = current.distance * shownFit.value;

      pipeline.updateCamera(framed, 0);
      const request = picks.begin();
      pipeline.render(currentFrame, output, { pick: request });
      if (request) readPick(currentFrame.done, request);

      // Project floating POI markers + Locate Me GPS pin cleanly into CSS pixels
      const pins: ProjectedPin[] = poiPositions.map((p) => {
        const proj = pipeline!.projectToScreen(p.xz[0], SLAB_TOP_Y + 1.35 * heightScale, p.xz[1], w, h);
        return { id: p.id, ...proj };
      });
      const gpsPin = gpsWorldXZ
        ? pipeline!.projectToScreen(gpsWorldXZ[0], SLAB_TOP_Y + 0.85, gpsWorldXZ[1], w, h)
        : null;
      callbacks.onProjectPins(pins, gpsPin, framed.distance);
      if (routeWorld.length > 0) {
        callbacks.onProjectRoute?.(
          routeWorld.map(([x, z]) => {
            const p = pipeline!.projectToScreen(x, SLAB_TOP_Y + 0.08, z, w, h);
            return { x: p.x, y: p.y, front: p.x !== -9999 };
          })
        );
      }
      if (callbacks.onProjectLive) {
        const liveProjected: ProjectedPin[] = liveMarkers.map((m) => ({
          id: m.id,
          ...pipeline!.projectToScreen(m.wx, SLAB_TOP_Y + (m.isSos ? 0.65 : 0.55), m.wz, w, h),
        }));
        if (city.selectedBuilding > 0) {
          const selB = city.buildingByPickId.get(city.selectedBuilding);
          if (selB) {
            const [sx, sz] = metersToWorldXZ(selB.center_xz[0], selB.center_xz[1]);
            const sy = SLAB_TOP_Y + buildingWorldHeight(selB, heightScale) + 0.5;
            liveProjected.push({ id: "__selected_badge__", ...pipeline!.projectToScreen(sx, sy, sz, w, h) });
          }
        }
        callbacks.onProjectLive(liveProjected);
      }
    });
  };

  const ready = initialize().catch((error: unknown) => {
    if (disposed) return;
    const msg = error instanceof Error ? error.message : String(error);
    dispose();
    callbacks.onFatalError(msg);
  });

  return {
    ready,
    selectBuilding(pickId, fly = true) {
      if (!city) return;
      city.selectedBuilding = pickId;
      syncSelectionRing(pickId);
      if (pickId > 0 && fly) {
        const b = city.buildingByPickId.get(pickId);
        if (b) {
          const [wx, wz] = metersToWorldXZ(b.center_xz[0], b.center_xz[1]);
          const h = buildingWorldHeight(b, heightScale);
          flyToLandmark(b.mesh_name, wx, wz, Math.max(18, Math.min(46, 15 + Math.sqrt(b.area_m2) * 0.26 + h * 2.2)));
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
      pipeline?.setMood(mood);
    },
    setCategoryFilter(filter) {
      if (!city) return;
      city.activeCategoryMask = categoryMaskForFilter(filter);
    },
    setTiltShift(value) {
      pipeline?.setTiltShift(value);
    },
    setIdleOrbit(enabled) {
      idleOrbit = enabled;
      if (enabled) userHasInteracted = false;
    },
    setHeightScale(multiplier) {
      heightScale = multiplier;
      pipeline?.setHeightScale(multiplier);
    },
    setNeighborhoodLift(category, lift) {
      pipeline?.setNeighborhoodLift(CATEGORY_INDEX[category], lift);
    },
    setGpsLocation(coords) {
      gpsWorldXZ = coords ? gpsToWorldXZ(coords.lat, coords.lon) : null;
    },
    setRoute(points) {
      routeWorld = (points ?? []).map(([x, z]) => metersToWorldXZ(x, z));
    },
    setLiveMarkers(markers) {
      liveMarkers = markers.map((m) => {
        const [wx, wz] = gpsToWorldXZ(m.lat, m.lon);
        return { id: m.id, wx, wz, isSos: m.isSos };
      });
    },
    applyBuildingOverride(pickId, category, isNamed) {
      pipeline?.patchBuilding(pickId, category, isNamed);
    },
    dispose,
  };
}
