import { dolly, orbit, type OrbitRig } from "vgpu/scene";

export const ORBIT_LIMITS = {
  minPitch: 0.24,
  maxPitch: 1.44,
  minDistance: 12,
  maxDistance: 270,
} as const;

const PAN_LIMIT = 56;
// Strict mobile-friendly tap criteria: prevents accidental selection while panning/pinching.
const TAP_DISTANCE = 8;
const TAP_DURATION = 220;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

const isTouchOnlyDevice = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(hover: none)").matches;

export interface TapEvent {
  readonly clientX: number;
  readonly clientY: number;
  readonly pointerType: string;
}

export interface HoverEvent {
  readonly clientX: number;
  readonly clientY: number;
  readonly pointerType: string;
}

export interface OrbitInputOptions {
  onTap(event: TapEvent): void;
  onHover?(event: HoverEvent | null): void;
  onUserInteract?(): void;
}

export interface OrbitInput {
  readonly engaged: boolean;
  dispose(): void;
}

interface TrackedPointer {
  x: number;
  y: number;
  readonly startX: number;
  readonly startY: number;
  readonly startTime: number;
  readonly type: string;
  readonly pan: boolean;
}

export function panGround(goal: OrbitRig, right: number, forward: number): void {
  const sin = Math.sin(goal.yaw);
  const cos = Math.cos(goal.yaw);
  const x = goal.pan[0]! + right * cos - forward * sin;
  const z = goal.pan[2]! - right * sin - forward * cos;
  goal.pan[0] = Math.min(PAN_LIMIT, Math.max(-PAN_LIMIT, x));
  goal.pan[2] = Math.min(PAN_LIMIT, Math.max(-PAN_LIMIT, z));
}

