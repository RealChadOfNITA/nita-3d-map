// Hybrid Online (Supabase Realtime) + Offline P2P Mesh (Google Nearby Connections P2P_CLUSTER)
// + Web Local Demo (BroadcastChannel) transport for Live Location Sharing and Multi-Hop Nearby SOS.

import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { Network } from "@capacitor/network";
import { createClient, type RealtimeChannel, type SupabaseClient } from "@supabase/supabase-js";

import { CAMPUS_DATA } from "../campus/types";
import {
  formatDistance,
  hasLocation,
  haversineMeters,
  makeSessionId,
  pickUserColor,
  type LiveUser,
  type SosAlert,
  type SosTag,
} from "../realtime/campus_realtime";

export { formatDistance, hasLocation, haversineMeters, makeSessionId, pickUserColor };
export type { LiveUser, SosAlert, SosTag };

export type MeshStatus = "online" | "p2p_mesh" | "local_demo" | "offline";

/**
 * Who this device's own SOS actually got to:
 * "online" = accepted by the realtime server, "nearby" = handed to at least one nearby phone,
 * "none" = it has not left this device.
 */
export type SosReach = "sending" | "online" | "nearby" | "none";

interface NearbyMeshPlugin {
  checkPermissions(): Promise<{ granted: boolean; missing: string[] }>;
  requestMeshPermissions(): Promise<{ granted: boolean; missing: string[] }>;
  start(options: { name: string }): Promise<{ started: boolean; serviceId: string }>;
  stop(): Promise<void>;
  broadcast(options: { payload: string }): Promise<{ sentTo: number }>;
  addListener(
    eventName: "payloadReceived",
    listenerFunc: (data: { endpointId: string; payload: string }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "peerConnected",
    listenerFunc: (data: { endpointId: string; name: string }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "peerDisconnected",
    listenerFunc: (data: { endpointId: string }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "statusChanged",
    listenerFunc: (data: { status: string; peerCount: number }) => void
  ): Promise<PluginListenerHandle>;
}

const NearbyMesh = registerPlugin<NearbyMeshPlugin>("NearbyMesh");

type MeshPacket =
  | {
      type: "loc";
      id: string;
      name: string;
      lat: number;
      lon: number;
      color?: string;
      ts: number;
    }
  | {
      type: "loc_leave";
      id: string;
      ts: number;
    }
  | {
      type: "sos";
      id: string;
      msgId: string;
      senderName: string;
      tag: SosTag;
      note?: string;
      lat: number | null;
      lon: number | null;
      ts: number;
      hops: number;
    }
  | {
      type: "sos_cancel";
      id: string;
      msgId: string;
      alertId?: string;
      ts: number;
      hops: number;
    };

type LocalChannelMsg =
  | { type: "sync_request"; from: string }
  | { type: "presence_update"; user: LiveUser }
  | { type: "presence_leave"; userId: string }
  | { type: "sos_alert"; alert: SosAlert }
  | { type: "sos_cancel"; senderId: string; alertId?: string };

const CHANNEL_NAME = "nita-campus-live-v1";
const USER_STALE_MS = 25_000;
const SOS_STALE_MS = 30 * 60_000;
const MAX_SOS_HOPS = 3;

/** Closest named building, or null when the position is not on or near campus. */
export function nearestBuildingName(lat: number, lon: number): string | null {
  let bestName = "";
  let bestDist = Infinity;
  for (const b of CAMPUS_DATA.buildings) {
    if (!b.is_named || !b.display_name) continue;
    const d = haversineMeters(lat, lon, b.lat, b.lon);
    if (d < bestDist) {
      bestDist = d;
      bestName = b.display_name;
    }
  }
  return bestDist < 800 ? `${bestName} (~${Math.round(bestDist)} m)` : null;
}

/** Only states a place when there is a real GPS fix to back it up. */
export function buildOfflineSmsUri(
  tag: SosTag,
  coords: { lat: number; lon: number } | null,
  note?: string
): string {
  const lines: string[] = [];
  if (coords) {
    const lat = coords.lat.toFixed(6);
    const lon = coords.lon.toFixed(6);
    const nearest = nearestBuildingName(coords.lat, coords.lon);
    lines.push(`SOS [${tag}] — Need help${nearest ? " at NIT Agartala" : ""}`);
    if (nearest) lines.push(`Nearest: ${nearest}`);
    lines.push(`GPS: ${lat}, ${lon}`, `Map: https://maps.google.com/?q=${lat},${lon}`);
  } else {
    lines.push(`SOS [${tag}] — Need help`, "My GPS location is not available. Please call me.");
  }
  if (note && note.trim()) lines.push(`Note: ${note.trim()}`);
  return `sms:?body=${encodeURIComponent(lines.join("\n"))}`;
}

export interface RealtimeMeshHandlers {
  readonly onUsersChange: (users: LiveUser[]) => void;
  readonly onSosChange: (alerts: SosAlert[]) => void;
  readonly onMeshStatusChange: (status: MeshStatus, peerCount: number) => void;
  /** Fires as this device's own SOS gets out, including later retries. */
  readonly onSosReachChange: (reach: SosReach) => void;
}

export interface RealtimeMeshClient {
  readonly selfId: string;
  readonly status: MeshStatus;
  startSharing(user: Omit<LiveUser, "id" | "updatedAt">): Promise<void>;
  updateLocation(user: Omit<LiveUser, "id" | "updatedAt">): Promise<void>;
  stopSharing(): Promise<void>;
  sendSos(alert: Omit<SosAlert, "id" | "senderId" | "createdAt">): Promise<SosAlert>;
  cancelSos(alertId?: string): Promise<void>;
  dispose(): void;
}

export function createRealtimeMesh(handlers: RealtimeMeshHandlers): RealtimeMeshClient {
  const selfId = makeSessionId();
  const supaUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim();
  const supaKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim();
  const hasSupabase = Boolean(supaUrl && supaKey);
  const isNative = Capacitor.isNativePlatform();

  const users = new Map<string, LiveUser>();
  const alerts = new Map<string, SosAlert>();
  const seenMsgIds = new Set<string>();
  const nativePeers = new Set<string>();
  const nativeListeners: PluginListenerHandle[] = [];

  let myUser: LiveUser | null = null;
  let myAlert: SosAlert | null = null;
  let sosReach: SosReach = "none";
  let disposed = false;
  let connected = typeof navigator !== "undefined" ? navigator.onLine : true;
  let currentStatus: MeshStatus = "offline";
  let p2pActive = false;

  // Supabase handles
  let supaClient: SupabaseClient | null = null;
  let supaChannel: RealtimeChannel | null = null;
  let supaSubscribed = false;

  // BroadcastChannel fallback for web local/demo testing
  const bc =
    !isNative && typeof BroadcastChannel !== "undefined"
      ? new BroadcastChannel(CHANNEL_NAME)
      : null;

  const setStatus = (next: MeshStatus) => {
    currentStatus = next;
    handlers.onMeshStatusChange(next, nativePeers.size);
  };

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

  /** Returns how many nearby phones the packet was handed to. */
  const sendP2pPacket = async (pkt: MeshPacket): Promise<number> => {
    if (!isNative || !p2pActive) return 0;
    try {
      const { sentTo } = await NearbyMesh.broadcast({ payload: JSON.stringify(pkt) });
      return sentTo;
    } catch (err) {
      console.warn("[NearbyMesh] broadcast failed:", err);
      return 0;
    }
  };

  const setSosReach = (next: SosReach) => {
    sosReach = next;
    handlers.onSosReachChange(next);
  };

  const sendAlertOnline = async (alert: SosAlert): Promise<void> => {
    if (!supaChannel || !supaSubscribed || !connected) return;
    try {
      const res = await supaChannel.send({ type: "broadcast", event: "sos_alert", payload: alert });
      if (res === "ok" && myAlert?.id === alert.id) setSosReach("online");
      else if (res !== "ok") console.warn("[RealtimeMesh] SOS not accepted:", res);
    } catch (err) {
      console.warn("[RealtimeMesh] SOS send failed:", err);
    }
  };

  const sendAlertNearby = async (alert: SosAlert): Promise<void> => {
    const sentTo = await sendP2pPacket({
      type: "sos",
      id: selfId,
      msgId: alert.id,
      senderName: alert.senderName,
      tag: alert.tag,
      note: alert.note,
      lat: alert.lat,
      lon: alert.lon,
      ts: alert.createdAt,
      hops: 0,
    });
    if (sentTo > 0 && myAlert?.id === alert.id && sosReach !== "online") setSosReach("nearby");
  };

  const handleIncomingMeshPacket = (raw: string) => {
    let pkt: MeshPacket;
    try {
      pkt = JSON.parse(raw) as MeshPacket;
    } catch {
      return;
    }
    if (!pkt || typeof pkt !== "object" || !pkt.type || pkt.id === selfId) return;

    if (pkt.type === "loc") {
      users.set(pkt.id, {
        id: pkt.id,
        name: pkt.name || "NITA Student",
        lat: pkt.lat,
        lon: pkt.lon,
        color: pkt.color || pickUserColor(pkt.id),
        updatedAt: Date.now(),
      });
      emitUsers();
    } else if (pkt.type === "loc_leave") {
      users.delete(pkt.id);
      emitUsers();
    } else if (pkt.type === "sos") {
      if (seenMsgIds.has(pkt.msgId)) return;
      seenMsgIds.add(pkt.msgId);
      alerts.set(pkt.msgId, {
        id: pkt.msgId,
        senderId: pkt.id,
        senderName: pkt.senderName || "NITA Student",
        tag: pkt.tag,
        note: pkt.note,
        lat: pkt.lat ?? null,
        lon: pkt.lon ?? null,
        createdAt: pkt.ts || Date.now(),
      });
      emitAlerts();
      // Multi-hop SOS mesh relay: re-broadcast unseen alerts with hops < 3!
      if (pkt.hops < MAX_SOS_HOPS) {
        void sendP2pPacket({ ...pkt, hops: pkt.hops + 1 });
      }
    } else if (pkt.type === "sos_cancel") {
      if (seenMsgIds.has(pkt.msgId)) return;
      seenMsgIds.add(pkt.msgId);
      if (pkt.alertId) {
        alerts.delete(pkt.alertId);
      } else {
        for (const [id, a] of alerts) {
          if (a.senderId === pkt.id) alerts.delete(id);
        }
      }
      emitAlerts();
      if (pkt.hops < MAX_SOS_HOPS) {
        void sendP2pPacket({ ...pkt, hops: pkt.hops + 1 });
      }
    }
  };

  const ensureNativeMesh = async (displayName: string) => {
    if (!isNative || p2pActive) return;
    try {
      const perms = await NearbyMesh.requestMeshPermissions();
      if (!perms.granted) {
        console.warn("[NearbyMesh] Missing permissions:", perms.missing);
        return;
      }
      if (nativeListeners.length === 0) {
        nativeListeners.push(
          await NearbyMesh.addListener("peerConnected", ({ endpointId }) => {
            nativePeers.add(endpointId);
            handlers.onMeshStatusChange(currentStatus, nativePeers.size);
            if (myUser) {
              void sendP2pPacket({
                type: "loc",
                id: selfId,
                name: myUser.name,
                lat: myUser.lat,
                lon: myUser.lon,
                color: myUser.color,
                ts: Date.now(),
              });
            }
            if (myAlert) void sendAlertNearby(myAlert);
          }),
          await NearbyMesh.addListener("peerDisconnected", ({ endpointId }) => {
            nativePeers.delete(endpointId);
            handlers.onMeshStatusChange(currentStatus, nativePeers.size);
          }),
          await NearbyMesh.addListener("payloadReceived", ({ payload }) => {
            handleIncomingMeshPacket(payload);
          })
        );
      }
      await NearbyMesh.start({ name: displayName || "NITA Student" });
      p2pActive = true;
      if (!connected || !hasSupabase) {
        setStatus("p2p_mesh");
      } else {
        handlers.onMeshStatusChange(currentStatus, nativePeers.size);
      }
    } catch (err) {
      console.warn("[NearbyMesh] start failed:", err);
    }
  };

  const stopNativeMesh = async () => {
    if (!isNative || !p2pActive) return;
    p2pActive = false;
    nativePeers.clear();
    try {
      await NearbyMesh.stop();
    } catch {
      // Ignore teardown errors
    }
  };

  const ensureSupabase = () => {
    if (!hasSupabase || !supaUrl || !supaKey || supaChannel) return;
    supaClient = createClient(supaUrl, supaKey);
    supaChannel = supaClient.channel(CHANNEL_NAME, {
      config: { presence: { key: selfId }, broadcast: { self: false, ack: true } },
    });
    supaChannel
      .on("presence", { event: "sync" }, () => {
        if (!supaChannel || disposed) return;
        const state = supaChannel.presenceState<LiveUser>();
        for (const [key, list] of Object.entries(state)) {
          const latest = list[list.length - 1];
          if (latest && typeof latest.lat === "number" && typeof latest.lon === "number") {
            users.set(key, { ...latest, id: key });
          }
        }
        if (myUser) users.set(selfId, myUser);
        emitUsers();
      })
      .on("broadcast", { event: "sos_alert" }, ({ payload }) => {
        const alert = payload as SosAlert | undefined;
        if (!alert?.id || disposed || seenMsgIds.has(alert.id)) return;
        seenMsgIds.add(alert.id);
        alerts.set(alert.id, alert);
        emitAlerts();
      })
      .on("broadcast", { event: "sos_cancel" }, ({ payload }) => {
        const data = payload as { senderId?: string; alertId?: string } | undefined;
        if (!data || disposed) return;
        if (data.alertId) alerts.delete(data.alertId);
        else if (data.senderId) {
          for (const [id, a] of alerts) {
            if (a.senderId === data.senderId) alerts.delete(id);
          }
        }
        emitAlerts();
      })
      .subscribe(async (status, err) => {
        if (disposed) return;
        if (status === "SUBSCRIBED") {
          supaSubscribed = true;
          // An SOS raised before the channel was ready still has to go out.
          if (myAlert && sosReach !== "online") void sendAlertOnline(myAlert);
          if (myUser && supaChannel) await supaChannel.track(myUser);
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.error("[RealtimeMesh] Supabase error:", status, err);
        }
      });
  };

  const evaluateTransport = async () => {
    if (disposed) return;
    if (connected && hasSupabase) {
      ensureSupabase();
      if (p2pActive && !myUser && !myAlert) await stopNativeMesh();
      setStatus("online");
    } else if (isNative && (!connected || !hasSupabase)) {
      setStatus("p2p_mesh");
      if (myUser || myAlert) await ensureNativeMesh(myUser?.name || "NITA Student");
    } else if (!hasSupabase && bc) {
      setStatus("local_demo");
    } else {
      setStatus("offline");
    }
  };

  const postLocal = (msg: LocalChannelMsg) => {
    try {
      bc?.postMessage(msg);
    } catch {
      // Ignore closed channel
    }
  };

  if (bc) {
    bc.onmessage = (ev: MessageEvent<LocalChannelMsg>) => {
      if (disposed) return;
      const msg = ev.data;
      if (!msg) return;
      if (msg.type === "sync_request") {
        if (myUser) postLocal({ type: "presence_update", user: myUser });
        if (myAlert) postLocal({ type: "sos_alert", alert: myAlert });
      } else if (msg.type === "presence_update") {
        users.set(msg.user.id, msg.user);
        emitUsers();
      } else if (msg.type === "presence_leave") {
        users.delete(msg.userId);
        emitUsers();
      } else if (msg.type === "sos_alert") {
        if (!seenMsgIds.has(msg.alert.id)) {
          seenMsgIds.add(msg.alert.id);
          alerts.set(msg.alert.id, msg.alert);
          emitAlerts();
        }
      } else if (msg.type === "sos_cancel") {
        if (msg.alertId) alerts.delete(msg.alertId);
        else {
          for (const [id, a] of alerts) {
            if (a.senderId === msg.senderId) alerts.delete(id);
          }
        }
        emitAlerts();
      }
    };
    postLocal({ type: "sync_request", from: selfId });
  }

  // Subscribe to @capacitor/network connectivity changes
  let netListener: PluginListenerHandle | null = null;
  void Network.getStatus()
    .then((st) => {
      connected = st.connected;
      return evaluateTransport();
    })
    .catch(() => evaluateTransport());
  void Network.addListener("networkStatusChange", (st) => {
    connected = st.connected;
    void evaluateTransport();
  })
    .then((h) => {
      netListener = h;
    })
    .catch(() => undefined);

  const pruneTimer = window.setInterval(() => {
    if (disposed) return;
    emitUsers();
    emitAlerts();
  }, 5_000);

  const heartbeat = window.setInterval(() => {
    if (disposed || !myUser) return;
    myUser = { ...myUser, updatedAt: Date.now() };
    users.set(selfId, myUser);
    if (currentStatus === "local_demo") {
      postLocal({ type: "presence_update", user: myUser });
    } else if (currentStatus === "p2p_mesh") {
      void sendP2pPacket({
        type: "loc",
        id: selfId,
        name: myUser.name,
        lat: myUser.lat,
        lon: myUser.lon,
        color: myUser.color,
        ts: Date.now(),
      });
    }
  }, 4_500);

  const onUnload = () => {
    if (myUser) {
      if (supaChannel) void supaChannel.untrack();
      if (bc) postLocal({ type: "presence_leave", userId: selfId });
      if (p2pActive) void sendP2pPacket({ type: "loc_leave", id: selfId, ts: Date.now() });
    }
  };
  window.addEventListener("beforeunload", onUnload);
  window.addEventListener("pagehide", onUnload);

  return {
    selfId,
    get status() {
      return currentStatus;
    },
    async startSharing(input) {
      myUser = { ...input, id: selfId, updatedAt: Date.now() };
      users.set(selfId, myUser);
      emitUsers();
      if (connected && hasSupabase) {
        ensureSupabase();
        if (supaChannel && supaSubscribed) await supaChannel.track(myUser);
      } else if (isNative) {
        await ensureNativeMesh(myUser.name);
        await sendP2pPacket({
          type: "loc",
          id: selfId,
          name: myUser.name,
          lat: myUser.lat,
          lon: myUser.lon,
          color: myUser.color,
          ts: Date.now(),
        });
      } else if (bc) {
        postLocal({ type: "presence_update", user: myUser });
      }
    },
    async updateLocation(input) {
      myUser = { ...input, id: selfId, updatedAt: Date.now() };
      users.set(selfId, myUser);
      emitUsers();
      if (supaChannel && supaSubscribed && connected) {
        await supaChannel.track(myUser);
      } else if (isNative && p2pActive) {
        await sendP2pPacket({
          type: "loc",
          id: selfId,
          name: myUser.name,
          lat: myUser.lat,
          lon: myUser.lon,
          color: myUser.color,
          ts: Date.now(),
        });
      } else if (bc) {
        postLocal({ type: "presence_update", user: myUser });
      }
    },
    async stopSharing() {
      myUser = null;
      users.delete(selfId);
      emitUsers();
      if (supaChannel && supaSubscribed) await supaChannel.untrack();
      if (isNative && p2pActive) {
        await sendP2pPacket({ type: "loc_leave", id: selfId, ts: Date.now() });
        if (!myAlert) await stopNativeMesh();
      }
      if (bc) postLocal({ type: "presence_leave", userId: selfId });
    },
    async sendSos(input) {
      const msgId = `sos_${selfId}_${Date.now()}`;
      seenMsgIds.add(msgId);
      const alert: SosAlert = {
        ...input,
        id: msgId,
        senderId: selfId,
        createdAt: Date.now(),
      };
      myAlert = alert;
      alerts.set(msgId, alert);
      setSosReach("sending");
      emitAlerts();
      if (bc) {
        postLocal({ type: "sos_alert", alert });
      }
      if (connected && hasSupabase) ensureSupabase();
      // Both routes at once, so a slow network never holds up nearby phones.
      await Promise.all([
        sendAlertOnline(alert),
        isNative ? ensureNativeMesh(alert.senderName).then(() => sendAlertNearby(alert)) : undefined,
      ]);
      if (myAlert?.id === alert.id && sosReach === "sending") setSosReach("none");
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
      const cancelMsgId = `cancel_${selfId}_${Date.now()}`;
      seenMsgIds.add(cancelMsgId);
      if (supaChannel && supaSubscribed && connected) {
        void supaChannel.send({
          type: "broadcast",
          event: "sos_cancel",
          payload: { senderId: selfId, alertId: idToCancel },
        });
      }
      if (isNative && p2pActive) {
        await sendP2pPacket({
          type: "sos_cancel",
          id: selfId,
          msgId: cancelMsgId,
          alertId: idToCancel,
          ts: Date.now(),
          hops: 0,
        });
        if (!myUser) await stopNativeMesh();
      }
      if (bc) {
        postLocal({ type: "sos_cancel", senderId: selfId, alertId: idToCancel });
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      window.clearInterval(pruneTimer);
      window.clearInterval(heartbeat);
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("pagehide", onUnload);
      void netListener?.remove();
      for (const h of nativeListeners) void h.remove();
      void stopNativeMesh();
      if (supaChannel) {
        void supaChannel.untrack();
        if (supaClient) void supaClient.removeChannel(supaChannel);
      }
      if (myUser && bc) postLocal({ type: "presence_leave", userId: selfId });
      bc?.close();
    },
  };
}
