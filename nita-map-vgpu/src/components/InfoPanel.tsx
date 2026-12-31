import { Check, ExternalLink, Footprints, Share2, X } from "lucide-react";
import { useState } from "react";

import { formatMeters, knownFor, metersBetween, nearbyPlaces, placeById, categoryColor, type CampusPlace } from "../campus/places";
import { CATEGORY_META, type SelectedEntity } from "../campus/types";
import { useSheetDrag } from "./useSheetDrag";

interface InfoPanelProps {
  readonly entity: SelectedEntity;
  readonly isNight: boolean;
  readonly glassClass: string;
  readonly devMode: boolean;
  /** Visitor's position in local metres, when known. */
  readonly me: readonly [number, number] | null;
  readonly onDirections: () => void;
  readonly onSelectPlace: (place: CampusPlace) => void;
  readonly onClose: () => void;
}

export function InfoPanel({ entity, isNight, glassClass, devMode, me, onDirections, onSelectPlace, onClose }: InfoPanelProps) {
  const [copied, setCopied] = useState(false);
  const drag = useSheetDrag(onClose);
  const meta = CATEGORY_META[entity.category];
  const place = placeById(entity.id);
  const chips = knownFor(entity);
  const near = place ? nearbyPlaces(place.xz, place.id) : [];
  const muted = isNight ? "text-slate-400" : "text-stone-500";
  const soft = isNight ? "bg-white/10 hover:bg-white/16" : "bg-stone-900/6 hover:bg-stone-900/12";
  const facts = [
    meta.label,
    entity.levels ? `${entity.levels} ${entity.levels === 1 ? "floor" : "floors"}` : null,
    me && place ? `${formatMeters(metersBetween(me, place.xz))} away` : null,
  ].filter(Boolean);

  const handleShare = async () => {
    const url = new URL(window.location.href);
    url.search = "";
    url.searchParams.set("loc", entity.id);
    if (navigator.share && window.matchMedia("(hover: none)").matches) {
      try {
        await navigator.share({ title: entity.displayName, url: url.toString() });
      } catch {
        // Closing the share sheet is not an error.
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(url.toString());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      window.history.replaceState(null, "", url.toString());
    }
  };

  return (
    <aside key={entity.id} aria-label="Place details" data-hud style={drag.style} className={`sheet sheet-in ${glassClass} ${isNight ? "text-slate-50" : "text-stone-900"}`}>
      <div {...drag.handle} className="sheet-grip" />
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-lg font-bold leading-snug">{entity.displayName}</h2>
          <p className={`mt-1 flex flex-wrap items-center gap-x-2 text-[13px] ${muted}`}>
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: meta.trimHex }} />
            <span>{facts.join(", ")}</span>
          </p>
          {devMode && <p className={`font-mono text-[11px] ${muted}`}>{entity.id}</p>}
        </div>
        <button type="button" onClick={onClose} aria-label="Close place details" className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition active:scale-90 ${soft}`}>
          <X className="h-4 w-4" />
        </button>
      </div>

      {entity.kind === "poi" && entity.note && <p className={`mt-2 text-[13px] leading-relaxed ${muted}`}>{entity.note}</p>}

      {chips.length > 0 && (
        <div className="mt-3">
          <h3 className={`text-xs ${muted}`}>Also known for</h3>
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {chips.map((c, i) => (
              <li key={c} style={{ animationDelay: `${120 + i * 35}ms` }} className={`pop-in rounded-lg px-2 py-1 text-xs font-medium ${isNight ? "bg-white/10" : "bg-stone-900/6"}`}>
                {c}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-4 flex gap-2">
        <button type="button" onClick={onDirections} className="btn-go group flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-xl text-sm font-bold text-white transition active:scale-[0.97]">
          <Footprints className="h-4 w-4 transition-transform group-hover:-rotate-12" />
          Walk here
        </button>
        <button type="button" onClick={handleShare} aria-label={copied ? "Link copied" : "Share this place"} title={copied ? "Link copied" : "Share"} className={`flex w-12 items-center justify-center rounded-xl transition active:scale-90 ${copied ? "bg-emerald-600 text-white" : soft}`}>
          {copied ? <Check className="h-4 w-4" /> : <Share2 className="h-4 w-4" />}
        </button>
        <a href={`https://www.google.com/maps?q=${entity.lat.toFixed(6)},${entity.lon.toFixed(6)}`} target="_blank" rel="noopener noreferrer" aria-label="Open in Google Maps" title="Open in Google Maps" className={`flex w-12 items-center justify-center rounded-xl transition active:scale-90 ${soft}`}>
          <ExternalLink className="h-4 w-4" />
        </a>
      </div>

      {near.length > 0 && (
        <div className="mt-4">
          <h3 className={`text-xs ${muted}`}>Close by</h3>
          <ul className="mt-1">
            {near.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => onSelectPlace(p)} className={`-mx-2 flex min-h-[38px] w-[calc(100%+16px)] items-center gap-2.5 rounded-lg px-2 text-left text-[13px] font-medium transition ${isNight ? "hover:bg-white/8" : "hover:bg-stone-900/5"}`}>
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: categoryColor(p.category) }} />
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                  <span className={`tabular-nums ${muted}`}>{formatMeters(metersBetween(p.xz, place!.xz))}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </aside>
  );
}
