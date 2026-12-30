// Opt-in Live Location Sharing + Nearby SOS realtime transport.
// Uses Supabase Realtime (Presence + Broadcast) when VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
// are configured; cleanly falls back to BroadcastChannel("nita-campus-live-v1") for instant
// multi-tab local/demo testing without external keys.

import { createClient, type RealtimeChannel, type SupabaseClient } from "@supabase/supabase-js";

export type SosTag = "Medical" | "Safety" | "Need Help";

export interface LiveUser {
  readonly id: string;
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  readonly accuracy?: number;
  readonly updatedAt: number;
  readonly color: string;
}

export interface SosAlert {
  readonly id: string;
  readonly senderId: string;
  readonly senderName: string;
  /** null when the sender had no real GPS fix. Never substitute a placeholder position. */
  readonly lat: number | null;
  readonly lon: number | null;
  readonly tag: SosTag;
  readonly note?: string;
  readonly createdAt: number;
}

export type LocatedSosAlert = SosAlert & { readonly lat: number; readonly lon: number };

export function hasLocation(alert: SosAlert): alert is LocatedSosAlert {
  return typeof alert.lat === "number" && typeof alert.lon === "number";
}

export type RealtimeMode = "supabase" | "local_demo";

export interface RealtimeHandlers {
  readonly onUsersChange: (users: LiveUser[]) => void;
  readonly onSosChange: (alerts: SosAlert[]) => void;
  readonly onStatusChange?: (status: string) => void;
}

export interface CampusRealtimeClient {
  readonly mode: RealtimeMode;
  readonly selfId: string;
  startSharing(user: Omit<LiveUser, "id" | "updatedAt">): Promise<void>;
  updateLocation(user: Omit<LiveUser, "id" | "updatedAt">): Promise<void>;
  stopSharing(): Promise<void>;
  sendSos(alert: Omit<SosAlert, "id" | "senderId" | "createdAt">): Promise<SosAlert>;
  cancelSos(alertId?: string): Promise<void>;
  dispose(): void;
}

type LocalMessage =
  | { type: "sync_request"; from: string }
  | { type: "presence_update"; user: LiveUser }
  | { type: "presence_leave"; userId: string }
  | { type: "sos_alert"; alert: SosAlert }
  | { type: "sos_cancel"; senderId: string; alertId?: string };

const CHANNEL_NAME = "nita-campus-live-v1";
const USER_STALE_MS = 22_000;
const SOS_STALE_MS = 30 * 60_000;
const AVATAR_COLORS = ["#0ea5e9", "#10b981", "#8b5cf6", "#f59e0b", "#ec4899", "#06b6d4"] as const;

export function pickUserColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length]!;
}

export function makeSessionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().slice(0, 12);
  }
  return `stu_${Math.random().toString(36).slice(2, 10)}`;
}

/** Real-world surface distance in meters between two GPS coordinates. */
export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return "—";
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

