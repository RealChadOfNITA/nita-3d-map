import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const repoRoot = path.resolve(root, "..");

const featuresPath = path.join(repoRoot, "data", "campus_features.json");
const overridesPath = path.join(root, "src", "data", "campus_overrides.json");
const visualPath = path.join(root, "src", "data", "landmark_visual_overrides.json");
const tracesPath = path.join(root, "src", "data", "satellite_traces.json");
const outPath = path.join(root, "src", "data", "campus_data.json");
const locationsOutPath = path.join(repoRoot, "output", "locations_3d.json");

const features = JSON.parse(fs.readFileSync(featuresPath, "utf-8"));
const overrides = JSON.parse(fs.readFileSync(overridesPath, "utf-8"));
const visualSpec = JSON.parse(fs.readFileSync(visualPath, "utf-8"));
const sat = JSON.parse(fs.readFileSync(tracesPath, "utf-8"));

const originLat = features.meta.projection.origin_lat;
const originLon = features.meta.projection.origin_lon;
const mpdLat = features.meta.projection.meters_per_deg_lat;
const mpdLon = features.meta.projection.meters_per_deg_lon;

const toLocalMeters = ([lat, lon]) => [
  Number(((lon - originLon) * mpdLon).toFixed(3)),
  Number((-(lat - originLat) * mpdLat).toFixed(3)),
];

const slugify = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48) || "building";

const LEVEL_HEIGHT_M = 3.4;
const DEFAULT_LEVELS = {
  academics: 2,
  hostels: 2,
  sports: 1,
  food_canteen: 1,
  shops: 1,
  admin: 2,
  medical: 2,
  residential: 2,
  other: 1,
};

function rectRingLatLon(lat, lon, widthM, depthM, angleDeg) {
  const rad = (angleDeg * Math.PI) / 180;
  const ca = Math.cos(rad);
  const sa = Math.sin(rad);
  const hw = widthM * 0.5;
  const hd = depthM * 0.5;
  const corners = [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ];
  return corners.map(([lx, lz]) => {
    const dx = lx * ca - lz * sa;
    const dz = lx * sa + lz * ca;
    return [lat - dz / mpdLat, lon + dx / mpdLon];
  });
}

