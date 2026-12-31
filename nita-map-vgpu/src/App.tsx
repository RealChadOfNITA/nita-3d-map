import { App as CapApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { Geolocation } from "@capacitor/geolocation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  exportOverridesJson,
  loadOverrides,
  saveOverrides,
  type OverrideMap,
} from "./campus/dev_overrides";
import { frameRoute, openingSweep, prefersStill, previewWalk } from "./campus/camera_moves";
import { gpsToMeters, placeById, type CampusPlace } from "./campus/places";
import { findWalkRoute, type Place } from "./campus/routing";
import {
  CAMPUS_DATA,
  CATEGORY_META,
  MOOD_LABELS,
  gpsToWorldXZ,
  isDarkHudMood,
  isWithinCampusBounds,
  metersToWorldXZ,
  resolveAutoMood,
  type CampusBuildingData,
  type CategoryId,
  type FilterPillId,
  type MoodId,
  type MoodMode,
  type PoiMarkerData,
  type SearchItem,
  type SelectedEntity,
} from "./campus/types";
import { AndroidDownloadModal } from "./components/AndroidDownloadModal";
import { ControlsBar } from "./components/ControlsBar";
import { DevDrawer } from "./components/DevDrawer";
import { DirectionsPanel } from "./components/DirectionsPanel";
import { FilterPills } from "./components/FilterPills";
import { HoverTooltip } from "./components/HoverTooltip";
import { InfoPanel } from "./components/InfoPanel";
import { LiveLayer, type LiveLayerHandle } from "./components/LiveLayer";
import { LiveShareModal } from "./components/LiveShareModal";
import { PlaceCarousel } from "./components/PlaceCarousel";
import { PoiMarkers, type PoiMarkersHandle } from "./components/PoiMarkers";
import { RouteLayer, type RouteLayerHandle } from "./components/RouteLayer";
import { SearchBar } from "./components/SearchBar";
import { SelectionBadge, type SelectionBadgeHandle } from "./components/SelectionBadge";
import { SosAlertBanner, type VisibleSosItem } from "./components/SosAlertBanner";
import { SosButton } from "./components/SosButton";
import { SosModal } from "./components/SosModal";
import { WebGpuFallback } from "./components/WebGpuFallback";
import { SOS_NEARBY_RADIUS_M } from "./config/emergency";
import {
  createRealtimeMesh,
  hasLocation,
  haversineMeters,
  pickUserColor,
  type LiveUser,
  type MeshStatus,
  type RealtimeMeshClient,
  type SosAlert,
  type SosReach,
  type SosTag,
} from "./services/realtimeMesh";
import { createCampusRenderer, type CampusRendererHandle, type HoverPayload } from "./vgpu/renderer";

interface GpsFix {
  readonly lat: number;
  readonly lon: number;
  readonly at: number;
}

/** Older fixes are not presented as someone's current position in an emergency. */
const SOS_FIX_MAX_AGE_MS = 5 * 60_000;
const SOS_LOCATE_TIMEOUT_MS = 8_000;

