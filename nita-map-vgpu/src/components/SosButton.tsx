import { CheckCircle2 } from "lucide-react";

interface SosButtonProps {
  readonly onCancel: () => void;
}

/** Stays on screen while this device has an active alert, so it can always be called off. */
export function SosButton({ onCancel }: SosButtonProps) {
  return (
    <button
      type="button"
      onClick={onCancel}
      style={{ bottom: "calc(env(safe-area-inset-bottom, 0px) + 16px)" }}
      className="sheet-in pointer-events-auto fixed right-4 z-40 inline-flex min-h-[44px] items-center gap-2 rounded-full bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white shadow-xl ring-2 ring-emerald-300/70 transition hover:bg-emerald-500 active:scale-95"
    >
      <CheckCircle2 className="h-4 w-4" />
      I&apos;m safe, cancel SOS
    </button>
  );
}