export function installOrbitInput(
  element: HTMLElement,
  goal: OrbitRig,
  options: OrbitInputOptions
): OrbitInput {
  let disposed = false;
  let hovering = false;
  const pointers = new Map<number, TrackedPointer>();
  let pinchDistance = 0;
  let pinchAngle = 0;
  let pinchX = 0;
  let pinchY = 0;
  let multiTouch = false;

  const release = (pointerId: number) => {
    if (element.hasPointerCapture?.(pointerId)) element.releasePointerCapture?.(pointerId);
  };

  const pinchState = () => {
    const [a, b] = [...pointers.values()];
    const dx = b!.x - a!.x;
    const dy = b!.y - a!.y;
    return {
      distance: Math.hypot(dx, dy),
      angle: Math.atan2(dy, dx),
      x: (a!.x + b!.x) * 0.5,
      y: (a!.y + b!.y) * 0.5,
    };
  };

  const wrapAngle = (rad: number): number => {
    let a = rad;
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  };

  const pointerDown: EventListener = (event) => {
    const value = event as PointerEvent;
    if (value.pointerType === "mouse" && value.button !== 0 && value.button !== 2) return;
    // Touch 1-finger drag pans like Google Maps / insti.app; mouse left-drag orbits, right/shift pans.
    const shouldPan = value.pointerType === "touch" || value.button === 2 || value.shiftKey;
    pointers.set(value.pointerId, {
      x: value.clientX,
      y: value.clientY,
      startX: value.clientX,
      startY: value.clientY,
      startTime: value.timeStamp,
      type: value.pointerType,
      pan: shouldPan,
    });
    element.setPointerCapture?.(value.pointerId);
    if (pointers.size === 2) {
      multiTouch = true;
      ({ distance: pinchDistance, angle: pinchAngle, x: pinchX, y: pinchY } = pinchState());
    }
    if (value.pointerType === "touch") {
      options.onHover?.(null);
    }
    options.onUserInteract?.();
  };

  const pointerMove: EventListener = (event) => {
    const value = event as PointerEvent;
    const pointer = pointers.get(value.pointerId);
    if (!pointer) {
      if (value.pointerType === "mouse" && !isTouchOnlyDevice()) {
        options.onHover?.({ clientX: value.clientX, clientY: value.clientY, pointerType: value.pointerType });
      }
      return;
    }
    const deltaX = clamp(value.clientX - pointer.x, -48, 48);
    const deltaY = clamp(value.clientY - pointer.y, -48, 48);
    pointer.x = value.clientX;
    pointer.y = value.clientY;

    if (pointers.size >= 2) {
      const next = pinchState();
      // 2-finger pinch zoom centered toward midpoint (capped against violent spikes)
      if (pinchDistance > 8 && next.distance > 8) {
        const zoomFactor = clamp(pinchDistance / next.distance, 0.85, 1.18);
        dolly(goal, zoomFactor, ORBIT_LIMITS);
      }
      // 2-finger twist (bearing / yaw) + 2-finger vertical drag (tilt / pitch)
      const dAngle = clamp(wrapAngle(next.angle - pinchAngle), -0.18, 0.18);
      const dMidY = clamp(next.y - pinchY, -36, 36);
      orbit(goal, dAngle * 0.78, dMidY * 0.0030, ORBIT_LIMITS);
      // Gentle midpoint pan tracking finger centroid
      const scale = goal.distance * 0.0011;
      const dMidX = clamp(next.x - pinchX, -36, 36);
      panGround(goal, -dMidX * scale, 0);
      ({ distance: pinchDistance, angle: pinchAngle, x: pinchX, y: pinchY } = next);
      return;
    }

    if (pointer.pan) {
      const scale = goal.distance * (pointer.type === "touch" ? 0.00135 : 0.00145);
      panGround(goal, -deltaX * scale, deltaY * scale);
    } else {
      orbit(goal, -deltaX * 0.0044, deltaY * 0.0034, ORBIT_LIMITS);
    }
  };

  const pointerUp: EventListener = (event) => {
    const value = event as PointerEvent;
    const pointer = pointers.get(value.pointerId);
    if (!pointer) return;
    pointers.delete(value.pointerId);
    release(value.pointerId);
    const moved = Math.hypot(value.clientX - pointer.startX, value.clientY - pointer.startY);
    const elapsed = value.timeStamp - pointer.startTime;
    const allowMouseRightPan = pointer.type === "mouse" && pointer.pan;
    const tap =
      event.type === "pointerup" &&
      !multiTouch &&
      !allowMouseRightPan &&
      moved < TAP_DISTANCE &&
      elapsed < TAP_DURATION;
    if (pointers.size === 0) multiTouch = false;
    if (pointers.size === 1) {
      pinchDistance = 0;
    }
    if (tap) options.onTap({ clientX: value.clientX, clientY: value.clientY, pointerType: value.pointerType });
  };

  const wheel: EventListener = (event) => {
    const value = event as WheelEvent;
    value.preventDefault();
    dolly(goal, Math.exp(value.deltaY * 0.0011), ORBIT_LIMITS);
    options.onUserInteract?.();
  };
  const touchPrevent: EventListener = (event) => {
    event.preventDefault();
  };
  const contextMenu: EventListener = (event) => event.preventDefault();
  const pointerEnter: EventListener = (event) => {
    if ((event as PointerEvent).pointerType === "mouse" && !isTouchOnlyDevice()) hovering = true;
  };
  const pointerLeave: EventListener = () => {
    hovering = false;
    options.onHover?.(null);
  };

  const listeners = [
    ["pointerdown", pointerDown, undefined],
    ["pointermove", pointerMove, undefined],
    ["pointerup", pointerUp, undefined],
    ["pointercancel", pointerUp, undefined],
    ["pointerenter", pointerEnter, undefined],
    ["pointerleave", pointerLeave, undefined],
    ["contextmenu", contextMenu, undefined],
    ["wheel", wheel, { passive: false }],
    ["touchmove", touchPrevent, { passive: false }],
  ] as const;

  let installed = 0;
  try {
    for (const [type, listener, listenerOptions] of listeners) {
      element.addEventListener(type, listener, listenerOptions);
      installed++;
    }
  } catch (error) {
    for (let index = installed - 1; index >= 0; index--) {
      const [type, listener] = listeners[index]!;
      element.removeEventListener(type, listener);
    }
    throw error;
  }

  return {
    get engaged() {
      return hovering || pointers.size > 0;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const pointerId of pointers.keys()) release(pointerId);
      for (const [type, listener] of listeners) element.removeEventListener(type, listener);
      pointers.clear();
      hovering = false;
    },
  };
}
