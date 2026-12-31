import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";

export interface RouteLayerHandle {
  /** Screen positions of the route points for the current frame. */
  update(points: readonly { x: number; y: number; front: boolean }[]): void;
  /** Pins the walker to a share of the route (0-1), or null to let it stroll on its own. */
  setWalker(progress: number | null): void;
}

interface RouteLayerProps {
  /** Changes whenever a new route is shown, which replays the drawing animation. */
  readonly routeKey: string | null;
  readonly isNight: boolean;
}

const DRAW_MS = 1100;
const prefersStill = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Draws the walking route over the map and keeps it glued to the ground as the camera moves. */
export const RouteLayer = forwardRef<RouteLayerHandle, RouteLayerProps>(function RouteLayer({ routeKey, isNight }, ref) {
  const casing = useRef<SVGPathElement>(null);
  const line = useRef<SVGPathElement>(null);
  const flow = useRef<SVGPathElement>(null);
  const start = useRef<SVGGElement>(null);
  const end = useRef<SVGGElement>(null);
  const walker = useRef<SVGGElement>(null);
  const startedAt = useRef(0);
  const pinned = useRef<number | null>(null);

  useEffect(() => {
    startedAt.current = performance.now();
    pinned.current = null;
  }, [routeKey]);

  useImperativeHandle(ref, () => ({
    setWalker(progress) {
      pinned.current = progress;
    },
    update(points) {
      if (!casing.current || !line.current || !flow.current) return;
      const n = points.length;
      const still = prefersStill();
      const age = performance.now() - startedAt.current;
      const drawn = still ? 1 : 1 - (1 - Math.min(1, age / DRAW_MS)) ** 3;
      const last = (n - 1) * drawn;

      const at = (f: number) => {
        const i = Math.max(0, Math.min(n - 1, Math.floor(f)));
        const a = points[i]!, b = points[Math.min(n - 1, i + 1)]!;
        const k = f - i;
        return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, front: a.front && b.front };
      };
      let d = "";
      let pen = false;
      const to = (p: { x: number; y: number; front: boolean }) => {
        if (!p.front) { pen = false; return; }
        d += `${pen ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
        pen = true;
      };
      for (let i = 0; i <= Math.floor(last); i++) to(points[i]!);
      if (last < n - 1) to(at(last));
      casing.current.setAttribute("d", d);
      line.current.setAttribute("d", d);
      flow.current.setAttribute("d", d);

      const place = (el: SVGGElement | null, p: { x: number; y: number; front: boolean }, show: boolean) => {
        if (!el) return;
        el.style.opacity = show && p.front ? "1" : "0";
        if (p.front) el.setAttribute("transform", `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`);
      };
      place(start.current, points[0]!, true);
      place(end.current, points[n - 1]!, drawn > 0.96);
      const stroll = Math.max(5000, n * 90);
      const progress = pinned.current ?? ((age - DRAW_MS) % (stroll + 900)) / stroll;
      place(walker.current, at(Math.min(1, Math.max(0, progress)) * (n - 1)), pinned.current !== null || (!still && age > DRAW_MS && progress <= 1));
    },
  }));

  if (!routeKey) return null;
  const color = isNight ? "#22d3ee" : "#1d6fe8";
  return (
    <svg aria-hidden className="pointer-events-none fixed inset-0 z-[9] h-full w-full" fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path ref={casing} stroke={isNight ? "#06202b" : "#ffffff"} strokeWidth={10} opacity={0.92} />
      <path ref={line} stroke={color} strokeWidth={6} />
      <path ref={flow} className="route-flow" stroke={isNight ? "#e6fbff" : "#ffffff"} strokeWidth={2} strokeDasharray="2 14" opacity={0.95} />
      <g ref={start} style={{ opacity: 0 }}>
        <circle r={7} fill="#ffffff" stroke={color} strokeWidth={4} />
      </g>
      <g ref={end} style={{ opacity: 0 }}>
        <circle r={9} className="route-pulse" fill="#e5484d" />
        <path className="route-drop" d="M0 0C-3-8-11-13-11-22a11 11 0 1 1 22 0C11-13 3-8 0 0Z" fill="#e5484d" stroke="#ffffff" strokeWidth={2} />
        <circle className="route-drop" cy={-22} r={4} fill="#ffffff" />
      </g>
      <g ref={walker} style={{ opacity: 0 }}>
        <circle r={13} fill={color} opacity={0.25} />
        <circle r={8} fill="#ffffff" stroke={color} strokeWidth={3} />
        <circle r={3} fill={color} />
      </g>
    </svg>
  );
});
