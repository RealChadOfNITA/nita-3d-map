import { Radio, ShieldAlert } from "lucide-react";
import { forwardRef, useImperativeHandle, useRef } from "react";

import type { LiveUser, SosAlert } from "../realtime/campus_realtime";

export interface ProjectedLivePoint {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly visible: boolean;
}

export interface LiveLayerHandle {
  update(points: readonly ProjectedLivePoint[]): void;
}

interface LiveLayerProps {
  readonly users: readonly LiveUser[];
  readonly alerts: readonly SosAlert[];
  readonly selfId: string;
  readonly onFocusLocation: (lat: number, lon: number, label: string) => void;
}

export const LiveLayer = forwardRef<LiveLayerHandle, LiveLayerProps>(function LiveLayer(
  { users, alerts, selfId, onFocusLocation },
  ref
) {
  const els = useRef<Record<string, HTMLElement | null>>({});

  useImperativeHandle(ref, () => ({
    update(points) {
      const seen = new Set<string>();
      for (const p of points) {
        const el = els.current[p.id];
        if (!el) continue;
        seen.add(p.id);
        if (!p.visible) {
          el.style.opacity = "0";
          el.style.pointerEvents = "none";
        } else {
          el.style.opacity = "1";
          el.style.pointerEvents = "auto";
          el.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0) translate(-50%, -100%)`;
        }
      }
      for (const [id, el] of Object.entries(els.current)) {
        if (el && !seen.has(id)) {
          el.style.opacity = "0";
          el.style.pointerEvents = "none";
        }
      }
    },
  }));

  return (
    <div className="pointer-events-none fixed inset-0 z-10 overflow-hidden">
      {users.map((u) => {
        const isSelf = u.id === selfId;
        return (
          <button
            key={`u_${u.id}`}
            ref={(el) => {
              els.current[`u_${u.id}`] = el;
            }}
            type="button"
            onClick={() => onFocusLocation(u.lat, u.lon, u.name)}
            style={{ opacity: 0, willChange: "transform, opacity" }}
            className="absolute left-0 top-0 flex flex-col items-center gap-0.5"
          >
            <span className="flex items-center gap-1 whitespace-nowrap rounded-full border border-white/85 bg-slate-900/88 px-2 py-0.5 text-[10px] font-bold text-white shadow-lg backdrop-blur-md">
              <Radio className="h-2.5 w-2.5 text-emerald-400" />
              {u.name}
              {isSelf ? " (You)" : ""}
            </span>
            <span className="relative flex h-5 w-5 items-center justify-center">
              <span
                className="absolute h-5 w-5 animate-ping rounded-full opacity-55"
                style={{ backgroundColor: u.color }}
              />
              <span
                className="relative h-3.5 w-3.5 rounded-full border-2 border-white shadow-md"
                style={{ backgroundColor: u.color }}
              />
            </span>
          </button>
        );
      })}

      {alerts.map((a) => (
        <button
          key={`s_${a.id}`}
          ref={(el) => {
            els.current[`s_${a.id}`] = el;
          }}
          type="button"
          onClick={() => onFocusLocation(a.lat, a.lon, `SOS: ${a.tag}`)}
          style={{ opacity: 0, willChange: "transform, opacity" }}
          className="absolute left-0 top-0 flex flex-col items-center"
        >
          <span className="mb-1 flex items-center gap-1 whitespace-nowrap rounded-full bg-red-600 px-2.5 py-0.5 text-[10px] font-black uppercase tracking-wider text-white shadow-xl ring-2 ring-white/85">
            <ShieldAlert className="h-3 w-3" />
            SOS · {a.tag}
          </span>
          {/* Pulsing red vertical beacon stem + concentric sonar rings */}
          <span className="relative flex h-12 w-12 items-end justify-center">
            <span className="absolute bottom-1 h-11 w-1 rounded-full bg-gradient-to-t from-red-600 to-red-300/60 shadow-[0_0_12px_rgba(220,38,38,0.9)]" />
            <span className="absolute bottom-0 h-8 w-8 animate-ping rounded-full border-2 border-red-500 bg-red-500/25" />
            <span className="relative h-4 w-4 rounded-full border-2 border-white bg-red-600 shadow-[0_0_16px_rgba(239,68,68,1)]" />
          </span>
        </button>
      ))}
    </div>
  );
});