function ringAreaM2(ringXZ) {
  let a = 0;
  for (let i = 0; i < ringXZ.length; i++) {
    const p = ringXZ[i];
    const q = ringXZ[(i + 1) % ringXZ.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a * 0.5);
}

function ringCentroid(ringLL) {
  let sLat = 0;
  let sLon = 0;
  for (const p of ringLL) {
    sLat += p[0];
    sLon += p[1];
  }
  return [sLat / ringLL.length, sLon / ringLL.length];
}

const usedSlugs = new Map();
function uniqueMeshName(displayName, osmId) {
  const base = displayName ? `BLDG_${slugify(displayName)}` : `BLDG_unnamed_${osmId}`;
  const count = usedSlugs.get(base) ?? 0;
  usedSlugs.set(base, count + 1);
  return count === 0 ? base : `${base}_${count + 1}`;
}

const bldgOv = overrides.building_overrides || {};
const visMap = visualSpec.landmarks || {};

const buildings = [];
let pickId = 1;
let enrichedCount = 0;

for (const fb of features.buildings) {
  const ov = bldgOv[fb.osm_id] || {};
  const vis = visMap[fb.osm_id] || {};
  const origName = fb.name || null;
  const displayName = ov.display_name ?? origName;
  if (!origName && (ov.display_name || ov.category)) enrichedCount++;

  const category = ov.category ?? fb.category ?? "other";
  let levels = vis.levels ?? fb.levels;
  let heightM = fb.height_m;
  let heightSource = "category_default";

  if (vis.levels != null) {
    levels = Number(vis.levels);
    heightM = Number((levels * LEVEL_HEIGHT_M).toFixed(2));
    heightSource = "photo_audit";
  } else if (heightM != null) {
    heightM = Math.max(3.5, Math.min(36.0, Number(heightM)));
    levels = Number((heightM / LEVEL_HEIGHT_M).toFixed(1));
    heightSource = "osm_height";
  } else if (levels != null) {
    if (levels > 8) {
      levels = 5.0;
      heightSource = `osm_levels_capped(${fb.levels})`;
    } else {
      heightSource = "osm_levels";
    }
    heightM = Math.max(3.5, Number((levels * LEVEL_HEIGHT_M).toFixed(2)));
  } else {
    const a = fb.area_m2 || 100;
    if (category === "other") {
      levels = a < 650 ? 1 : 2;
      heightSource = "area_default";
    } else {
      levels = DEFAULT_LEVELS[category] ?? 2.0;
    }
    heightM = Number((levels * LEVEL_HEIGHT_M).toFixed(2));
  }

  buildings.push({
    pick_id: pickId++,
    mesh_name: uniqueMeshName(displayName, fb.osm_id),
    display_name: displayName,
    osm_id: fb.osm_id,
    category,
    is_named: Boolean(displayName),
    aliases: ov.aliases ?? [],
    lat: fb.centroid[0],
    lon: fb.centroid[1],
    area_m2: fb.area_m2,
    height_m: heightM,
    levels,
    height_source: heightSource,
    wall_hex: vis.wall_hex ?? null,
    trim_hex: vis.trim_hex ?? null,
    facade: vis.facade ?? null,
    material_override: vis.material ?? null,
    roof_type: vis.roof_type ?? "flat",
    source: "osm",
    on_campus: true,
    center_xz: toLocalMeters(fb.centroid),
    outer_xz: fb.outer.map(toLocalMeters),
    inners_xz: (fb.inners || []).map((ring) => ring.map(toLocalMeters)),
  });
}

// Append verified Google Maps satellite-traced polygons & Gate 2 Market footprints
for (const eb of overrides.extra_buildings || []) {
  const vis = visMap[eb.osm_id] || {};
  const outerLL = Array.isArray(eb.outer) && eb.outer.length >= 3
    ? eb.outer
    : rectRingLatLon(eb.lat, eb.lon, eb.width_m, eb.depth_m, eb.angle_deg || 0);
  const innersLL = Array.isArray(eb.inners) ? eb.inners : [];
  const outerXZ = outerLL.map(toLocalMeters);
  const innersXZ = innersLL.map((ring) => ring.map(toLocalMeters));
  const cLL = eb.lat != null && eb.lon != null ? [eb.lat, eb.lon] : ringCentroid(outerLL);
  const area = Math.max(
    1,
    ringAreaM2(outerXZ) - innersXZ.reduce((acc, r) => acc + ringAreaM2(r), 0)
  );
  const levels = vis.levels ?? eb.levels ?? 1.4;
  const heightM = vis.levels != null
    ? Number((vis.levels * LEVEL_HEIGHT_M).toFixed(2))
    : eb.height_m ?? Number((levels * LEVEL_HEIGHT_M).toFixed(2));
  const src = eb.source ?? (Array.isArray(eb.outer) ? "gmaps_satellite_trace" : "gmaps_pin_footprint");
  const onCampus = eb.on_campus ?? src === "gmaps_satellite_trace";

  buildings.push({
    pick_id: pickId++,
    mesh_name: eb.mesh_name || uniqueMeshName(eb.display_name, eb.osm_id),
    display_name: eb.display_name,
    osm_id: eb.osm_id,
    category: eb.category,
    is_named: true,
    aliases: eb.aliases ?? [],
    lat: cLL[0],
    lon: cLL[1],
    area_m2: Number(area.toFixed(1)),
    height_m: heightM,
    levels,
    height_source: src === "gmaps_satellite_trace" ? "gmaps_satellite_trace" : "gmaps_photo_estimate",
    wall_hex: vis.wall_hex ?? eb.wall_hex ?? null,
    trim_hex: vis.trim_hex ?? eb.trim_hex ?? null,
    facade: vis.facade ?? eb.facade ?? "storefront",
    material_override: vis.material ?? null,
    roof_type: vis.roof_type ?? eb.roof_type ?? "flat",
    source: src,
    on_campus: onCampus,
    center_xz: toLocalMeters(cLL),
    outer_xz: outerXZ,
    inners_xz: innersXZ,
  });
}

// Corrections traced from the satellite image described in satellite_traces.json. All values are local
// metres (+x east, +z south). Tall roofs lean north in the image, so outlines traced at roof level are
// moved back to ground level in proportion to building height.
function ringCenter(ring) {
  let a = 0, x = 0, z = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    const k = p[0] * q[1] - q[0] * p[1];
    a += k; x += (p[0] + q[0]) * k; z += (p[1] + q[1]) * k;
  }
  return [x / (3 * a), z / (3 * a)];
}
const round2 = (v) => Number(v.toFixed(2));
const moveRing = (ring, dx, dz) => ring.map(([x, z]) => [round2(x + dx), round2(z + dz)]);

