import { Download, Save, Sunset, Trash2, Wrench, X } from "lucide-react";
import { useEffect, useState } from "react";

import type { OverrideMap } from "../campus/dev_overrides";
import { CATEGORY_META, CATEGORY_ORDER, type CategoryId, type MoodId, type SelectedEntity } from "../campus/types";

interface DevDrawerProps {
  readonly isNight: boolean;
  readonly glassClass: string;
  readonly mood: MoodId;
  readonly tiltShift: number;
  readonly idleOrbit: boolean;
  readonly heightScale: number;
  readonly liftCategory: CategoryId;
  readonly liftValue: number;
  readonly selected: SelectedEntity | null;
  readonly overrides: OverrideMap;
  readonly onClose: () => void;
  readonly onSetMood: (mood: MoodId) => void;
  readonly onSetTiltShift: (v: number) => void;
  readonly onSetIdleOrbit: (v: boolean) => void;
  readonly onSetHeightScale: (v: number) => void;
  readonly onSetLiftCategory: (c: CategoryId) => void;
  readonly onSetLiftValue: (v: number) => void;
  readonly onSaveOverride: (meshName: string, osmId: string, displayName: string, category: CategoryId) => void;
  readonly onClearOverrides: () => void;
  readonly onExportOverrides: () => void;
}

