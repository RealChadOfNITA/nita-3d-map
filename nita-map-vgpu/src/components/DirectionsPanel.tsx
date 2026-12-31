import { ArrowUpDown, LocateFixed, Pause, Play, X } from "lucide-react";

import { formatMeters, placeById, type CampusPlace } from "../campus/places";
import type { Place, WalkRoute } from "../campus/routing";
import { useSheetDrag } from "./useSheetDrag";

interface DirectionsPanelProps {
  readonly from: Place;
  readonly to: Place;
  readonly route: WalkRoute | null;
  readonly isNight: boolean;
  readonly glassClass: string;
  readonly locating: boolean;
  readonly walking: boolean;
  readonly onUseMyLocation: () => void;
  readonly onSetFrom: (place: CampusPlace) => void;
  readonly onSwap: () => void;
  readonly onToggleWalk: () => void;
  readonly onClose: () => void;
}

const STARTS = ["poi_gate_1", "poi_gate_2", "poi_gate_3"].map(placeById).filter((p): p is CampusPlace => Boolean(p));

export function DirectionsPanel({ from, to, route, isNight, glassClass, locating, walking, onUseMyLocation, onSetFrom, onSwap, onToggleWalk, onClose }: DirectionsPanelProps) {
  const drag = useSheetDrag(onClose);
  const muted = isNight ? "text-slate-400" : "text-stone-500";
  const soft = isNight ? "bg-white/10 hover:bg-white/16" : "bg-stone-900/6 hover:bg-stone-900/12";
  const chosen = isNight ? "bg-slate-100 text-slate-950" : "bg-stone-900 text-white";
  const chip = "min-h-[36px] rounded-lg px-3 text-xs font-semibold transition active:scale-95";

  return (
    <aside aria-label="Walking directions" data-hud style={drag.style} className={`sheet sheet-in ${glassClass} ${isNight ? "text-slate-50" : "text-stone-900"}`}>
      <div {...drag.handle} className="sheet-grip" />
      <div className="flex items-start justify-between gap-3">
        <div aria-live="polite" key={route ? `${from.id}>${to.id}` : "none"} className="rise-in">
          {route ? (
            <p className="font-display text-2xl font-bold tabular-nums leading-tight">
              {route.minutes} min
              <span className={`ml-2 font-sans text-sm font-medium ${muted}`}>{formatMeters(route.meters)} walk</span>
            </p>
          ) : (
            <p className="font-display text-base font-bold">You are already there</p>
          )}
        </div>
        <button type="button" onClick={onClose} aria-label="Close directions" className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition active:scale-90 ${soft}`}>
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-2 flex items-center gap-3">
        <div className="min-w-0 flex-1 text-sm">
          <p className="flex items-center gap-2.5">
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full border-2 ${isNight ? "border-cyan-400" : "border-blue-600"}`} />
            <span className="truncate font-medium">{from.name}</span>
          </p>
          <span className={`ml-1 block h-3 border-l-2 border-dotted ${isNight ? "border-white/30" : "border-stone-900/25"}`} />
          <p className="flex items-center gap-2.5">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#e5484d]" />
            <span className="truncate font-semibold">{to.name}</span>
          </p>
        </div>
        <button type="button" onClick={onSwap} aria-label="Swap start and destination" title="Swap" className={`group flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition active:scale-90 ${soft}`}>
          <ArrowUpDown className="h-4 w-4 transition-transform duration-300 group-active:rotate-180" />
        </button>
      </div>

      {!walking && (
        <>
          <p className={`mt-3 text-xs ${muted}`}>Start from here, or tap any building on the map</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <button type="button" onClick={onUseMyLocation} disabled={locating} className={`${chip} flex items-center gap-1.5 ${from.id === "me" ? chosen : soft}`}>
              <LocateFixed className={`h-3.5 w-3.5 ${locating ? "animate-pulse" : ""}`} />
              {locating ? "Finding you…" : "My location"}
            </button>
            {STARTS.map((p) => (
              <button key={p.id} type="button" onClick={() => onSetFrom(p)} className={`${chip} ${from.id === p.id ? chosen : soft}`}>
                {p.name}
              </button>
            ))}
          </div>
        </>
      )}

      {route && (
        <button type="button" onClick={onToggleWalk} className="btn-go mt-4 flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl text-sm font-bold text-white transition active:scale-[0.97]">
          {walking ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
          {walking ? "Stop preview" : "Preview the walk"}
        </button>
      )}
    </aside>
  );
}
