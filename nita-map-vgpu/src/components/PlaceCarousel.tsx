import { categoryColor, formatMeters, metersBetween, placesInFilter, type CampusPlace } from "../campus/places";
import { CATEGORY_META, type FilterPillId } from "../campus/types";

interface PlaceCarouselProps {
  readonly filter: FilterPillId;
  readonly isNight: boolean;
  readonly glassClass: string;
  readonly me: readonly [number, number] | null;
  readonly onSelect: (place: CampusPlace) => void;
}

/** Every place in the chosen category, as cards to swipe through. */
export function PlaceCarousel({ filter, isNight, glassClass, me, onSelect }: PlaceCarouselProps) {
  const places = placesInFilter(filter, me);
  return (
    <ul key={filter} aria-label="Places in this category" className="carousel no-scrollbar" onWheel={(e) => { if (!e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY; }}>
      {places.map((p, i) => (
        <li key={p.id} className="card-in shrink-0 snap-start" style={{ animationDelay: `${Math.min(i, 8) * 45}ms` }}>
          <button
            type="button"
            onClick={() => onSelect(p)}
            className={`flex h-[74px] w-[178px] flex-col justify-between rounded-2xl p-3 text-left transition duration-200 hover:-translate-y-1 active:scale-95 ${glassClass} ${isNight ? "text-slate-50" : "text-stone-900"}`}
          >
            <span className="line-clamp-2 text-[13px] font-semibold leading-tight">{p.name}</span>
            <span className={`flex items-center gap-1.5 text-[11px] ${isNight ? "text-slate-400" : "text-stone-500"}`}>
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: categoryColor(p.category) }} />
              {me ? `${formatMeters(metersBetween(p.xz, me))} away` : CATEGORY_META[p.category].shortLabel}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
