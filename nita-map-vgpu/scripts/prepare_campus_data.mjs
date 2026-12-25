import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const repoRoot = path.resolve(root, "..");

const featuresPath = path.join(repoRoot, "data", "campus_features.json");
const overridesPath = path.join(root, "src", "data", "campus_overrides.json");
const visualPath = path.join(root, "src", "data", "landmark_visual_overrides.json");
const outPath = path.join(root, "src", "data", "campus_data.json");
const locationsOutPath = path.join(repoRoot, "output", "locations_3d.json");

const features = JSON.parse(fs.readFileSync(featuresPath, "utf-8"));
const overrides = JSON.parse(fs.readFileSync(overridesPath, "utf-8"));
const visualSpec = JSON.parse(fs.readFileSync(visualPath, "utf-8"));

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
  academics: 4.0,
  hostels: 4.0,
  sports: 2.8,
  food_canteen: 1.5,
  shops: 1.3,
  admin: 3.5,
  medical: 2.0,
  residential: 2.0,
  other: 2.0,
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
      levels = a < 80 ? 1.1 : a < 250 ? 1.8 : a < 650 ? 2.6 : a < 1200 ? 3.2 : 4.0;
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

const campusBoundaries = (features.campus_boundaries || []).map((cb) => ({
  osm_id: cb.osm_id,
  name: cb.name,
  outer_xz: cb.outer.map(toLocalMeters),
  inners_xz: (cb.inners || []).map((ring) => ring.map(toLocalMeters)),
}));

const zoneOverlays = (overrides.zone_overlays || []).map((z) => ({
  ...z,
  outer_xz: z.outer.map(toLocalMeters),
}));

const heroStructures = (overrides.hero_structures || []).map((hs) => ({
  ...hs,
  pos_xz: toLocalMeters([hs.lat, hs.lon]),
  corners_xz: Array.isArray(hs.corners) ? hs.corners.map(toLocalMeters) : undefined,
}));

const roads = (features.roads || []).map((r) => ({
  osm_id: r.osm_id,
  name: r.name || "",
  highway: r.highway || "service",
  width_m: r.width_m || null,
  points_xz: (r.points || []).map(toLocalMeters),
}));

const poiMarkers = (overrides.poi_markers || []).map((p) => ({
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
    `${enrichedCount} enriched OSM unnamed, ${(overrides.extra_buildings || []).length} extra GMaps traced/pin buildings), ` +
    `${roads.length} roads, ${zoneOverlays.length} zone overlays, ${heroStructures.length} hero structures, ` +
    `${poiMarkers.length} POIs (${(fs.statSync(outPath).size / 1024).toFixed(1)} KB)`
);
console.log(`Bounds (m):`, payload.bounds_m);
