import { Radio, ShieldCheck, X } from "lucide-react";
import { useState } from "react";

import type { MeshStatus } from "../services/realtimeMesh";

interface LiveShareModalProps {
  readonly isNight: boolean;
  readonly meshStatus: MeshStatus;
  readonly defaultName: string;
  readonly onConfirm: (name: string, useDemoLocation: boolean) => void;
  readonly onClose: () => void;
}

export function LiveShareModal({
  isNight,
  meshStatus,
  defaultName,
  onConfirm,
  onClose,
}: LiveShareModalProps) {
  const [name, setName] = useState(defaultName);
  const [useDemo, setUseDemo] = useState(false);

  const glass = isNight ? "glass-dark text-slate-100" : "glass-light text-stone-900";
  const muted = isNight ? "text-slate-400" : "text-stone-500";
  const inputCls = isNight
    ? "border-white/15 bg-white/8 text-slate-100 placeholder:text-slate-400"
    : "border-stone-900/15 bg-white/80 text-stone-900 placeholder:text-stone-400";

  return (
    <div className="pointer-events-auto fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-xs">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Share live location"
        className={`w-full max-w-sm rounded-3xl p-5 shadow-2xl ${glass}`}
      >
        <div className="mb-3 flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-2xl bg-emerald-500/20 text-emerald-600">
              <Radio className="h-4.5 w-4.5" />
            </span>
            <div>
              <h2 className="font-display text-base font-bold">Share Live Location</h2>
              <p className={`text-[11px] ${muted}`}>
                {meshStatus === "online"
                  ? "Supabase Realtime (campus-wide)"
                  : meshStatus === "p2p_mesh"
                  ? "Google Nearby P2P Mesh (offline)"
                  : meshStatus === "local_demo"
                  ? "Local Demo Mode (cross-tab)"
                  : "Offline — starts Nearby P2P on Android"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cancel live sharing"
            className={`rounded-full p-1.5 transition ${isNight ? "hover:bg-white/10" : "hover:bg-stone-900/10"}`}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <label className="mb-3 block">
          <span className={`mb-1 block text-xs font-medium ${muted}`}>Display name or tag (optional)</span>
          <input
            type="text"
            maxLength={24}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="NITA Student"
            className={`w-full rounded-xl border px-3 py-2 text-sm outline-none focus:border-emerald-500 ${inputCls}`}
          />
        </label>

        <label
          className={`mb-3 flex cursor-pointer items-start gap-2.5 rounded-xl border p-2.5 text-xs ${
            isNight ? "border-white/10 bg-white/5" : "border-stone-900/10 bg-stone-900/[0.03]"
          }`}
        >
          <input
            type="checkbox"
            checked={useDemo}
            onChange={(e) => setUseDemo(e.target.checked)}
            className="mt-0.5 accent-emerald-600"
          />
          <span>
            <span className="font-semibold">Use simulated campus location</span>
            <span className={`block text-[11px] ${muted}`}>
              Useful for testing inside NIT Agartala when off-campus or without GPS.
            </span>
          </span>
        </label>

        <div className={`mb-4 flex items-center gap-2 text-[11px] ${muted}`}>
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
          <span>Strictly opt-in. Your pin is removed when you stop sharing or close the tab.</span>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={onClose}
            className={`flex-1 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
              isNight ? "border-white/15 hover:bg-white/10" : "border-stone-900/15 hover:bg-stone-900/6"
            }`}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onConfirm(name.trim() || "NITA Student", useDemo)}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white shadow transition hover:bg-emerald-500"
          >
            <Radio className="h-3.5 w-3.5" />
            Go Live
          </button>
        </div>
      </div>
    </div>
  );
}
