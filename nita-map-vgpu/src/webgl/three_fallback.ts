// Automatic Three.js (WebGL2) fallback renderer for mobile/driver-blocked WebGPU environments.
// Loads the Phase 1 Draco-compressed `nita_campus.glb` and implements the exact CampusRendererHandle
// interface so all UI overlays (search, filters, InfoPanel, Share Link, GPS, Day/Night, flyTo) stay identical.

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

import type { OverrideMap } from "../campus/dev_overrides";
import {
  CAMPUS_DATA,
  CATEGORY_INDEX,
  CENTER_OFFSET_X,
  CENTER_OFFSET_Z,
  HERO_FOCUS_WORLD_XZ,
  WORLD_SCALE,
  categoryMaskForFilter,
  gpsToWorldXZ,
  type CampusBuildingData,
  type CategoryId,
  type FilterPillId,
  type MoodId,
} from "../campus/types";
import type {
  CampusRendererCallbacks,
  CampusRendererHandle,
  LiveMarkerInput,
  ProjectedPin,
} from "../vgpu/renderer";

interface BuildingMeshRecord {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.MeshStandardMaterial;
  readonly baseColor: THREE.Color;
  readonly baseEmissive: THREE.Color;
  readonly baseEmissiveIntensity: number;
  readonly building: CampusBuildingData;
  category: CategoryId;
  isNamed: boolean;
}

interface MoodStyle {
  readonly bg: string;
  readonly fog: string;
  readonly fogNear: number;
  readonly fogFar: number;
  readonly sunColor: string;
  readonly sunIntensity: number;
  readonly sunPos: readonly [number, number, number];
  readonly skyColor: string;
  readonly groundColor: string;
  readonly hemiIntensity: number;
  readonly exposure: number;
  readonly nightEmissive: number;
}

const MOOD_STYLES: Record<MoodId, MoodStyle> = {
  day: {
    bg: "#dbd4c8",
    fog: "#dbd4c8",
    fogNear: 1100,
    fogFar: 3200,
    sunColor: "#fff1d9",
    sunIntensity: 2.35,
    sunPos: [-420, 720, 520],
    skyColor: "#9dc0ea",
    groundColor: "#8a7860",
    hemiIntensity: 1.05,
    exposure: 1.05,
    nightEmissive: 0,
  },
  golden: {
    bg: "#e0ba94",
    fog: "#e0ba94",
    fogNear: 1000,
    fogFar: 2900,
    sunColor: "#ffb86c",
    sunIntensity: 2.65,
    sunPos: [-780, 320, 520],
    skyColor: "#b48fa8",
    groundColor: "#635042",
    hemiIntensity: 0.9,
    exposure: 1.04,
    nightEmissive: 0.14,
  },
  night: {
    bg: "#0f1524",
    fog: "#0f1524",
    fogNear: 900,
    fogFar: 2700,
    sunColor: "#6f92db",
    sunIntensity: 0.55,
    sunPos: [360, 620, -480],
    skyColor: "#243354",
    groundColor: "#0c111d",
    hemiIntensity: 0.52,
    exposure: 1.05,
    nightEmissive: 0.32,
  },
};

const HIGHLIGHT_DAY = new THREE.Color("#ff4d2e");
const HIGHLIGHT_DARK = new THREE.Color("#22f3ff");
const DIM_DAY = new THREE.Color("#8a929e");
const DIM_NIGHT = new THREE.Color("#252d3c");

function worldToGlbXZ(wx: number, wz: number): [number, number] {
  return [wx / WORLD_SCALE + CENTER_OFFSET_X, wz / WORLD_SCALE + CENTER_OFFSET_Z];
}

