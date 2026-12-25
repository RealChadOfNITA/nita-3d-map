import { CheckCircle2, ShieldAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";

interface SosButtonProps {
  readonly hasActiveSelfSos: boolean;
  readonly hasOpenSheet?: boolean;
  readonly onOpenModal: () => void;
  readonly onCancelSelfSos: () => void;
}

const HOLD_MS = 1500;

export function SosButton({
  hasActiveSelfSos,
  hasOpenSheet = false,
  onOpenModal,
  onCancelSelfSos,
}: SosButtonProps) {
  const [holdProgress, setHoldProgress] = useState(0);
  const holdStartRef = useRef<number | null>(null);
  const rafRef = useRef<number>(0);
  const triggeredRef = useRef(false);

  useEffect(() => {
    return () => cancelAnimationFrame(rafRef.current);
  }, []);

  const cancelHold = () => {
    holdStartRef.current = null;
    cancelAnimationFrame(rafRef.current);
    setHoldProgress(0);
  };

  const handlePointerDown = () => {
    if (hasActiveSelfSos) return;
    triggeredRef.current = false;
    holdStartRef.current = performance.now();

    const tick = () => {
      if (holdStartRef.current === null) return;
      const elapsed = performance.now() - holdStartRef.current;
      const pct = Math.min(1, elapsed / HOLD_MS);
      setHoldProgress(pct);
      if (pct >= 1) {
        triggeredRef.current = true;
        cancelHold();
        onOpenModal();
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const handlePointerUp = () => {
    if (hasActiveSelfSos) return;
    const wasHolding = holdStartRef.current !== null;
    cancelHold();
    // Quick tap opens confirmation modal cleanly too (still requires confirm click!)
    if (wasHolding && !triggeredRef.current) {
      onOpenModal();
    }
  };

  const posStyle = hasOpenSheet
    ? {
        bottom: "calc(env(safe-area-inset-bottom, 0px) + 276px)",
        right: "calc(env(safe-area-inset-right, 0px) + 12px)",
      }
    : {
        bottom: "calc(env(safe-area-inset-bottom, 0px) + 52px)",
        right: "calc(env(safe-area-inset-right, 0px) + 12px)",
      };
  const posCls = "md:bottom-14 md:right-5";

  if (hasActiveSelfSos) {
    return (
      <button
        type="button"
        onClick={onCancelSelfSos}
        style={posStyle}
        aria-label="I'm safe — cancel SOS"
        className={`pointer-events-auto fixed z-30 inline-flex min-h-[44px] items-center gap-2 rounded-full bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white shadow-xl ring-2 ring-emerald-300/70 transition-all hover:bg-emerald-500 active:scale-95 ${posCls}`}
      >
        <CheckCircle2 className="h-4 w-4" />
        I&apos;m Safe / Cancel SOS
      </button>
    );
  }

  const ringRadius = 26;
  const circumference = 2 * Math.PI * ringRadius;
  const dashOffset = circumference * (1 - holdProgress);

  return (
    <button
      type="button"
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerCancel={cancelHold}
      onPointerLeave={cancelHold}
      aria-label="Emergency SOS — tap or hold 1.5 seconds"
      title="Tap or hold 1.5s to open SOS alert"
      style={posStyle}
      className={`pointer-events-auto fixed z-30 flex h-14 w-14 touch-none select-none flex-col items-center justify-center rounded-full bg-red-600 text-white shadow-xl ring-4 ring-red-500/25 transition-all hover:bg-red-500 active:scale-95 ${posCls}`}
    >
      {holdProgress > 0 && (
        <svg className="pointer-events-none absolute -inset-1 h-16 w-16 -rotate-90" viewBox="0 0 60 60">
          <circle
            cx="30"
            cy="30"
            r={ringRadius}
            fill="none"
            stroke="rgba(255,255,255,0.9)"
            strokeWidth="3.5"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            strokeLinecap="round"
          />
        </svg>
      )}
      <ShieldAlert className="h-4 w-4" />
      <span className="text-[10px] font-black tracking-wider">SOS</span>
    </button>
  );
}
