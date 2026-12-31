import { HOME_VIEW } from "../vgpu/pipeline";
import type { CampusRendererHandle } from "../vgpu/renderer";
import type { WalkRoute } from "./routing";
import { metersToWorldXZ } from "./types";

export const prefersStill = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Runs `step(0..1)` every frame. Returns a function that stops it early. */
function animate(ms: number, step: (t: number) => void, onDone?: () => void): () => void {
  let raf = 0;
  const t0 = performance.now();
  const tick = () => {
    const t = Math.min(1, (performance.now() - t0) / ms);
    step(t);
    if (t < 1) raf = requestAnimationFrame(tick);
    else onDone?.();
  };
  raf = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(raf);
}

/** Opening shot: starts high above the campus and settles into the home view. */
export function openingSweep(map: CampusRendererHandle): () => void {
  const [x, , z] = HOME_VIEW.target;
  const frame = (t: number) => {
    const k = 1 - (1 - t) ** 3;
    const mix = (a: number, b: number) => a + (b - a) * k;
    map.flyToWorldXZ(x, z, mix(178, HOME_VIEW.distance), mix(1.15, HOME_VIEW.pitch), mix(HOME_VIEW.yaw + 1.1, HOME_VIEW.yaw));
  };
  frame(0);
  return animate(2600, frame);
}

/** Shows the whole route, leaving room for the panel. */
export function frameRoute(map: CampusRendererHandle, route: WalkRoute): void {
  const pts = route.points.map(([x, z]) => metersToWorldXZ(x, z));
  const xs = pts.map((p) => p[0]), zs = pts.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  const distance = Math.max(20, Math.min(150, 12 + Math.hypot(x1 - x0, z1 - z0) * 1.75));
  // The sheet covers the lower part of a phone, so aim a little towards the camera.
  const shift = window.innerWidth < 768 ? distance * 0.13 : 0;
  map.flyToWorldXZ((x0 + x1) / 2 + Math.sin(HOME_VIEW.yaw) * shift, (z0 + z1) / 2 + Math.cos(HOME_VIEW.yaw) * shift, distance, 0.92, HOME_VIEW.yaw);
}

/** Flies along behind an imaginary walker. */
export function previewWalk(map: CampusRendererHandle, route: WalkRoute, onProgress: (t: number) => void, onDone: () => void): () => void {
  const n = route.points.length - 1;
  const at = (f: number): [number, number] => {
    const i = Math.min(n - 1, Math.max(0, Math.floor(f)));
    const a = route.points[i]!, b = route.points[i + 1]!;
    const k = Math.min(1, Math.max(0, f - i));
    return metersToWorldXZ(a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k);
  };
  let yaw: number | null = null;
  let last = performance.now();
  return animate(Math.max(5000, Math.min(20000, route.meters * 18)), (t) => {
    const f = t * n;
    const [x, z] = at(f);
    const [bx, bz] = at(Math.max(0, f - 3));
    const [ax, az] = at(Math.min(n, f + 6));
    const want = Math.atan2(-(ax - bx), -(az - bz));
    const now = performance.now();
    if (yaw === null) yaw = want;
    // Turn the short way round, and gently, so corners do not whip the camera.
    const turn = Math.atan2(Math.sin(want - yaw), Math.cos(want - yaw));
    yaw += turn * (1 - Math.exp(-(now - last) / 650));
    last = now;
    map.flyToWorldXZ(x, z, 15, 0.6, yaw);
    onProgress(t);
  }, onDone);
}