function freshFix(fix: GpsFix | null): GpsFix | null {
  return fix && Date.now() - fix.at <= SOS_FIX_MAX_AGE_MS ? fix : null;
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<CampusRendererHandle | null>(null);
  const poiMarkersRef = useRef<PoiMarkersHandle | null>(null);
  const liveLayerRef = useRef<LiveLayerHandle | null>(null);
  const selectionBadgeRef = useRef<SelectionBadgeHandle | null>(null);
  const realtimeRef = useRef<RealtimeMeshClient | null>(null);
  const watchIdRef = useRef<string | number | null>(null);

  const [fatalError, setFatalError] = useState<string | null>(null);
  const [renderMode, setRenderMode] = useState<"webgpu" | "webgl2">(() => {
    if (typeof window !== "undefined") {
      const r = new URLSearchParams(window.location.search).get("renderer");
      if (r === "webgl" || r === "webgl2") return "webgl2";
    }
    return "webgpu";
  });
  const [fallbackReason, setFallbackReason] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [overrides, setOverrides] = useState<OverrideMap>(() => loadOverrides());
  const [selected, setSelected] = useState<SelectedEntity | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{ label: string; category: CategoryId; x: number; y: number } | null>(null);
  const [activeFilter, setActiveFilter] = useState<FilterPillId>("all");
  const [moodMode, setMoodMode] = useState<MoodMode>("day");
  const [mood, setMood] = useState<MoodId>("day");
  const [devMode, setDevMode] = useState(false);
  const [tiltShift, setTiltShift] = useState(0.85);
  const [idleOrbit, setIdleOrbit] = useState(false);
  const [heightScale, setHeightScale] = useState(1.0);
  const [liftCategory, setLiftCategory] = useState<CategoryId>("academics");
  const [lifts, setLifts] = useState<Record<CategoryId, number>>({
    academics: 0,
    hostels: 0,
    sports: 0,
    food_canteen: 0,
    shops: 0,
    admin: 0,
    medical: 0,
    residential: 0,
    other: 0,
  });
  const [locating, setLocating] = useState(false);
  const [trip, setTrip] = useState<{ from: Place; to: Place } | null>(null);
  const [walking, setWalking] = useState(false);
  const [searchKey, setSearchKey] = useState(0);
  const routeLayerRef = useRef<RouteLayerHandle | null>(null);
  const tripRef = useRef(trip);
  tripRef.current = trip;
  /** Stops whichever camera animation is running. */
  const stopCameraRef = useRef<() => void>(() => undefined);
  const [localGps, setLocalGps] = useState<GpsFix | null>(null);
  const [locatingSos, setLocatingSos] = useState(false);
  const sosFixRef = useRef<Promise<GpsFix | null> | null>(null);
  const [sosReach, setSosReach] = useState<SosReach>("none");
  const [liveUsers, setLiveUsers] = useState<LiveUser[]>([]);
  const [sosAlerts, setSosAlerts] = useState<SosAlert[]>([]);
  const [selfId, setSelfId] = useState("");
  const [meshStatus, setMeshStatus] = useState<MeshStatus>("offline");
  const [peerCount, setPeerCount] = useState(0);
  const [isSharingLive, setIsSharingLive] = useState(false);
  const [showLiveModal, setShowLiveModal] = useState(false);
  const [showSosModal, setShowSosModal] = useState(false);
  const [showDownloadModal, setShowDownloadModal] = useState(false);
  const isNativeApp = Capacitor.isNativePlatform();
  const [myDisplayName, setMyDisplayName] = useState("NITA Student");
  const [toast, setToast] = useState<string | null>(null);

  const overridesRef = useRef(overrides);
  overridesRef.current = overrides;

  const buildingByPickId = useMemo(() => {
    const m = new Map<number, CampusBuildingData>();
    for (const b of CAMPUS_DATA.buildings) m.set(b.pick_id, b);
    return m;
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3600);
  }, []);

  const toBuildingEntity = useCallback((b: CampusBuildingData, ovs: OverrideMap): SelectedEntity => {
    const ov = ovs[b.mesh_name];
    const effectiveName = ov?.display_name || b.display_name;
    const effectiveCat = ov?.category ?? b.category;
    return {
      kind: "building",
      id: b.mesh_name,
      pickId: b.pick_id,
      osmId: b.osm_id,
      displayName: effectiveName || `Unnamed Building (${b.osm_id})`,
      rawName: effectiveName,
      category: effectiveCat,
      isNamed: Boolean(effectiveName),
      lat: b.lat,
      lon: b.lon,
      worldXZ: metersToWorldXZ(b.center_xz[0], b.center_xz[1]),
      heightM: b.height_m,
      levels: b.levels,
      areaM2: b.area_m2,
      heightSource: b.height_source,
      source: b.source,
    };
  }, []);

  const toPoiEntity = useCallback(
    (p: PoiMarkerData): SelectedEntity => ({
      kind: "poi",
      id: p.id,
      pickId: null,
      osmId: p.osm_id,
      displayName: p.display_name,
      rawName: p.display_name,
      category: p.category,
      isNamed: true,
      lat: p.lat,
      lon: p.lon,
      worldXZ: metersToWorldXZ(p.pos_xz[0], p.pos_xz[1]),
      heightM: null,
      levels: null,
      areaM2: null,
      heightSource: null,
      note: p.note,
    }),
    []
  );

  // Build fuzzy search items across named buildings, overridden buildings, and 5 POI markers
  const searchItems = useMemo<SearchItem[]>(() => {
    const list: SearchItem[] = [];
    for (const b of CAMPUS_DATA.buildings) {
      const ov = overrides[b.mesh_name];
      const name = ov?.display_name || b.display_name;
      if (!name) continue;
      const cat = ov?.category ?? b.category;
      list.push({
        key: b.mesh_name,
        kind: "building",
        displayName: name,
        meshName: b.mesh_name,
        category: cat,
        categoryLabel: CATEGORY_META[cat].label,
        nicknames: b.aliases ?? [],
        pickId: b.pick_id,
        poiId: null,
      });
    }
    for (const p of CAMPUS_DATA.poi_markers) {
      list.push({
        key: p.id,
        kind: "poi",
        displayName: p.display_name,
        meshName: p.id,
        category: p.category,
        categoryLabel: CATEGORY_META[p.category].label,
        nicknames: p.aliases ?? [],
        pickId: null,
        poiId: p.id,
      });
    }
    return list.sort((a, b) => a.displayName.localeCompare(b.displayName));
  }, [overrides]);

  // Mount WebGPU renderer first; seamlessly fall back to Three.js WebGL2 (GLB + Draco) if
  // insecure context, navigator.gpu missing, requestAdapter() returns null, or WebGPU init fails.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    let activeHandle: CampusRendererHandle | null = null;

    const handleShareLink = (handle: CampusRendererHandle) => {
      const loc = new URLSearchParams(window.location.search).get("loc");
      if (!loc) return;
      const b = CAMPUS_DATA.buildings.find((x) => x.mesh_name === loc);
      if (b) {
        handle.selectBuilding(b.pick_id, true);
        setSelected(toBuildingEntity(b, overridesRef.current));
      } else {
        const p = CAMPUS_DATA.poi_markers.find((x) => x.id === loc);
        if (p) {
          const [wx, wz] = metersToWorldXZ(p.pos_xz[0], p.pos_xz[1]);
          handle.flyToLandmark(p.id, wx, wz, 26);
          setSelected(toPoiEntity(p));
        }
      }
    };

    const makeCallbacks = (
      getHandle: () => CampusRendererHandle | null,
      onFatal: (msg: string) => void
    ) => ({
      onReady: () => {
        if (cancelled) return;
        setReady(true);
        const h = getHandle();
        if (!h) return;
        if (new URLSearchParams(window.location.search).has("loc")) handleShareLink(h);
        else if (!prefersStill()) stopCameraRef.current = openingSweep(h);
      },
      onSelectBuilding: (pickId: number) => {
        // While directions are open, tapping a building picks where to start.
        if (tripRef.current) {
          const place = placeById(buildingByPickId.get(pickId)?.mesh_name ?? "");
          if (place && place.id !== tripRef.current.to.id) setTrip({ ...tripRef.current, from: place });
          return;
        }
        if (pickId === 0) {
          setSelected(null);
          return;
        }
        const b = buildingByPickId.get(pickId);
        if (!b) return;
        setSelected(toBuildingEntity(b, overridesRef.current));
        getHandle()?.selectBuilding(pickId, true);
      },
      onHoverBuilding: (payload: HoverPayload | null) => {
        if (
          typeof window !== "undefined" &&
          typeof window.matchMedia === "function" &&
          window.matchMedia("(hover: none)").matches
        ) {
          setHoverInfo(null);
          return;
        }
        if (!payload) {
          setHoverInfo(null);
          return;
        }
        const b = buildingByPickId.get(payload.pickId);
        if (!b) {
          setHoverInfo(null);
          return;
        }
        const ov = overridesRef.current[b.mesh_name];
        const name = ov?.display_name || b.display_name;
        if (!name) {
          setHoverInfo(null);
          return;
        }
        setHoverInfo({
          label: name,
          category: ov?.category ?? b.category,
          x: payload.x,
          y: payload.y,
        });
      },
      onProjectPins: (pins: Parameters<PoiMarkersHandle["update"]>[0], gpsPin: Parameters<PoiMarkersHandle["update"]>[1], camDist: number) => {
        poiMarkersRef.current?.update(pins, gpsPin, camDist);
      },
      onProjectLive: (points: Parameters<LiveLayerHandle["update"]>[0]) => {
        liveLayerRef.current?.update(points);
        selectionBadgeRef.current?.update(points);
      },
      onProjectRoute: (points: Parameters<RouteLayerHandle["update"]>[0]) => routeLayerRef.current?.update(points),
      onFatalError: onFatal,
    });

    if (renderMode === "webgl2") {
      import("./webgl/three_fallback")
        .then(({ createThreeFallbackRenderer }) => {
          if (cancelled) return;
          const handle = createThreeFallbackRenderer(
            canvas,
            overridesRef.current,
            makeCallbacks(
              () => activeHandle,
              (msg) => {
                if (!cancelled) setFatalError(`WEBGL2_FAILED: ${msg}`);
              }
            )
          );
          activeHandle = handle;
          rendererRef.current = handle;
        })
        .catch((err: unknown) => {
          if (!cancelled) {
            setFatalError(`WEBGL2_IMPORT_FAILED: ${err instanceof Error ? err.message : String(err)}`);
          }
        });
    } else {
      const handle = createCampusRenderer(
        canvas,
        overridesRef.current,
        makeCallbacks(
          () => activeHandle,
          (msg) => {
            if (cancelled) return;
            console.warn(`[WebGPU] Falling back to Three.js WebGL2 (${msg})`);
            setFallbackReason(msg);
            setReady(false);
            setRenderMode("webgl2");
          }
        )
      );
      activeHandle = handle;
      rendererRef.current = handle;
    }

    return () => {
      cancelled = true;
      activeHandle?.dispose();
      rendererRef.current = null;
    };
  }, [renderMode, buildingByPickId, toBuildingEntity, toPoiEntity]);

  // Automatic Day / Evening / Night cycle synced with local clock every 60s when set to Auto
  useEffect(() => {
    const syncClock = () => {
      if (moodMode === "auto") {
        const next = resolveAutoMood();
        setMood(next);
        rendererRef.current?.setMood(next);
      } else {
        setMood(moodMode);
        rendererRef.current?.setMood(moodMode);
      }
    };
    syncClock();
    if (!ready) return;
    if (moodMode !== "auto") return;
    const timer = window.setInterval(syncClock, 60_000);
    return () => window.clearInterval(timer);
  }, [moodMode, ready, renderMode]);

  // Initialize hybrid Online (Supabase Realtime) + Offline P2P Mesh (Nearby Connections) + Demo fallback
  useEffect(() => {
    const rt = createRealtimeMesh({
      onUsersChange: (users) => setLiveUsers(users),
      onSosChange: (alerts) => setSosAlerts(alerts),
      onMeshStatusChange: (status, peers) => {
        setMeshStatus(status);
        setPeerCount(peers);
      },
      onSosReachChange: (reach) => setSosReach(reach),
    });
    realtimeRef.current = rt;
    setSelfId(rt.selfId);
    setMeshStatus(rt.status);
    return () => {
      const wid = watchIdRef.current;
      watchIdRef.current = null;
      if (wid !== null) {
        if (typeof wid === "string") void Geolocation.clearWatch({ id: wid });
        else if (navigator.geolocation) navigator.geolocation.clearWatch(wid);
      }
      rt.dispose();
      realtimeRef.current = null;
    };
  }, []);

  // Native Android hardware Back Button handling via @capacitor/app
  const uiStateRef = useRef({ showSosModal, showLiveModal, devMode, hasSelected: Boolean(selected) });
  uiStateRef.current = { showSosModal, showLiveModal, devMode, hasSelected: Boolean(selected) };

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let handle: { remove(): Promise<void> } | null = null;
    void CapApp.addListener("backButton", () => {
      const st = uiStateRef.current;
      if (st.showSosModal) {
        setShowSosModal(false);
      } else if (st.showLiveModal) {
        setShowLiveModal(false);
      } else if (st.devMode) {
        setDevMode(false);
      } else if (st.hasSelected) {
        setSelected(null);
        rendererRef.current?.selectBuilding(0, false);
      } else {
        void CapApp.exitApp();
      }
    }).then((h) => {
      handle = h;
    });
    return () => {
      void handle?.remove();
    };
  }, []);

  // Filter nearby SOS alerts (<= 500m from current GPS; campus-wide with badge if no local GPS active)
  const visibleSosItems = useMemo<VisibleSosItem[]>(() => {
    return sosAlerts
      .map((alert) => {
        const isSelf = alert.senderId === selfId;
        const distanceM = localGps && hasLocation(alert)
          ? haversineMeters(localGps.lat, localGps.lon, alert.lat, alert.lon)
          : null;
        return { alert, distanceM, isSelf };
      })
      .filter((item) => item.isSelf || item.distanceM === null || item.distanceM <= SOS_NEARBY_RADIUS_M)
      .sort((a, b) => Number(b.isSelf) - Number(a.isSelf) || (a.distanceM ?? 0) - (b.distanceM ?? 0));
  }, [sosAlerts, selfId, localGps]);

  const locatedSosAlerts = useMemo(
    () => visibleSosItems.map((x) => x.alert).filter(hasLocation),
    [visibleSosItems]
  );
  const selfActiveSos = useMemo(
    () => sosAlerts.find((a) => a.senderId === selfId) ?? null,
    [sosAlerts, selfId]
  );

  // Push live user avatars + active SOS beacons into whichever 3D renderer is active (WebGPU or WebGL2)
  useEffect(() => {
    const markers = [
      ...liveUsers.map((u) => ({ id: `u_${u.id}`, lat: u.lat, lon: u.lon, isSos: false })),
      ...locatedSosAlerts.map((a) => ({ id: `s_${a.id}`, lat: a.lat, lon: a.lon, isSos: true })),
    ];
    rendererRef.current?.setLiveMarkers(markers);
  }, [liveUsers, locatedSosAlerts, ready, renderMode]);

  const recordFix = useCallback((lat: number, lon: number): GpsFix => {
    const fix = { lat, lon, at: Date.now() };
    setLocalGps(fix);
    rendererRef.current?.setGpsLocation({ lat, lon });
    return fix;
  }, []);

  const handleStopLiveShare = useCallback(() => {
    const wid = watchIdRef.current;
    watchIdRef.current = null;
    if (wid !== null) {
      if (typeof wid === "string") void Geolocation.clearWatch({ id: wid });
      else if (navigator.geolocation) navigator.geolocation.clearWatch(wid);
    }
    setIsSharingLive(false);
    void realtimeRef.current?.stopSharing();
    showToast("Live location sharing stopped.");
  }, [showToast]);

  const handleStartLiveShare = useCallback(
    async (name: string) => {
      setShowLiveModal(false);
      setMyDisplayName(name);
      const color = pickUserColor(realtimeRef.current?.selfId || name);

      const prevWid = watchIdRef.current;
      if (prevWid !== null) {
        if (typeof prevWid === "string") void Geolocation.clearWatch({ id: prevWid });
        else if (navigator.geolocation) navigator.geolocation.clearWatch(prevWid);
      }

      let started = false;
      const onFix = (latitude: number, longitude: number, accuracy?: number) => {
        recordFix(latitude, longitude);
        if (!started) {
          started = true;
          void realtimeRef.current?.startSharing({ name, lat: latitude, lon: longitude, accuracy, color });
          if (isWithinCampusBounds(latitude, longitude)) {
            const [wx, wz] = gpsToWorldXZ(latitude, longitude);
            rendererRef.current?.flyToWorldXZ(wx, wz, 30);
            showToast(`Live location active as "${name}"`);
          } else {
            showToast("Live GPS active (outside NITA campus bounds).");
          }
        } else {
          void realtimeRef.current?.updateLocation({ name, lat: latitude, lon: longitude, accuracy, color });
        }
      };

      if (Capacitor.isNativePlatform()) {
        try {
          const perm = await Geolocation.requestPermissions();
          if (perm.location !== "granted" && perm.coarseLocation !== "granted") {
            showToast("Location permission denied — enable GPS in Android Settings.");
            return;
          }
          setIsSharingLive(true);
          const wid = await Geolocation.watchPosition(
            { enableHighAccuracy: true, maximumAge: 5000, timeout: 12000 },
            (pos, err) => {
              if (err) {
                showToast(`Live GPS error: ${err.message}`);
                handleStopLiveShare();
                return;
              }
              if (pos) onFix(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy);
            }
          );
          watchIdRef.current = wid;
        } catch (err) {
          showToast(`GPS error: ${err instanceof Error ? err.message : String(err)}`);
          handleStopLiveShare();
        }
        return;
      }

      if (!navigator.geolocation) {
        showToast("Geolocation is unavailable in this browser.");
        return;
      }
      setIsSharingLive(true);
      watchIdRef.current = navigator.geolocation.watchPosition(
        (pos) => onFix(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy),
        (err) => {
          showToast(`Live GPS error: ${err.message}`);
          handleStopLiveShare();
        },
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 12000 }
      );
    },
    [handleStopLiveShare, recordFix, showToast]
  );

  // Looks up a real position. Resolves null on denial, failure or an unanswered permission prompt.
  const requestSosFix = useCallback((): Promise<GpsFix | null> => {
    const options = { enableHighAccuracy: true, timeout: SOS_LOCATE_TIMEOUT_MS };
    const lookup = async (): Promise<GpsFix | null> => {
      try {
        if (Capacitor.isNativePlatform()) {
          await Geolocation.requestPermissions();
          const pos = await Geolocation.getCurrentPosition(options);
          return recordFix(pos.coords.latitude, pos.coords.longitude);
        }
        if (!navigator.geolocation) return null;
        const pos = await new Promise<GeolocationPosition>((resolve, reject) =>
          navigator.geolocation.getCurrentPosition(resolve, reject, options)
        );
        return recordFix(pos.coords.latitude, pos.coords.longitude);
      } catch {
        return null;
      }
    };
    const giveUp = new Promise<null>((resolve) => window.setTimeout(() => resolve(null), SOS_LOCATE_TIMEOUT_MS));
    return Promise.race([lookup(), giveUp]);
  }, [recordFix]);

  const handleOpenSos = useCallback(() => {
    setShowSosModal(true);
    setLocatingSos(true);
    const pending = requestSosFix();
    sosFixRef.current = pending;
    void pending.then(() => {
      if (sosFixRef.current === pending) setLocatingSos(false);
    });
  }, [requestSosFix]);

  const handleSendSos = useCallback(
    async (tag: SosTag, note: string) => {
      let coords = freshFix(localGps);
      if (!coords) {
        if (locatingSos) showToast("Getting your location, then sending SOS…");
        coords = (await sosFixRef.current) ?? null;
      }

      const sending = realtimeRef.current?.sendSos({
        senderName: myDisplayName || "NITA Student",
        lat: coords?.lat ?? null,
        lon: coords?.lon ?? null,
        tag,
        note: note || undefined,
      });
      if (coords && isWithinCampusBounds(coords.lat, coords.lon)) {
        const [wx, wz] = gpsToWorldXZ(coords.lat, coords.lon);
        rendererRef.current?.flyToWorldXZ(wx, wz, 24);
      }
      await sending;
    },
    [localGps, locatingSos, myDisplayName, showToast]
  );

  const handleCancelSos = useCallback(
    (alertId?: string) => {
      void realtimeRef.current?.cancelSos(alertId);
      showToast("SOS alert cleared — glad you're safe.");
    },
    [showToast]
  );

  // Shift + D toggles Dev Naming & Tuning Mode
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) return;
      if (e.shiftKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        setDevMode((prev) => {
          const next = !prev;
          showToast(next ? "Dev Mode ON — click any building to rename" : "Dev Mode OFF");
          return next;
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showToast]);

  const here = freshFix(localGps);
  const me = here && isWithinCampusBounds(here.lat, here.lon) ? gpsToMeters(here.lat, here.lon) : null;
  const route = useMemo(() => (trip ? findWalkRoute(trip.from, trip.to) : null), [trip]);

  const stopWalk = useCallback(() => {
    stopCameraRef.current();
    routeLayerRef.current?.setWalker(null);
    setWalking(false);
  }, []);

  // Show the route on the map and bring all of it into view.
  useEffect(() => {
    const map = rendererRef.current;
    if (!map || !ready) return;
    map.setRoute(route?.points ?? null);
    if (route) {
      stopWalk();
      frameRoute(map, route);
    }
  }, [route, ready, renderMode, stopWalk]);

  // Touching the map always wins over an automatic camera move.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.addEventListener("pointerdown", stopWalk);
    canvas.addEventListener("wheel", stopWalk, { passive: true });
    return () => {
      canvas.removeEventListener("pointerdown", stopWalk);
      canvas.removeEventListener("wheel", stopWalk);
    };
  }, [renderMode, stopWalk]);

  const selectPlace = (place: CampusPlace) => {
    stopWalk();
    if (tripRef.current) {
      if (place.id !== tripRef.current.to.id) setTrip({ ...tripRef.current, from: place });
      return;
    }
    if (place.kind === "poi") {
      const poi = CAMPUS_DATA.poi_markers.find((p) => p.id === place.id);
      if (poi) handleSelectPoi(poi);
      return;
    }
    const b = CAMPUS_DATA.buildings.find((x) => x.mesh_name === place.id);
    if (b) {
      setSelected(toBuildingEntity(b, overrides));
      rendererRef.current?.selectBuilding(b.pick_id, true);
    }
  };

  const openDirections = () => {
    if (!selected) return;
    const known = placeById(selected.id);
    const { origin_lat, origin_lon, meters_per_deg_lat, meters_per_deg_lon } = CAMPUS_DATA.projection;
    const to: Place = known ?? {
      id: selected.id,
      name: selected.displayName,
      xz: [(selected.lon - origin_lon) * meters_per_deg_lon, -(selected.lat - origin_lat) * meters_per_deg_lat],
    };
    const gate = placeById(to.id === "poi_gate_1" ? "poi_gate_2" : "poi_gate_1")!;
    setTrip({ from: me ? { id: "me", name: "My location", xz: me } : gate, to });
  };

  const startFromMe = async () => {
    setLocating(true);
    const fix = await requestSosFix();
    setLocating(false);
    if (!fix) showToast("Your location is not available. Pick a starting point instead.");
    else if (!isWithinCampusBounds(fix.lat, fix.lon)) showToast("You are not on campus yet. Pick a gate to start from.");
    else setTrip((t) => t && { ...t, from: { id: "me", name: "My location", xz: gpsToMeters(fix.lat, fix.lon) } });
  };

  const closeDirections = () => {
    stopWalk();
    setTrip(null);
  };

  const toggleWalk = () => {
    const map = rendererRef.current;
    if (walking || !map || !route) {
      stopWalk();
      return;
    }
    stopCameraRef.current();
    setWalking(true);
    stopCameraRef.current = previewWalk(map, route, (t) => routeLayerRef.current?.setWalker(t), () => {
      stopWalk();
      showToast(`You've reached ${trip?.to.name}`);
      frameRoute(map, route);
    });
  };

  const handleSelectSearch = (item: SearchItem) => {
    stopWalk();
    if (tripRef.current) {
      const place = placeById(item.key);
      if (place) selectPlace(place);
      return;
    }
    if (item.kind === "building" && item.pickId !== null) {
      const b = buildingByPickId.get(item.pickId);
      if (b) {
        setSelected(toBuildingEntity(b, overrides));
        rendererRef.current?.selectBuilding(b.pick_id, true);
      }
    } else if (item.poiId) {
      const p = CAMPUS_DATA.poi_markers.find((x) => x.id === item.poiId);
      if (p) {
        handleSelectPoi(p);
      }
    }
  };

  const handleSelectPoi = (poi: PoiMarkerData) => {
    stopWalk();
    if (tripRef.current) {
      if (poi.id !== tripRef.current.to.id) setTrip({ ...tripRef.current, from: placeById(poi.id)! });
      return;
    }
    const [wx, wz] = metersToWorldXZ(poi.pos_xz[0], poi.pos_xz[1]);
    rendererRef.current?.selectBuilding(0, false);
    rendererRef.current?.flyToLandmark(poi.id, wx, wz, 26);
    setSelected(toPoiEntity(poi));
  };

  const handleCategoryChange = (filter: FilterPillId) => {
    setActiveFilter(filter);
    rendererRef.current?.setCategoryFilter(filter);
  };

  const handleSetMood = (nextMood: MoodId) => {
    setMoodMode(nextMood);
    setMood(nextMood);
    rendererRef.current?.setMood(nextMood);
  };

  const handleSelectMoodMode = (nextMode: MoodMode) => {
    setMoodMode(nextMode);
    const resolved = nextMode === "auto" ? resolveAutoMood() : nextMode;
    setMood(resolved);
    rendererRef.current?.setMood(resolved);
    const label =
      nextMode === "auto"
        ? `Lighting: Auto (${MOOD_LABELS[resolved]})`
        : `Lighting: ${MOOD_LABELS[nextMode]}`;
    showToast(label);
  };

  const handleLocateMe = async () => {
    setLocating(true);
    const applyFix = (latitude: number, longitude: number) => {
      setLocating(false);
      if (!isWithinCampusBounds(latitude, longitude)) {
        showToast(`GPS found (${latitude.toFixed(4)}, ${longitude.toFixed(4)}) — outside NIT Agartala campus bounds.`);
        return;
      }
      recordFix(latitude, longitude);
      const { origin_lat, origin_lon, meters_per_deg_lat, meters_per_deg_lon } = CAMPUS_DATA.projection;
      const [wx, wz] = metersToWorldXZ(
        (longitude - origin_lon) * meters_per_deg_lon,
        -(latitude - origin_lat) * meters_per_deg_lat
      );
      rendererRef.current?.flyToWorldXZ(wx, wz, 30);
      showToast("Centered on your live campus location.");
    };

    if (Capacitor.isNativePlatform()) {
      try {
        const perm = await Geolocation.requestPermissions();
        if (perm.location !== "granted" && perm.coarseLocation !== "granted") {
          setLocating(false);
          showToast("Location permission denied.");
          return;
        }
        const pos = await Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: 10000 });
        applyFix(pos.coords.latitude, pos.coords.longitude);
      } catch (err) {
        setLocating(false);
        showToast(`Location error: ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }

    if (!navigator.geolocation) {
      setLocating(false);
      showToast("Geolocation is unavailable in this browser.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => applyFix(pos.coords.latitude, pos.coords.longitude),
      (err) => {
        setLocating(false);
        showToast(`Location error: ${err.message}`);
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const handleSaveOverride = (meshName: string, osmId: string, displayName: string, category: CategoryId) => {
    const next: OverrideMap = {
      ...overrides,
      [meshName]: {
        mesh_name: meshName,
        osm_id: osmId,
        display_name: displayName,
        category,
        updated_at: new Date().toISOString(),
      },
    };
    setOverrides(next);
    saveOverrides(next);
    const b = CAMPUS_DATA.buildings.find((x) => x.mesh_name === meshName);
    if (b) {
      rendererRef.current?.applyBuildingOverride(b.pick_id, category, Boolean(displayName));
      setSelected(toBuildingEntity(b, next));
    }
    showToast(`Saved "${displayName || meshName}" (${CATEGORY_META[category].shortLabel})`);
  };

  const handleClearOverrides = () => {
    setOverrides({});
    saveOverrides({});
    for (const b of CAMPUS_DATA.buildings) {
      if (overrides[b.mesh_name]) {
        rendererRef.current?.applyBuildingOverride(b.pick_id, b.category, b.is_named);
      }
    }
    showToast("Cleared local naming overrides.");
  };

  const isNight = isDarkHudMood(mood);
  const glassClass =
    mood === "night"
      ? "glass-dark"
      : mood === "golden"
      ? "glass-evening"
      : mood === "morning"
      ? "glass-morning"
      : "glass-light";

  if (fatalError) {
    return <WebGpuFallback reason={fatalError} />;
  }

  return (
    <div className="relative h-full w-full overflow-hidden overscroll-none">
      <canvas
        key={renderMode}
        ref={canvasRef}
        role="img"
        style={{ touchAction: "none", overscrollBehavior: "none" }}
        aria-label={`Interactive 3D ${renderMode === "webgpu" ? "WebGPU" : "WebGL2"} campus map of NIT Agartala. One-finger drag to pan, two-finger pinch to zoom and twist to rotate, tap a building for details.`}
        className="block h-full w-full cursor-grab touch-none overscroll-none active:cursor-grabbing"
      />

      <RouteLayer ref={routeLayerRef} routeKey={trip && route ? `${trip.from.id}>${trip.to.id}` : null} isNight={isNight} />

      {/* Primary POI pins (7 always visible) + secondary pins revealed on zoom/filter/search */}
      <PoiMarkers
        ref={poiMarkersRef}
        isNight={isNight}
        selectedId={selected?.id ?? null}
        activeFilter={activeFilter}
        showAllPois={devMode}
        onSelectPoi={handleSelectPoi}
      />

      {/* Opt-in Live Location avatars + high-visibility pulsing red SOS beacons */}
      <LiveLayer
        ref={liveLayerRef}
        users={liveUsers}
        alerts={locatedSosAlerts}
        selfId={selfId}
        onFocusLocation={(lat, lon) => {
          const [wx, wz] = gpsToWorldXZ(lat, lon);
          rendererRef.current?.flyToWorldXZ(wx, wz, 22);
        }}
      />

      {/* Nearby SOS receiver alert banner */}
      <SosAlertBanner
        items={visibleSosItems}
        selfReach={sosReach}
        meshStatus={meshStatus}
        onLocate={(alert) => {
          if (!hasLocation(alert)) return;
          const [wx, wz] = gpsToWorldXZ(alert.lat, alert.lon);
          rendererRef.current?.flyToWorldXZ(wx, wz, 22);
        }}
        onCancelSelf={(id) => handleCancelSos(id)}
      />

      {/* Compact hover tooltip on named buildings (desktop mouse only) */}
      {hoverInfo && !devMode && (
        <HoverTooltip
          label={hoverInfo.label}
          category={hoverInfo.category}
          x={hoverInfo.x}
          y={hoverInfo.y}
          isNight={isNight}
          glassClass={glassClass}
        />
      )}

      {/* Floating 3D Selection Pin/Badge anchored above the selected building */}
      <SelectionBadge ref={selectionBadgeRef} entity={trip ? null : selected} isDark={isNight} />

      {/* Top Overlay: Brand + Fuzzy Search + Category Filter Pills */}
      <header
        onPointerDown={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
        style={{
          paddingTop: "calc(env(safe-area-inset-top, 0px) + 12px)",
          paddingLeft: "calc(env(safe-area-inset-left, 0px) + 12px)",
          paddingRight: "calc(env(safe-area-inset-right, 0px) + 12px)",
        }}
        className="pointer-events-none fixed inset-x-0 top-0 z-20 flex flex-col gap-2 pb-2 md:flex-row md:items-start md:justify-between md:p-5"
      >
        <div
          data-hud
          className={`pointer-events-auto mr-[60px] flex flex-col gap-1 rounded-2xl p-1.5 md:mr-0 md:w-[660px] md:max-w-[calc(100vw-88px)] ${glassClass} ${
            isNight ? "text-[#f8fafc]" : "text-stone-900"
          }`}
        >
          <div className="relative z-10 flex items-center gap-1.5">
            <div className="flex shrink-0 items-center gap-2 px-2 sm:pr-3">
              <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-[#c96a42] text-[11px] font-bold text-white">
                N
              </span>
              <span className="font-display hidden text-[15px] font-medium sm:inline">
                NIT Agartala
              </span>
            </div>
            <SearchBar key={searchKey} items={searchItems} isNight={isNight} glassClass={glassClass} onSelect={handleSelectSearch} />
          </div>
          <FilterPills active={activeFilter} isNight={isNight} onChange={handleCategoryChange} />
        </div>
      </header>

      {/* Right-hand floating controls bar */}
      <div
        style={{
          top: "calc(env(safe-area-inset-top, 0px) + 12px)",
          right: "calc(env(safe-area-inset-right, 0px) + 12px)",
        }}
        className="pointer-events-none fixed z-20 md:right-5 md:top-5"
      >
        <ControlsBar
          moodMode={moodMode}
          resolvedMood={mood}
          glassClass={glassClass}
          locating={locating}
          isSharingLive={isSharingLive}
          devMode={devMode}
          onSelectMoodMode={handleSelectMoodMode}
          canShareLive={meshStatus === "online" || meshStatus === "p2p_mesh"}
          onEmergency={handleOpenSos}
          onResetView={() => {
            closeDirections();
            setSelected(null);
            handleCategoryChange("all");
            setSearchKey((k) => k + 1);
            rendererRef.current?.selectBuilding(0, false);
            rendererRef.current?.resetView();
          }}
          onLocateMe={handleLocateMe}
          onToggleLiveShare={() => {
            if (isSharingLive) handleStopLiveShare();
            else setShowLiveModal(true);
          }}
          onToggleDev={() => setDevMode(false)}
        />
      </div>

      {/* Responsive Info Panel (draggable bottom sheet on mobile / side card on desktop) */}
      {selected && !trip && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
        >
          <InfoPanel
            entity={selected}
            isNight={isNight}
            glassClass={glassClass}
            devMode={devMode}
            me={me}
            onDirections={openDirections}
            onSelectPlace={selectPlace}
            onClose={() => {
              setSelected(null);
              rendererRef.current?.selectBuilding(0, false);
            }}
          />
        </div>
      )}

      {trip && (
        <DirectionsPanel
          from={trip.from}
          to={trip.to}
          route={route}
          isNight={isNight}
          glassClass={glassClass}
          locating={locating}
          walking={walking}
          onUseMyLocation={() => void startFromMe()}
          onSetFrom={(from) => setTrip({ ...trip, from: from.id === trip.to.id ? trip.from : from })}
          onSwap={() => setTrip({ from: trip.to, to: trip.from })}
          onToggleWalk={toggleWalk}
          onClose={closeDirections}
        />
      )}

      {activeFilter !== "all" && !selected && !trip && (
        <PlaceCarousel filter={activeFilter} isNight={isNight} glassClass={glassClass} me={me} onSelect={selectPlace} />
      )}

      {/* Shift + D Developer Naming & Visual Tuning Panel */}
      {devMode && (
        <DevDrawer
          isNight={isNight}
          glassClass={glassClass}
          mood={mood}
          tiltShift={tiltShift}
          idleOrbit={idleOrbit}
          heightScale={heightScale}
          liftCategory={liftCategory}
          liftValue={lifts[liftCategory]}
          selected={selected}
          overrides={overrides}
          onClose={() => setDevMode(false)}
          onSetMood={handleSetMood}
          onSetTiltShift={(v) => {
            setTiltShift(v);
            rendererRef.current?.setTiltShift(v);
          }}
          onSetIdleOrbit={(v) => {
            setIdleOrbit(v);
            rendererRef.current?.setIdleOrbit(v);
          }}
          onSetHeightScale={(v) => {
            setHeightScale(v);
            rendererRef.current?.setHeightScale(v);
          }}
          onSetLiftCategory={setLiftCategory}
          onSetLiftValue={(v) => {
            setLifts((prev) => ({ ...prev, [liftCategory]: v }));
            rendererRef.current?.setNeighborhoodLift(liftCategory, v);
          }}
          onSaveOverride={handleSaveOverride}
          onClearOverrides={handleClearOverrides}
          onExportOverrides={() => exportOverridesJson(overrides)}
        />
      )}

      {selfActiveSos && <SosButton onCancel={() => handleCancelSos(selfActiveSos.id)} />}

      {/* Quiet bottom-left corner: connection state when it matters, and the Android app */}
      {!selected && !trip && activeFilter === "all" && (
        <div
          style={{
            bottom: "calc(env(safe-area-inset-bottom, 0px) + 12px)",
            left: "calc(env(safe-area-inset-left, 0px) + 12px)",
          }}
          className={`fixed z-20 flex items-center gap-3 text-xs font-medium ${isNight ? "text-slate-200" : "text-stone-600"}`}
        >
          {!isNativeApp && (
            <button type="button" onClick={() => setShowDownloadModal(true)} className="min-h-[36px] underline decoration-current/30 underline-offset-4 transition hover:decoration-current">
              Android app
            </button>
          )}
          {meshStatus === "p2p_mesh" && <span>Offline{peerCount > 0 ? `, ${peerCount} nearby` : ""}</span>}
          {isSharingLive && <span className="font-semibold text-emerald-600">Sharing live</span>}
        </div>
      )}

      {!isNativeApp && showDownloadModal && (
        <AndroidDownloadModal
          isNight={isNight}
          glassClass={glassClass}
          apkSizeLabel="18.2 MB"
          onClose={() => setShowDownloadModal(false)}
        />
      )}

      {showLiveModal && (
        <LiveShareModal
          isNight={isNight}
          glassClass={glassClass}
          meshStatus={meshStatus}
          defaultName={myDisplayName}
          onConfirm={(n) => {
            void handleStartLiveShare(n);
          }}
          onClose={() => setShowLiveModal(false)}
        />
      )}

      {showSosModal && (
        <SosModal
          isNight={isNight}
          glassClass={glassClass}
          meshStatus={meshStatus}
          hasActiveSelfSos={Boolean(selfActiveSos)}
          selfReach={sosReach}
          currentCoords={freshFix(localGps)}
          locating={locatingSos}
          onSendSos={(t, n) => {
            void handleSendSos(t, n);
          }}
          onCancelSos={() => handleCancelSos(selfActiveSos?.id)}
          onClose={() => setShowSosModal(false)}
        />
      )}

      {/* Subtle renderer badge when automatically running on Three.js WebGL2 fallback */}
      {devMode && renderMode === "webgl2" && ready && (
        <div
          title={fallbackReason || "Running on Three.js WebGL2 fallback"}
          style={{
            bottom: "calc(env(safe-area-inset-bottom, 0px) + 12px)",
            right: "calc(env(safe-area-inset-right, 0px) + 12px)",
          }}
          className={`pointer-events-auto fixed z-20 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-semibold opacity-90 transition hover:opacity-100 md:bottom-5 md:right-5 ${glassClass} ${
            isNight ? "text-sky-200" : "text-stone-800"
          }`}
        >
          <span className="h-1.5 w-1.5 rounded-full bg-sky-500" />
          WebGL Mode
        </div>
      )}

      {/* Minimal loading pill before first frame */}
      {!ready && (
        <div
          className={`pointer-events-none fixed left-1/2 top-1/2 z-30 -translate-x-1/2 -translate-y-1/2 rounded-full px-4 py-2 text-xs font-semibold ${glassClass} ${
            isNight ? "text-[#f8fafc]" : "text-stone-900"
          }`}
        >
          Opening the campus…
        </div>
      )}

      {/* Toast notifications */}
      {toast && (
        <div
          style={{ top: "calc(env(safe-area-inset-top, 0px) + 124px)" }}
          className={`pointer-events-none fixed left-1/2 z-40 -translate-x-1/2 rounded-full px-4 py-1.5 text-xs font-semibold shadow-lg md:top-20 ${glassClass} ${
            isNight ? "text-cyan-200" : "text-stone-900"
          }`}
        >
          {toast}
        </div>
      )}
    </div>
  );
}
