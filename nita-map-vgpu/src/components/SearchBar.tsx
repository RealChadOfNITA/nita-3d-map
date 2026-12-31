import Fuse from "fuse.js";
import { MapPin, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { POPULAR_IDS } from "../campus/places";
import { CATEGORY_META, type SearchItem } from "../campus/types";

interface SearchBarProps {
  readonly items: readonly SearchItem[];
  readonly isNight: boolean;
  readonly glassClass: string;
  readonly onSelect: (item: SearchItem) => void;
}

export function SearchBar({ items, isNight, glassClass, onSelect }: SearchBarProps) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);

  const fuse = useMemo(
    () =>
      new Fuse(items as SearchItem[], {
        keys: [
          { name: "displayName", weight: 0.45 },
          { name: "nicknames", weight: 0.4 },
          { name: "categoryLabel", weight: 0.1 },
          { name: "meshName", weight: 0.05 },
        ],
        threshold: 0.36,
        ignoreLocation: true,
        includeScore: true,
      }),
    [items]
  );

  const results = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      return POPULAR_IDS.map((id) => items.find((it) => it.key === id)).filter((it): it is SearchItem => Boolean(it));
    }
    return fuse.search(trimmed, { limit: 8 }).map((r) => r.item);
  }, [query, fuse, items]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  const pickItem = (item: SearchItem) => {
    onSelect(item);
    setQuery(item.displayName);
    setOpen(false);
  };

  const glass = `${glassClass} ${isNight ? "text-[#f8fafc]" : "text-stone-900"}`;
  const muted = isNight ? "text-[#94a3b8]" : "text-stone-500";
  const rowHover = isNight ? "bg-white/12" : "bg-stone-900/6";

  return (
    // Not positioned: the results list anchors to the header row so it gets the panel's full width.
    <div ref={wrapRef} className="min-w-0 flex-1">
      <div
        className={`flex h-11 items-center gap-2.5 rounded-[10px] pl-3.5 pr-1 transition-colors md:h-10 ${
          isNight
            ? "bg-white/8 text-[#f8fafc] focus-within:bg-white/14"
            : "bg-stone-900/6 text-stone-900 focus-within:bg-stone-900/10"
        }`}
      >
        <Search className={`h-4 w-4 shrink-0 ${muted}`} />
        <input
          type="text"
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setOpen(true);
              setActiveIdx((prev) => Math.min(results.length - 1, prev + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActiveIdx((prev) => Math.max(0, prev - 1));
            } else if (e.key === "Enter" && results[activeIdx]) {
              e.preventDefault();
              pickItem(results[activeIdx]!);
            } else if (e.key === "Escape") {
              setOpen(false);
            }
          }}
          placeholder="Search KC, RNT, Admin, ATM…"
          aria-label="Search campus buildings"
          className={`w-full bg-transparent text-sm outline-none ${
            isNight ? "text-[#f8fafc] placeholder:text-[#94a3b8]" : "text-stone-900 placeholder:text-stone-500"
          }`}
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setOpen(false);
            }}
            aria-label="Clear search"
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition hover:opacity-85 ${muted} ${
              isNight ? "hover:bg-white/10" : "hover:bg-stone-900/8"
            }`}
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {open && query.trim() && results.length === 0 && (
        <p className={`absolute inset-x-0 top-full z-30 mt-1 rounded-2xl px-4 py-3 text-sm ${glass}`} style={{ backgroundColor: isNight ? "#0f1421" : "#fffdf9" }}>
          Nothing called “{query.trim()}”. Try a short name, like KC or RNT.
        </p>
      )}
      {open && results.length > 0 && (
        <ul
          role="listbox"
          // Near-opaque so the filter pills underneath do not show through the results.
          style={{
            backgroundColor: isNight ? "rgba(15, 20, 33, 0.98)" : "rgba(255, 253, 249, 0.98)",
            colorScheme: isNight ? "dark" : "light",
            scrollbarWidth: "thin",
          }}
          className={`absolute inset-x-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-2xl p-1.5 ${glass}`}
        >
          {!query.trim() && <li className={`px-3 pb-1 pt-1.5 text-xs ${muted}`}>Popular places</li>}
          {results.map((item, idx) => {
            const meta = CATEGORY_META[item.category];
            return (
              <li key={item.key} className="rise-in" style={{ animationDelay: `${idx * 22}ms` }}>
                <button
                  type="button"
                  role="option"
                  aria-selected={idx === activeIdx}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => pickItem(item)}
                  className={`flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-sm transition ${
                    idx === activeIdx ? rowHover : ""
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
                      style={{
                        backgroundColor: isNight ? "rgba(255,255,255,0.12)" : meta.badgeBg,
                        color: isNight ? "#f8fafc" : meta.badgeText,
                      }}
                    >
                      <MapPin className="h-3.5 w-3.5" style={{ color: isNight ? meta.trimHex : undefined }} />
                    </span>
                    <div className="min-w-0">
                      <div className="line-clamp-2 font-medium leading-snug">{item.displayName}</div>
                    </div>
                  </div>
                  <span
                    className="hidden shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium sm:inline"
                    style={{
                      backgroundColor: isNight ? "rgba(255,255,255,0.12)" : meta.badgeBg,
                      color: isNight ? "#e2e8f0" : meta.badgeText,
                    }}
                  >
                    {meta.shortLabel}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
