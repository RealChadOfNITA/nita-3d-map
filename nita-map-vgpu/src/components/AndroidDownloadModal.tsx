import { Download, Radio, ShieldAlert, Smartphone, WifiOff, X } from "lucide-react";

interface AndroidDownloadModalProps {
  readonly isNight: boolean;
  readonly glassClass: string;
  readonly apkSizeLabel?: string;
  readonly onClose: () => void;
}

export function AndroidDownloadModal({
  isNight,
  glassClass,
  apkSizeLabel = "~20 MB",
  onClose,
}: AndroidDownloadModalProps) {
  const glass = `${glassClass} ${isNight ? "text-[#f8fafc]" : "text-stone-900"}`;
  const muted = isNight ? "text-[#94a3b8]" : "text-stone-600";
  const perkBg = isNight
    ? "border border-white/12 bg-white/6"
    : "border border-stone-900/10 bg-white/75";

  return (
    <div
      style={{
        paddingTop: "calc(env(safe-area-inset-top, 0px) + 16px)",
        paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 16px)",
      }}
      onClick={onClose}
      className="pointer-events-auto fixed inset-0 z-50 flex items-center justify-center bg-black/55 px-4 backdrop-blur-[6px]"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Download NITA 3D Map Android App"
        onClick={(e) => e.stopPropagation()}
        className={`w-full max-w-sm rounded-3xl p-5 shadow-2xl ${glass}`}
      >
        <div className="mb-4 flex items-start justify-between gap-2">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-emerald-600 text-white shadow-lg">
              <Smartphone className="h-5 w-5" />
            </span>
            <div>
              <h2 className="font-display text-base font-bold leading-tight">Get Android App</h2>
              <p className={`mt-0.5 font-mono text-[11px] ${muted}`}>
                NITA-3D-Map.apk · {apkSizeLabel}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close download dialog"
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition ${
              isNight ? "bg-white/8 text-[#f8fafc] hover:bg-white/16" : "hover:bg-stone-900/10"
            }`}
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        <ul className="mb-4 space-y-2">
          <li className={`flex items-center gap-2.5 rounded-2xl px-3 py-2.5 text-xs ${perkBg}`}>
            <WifiOff className="h-4 w-4 shrink-0 text-emerald-500" />
            <div>
              <div className="font-semibold">100% Offline 3D Map</div>
              <div className={`text-[11px] ${muted}`}>Full campus model, fonts &amp; search in Airplane Mode</div>
            </div>
          </li>
          <li className={`flex items-center gap-2.5 rounded-2xl px-3 py-2.5 text-xs ${perkBg}`}>
            <Radio className="h-4 w-4 shrink-0 text-sky-500" />
            <div>
              <div className="font-semibold">Offline P2P Live Location</div>
              <div className={`text-[11px] ${muted}`}>Share live campus pins via Bluetooth / Wi-Fi Direct</div>
            </div>
          </li>
          <li className={`flex items-center gap-2.5 rounded-2xl px-3 py-2.5 text-xs ${perkBg}`}>
            <ShieldAlert className="h-4 w-4 shrink-0 text-red-500" />
            <div>
              <div className="font-semibold">Nearby SOS Mesh Relay</div>
              <div className={`text-[11px] ${muted}`}>Multi-hop offline alerts (up to 3 hops) + SMS fallback</div>
            </div>
          </li>
        </ul>

        <a
          href="/downloads/NITA-3D-Map.apk"
          download="NITA-3D-Map.apk"
          className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white shadow-lg transition hover:bg-emerald-500 active:scale-[0.98]"
        >
          <Download className="h-4.5 w-4.5" />
          Download APK ({apkSizeLabel})
        </a>

        <p className={`mt-2.5 text-center text-[11px] leading-snug ${muted}`}>
          If prompted by Android, tap <span className="font-semibold">Allow from this source</span> to install.
        </p>
      </div>
    </div>
  );
}