/** One gable covering a simple building, aligned to its longest wall. */
function autoGable(ring, col) {
  let best = 0, ang = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (l > best) { best = l; ang = Math.atan2(q[1] - p[1], q[0] - p[0]); }
  }
  const c = Math.cos(ang), s = Math.sin(ang);
  const us = ring.map(([x, z]) => x * c + z * s), vs = ring.map(([x, z]) => -x * s + z * c);
  const u0 = Math.min(...us), u1 = Math.max(...us), v0 = Math.min(...vs), v1 = Math.max(...vs);
  const u = (u0 + u1) / 2, v = (v0 + v1) / 2;
  return {
    t: "gable", c: [round2(u * c - v * s), round2(u * s + v * c)], l: round2(u1 - u0), w: round2(v1 - v0),
    a: round2((ang * 180) / Math.PI), h: Math.min(2, round2((v1 - v0) * 0.16)), col,
  };
}

const campusRings = (features.campus_boundaries || []).map((cb) => cb.outer.map(toLocalMeters));
function pointInRing([x, z], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[i], [bx, bz] = ring[j];
    if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside;
  }
  return inside;
}

const isOldOutline = (id) => id.startsWith("w361838") || id.startsWith("r53859");
const removedIds = new Set(sat.removed.map((r) => r.osm_id));
for (let i = buildings.length - 1; i >= 0; i--) if (removedIds.has(buildings[i].osm_id)) buildings.splice(i, 1);

