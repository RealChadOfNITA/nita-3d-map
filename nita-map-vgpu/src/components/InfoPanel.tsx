import { Check, ExternalLink, Layers, Maximize2, Ruler, Share2, Wrench, X } from "lucide-react";
import { useState } from "react";

import { CATEGORY_META, type SelectedEntity } from "../campus/types";

interface InfoPanelProps {
  readonly entity: SelectedEntity;
  readonly isNight: boolean;
  readonly devMode: boolean;
  readonly onClose: () => void;
  readonly onOpenDevRename?: () => void;
}

export function InfoPanel({ entity, isNight, devMode, onClose, onOpenDevRename }: InfoPanelProps) {
  const [copied, setCopied] = useState(false);
  const meta = CATEGORY_META[entity.category];
  const glass = isNight ? "glass-dark text-slate-100" : "glass-light text-stone-900";
  const muted = isNight ? "text-slate-400" : "text-stone-500";
  const statBox = isNight
    ? "bg-white/6 border border-white/10"
    : "bg-stone-900/[0.035] border border-stone-900/[0.06]";

  const gmapsUrl = `https://www.google.com/maps?q=${entity.lat.toFixed(6)},${entity.lon.toFixed(6)}`;

  const handleShare = async () => {
    const url = new URL(window.location.href);
    url.searchParams.set("loc", entity.id);
    try {
      await navigator.clipboard.writeText(url.toString());
    } catch {
      window.history.replaceState(null, "", url.toString());
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <aside
      aria-label="Selected building details"
      className={`pointer-events-auto fixed inset-x-3 bottom-3 z-30 rounded-3xl p-4 transition-all md:inset-x-auto md:bottom-5 md:left-5 md:w-[340px] ${glass}`}
    >
      <div className="mb-2.5 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
            <span
              className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
              style={{
                backgroundColor: isNight ? "rgba(255,255,255,0.1)" : meta.badgeBg,
                color: isNight ? "#f1f5f9" : meta.badgeText,
              }}
            >
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: meta.trimHex }} />
              {meta.label}
            </span>
            {entity.kind === "poi" && (
              <span className={`text-[11px] font-medium ${muted}`}>Landmark Pin</span>
            )}
            {entity.kind === "building" && entity.source === "gmaps_pin_footprint" && (
              <span className={`text-[11px] font-medium ${muted}`}>Google Maps Pin</span>
            )}
          </div>
          <h2 className="font-display break-words text-base font-bold leading-snug">{entity.displayName}</h2>
          <p className={`mt-0.5 truncate font-mono text-[11px] ${muted}`}>{entity.id}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close panel"
          className={`shrink-0 rounded-full p-1.5 transition ${
            isNight ? "hover:bg-white/10" : "hover:bg-stone-900/10"
          }`}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {entity.kind === "building" ? (
        <div className="mb-3.5 grid grid-cols-3 gap-2">
          <div className={`rounded-2xl px-2.5 py-2 ${statBox}`}>
            <div className={`flex items-center gap-1 text-[10px] font-medium uppercase tracking-wider ${muted}`}>
              <Layers className="h-3 w-3" /> Floors
            </div>
            <div className="mt-0.5 font-mono text-sm font-semibold">
              {entity.levels !== null ? Number(entity.levels.toFixed(1)) : "—"}
            </div>
          </div>
          <div className={`rounded-2xl px-2.5 py-2 ${statBox}`}>
            <div className={`flex items-center gap-1 text-[10px] font-medium uppercase tracking-wider ${muted}`}>
              <Ruler className="h-3 w-3" /> Height
            </div>
            <div className="mt-0.5 font-mono text-sm font-semibold">
              {entity.heightM !== null ? `${entity.heightM.toFixed(1)} m` : "—"}
            </div>
          </div>
          <div className={`rounded-2xl px-2.5 py-2 ${statBox}`}>
            <div className={`flex items-center gap-1 text-[10px] font-medium uppercase tracking-wider ${muted}`}>
              <Maximize2 className="h-3 w-3" /> Area
            </div>
            <div className="mt-0.5 font-mono text-sm font-semibold">
              {entity.areaM2 !== null ? `${Math.round(entity.areaM2)} m²` : "—"}
            </div>
          </div>
        </div>
      ) : (
        <p className={`mb-3.5 text-xs leading-relaxed ${muted}`}>
          {entity.note || "Named NIT Agartala landmark mapped from OpenStreetMap node data."}
        </p>
      )}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={handleShare}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition ${
            copied
              ? "bg-emerald-600 text-white"
              : isNight
              ? "bg-amber-400 text-slate-950 hover:bg-amber-300"
              : "bg-stone-900 text-amber-50 hover:bg-stone-800"
          }`}
        >
          {copied ? <Check className="h-3.5 w-3.5" /> : <Share2 className="h-3.5 w-3.5" />}
          {copied ? "Link Copied" : "Share Link"}
        </button>
        <a
          href={gmapsUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
            isNight
              ? "border-white/15 bg-white/8 text-slate-100 hover:bg-white/14"
              : "border-stone-900/12 bg-white/75 text-stone-800 hover:bg-white"
          }`}
        >
          <ExternalLink className="h-3.5 w-3.5" />
          Google Maps
        </a>
      </div>

      {devMode && entity.kind === "building" && onOpenDevRename && (
        <button
          type="button"
          onClick={onOpenDevRename}
          className={`mt-2 flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed px-3 py-1.5 text-xs font-medium transition ${
            isNight
              ? "border-amber-400/50 text-amber-300 hover:bg-amber-400/10"
              : "border-amber-700/40 text-amber-900 hover:bg-amber-500/10"
          }`}
        >
          <Wrench className="h-3.5 w-3.5" />
          Rename / Recategorize in Dev Mode
        </button>
      )}
    </aside>
  );
}