function matchBuildingForMesh(
  name: string,
  worldCenter: THREE.Vector3,
  byMeshName: Map<string, CampusBuildingData>,
  byOsmId: Map<string, CampusBuildingData>,
  all: readonly CampusBuildingData[]
): CampusBuildingData | null {
  const direct = byMeshName.get(name);
  if (direct) return direct;

  const idMatch = name.match(/([wr]\d{5,})/);
  if (idMatch?.[1]) {
    const byId = byOsmId.get(idMatch[1]);
    if (byId) return byId;
  }

  let best: CampusBuildingData | null = null;
  let bestDist = 24;
  for (const b of all) {
    const d = Math.hypot(b.center_xz[0] - worldCenter.x, b.center_xz[1] - worldCenter.z);
    if (d < bestDist) {
      bestDist = d;
      best = b;
    }
  }
  return best;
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
  let camera: THREE.PerspectiveCamera | undefined;
  let controls: OrbitControls | undefined;
  let dracoLoader: DRACOLoader | undefined;
  let sunLight: THREE.DirectionalLight | undefined;
  let hemiLight: THREE.HemisphereLight | undefined;
  let gpsMesh: THREE.Mesh | undefined;
  let liveGroup: THREE.Group | undefined;
  let selRingOuterDark: THREE.Mesh | undefined;
  let selRingInner: THREE.Mesh | undefined;
  let selRingPulse: THREE.Mesh | undefined;
  let campusRoot: THREE.Object3D | undefined;
  let liveMarkers: { id: string; gx: number; gz: number; isSos: boolean }[] = [];
  const sosPulseMeshes: THREE.Mesh[] = [];
  let pointerDownTime = 0;

  const records: BuildingMeshRecord[] = [];
  const meshesByPickId = new Map<number, BuildingMeshRecord[]>();
  const buildingByPickId = new Map<number, CampusBuildingData>();
  const pickableMeshes: THREE.Mesh[] = [];

  let activeMood: MoodId = "day";
  let activeCategoryMask = 0xffffffff >>> 0;
  let selectedPickId = 0;
  let hoveredPickId = 0;
  let heightScale = 1.0;
  let idleOrbit = false;
  let gpsXZ: [number, number] | null = null;

  const [homeX, homeZ] = worldToGlbXZ(HERO_FOCUS_WORLD_XZ[0], HERO_FOCUS_WORLD_XZ[1]);
  const homeTarget = new THREE.Vector3(homeX, 12, homeZ);
  const homeOffset = new THREE.Vector3(780, 760, 780);

  let flyGoalTarget: THREE.Vector3 | null = null;
  let flyGoalPos: THREE.Vector3 | null = null;

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const tempVec = new THREE.Vector3();
  let pointerDownPos: { x: number; y: number } | null = null;
  let lastHoverAt = 0;

  const poiPositions = CAMPUS_DATA.poi_markers.map((p) => ({
    id: p.id,
    x: p.pos_xz[0],
    z: p.pos_xz[1],
  }));

  function updateMaterialStates(): void {
    const mood = MOOD_STYLES[activeMood];
    const isNight = activeMood === "night";
    const isDay = activeMood === "day";
    const accent = isDay ? HIGHLIGHT_DAY : HIGHLIGHT_DARK;
    const dimTarget = isNight ? DIM_NIGHT : DIM_DAY;
    const temp = new THREE.Color();

    for (const rec of records) {
      const catBit = 1 << CATEGORY_INDEX[rec.category];
      const matches = (activeCategoryMask & catBit) !== 0;
      const isSelected = selectedPickId > 0 && rec.building.pick_id === selectedPickId;
      const isHovered = hoveredPickId > 0 && rec.building.pick_id === hoveredPickId;

      if (matches || isSelected || isHovered) {
        if (selectedPickId > 0 && !isSelected && !isHovered) {
          const luma = rec.baseColor.r * 0.299 + rec.baseColor.g * 0.587 + rec.baseColor.b * 0.114;
          const cool = isDay ? new THREE.Color("#8e9bad") : new THREE.Color("#141a28");
          temp.setRGB(luma, luma, luma).lerp(rec.baseColor, isDay ? 0.55 : 0.72).lerp(cool, isDay ? 0.30 : 0.18);
          rec.material.color.copy(temp);
        } else {
          rec.material.color.copy(rec.baseColor);
        }
      } else {
        const luma = rec.baseColor.r * 0.299 + rec.baseColor.g * 0.587 + rec.baseColor.b * 0.114;
        temp.setRGB(luma, luma, luma).lerp(rec.baseColor, 0.22).lerp(dimTarget, 0.62);
        rec.material.color.copy(temp);
      }

      if (isSelected) {
        rec.material.emissive.copy(accent);
        rec.material.emissiveIntensity = isDay ? 0.42 : 0.62;
        rec.mesh.position.y = 3.8;
      } else if (isHovered) {
        rec.material.emissive.copy(accent);
        rec.material.emissiveIntensity = 0.28;
        rec.mesh.position.y = 0;
      } else if (mood.nightEmissive > 0 && matches && rec.isNamed) {
        rec.material.emissive.set("#f2b66d");
        rec.material.emissiveIntensity = mood.nightEmissive;
        rec.mesh.position.y = 0;
      } else if (mood.nightEmissive > 0 && matches) {
        rec.material.emissive.set("#9ab4d9");
        rec.material.emissiveIntensity = mood.nightEmissive * 0.36;
        rec.mesh.position.y = 0;
      } else {
        rec.material.emissive.copy(rec.baseEmissive);
        rec.material.emissiveIntensity = rec.baseEmissiveIntensity;
        rec.mesh.position.y = 0;
      }
    }

    if (selRingOuterDark && selRingInner && selRingPulse) {
      const selB = selectedPickId > 0 ? buildingByPickId.get(selectedPickId) : null;
      if (!selB) {
        selRingOuterDark.visible = false;
        selRingInner.visible = false;
        selRingPulse.visible = false;
      } else {
        const r = Math.max(24, Math.min(84, Math.sqrt(selB.area_m2) * 0.78));
        selRingOuterDark.position.set(selB.center_xz[0], 2.2, selB.center_xz[1]);
        selRingOuterDark.scale.set(r * 1.10, r * 1.10, 1);
        (selRingOuterDark.material as THREE.MeshBasicMaterial).color.set(isDay ? "#14181f" : "#22f3ff");
        selRingOuterDark.visible = true;

        selRingInner.position.set(selB.center_xz[0], 2.5, selB.center_xz[1]);
        selRingInner.scale.set(r, r, 1);
        (selRingInner.material as THREE.MeshBasicMaterial).color.set(isDay ? "#ffffff" : "#9df8ff");
        selRingInner.visible = true;

        selRingPulse.position.set(selB.center_xz[0], 2.7, selB.center_xz[1]);
        (selRingPulse.material as THREE.MeshBasicMaterial).color.copy(accent);
        selRingPulse.visible = true;
      }
    }
  }

  function applyMood(mood: MoodId): void {
    activeMood = mood;
    const style = MOOD_STYLES[mood];
    if (scene) {
      scene.background = new THREE.Color(style.bg);
      scene.fog = new THREE.Fog(style.fog, style.fogNear, style.fogFar);
    }
    if (sunLight) {
      sunLight.color.set(style.sunColor);
      sunLight.intensity = style.sunIntensity;
      sunLight.position.set(style.sunPos[0], style.sunPos[1], style.sunPos[2]);
    }
    if (hemiLight) {
      hemiLight.color.set(style.skyColor);
      hemiLight.groundColor.set(style.groundColor);
      hemiLight.intensity = style.hemiIntensity;
    }
    if (renderer) {
      renderer.toneMappingExposure = style.exposure;
    }
    updateMaterialStates();
  }

  function flyToGlbXZ(gx: number, gz: number, distanceM = 340, pitch = 0.56, yaw?: number): void {
    if (!camera || !controls) return;
    const target = new THREE.Vector3(gx, 10, gz);
    const currentOffset = new THREE.Vector3().subVectors(camera.position, controls.target);
    const curYaw = yaw !== undefined ? yaw : Math.atan2(currentOffset.x, currentOffset.z);
    const clampedDist = Math.max(95, Math.min(1800, distanceM));
    const clampedPitch = Math.max(0.28, Math.min(1.22, pitch));
    const horiz = Math.cos(clampedPitch) * clampedDist;
    const vert = Math.sin(clampedPitch) * clampedDist;
    flyGoalTarget = target;
    flyGoalPos = new THREE.Vector3(
      gx + Math.sin(curYaw) * horiz,
      target.y + vert,
      gz + Math.cos(curYaw) * horiz
    );
  }

  function pickAtClientPos(clientX: number, clientY: number): number {
    if (!camera || pickableMeshes.length === 0) return 0;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return 0;
    pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(pickableMeshes, false);
    const first = hits[0]?.object;
    if (!first) return 0;
    return (first.userData.pickId as number) ?? 0;
  }

  const onPointerDown = (e: PointerEvent) => {
    pointerDownPos = { x: e.clientX, y: e.clientY };
    pointerDownTime = e.timeStamp;
    flyGoalTarget = null;
    flyGoalPos = null;
  };

  const onPointerUp = (e: PointerEvent) => {
    if (!pointerDownPos) return;
    const dist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
    const elapsed = e.timeStamp - pointerDownTime;
    pointerDownPos = null;
    if (dist >= 8 || elapsed >= 250) return;
    const pickId = pickAtClientPos(e.clientX, e.clientY);
    selectedPickId = pickId;
    updateMaterialStates();
    callbacks.onSelectBuilding(pickId);
  };

  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    const now = performance.now();
    if (now - lastHoverAt < 60) return;
    lastHoverAt = now;
    const pickId = pickAtClientPos(e.clientX, e.clientY);
    if (pickId !== hoveredPickId) {
      hoveredPickId = pickId;
      updateMaterialStates();
    }
    if (pickId > 0) {
      callbacks.onHoverBuilding({ pickId, x: e.clientX, y: e.clientY });
    } else {
      callbacks.onHoverBuilding(null);
    }
  };

  const onPointerLeave = () => {
    if (hoveredPickId !== 0) {
      hoveredPickId = 0;
      updateMaterialStates();
    }
    callbacks.onHoverBuilding(null);
  };

  const onWheel = () => {
    flyGoalTarget = null;
    flyGoalPos = null;
  };

  const onResize = () => {
    if (!renderer || !camera) return;
    const w = Math.max(1, canvas.clientWidth);
    const h = Math.max(1, canvas.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(rafId);
    canvas.removeEventListener("pointerdown", onPointerDown);
    canvas.removeEventListener("pointerup", onPointerUp);
    canvas.removeEventListener("pointermove", onPointerMove);
    canvas.removeEventListener("pointerleave", onPointerLeave);
    canvas.removeEventListener("wheel", onWheel);
    window.removeEventListener("resize", onResize);
    controls?.dispose();
    dracoLoader?.dispose();
    if (scene) {
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry?.dispose();
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) m?.dispose();
        }
      });
    }
    renderer?.dispose();
  }

  const initialize = async (): Promise<void> => {
    const nextRenderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: "default",
    });
    nextRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    nextRenderer.toneMapping = THREE.ACESFilmicToneMapping;
    nextRenderer.toneMappingExposure = MOOD_STYLES.day.exposure;
    nextRenderer.shadowMap.enabled = true;
    nextRenderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer = nextRenderer;

    const w = Math.max(1, canvas.clientWidth);
    const h = Math.max(1, canvas.clientHeight);
    nextRenderer.setSize(w, h, false);

    const nextScene = new THREE.Scene();
    scene = nextScene;

    const nextCamera = new THREE.PerspectiveCamera(34, w / h, 5, 5500);
    nextCamera.position.copy(homeTarget).add(homeOffset);
    camera = nextCamera;

    const nextControls = new OrbitControls(nextCamera, canvas);
    nextControls.target.copy(homeTarget);
    nextControls.enableDamping = true;
    nextControls.dampingFactor = 0.08;
    nextControls.maxPolarAngle = Math.PI * 0.47;
    nextControls.minDistance = 85;
    nextControls.maxDistance = 2200;
    nextControls.screenSpacePanning = false;
    nextControls.touches = {
      ONE: THREE.TOUCH.PAN,
      TWO: THREE.TOUCH.DOLLY_ROTATE,
    };
    nextControls.update();
    controls = nextControls;

    const nextHemi = new THREE.HemisphereLight("#9dc0ea", "#8a7860", 1.05);
    nextScene.add(nextHemi);
    hemiLight = nextHemi;

    const nextSun = new THREE.DirectionalLight("#fff1d9", 2.35);
    nextSun.position.set(-420, 720, 520);
    nextSun.castShadow = true;
    nextSun.shadow.mapSize.set(1024, 1024);
    nextSun.shadow.camera.left = -950;
    nextSun.shadow.camera.right = 950;
    nextSun.shadow.camera.top = 950;
    nextSun.shadow.camera.bottom = -950;
    nextSun.shadow.camera.near = 100;
    nextSun.shadow.camera.far = 2200;
    nextSun.shadow.bias = -0.0008;
    nextScene.add(nextSun);
    sunLight = nextSun;

    applyMood("day");

    // Subtle glowing GPS marker sphere hidden until Locate Me runs
    const gpsGeom = new THREE.SphereGeometry(14, 16, 12);
    const gpsMat = new THREE.MeshBasicMaterial({ color: "#0ea5e9" });
    gpsMesh = new THREE.Mesh(gpsGeom, gpsMat);
    gpsMesh.visible = false;
    nextScene.add(gpsMesh);

    liveGroup = new THREE.Group();
    liveGroup.name = "live-and-sos-beacons";
    nextScene.add(liveGroup);

    // Mood-aware double-ring ground halo (dark + white + vermilion in Day; neon cyan in Evening/Night)
    selRingOuterDark = new THREE.Mesh(
      new THREE.RingGeometry(0.92, 1.07, 44),
      new THREE.MeshBasicMaterial({ color: "#14181f", side: THREE.DoubleSide, transparent: true, opacity: 0.94 })
    );
    selRingOuterDark.rotation.x = -Math.PI / 2;
    selRingOuterDark.visible = false;
    nextScene.add(selRingOuterDark);

    const ringMat = new THREE.MeshBasicMaterial({
      color: "#ffffff",
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.96,
    });
    selRingInner = new THREE.Mesh(new THREE.RingGeometry(0.92, 1.05, 44), ringMat);
    selRingInner.rotation.x = -Math.PI / 2;
    selRingInner.visible = false;
    nextScene.add(selRingInner);

    const pulseMat = new THREE.MeshBasicMaterial({
      color: "#ff4d2e",
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
    });
    selRingPulse = new THREE.Mesh(new THREE.RingGeometry(0.93, 1.07, 44), pulseMat);
    selRingPulse.rotation.x = -Math.PI / 2;
    selRingPulse.visible = false;
    nextScene.add(selRingPulse);

    const byMeshName = new Map<string, CampusBuildingData>();
    const byOsmId = new Map<string, CampusBuildingData>();
    for (const b of CAMPUS_DATA.buildings) {
      byMeshName.set(b.mesh_name, b);
      byOsmId.set(b.osm_id, b);
      buildingByPickId.set(b.pick_id, b);
    }

    const loader = new GLTFLoader();
    const draco = new DRACOLoader();
    draco.setDecoderPath("/draco/");
    loader.setDRACOLoader(draco);
    dracoLoader = draco;

    const gltf = await loader.loadAsync("/assets/nita_campus.glb");
    if (disposed) {
      draco.dispose();
      return;
    }

    campusRoot = gltf.scene;
    campusRoot.updateMatrixWorld(true);
    const bbox = new THREE.Box3();
    const center = new THREE.Vector3();

    campusRoot.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.castShadow = true;
      obj.receiveShadow = true;

      if (obj.name.startsWith("BLDG_")) {
        bbox.setFromObject(obj);
        bbox.getCenter(center);
        const matched = matchBuildingForMesh(obj.name, center, byMeshName, byOsmId, CAMPUS_DATA.buildings);
        if (!matched) return;

        // Clone material so per-building dimming & amber highlight don't leak across buildings
        const origMat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
        const cloned =
          origMat instanceof THREE.MeshStandardMaterial
            ? origMat.clone()
            : new THREE.MeshStandardMaterial({ color: "#e8e0d2", roughness: 0.72 });
        obj.material = cloned;

        const ov = overrides[matched.mesh_name];
        const cat = ov?.category ?? matched.category;
        const isNamed = matched.is_named || Boolean(ov?.display_name);

        obj.userData.pickId = matched.pick_id;
        pickableMeshes.push(obj);

        const rec: BuildingMeshRecord = {
          mesh: obj,
          material: cloned,
          baseColor: cloned.color.clone(),
          baseEmissive: cloned.emissive.clone(),
          baseEmissiveIntensity: cloned.emissiveIntensity,
          building: matched,
          category: cat,
          isNamed,
        };
        records.push(rec);
        const list = meshesByPickId.get(matched.pick_id);
        if (list) list.push(rec);
        else meshesByPickId.set(matched.pick_id, [rec]);
      }
    });

    nextScene.add(campusRoot);

    // Inject satellite-traced RNT Hostel radial wings missing from the Phase 1 GLB so both
    // WebGPU and WebGL2 modes show the exact RNT star-hub complex with full raycast picking!
    const existingPickIds = new Set(records.map((r) => r.building.pick_id));
    for (const b of CAMPUS_DATA.buildings) {
      if (!b.osm_id.startsWith("ext_rnt_") || existingPickIds.has(b.pick_id)) continue;
      if (b.outer_xz.length < 3) continue;
      const shape = new THREE.Shape();
      b.outer_xz.forEach(([mx, mz], i) => {
        if (i === 0) shape.moveTo(mx, -mz);
        else shape.lineTo(mx, -mz);
      });
      shape.closePath();
      const geom = new THREE.ExtrudeGeometry(shape, { depth: b.height_m, bevelEnabled: false });
      geom.rotateX(-Math.PI / 2);
      const wallCol = b.wall_hex || "#c8ccd0";
      const mat = new THREE.MeshStandardMaterial({ color: wallCol, roughness: 0.72, metalness: 0.08 });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.name = b.mesh_name;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.pickId = b.pick_id;
      nextScene.add(mesh);
      pickableMeshes.push(mesh);

      const ov = overrides[b.mesh_name];
      const rec: BuildingMeshRecord = {
        mesh,
        material: mat,
        baseColor: mat.color.clone(),
        baseEmissive: mat.emissive.clone(),
        baseEmissiveIntensity: mat.emissiveIntensity,
        building: b,
        category: ov?.category ?? b.category,
        isNamed: true,
      };
      records.push(rec);
      meshesByPickId.set(b.pick_id, [rec]);
    }

    updateMaterialStates();

    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerleave", onPointerLeave);
    canvas.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("resize", onResize);

    callbacks.onReady?.({
      buildings: records.length,
      trees: 0,
      roofParts: 0,
      roads: CAMPUS_DATA.roads.length,
    });

    const project = (wx: number, wy: number, wz: number, cssW: number, cssH: number) => {
      tempVec.set(wx, wy, wz).project(nextCamera);
      const visible = tempVec.z >= -1 && tempVec.z <= 1 && Math.abs(tempVec.x) <= 1.08 && Math.abs(tempVec.y) <= 1.08;
      return {
        x: (tempVec.x * 0.5 + 0.5) * cssW,
        y: (0.5 - tempVec.y * 0.5) * cssH,
        visible,
      };
    };

    const tick = () => {
      if (disposed) return;
      rafId = requestAnimationFrame(tick);

      if (idleOrbit && !flyGoalTarget && !pointerDownPos) {
        nextControls.autoRotate = true;
        nextControls.autoRotateSpeed = 0.65;
      } else {
        nextControls.autoRotate = false;
      }

      if (flyGoalTarget && flyGoalPos) {
        nextControls.target.lerp(flyGoalTarget, 0.14);
        nextCamera.position.lerp(flyGoalPos, 0.14);
        if (
          nextControls.target.distanceTo(flyGoalTarget) < 1.5 &&
          nextCamera.position.distanceTo(flyGoalPos) < 2.5
        ) {
          flyGoalTarget = null;
          flyGoalPos = null;
        }
      }

      nextControls.update();
      nextRenderer.render(nextScene, nextCamera);

      const cssW = Math.max(1, canvas.clientWidth);
      const cssH = Math.max(1, canvas.clientHeight);
      const camDistWorld = nextCamera.position.distanceTo(nextControls.target) * WORLD_SCALE;
      const pins: ProjectedPin[] = poiPositions.map((p) => ({
        id: p.id,
        ...project(p.x, 28 * heightScale, p.z, cssW, cssH),
      }));
      const gpsPin = gpsXZ ? project(gpsXZ[0], 18, gpsXZ[1], cssW, cssH) : null;
      callbacks.onProjectPins(pins, gpsPin, camDistWorld);
      if (callbacks.onProjectLive) {
        const out = liveMarkers.map((m) => ({
          id: m.id,
          ...project(m.gx, m.isSos ? 24 : 18, m.gz, cssW, cssH),
        }));
        if (selectedPickId > 0) {
          const selB = buildingByPickId.get(selectedPickId);
          if (selB) {
            out.push({
              id: "__selected_badge__",
              ...project(selB.center_xz[0], selB.height_m * heightScale + 14, selB.center_xz[1], cssW, cssH),
            });
          }
        }
        callbacks.onProjectLive(out);
      }
      if (sosPulseMeshes.length > 0) {
        const s = 1 + 0.45 * Math.sin(performance.now() * 0.008);
        for (const ring of sosPulseMeshes) {
          ring.scale.set(s, s, 1);
        }
      }
      if (selRingPulse && selRingPulse.visible && selectedPickId > 0) {
        const selB = buildingByPickId.get(selectedPickId);
        if (selB) {
          const baseR = Math.max(22, Math.min(82, Math.sqrt(selB.area_m2) * 0.78));
          const phase = (performance.now() * 0.00062) % 1;
          const r = baseR * (1.02 + phase * 0.95);
          selRingPulse.scale.set(r, r, 1);
          (selRingPulse.material as THREE.MeshBasicMaterial).opacity = (1 - phase) * 0.78;
        }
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
      selectedPickId = pickId;
      updateMaterialStates();
      if (pickId > 0 && fly) {
        const b = buildingByPickId.get(pickId);
        if (b) {
          const distM = Math.max(160, Math.min(480, 145 + Math.sqrt(b.area_m2) * 3.8));
          flyToGlbXZ(b.center_xz[0], b.center_xz[1], distM, 0.58);
        }
      }
    },
    flyToWorldXZ(wx, wz, distance = 28, pitch = 0.56, yaw) {
      const [gx, gz] = worldToGlbXZ(wx, wz);
      flyToGlbXZ(gx, gz, distance / WORLD_SCALE * 0.55, pitch, yaw);
    },
    flyToLandmark(_key, wx, wz, fallbackDistance = 26) {
      const [gx, gz] = worldToGlbXZ(wx, wz);
      flyToGlbXZ(gx, gz, Math.max(160, fallbackDistance * 12), 0.58);
    },
    resetView() {
      flyGoalTarget = homeTarget.clone();
      flyGoalPos = homeTarget.clone().add(homeOffset);
    },
    setMood(mood) {
      applyMood(mood);
    },
    setCategoryFilter(filter: FilterPillId) {
      activeCategoryMask = categoryMaskForFilter(filter);
      updateMaterialStates();
    },
    setTiltShift() {
      // No-op in WebGL2 fallback (keeps UI contract seamless)
    },
    setIdleOrbit(enabled) {
      idleOrbit = enabled;
    },
    setHeightScale(multiplier) {
      heightScale = multiplier;
      for (const rec of records) {
        rec.mesh.scale.y = multiplier;
      }
    },
    setNeighborhoodLift() {
      // No-op in WebGL2 fallback
    },
    setGpsLocation(coords) {
      if (!coords) {
        gpsXZ = null;
        if (gpsMesh) gpsMesh.visible = false;
        return;
      }
      const [wx, wz] = gpsToWorldXZ(coords.lat, coords.lon);
      const [gx, gz] = worldToGlbXZ(wx, wz);
      gpsXZ = [gx, gz];
      if (gpsMesh) {
        gpsMesh.position.set(gx, 14, gz);
        gpsMesh.visible = true;
      }
    },
    setLiveMarkers(markers: readonly LiveMarkerInput[]) {
      liveMarkers = markers.map((m) => {
        const [wx, wz] = gpsToWorldXZ(m.lat, m.lon);
        const [gx, gz] = worldToGlbXZ(wx, wz);
        return { id: m.id, gx, gz, isSos: m.isSos };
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
          // Real 3D red pulsing pillar beacon + sonar ring anchored on campus ground!
          const beam = new THREE.Mesh(
            new THREE.CylinderGeometry(3.2, 6, 78, 12),
            new THREE.MeshBasicMaterial({ color: "#ef4444", transparent: true, opacity: 0.72 })
          );
          beam.position.set(mk.gx, 42, mk.gz);
          liveGroup.add(beam);

          const ring = new THREE.Mesh(
            new THREE.RingGeometry(12, 22, 24),
            new THREE.MeshBasicMaterial({ color: "#ef4444", side: THREE.DoubleSide, transparent: true, opacity: 0.85 })
          );
          ring.rotation.x = -Math.PI / 2;
          ring.position.set(mk.gx, 3.5, mk.gz);
          liveGroup.add(ring);
          sosPulseMeshes.push(ring);
        } else {
          const orb = new THREE.Mesh(
            new THREE.SphereGeometry(10, 14, 12),
            new THREE.MeshBasicMaterial({ color: "#10b981" })
          );
          orb.position.set(mk.gx, 12, mk.gz);
          liveGroup.add(orb);
        }
      }
    },
    applyBuildingOverride(pickId, category, isNamed) {
      const list = meshesByPickId.get(pickId);
      if (list) {
        for (const rec of list) {
          rec.category = category;
          rec.isNamed = isNamed;
        }
        updateMaterialStates();
      }
    },
    dispose,
  };
}
