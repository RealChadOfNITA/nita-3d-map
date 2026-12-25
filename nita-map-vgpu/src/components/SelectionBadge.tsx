import { forwardRef, useImperativeHandle, useRef } from "react";

import { CATEGORY_META, type SelectedEntity } from "../campus/types";
import type { ProjectedLivePoint } from "./LiveLayer";

export interface SelectionBadgeHandle {
  update(points: readonly ProjectedLivePoint[]): void;
}

interface SelectionBadgeProps {
  readonly entity: SelectedEntity | null;
  readonly isDark: boolean;
}

export const SelectionBadge = forwardRef<SelectionBadgeHandle, SelectionBadgeProps>(
  function SelectionBadge({ entity, isDark }, ref) {
    const elRef = useRef<HTMLDivElement | null>(null);

    useImperativeHandle(ref, () => ({
      update(points) {
        const el = elRef.current;
        if (!el) return;
        const p = points.find((item) => item.id === "__selected_badge__");
        if (!p || !p.visible) {
          el.style.opacity = "0";
          return;
        }
        el.style.opacity = "1";
        el.style.left = `${p.x.toFixed(1)}px`;
        el.style.top = `${p.y.toFixed(1)}px`;
      },
    }));

    if (!entity || entity.kind !== "building") return null;
    const meta = CATEGORY_META[entity.category];

    return (
      <div
        ref={elRef}
        style={{ opacity: 0, willChange: "left, top, opacity" }}
        className="selection-pin-pulse pointer-events-none fixed z-15 flex flex-col items-center"
      >
        <div
          className={`font-display flex items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1.5 text-[11px] font-bold tracking-tight backdrop-blur-md ${
            isDark
              ? "border-2 border-cyan-300 bg-slate-950/92 text-cyan-50 shadow-[0_0_22px_rgba(34,243,255,0.65)]"
              : "border-2 border-[#ff4d2e] bg-stone-950/95 text-white shadow-[0_10px_28px_rgba(15,23,42,0.42)]"
          }`}
        >
          <span
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ backgroundColor: isDark ? meta.trimHex : "#ff4d2e" }}
          />
          <span>{entity.displayName}</span>
        </div>
        {/* Crisp downward pointer tail */}
        <span
          className={`-mt-1 h-2.5 w-2.5 rotate-45 ${
            isDark
              ? "border-b-2 border-r-2 border-cyan-300 bg-slate-950"
              : "border-b-2 border-r-2 border-[#ff4d2e] bg-stone-950"
          }`}
        />
      </div>
    );
  }
);