export function createCampusRealtime(handlers: RealtimeHandlers): CampusRealtimeClient {
  const selfId = makeSessionId();
  const supaUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim();
  const supaKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim();
  const useSupabase = Boolean(supaUrl && supaKey);

  const users = new Map<string, LiveUser>();
  const alerts = new Map<string, SosAlert>();
  let myUser: LiveUser | null = null;
  let myAlert: SosAlert | null = null;
  let disposed = false;

  const emitUsers = () => {
    const now = Date.now();
    for (const [id, u] of users) {
      if (id !== selfId && now - u.updatedAt > USER_STALE_MS) {
        users.delete(id);
      }
    }
    handlers.onUsersChange(Array.from(users.values()));
  };

  const emitAlerts = () => {
    const now = Date.now();
    for (const [id, a] of alerts) {
      if (now - a.createdAt > SOS_STALE_MS) alerts.delete(id);
    }
    const sorted = Array.from(alerts.values()).sort((a, b) => b.createdAt - a.createdAt);
    handlers.onSosChange(sorted);
  };

  const pruneTimer = window.setInterval(() => {
    if (disposed) return;
    emitUsers();
    emitAlerts();
  }, 5_000);

  if (useSupabase && supaUrl && supaKey) {
    let client: SupabaseClient | null = null;
    let channel: RealtimeChannel | null = null;
    let subscribed = false;

    client = createClient(supaUrl, supaKey);
    channel = client.channel(CHANNEL_NAME, {
      config: {
        presence: { key: selfId },
        broadcast: { self: false },
      },
    });

    channel
      .on("presence", { event: "sync" }, () => {
        if (!channel || disposed) return;
        const state = channel.presenceState<LiveUser>();
        users.clear();
        for (const [key, presences] of Object.entries(state)) {
          const latest = presences[presences.length - 1];
          if (latest && typeof latest.lat === "number" && typeof latest.lon === "number") {
            users.set(key, { ...latest, id: key });
          }
        }
        if (myUser) users.set(selfId, myUser);
        emitUsers();
      })
      .on("broadcast", { event: "sos_alert" }, ({ payload }) => {
        const alert = payload as SosAlert | undefined;
        if (!alert || !alert.id || disposed) return;
        alerts.set(alert.id, alert);
        emitAlerts();
      })
      .on("broadcast", { event: "sos_cancel" }, ({ payload }) => {
        const data = payload as { senderId?: string; alertId?: string } | undefined;
        if (!data || disposed) return;
        if (data.alertId) {
          alerts.delete(data.alertId);
        } else if (data.senderId) {
          for (const [id, a] of alerts) {
            if (a.senderId === data.senderId) alerts.delete(id);
          }
        }
        emitAlerts();
      })
      .subscribe(async (status, err) => {
        if (disposed) return;
        if (status === "SUBSCRIBED") {
          subscribed = true;
          handlers.onStatusChange?.("Connected (Supabase Realtime)");
          if (myUser && channel) {
            await channel.track(myUser);
          }
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.error("[Realtime] Supabase channel issue:", status, err);
          handlers.onStatusChange?.("Realtime unavailable");
        }
      });

    const onBeforeUnload = () => {
      if (channel && myUser) void channel.untrack();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("pagehide", onBeforeUnload);

    return {
      mode: "supabase",
      selfId,
      async startSharing(input) {
        myUser = { ...input, id: selfId, updatedAt: Date.now() };
        users.set(selfId, myUser);
        emitUsers();
        if (channel && subscribed) {
          await channel.track(myUser);
        }
      },
      async updateLocation(input) {
        myUser = { ...input, id: selfId, updatedAt: Date.now() };
        users.set(selfId, myUser);
        emitUsers();
        if (channel && subscribed) {
          await channel.track(myUser);
        }
      },
      async stopSharing() {
        myUser = null;
        users.delete(selfId);
        emitUsers();
        if (channel && subscribed) {
          await channel.untrack();
        }
      },
      async sendSos(input) {
        const alert: SosAlert = {
          ...input,
          id: `sos_${selfId}_${Date.now()}`,
          senderId: selfId,
          createdAt: Date.now(),
        };
        myAlert = alert;
        alerts.set(alert.id, alert);
        emitAlerts();
        if (channel && subscribed) {
          await channel.send({ type: "broadcast", event: "sos_alert", payload: alert });
        }
        return alert;
      },
      async cancelSos(alertId) {
        const idToCancel = alertId ?? myAlert?.id;
        if (idToCancel) alerts.delete(idToCancel);
        else {
          for (const [id, a] of alerts) {
            if (a.senderId === selfId) alerts.delete(id);
          }
        }
        myAlert = null;
        emitAlerts();
        if (channel && subscribed) {
          await channel.send({
            type: "broadcast",
            event: "sos_cancel",
            payload: { senderId: selfId, alertId: idToCancel },
          });
        }
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        window.clearInterval(pruneTimer);
        window.removeEventListener("beforeunload", onBeforeUnload);
        window.removeEventListener("pagehide", onBeforeUnload);
        if (channel) {
          void channel.untrack();
          if (client) void client.removeChannel(channel);
        }
      },
    };
  }

  // Local / Demo Mode via BroadcastChannel (instant cross-tab multi-user sync!)
  const bc = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(CHANNEL_NAME) : null;
  const post = (msg: LocalMessage) => {
    try {
      bc?.postMessage(msg);
    } catch {
      // Ignore closed channel
    }
  };

  if (bc) {
    bc.onmessage = (ev: MessageEvent<LocalMessage>) => {
      if (disposed) return;
      const msg = ev.data;
      if (!msg) return;
      if (msg.type === "sync_request") {
        if (myUser) post({ type: "presence_update", user: myUser });
        if (myAlert) post({ type: "sos_alert", alert: myAlert });
      } else if (msg.type === "presence_update") {
        users.set(msg.user.id, msg.user);
        emitUsers();
      } else if (msg.type === "presence_leave") {
        users.delete(msg.userId);
        emitUsers();
      } else if (msg.type === "sos_alert") {
        alerts.set(msg.alert.id, msg.alert);
        emitAlerts();
      } else if (msg.type === "sos_cancel") {
        if (msg.alertId) {
          alerts.delete(msg.alertId);
        } else {
          for (const [id, a] of alerts) {
            if (a.senderId === msg.senderId) alerts.delete(id);
          }
        }
        emitAlerts();
      }
    };
    post({ type: "sync_request", from: selfId });
  }

  const heartbeat = window.setInterval(() => {
    if (disposed || !myUser) return;
    myUser = { ...myUser, updatedAt: Date.now() };
    users.set(selfId, myUser);
    post({ type: "presence_update", user: myUser });
  }, 4_000);

  const onUnload = () => {
    if (myUser) post({ type: "presence_leave", userId: selfId });
  };
  window.addEventListener("beforeunload", onUnload);
  window.addEventListener("pagehide", onUnload);
  handlers.onStatusChange?.("Local Demo Mode (multi-tab)");

  return {
    mode: "local_demo",
    selfId,
    async startSharing(input) {
      myUser = { ...input, id: selfId, updatedAt: Date.now() };
      users.set(selfId, myUser);
      emitUsers();
      post({ type: "presence_update", user: myUser });
    },
    async updateLocation(input) {
      myUser = { ...input, id: selfId, updatedAt: Date.now() };
      users.set(selfId, myUser);
      emitUsers();
      post({ type: "presence_update", user: myUser });
    },
    async stopSharing() {
      myUser = null;
      users.delete(selfId);
      emitUsers();
      post({ type: "presence_leave", userId: selfId });
    },
    async sendSos(input) {
      const alert: SosAlert = {
        ...input,
        id: `sos_${selfId}_${Date.now()}`,
        senderId: selfId,
        createdAt: Date.now(),
      };
      myAlert = alert;
      alerts.set(alert.id, alert);
      emitAlerts();
      post({ type: "sos_alert", alert });
      return alert;
    },
    async cancelSos(alertId) {
      const idToCancel = alertId ?? myAlert?.id;
      if (idToCancel) alerts.delete(idToCancel);
      else {
        for (const [id, a] of alerts) {
          if (a.senderId === selfId) alerts.delete(id);
        }
      }
      myAlert = null;
      emitAlerts();
      post({ type: "sos_cancel", senderId: selfId, alertId: idToCancel });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      window.clearInterval(pruneTimer);
      window.clearInterval(heartbeat);
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("pagehide", onUnload);
      if (myUser) post({ type: "presence_leave", userId: selfId });
      bc?.close();
    },
  };
}
