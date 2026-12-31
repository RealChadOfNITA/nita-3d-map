import { MapPin } from "lucide-react";
import { forwardRef, useImperativeHandle, useRef } from "react";

import {
  CAMPUS_DATA,
  CATEGORY_META,
  filterIncludesCategory,
  type FilterPillId,
  type PoiMarkerData,
} from "../campus/types";
import type { ProjectedPin } from "../vgpu/renderer";

export interface PoiMarkersHandle {
  update(
    pins: ProjectedPin[],
    gpsPin: { x: number; y: number; visible: boolean } | null,
    cameraDistance: number
  ): void;
}

interface PoiMarkersProps {
  readonly isNight: boolean;
  readonly selectedId: string | null;
  readonly activeFilter: FilterPillId;
  readonly showAllPois: boolean;
  readonly onSelectPoi: (poi: PoiMarkerData) => void;
}

export const PoiMarkers = forwardRef<PoiMarkersHandle, PoiMarkersProps>(function PoiMarkers(
  { isNight, selectedId, activeFilter, showAllPois, onSelectPoi },
  ref
) {
  const pinEls = useRef<Record<string, HTMLButtonElement | null>>({});
  const gpsEl = useRef<HTMLDivElement | null>(null);
  const hudAt = useRef(0);
  const hudRects = useRef<[number, number, number, number][]>([]);
  const filterRef = useRef(activeFilter);
  const selectedRef = useRef(selectedId);
  const showAllRef = useRef(showAllPois);
  filterRef.current = activeFilter;
  selectedRef.current = selectedId;
  showAllRef.current = showAllPois;

  const poiById = useRef<Record<string, PoiMarkerData>>({});
  if (Object.keys(poiById.current).length === 0) {
    for (const p of CAMPUS_DATA.poi_markers) poiById.current[p.id] = p;
  }

  useImperativeHandle(ref, () => ({
    update(pins, gpsPin, cameraDistance) {
      const filter = filterRef.current;
      const sel = selectedRef.current;
      const showAll = showAllRef.current;

      const candidates = pins
        .map((p) => {
          const data = poiById.current[p.id];
          if (!data || !p.visible) return null;
          const isSelected = sel === p.id;
          const matchesFilter = filterIncludesCategory(filter, data.category);
          const isPrimary = data.priority !== "secondary";
          const eligible =
            isSelected ||
            showAll ||
            (isPrimary && (filter === "all" || matchesFilter)) ||
            (!isPrimary && (cameraDistance < 76 || (filter !== "all" && matchesFilter)));
          if (!eligible) return null;
          const rank = isSelected ? 0 : isPrimary ? 1 : 2;
          return { p, data, isSelected, matchesFilter, rank };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null)
        .sort((a, b) => a.rank - b.rank);

      // Labels keep clear of the header and open panels instead of sliding underneath them.
      const now = performance.now();
      if (now - hudAt.current > 250) {
        hudAt.current = now;
        hudRects.current = Array.from(document.querySelectorAll("[data-hud]"), (el) => {
          const r = el.getBoundingClientRect();
          return [r.left, r.top, r.right, r.bottom];
        });
      }
      const placedRects: [number, number, number, number][] = [...hudRects.current];
      const shownIds = new Set<string>();
      const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
      const vh = typeof window !== "undefined" ? window.innerHeight : 800;

      for (const item of candidates) {
        const { p, data, isSelected, matchesFilter, rank } = item;
        const el = pinEls.current[p.id];
        if (!el) continue;

        const estW = Math.min(200, Math.max(58, data.display_name.length * 6.5 + 30));
        const estH = 26;
        const px = Math.max(estW * 0.5 + 8, Math.min(vw - estW * 0.5 - 8, p.x));
        const py = Math.max(estH + 8, Math.min(vh - 8, p.y));
        const rect: [number, number, number, number] = [px - estW * 0.5 - 4, py - estH - 4, px + estW * 0.5 + 4, py + 4];

        const collides =
          !showAll &&
          !isSelected &&
          placedRects.some((r) => !(rect[2] < r[0] || rect[0] > r[2] || rect[3] < r[1] || rect[1] > r[3]));

        if (collides && rank >= 1) continue;
        placedRects.push(rect);
        shownIds.add(p.id);

        el.style.opacity = filter !== "all" && !matchesFilter && !isSelected ? "0.42" : "1";
        el.style.pointerEvents = "auto";
        el.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0) translate(-50%, -100%)`;
      }

      for (const p of pins) {
        if (!shownIds.has(p.id)) {
          const el = pinEls.current[p.id];
          if (el) {
            el.style.opacity = "0";
            el.style.pointerEvents = "none";
          }
        }
      }
      if (gpsEl.current) {
        if (!gpsPin || !gpsPin.visible) {
          gpsEl.current.style.opacity = "0";
        } else {
          gpsEl.current.style.opacity = "1";
          gpsEl.current.style.transform = `translate3d(${gpsPin.x.toFixed(1)}px, ${gpsPin.y.toFixed(1)}px, 0) translate(-50%, -50%)`;
        }
      }
    },
  }));

  return (
    <div className="pointer-events-none fixed inset-0 z-10 overflow-hidden">
      {CAMPUS_DATA.poi_markers.map((poi) => {
        const meta = CATEGORY_META[poi.category];
        const isSelected = selectedId === poi.id;
        return (
          <button
            key={poi.id}
            ref={(el) => {
              pinEls.current[poi.id] = el;
            }}
            type="button"
            onClick={() => onSelectPoi(poi)}
            style={{
              opacity: 0,
              willChange: "transform, opacity",
            }}
            className={`absolute left-0 top-0 flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-1 font-display text-xs font-medium shadow-md transition-colors ${
              isSelected
                ? "border-amber-400 bg-amber-400 text-slate-950"
                : isNight
                ? "border-white/22 bg-[#0a0e18]/90 text-[#f8fafc] hover:bg-slate-800/95"
                : "border-white/90 bg-white/92 text-stone-800 hover:bg-white"
            }`}
          >
            <MapPin
              className="h-3 w-3 shrink-0"
              style={{ color: isSelected ? "#0f172a" : meta.trimHex }}
            />
            <span>{poi.display_name}</span>
          </button>
        );
      })}

      <div
        ref={gpsEl}
        style={{ opacity: 0, willChange: "transform, opacity" }}
        className="pointer-events-none absolute left-0 top-0 flex h-6 w-6 items-center justify-center"
      >
        <span className="absolute h-6 w-6 animate-ping rounded-full bg-sky-500/45" />
        <span className="relative h-3.5 w-3.5 rounded-full border-2 border-white bg-sky-500 shadow-lg" />
      </div>
    </div>
  );
});
