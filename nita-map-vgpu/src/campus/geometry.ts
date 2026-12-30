import earcut from "earcut";
import { srgb } from "vgpu/scene";

import {
  BOARD_HALF_X,
  BOARD_HALF_Z,
  CAMPUS_DATA,
  CATEGORY_INDEX,
  CATEGORY_META,
  SLAB_BOTTOM_Y,
  SLAB_TOP_Y,
  WORLD_SCALE,
  buildingWorldHeight,
  HEIGHT_SCALE,
  metersToWorldXZ,
  type CampusBuildingData,
  type CategoryId,
  type RoofPartData,
} from "./types";
import type { OverrideMap } from "./dev_overrides";

// Must match common.wgsl material constants.
export const MATERIAL = {
  facade: 0,
  glass: 1,
  roof: 2,
  plain: 3,
  slab: 4,
  foliage: 5,
  trunk: 6,
  road: 7,
  roadStripe: 8,
  campusLawn: 9,
  roofTop: 10,
  zoneOverlay: 11,
  waterPool: 12,
  sportsTurf: 13,
} as const;

export const FACADE = {
  house: 0,
  punched: 1,
  ribbon: 2,
  storefront: 3,
} as const;

// Interleaved vertex layout: 27 x 4-byte words = 108 bytes per vertex.
export const CAMPUS_VERTEX_STRIDE = 108;

export interface BuildingVertexRange {
  readonly pickId: number;
  readonly meshName: string;
  readonly startVertex: number;
  readonly vertexCount: number;
  readonly isNamed: boolean;
}

export interface RoadCollisionSegment {
  readonly ax: number;
  readonly az: number;
  readonly bx: number;
  readonly bz: number;
  readonly halfWidth: number;
}

export interface BuildingCollisionBox {
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
  readonly outer: readonly [number, number][];
}

export interface BuiltCampusMesh {
  readonly vertexBuffer: ArrayBuffer;
  readonly floatView: Float32Array;
  readonly uintView: Uint32Array;
  readonly vertexCount: number;
  readonly indices: Uint32Array;
  readonly buildingRanges: ReadonlyMap<number, BuildingVertexRange>;
  readonly campusLawns: readonly (readonly [number, number][])[];
  readonly roadSegments: readonly RoadCollisionSegment[];
  readonly buildingFootprints: readonly BuildingCollisionBox[];
  readonly roadCount: number;
}

type Pt = [number, number];

function signedAreaXZ(ring: readonly Pt[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!;
    const q = ring[(i + 1) % ring.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a * 0.5;
}

function cleanRing(raw: readonly (readonly [number, number])[]): Pt[] {
  const pts: Pt[] = [];
  for (const [mx, mz] of raw) {
    const [wx, wz] = metersToWorldXZ(mx, mz);
    if (pts.length === 0 || Math.hypot(wx - pts[pts.length - 1]![0], wz - pts[pts.length - 1]![1]) > 0.015) {
      pts.push([wx, wz]);
    }
  }
  if (pts.length >= 2 && Math.hypot(pts[0]![0] - pts[pts.length - 1]![0], pts[0]![1] - pts[pts.length - 1]![1]) <= 0.015) {
    pts.pop();
  }
  return pts.length >= 3 ? pts : [];
}

// In WebGPU Y-up XZ (+X East, +Z South), CCW from +Y looking down has NEGATIVE signed area in (x, z).
function ensureCCWTop(ring: Pt[]): Pt[] {
  return signedAreaXZ(ring) <= 0 ? ring : [...ring].reverse();
}

function ensureCWHole(ring: Pt[]): Pt[] {
  return signedAreaXZ(ring) >= 0 ? ring : [...ring].reverse();
}

function pointToSegmentDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-12) return Math.hypot(px - ax, pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

function distToRingEdge(px: number, pz: number, ring: readonly Pt[]): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    const d = pointToSegmentDist(px, pz, a[0], a[1], b[0], b[1]);
    if (d < best) best = d;
  }
  return best;
}

export function pointInRingXZ(x: number, z: number, ring: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0];
    const zi = ring[i]![1];
    const xj = ring[j]![0];
    const zj = ring[j]![1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-18) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function clipSegmentToRect(
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number
): [Pt, Pt] | null {
  const dx = x1 - x0;
  const dz = z1 - z0;
  const p = [-dx, dx, -dz, dz];
  const q = [x0 - minX, maxX - x0, z0 - minZ, maxZ - z0];
  let u1 = 0;
  let u2 = 1;
  for (let i = 0; i < 4; i++) {
    const pi = p[i]!;
    const qi = q[i]!;
    if (Math.abs(pi) < 1e-12) {
      if (qi < 0) return null;
    } else {
      const t = qi / pi;
      if (pi < 0) {
        if (t > u2) return null;
        if (t > u1) u1 = t;
      } else {
        if (t < u1) return null;
        if (t < u2) u2 = t;
      }
    }
  }
  return [
    [x0 + u1 * dx, z0 + u1 * dz],
    [x0 + u2 * dx, z0 + u2 * dz],
  ];
}

function clipPolylineToRect(pts: readonly Pt[], minX: number, minZ: number, maxX: number, maxZ: number): Pt[][] {
  const chains: Pt[][] = [];
  let cur: Pt[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const clipped = clipSegmentToRect(pts[i]![0], pts[i]![1], pts[i + 1]![0], pts[i + 1]![1], minX, minZ, maxX, maxZ);
    if (!clipped) {
      if (cur.length >= 2) chains.push(cur);
      cur = [];
      continue;
    }
    const [a, b] = clipped;
    if (cur.length === 0) {
      cur = [a, b];
    } else if (Math.hypot(cur[cur.length - 1]![0] - a[0], cur[cur.length - 1]![1] - a[1]) < 0.01) {
      cur.push(b);
    } else {
      if (cur.length >= 2) chains.push(cur);
      cur = [a, b];
    }
  }
  if (cur.length >= 2) chains.push(cur);
  return chains;
}

class MeshBuilder {
  private words: number[] = [];
  private indices: number[] = [];
  vertexCount = 0;

  pushVertex(
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number,
    faceW: number,
    height: number,
    tint: readonly [number, number, number],
    trim: readonly [number, number, number],
    pickId: number,
    material: number,
    facade: number,
    metaW: number,
    extraX: number,
    seedF: number,
    baseY: number,
    extraW: number,
    onx: number,
    ony: number,
    onz: number
  ): number {
    const idx = this.vertexCount++;
    // Store raw numbers; uint32 slots are encoded via bit flag list on finalize
    this.words.push(
      px, py, pz,
      nx, ny, nz,
      u, v, faceW, height,
      tint[0], tint[1], tint[2],
      trim[0], trim[1], trim[2],
      pickId, material, facade, metaW,
      extraX, seedF, baseY, extraW,
      onx, ony, onz
    );
    return idx;
  }

  pushTri(a: number, b: number, c: number): void {
    this.indices.push(a, b, c);
  }

  pushQuad(a: number, b: number, c: number, d: number): void {
    this.indices.push(a, b, c, a, c, d);
  }

  // Ensures triangle normal points along (nx, ny, nz)
  pushOrientedTri(
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    nx: number,
    ny: number,
    nz: number,
    i0: number,
    i1: number,
    i2: number
  ): void {
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    if (cx * nx + cy * ny + cz * nz >= 0) {
      this.indices.push(i0, i1, i2);
    } else {
      this.indices.push(i0, i2, i1);
    }
  }

  finalize(): { vertexBuffer: ArrayBuffer; floatView: Float32Array; uintView: Uint32Array; indices: Uint32Array } {
    const strideWords = 27;
    const buf = new ArrayBuffer(this.vertexCount * CAMPUS_VERTEX_STRIDE);
    const f32 = new Float32Array(buf);
    const u32 = new Uint32Array(buf);
    for (let v = 0; v < this.vertexCount; v++) {
      const base = v * strideWords;
      for (let w = 0; w < strideWords; w++) {
        const val = this.words[base + w]!;
        if (w >= 16 && w <= 19) {
          u32[base + w] = val >>> 0;
        } else {
          f32[base + w] = val;
        }
      }
    }
    return { vertexBuffer: buf, floatView: f32, uintView: u32, indices: new Uint32Array(this.indices) };
  }
}