const seenTraces = new Set();
function applyTrace(b, t) {
  if (t?.unname) Object.assign(b, { display_name: null, is_named: false, aliases: [], mesh_name: uniqueMeshName(null, b.osm_id) });
  for (const k of ["display_name", "aliases", "category", "wall_hex", "trim_hex", "facade", "roof_type", "height_m", "levels"]) {
    if (t?.[k] != null) b[k] = t[k];
  }
  if (t?.material) b.material_override = t.material === "facade" ? null : t.material;
  if (t?.height_m != null) b.height_source = t.height_from ?? "satellite_estimate";
  const lean = b.height_m * sat.roof_lean_per_metre;
  if (t?.roof_outline_xz) {
    b.outer_xz = moveRing(t.roof_outline_xz, 0, lean);
    b.source = "satellite_trace";
  } else if (isOldOutline(b.osm_id)) {
    const [dx, dz] = sat.old_outline_shift_m;
    b.outer_xz = moveRing(b.outer_xz, dx, dz);
    b.inners_xz = b.inners_xz.map((r) => moveRing(r, dx, dz));
  } else if (b.source === "osm") {
    b.outer_xz = moveRing(b.outer_xz, 0, lean);
    b.inners_xz = b.inners_xz.map((r) => moveRing(r, 0, lean));
  }
  if (t?.roof_outline_xz) b.inners_xz = [];
  if (t?.holes_xz) b.inners_xz = t.holes_xz.map((r) => moveRing(r, 0, lean));
  if (t?.roof_parts) b.roof_parts = t.roof_parts.map((p) => ({ ...p, c: [p.c[0], round2(p.c[1] + lean)] }));
  if (b.roof_type === "gable_auto") {
    b.roof_type = "traced";
    b.roof_parts = [autoGable(b.outer_xz, b.trim_hex)];
  }
  const { origin_lat, origin_lon } = features.meta.projection;
  b.center_xz = ringCenter(b.outer_xz).map(round2);
  b.lat = Number((origin_lat - b.center_xz[1] / mpdLat).toFixed(7));
  b.lon = Number((origin_lon + b.center_xz[0] / mpdLon).toFixed(7));
  b.area_m2 = Number((ringAreaM2(b.outer_xz) - b.inners_xz.reduce((s, r) => s + ringAreaM2(r), 0)).toFixed(1));
  b.levels = Math.max(1, Math.round(b.levels));
  // Decides whether the building stands on the raised campus slab or the ground around it.
  b.on_campus = campusRings.some((ring) => pointInRing(b.center_xz, ring));
}
for (const b of buildings) {
  seenTraces.add(b.osm_id);
  applyTrace(b, sat.buildings[b.osm_id]);
}
for (const [id, t] of Object.entries(sat.buildings)) {
  if (seenTraces.has(id)) continue;
  if (!t.roof_outline_xz) throw new Error(`satellite_traces: ${id} matches no building and has no outline`);
  const b = {
    pick_id: pickId++, mesh_name: uniqueMeshName(t.display_name ?? null, id), display_name: t.display_name ?? null,
    osm_id: id, category: t.category, is_named: Boolean(t.display_name), aliases: [], lat: 0, lon: 0, area_m2: 0,
    height_m: t.height_m, levels: t.levels, height_source: t.height_from, wall_hex: null, trim_hex: null, facade: null,
    material_override: null, roof_type: "flat", source: "satellite_trace", on_campus: true, center_xz: [0, 0], outer_xz: [], inners_xz: [],
  };
  applyTrace(b, t);
  buildings.push(b);
}

const campusBoundaries = (features.campus_boundaries || []).map((cb) => ({
  osm_id: cb.osm_id,
  name: cb.name,
  outer_xz: cb.outer.map(toLocalMeters),
  inners_xz: (cb.inners || []).map((ring) => ring.map(toLocalMeters)),
}));

const replacedZones = new Set(sat.zone_overlays.map((z) => z.id));
const zoneOverlays = (overrides.zone_overlays || []).filter((z) => !replacedZones.has(z.id)).map((z) => ({
  ...z,
  outer_xz: z.outer.map(toLocalMeters),
}));

zoneOverlays.push(...sat.zone_overlays);

const heroStructures = (overrides.hero_structures || []).filter((hs) => !sat.landmarks_drawn_as_roofs.includes(hs.id)).map((hs) => ({
  ...hs,
  pos_xz: sat.moved_landmarks[hs.id] ?? toLocalMeters([hs.lat, hs.lon]),
  corners_xz: Array.isArray(hs.corners) ? hs.corners.map(toLocalMeters) : undefined,
}));

const roads = (features.roads || []).map((r) => ({
  osm_id: r.osm_id,
  name: r.name || "",
  highway: r.highway || "service",
  width_m: r.width_m || null,
  points_xz: (r.points || []).map(toLocalMeters),
}));

const toLatLon = ([x, z]) => ({
  lat: Number((originLat - z / mpdLat).toFixed(7)),
  lon: Number((originLon + x / mpdLon).toFixed(7)),
});
const poiMarkers = (overrides.poi_markers || []).map((p) => (sat.moved_landmarks[p.id] ? { ...p, ...toLatLon(sat.moved_landmarks[p.id]) } : p)).map((p) => ({
  id: p.id,
  osm_id: p.id,
  display_name: p.display_name,
  category: p.category,
  priority: p.priority ?? "secondary",
  aliases: p.aliases ?? [],
  lat: p.lat,
  lon: p.lon,
  pos_xz: toLocalMeters([p.lat, p.lon]),
  note: p.note ?? "",
}));

