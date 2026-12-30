import { FILTER_PILLS, type FilterPillId } from "../campus/types";

interface FilterPillsProps {
  readonly active: FilterPillId;
  readonly isNight: boolean;
  readonly onChange: (filter: FilterPillId) => void;
}

/** Tab row inside the header panel. Dots match the building colours on the map. */
export function FilterPills({ active, isNight, onChange }: FilterPillsProps) {
  const tabClass = (isActive: boolean) =>
    `flex h-11 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-[10px] px-3.5 text-[13px] font-semibold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-[-2px] md:h-9 md:grow md:px-2.5 ${
      isNight ? "focus-visible:outline-white" : "focus-visible:outline-stone-900"
    } ${
      isActive
        ? isNight
          ? "bg-slate-100 text-slate-950"
          : "bg-stone-900 text-white"
        : isNight
        ? "text-slate-300 hover:bg-white/10 hover:text-white"
        : "text-stone-700 hover:bg-stone-900/8 hover:text-stone-950"
    }`;

  return (
    <div
      role="group"
      aria-label="Filter buildings by category"
      className="no-scrollbar tab-scroll-fade flex items-center gap-0.5 overflow-x-auto"
    >
      <button
        type="button"
        aria-pressed={active === "all"}
        onClick={() => onChange("all")}
        className={tabClass(active === "all")}
      >
        All
      </button>
      {FILTER_PILLS.map((pill) => {
        const isActive = active === pill.id;
        return (
          <button
            key={pill.id}
            type="button"
            aria-pressed={isActive}
            onClick={(e) => {
              e.currentTarget.scrollIntoView({ block: "nearest", inline: "center" });
              onChange(isActive ? "all" : pill.id);
            }}
            className={tabClass(isActive)}
          >
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: pill.dotHex }} />
            {pill.label}
          </button>
        );
      })}
    </div>
  );
}
