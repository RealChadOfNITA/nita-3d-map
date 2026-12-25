import { Check, ExternalLink, Layers, Maximize2, Ruler, Share2, Wrench, X } from "lucide-react";
import { useRef, useState } from "react";

import { CATEGORY_META, type SelectedEntity } from "../campus/types";

interface InfoPanelProps {
  readonly entity: SelectedEntity;
  readonly isNight: boolean;
  readonly glassClass: string;
  readonly devMode: boolean;
  readonly onClose: () => void;
  readonly onOpenDevRename?: () => void;
}

export function InfoPanel({ entity, isNight, glassClass, devMode, onClose, onOpenDevRename }: InfoPanelProps) {
  const [copied, setCopied] = useState(false);
  const [compact, setCompact] = useState(false);
  const dragStartY = useRef<number | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);

  const meta = CATEGORY_META[entity.category];
  const glass = `${glassClass} ${isNight ? "text-[#f8fafc]" : "text-stone-900"}`;
  const muted = isNight ? "text-[#94a3b8]" : "text-stone-500";
  const statBox = isNight
    ? "bg-white/8 border border-white/14"
    : "bg-stone-900/[0.04] border border-stone-900/[0.08]";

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

  const onHandleTouchStart = (e: React.TouchEvent) => {
    dragStartY.current = e.touches[0]?.clientY ?? null;
  };
  const onHandleTouchMove = (e: React.TouchEvent) => {
    if (dragStartY.current === null) return;
    const dy = (e.touches[0]?.clientY ?? dragStartY.current) - dragStartY.current;
    setDragOffsetY(Math.max(-18, Math.min(140, dy)));
  };
  const onHandleTouchEnd = () => {
    if (dragStartY.current === null) return;
    if (dragOffsetY > 75) {
      onClose();
    } else if (dragOffsetY > 28) {
      setCompact(true);
    } else if (dragOffsetY < -10) {
      setCompact(false);
    }
    dragStartY.current = null;
    setDragOffsetY(0);
  };

  return (
    <aside
      aria-label="Selected building details"
      style={{
        bottom: "calc(env(safe-area-inset-bottom, 0px) + 12px)",
        left: "calc(env(safe-area-inset-left, 0px) + 12px)",
        right: "calc(env(safe-area-inset-right, 0px) + 12px)",
        transform: dragOffsetY !== 0 ? `translate3d(0, ${dragOffsetY}px, 0)` : undefined,
      }}
      className={`pointer-events-auto fixed z-30 rounded-3xl p-4 pt-2 transition-transform md:inset-x-auto md:bottom-5 md:left-5 md:right-auto md:w-[348px] md:pt-4 ${glass}`}
    >
      {/* Mobile drag / compact-toggle handle */}
      <button
        type="button"
        onClick={() => setCompact((v) => !v)}
        onTouchStart={onHandleTouchStart}
        onTouchMove={onHandleTouchMove}
        onTouchEnd={onHandleTouchEnd}
        aria-label={compact ? "Expand building details" : "Collapse building details"}
        className="mx-auto mb-1 flex h-6 w-20 items-center justify-center md:hidden"
      >
        <span
          className={`h-1 w-10 rounded-full ${isNight ? "bg-white/35" : "bg-stone-900/25"}`}
        />
      </button>

      <div className="mb-2.5 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
            <span
              className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
              style={{
                backgroundColor: isNight ? "rgba(255,255,255,0.12)" : meta.badgeBg,
                color: isNight ? "#f8fafc" : meta.badgeText,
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
          {!compact && <p className={`mt-0.5 truncate font-mono text-[11px] ${muted}`}>{entity.id}</p>}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close panel"
          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition active:scale-95 ${
            isNight
              ? "bg-white/8 text-[#f8fafc] hover:bg-white/16"
              : "bg-stone-900/6 text-stone-800 hover:bg-stone-900/12"
          }`}
        >
          <X className="h-4.5 w-4.5" />
        </button>
      </div>

      {!compact &&
        (entity.kind === "building" ? (
          <div className="mb-3 grid grid-cols-3 gap-2">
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
          <p className={`mb-3 text-xs leading-relaxed ${muted}`}>
            {entity.note || "Named NIT Agartala landmark mapped from OpenStreetMap node data."}
          </p>
        ))}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={handleShare}
          className={`flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition active:scale-[0.98] ${
            copied
              ? "bg-emerald-600 text-white"
              : isNight
              ? "bg-cyan-400 text-slate-950 hover:bg-cyan-300"
              : "bg-stone-950 text-amber-50 hover:bg-stone-800"
          }`}
        >
          {copied ? <Check className="h-3.5 w-3.5" /> : <Share2 className="h-3.5 w-3.5" />}
          {copied ? "Link Copied" : "Share Link"}
        </button>
        <a
          href={gmapsUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={`flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition active:scale-[0.98] ${
            isNight
              ? "border-white/18 bg-white/10 text-[#f8fafc] hover:bg-white/16"
              : "border-stone-900/14 bg-white/85 text-stone-900 hover:bg-white"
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
          className={`mt-2 flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-dashed px-3 py-1.5 text-xs font-medium transition ${
            isNight
              ? "border-cyan-400/50 text-cyan-200 hover:bg-cyan-400/10"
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
