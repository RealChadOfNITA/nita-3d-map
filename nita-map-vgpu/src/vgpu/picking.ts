// Tight 32x32 sub-frustum GPU ID picking (adapted from vgpu example:modular-city).
// Renders at full 1:1 device pixel resolution around the pointer so even tiny buildings
// pick accurately when zoomed out.

import { multiplyMatrices } from "vgpu/scene";

export const PICK_SIZE = 32;
export const PICK_FORMAT = "rgba8unorm" as const;

export interface PickPoint {
  readonly x: number;
  readonly y: number;
}

export interface PickRequest extends PickPoint {
  readonly token: number;
  readonly radius: number;
  readonly generation: number;
  readonly kind: "click" | "hover";
}

export function pickViewProjection(
  viewProjection: ArrayLike<number>,
  point: PickPoint,
  outputSize: readonly [number, number],
  out: Float32Array = new Float32Array(16)
): Float32Array {
  const [width, height] = outputSize;
  const nx = (2 * point.x) / width - 1;
  const ny = 1 - (2 * point.y) / height;
  const hx = PICK_SIZE / width;
  const hy = PICK_SIZE / height;
  const win = [1 / hx, 0, 0, 0, 0, 1 / hy, 0, 0, 0, 0, 1, 0, -nx / hx, -ny / hy, 0, 1];
  return multiplyMatrices(win, viewProjection, out) as Float32Array;
}

export function decodePick(bytes: Uint8Array, radius: number, size = PICK_SIZE): number {
  if (bytes.length < size * size * 4) throw new RangeError(`Pick readback has ${bytes.length} bytes`);
  const center = size / 2;
  let best = 0;
  let bestDistance = radius * radius;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const offset = (y * size + x) * 4;
      const id =
        (bytes[offset]! |
          (bytes[offset + 1]! << 8) |
          (bytes[offset + 2]! << 16) |
          (bytes[offset + 3]! << 24)) >>>
        0;
      if (id === 0) continue;
      const dx = x + 0.5 - center;
      const dy = y + 0.5 - center;
      const distance = dx * dx + dy * dy;
      if (distance <= bestDistance) {
        if (distance === bestDistance && best !== 0) continue;
        best = id;
        bestDistance = distance;
      }
    }
  }
  return best;
}

export function pickRadius(pointerType: string, devicePixelRatio: number): number {
  const css = pointerType === "touch" ? 10 : 2.5;
  return Math.min(PICK_SIZE / 2, Math.max(1, css * devicePixelRatio));
}

export class PickQueue {
  #latest = 0;
  #pending: PickRequest | undefined;
  #inFlight: PickRequest | undefined;
  #disposed = false;

  request(point: PickPoint, radius: number, generation: number, kind: "click" | "hover"): number {
    if (this.#disposed) return 0;
    // Never let a hover request overwrite a queued click request!
    if (kind === "hover" && this.#pending?.kind === "click") return 0;
    const token = ++this.#latest;
    this.#pending = { x: point.x, y: point.y, radius, generation, token, kind };
    return token;
  }

  begin(): PickRequest | undefined {
    if (this.#disposed || this.#inFlight || !this.#pending) return undefined;
    this.#inFlight = this.#pending;
    this.#pending = undefined;
    return this.#inFlight;
  }

  finish(request: PickRequest, bytes: Uint8Array, generation: number): number | undefined {
    if (this.#inFlight === request) this.#inFlight = undefined;
    if (this.#disposed || request.generation !== generation) return undefined;
    // Drop stale hover reads if a newer request arrived; always honor clicks!
    if (request.kind === "hover" && request.token !== this.#latest) return undefined;
    return decodePick(bytes, request.radius);
  }

  abandon(request: PickRequest): void {
    if (this.#inFlight === request) this.#inFlight = undefined;
  }

  dispose(): void {
    this.#disposed = true;
    this.#pending = undefined;
    this.#inFlight = undefined;
  }
}
