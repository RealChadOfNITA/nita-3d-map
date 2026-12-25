import { FILTER_PILLS, type FilterPillId } from "../campus/types";

interface FilterPillsProps {
  readonly active: FilterPillId;
  readonly isNight: boolean;
  readonly onChange: (filter: FilterPillId) => void;
}

export function FilterPills({ active, isNight, onChange }: FilterPillsProps) {
  const idleClass = isNight
    ? "glass-dark text-slate-200 hover:bg-slate-800/80"
    : "glass-light text-stone-700 hover:bg-white/95";

  return (
    <div className="no-scrollbar flex max-w-full items-center gap-1.5 overflow-x-auto py-0.5 pointer-events-auto">
      <button
        type="button"
        onClick={() => onChange("all")}
        className={`font-display shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold tracking-tight transition ${
          active === "all"
            ? isNight
              ? "bg-amber-400 text-slate-950 shadow-md"
              : "bg-stone-950 text-amber-50 shadow-md"
            : idleClass
        }`}
      >
        All
      </button>
      {FILTER_PILLS.map((pill) => {
        const isActive = active === pill.id;
        return (
          <button
            key={pill.id}
            type="button"
            onClick={() => onChange(isActive ? "all" : pill.id)}
            style={
              isActive
                ? { backgroundColor: pill.activeBg, color: "#fffdf8", borderColor: "transparent" }
                : undefined
            }
            className={`flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold tracking-wide transition ${
              isActive ? "shadow-md" : idleClass
            }`}
          >
            {!isActive && (
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: pill.dotHex }} />
            )}
            {pill.label}
          </button>
        );
      })}
    </div>
  );
}
