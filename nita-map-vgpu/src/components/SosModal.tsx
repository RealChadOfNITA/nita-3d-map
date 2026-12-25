import { CheckCircle2, MessageSquareText, PhoneCall, ShieldAlert, X } from "lucide-react";
import { useState } from "react";

import { EMERGENCY_CONTACTS } from "../config/emergency";
import {
  buildOfflineSmsUri,
  nearestBuildingName,
  type MeshStatus,
  type SosTag,
} from "../services/realtimeMesh";

interface SosModalProps {
  readonly isNight: boolean;
  readonly glassClass: string;
  readonly meshStatus: MeshStatus;
  readonly hasActiveSelfSos: boolean;
  readonly currentCoords: { lat: number; lon: number } | null;
  readonly onSendSos: (tag: SosTag, note: string, useDemoLocation: boolean) => void;
  readonly onCancelSos: () => void;
  readonly onClose: () => void;
}

const SOS_TAGS: readonly SosTag[] = ["Medical", "Safety", "Need Help"];

export function SosModal({
  isNight,
  glassClass,
  meshStatus,
  hasActiveSelfSos,
  currentCoords,
  onSendSos,
  onCancelSos,
  onClose,
}: SosModalProps) {
  const hasLocalGps = Boolean(currentCoords);
  const [tag, setTag] = useState<SosTag>("Need Help");
  const [note, setNote] = useState("");
  const [useDemo, setUseDemo] = useState(!hasLocalGps);
  const smsCoords = currentCoords ?? { lat: 23.840909, lon: 91.421407 };
  const smsHref = buildOfflineSmsUri(tag, smsCoords.lat, smsCoords.lon, note);
  const nearestLabel = nearestBuildingName(smsCoords.lat, smsCoords.lon);

  const glass = `${glassClass} ${isNight ? "text-[#f8fafc]" : "text-stone-900"}`;
  const muted = isNight ? "text-[#94a3b8]" : "text-stone-500";
  const inputCls = isNight
    ? "border-white/18 bg-white/10 text-[#f8fafc] placeholder:text-[#94a3b8]"
    : "border-stone-900/15 bg-white/85 text-stone-900 placeholder:text-stone-400";

  return (
    <div
      style={{
        paddingTop: "calc(env(safe-area-inset-top, 0px) + 16px)",
        paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 16px)",
      }}
      className="pointer-events-auto fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/55 px-4 backdrop-blur-[6px]"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Emergency SOS Alert"
        className={`w-full max-w-sm rounded-3xl p-5 shadow-2xl ${glass}`}
      >
        <div className="mb-3 flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-red-600 text-white shadow">
              <ShieldAlert className="h-5 w-5" />
            </span>
            <div>
              <h2 className={`font-display text-base font-bold ${isNight ? "text-red-400" : "text-red-600"}`}>
                {hasActiveSelfSos ? "SOS Alert Active" : "Send Nearby SOS"}
              </h2>
              <p className={`text-[11px] ${muted}`}>
                {meshStatus === "online"
                  ? "Broadcasts online via Supabase Realtime"
                  : meshStatus === "p2p_mesh"
                  ? "Relays offline via Bluetooth/Wi-Fi P2P Mesh (up to 3 hops)"
                  : meshStatus === "local_demo"
                  ? "Local Demo Mode — broadcasts across browser tabs"
                  : "Offline — use SMS / 112 fallback or enable P2P on Android"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close SOS modal"
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition ${
              isNight ? "bg-white/8 text-[#f8fafc] hover:bg-white/16" : "hover:bg-stone-900/10"
            }`}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {hasActiveSelfSos ? (
          <div className="mb-4 rounded-2xl border border-red-500/30 bg-red-500/10 p-3.5 text-center">
            <p className={`text-xs font-semibold ${isNight ? "text-red-300" : "text-red-700"}`}>
              Your red pulsing SOS beacon is live on the campus map.
            </p>
            <button
              type="button"
              onClick={() => {
                onCancelSos();
                onClose();
              }}
              className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white shadow transition hover:bg-emerald-500"
            >
              <CheckCircle2 className="h-4 w-4" />
              I&apos;m Safe / Cancel SOS
            </button>
          </div>
        ) : (
          <>
            <div className="mb-3">
              <div className={`mb-1.5 text-xs font-medium ${muted}`}>Alert type (1-tap)</div>
              <div className="grid grid-cols-3 gap-1.5">
                {SOS_TAGS.map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTag(t)}
                    className={`rounded-xl border px-2 py-2 text-xs font-semibold transition ${
                      tag === t
                        ? "border-red-600 bg-red-600 text-white shadow"
                        : isNight
                        ? "border-white/12 bg-white/6 hover:bg-white/12"
                        : "border-stone-900/12 bg-white/70 hover:bg-white"
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>

            <input
              type="text"
              maxLength={80}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional note (e.g. near RNT gate)"
              className={`mb-3 w-full rounded-xl border px-3 py-2 text-xs outline-none focus:border-red-500 ${inputCls}`}
            />

            {!hasLocalGps && (
              <label
                className={`mb-3 flex cursor-pointer items-start gap-2 rounded-xl border p-2 text-[11px] ${
                  isNight ? "border-white/10 bg-white/5" : "border-stone-900/10 bg-stone-900/[0.03]"
                }`}
              >
                <input
                  type="checkbox"
                  checked={useDemo}
                  onChange={(e) => setUseDemo(e.target.checked)}
                  className="mt-0.5 accent-red-600"
                />
                <span>
                  Use simulated campus location (near RNT Hostel / Academic Core) for testing without live GPS.
                </span>
              </label>
            )}

            <button
              type="button"
              onClick={() => {
                onSendSos(tag, note.trim(), useDemo);
                onClose();
              }}
              className="mb-4 flex w-full items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-bold text-white shadow-lg transition hover:bg-red-500 active:scale-[0.98]"
            >
              <ShieldAlert className="h-4 w-4" />
              Confirm &amp; Broadcast SOS
            </button>
          </>
        )}

        <div
          className={`border-t pt-3 ${isNight ? "border-white/10" : "border-stone-900/10"}`}
        >
          <div className={`mb-2 text-[10px] font-bold uppercase tracking-wider ${muted}`}>
            Offline Emergency SMS &amp; Call Fallback
          </div>
          <div className="flex flex-col gap-1.5">
            <a
              href={smsHref}
              className={`flex items-center justify-between rounded-xl px-3 py-2 text-xs font-semibold transition ${
                isNight
                  ? "bg-amber-400/15 text-amber-200 hover:bg-amber-400/25"
                  : "bg-amber-500/15 text-amber-900 hover:bg-amber-500/25"
              }`}
            >
              <div className="min-w-0 pr-2">
                <div>Pre-filled Offline SMS</div>
                <div className={`truncate font-mono text-[10px] font-normal ${muted}`}>
                  {smsCoords.lat.toFixed(5)}, {smsCoords.lon.toFixed(5)} · {nearestLabel}
                </div>
              </div>
              <MessageSquareText className="h-4 w-4 shrink-0" />
            </a>
            {EMERGENCY_CONTACTS.map((c) =>
              c.phone ? (
                <a
                  key={c.id}
                  href={`tel:${c.phone}`}
                  className={`flex items-center justify-between rounded-xl px-3 py-2 text-xs font-semibold transition ${
                    c.id === "india_112"
                      ? isNight
                        ? "bg-red-500/20 text-red-200 hover:bg-red-500/30"
                        : "bg-red-600/12 text-red-700 hover:bg-red-600/20"
                      : isNight
                      ? "bg-white/10 text-[#f8fafc] hover:bg-white/16"
                      : "bg-stone-900/6 text-stone-900 hover:bg-stone-900/10"
                  }`}
                >
                  <div>
                    <div>{c.label}</div>
                    <div className={`text-[10px] font-normal ${muted}`}>{c.subtitle}</div>
                  </div>
                  <PhoneCall className="h-4 w-4 shrink-0" />
                </a>
              ) : (
                <div
                  key={c.id}
                  className={`flex items-center justify-between rounded-xl border border-dashed px-3 py-1.5 text-xs ${
                    isNight ? "border-white/15 text-slate-400" : "border-stone-900/15 text-stone-500"
                  }`}
                >
                  <div>
                    <div className="font-medium">{c.label}</div>
                    <div className="text-[10px]">{c.subtitle}</div>
                  </div>
                  <PhoneCall className="h-3.5 w-3.5 opacity-45" />
                </div>
              )
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
