// vgpu/scene hierarchy for NIT Agartala's instanced modular rooftop details, HVAC units, crowns,
// and ~1,100 low-poly trees — keeping Modular City's exact SceneNode + InstanceCollection pattern.

import { group, instances, srgb, type InstanceCollection, type InstanceId, type SceneNode } from "vgpu/scene";

import {
  BOARD_HALF_X,
  BOARD_HALF_Z,
  CAMPUS_DATA,
  CATEGORY_INDEX,
  CATEGORY_META,
  CATEGORY_ORDER,
  SLAB_TOP_Y,
  WORLD_SCALE,
  buildingWorldHeight,
  metersToWorldXZ,
  type CampusBuildingData,
  type CategoryId,
} from "./types";
import { MATERIAL, pointInRingXZ, type BuiltCampusMesh } from "./geometry";
import type { OverrideMap } from "./dev_overrides";

export const ATTRIBUTES = {
  pickId: "uint32",
  tint: "float32x3",
  style: "uint32x4",
} as const;

export type CityInstances = InstanceCollection<typeof ATTRIBUTES>;
export type MeshKind = "box" | "roof" | "tree";
export const MESHES: readonly MeshKind[] = ["box", "roof", "tree"];

interface RooftopNodeRef {
  readonly node: SceneNode;
  readonly mesh: MeshKind;
  readonly handle: InstanceId;
  readonly baseY: number;
  readonly buildingHeight: number;
  readonly heightOffset: number;
  readonly isCrown: boolean;
  readonly pickId: number;
  readonly x: number;
  readonly z: number;
  readonly category: CategoryId;
  readonly isTrim: boolean;
}

export interface CityPartSnapshot {
  readonly node: SceneNode;
  readonly mesh: MeshKind;
  readonly handle: InstanceId;
  pickId: number;
  tint: [number, number, number];
  style: [number, number, number, number];
}

export interface CampusCity {
  readonly root: SceneNode;
  readonly collections: Readonly<Record<MeshKind, CityInstances>>;
  readonly neighborhoods: ReadonlyMap<CategoryId, SceneNode>;
  readonly buildingByPickId: ReadonlyMap<number, CampusBuildingData>;
  readonly buildingByMeshName: ReadonlyMap<string, CampusBuildingData>;
  readonly treeCount: number;
  readonly roofPartCount: number;
  readonly worldRevision: number;
  readonly generation: number;
  selectedBuilding: number;
  hoveredBuilding: number;
  activeCategoryMask: number;
  updateHeightScale(multiplier: number): void;
  updateBuildingCategory(pickId: number, category: CategoryId): void;
  getPartsSnapshot(): readonly CityPartSnapshot[];
  sync(): number;
}