export function pickFacadeForBuilding(b: CampusBuildingData, category: CategoryId): { material: number; facade: number } {
  const facadeMap = {
    house: FACADE.house,
    punched: FACADE.punched,
    ribbon: FACADE.ribbon,
    storefront: FACADE.storefront,
  } as const;
  if (b.facade || b.material_override) {
    return {
      material: b.material_override === "glass" ? MATERIAL.glass : MATERIAL.facade,
      facade: b.facade ? facadeMap[b.facade] : FACADE.punched,
    };
  }
  if (category === "hostels") {
    return { material: MATERIAL.glass, facade: FACADE.ribbon };
  }
  if (category === "medical") {
    return b.area_m2 > 250
      ? { material: MATERIAL.facade, facade: FACADE.ribbon }
      : { material: MATERIAL.glass, facade: FACADE.punched };
  }
  if (category === "food_canteen" || category === "shops" || category === "sports") {
    return { material: MATERIAL.facade, facade: FACADE.storefront };
  }
  if (category === "admin") {
    return { material: MATERIAL.facade, facade: FACADE.ribbon };
  }
  if (category === "residential") {
    return { material: MATERIAL.facade, facade: FACADE.house };
  }
  if (category === "academics") {
    const hash = b.pick_id % 3;
    return {
      material: MATERIAL.facade,
      facade: hash === 0 ? FACADE.ribbon : FACADE.punched,
    };
  }
  if (b.area_m2 < 120) return { material: MATERIAL.facade, facade: FACADE.house };
  if (b.area_m2 > 750) return { material: MATERIAL.facade, facade: FACADE.ribbon };
  return { material: MATERIAL.facade, facade: FACADE.punched };
}

function hashSeed(id: number): number {
  let x = (id * 2654435761) >>> 0;
  x ^= x >>> 16;
  return (x % 9973) + 1;
}

function ringVertexNormals(ring: readonly Pt[], flipForHole: boolean): Pt[] {
  const n = ring.length;
  const edgeNorms: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % n]!;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dx, dz) || 1;
    // Outward normal for CCW outer ring in XZ (+X east, +Z south): (-dz, dx)
    const sign = flipForHole ? 1 : -1;
    edgeNorms.push([(dz / len) * sign, (-dx / len) * sign]);
  }
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const prev = edgeNorms[(i - 1 + n) % n]!;
    const curr = edgeNorms[i]!;
    const sx = prev[0] + curr[0];
    const sz = prev[1] + curr[1];
    const l = Math.hypot(sx, sz) || 1;
    out.push([sx / l, sz / l]);
  }
  return out;
}

function buildExtrudedRoofCap(
  mb: MeshBuilder,
  outer: Pt[],
  inners: Pt[][],
  topY: number,
  baseY: number,
  tint: readonly [number, number, number],
  trim: readonly [number, number, number],
  pickId: number,
  material: number,
  facade: number,
  metaW: number,
  seedF: number
): void {
  const flat: number[] = [];
  const holeStarts: number[] = [];
  const ptsAll: Pt[] = [];

  for (const p of outer) {
    flat.push(p[0], p[1]);
    ptsAll.push(p);
  }
  for (const hole of inners) {
    holeStarts.push(ptsAll.length);
    for (const p of hole) {
      flat.push(p[0], p[1]);
      ptsAll.push(p);
    }
  }
  const tris = earcut(flat, holeStarts.length ? holeStarts : undefined, 2);
  if (tris.length < 3) return;

  // Insert centroid vertices only for non-hole-free polygons? No — earcut triangles work directly!
  // Compute accurate edge distance per vertex + triangle midpoint refinement if building roof is large
  const vertIndices: number[] = [];
  for (const p of ptsAll) {
    const edgeDist = material === MATERIAL.campusLawn ? distToRingEdge(p[0], p[1], outer) : 0;
    vertIndices.push(
      mb.pushVertex(
        p[0], topY, p[1],
        0, 1, 0,
        edgeDist, 0, 1, 1,
        tint, trim,
        pickId, material, facade, metaW,
        0, seedF, baseY, 0,
        0, 1, 0
      )
    );
  }

  for (let i = 0; i < tris.length; i += 3) {
    const ia = tris[i]!;
    const ib = tris[i + 1]!;
    const ic = tris[i + 2]!;
    const a = ptsAll[ia]!;
    const b = ptsAll[ib]!;
    const c = ptsAll[ic]!;
    mb.pushOrientedTri([a[0], topY, a[1]], [b[0], topY, b[1]], [c[0], topY, c[1]], 0, 1, 0, vertIndices[ia]!, vertIndices[ib]!, vertIndices[ic]!);
  }
}

