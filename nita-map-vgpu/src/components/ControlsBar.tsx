import { Clock, LocateFixed, Moon, Radio, RotateCcw, Sun, Sunset, Wrench } from "lucide-react";

import type { MoodId, MoodMode } from "../campus/types";

interface ControlsBarProps {
  readonly moodMode: MoodMode;
  readonly resolvedMood: MoodId;
  readonly locating: boolean;
  readonly isSharingLive: boolean;
  readonly devMode: boolean;
  readonly onCycleMoodMode: () => void;
  readonly onResetView: () => void;
  readonly onLocateMe: () => void;
  readonly onToggleLiveShare: () => void;
  readonly onToggleDev: () => void;
}

const MODE_LABELS: Record<MoodMode, { short: string; title: string }> = {
  auto: { short: "AUTO", title: "Lighting: Auto (real-time clock) — tap to switch to Day" },
  day: { short: "DAY", title: "Lighting: Day — tap to switch to Evening" },
  golden: { short: "EVE", title: "Lighting: Evening / Golden Hour — tap to switch to Night" },
  night: { short: "NGT", title: "Lighting: Night — tap to switch to Auto" },
};

export function ControlsBar({
  moodMode,
  resolvedMood,
  locating,
  isSharingLive,
  devMode,
  onCycleMoodMode,
  onResetView,
  onLocateMe,
  onToggleLiveShare,
  onToggleDev,
}: ControlsBarProps) {
  const isNight = resolvedMood === "night" || resolvedMood === "golden";
  const btn = `flex h-10 w-10 items-center justify-center rounded-2xl transition active:scale-95 ${
    isNight
      ? "glass-dark text-slate-100 hover:bg-slate-800/90"
      : "glass-light text-stone-800 hover:bg-white/95"
  }`;

  const moodInfo = MODE_LABELS[moodMode];

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      className="pointer-events-auto flex flex-col items-end gap-2"
    >
      <button
        type="button"
        onClick={onCycleMoodMode}
        title={moodInfo.title}
        aria-label={moodInfo.title}
        className={`${btn} relative flex-col gap-0.5 py-1`}
      >
        {moodMode === "auto" ? (
          <Clock className={`h-3.5 w-3.5 ${isNight ? "text-cyan-300" : "text-amber-700"}`} />
        ) : moodMode === "day" ? (
          <Sun className="h-3.5 w-3.5 text-amber-500" />
        ) : moodMode === "golden" ? (
          <Sunset className="h-3.5 w-3.5 text-orange-500" />
        ) : (
          <Moon className="h-3.5 w-3.5 text-sky-300" />
        )}
        <span className="font-mono text-[7px] font-semibold leading-none tracking-wider opacity-90">
          {moodInfo.short}
        </span>
      </button>
      <button
        type="button"
        onClick={onLocateMe}
        disabled={locating}
        title="Locate Me (GPS)"
        aria-label="Locate Me on campus"
        className={`${btn} ${locating ? "opacity-60" : ""}`}
      >
        <LocateFixed className={`h-4.5 w-4.5 ${locating ? "animate-pulse text-sky-500" : ""}`} />
      </button>
      <button
        type="button"
        onClick={onToggleLiveShare}
        title={isSharingLive ? "Stop Sharing Live Location" : "Share Live Location"}
        aria-label={isSharingLive ? "Stop sharing live location" : "Share live location"}
        className={`relative flex h-10 w-10 items-center justify-center rounded-2xl transition active:scale-95 ${
          isSharingLive
            ? "bg-emerald-600 text-white shadow-lg ring-2 ring-emerald-300/70 hover:bg-emerald-500"
            : isNight
            ? "glass-dark text-slate-100 hover:bg-slate-800/90"
            : "glass-light text-stone-800 hover:bg-white/95"
        }`}
      >
        {isSharingLive && (
          <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 animate-ping rounded-full bg-emerald-300" />
        )}
        <Radio className="h-4.5 w-4.5" />
      </button>
      <button
        type="button"
        onClick={onResetView}
        title="Reset View"
        aria-label="Reset camera view"
        className={btn}
      >
        <RotateCcw className="h-4.5 w-4.5" />
      </button>
      {devMode && (
        <button
          type="button"
          onClick={onToggleDev}
          title="Close Dev Mode (Shift+D)"
          aria-label="Dev Mode active"
          className="flex h-10 w-10 items-center justify-center rounded-2xl bg-amber-500 text-slate-950 shadow-lg transition hover:bg-amber-400"
        >
          <Wrench className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
