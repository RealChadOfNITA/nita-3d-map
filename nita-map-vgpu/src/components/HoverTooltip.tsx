import { CATEGORY_META, type CategoryId } from "../campus/types";

interface HoverTooltipProps {
  readonly label: string;
  readonly category: CategoryId;
  readonly x: number;
  readonly y: number;
  readonly isNight: boolean;
}

export function HoverTooltip({ label, category, x, y, isNight }: HoverTooltipProps) {
  const meta = CATEGORY_META[category];
  return (
    <div
      style={{
        transform: `translate3d(${Math.round(x + 14)}px, ${Math.round(y - 12)}px, 0)`,
      }}
      className={`pointer-events-none fixed left-0 top-0 z-20 flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold shadow-lg ${
        isNight ? "glass-dark text-slate-100" : "glass-light text-stone-900"
      }`}
    >
      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: meta.trimHex }} />
      <span>{label}</span>
    </div>
  );
}