export function buildCampusMesh(overrides: OverrideMap): BuiltCampusMesh {
  const mb = new MeshBuilder();
  const buildingRanges = new Map<number, BuildingVertexRange>();
  const campusLawns: Pt[][] = [];
  const roadSegments: RoadCollisionSegment[] = [];
  const buildingFootprints: BuildingCollisionBox[] = [];

  // 1. Real NIT Agartala campus boundary slab (way 656848959) with earth-strata sides
  const lawnTint: [number, number, number] = [0.36, 0.52, 0.25];
  const curbTint: [number, number, number] = [0.86, 0.83, 0.77];

  for (const cb of CAMPUS_DATA.campus_boundaries) {
    const outer = ensureCCWTop(cleanRing(cb.outer_xz));
    if (outer.length < 3) continue;
    const inners = cb.inners_xz.map((r) => ensureCWHole(cleanRing(r))).filter((r) => r.length >= 3);
    campusLawns.push(outer);

    // Top lawn cap (per-vertex distance to edge gives crisp border curb via campus_mesh.wgsl!)
    buildExtrudedRoofCap(mb, outer, inners, SLAB_TOP_Y, 0, lawnTint, curbTint, 0, MATERIAL.campusLawn, 0, 9, 17);

    // Side earth-strata walls
    let arcU = 0;
    const slabH = SLAB_TOP_Y - SLAB_BOTTOM_Y;
    for (let i = 0; i < outer.length; i++) {
      const a = outer[i]!;
      const b = outer[(i + 1) % outer.length]!;
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const len = Math.hypot(dx, dz);
      if (len < 0.01) continue;
      // Outward normal for CCW outer ring in XZ: (-dz, dx)
      const nx = -dz / len;
      const nz = dx / len;
      const v0 = mb.pushVertex(a[0], SLAB_BOTTOM_Y, a[1], nx, 0, nz, arcU, slabH, len, slabH, lawnTint, curbTint, 0, MATERIAL.slab, 0, 9, 0, 17, 0, 0, nx, 0, nz);
      const v1 = mb.pushVertex(b[0], SLAB_BOTTOM_Y, b[1], nx, 0, nz, arcU + len, slabH, len, slabH, lawnTint, curbTint, 0, MATERIAL.slab, 0, 9, 0, 17, 0, 0, nx, 0, nz);
      const v2 = mb.pushVertex(b[0], SLAB_TOP_Y, b[1], nx, 0, nz, arcU + len, 0, len, slabH, lawnTint, curbTint, 0, MATERIAL.slab, 0, 9, 0, 17, 0, 0, nx, 0, nz);
      const v3 = mb.pushVertex(a[0], SLAB_TOP_Y, a[1], nx, 0, nz, arcU, 0, len, slabH, lawnTint, curbTint, 0, MATERIAL.slab, 0, 9, 0, 17, 0, 0, nx, 0, nz);
      mb.pushOrientedTri([a[0], SLAB_BOTTOM_Y, a[1]], [b[0], SLAB_BOTTOM_Y, b[1]], [b[0], SLAB_TOP_Y, b[1]], nx, 0, nz, v0, v1, v2);
      mb.pushOrientedTri([a[0], SLAB_BOTTOM_Y, a[1]], [b[0], SLAB_TOP_Y, b[1]], [a[0], SLAB_TOP_Y, a[1]], nx, 0, nz, v0, v2, v3);
      arcU += len;
    }
  }

  // 1b. Subtle outer zone overlays (TSR Camp compound, Gate 2 Student Market plaza, KV Playground)
  for (const zo of CAMPUS_DATA.zone_overlays || []) {
    const outer = ensureCCWTop(cleanRing(zo.outer_xz));
    if (outer.length < 3) continue;
    const zCol = srgb(zo.color_hex) as [number, number, number];
    const yOverlay = zo.kind === "market" ? 0.08 : zo.kind === "lake" || zo.kind === "field" ? SLAB_TOP_Y + 0.02 : 0.05;
    buildExtrudedRoofCap(mb, outer, [], yOverlay, 0, zCol, zCol, 0, MATERIAL.zoneOverlay, 0, 9, 31);
  }

  // Helper to push a flat horizontal quad at y with normal +Y
  const pushFlatQuad = (
    q0: Pt,
    q1: Pt,
    q2: Pt,
    q3: Pt,
    y: number,
    col: readonly [number, number, number],
    mat: number = MATERIAL.zoneOverlay,
    seed = 50
  ) => {
    const i0 = mb.pushVertex(q0[0], y, q0[1], 0, 1, 0, 0, 0, 1, 1, col, col, 0, mat, 0, 9, 0, seed, 0, 0, 0, 1, 0);
    const i1 = mb.pushVertex(q1[0], y, q1[1], 0, 1, 0, 1, 0, 1, 1, col, col, 0, mat, 0, 9, 0, seed, 0, 0, 0, 1, 0);
    const i2 = mb.pushVertex(q2[0], y, q2[1], 0, 1, 0, 1, 1, 1, 1, col, col, 0, mat, 0, 9, 0, seed, 0, 0, 0, 1, 0);
    const i3 = mb.pushVertex(q3[0], y, q3[1], 0, 1, 0, 0, 1, 1, 1, col, col, 0, mat, 0, 9, 0, seed, 0, 0, 0, 1, 0);
    mb.pushOrientedTri([q0[0], y, q0[1]], [q1[0], y, q1[1]], [q2[0], y, q2[1]], 0, 1, 0, i0, i1, i2);
    mb.pushOrientedTri([q0[0], y, q0[1]], [q2[0], y, q2[1]], [q3[0], y, q3[1]], 0, 1, 0, i0, i2, i3);
  };

  // Helper to push a horizontal disc/ring at y
  const pushDisc = (cx: number, cz: number, rx: number, rz: number, segs: number, y: number, col: readonly [number, number, number], mat: number = MATERIAL.zoneOverlay, seed = 51) => {
    const ring: Pt[] = [];
    for (let k = 0; k < segs; k++) {
      const a = (k / segs) * Math.PI * 2;
      ring.push([cx + Math.cos(a) * rx, cz + Math.sin(a) * rz]);
    }
    buildExtrudedRoofCap(mb, ensureCCWTop(ring), [], y, 0, col, col, 0, mat, 0, 9, seed);
  };

  // Helper for custom 3D sloped building roof quads (scales with heightScaleRatio & pickable!)
  const pushRoofQuad3D = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    p3: [number, number, number],
    col: readonly [number, number, number],
    pickId: number,
    metaW: number,
    baseY: number,
    h: number,
    seedF: number
  ) => {
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
    const i0 = mb.pushVertex(p0[0], p0[1], p0[2], nx, ny, nz, 0, 0, 1, h, col, col, pickId, MATERIAL.roofTop, 0, metaW, 0, seedF, baseY, 1, nx, ny, nz);
    const i1 = mb.pushVertex(p1[0], p1[1], p1[2], nx, ny, nz, 1, 0, 1, h, col, col, pickId, MATERIAL.roofTop, 0, metaW, 0, seedF, baseY, 1, nx, ny, nz);
    const i2 = mb.pushVertex(p2[0], p2[1], p2[2], nx, ny, nz, 1, 1, 1, h, col, col, pickId, MATERIAL.roofTop, 0, metaW, 0, seedF, baseY, 1, nx, ny, nz);
    const i3 = mb.pushVertex(p3[0], p3[1], p3[2], nx, ny, nz, 0, 1, 1, h, col, col, pickId, MATERIAL.roofTop, 0, metaW, 0, seedF, baseY, 1, nx, ny, nz);
    mb.pushOrientedTri(p0, p1, p2, nx, ny, nz, i0, i1, i2);
    mb.pushOrientedTri(p0, p2, p3, nx, ny, nz, i0, i2, i3);
  };

  // Helper for custom 3D triangular gable ends
  const pushRoofTri3D = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    outX: number,
    outY: number,
    outZ: number,
    col: readonly [number, number, number],
    pickId: number,
    metaW: number,
    baseY: number,
    h: number,
    seedF: number
  ) => {
    const nl = Math.hypot(outX, outY, outZ) || 1;
    const nx = outX / nl, ny = outY / nl, nz = outZ / nl;
    const i0 = mb.pushVertex(p0[0], p0[1], p0[2], nx, ny, nz, 0, 0, 1, h, col, col, pickId, MATERIAL.roofTop, 0, metaW, 0, seedF, baseY, 1, nx, ny, nz);
    const i1 = mb.pushVertex(p1[0], p1[1], p1[2], nx, ny, nz, 1, 0, 1, h, col, col, pickId, MATERIAL.roofTop, 0, metaW, 0, seedF, baseY, 1, nx, ny, nz);
    const i2 = mb.pushVertex(p2[0], p2[1], p2[2], nx, ny, nz, 0.5, 1, 1, h, col, col, pickId, MATERIAL.roofTop, 0, metaW, 0, seedF, baseY, 1, nx, ny, nz);
    mb.pushOrientedTri(p0, p1, p2, nx, ny, nz, i0, i1, i2);
  };

  // Roof shapes traced from satellite imagery
  const addRoofPart = (p: RoofPartData, pickId: number, metaW: number, baseY: number, wallTopY: number, h: number, seedF: number) => {
    const [cx, cz] = metersToWorldXZ(p.c[0], p.c[1]);
    const rad = (p.a * Math.PI) / 180;
    const ca = Math.cos(rad), sa = Math.sin(rad);
    const y0 = wallTopY + (p.y ?? 0) * HEIGHT_SCALE;
    const y1 = y0 + p.h * HEIGHT_SCALE;
    const hl = p.l * 0.5 * WORLD_SCALE, hw = p.w * 0.5 * WORLD_SCALE;
    const col = srgb(p.col) as [number, number, number];
    type V3 = [number, number, number];
    const at = (u: number, v: number, y: number): V3 => [cx + u * ca - v * sa, y, cz + u * sa + v * ca];
    const quad = (a: V3, b: V3, c: V3, d: V3, tint = col) => pushRoofQuad3D(a, b, c, d, tint, pickId, metaW, baseY, h, seedF);
    /** (nu, ny, nv) is the outward direction in the part's own axes. */
    const tri = (a: V3, b: V3, c: V3, nu: number, ny: number, nv: number) =>
      pushRoofTri3D(a, b, c, nu * ca - nv * sa, ny, nu * sa + nv * ca, col, pickId, metaW, baseY, h, seedF);

    if (p.t === "gable") {
      quad(at(-hl, -hw, y0), at(hl, -hw, y0), at(hl, 0, y1), at(-hl, 0, y1));
      quad(at(-hl, 0, y1), at(hl, 0, y1), at(hl, hw, y0), at(-hl, hw, y0));
      tri(at(-hl, -hw, y0), at(-hl, hw, y0), at(-hl, 0, y1), -1, 0, 0);
      tri(at(hl, hw, y0), at(hl, -hw, y0), at(hl, 0, y1), 1, 0, 0);
      const onSlope = (u: number, t: number, side: number, lift: number) => at(u, side * hw * t, y1 + (y0 - y1) * t + lift);
      if (p.ridge) {
        const rc = srgb(p.ridge) as V3;
        for (const side of [-1, 1]) quad(onSlope(-hl, 0, side, 0.012), onSlope(hl, 0, side, 0.012), onSlope(hl, 0.16, side, 0.012), onSlope(-hl, 0.16, side, 0.012), rc);
      }
      if (p.sol) {
        const side = ca >= 0 ? 1 : -1;
        const panel = srgb("#2c4258") as V3;
        const cols = Math.max(2, Math.round(p.l / 16));
        for (let k = 0; k < cols; k++) {
          const u0 = -hl * 0.92 + ((hl * 1.84) / cols) * k;
          const u1 = u0 + ((hl * 1.84) / cols) * 0.88;
          quad(onSlope(u0, 0.24, side, 0.014), onSlope(u1, 0.24, side, 0.014), onSlope(u1, 0.84, side, 0.014), onSlope(u0, 0.84, side, 0.014), panel);
        }
      }
    } else if (p.t === "hip") {
      const r = Math.max(0, hl - hw);
      quad(at(-hl, -hw, y0), at(hl, -hw, y0), at(r, 0, y1), at(-r, 0, y1));
      quad(at(-hl, hw, y0), at(hl, hw, y0), at(r, 0, y1), at(-r, 0, y1));
      tri(at(-hl, hw, y0), at(-hl, -hw, y0), at(-r, 0, y1), -(y1 - y0), hl - r, 0);
      tri(at(hl, -hw, y0), at(hl, hw, y0), at(r, 0, y1), y1 - y0, hl - r, 0);
    } else if (p.t === "vault") {
      // One vault runs along the length; several sit side by side across it.
      const bays = p.n ?? 1;
      const along = bays === 1;
      const span = along ? hw * 2 : (hl * 2) / bays;
      const half = along ? hl : hw;
      const vp = (s: number, e: number, y: number) => (along ? at(e, s, y) : at(s, e, y));
      const segs = 8;
      for (let b = 0; b < bays; b++) {
        const mid = along ? 0 : -hl + span * (b + 0.5);
        for (let k = 0; k < segs; k++) {
          const a0 = (k / segs) * Math.PI, a1 = ((k + 1) / segs) * Math.PI;
          const s0 = mid - Math.cos(a0) * span * 0.5, s1 = mid - Math.cos(a1) * span * 0.5;
          const h0 = y0 + Math.sin(a0) * (y1 - y0), h1 = y0 + Math.sin(a1) * (y1 - y0);
          quad(vp(s0, -half, h0), vp(s1, -half, h1), vp(s1, half, h1), vp(s0, half, h0));
          for (const e of [-1, 1]) tri(vp(mid, e * half, y0), vp(s0, e * half, h0), vp(s1, e * half, h1), along ? e : 0, 0, along ? 0 : e);
        }
      }
    } else if (p.t === "rows") {
      if (p.bg) quad(at(-hl, -hw, y0 + 0.006), at(hl, -hw, y0 + 0.006), at(hl, hw, y0 + 0.006), at(-hl, hw, y0 + 0.006), srgb(p.bg) as V3);
      const n = p.n ?? 1;
      const pitch = (hw * 2) / n;
      const depth = n === 1 ? pitch : pitch * 0.62;
      for (let k = 0; k < n; k++) {
        const v0 = -hw + pitch * k + (pitch - depth) * 0.5;
        quad(at(-hl, v0, y1), at(hl, v0, y1), at(hl, v0 + depth, y0 + 0.012), at(-hl, v0 + depth, y0 + 0.012));
      }
    } else if (p.t === "box") {
      const cs: [number, number][] = [[-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw]];
      const ns: [number, number][] = [[0, -1], [1, 0], [0, 1], [-1, 0]];
      for (let k = 0; k < 4; k++) {
        const [u0, v0] = cs[k]!, [u1, v1] = cs[(k + 1) % 4]!, [nu, nv] = ns[k]!;
        tri(at(u0, v0, y0), at(u1, v1, y0), at(u1, v1, y1), nu, 0, nv);
        tri(at(u0, v0, y0), at(u1, v1, y1), at(u0, v0, y1), nu, 0, nv);
      }
      quad(at(-hl, -hw, y1), at(hl, -hw, y1), at(hl, hw, y1), at(-hl, hw, y1));
    } else if (p.t === "cone") {
      const n = p.n ?? 24;
      for (let k = 0; k < n; k++) {
        const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2, am = (a0 + a1) * 0.5;
        tri(at(Math.cos(a0) * hl, Math.sin(a0) * hw, y0), at(Math.cos(a1) * hl, Math.sin(a1) * hw, y0), at(0, 0, y1), Math.cos(am) * (y1 - y0), hl, Math.sin(am) * (y1 - y0));
      }
    } else {
      const n = 16, rings = 5;
      const sp = (i: number, j: number) => {
        const lat = (i / rings) * Math.PI * 0.5, lon = (j / n) * Math.PI * 2;
        return at(Math.cos(lat) * Math.cos(lon) * hl, Math.cos(lat) * Math.sin(lon) * hw, y0 + Math.sin(lat) * (y1 - y0));
      };
      for (let i = 0; i < rings; i++) for (let j = 0; j < n; j++) quad(sp(i, j), sp(i, j + 1), sp(i + 1, j + 1), sp(i + 1, j));
    }
  };

  // 1c. Satellite-accurate hero open spaces (Knowledge Park, Circular Radial Garden, Visvesvaraya Plaza, Stadium, TSR Parade Ground)
  for (const hs of CAMPUS_DATA.hero_structures || []) {
    const [hx, hz] = metersToWorldXZ(hs.pos_xz[0], hs.pos_xz[1]);
    const rad = (hs.angle_deg * Math.PI) / 180;
    const ca = Math.cos(rad);
    const sa = Math.sin(rad);
    const rotPt = (lx: number, lz: number): Pt => [hx + lx * ca - lz * sa, hz + lx * sa + lz * ca];

    if (hs.kind === "knowledge_park") {
      // Exact 4-corner tilted brick plaza (~56m x 66m) with grey radial/grid walkways, 4 green beds & central turquoise fountain!
      const brickCol = srgb("#b45f4d") as [number, number, number];
      const walkCol = srgb("#dbd5c9") as [number, number, number];
      const curbCol = srgb("#cdc7bc") as [number, number, number];
      const bedCol = srgb("#48823a") as [number, number, number];
      const rimCol = srgb("#43464b") as [number, number, number];
      const poolCol = srgb("#28a0be") as [number, number, number];

      const kpOuter = hs.corners_xz && hs.corners_xz.length >= 3
        ? ensureCCWTop(cleanRing(hs.corners_xz))
        : ensureCCWTop([rotPt(-1.12, -1.32), rotPt(1.12, -1.32), rotPt(1.12, 1.32), rotPt(-1.12, 1.32)]);
      // Base raised stone border + red interlocking brick pavers
      buildExtrudedRoofCap(mb, kpOuter, [], SLAB_TOP_Y + 0.025, 0, curbCol, curbCol, 0, MATERIAL.zoneOverlay, 0, 9, 60);
      const insetScale = 0.94;
      const brickRing = kpOuter.map(([px, pz]) => [hx + (px - hx) * insetScale, hz + (pz - hz) * insetScale] as Pt);
      buildExtrudedRoofCap(mb, ensureCCWTop(brickRing), [], SLAB_TOP_Y + 0.036, 0, brickCol, brickCol, 0, MATERIAL.zoneOverlay, 0, 9, 61);

      // Crisp orthogonal + diagonal light-grey paved walkway grid bands
      const wHalf = 0.11;
      pushFlatQuad(rotPt(-0.98, -wHalf), rotPt(0.98, -wHalf), rotPt(0.98, wHalf), rotPt(-0.98, wHalf), SLAB_TOP_Y + 0.048, walkCol, MATERIAL.zoneOverlay, 62);
      pushFlatQuad(rotPt(-wHalf, -1.16), rotPt(wHalf, -1.16), rotPt(wHalf, 1.16), rotPt(-wHalf, 1.16), SLAB_TOP_Y + 0.048, walkCol, MATERIAL.zoneOverlay, 62);
      for (const diagAng of [Math.PI * 0.25, -Math.PI * 0.25]) {
        const dc = Math.cos(diagAng);
        const ds = Math.sin(diagAng);
        const dPt = (u: number, v: number): Pt => rotPt(u * dc - v * ds, u * ds + v * dc);
        pushFlatQuad(dPt(-1.22, -0.07), dPt(1.22, -0.07), dPt(1.22, 0.07), dPt(-1.22, 0.07), SLAB_TOP_Y + 0.046, walkCol, MATERIAL.zoneOverlay, 63);
      }
      // Perimeter walkway ring framing the 4 quadrant garden beds
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const cxB = sx * 0.54;
          const czB = sz * 0.62;
          // Raised stone bed curb + manicured green lawn quadrant
          pushFlatQuad(rotPt(cxB - 0.36, czB - 0.42), rotPt(cxB + 0.36, czB - 0.42), rotPt(cxB + 0.36, czB + 0.42), rotPt(cxB - 0.36, czB + 0.42), SLAB_TOP_Y + 0.056, curbCol, MATERIAL.zoneOverlay, 64);
          pushFlatQuad(rotPt(cxB - 0.31, czB - 0.37), rotPt(cxB + 0.31, czB - 0.37), rotPt(cxB + 0.31, czB + 0.37), rotPt(cxB - 0.31, czB + 0.37), SLAB_TOP_Y + 0.066, bedCol, MATERIAL.sportsTurf, 65);
        }
      }
      // Central paved octagon + dark granite stepped rim + circular turquoise fountain basin
      pushDisc(hx, hz, 0.56, 0.56, 20, SLAB_TOP_Y + 0.054, walkCol, MATERIAL.zoneOverlay, 66);
      pushDisc(hx, hz, 0.38, 0.38, 24, SLAB_TOP_Y + 0.072, rimCol, MATERIAL.zoneOverlay, 67);
      pushDisc(hx, hz, 0.30, 0.30, 24, SLAB_TOP_Y + 0.084, poolCol, MATERIAL.waterPool, 68);
      // Curved entry apron facing New Auditorium (north)
      pushFlatQuad(rotPt(-0.46, -1.42), rotPt(0.46, -1.42), rotPt(0.46, -1.16), rotPt(-0.46, -1.16), SLAB_TOP_Y + 0.042, walkCol, MATERIAL.zoneOverlay, 69);
    } else if (hs.kind === "rnt_courtyard") {
      // RNT Hostel radial star hub courtyard, circular ring walkway & spoke connectors (step_76_shot_1.png!)
      const lawnCol = srgb("#4e8a40") as [number, number, number];
      const walkCol = srgb("#d2ccc1") as [number, number, number];
      pushDisc(hx, hz, 0.92, 0.92, 36, SLAB_TOP_Y + 0.020, lawnCol, MATERIAL.sportsTurf, 83);
      const outerR: Pt[] = [];
      const innerR: Pt[] = [];
      for (let k = 0; k < 36; k++) {
        const a = (k / 36) * Math.PI * 2;
        outerR.push([hx + Math.cos(a) * 0.90, hz + Math.sin(a) * 0.90]);
        innerR.push([hx + Math.cos(a) * 0.80, hz + Math.sin(a) * 0.80]);
      }
      buildExtrudedRoofCap(mb, ensureCCWTop(outerR), [ensureCWHole(innerR)], SLAB_TOP_Y + 0.036, 0, walkCol, walkCol, 0, MATERIAL.zoneOverlay, 0, 9, 84);
      // Small central courtyard planter ring
      pushDisc(hx, hz, 0.48, 0.48, 20, SLAB_TOP_Y + 0.046, walkCol, MATERIAL.zoneOverlay, 86);
      pushDisc(hx, hz, 0.34, 0.34, 20, SLAB_TOP_Y + 0.056, lawnCol, MATERIAL.sportsTurf, 87);
    } else if (hs.kind === "radial_garden") {
      // Satellite-identical Circular Radial Garden south of Central Library (step_117_shot_1.png)!
      const turfCol = srgb("#4e8a40") as [number, number, number];
      const walkCol = srgb("#d4cfc4") as [number, number, number];
      const poolCol = srgb("#2b9bbd") as [number, number, number];
      const rimCol = srgb("#8f8a80") as [number, number, number];

      pushDisc(hx, hz, 1.18, 1.18, 32, SLAB_TOP_Y + 0.028, turfCol, MATERIAL.sportsTurf, 70);
      // Circular outer paved ring walkway with grassy inner hole
      const outerRing: Pt[] = [];
      const innerRing: Pt[] = [];
      for (let k = 0; k < 32; k++) {
        const a = (k / 32) * Math.PI * 2;
        outerRing.push([hx + Math.cos(a) * 1.10, hz + Math.sin(a) * 1.10]);
        innerRing.push([hx + Math.cos(a) * 0.94, hz + Math.sin(a) * 0.94]);
      }
      buildExtrudedRoofCap(mb, ensureCCWTop(outerRing), [ensureCWHole(innerRing)], SLAB_TOP_Y + 0.044, 0, walkCol, walkCol, 0, MATERIAL.zoneOverlay, 0, 9, 71);
      // 4 diagonal radial walkways meeting at the central square fountain plaza
      for (const ang of [Math.PI * 0.25, -Math.PI * 0.25]) {
        const dc = Math.cos(ang), ds = Math.sin(ang);
        const dPt = (u: number, v: number): Pt => rotPt(u * dc - v * ds, u * ds + v * dc);
        pushFlatQuad(dPt(-1.02, -0.075), dPt(1.02, -0.075), dPt(1.02, 0.075), dPt(-1.02, 0.075), SLAB_TOP_Y + 0.048, walkCol, MATERIAL.zoneOverlay, 72);
      }
      // Central square plaza + fountain rim + turquoise water dot
      pushFlatQuad(rotPt(-0.26, -0.26), rotPt(0.26, -0.26), rotPt(0.26, 0.26), rotPt(-0.26, 0.26), SLAB_TOP_Y + 0.054, walkCol, MATERIAL.zoneOverlay, 73);
      pushDisc(hx, hz, 0.13, 0.13, 18, SLAB_TOP_Y + 0.068, rimCol, MATERIAL.zoneOverlay, 74);
      pushDisc(hx, hz, 0.09, 0.09, 18, SLAB_TOP_Y + 0.078, poolCol, MATERIAL.waterPool, 75);
      // Grand SSE promenade down to main campus road + short N promenade toward Central Library
      const promDirX = Math.sin((32 * Math.PI) / 180);
      const promDirZ = Math.cos((32 * Math.PI) / 180);
      const pxN = -promDirZ * 0.16;
      const pzN = promDirX * 0.16;
      const s0: Pt = [hx + promDirX * 1.0 - pxN, hz + promDirZ * 1.0 - pzN];
      const s1: Pt = [hx + promDirX * 1.0 + pxN, hz + promDirZ * 1.0 + pzN];
      const s2: Pt = [hx + promDirX * 3.6 + pxN, hz + promDirZ * 3.6 + pzN];
      const s3: Pt = [hx + promDirX * 3.6 - pxN, hz + promDirZ * 3.6 - pzN];
      pushFlatQuad(s0, s1, s2, s3, SLAB_TOP_Y + 0.042, walkCol, MATERIAL.zoneOverlay, 76);
      pushFlatQuad([hx - 0.16, hz - 1.02], [hx + 0.16, hz - 1.02], [hx + 0.16, hz - 2.6], [hx - 0.16, hz - 2.6], SLAB_TOP_Y + 0.042, walkCol, MATERIAL.zoneOverlay, 77);
    } else if (hs.kind === "visvesvaraya_plaza") {
      // Tan/grey interlocking-paver forecourt + circular blue-rimmed dandelion fountain SE of Visvesvaraya Auditorium!
      const plazaCol = srgb("#d5ccbc") as [number, number, number];
      const rimCol = srgb("#2c6896") as [number, number, number];
      const poolCol = srgb("#2ca2c4") as [number, number, number];
      pushFlatQuad(rotPt(-0.85, -0.78), rotPt(0.85, -0.78), rotPt(0.85, 0.78), rotPt(-0.85, 0.78), SLAB_TOP_Y + 0.036, plazaCol, MATERIAL.zoneOverlay, 78);
      pushDisc(hx + 0.14, hz + 0.12, 0.30, 0.30, 20, SLAB_TOP_Y + 0.052, rimCol, MATERIAL.zoneOverlay, 79);
      pushDisc(hx + 0.14, hz + 0.12, 0.23, 0.23, 20, SLAB_TOP_Y + 0.064, poolCol, MATERIAL.waterPool, 80);
    } else if (hs.kind === "stadium_pitch") {
      // Open sports ground with a worn boundary line
      const trackRing: Pt[] = [];
      const turfRing: Pt[] = [];
      for (let k = 0; k < 28; k++) {
        const a = (k / 28) * Math.PI * 2;
        trackRing.push(rotPt(Math.cos(a) * 1.85, Math.sin(a) * 2.1));
        turfRing.push(rotPt(Math.cos(a) * 1.74, Math.sin(a) * 1.98));
      }
      const trCol = srgb("#cdb88f") as [number, number, number];
      const tfCol = srgb("#8f9a5c") as [number, number, number];
      buildExtrudedRoofCap(mb, ensureCCWTop(trackRing), [], SLAB_TOP_Y + 0.045, 0, trCol, trCol, 0, MATERIAL.zoneOverlay, 0, 9, 43);
      buildExtrudedRoofCap(mb, ensureCCWTop(turfRing), [], SLAB_TOP_Y + 0.065, 0, tfCol, tfCol, 0, MATERIAL.zoneOverlay, 0, 9, 44);
    } else if (hs.kind === "tsr_parade_ground") {
      // 10 Battalion TSR Camp Parade Ground with central cricket pitch strip!
      const fieldCol = srgb("#659150") as [number, number, number];
      const pitchCol = srgb("#d4be96") as [number, number, number];
      pushFlatQuad(rotPt(-1.35, -1.65), rotPt(1.35, -1.65), rotPt(1.35, 1.65), rotPt(-1.35, 1.65), 0.095, fieldCol, MATERIAL.sportsTurf, 81);
      pushFlatQuad(rotPt(-0.10, -0.45), rotPt(0.10, -0.45), rotPt(0.10, 0.45), rotPt(-0.10, 0.45), 0.112, pitchCol, MATERIAL.zoneOverlay, 82);
    }
  }

  // 2. Real 134+ clipped roads & footpaths with dashed centerlines on main roads
  const roadStyles: Record<string, { w: number; y: number; color: string; stripe: boolean; main: number }> = {
    primary: { w: 11.0, y: 0.34, color: "#3d3c3b", stripe: true, main: 1 },
    secondary: { w: 9.5, y: 0.33, color: "#3d3c3b", stripe: true, main: 1 },
    tertiary: { w: 9.5, y: 0.32, color: "#3d3c3b", stripe: true, main: 1 },
    unclassified: { w: 7.2, y: 0.30, color: "#4a4947", stripe: false, main: 0.6 },
    residential: { w: 5.8, y: 0.285, color: "#555452", stripe: false, main: 0.3 },
    service: { w: 4.5, y: 0.27, color: "#686662", stripe: false, main: 0 },
    track: { w: 3.6, y: 0.26, color: "#a89c86", stripe: false, main: 0 },
    path: { w: 2.5, y: 0.255, color: "#c2b69e", stripe: false, main: 0 },
    footway: { w: 2.5, y: 0.255, color: "#c2b69e", stripe: false, main: 0 },
  };
  const clipMinX = -BOARD_HALF_X + 0.35;
  const clipMaxX = BOARD_HALF_X - 0.35;
  const clipMinZ = -BOARD_HALF_Z + 0.35;
  const clipMaxZ = BOARD_HALF_Z - 0.35;
  let roadCount = 0;

  CAMPUS_DATA.roads.forEach((road, idx) => {
    const st = roadStyles[road.highway] ?? roadStyles.service!;
    const rawPts: Pt[] = road.points_xz.map(([mx, mz]) => metersToWorldXZ(mx, mz));
    const chains = clipPolylineToRect(rawPts, clipMinX, clipMinZ, clipMaxX, clipMaxZ);
    const widthM = Math.max(2.0, Math.min(13.0, road.width_m ?? st.w));
    const hw = widthM * WORLD_SCALE * 0.52;
    const yTop = st.y + (idx % 7) * 0.0025;
    const col = srgb(st.color) as [number, number, number];
    const stripeCol: [number, number, number] = [0.92, 0.80, 0.44];

    for (const chain of chains) {
      roadCount++;
      let runU = 0;
      for (let i = 0; i < chain.length - 1; i++) {
        const a = chain[i]!;
        const b = chain[i + 1]!;
        const dx = b[0] - a[0];
        const dz = b[1] - a[1];
        const segLen = Math.hypot(dx, dz);
        if (segLen < 0.01) continue;
        roadSegments.push({ ax: a[0], az: a[1], bx: b[0], bz: b[1], halfWidth: hw });
        const nx = (-dz / segLen) * hw;
        const nz = (dx / segLen) * hw;
        const q0: [number, number, number] = [a[0] - nx, yTop, a[1] - nz];
        const q1: [number, number, number] = [b[0] - nx, yTop, b[1] - nz];
        const q2: [number, number, number] = [b[0] + nx, yTop, b[1] + nz];
        const q3: [number, number, number] = [a[0] + nx, yTop, a[1] + nz];
        const i0 = mb.pushVertex(q0[0], q0[1], q0[2], 0, 1, 0, runU, 0, segLen, 1, col, col, 0, MATERIAL.road, 0, 9, 0, 1, 0, st.main, 0, 1, 0);
        const i1 = mb.pushVertex(q1[0], q1[1], q1[2], 0, 1, 0, runU + segLen, 0, segLen, 1, col, col, 0, MATERIAL.road, 0, 9, 0, 1, 0, st.main, 0, 1, 0);
        const i2 = mb.pushVertex(q2[0], q2[1], q2[2], 0, 1, 0, runU + segLen, 1, segLen, 1, col, col, 0, MATERIAL.road, 0, 9, 0, 1, 0, st.main, 0, 1, 0);
        const i3 = mb.pushVertex(q3[0], q3[1], q3[2], 0, 1, 0, runU, 1, segLen, 1, col, col, 0, MATERIAL.road, 0, 9, 0, 1, 0, st.main, 0, 1, 0);
        mb.pushOrientedTri(q0, q1, q2, 0, 1, 0, i0, i1, i2);
        mb.pushOrientedTri(q0, q2, q3, 0, 1, 0, i0, i2, i3);

        // Dashed centerlines on main roads (matching ground.wgsl)
        if (st.stripe && segLen > 0.35) {
          const ux = dx / segLen;
          const uz = dz / segLen;
          const shw = 0.024;
          const snx = -uz * shw;
          const snz = ux * shw;
          const dash = 0.28;
          const gap = 0.26;
          for (let pos = 0.1; pos + dash < segLen - 0.05; pos += dash + gap) {
            const sx = a[0] + ux * pos;
            const sz = a[1] + uz * pos;
            const ex = sx + ux * dash;
            const ez = sz + uz * dash;
            const sy = yTop + 0.012;
            const s0: [number, number, number] = [sx - snx, sy, sz - snz];
            const s1: [number, number, number] = [ex - snx, sy, ez - snz];
            const s2: [number, number, number] = [ex + snx, sy, ez + snz];
            const s3: [number, number, number] = [sx + snx, sy, sz + snz];
            const j0 = mb.pushVertex(s0[0], s0[1], s0[2], 0, 1, 0, 0, 0, dash, 1, stripeCol, stripeCol, 0, MATERIAL.roadStripe, 0, 9, 0, 1, 0, 0, 0, 1, 0);
            const j1 = mb.pushVertex(s1[0], s1[1], s1[2], 0, 1, 0, dash, 0, dash, 1, stripeCol, stripeCol, 0, MATERIAL.roadStripe, 0, 9, 0, 1, 0, 0, 0, 1, 0);
            const j2 = mb.pushVertex(s2[0], s2[1], s2[2], 0, 1, 0, dash, 1, dash, 1, stripeCol, stripeCol, 0, MATERIAL.roadStripe, 0, 9, 0, 1, 0, 0, 0, 1, 0);
            const j3 = mb.pushVertex(s3[0], s3[1], s3[2], 0, 1, 0, 0, 1, dash, 1, stripeCol, stripeCol, 0, MATERIAL.roadStripe, 0, 9, 0, 1, 0, 0, 0, 1, 0);
            mb.pushOrientedTri(s0, s1, s2, 0, 1, 0, j0, j1, j2);
            mb.pushOrientedTri(s0, s2, s3, 0, 1, 0, j0, j2, j3);
          }
        }
        runU += segLen;
      }

      // Joint caps to keep sharp bends seamless
      for (const pt of chain) {
        const segs = 6;
        const centerIdx = mb.pushVertex(pt[0], yTop, pt[1], 0, 1, 0, 0, 0, hw, 1, col, col, 0, MATERIAL.road, 0, 9, 0, 1, 0, st.main, 0, 1, 0);
        const ringIdx: number[] = [];
        for (let k = 0; k < segs; k++) {
          const ang = (k / segs) * Math.PI * 2;
          ringIdx.push(
            mb.pushVertex(
              pt[0] + Math.cos(ang) * hw, yTop, pt[1] + Math.sin(ang) * hw,
              0, 1, 0, 0, 0, hw, 1, col, col, 0, MATERIAL.road, 0, 9, 0, 1, 0, st.main, 0, 1, 0
            )
          );
        }
        for (let k = 0; k < segs; k++) {
          const next = (k + 1) % segs;
          const aAng = (k / segs) * Math.PI * 2;
          const bAng = (next / segs) * Math.PI * 2;
          mb.pushOrientedTri(
            [pt[0], yTop, pt[1]],
            [pt[0] + Math.cos(aAng) * hw, yTop, pt[1] + Math.sin(aAng) * hw],
            [pt[0] + Math.cos(bAng) * hw, yTop, pt[1] + Math.sin(bAng) * hw],
            0, 1, 0, centerIdx, ringIdx[k]!, ringIdx[next]!
          );
        }
      }
    }
  });

  // 3. All 159 real NIT Agartala building footprints wrapped with Modular City facades
  for (const b of CAMPUS_DATA.buildings) {
    const outer = ensureCCWTop(cleanRing(b.outer_xz));
    if (outer.length < 3) continue;
    const inners = b.inners_xz.map((r) => ensureCWHole(cleanRing(r))).filter((r) => r.length >= 3);

    const ov = overrides[b.mesh_name];
    const cat: CategoryId = ov?.category ?? b.category;
    const catIdx = CATEGORY_INDEX[cat];
    const isNamed = b.is_named || Boolean(ov?.display_name);
    const metaW = (catIdx & 0xffff) | (isNamed ? 1 << 16 : 0);

    const pal = CATEGORY_META[cat];
    const tint = srgb(b.wall_hex || pal.wallHex) as [number, number, number];
    const trim = srgb(b.trim_hex || pal.trimHex) as [number, number, number];
    const { material, facade } = pickFacadeForBuilding(b, cat);
    const h = buildingWorldHeight(b, 1);
    const baseY = b.on_campus === false || b.source === "gmaps_pin_footprint" ? 0.08 : SLAB_TOP_Y - 0.04;
    const topY = baseY + h;
    const seedF = hashSeed(b.pick_id);

    const startVertex = mb.vertexCount;

    // Extrude outer + inner courtyard walls with per-edge arc-length UVs for unstretched windows!
    const allLoops: { ring: Pt[]; isHole: boolean }[] = [
      { ring: outer, isHole: false },
      ...inners.map((ring) => ({ ring, isHole: true })),
    ];

    for (const { ring, isHole } of allLoops) {
      const smoothN = ringVertexNormals(ring, isHole);
      for (let i = 0; i < ring.length; i++) {
        const j = (i + 1) % ring.length;
        const a = ring[i]!;
        const c = ring[j]!;
        const dx = c[0] - a[0];
        const dz = c[1] - a[1];
        const len = Math.hypot(dx, dz);
        if (len < 0.01) continue;
        // For outer CCW ring in XZ, outward normal is (-dz, dx). For CW hole, inward-to-courtyard is (dz, -dx).
        const sign = isHole ? -1 : 1;
        const nx = (dz / len) * sign * -1; // (-dz/len)*sign
        const nz = (dx / len) * sign;
        // Check: for outer CCW (-1,-1)->(-1,+1) (dx=0, dz=2), sign=1 -> nx=-1, nz=0 (LEFT/OUTWARD!)
        const onA = smoothN[i]!;
        const onC = smoothN[j]!;
        const faceId = (i % 7) / 13.0;

        const v0 = mb.pushVertex(a[0], baseY, a[1], nx, 0, nz, 0, 0, len, h, tint, trim, b.pick_id, material, facade, metaW, faceId, seedF, baseY, 0, onA[0], 0, onA[1]);
        const v1 = mb.pushVertex(c[0], baseY, c[1], nx, 0, nz, len, 0, len, h, tint, trim, b.pick_id, material, facade, metaW, faceId, seedF, baseY, 0, onC[0], 0, onC[1]);
        const v2 = mb.pushVertex(c[0], topY, c[1], nx, 0, nz, len, h, len, h, tint, trim, b.pick_id, material, facade, metaW, faceId, seedF, baseY, 0, onC[0], 0.35, onC[1]);
        const v3 = mb.pushVertex(a[0], topY, a[1], nx, 0, nz, 0, h, len, h, tint, trim, b.pick_id, material, facade, metaW, faceId, seedF, baseY, 0, onA[0], 0.35, onA[1]);
        mb.pushOrientedTri([a[0], baseY, a[1]], [c[0], baseY, c[1]], [c[0], topY, c[1]], nx, 0, nz, v0, v1, v2);
        mb.pushOrientedTri([a[0], baseY, a[1]], [c[0], topY, c[1]], [a[0], topY, a[1]], nx, 0, nz, v0, v2, v3);
      }
    }

    // Clean roof deck (earcut triangles, zero radial spokes!)
    const flat: number[] = [];
    const holeStarts: number[] = [];
    const ptsAll: Pt[] = [];
    for (const p of outer) {
      flat.push(p[0], p[1]);
      ptsAll.push(p);
    }
    for (const hole of inners) {
      holeStarts.push(ptsAll.length);
      for (const p of hole) {
        flat.push(p[0], p[1]);
        ptsAll.push(p);
      }
    }
    const rTris = earcut(flat, holeStarts.length ? holeStarts : undefined, 2);
    const roofVertIds: number[] = [];
    for (let k = 0; k < ptsAll.length; k++) {
      const p = ptsAll[k]!;
      roofVertIds.push(
        mb.pushVertex(
          p[0], topY, p[1],
          0, 1, 0,
          0, 0, 1, h,
          tint, trim,
          b.pick_id, MATERIAL.roofTop, facade, metaW,
          0, seedF, baseY, 0,
          0, 1, 0
        )
      );
    }
    for (let i = 0; i < rTris.length; i += 3) {
      const ia = rTris[i]!;
      const ib = rTris[i + 1]!;
      const ic = rTris[i + 2]!;
      const a = ptsAll[ia]!;
      const bv = ptsAll[ib]!;
      const c = ptsAll[ic]!;
      mb.pushOrientedTri([a[0], topY, a[1]], [bv[0], topY, bv[1]], [c[0], topY, c[1]], 0, 1, 0, roofVertIds[ia]!, roofVertIds[ib]!, roofVertIds[ic]!);
    }

    // Crisp 3D perimeter parapet rim lip around every roof edge (category color, zero radial artifacts!)
    const rimW = 0.05;
    const rimH = 0.045;
    const rimY = topY + rimH;
    for (const { ring, isHole } of allLoops) {
      const smoothN = ringVertexNormals(ring, isHole);
      for (let i = 0; i < ring.length; i++) {
        const j = (i + 1) % ring.length;
        const a = ring[i]!;
        const c = ring[j]!;
        const dx = c[0] - a[0];
        const dz = c[1] - a[1];
        const len = Math.hypot(dx, dz);
        if (len < 0.01) continue;
        // Inward direction into roof deck
        const sign = isHole ? -1 : 1;
        const ox = (-dz / len) * sign;
        const oz = (dx / len) * sign;
        const axIn = a[0] - smoothN[i]![0] * rimW;
        const azIn = a[1] - smoothN[i]![1] * rimW;
        const cxIn = c[0] - smoothN[j]![0] * rimW;
        const czIn = c[1] - smoothN[j]![1] * rimW;
        const onA = smoothN[i]!;
        const onC = smoothN[j]!;
        // Outer vertical rim face
        const r0 = mb.pushVertex(a[0], topY, a[1], ox, 0, oz, 0, 0, len, rimH, tint, trim, b.pick_id, MATERIAL.roofTop, facade, metaW, 0, seedF, baseY, 1, onA[0], 0.3, onA[1]);
        const r1 = mb.pushVertex(c[0], topY, c[1], ox, 0, oz, len, 0, len, rimH, tint, trim, b.pick_id, MATERIAL.roofTop, facade, metaW, 0, seedF, baseY, 1, onC[0], 0.3, onC[1]);
        const r2 = mb.pushVertex(c[0], rimY, c[1], ox, 0, oz, len, rimH, len, rimH, tint, trim, b.pick_id, MATERIAL.roofTop, facade, metaW, 0, seedF, baseY, 1, onC[0], 0.3, onC[1]);
        const r3 = mb.pushVertex(a[0], rimY, a[1], ox, 0, oz, 0, rimH, len, rimH, tint, trim, b.pick_id, MATERIAL.roofTop, facade, metaW, 0, seedF, baseY, 1, onA[0], 0.3, onA[1]);
        mb.pushOrientedTri([a[0], topY, a[1]], [c[0], topY, c[1]], [c[0], rimY, c[1]], ox, 0, oz, r0, r1, r2);
        mb.pushOrientedTri([a[0], topY, a[1]], [c[0], rimY, c[1]], [a[0], rimY, a[1]], ox, 0, oz, r0, r2, r3);
        // Flat top of parapet rim
        const t0 = mb.pushVertex(a[0], rimY, a[1], 0, 1, 0, 0, 0, 1, h, tint, trim, b.pick_id, MATERIAL.roofTop, facade, metaW, 0, seedF, baseY, 1, 0, 1, 0);
        const t1 = mb.pushVertex(c[0], rimY, c[1], 0, 1, 0, 0, 0, 1, h, tint, trim, b.pick_id, MATERIAL.roofTop, facade, metaW, 0, seedF, baseY, 1, 0, 1, 0);
        const t2 = mb.pushVertex(cxIn, rimY, czIn, 0, 1, 0, 0, 0, 1, h, tint, trim, b.pick_id, MATERIAL.roofTop, facade, metaW, 0, seedF, baseY, 1, 0, 1, 0);
        const t3 = mb.pushVertex(axIn, rimY, azIn, 0, 1, 0, 0, 0, 1, h, tint, trim, b.pick_id, MATERIAL.roofTop, facade, metaW, 0, seedF, baseY, 1, 0, 1, 0);
        mb.pushOrientedTri([a[0], rimY, a[1]], [c[0], rimY, c[1]], [cxIn, rimY, czIn], 0, 1, 0, t0, t1, t2);
        mb.pushOrientedTri([a[0], rimY, a[1]], [cxIn, rimY, czIn], [axIn, rimY, azIn], 0, 1, 0, t0, t2, t3);
      }
    }

    for (const part of b.roof_parts ?? []) addRoofPart(part, b.pick_id, metaW, baseY, rimY, h, seedF);

    // Custom satellite-accurate hero roof silhouettes (Visvesvaraya pitched+solar, New Audi fan roof, Civil Workshop 3 barrel vaults, solar panel arrays!)
    if (b.roof_type === "visvesvaraya_pitched_solar") {
      // Maroon/dark-red pitched roof oriented along NNW-SSE axis with crisp solar array strips!
      const [cx, cz] = metersToWorldXZ(b.center_xz[0], b.center_xz[1]);
      const ang = -1.03; // NNW-SSE matching w361838514 orientation (~59° from +X)
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const rPt = (u: number, v: number, y: number): [number, number, number] => [cx + u * ca - v * sa, y, cz + u * sa + v * ca];
      const hw = 0.80, hd = 0.52, rH = 0.20;
      const maroon = srgb("#6e3438") as [number, number, number];
      const solar = srgb("#233a52") as [number, number, number];
      pushRoofQuad3D(rPt(-hw, -hd, rimY), rPt(hw, -hd, rimY), rPt(hw, 0, rimY + rH), rPt(-hw, 0, rimY + rH), maroon, b.pick_id, metaW, baseY, h, seedF);
      pushRoofQuad3D(rPt(-hw, 0, rimY + rH), rPt(hw, 0, rimY + rH), rPt(hw, hd, rimY), rPt(-hw, hd, rimY), maroon, b.pick_id, metaW, baseY, h, seedF);
      pushRoofTri3D(rPt(-hw, -hd, rimY), rPt(-hw, hd, rimY), rPt(-hw, 0, rimY + rH), -ca, 0, -sa, maroon, b.pick_id, metaW, baseY, h, seedF);
      pushRoofTri3D(rPt(hw, hd, rimY), rPt(hw, -hd, rimY), rPt(hw, 0, rimY + rH), ca, 0, sa, maroon, b.pick_id, metaW, baseY, h, seedF);
      // Solar panel bands riding cleanly 0.03 above each slope
      for (const side of [-1, 1]) {
        const y0 = rimY + rH * 0.22 + 0.035;
        const y1 = rimY + rH * 0.82 + 0.035;
        const v0 = side * hd * 0.78;
        const v1 = side * hd * 0.18;
        pushRoofQuad3D(rPt(-0.62, v0, y0), rPt(0.62, v0, y0), rPt(0.62, v1, y1), rPt(-0.62, v1, y1), solar, b.pick_id, metaW, baseY, h, seedF);
      }
    } else if (b.roof_type === "new_audi_fan_roof") {
      // Distinctive sage-green fan/wedge-shaped pitched roof tapering SSE toward Knowledge Park (step_43_shot_1.png)!
      const [cx, cz] = metersToWorldXZ(b.center_xz[0], b.center_xz[1]);
      const ang = -0.22; // Slight tilt matching w1544302866
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const rPt = (u: number, v: number, y: number): [number, number, number] => [cx + u * ca - v * sa, y, cz + u * sa + v * ca];
      const sage = srgb("#6e917d") as [number, number, number];
      const sageDark = srgb("#5b7c69") as [number, number, number];
      const rH = 0.20;
      const rearW = 0.74, frontW = 0.40, zRear = -0.78, zFront = 0.56;
      pushRoofQuad3D(rPt(-rearW, zRear, rimY), rPt(0, zRear, rimY + rH), rPt(0, zFront, rimY + rH * 0.72), rPt(-frontW, zFront, rimY), sage, b.pick_id, metaW, baseY, h, seedF);
      pushRoofQuad3D(rPt(0, zRear, rimY + rH), rPt(rearW, zRear, rimY), rPt(frontW, zFront, rimY), rPt(0, zFront, rimY + rH * 0.72), sageDark, b.pick_id, metaW, baseY, h, seedF);
      pushRoofTri3D(rPt(-rearW, zRear, rimY), rPt(rearW, zRear, rimY), rPt(0, zRear, rimY + rH), sa, 0, -ca, sageDark, b.pick_id, metaW, baseY, h, seedF);
      pushRoofTri3D(rPt(frontW, zFront, rimY), rPt(-frontW, zFront, rimY), rPt(0, zFront, rimY + rH * 0.72), -sa, 0, ca, sage, b.pick_id, metaW, baseY, h, seedF);
    } else if (b.roof_type === "barrel_vaults_3") {
      // 3 crisp white/cream curved barrel-vaulted annex bays (Civil Workshop Annex — step_125_shot_1.png!)
      const [cx, cz] = metersToWorldXZ(b.center_xz[0], b.center_xz[1]);
      const ang = (-28 * Math.PI) / 180;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const rPt = (u: number, v: number, y: number): [number, number, number] => [cx + u * ca - v * sa, y, cz + u * sa + v * ca];
      const vaultCol = srgb("#ebe8e0") as [number, number, number];
      const bayW = 0.46;
      const bayHalfD = 0.50;
      const segs = 10;
      for (const bx of [-0.48, 0, 0.48]) {
        for (let s = 0; s < segs; s++) {
          const t0 = (s / segs) * Math.PI;
          const t1 = ((s + 1) / segs) * Math.PI;
          const x0 = bx - Math.cos(t0) * bayW * 0.5;
          const y0 = rimY + Math.sin(t0) * 0.30;
          const x1 = bx - Math.cos(t1) * bayW * 0.5;
          const y1 = rimY + Math.sin(t1) * 0.30;
          pushRoofQuad3D(rPt(x0, -bayHalfD, y0), rPt(x1, -bayHalfD, y1), rPt(x1, bayHalfD, y1), rPt(x0, bayHalfD, y0), vaultCol, b.pick_id, metaW, baseY, h, seedF);
        }
      }
    } else if (b.roof_type === "solar_flat" && b.area_m2 >= 240) {
      // Crisp blue-slate rooftop solar panel rows matching real satellite photos!
      const [cx, cz] = metersToWorldXZ(b.center_xz[0], b.center_xz[1]);
      let bestLen = 0, ang = 0;
      for (let i = 0; i < outer.length; i++) {
        const p = outer[i]!, q = outer[(i + 1) % outer.length]!;
        const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (l > bestLen) { bestLen = l; ang = Math.atan2(q[1] - p[1], q[0] - p[0]); }
      }
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const solarCol = srgb("#23394f") as [number, number, number];
      const panelW = 0.28, panelD = 0.14;
      const span = Math.min(2.2, Math.sqrt(b.area_m2) * WORLD_SCALE * 0.72);
      const cols = Math.max(1, Math.min(5, Math.floor(span / 0.36)));
      const rows = Math.max(1, Math.min(3, Math.floor(span / 0.42)));
      for (let r = 0; r < rows; r++) {
        const rv = (r - (rows - 1) * 0.5) * 0.28;
        for (let c = 0; c < cols; c++) {
          const cu = (c - (cols - 1) * 0.5) * 0.34;
          const pcx = cx + cu * ca - rv * sa;
          const pcz = cz + cu * sa + rv * ca;
          if (!pointInRingXZ(pcx, pcz, outer) || inners.some((hole) => pointInRingXZ(pcx, pcz, hole))) continue;
          const cPt = (du: number, dv: number): [number, number, number] => [
            pcx + du * ca - dv * sa,
            rimY + 0.045,
            pcz + du * sa + dv * ca,
          ];
          const cPtHi = (du: number, dv: number): [number, number, number] => [
            pcx + du * ca - dv * sa,
            rimY + 0.075,
            pcz + du * sa + dv * ca,
          ];
          pushRoofQuad3D(cPt(-panelW * 0.5, -panelD * 0.5), cPt(panelW * 0.5, -panelD * 0.5), cPtHi(panelW * 0.5, panelD * 0.5), cPtHi(-panelW * 0.5, panelD * 0.5), solarCol, b.pick_id, metaW, baseY, h, seedF);
        }
      }
    }

    buildingRanges.set(b.pick_id, {
      pickId: b.pick_id,
      meshName: b.mesh_name,
      startVertex,
      vertexCount: mb.vertexCount - startVertex,
      isNamed,
    });

    let bMinX = Infinity, bMinZ = Infinity, bMaxX = -Infinity, bMaxZ = -Infinity;
    for (const [px, pz] of outer) {
      if (px < bMinX) bMinX = px;
      if (pz < bMinZ) bMinZ = pz;
      if (px > bMaxX) bMaxX = px;
      if (pz > bMaxZ) bMaxZ = pz;
    }
    buildingFootprints.push({ minX: bMinX, minZ: bMinZ, maxX: bMaxX, maxZ: bMaxZ, outer });
  }

  const final = mb.finalize();
  return {
    ...final,
    vertexCount: mb.vertexCount,
    buildingRanges,
    campusLawns,
    roadSegments,
    buildingFootprints,
    roadCount,
  };
}

