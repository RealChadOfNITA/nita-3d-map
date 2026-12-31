// Walking routes over the mapped campus roads. Runs entirely in the browser, so it works without a connection.
import { CAMPUS_DATA } from "./types";

type Pt = readonly [number, number];

/** Somewhere a route can start or end, in local metres. */
export interface Place {
  readonly id: string;
  readonly name: string;
  readonly xz: Pt;
  /** Building outline, so the route stops at the wall and not in the middle of the building. */
  readonly outline?: readonly Pt[];
}

export interface WalkRoute {
  readonly points: readonly Pt[];
  readonly meters: number;
  readonly minutes: number;
}

const WALK_METERS_PER_MINUTE = 78;
/** Spacing of route points: close enough for the drawn line and the walker to move smoothly. */
const STEP_M = 8;

interface Edge {
  readonly a: number;
  readonly b: number;
}

const nodes: Pt[] = [];
const links: { to: number; m: number }[][] = [];
const edges: Edge[] = [];

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function buildGraph(): void {
  const index = new Map<string, number>();
  const nodeAt = (p: Pt): number => {
    const key = `${p[0].toFixed(1)},${p[1].toFixed(1)}`;
    let id = index.get(key);
    if (id === undefined) {
      id = nodes.push(p) - 1;
      links.push([]);
      index.set(key, id);
    }
    return id;
  };
  const all: Edge[] = [];
  for (const road of CAMPUS_DATA.roads) {
    for (let i = 1; i < road.points_xz.length; i++) {
      const a = nodeAt(road.points_xz[i - 1]!);
      const b = nodeAt(road.points_xz[i]!);
      if (a === b) continue;
      const m = dist(nodes[a]!, nodes[b]!);
      links[a]!.push({ to: b, m });
      links[b]!.push({ to: a, m });
      all.push({ a, b });
    }
  }
  // Keep only the main connected network, so every start can reach every destination.
  const group = new Array<number>(nodes.length).fill(-1);
  let best = -1;
  let bestSize = 0;
  for (let s = 0; s < nodes.length; s++) {
    if (group[s] !== -1) continue;
    const stack = [s];
    group[s] = s;
    let size = 0;
    while (stack.length) {
      const n = stack.pop()!;
      size++;
      for (const l of links[n]!) if (group[l.to] === -1) { group[l.to] = s; stack.push(l.to); }
    }
    if (size > bestSize) { bestSize = size; best = s; }
  }
  for (const e of all) if (group[e.a] === best) edges.push(e);
}

function closestOnSegment(p: Pt, a: Pt, b: Pt): Pt {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (dx * dx + dz * dz || 1)));
  return [a[0] + dx * t, a[1] + dz * t];
}

function snapToRoad(p: Pt): { edge: Edge; at: Pt } {
  let best = edges[0]!, at: Pt = nodes[best.a]!, d = Infinity;
  for (const e of edges) {
    const q = closestOnSegment(p, nodes[e.a]!, nodes[e.b]!);
    const m = dist(p, q);
    if (m < d) { d = m; best = e; at = q; }
  }
  return { edge: best, at };
}

function doorstep(place: Place, from: Pt): Pt {
  if (!place.outline) return place.xz;
  let best: Pt = place.xz, d = Infinity;
  place.outline.forEach((a, i) => {
    const q = closestOnSegment(from, a, place.outline![(i + 1) % place.outline!.length]!);
    const m = dist(from, q);
    if (m < d) { d = m; best = q; }
  });
  return best;
}

export function findWalkRoute(from: Place, to: Place): WalkRoute | null {
  if (from.id === to.id) return null;
  if (nodes.length === 0) buildGraph();
  const s = snapToRoad(from.xz);
  const t = snapToRoad(to.xz);

  let road: Pt[];
  if (s.edge === t.edge) {
    road = [s.at, t.at];
  } else {
    const cost = new Array<number>(nodes.length).fill(Infinity);
    const prev = new Array<number>(nodes.length).fill(-1);
    const done = new Array<boolean>(nodes.length).fill(false);
    const open = new Set<number>();
    for (const n of [s.edge.a, s.edge.b]) { cost[n] = dist(s.at, nodes[n]!); open.add(n); }
    while (open.size) {
      let n = -1;
      for (const k of open) if (n === -1 || cost[k]! < cost[n]!) n = k;
      open.delete(n);
      done[n] = true;
      if (done[t.edge.a] && done[t.edge.b]) break;
      for (const l of links[n]!) {
        const c = cost[n]! + l.m;
        if (c < cost[l.to]!) { cost[l.to] = c; prev[l.to] = n; open.add(l.to); }
      }
    }
    const viaA = cost[t.edge.a]! + dist(nodes[t.edge.a]!, t.at);
    const viaB = cost[t.edge.b]! + dist(nodes[t.edge.b]!, t.at);
    road = [t.at];
    for (let n = viaA <= viaB ? t.edge.a : t.edge.b; n !== -1; n = prev[n]!) road.push(nodes[n]!);
    road.push(s.at);
    road.reverse();
  }

  const raw: Pt[] = [doorstep(from, s.at), ...road, doorstep(to, t.at)];
  const points: Pt[] = [raw[0]!];
  let meters = 0;
  for (let i = 1; i < raw.length; i++) {
    const a = raw[i - 1]!, b = raw[i]!;
    const m = dist(a, b);
    if (m < 0.05) continue;
    meters += m;
    const n = Math.ceil(m / STEP_M);
    for (let k = 1; k <= n; k++) points.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return points.length < 2 ? null : { points, meters, minutes: Math.max(1, Math.round(meters / WALK_METERS_PER_MINUTE)) };
}