export function DevDrawer({
  isNight,
  glassClass,
  mood,
  tiltShift,
  idleOrbit,
  heightScale,
  liftCategory,
  liftValue,
  selected,
  overrides,
  onClose,
  onSetMood,
  onSetTiltShift,
  onSetIdleOrbit,
  onSetHeightScale,
  onSetLiftCategory,
  onSetLiftValue,
  onSaveOverride,
  onClearOverrides,
  onExportOverrides,
}: DevDrawerProps) {
  const [nameInput, setNameInput] = useState("");
  const [catInput, setCatInput] = useState<CategoryId>("academics");

  useEffect(() => {
    if (selected?.kind === "building") {
      setNameInput(selected.rawName ?? "");
      setCatInput(selected.category);
    }
  }, [selected?.id, selected?.rawName, selected?.category, selected?.kind]);

  const glass = `${glassClass} ${isNight ? "text-[#f8fafc]" : "text-stone-900"}`;
  const muted = isNight ? "text-[#94a3b8]" : "text-stone-500";
  const inputCls = isNight
    ? "w-full rounded-xl border border-white/18 bg-slate-900/85 px-2.5 py-2 text-xs text-[#f8fafc] outline-none focus:border-cyan-400"
    : "w-full rounded-xl border border-stone-900/15 bg-white/85 px-2.5 py-2 text-xs text-stone-900 outline-none focus:border-stone-900";

  const patchCount = Object.keys(overrides).length;

  return (
    <section
      aria-label="Developer Naming and Tuning Panel"
      style={{
        bottom: "calc(env(safe-area-inset-bottom, 0px) + 16px)",
        right: "calc(env(safe-area-inset-right, 0px) + 16px)",
      }}
      className={`pointer-events-auto fixed z-40 max-h-[82vh] w-[300px] overflow-y-auto rounded-3xl p-4 ${glass}`}
    >
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Wrench className="h-4 w-4 text-amber-500" />
          <h3 className="font-display text-sm font-bold">Dev Mode</h3>
          <span className={`rounded-md px-1.5 py-0.5 font-mono text-[10px] ${isNight ? "bg-white/10" : "bg-stone-900/8"}`}>
            Shift+D
          </span>
        </div>
        <button type="button" onClick={onClose} className="rounded-full p-1 hover:opacity-75">
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Building naming override */}
      <div className="mb-3.5 border-b border-current/10 pb-3.5">
        <div className={`mb-1.5 text-[11px] font-semibold uppercase tracking-wider ${muted}`}>
          Rename / Categorize Building
        </div>
        {selected?.kind === "building" ? (
          <div className="space-y-2">
            <div className={`truncate font-mono text-[11px] ${muted}`}>{selected.id}</div>
            <input
              type="text"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder="Enter display name…"
              className={inputCls}
            />
            <select
              value={catInput}
              onChange={(e) => setCatInput(e.target.value as CategoryId)}
              className={inputCls}
            >
              {CATEGORY_ORDER.map((cid) => (
                <option key={cid} value={cid}>
                  {CATEGORY_META[cid].label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => onSaveOverride(selected.id, selected.osmId, nameInput.trim(), catInput)}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-amber-400"
            >
              <Save className="h-3.5 w-3.5" />
              Save Override
            </button>
          </div>
        ) : (
          <p className={`text-xs ${muted}`}>Click any building (named or unnamed) to edit its label and category.</p>
        )}

        <div className="mt-2.5 flex items-center gap-1.5">
          <button
            type="button"
            disabled={patchCount === 0}
            onClick={onExportOverrides}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold transition disabled:opacity-40 ${
              isNight
                ? "border-white/15 bg-white/8 hover:bg-white/14"
                : "border-stone-900/12 bg-white/75 hover:bg-white"
            }`}
          >
            <Download className="h-3.5 w-3.5" />
            Export Patch ({patchCount})
          </button>
          {patchCount > 0 && (
            <button
              type="button"
              onClick={onClearOverrides}
              title="Clear local overrides"
              className={`rounded-xl border p-1.5 transition hover:text-rose-500 ${
                isNight ? "border-white/15" : "border-stone-900/12"
              }`}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Modular City visual tuning controls */}
      <div className="space-y-3 text-xs">
        <div>
          <div className={`mb-1.5 text-[11px] font-semibold uppercase tracking-wider ${muted}`}>Lighting Mood</div>
          <div className="grid grid-cols-2 gap-1.5">
            {(
              [
                { id: "morning", label: "Morning" },
                { id: "day", label: "Day" },
                { id: "golden", label: "Evening" },
                { id: "night", label: "Night" },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => onSetMood(m.id)}
                className={`flex min-h-[40px] items-center justify-center gap-1 rounded-xl py-1.5 text-[11px] font-semibold transition ${
                  mood === m.id
                    ? "bg-cyan-400 text-slate-950"
                    : isNight
                    ? "bg-white/10 text-[#f8fafc] hover:bg-white/16"
                    : "bg-stone-900/6 hover:bg-stone-900/12"
                }`}
              >
                {m.id === "golden" && <Sunset className="h-3 w-3" />}
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <label className="block">
          <div className="mb-1 flex justify-between">
            <span>Tilt-Shift Blur</span>
            <span className="font-mono">{tiltShift.toFixed(2)}</span>
          </div>
          <input
            type="range"
            min={0}
            max={1.5}
            step={0.05}
            value={tiltShift}
            onChange={(e) => onSetTiltShift(Number(e.target.value))}
            className="w-full accent-amber-500"
          />
        </label>

        <label className="block">
          <div className="mb-1 flex justify-between">
            <span>Height Scale</span>
            <span className="font-mono">{heightScale.toFixed(2)}x</span>
          </div>
          <input
            type="range"
            min={0.5}
            max={2.0}
            step={0.05}
            value={heightScale}
            onChange={(e) => onSetHeightScale(Number(e.target.value))}
            className="w-full accent-amber-500"
          />
        </label>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span>Neighborhood Lift</span>
            <select
              value={liftCategory}
              onChange={(e) => onSetLiftCategory(e.target.value as CategoryId)}
              className={`rounded-lg border px-1.5 py-0.5 text-[11px] ${
                isNight ? "border-white/15 bg-slate-900" : "border-stone-900/15 bg-white"
              }`}
            >
              {CATEGORY_ORDER.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_META[c].shortLabel}
                </option>
              ))}
            </select>
          </div>
          <input
            type="range"
            min={0}
            max={2.5}
            step={0.05}
            value={liftValue}
            onChange={(e) => onSetLiftValue(Number(e.target.value))}
            className="w-full accent-amber-500"
          />
        </div>

        <label className="flex cursor-pointer items-center justify-between pt-1">
          <span>Idle Auto-Orbit</span>
          <input
            type="checkbox"
            checked={idleOrbit}
            onChange={(e) => onSetIdleOrbit(e.target.checked)}
            className="h-4 w-4 accent-amber-500"
          />
        </label>
      </div>
    </section>
  );
}