/** In-place CPU patch of tint/trimTint/category for one building (used by Shift+D Dev Naming Mode). */
export function patchBuildingStyle(
  mesh: BuiltCampusMesh,
  pickId: number,
  category: CategoryId,
  isNamed: boolean
): { byteOffset: number; byteLength: number } | null {
  const range = mesh.buildingRanges.get(pickId);
  if (!range) return null;
  const pal = CATEGORY_META[category];
  const tint = srgb(pal.wallHex);
  const trim = srgb(pal.trimHex);
  const catIdx = CATEGORY_INDEX[category];
  const metaW = (catIdx & 0xffff) | (isNamed ? 1 << 16 : 0);
  const strideWords = 27;

  for (let i = 0; i < range.vertexCount; i++) {
    const base = (range.startVertex + i) * strideWords;
    const mat = mesh.uintView[base + 17]!;
    if (mat === MATERIAL.facade || mat === MATERIAL.glass || mat === MATERIAL.roofTop) {
      mesh.floatView[base + 10] = tint[0]!;
      mesh.floatView[base + 11] = tint[1]!;
      mesh.floatView[base + 12] = tint[2]!;
      mesh.floatView[base + 13] = trim[0]!;
      mesh.floatView[base + 14] = trim[1]!;
      mesh.floatView[base + 15] = trim[2]!;
      mesh.uintView[base + 19] = metaW >>> 0;
    }
  }
  return {
    byteOffset: range.startVertex * CAMPUS_VERTEX_STRIDE,
    byteLength: range.vertexCount * CAMPUS_VERTEX_STRIDE,
  };
}
