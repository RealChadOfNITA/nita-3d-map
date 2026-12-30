import { CheckCircle2, MessageSquareText, PhoneCall, ShieldAlert, X } from "lucide-react";
import { useState } from "react";

import { EMERGENCY_CONTACTS } from "../config/emergency";
import {
  buildOfflineSmsUri,
  nearestBuildingName,
  type MeshStatus,
  type SosReach,
  type SosTag,
} from "../services/realtimeMesh";

interface SosModalProps {
  readonly isNight: boolean;
  readonly glassClass: string;
  readonly meshStatus: MeshStatus;
  readonly hasActiveSelfSos: boolean;
  readonly selfReach: SosReach;
  readonly currentCoords: { lat: number; lon: number } | null;
  readonly locating: boolean;
  readonly onSendSos: (tag: SosTag, note: string) => void;
  readonly onCancelSos: () => void;
  readonly onClose: () => void;
}

const SOS_TAGS: readonly SosTag[] = ["Medical", "Safety", "Need Help"];

export function SosModal({
  isNight,
  glassClass,
  meshStatus,
  hasActiveSelfSos,
  selfReach,
  currentCoords,
  locating,
  onSendSos,
  onCancelSos,
  onClose,
}: SosModalProps) {
  const [tag, setTag] = useState<SosTag>("Need Help");
  const [note, setNote] = useState("");
  const smsHref = buildOfflineSmsUri(tag, currentCoords, note);
  const nearestLabel = currentCoords && nearestBuildingName(currentCoords.lat, currentCoords.lon);
  const locationText = currentCoords
    ? `${currentCoords.lat.toFixed(5)}, ${currentCoords.lon.toFixed(5)}${nearestLabel ? ` · ${nearestLabel}` : ""}`
    : locating
    ? "Finding your location…"
    : "No GPS. Say where you are in the note.";
  // On the web without a live connection there is no route off this device at all.
  const cannotReachAnyone = meshStatus === "local_demo" || meshStatus === "offline";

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
                  ? "Alerts people who have the map open right now"
                  : meshStatus === "p2p_mesh"
                  ? "Only reaches nearby phones with this app open"
                  : "In-app alerts are not available here"}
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
              {selfReach === "none"
                ? "Nobody has received your alert. Call 112 or send the SMS below."
                : selfReach === "sending"
                ? "Sending your alert…"
                : "Your alert was sent, but we can't tell if anyone has seen it. Call 112 if you are in danger."}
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
            {cannotReachAnyone && (
              <div
                role="alert"
                className={`mb-3 rounded-2xl border p-3 text-xs ${
                  isNight ? "border-red-400/40 bg-red-500/15 text-red-100" : "border-red-600/30 bg-red-600/10 text-red-900"
                }`}
              >
                <p className="font-bold">This alert will not reach anyone.</p>
                <p className="mt-0.5">
                  {meshStatus === "offline"
                    ? "You are offline. Call 112 or send the SMS below."
                    : "The website is not connected to an alert service. Call 112 or send the SMS below."}
                </p>
                <a
                  href="tel:112"
                  className="mt-2.5 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-bold text-white shadow-lg transition hover:bg-red-500"
                >
                  <PhoneCall className="h-4 w-4" />
                  Call 112
                </a>
              </div>
            )}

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

            <button
              type="button"
              onClick={() => {
                onSendSos(tag, note.trim());
                onClose();
              }}
              className={`mb-4 flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition active:scale-[0.98] ${
                cannotReachAnyone
                  ? isNight
                    ? "border border-white/18 hover:bg-white/12"
                    : "border border-stone-900/15 hover:bg-stone-900/6"
                  : "bg-red-600 text-white shadow-lg hover:bg-red-500"
              }`}
            >
              <ShieldAlert className="h-4 w-4" />
              {cannotReachAnyone ? "Show SOS on this device only" : "Confirm & Broadcast SOS"}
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
                  {locationText}
                </div>
              </div>
              <MessageSquareText className="h-4 w-4 shrink-0" />
            </a>
            {EMERGENCY_CONTACTS.map((c) => (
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
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
