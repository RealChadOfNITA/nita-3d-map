import { FILTER_PILLS, type FilterPillId } from "../campus/types";

interface FilterPillsProps {
  readonly active: FilterPillId;
  readonly isNight: boolean;
  readonly glassClass: string;
  readonly onChange: (filter: FilterPillId) => void;
}

export function FilterPills({ active, isNight, glassClass, onChange }: FilterPillsProps) {
  const idleClass = `${glassClass} ${
    isNight
      ? "text-[#f8fafc] hover:bg-white/12"
      : "text-stone-800 hover:bg-white/95"
  }`;

  return (
    <div className="no-scrollbar flex max-w-full items-center gap-1.5 overflow-x-auto py-0.5 pointer-events-auto">
      <button
        type="button"
        onClick={() => onChange("all")}
        className={`font-display min-h-[44px] shrink-0 rounded-full px-4 py-2 text-xs font-semibold tracking-tight transition active:scale-95 md:min-h-[34px] md:px-3.5 md:py-1.5 ${
          active === "all"
            ? isNight
              ? "bg-cyan-400 text-slate-950 shadow-md"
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
            className={`flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold tracking-wide transition active:scale-95 md:min-h-[34px] md:px-3 md:py-1.5 ${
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