function hashU32(value: number): number {
  let x = value >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

function seededRand(seedRef: { s: number }): number {
  seedRef.s = hashU32(seedRef.s + 0x9e3779b9);
  return seedRef.s / 0x100000000;
}

function pointToSegDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  if (l2 < 1e-12) return Math.hypot(px - ax, pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

function dominantEdgeAngle(outerXZ: readonly [number, number][]): number {
  let bestLen = 0;
  let bestAng = 0;
  for (let i = 0; i < outerXZ.length; i++) {
    const a = outerXZ[i]!;
    const b = outerXZ[(i + 1) % outerXZ.length]!;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const l = Math.hypot(dx, dz);
    if (l > bestLen) {
      bestLen = l;
      bestAng = Math.atan2(dz, dx);
    }
  }
  return bestAng;
}

export function createCampusCity(campusMesh: BuiltCampusMesh, overrides: OverrideMap): CampusCity {
  const FOLIAGE_COLORS = ["#5f8248", "#6f8f4e", "#4e733b", "#7f9a55"] as const;
  const TRUNK_COLOR = srgb("#6b4b33");
  const HVAC_COLOR = srgb("#8f8b82");
  const DARK_METAL = srgb("#646970");
  const treeProtos = FOLIAGE_COLORS.map((c) => srgb(c));

  const root = group({ label: "nita-campus" });
  const neighborhoods = new Map<CategoryId, SceneNode>();
  for (const cat of CATEGORY_ORDER) {
    const node = group({ label: `neighborhood:${cat}` });
    root.add(node);
    neighborhoods.set(cat, node);
  }
  const foliageGroup = group({ label: "foliage" });
  root.add(foliageGroup);

  const buildingByPickId = new Map<number, CampusBuildingData>();
  const buildingByMeshName = new Map<string, CampusBuildingData>();
  for (const b of CAMPUS_DATA.buildings) {
    buildingByPickId.set(b.pick_id, b);
    buildingByMeshName.set(b.mesh_name, b);
  }

  // Reserve generous capacity for modular rooftops + custom hero gates/domes + ~1,250 trees
  const collections: Record<MeshKind, CityInstances> = {
    box: instances({ capacity: 3600, attributes: ATTRIBUTES }),
    roof: instances({ capacity: 700, attributes: ATTRIBUTES }),
    tree: instances({ capacity: 2800, attributes: ATTRIBUTES }),
  };

  const rooftopRefs: RooftopNodeRef[] = [];
  const allParts: CityPartSnapshot[] = [];
  const partByHandle = new Map<string, CityPartSnapshot>();
  let roofPartCount = 0;

  function addInstancedPart(
    parent: SceneNode,
    mesh: MeshKind,
    pos: readonly [number, number, number],
    scale: readonly [number, number, number],
    rotY: number,
    pickId: number,
    tint: ArrayLike<number>,
    style: readonly [number, number, number, number]
  ): { node: SceneNode; handle: InstanceId } {
    const node = group({
      position: [pos[0], pos[1], pos[2]],
      scale: [scale[0], scale[1], scale[2]],
      quaternion: [0, Math.sin(rotY * 0.5), 0, Math.cos(rotY * 0.5)],
    });
    parent.add(node);
    const handle = collections[mesh].add({ pickId, tint, style });
    collections[mesh].bindWorld(handle, () => node.worldMatrix);
    const snap: CityPartSnapshot = {
      node,
      mesh,
      handle,
      pickId,
      tint: [tint[0] ?? 0, tint[1] ?? 0, tint[2] ?? 0],
      style: [style[0], style[1], style[2], style[3]],
    };
    allParts.push(snap);
    partByHandle.set(`${mesh}:${handle}`, snap);
    return { node, handle };
  }

  // 1. Modular rooftop crowns, HVAC mechanical boxes & hip accents on top of real OSM buildings
  const rng = { s: 0x13572468 };
  for (const b of CAMPUS_DATA.buildings) {
    const ov = overrides[b.mesh_name];
    const cat: CategoryId = ov?.category ?? b.category;
    const catIdx = CATEGORY_INDEX[cat];
    const parent = neighborhoods.get(cat)!;
    const outer = b.outer_xz.map(([mx, mz]) => metersToWorldXZ(mx, mz));
    if (outer.length < 3) continue;

    const [cx, cz] = metersToWorldXZ(b.center_xz[0], b.center_xz[1]);
    // Only place modular rooftop parts inside the footprint (prevents floating over Science Block courtyard!)
    const inners = b.inners_xz.map((r) => r.map(([mx, mz]) => metersToWorldXZ(mx, mz)));
    const centerInside =
      pointInRingXZ(cx, cz, outer) && !inners.some((hole) => pointInRingXZ(cx, cz, hole));
    if (!centerInside) continue;

    const h = buildingWorldHeight(b, 1);
    const baseY = b.on_campus === false || b.source === "gmaps_pin_footprint" ? 0.08 : SLAB_TOP_Y - 0.04;
    const roofY = baseY + h;
    const approxSide = Math.sqrt(Math.max(10, b.area_m2)) * WORLD_SCALE;
    const ang = dominantEdgeAngle(outer);
    const pal = CATEGORY_META[cat];
    const trimCol = srgb(b.trim_hex || pal.trimHex);
    const wallCol = srgb(b.wall_hex || pal.wallHex);

    // Pitched terracotta hip roof for audited hostels (Aryabhatta, Gargi!)
    if (b.roof_type === "pitched_terracotta" && b.area_m2 >= 200) {
      const rw = Math.min(2.6, approxSide * 0.92);
      const rd = Math.min(2.2, approxSide * 0.72);
      const rh = 0.42;
      const capRoof = addInstancedPart(
        parent,
        "roof",
        [cx, roofY + rh * 0.5, cz],
        [rw, rh, rd],
        ang,
        b.pick_id,
        trimCol,
        [MATERIAL.roof, 99, catIdx, b.pick_id]
      );
      rooftopRefs.push({
        node: capRoof.node,
        mesh: "roof",
        handle: capRoof.handle,
        baseY,
        buildingHeight: h,
        heightOffset: rh * 0.5,
        isCrown: false,
        pickId: b.pick_id,
        x: cx,
        z: cz,
        category: cat,
        isTrim: true,
      });
      roofPartCount++;
    } else if (b.roof_type === "bj_clover_caps") {
      // B. J. Square 4-wing clover building with red terracotta corner roof caps (step_121_shot_1.png!)
      for (const [dx, dz] of [[-0.55, -0.55], [0.55, -0.55], [0.55, 0.55], [-0.55, 0.55]]) {
        const cap = addInstancedPart(parent, "roof", [cx + dx, roofY + 0.16, cz + dz], [0.46, 0.30, 0.46], 0.25, b.pick_id, srgb("#b8493c"), [MATERIAL.roof, 99, catIdx, b.pick_id]);
        rooftopRefs.push({ node: cap.node, mesh: "roof", handle: cap.handle, baseY, buildingHeight: h, heightOffset: 0.16, isCrown: false, pickId: b.pick_id, x: cx + dx, z: cz + dz, category: cat, isTrim: true });
        roofPartCount++;
      }
    } else if (
      b.is_named &&
      b.area_m2 >= 650 &&
      b.roof_type !== "vaulted_dome" &&
      b.roof_type !== "arena_dome" &&
      b.roof_type !== "visvesvaraya_pitched_solar" &&
      b.roof_type !== "new_audi_fan_roof" &&
      b.roof_type !== "barrel_vaults_3" &&
      b.roof_type !== "solar_flat" &&
      b.roof_type !== "flat_gold_dome"
    ) {
      // Hero architectural crown / penthouse box + HVAC unit on major landmarks
      const cw = Math.min(1.15, approxSide * 0.34);
      const cd = Math.min(0.85, approxSide * 0.25);
      const ch = Math.min(0.42, h * 0.20 + 0.12);
      const crown = addInstancedPart(
        parent,
        "box",
        [cx, roofY + ch * 0.5, cz],
        [cw, ch, cd],
        ang,
        b.pick_id,
        wallCol,
        [MATERIAL.plain, 99, catIdx, b.pick_id]
      );
      rooftopRefs.push({
        node: crown.node,
        mesh: "box",
        handle: crown.handle,
        baseY,
        buildingHeight: h,
        heightOffset: ch * 0.5,
        isCrown: true,
        pickId: b.pick_id,
        x: cx,
        z: cz,
        category: cat,
        isTrim: false,
      });
      roofPartCount++;

      // Accent cap bar on crown
      const cap = addInstancedPart(
        parent,
        "box",
        [cx, roofY + ch + 0.035, cz],
        [cw * 1.06, 0.07, cd * 1.06],
        ang,
        b.pick_id,
        trimCol,
        [MATERIAL.plain, 99, catIdx, b.pick_id + 1000]
      );
      rooftopRefs.push({
        node: cap.node,
        mesh: "box",
        handle: cap.handle,
        baseY,
        buildingHeight: h,
        heightOffset: ch + 0.035,
        isCrown: false,
        pickId: b.pick_id,
        x: cx,
        z: cz,
        category: cat,
        isTrim: true,
      });
      roofPartCount++;

      // Secondary small mechanical unit beside crown
      const ox = Math.cos(ang) * (cw * 0.72);
      const oz = Math.sin(ang) * (cw * 0.72);
      if (pointInRingXZ(cx + ox, cz + oz, outer)) {
        const hvac = addInstancedPart(
          parent,
          "box",
          [cx + ox, roofY + 0.11, cz + oz],
          [0.24, 0.22, 0.22],
          ang,
          b.pick_id,
          HVAC_COLOR,
          [MATERIAL.plain, 99, catIdx, b.pick_id + 2000]
        );
        rooftopRefs.push({
          node: hvac.node,
          mesh: "box",
          handle: hvac.handle,
          baseY,
          buildingHeight: h,
          heightOffset: 0.11,
          isCrown: false,
          pickId: b.pick_id,
          x: cx + ox,
          z: cz + oz,
          category: cat,
          isTrim: false,
        });
        roofPartCount++;
      }
    } else if (b.area_m2 >= 260 && b.roof_type !== "solar_flat" && b.roof_type !== "visvesvaraya_pitched_solar" && b.roof_type !== "new_audi_fan_roof" && b.roof_type !== "barrel_vaults_3" && b.roof_type !== "arena_dome") {
      // Subtle HVAC / stairwell box on medium-to-large campus buildings
      const mw = Math.min(0.45, approxSide * 0.26);
      const md = Math.min(0.36, approxSide * 0.21);
      const mh = 0.16;
      const box = addInstancedPart(
        parent,
        "box",
        [cx, roofY + mh * 0.5, cz],
        [mw, mh, md],
        ang,
        b.pick_id,
        seededRand(rng) > 0.5 ? HVAC_COLOR : DARK_METAL,
        [MATERIAL.plain, 99, catIdx, b.pick_id]
      );
      rooftopRefs.push({
        node: box.node,
        mesh: "box",
        handle: box.handle,
        baseY,
        buildingHeight: h,
        heightOffset: mh * 0.5,
        isCrown: false,
        pickId: b.pick_id,
        x: cx,
        z: cz,
        category: cat,
        isTrim: false,
      });
      roofPartCount++;
    } else if (b.area_m2 >= 45 && b.area_m2 < 260 && b.roof_type === "flat" && seededRand(rng) > 0.55) {
      // Modular City terracotta hip roof accent on small residential cottages / kiosks
      const rw = Math.min(0.75, approxSide * 0.92);
      const rd = Math.min(0.75, approxSide * 0.92);
      const rh = 0.22;
      const pyr = addInstancedPart(
        parent,
        "roof",
        [cx, roofY + rh * 0.5, cz],
        [rw, rh, rd],
        ang,
        b.pick_id,
        cat === "other" ? srgb("#b5532f") : trimCol,
        [MATERIAL.roof, 99, catIdx, b.pick_id]
      );
      rooftopRefs.push({
        node: pyr.node,
        mesh: "roof",
        handle: pyr.handle,
        baseY,
        buildingHeight: h,
        heightOffset: rh * 0.5,
        isCrown: false,
        pickId: b.pick_id,
        x: cx,
        z: cz,
        category: cat,
        isTrim: true,
      });
      roofPartCount++;
    }
  }

  // 1b. Custom Hero Landmark Structures (all 3 Gates, Admin portico, Knowledge Centre dome, Sports Complex dome)
  const heroGroup = group({ label: "hero-structures" });
  root.add(heroGroup);
  const creamCol = srgb("#ece7dc");
  const terraCol = srgb("#b54e3c");
  const brickRed = srgb("#9c4436");
  const darkSteel = srgb("#2b2e30");
  const masonryBrown = srgb("#8f473a");

  for (const hs of CAMPUS_DATA.hero_structures || []) {
    const [hx, hz] = metersToWorldXZ(hs.pos_xz[0], hs.pos_xz[1]);
    const rotY = (hs.angle_deg * Math.PI) / 180;
    const ca = Math.cos(rotY);
    const sa = Math.sin(rotY);
    const rel = (lx: number, ly: number, lz: number): [number, number, number] => [
      hx + lx * ca - lz * sa,
      ly,
      hz + lx * sa + lz * ca,
    ];

    if (hs.kind === "gate_1") {
      // Main Gate: cream twin pillars + terracotta canopy + 3 small domes (from Google Maps photo!)
      const gY = SLAB_TOP_Y;
      addInstancedPart(heroGroup, "box", rel(-0.62, gY + 0.42, 0), [0.24, 0.84, 0.24], rotY, 0, creamCol, [MATERIAL.plain, 0, 9, 501]);
      addInstancedPart(heroGroup, "box", rel(0.62, gY + 0.42, 0), [0.24, 0.84, 0.24], rotY, 0, creamCol, [MATERIAL.plain, 0, 9, 502]);
      addInstancedPart(heroGroup, "box", rel(0, gY + 0.90, 0), [1.62, 0.16, 0.42], rotY, 0, terraCol, [MATERIAL.plain, 0, 9, 503]);
      for (const dx of [-0.46, 0, 0.46]) {
        addInstancedPart(heroGroup, "tree", rel(dx, gY + 1.06, 0), [0.28, 0.24, 0.28], rotY, 0, creamCol, [MATERIAL.plain, 0, 9, 504]);
      }
      roofPartCount += 6;
    } else if (hs.kind === "gate_2") {
      // Gate 2: dark steel gate + brick-red central guard pillar + flanking concrete posts
      const gY = 0.08;
      addInstancedPart(heroGroup, "box", rel(0, gY + 0.42, 0), [0.22, 0.84, 0.22], rotY, 0, brickRed, [MATERIAL.plain, 0, 9, 511]);
      addInstancedPart(heroGroup, "box", rel(-0.56, gY + 0.34, 0), [0.16, 0.68, 0.16], rotY, 0, srgb("#a6a59f"), [MATERIAL.plain, 0, 9, 512]);
      addInstancedPart(heroGroup, "box", rel(0.56, gY + 0.34, 0), [0.16, 0.68, 0.16], rotY, 0, srgb("#a6a59f"), [MATERIAL.plain, 0, 9, 513]);
      addInstancedPart(heroGroup, "box", rel(0, gY + 0.52, 0), [1.14, 0.08, 0.06], rotY, 0, darkSteel, [MATERIAL.plain, 0, 9, 514]);
      roofPartCount += 4;
    } else if (hs.kind === "gate_3") {
      // Gate 3: reddish-brown masonry piers + dark metal crossbar
      const gY = SLAB_TOP_Y;
      addInstancedPart(heroGroup, "box", rel(-0.48, gY + 0.38, 0), [0.22, 0.76, 0.22], rotY, 0, masonryBrown, [MATERIAL.plain, 0, 9, 521]);
      addInstancedPart(heroGroup, "box", rel(0.48, gY + 0.38, 0), [0.22, 0.76, 0.22], rotY, 0, masonryBrown, [MATERIAL.plain, 0, 9, 522]);
      addInstancedPart(heroGroup, "box", rel(0, gY + 0.60, 0), [0.98, 0.09, 0.07], rotY, 0, darkSteel, [MATERIAL.plain, 0, 9, 523]);
      roofPartCount += 3;
    } else if (hs.kind === "admin_portico") {
      // Admin Building projecting white portico canopy + circular terracotta oculus accent
      const aB = CAMPUS_DATA.buildings.find((b) => b.osm_id === "w1544302856");
      const baseH = aB ? buildingWorldHeight(aB, 1) : 1.9;
      const pRef = addInstancedPart(heroGroup, "box", rel(0, SLAB_TOP_Y + 0.45, 0), [0.85, 0.9, 0.52], rotY, aB?.pick_id ?? 0, srgb("#f2efe9"), [MATERIAL.plain, 99, CATEGORY_INDEX.admin, 531]);
      const pCap = addInstancedPart(heroGroup, "box", rel(0, SLAB_TOP_Y + 0.96, 0), [0.96, 0.14, 0.60], rotY, aB?.pick_id ?? 0, srgb("#b85236"), [MATERIAL.plain, 99, CATEGORY_INDEX.admin, 532]);
      if (aB) {
        rooftopRefs.push({ node: pRef.node, mesh: "box", handle: pRef.handle, baseY: SLAB_TOP_Y, buildingHeight: baseH * 0.25, heightOffset: 0.2, isCrown: false, pickId: aB.pick_id, x: hx, z: hz, category: "admin", isTrim: false });
        rooftopRefs.push({ node: pCap.node, mesh: "box", handle: pCap.handle, baseY: SLAB_TOP_Y, buildingHeight: baseH * 0.48, heightOffset: 0.14, isCrown: false, pickId: aB.pick_id, x: hx, z: hz, category: "admin", isTrim: true });
      }
      roofPartCount += 2;
    } else if (hs.kind === "knowledge_park") {
      // Golden Swami Vivekananda statue on stepped pedestal + black bollards + corner banyan tree + park lamps!
      const statueGold = srgb("#d4a644");
      const graniteDark = srgb("#3e4147");
      const stoneLight = srgb("#dcd6ca");
      const lampWarm = srgb("#f5d482");
      const baseP = SLAB_TOP_Y + 0.084;
      addInstancedPart(heroGroup, "box", [hx, baseP + 0.11, hz], [0.22, 0.22, 0.22], rotY, 0, graniteDark, [MATERIAL.plain, 0, 9, 601]);
      addInstancedPart(heroGroup, "box", [hx, baseP + 0.28, hz], [0.14, 0.16, 0.14], rotY, 0, stoneLight, [MATERIAL.plain, 0, 9, 602]);
      addInstancedPart(heroGroup, "tree", [hx, baseP + 0.45, hz], [0.11, 0.22, 0.11], rotY, 0, statueGold, [MATERIAL.plain, 0, 9, 603]);
      // Ring of 8 dark cubic bollards around the central fountain plaza
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2 + 0.39;
        addInstancedPart(heroGroup, "box", [hx + Math.cos(a) * 0.46, SLAB_TOP_Y + 0.10, hz + Math.sin(a) * 0.46], [0.05, 0.10, 0.05], 0, 0, graniteDark, [MATERIAL.plain, 0, 9, 610 + k]);
      }
      // 4 subtle park lamp posts at quadrant inner corners + sculpted hedges
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const lx = sx * 0.22, lz = sz * 0.26;
          const lp = rel(lx, SLAB_TOP_Y + 0.21, lz);
          addInstancedPart(heroGroup, "box", [lp[0], SLAB_TOP_Y + 0.16, lp[2]], [0.03, 0.24, 0.03], 0, 0, graniteDark, [MATERIAL.plain, 0, 9, 620]);
          addInstancedPart(heroGroup, "tree", [lp[0], SLAB_TOP_Y + 0.30, lp[2]], [0.08, 0.08, 0.08], 0, 0, lampWarm, [MATERIAL.plain, 0, 9, 621]);
        }
      }
      // Iconic NW corner banyan tree framing the KNOWLEDGE PARK sign (step_43_shot_1.png!)
      const banyanPos = rel(-0.62, 0, -0.78);
      addInstancedPart(heroGroup, "box", [banyanPos[0], SLAB_TOP_Y + 0.24, banyanPos[2]], [0.11, 0.42, 0.11], 0, 0, TRUNK_COLOR, [MATERIAL.trunk, 0, 9, 630]);
      addInstancedPart(heroGroup, "tree", [banyanPos[0], SLAB_TOP_Y + 0.62, banyanPos[2]], [0.82, 0.60, 0.82], 0.4, 0, srgb("#4e733b"), [MATERIAL.foliage, 0, 9, 631]);
      roofPartCount += 21;
    } else if (hs.kind === "visvesvaraya_plaza") {
      // Deep cantilevered charcoal entrance canopy + Sir M. Visvesvaraya statue pedestal on plaza!
      const vB = CAMPUS_DATA.buildings.find((b) => b.osm_id === "w361838514");
      const canPos = rel(-0.26, SLAB_TOP_Y + 0.46, -0.34);
      addInstancedPart(heroGroup, "box", canPos, [0.76, 0.09, 0.36], rotY, vB?.pick_id ?? 0, srgb("#2f3438"), [MATERIAL.plain, 99, CATEGORY_INDEX.academics, 641]);
      addInstancedPart(heroGroup, "box", [hx - 0.16, SLAB_TOP_Y + 0.18, hz + 0.28], [0.18, 0.26, 0.18], rotY, 0, srgb("#484c52"), [MATERIAL.plain, 0, 9, 642]);
      addInstancedPart(heroGroup, "tree", [hx - 0.16, SLAB_TOP_Y + 0.37, hz + 0.28], [0.09, 0.16, 0.09], rotY, 0, srgb("#d1c9b8"), [MATERIAL.plain, 0, 9, 643]);
      roofPartCount += 3;
    } else if (hs.kind === "library_dome") {
      // Golden Jubilee Knowledge Centre: cream colonnaded drum + iconic METALLIC GOLD central dome (step_119_shot_1.png!)
      const lB = CAMPUS_DATA.buildings.find((b) => b.osm_id === "w1544302854");
      const lH = lB ? buildingWorldHeight(lB, 1) : 1.7;
      const lY = SLAB_TOP_Y - 0.04 + lH;
      const goldDome = srgb("#cfa346");
      const drum = addInstancedPart(heroGroup, "box", [hx, lY + 0.16, hz], [0.88, 0.32, 0.88], 0, lB?.pick_id ?? 0, srgb("#f0ebe0"), [MATERIAL.plain, 99, CATEGORY_INDEX.academics, 541]);
      const dome = addInstancedPart(heroGroup, "tree", [hx, lY + 0.42, hz], [0.96, 0.62, 0.96], 0, lB?.pick_id ?? 0, goldDome, [MATERIAL.plain, 99, CATEGORY_INDEX.academics, 542]);
      // 4 square corner tower caps matching step_119_shot_1.png!
      for (const [dx, dz] of [[-0.68, -0.68], [0.68, -0.68], [0.68, 0.68], [-0.68, 0.68]]) {
        const tw = addInstancedPart(heroGroup, "box", [hx + dx, lY + 0.10, hz + dz], [0.38, 0.20, 0.38], 0, lB?.pick_id ?? 0, srgb("#d8c4a3"), [MATERIAL.plain, 99, CATEGORY_INDEX.academics, 543]);
        if (lB) rooftopRefs.push({ node: tw.node, mesh: "box", handle: tw.handle, baseY: SLAB_TOP_Y - 0.04, buildingHeight: lH, heightOffset: 0.10, isCrown: false, pickId: lB.pick_id, x: hx + dx, z: hz + dz, category: "academics", isTrim: false });
      }
      if (lB) {
        rooftopRefs.push({ node: drum.node, mesh: "box", handle: drum.handle, baseY: SLAB_TOP_Y - 0.04, buildingHeight: lH, heightOffset: 0.16, isCrown: false, pickId: lB.pick_id, x: hx, z: hz, category: "academics", isTrim: false });
        rooftopRefs.push({ node: dome.node, mesh: "tree", handle: dome.handle, baseY: SLAB_TOP_Y - 0.04, buildingHeight: lH, heightOffset: 0.42, isCrown: false, pickId: lB.pick_id, x: hx, z: hz, category: "academics", isTrim: false });
      }
      roofPartCount += 6;
    } else if (hs.kind === "sports_dome") {
      // ABV Sports Complex true EAST circular terracotta arena dome (darkened from pale grey so it pops sharply!)
      const sB = CAMPUS_DATA.buildings.find((b) => b.osm_id === "ext_sports_dome_arena");
      const sH = sB ? buildingWorldHeight(sB, 1) : 1.6;
      const sY = SLAB_TOP_Y - 0.04 + sH;
      const fascia = addInstancedPart(heroGroup, "box", [hx, sY + 0.08, hz], [1.96, 0.16, 1.96], rotY, sB?.pick_id ?? 0, srgb("#8e392a"), [MATERIAL.plain, 99, CATEGORY_INDEX.sports, 551]);
      const dome = addInstancedPart(heroGroup, "tree", [hx, sY + 0.36, hz], [2.16, 0.92, 2.16], rotY, sB?.pick_id ?? 0, srgb("#b3543b"), [MATERIAL.roof, 99, CATEGORY_INDEX.sports, 552]);
      if (sB) {
        rooftopRefs.push({ node: fascia.node, mesh: "box", handle: fascia.handle, baseY: SLAB_TOP_Y - 0.04, buildingHeight: sH, heightOffset: 0.08, isCrown: false, pickId: sB.pick_id, x: hx, z: hz, category: "sports", isTrim: true });
        rooftopRefs.push({ node: dome.node, mesh: "tree", handle: dome.handle, baseY: SLAB_TOP_Y - 0.04, buildingHeight: sH, heightOffset: 0.36, isCrown: false, pickId: sB.pick_id, x: hx, z: hz, category: "sports", isTrim: false });
      }
      roofPartCount += 2;
    } else if (hs.kind === "tsr_water_tower") {
      // Elevated circular concrete water tank in TSR Camp (step_90_shot_1.png!)
      const wtCol = srgb("#d8d3c8");
      const wtTrim = srgb("#8c9296");
      addInstancedPart(heroGroup, "box", [hx, 0.65, hz], [0.22, 1.25, 0.22], 0, 0, wtTrim, [MATERIAL.plain, 0, 9, 650]);
      addInstancedPart(heroGroup, "tree", [hx, 1.38, hz], [0.62, 0.42, 0.62], 0, 0, wtCol, [MATERIAL.plain, 0, 9, 651]);
      roofPartCount += 2;
    }
  }

  // 2. Scatter ~1,220 lush low-poly instanced trees across expanded campus + TSR/outer border
  const targetTrees = 1220;
  const placed: [number, number][] = [];
  const pCell = 1.0;
  const pGrid = new Map<string, number[]>();
  const keyOf = (x: number, z: number) => `${Math.floor(x / pCell)},${Math.floor(z / pCell)}`;

  const bGridCell = 4.0;
  const bGrid = new Map<string, number[]>();
  const bPad = 0.35;
  campusMesh.buildingFootprints.forEach((fp, idx) => {
    for (let gx = Math.floor((fp.minX - bPad) / bGridCell); gx <= Math.floor((fp.maxX + bPad) / bGridCell); gx++) {
      for (let gz = Math.floor((fp.minZ - bPad) / bGridCell); gz <= Math.floor((fp.maxZ + bPad) / bGridCell); gz++) {
        const k = `${gx},${gz}`;
        let list = bGrid.get(k);
        if (!list) bGrid.set(k, (list = []));
        list.push(idx);
      }
    }
  });

  const sGrid = new Map<string, number[]>();
  campusMesh.roadSegments.forEach((seg, idx) => {
    const pad = seg.halfWidth + 0.24;
    for (let gx = Math.floor((Math.min(seg.ax, seg.bx) - pad) / bGridCell); gx <= Math.floor((Math.max(seg.ax, seg.bx) + pad) / bGridCell); gx++) {
      for (let gz = Math.floor((Math.min(seg.az, seg.bz) - pad) / bGridCell); gz <= Math.floor((Math.max(seg.az, seg.bz) + pad) / bGridCell); gz++) {
        const k = `${gx},${gz}`;
        let list = sGrid.get(k);
        if (!list) sGrid.set(k, (list = []));
        list.push(idx);
      }
    }
  });

  const inCampus = (x: number, z: number) => campusMesh.campusLawns.some((r) => pointInRingXZ(x, z, r));
  const isClear = (x: number, z: number, spacing: number): boolean => {
    if (Math.abs(x) > BOARD_HALF_X - 0.8 || Math.abs(z) > BOARD_HALF_Z - 0.8) return false;
    const cx = Math.floor(x / pCell);
    const cz = Math.floor(z / pCell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const i of pGrid.get(`${cx + dx},${cz + dz}`) ?? []) {
          if (Math.hypot(x - placed[i]![0], z - placed[i]![1]) < spacing) return false;
        }
      }
    }
    const bk = `${Math.floor(x / bGridCell)},${Math.floor(z / bGridCell)}`;
    for (const i of bGrid.get(bk) ?? []) {
      const fp = campusMesh.buildingFootprints[i]!;
      if (x >= fp.minX - bPad && x <= fp.maxX + bPad && z >= fp.minZ - bPad && z <= fp.maxZ + bPad) return false;
    }
    for (const i of sGrid.get(bk) ?? []) {
      const seg = campusMesh.roadSegments[i]!;
      if (pointToSegDist(x, z, seg.ax, seg.az, seg.bx, seg.bz) < seg.halfWidth + 0.22) return false;
    }
    // Keep Stadium pitch, Knowledge Park, Circular Radial Garden, Visvesvaraya Plaza, TSR Parade Ground, KV Playground & Gate 2 Market clear of random trees
    for (const hs of CAMPUS_DATA.hero_structures || []) {
      const [hx, hz] = metersToWorldXZ(hs.pos_xz[0], hs.pos_xz[1]);
      if (hs.kind === "stadium_pitch" && Math.hypot(x - hx, z - hz) < 2.8) return false;
      if (hs.kind === "knowledge_park" && Math.hypot(x - hx, z - hz) < 1.85) return false;
      if (hs.kind === "rnt_courtyard" && Math.hypot(x - hx, z - hz) < 2.55) return false;
      if (hs.kind === "radial_garden" && Math.hypot(x - hx, z - hz) < 1.48) return false;
      if (hs.kind === "visvesvaraya_plaza" && Math.hypot(x - hx, z - hz) < 1.05) return false;
      if (hs.kind === "tsr_parade_ground" && Math.abs(x - hx) < 1.55 && Math.abs(z - hz) < 1.85) return false;
    }
    for (const zo of CAMPUS_DATA.zone_overlays || []) {
      if (zo.kind === "market" || zo.kind === "kv_playground") {
        const ring = zo.outer_xz.map(([mx, mz]) => metersToWorldXZ(mx, mz));
        if (pointInRingXZ(x, z, ring)) return false;
      }
    }
    return true;
  };
  const pushTree = (x: number, z: number) => {
    const id = placed.length;
    placed.push([x, z]);
    const k = keyOf(x, z);
    let list = pGrid.get(k);
    if (!list) pGrid.set(k, (list = []));
    list.push(id);
  };

  // Avenue trees flanking wider roads inside campus
  for (const seg of campusMesh.roadSegments) {
    if (placed.length >= Math.floor(targetTrees * 0.28)) break;
    if (seg.halfWidth < 0.11) continue;
    const dx = seg.bx - seg.ax;
    const dz = seg.bz - seg.az;
    const len = Math.hypot(dx, dz);
    if (len < 1.1) continue;
    const ux = dx / len;
    const uz = dz / len;
    const nx = -uz;
    const nz = ux;
    const offset = seg.halfWidth + 0.34;
    for (let d = 0.5; d < len - 0.4; d += 0.95 + seededRand(rng) * 0.5) {
      if (placed.length >= Math.floor(targetTrees * 0.28)) break;
      const side = seededRand(rng) > 0.5 ? 1 : -1;
      const tx = seg.ax + ux * d + nx * offset * side;
      const tz = seg.az + uz * d + nz * offset * side;
      if (inCampus(tx, tz) && isClear(tx, tz, 0.72)) pushTree(tx, tz);
    }
  }

  // Lush groves inside the campus boundary
  let attempts = 0;
  while (placed.length < Math.floor(targetTrees * 0.88) && attempts < 18000) {
    attempts++;
    const x = (seededRand(rng) * 2 - 1) * (BOARD_HALF_X - 1.2);
    const z = (seededRand(rng) * 2 - 1) * (BOARD_HALF_Z - 1.2);
    if (!inCampus(x, z)) continue;
    if (isClear(x, z, 0.68)) {
      pushTree(x, z);
      const companions = 1 + Math.floor(seededRand(rng) * 2);
      for (let c = 0; c < companions && placed.length < Math.floor(targetTrees * 0.88); c++) {
        const ang = seededRand(rng) * Math.PI * 2;
        const dist = 0.52 + seededRand(rng) * 0.58;
        const nx = x + Math.cos(ang) * dist;
        const nz = z + Math.sin(ang) * dist;
        if (inCampus(nx, nz) && isClear(nx, nz, 0.52)) pushTree(nx, nz);
      }
    }
  }

  // Light framing trees in outer meadow
  attempts = 0;
  while (placed.length < targetTrees && attempts < 6000) {
    attempts++;
    const x = (seededRand(rng) * 2 - 1) * (BOARD_HALF_X - 1.0);
    const z = (seededRand(rng) * 2 - 1) * (BOARD_HALF_Z - 1.0);
    if (inCampus(x, z)) continue;
    if (isClear(x, z, 1.35)) pushTree(x, z);
  }

  // Emit trunk + canopy instances (category = 9 means exempt from building category dimming!)
  for (let i = 0; i < placed.length; i++) {
    const [tx, tz] = placed[i]!;
    const groundY = inCampus(tx, tz) ? SLAB_TOP_Y : 0.0;
    const radius = 0.30 + seededRand(rng) * 0.24;
    const trunkH = 0.26 + seededRand(rng) * 0.24;
    const leafCol = treeProtos[i % treeProtos.length]!;
    addInstancedPart(foliageGroup, "box", [tx, groundY + trunkH * 0.5, tz], [0.08, trunkH, 0.08], 0, 0, TRUNK_COLOR, [MATERIAL.trunk, 0, 9, i + 1]);
    addInstancedPart(foliageGroup, "tree", [tx, groundY + trunkH + radius * 0.86, tz], [radius * 2, radius * 2.2, radius * 2], seededRand(rng) * Math.PI, 0, leafCol, [MATERIAL.foliage, 0, 9, i + 1]);
  }

  let worldRevision = 1;
  let dirty = true;
  let heightScale = 1.0;

  const city: CampusCity = {
    root,
    collections,
    neighborhoods,
    buildingByPickId,
    buildingByMeshName,
    treeCount: placed.length,
    roofPartCount,
    get worldRevision() {
      return worldRevision;
    },
    generation: 1,
    selectedBuilding: 0,
    hoveredBuilding: 0,
    activeCategoryMask: 0xffffffff >>> 0,
    updateHeightScale(multiplier) {
      if (Math.abs(multiplier - heightScale) < 1e-4) return;
      heightScale = multiplier;
      for (const ref of rooftopRefs) {
        const y = ref.baseY + ref.buildingHeight * multiplier + ref.heightOffset;
        ref.node.set({ position: [ref.x, y, ref.z] });
      }
      dirty = true;
    },
    updateBuildingCategory(pickId, category) {
      const catIdx = CATEGORY_INDEX[category];
      const pal = CATEGORY_META[category];
      const trimCol = srgb(pal.trimHex);
      const wallCol = srgb(pal.wallHex);
      for (const ref of rooftopRefs) {
        if (ref.pickId !== pickId) continue;
        const nextStyle: [number, number, number, number] = [
          ref.mesh === "roof" ? MATERIAL.roof : MATERIAL.plain,
          99,
          catIdx,
          pickId,
        ];
        const nextTint = ref.isTrim ? trimCol : ref.isCrown ? wallCol : undefined;
        collections[ref.mesh].set(ref.handle, {
          style: nextStyle,
          ...(nextTint ? { tint: nextTint } : {}),
        });
        const snap = partByHandle.get(`${ref.mesh}:${ref.handle}`);
        if (snap) {
          snap.style = nextStyle;
          if (nextTint) snap.tint = [nextTint[0] ?? 0, nextTint[1] ?? 0, nextTint[2] ?? 0];
        }
      }
      dirty = true;
    },
    getPartsSnapshot() {
      return allParts;
    },
    sync() {
      if (!dirty) return 0;
      dirty = false;
      let copied = 0;
      for (const m of MESHES) copied += collections[m].syncWorlds();
      worldRevision++;
      return copied;
    },
  };

  return city;
}
