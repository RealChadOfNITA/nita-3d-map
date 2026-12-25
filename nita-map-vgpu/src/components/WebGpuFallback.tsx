import { AlertTriangle, Lock } from "lucide-react";

interface WebGpuFallbackProps {
  readonly reason: string;
}

export function WebGpuFallback({ reason }: WebGpuFallbackProps) {
  const isInsecureContext = reason === "INSECURE_CONTEXT";
  const isMissing = reason === "WEBGPU_UNAVAILABLE";
  const httpsUrl =
    isInsecureContext && typeof window !== "undefined"
      ? `https://${window.location.host}${window.location.pathname}${window.location.search}`
      : null;

  return (
    <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#e7e0d5] via-[#ddd5c8] to-[#cfc6b6] p-6">
      <div className="glass-light max-w-md rounded-3xl p-6 text-stone-900 shadow-xl">
        <div className="mb-3 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-amber-500/20 text-amber-800">
            {isInsecureContext ? <Lock className="h-5 w-5" /> : <AlertTriangle className="h-5 w-5" />}
          </div>
          <div>
            <h1 className="font-display text-lg font-bold">
              {isInsecureContext
                ? "HTTPS Required for WebGPU"
                : isMissing
                ? "WebGPU Required"
                : "3D Map Initialization Error"}
            </h1>
            <p className="text-xs text-stone-500">NIT Agartala 3D Campus Map</p>
          </div>
        </div>
        <p className="text-sm leading-relaxed text-stone-700">
          {isInsecureContext
            ? "Open this site over HTTPS (or localhost) to enable 3D WebGPU rendering and GPS."
            : isMissing
            ? "Your browser does not expose navigator.gpu (WebGPU). Try opening this page in Chrome 113+, Edge 113+, or Safari 18+ with hardware acceleration enabled."
            : "Could not initialize the 3D campus renderer on this device."}
        </p>
        {httpsUrl && (
          <a
            href={httpsUrl}
            className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-stone-900 px-4 py-2.5 text-sm font-semibold text-amber-50 transition hover:bg-stone-800"
          >
            <Lock className="h-4 w-4" />
            Switch to HTTPS
          </a>
        )}
        {!isInsecureContext && !isMissing && (
          <pre className="mt-3 overflow-x-auto rounded-xl bg-stone-900/8 p-2.5 font-mono text-[11px] text-stone-700">
            {reason}
          </pre>
        )}
        <div className="mt-4 text-xs text-stone-500">
          {isInsecureContext
            ? "When using the local dev certificate on your phone, tap Advanced → Proceed once."
            : <>You can still view the Phase 1 Blender renders in <code className="font-mono">output/previews/</code>.</>}
        </div>
      </div>
    </div>
  );
}
