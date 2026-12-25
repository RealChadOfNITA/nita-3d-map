import { CheckCircle2, ExternalLink, Navigation, ShieldAlert } from "lucide-react";

import { formatDistance, type SosAlert } from "../realtime/campus_realtime";

export interface VisibleSosItem {
  readonly alert: SosAlert;
  readonly distanceM: number | null;
  readonly isSelf: boolean;
}

interface SosAlertBannerProps {
  readonly items: readonly VisibleSosItem[];
  readonly onLocate: (alert: SosAlert) => void;
  readonly onCancelSelf: (alertId: string) => void;
}

export function SosAlertBanner({ items, onLocate, onCancelSelf }: SosAlertBannerProps) {
  if (items.length === 0) return null;
  const top = items[0]!;
  const { alert, distanceM, isSelf } = top;
  const navUrl = `https://www.google.com/maps/dir/?api=1&destination=${alert.lat.toFixed(6)},${alert.lon.toFixed(6)}`;
  const distLabel = distanceM !== null ? `${formatDistance(distanceM)} away` : "Campus-wide";

  return (
    <div
      role="alert"
      aria-live="assertive"
      style={{ top: "calc(env(safe-area-inset-top, 0px) + 128px)" }}
      className="pointer-events-auto fixed left-1/2 z-30 w-[calc(100vw-24px)] max-w-lg -translate-x-1/2 rounded-2xl border border-red-400/60 bg-red-600/95 p-3 text-white shadow-2xl backdrop-blur-[10px] md:top-[106px]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 animate-pulse items-center justify-center rounded-xl bg-white/20">
            <ShieldAlert className="h-4.5 w-4.5" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-black uppercase tracking-wide">
                {isSelf ? "Your SOS Active" : `SOS: ${alert.tag}`}
              </span>
              <span className="rounded-full bg-white/22 px-2 py-0.5 text-[10px] font-bold">
                {distLabel}
              </span>
              {items.length > 1 && (
                <span className="rounded-full bg-black/25 px-1.5 py-0.5 text-[10px] font-semibold">
                  +{items.length - 1} more
                </span>
              )}
            </div>
            <p className="truncate text-[11px] text-red-50">
              {alert.senderName}
              {alert.note ? ` — "${alert.note}"` : ""}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => onLocate(alert)}
            className="inline-flex items-center gap-1 rounded-xl bg-white px-2.5 py-1.5 text-[11px] font-bold text-red-700 shadow transition hover:bg-red-50"
          >
            <Navigation className="h-3 w-3" />
            Locate
          </button>
          <a
            href={navUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-xl bg-white/20 px-2.5 py-1.5 text-[11px] font-semibold text-white transition hover:bg-white/30"
          >
            <ExternalLink className="h-3 w-3" />
            Maps
          </a>
          {isSelf && (
            <button
              type="button"
              onClick={() => onCancelSelf(alert.id)}
              className="inline-flex items-center gap-1 rounded-xl bg-emerald-500 px-2.5 py-1.5 text-[11px] font-bold text-white transition hover:bg-emerald-400"
            >
              <CheckCircle2 className="h-3 w-3" />
              Safe
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
