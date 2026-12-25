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
        // Pure GPU-composited transform (never mutates left/top layout properties!)
        el.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0) translate(-50%, -100%)`;
      },
    }));

    if (!entity || entity.kind !== "building") return null;
    const meta = CATEGORY_META[entity.category];

    return (
      <div
        ref={elRef}
        style={{ opacity: 0, willChange: "transform, opacity" }}
        className="pointer-events-none fixed left-0 top-0 z-15"
      >
        <div className="selection-pin-float flex flex-col items-center">
          <div
            className={`font-display flex items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1.5 text-[11px] font-bold tracking-tight ${
              isDark
                ? "border-2 border-cyan-300 bg-[#0a0e18]/94 text-[#f8fafc] shadow-[0_0_20px_rgba(34,243,255,0.55)]"
                : "border-2 border-[#ff4d2e] bg-stone-950/95 text-white shadow-[0_10px_24px_rgba(15,23,42,0.40)]"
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
                ? "border-b-2 border-r-2 border-cyan-300 bg-[#0a0e18]"
                : "border-b-2 border-r-2 border-[#ff4d2e] bg-stone-950"
            }`}
          />
        </div>
      </div>
    );
  }
);
