import { Clock, LifeBuoy, LocateFixed, Moon, Radio, RotateCcw, Sun, Sunrise, Sunset, Wrench } from "lucide-react";
import { useState } from "react";

import type { MoodId, MoodMode } from "../campus/types";

interface ControlsBarProps {
  readonly moodMode: MoodMode;
  readonly resolvedMood: MoodId;
  readonly glassClass: string;
  readonly locating: boolean;
  readonly isSharingLive: boolean;
  readonly devMode: boolean;
  /** Hidden when nobody could receive the visitor's position. */
  readonly canShareLive: boolean;
  readonly onEmergency: () => void;
  readonly onSelectMoodMode: (mode: MoodMode) => void;
  readonly onResetView: () => void;
  readonly onLocateMe: () => void;
  readonly onToggleLiveShare: () => void;
  readonly onToggleDev: () => void;
}

const MODE_OPTIONS: readonly { id: MoodMode; label: string; short: string }[] = [
  { id: "auto", label: "Auto", short: "Auto" },
  { id: "morning", label: "Morning", short: "Dawn" },
  { id: "day", label: "Day", short: "Day" },
  { id: "golden", label: "Evening", short: "Dusk" },
  { id: "night", label: "Night", short: "Night" },
];

function MoodIcon({ mode, isDark, cls = "h-4 w-4" }: { mode: MoodMode; isDark: boolean; cls?: string }) {
  if (mode === "auto") return <Clock className={`${cls} ${isDark ? "text-cyan-300" : "text-sky-700"}`} />;
  if (mode === "morning") return <Sunrise className={`${cls} text-orange-400`} />;
  if (mode === "day") return <Sun className={`${cls} text-amber-500`} />;
  if (mode === "golden") return <Sunset className={`${cls} text-orange-500`} />;
  return <Moon className={`${cls} text-indigo-300`} />;
}

export function ControlsBar({
  moodMode,
  resolvedMood,
  glassClass,
  locating,
  isSharingLive,
  devMode,
  canShareLive,
  onEmergency,
  onSelectMoodMode,
  onResetView,
  onLocateMe,
  onToggleLiveShare,
  onToggleDev,
}: ControlsBarProps) {
  const [moodMenuOpen, setMoodMenuOpen] = useState(false);
  const isDark = resolvedMood === "night" || resolvedMood === "golden";
  const btn = `flex h-12 w-12 flex-col gap-0.5 items-center justify-center rounded-2xl transition active:scale-95 ${glassClass} ${
    isDark ? "text-[#f8fafc] hover:bg-white/12" : "text-stone-900 hover:bg-white/95"
  }`;

  const label = "text-[10px] font-semibold leading-none";
  const currentShort = MODE_OPTIONS.find((m) => m.id === moodMode)?.short ?? "AUTO";

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      className="pointer-events-auto flex flex-col items-end gap-2"
    >
      <div className="relative flex items-center">
        {moodMenuOpen && (
          <div
            role="menu"
            aria-label="Select lighting mood"
            className={`rise-in mr-2 flex items-center gap-1 rounded-2xl p-1 ${glassClass} ${
              isDark ? "text-[#f8fafc]" : "text-stone-900"
            }`}
          >
            {MODE_OPTIONS.map((opt) => {
              const active = moodMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onSelectMoodMode(opt.id);
                    setMoodMenuOpen(false);
                  }}
                  className={`flex min-h-[44px] min-w-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-2 py-1 text-[10px] font-semibold transition active:scale-95 ${
                    active
                      ? isDark
                        ? "bg-cyan-400 text-slate-950 shadow"
                        : "bg-stone-950 text-white shadow"
                      : isDark
                      ? "text-[#f8fafc] hover:bg-white/10"
                      : "text-stone-800 hover:bg-stone-900/8"
                  }`}
                >
                  <MoodIcon mode={opt.id} isDark={isDark && !active} cls="h-3.5 w-3.5" />
                  <span className="leading-none">{opt.label}</span>
                </button>
              );
            })}
          </div>
        )}
        <button
          type="button"
          onClick={() => setMoodMenuOpen((v) => !v)}
          title="Lighting mode — tap to choose Auto / Morning / Day / Evening / Night"
          aria-label="Open lighting mode picker"
          aria-expanded={moodMenuOpen}
          className={`${btn} relative flex-col gap-0.5 py-1`}
        >
          <MoodIcon mode={moodMode} isDark={isDark} cls="h-4 w-4" />
          <span className={label}>
            {currentShort}
          </span>
        </button>
      </div>

      <button
        type="button"
        onClick={onLocateMe}
        disabled={locating}
        title="Locate Me (GPS)"
        aria-label="Locate Me on campus"
        className={`${btn} ${locating ? "opacity-60" : ""}`}
      >
        <LocateFixed className={`h-4.5 w-4.5 ${locating ? "animate-pulse text-sky-400" : ""}`} />
        <span className={label}>Me</span>
      </button>
      {(canShareLive || isSharingLive) && <button
        type="button"
        onClick={onToggleLiveShare}
        title={isSharingLive ? "Stop Sharing Live Location" : "Share Live Location"}
        aria-label={isSharingLive ? "Stop sharing live location" : "Share live location"}
        className={`relative flex h-12 w-12 flex-col gap-0.5 items-center justify-center rounded-2xl transition active:scale-95 ${
          isSharingLive
            ? "bg-emerald-600 text-white shadow-lg ring-2 ring-emerald-300/70 hover:bg-emerald-500"
            : `${glassClass} ${isDark ? "text-[#f8fafc] hover:bg-white/12" : "text-stone-900 hover:bg-white/95"}`
        }`}
      >
        {isSharingLive && (
          <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 animate-ping rounded-full bg-emerald-300" />
        )}
        <Radio className="h-4.5 w-4.5" />
        <span className={label}>Share</span>
      </button>}
      <button
        type="button"
        onClick={onResetView}
        title="Reset View"
        aria-label="Reset camera view"
        className={`group ${btn}`}
      >
        <RotateCcw className="h-4.5 w-4.5 transition-transform duration-500 group-active:-rotate-180" />
        <span className={label}>Reset</span>
      </button>
      <button type="button" onClick={onEmergency} aria-label="Emergency contacts" title="Emergency contacts" className={btn}>
        <LifeBuoy className="h-4.5 w-4.5 text-red-500" />
        <span className={label}>Help</span>
      </button>
      {devMode && (
        <button
          type="button"
          onClick={onToggleDev}
          title="Close Dev Mode (Shift+D)"
          aria-label="Dev Mode active"
          className="flex h-11 w-11 items-center justify-center rounded-2xl bg-amber-500 text-slate-950 shadow-lg transition hover:bg-amber-400"
        >
          <Wrench className="h-4.5 w-4.5" />
        </button>
      )}
    </div>
  );
}
