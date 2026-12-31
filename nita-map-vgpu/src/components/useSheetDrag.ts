import { useRef, useState, type CSSProperties, type PointerEvent } from "react";

/** Swipe-down-to-close for the bottom sheets. */
export function useSheetDrag(onClose: () => void) {
  const from = useRef<number | null>(null);
  const [dy, setDy] = useState(0);
  const end = () => {
    if (from.current === null) return;
    from.current = null;
    if (dy > 70) onClose();
    setDy(0);
  };
  const style: CSSProperties | undefined = dy > 0 ? { transform: `translate3d(0, ${dy}px, 0)`, transition: "none" } : undefined;
  return {
    style,
    handle: {
      onPointerDown: (e: PointerEvent) => {
        from.current = e.clientY;
        e.currentTarget.setPointerCapture(e.pointerId);
      },
      onPointerMove: (e: PointerEvent) => {
        if (from.current !== null) setDy(Math.max(0, e.clientY - from.current));
      },
      onPointerUp: end,
      onPointerCancel: end,
    },
  };
}