let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
const expand = ([x, z]) => {
  if (x < minX) minX = x;
  if (x > maxX) maxX = x;
  if (z < minZ) minZ = z;
  if (z > maxZ) maxZ = z;
};
for (const cb of campusBoundaries) cb.outer_xz.forEach(expand);
for (const b of buildings) b.outer_xz.forEach(expand);
for (const z of zoneOverlays) z.outer_xz.forEach(expand);
for (const hs of heroStructures) {
  expand(hs.pos_xz);
  if (hs.corners_xz) hs.corners_xz.forEach(expand);
}
const pad = 75;

const heroFocus = overrides.hero_focus || { lat: 23.8408767, lon: 91.4214196, label: "NIT Agartala Academic Core" };

const payload = {
  campus: "National Institute of Technology Agartala",
  projection: features.meta.projection,
  hero_focus: {
    ...heroFocus,
    pos_xz: toLocalMeters([heroFocus.lat, heroFocus.lon]),
  },
  bounds_m: {
    min_x: Number((minX - pad).toFixed(2)),
    max_x: Number((maxX + pad).toFixed(2)),
    min_z: Number((minZ - pad).toFixed(2)),
    max_z: Number((maxZ + pad).toFixed(2)),
  },
  campus_boundaries: campusBoundaries,
  zone_overlays: zoneOverlays,
  hero_structures: heroStructures,
  buildings,
  roads,
  poi_markers: poiMarkers,
  tree_cover: sat.tree_cover,
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(payload), "utf-8");

const locPayload = {
  campus: payload.campus,
  projection: {
    ...payload.projection,
    blender_to_gltf: "gltf(x, y, z) = blender(x, z, -y)",
  },
  hero_focus: heroFocus,
  stats: {
    buildings_total: buildings.length,
    buildings_named: buildings.filter((b) => b.is_named).length,
    buildings_unnamed: buildings.filter((b) => !b.is_named).length,
    buildings_enriched_from_unnamed: enrichedCount,
    extra_gmaps_buildings: (overrides.extra_buildings || []).length,
    roads_total: roads.length,
    poi_markers_total: poiMarkers.length,
  },
  buildings: buildings.map((b) => ({
    mesh_name: b.mesh_name,
    display_name: b.display_name,
    osm_id: b.osm_id,
    category: b.category,
    is_named: b.is_named,
    aliases: b.aliases,
    lat: b.lat,
    lon: b.lon,
    position_gltf: [b.center_xz[0], Number((b.height_m * 0.5).toFixed(3)), b.center_xz[1]],
    area_m2: b.area_m2,
    height_m: b.height_m,
    levels: b.levels,
    height_source: b.height_source,
    roof_type: b.roof_type,
    source: b.source,
  })),
  poi_markers: poiMarkers.map((p) => ({
    id: p.id,
    display_name: p.display_name,
    category: p.category,
    priority: p.priority,
    aliases: p.aliases,
    lat: p.lat,
    lon: p.lon,
    note: p.note,
  })),
};
fs.writeFileSync(locationsOutPath, JSON.stringify(locPayload, null, 2), "utf-8");

console.log(
  `Prepared ${outPath}: ${buildings.length} buildings (${buildings.filter((b) => b.is_named).length} named, ` +
    `${buildings.filter((b) => !b.is_named).length} unnamed, ` +
    `${enrichedCount} enriched OSM unnamed, ${(overrides.extra_buildings || []).length} extra GMaps traced/pin buildings, ${Object.keys(sat.buildings).length} satellite corrections, ${sat.removed.length} removed), ` +
    `${roads.length} roads, ${zoneOverlays.length} zone overlays, ${heroStructures.length} hero structures, ` +
    `${poiMarkers.length} POIs (${(fs.statSync(outPath).size / 1024).toFixed(1)} KB)`
);
console.log(`Bounds (m):`, payload.bounds_m);
