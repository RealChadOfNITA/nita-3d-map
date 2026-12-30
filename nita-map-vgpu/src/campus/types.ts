import rawData from "../data/campus_data.json";

export type CategoryId =
  | "academics"
  | "hostels"
  | "sports"
  | "food_canteen"
  | "shops"
  | "admin"
  | "medical"
  | "residential"
  | "other";

export type FilterPillId = "all" | "academics" | "hostels" | "food_shops" | "sports" | "admin" | "medical";
export type MoodId = "morning" | "day" | "golden" | "night";
export type MoodMode = "auto" | MoodId;

export function resolveAutoMood(date = new Date()): MoodId {
  const mins = date.getHours() * 60 + date.getMinutes();
  if (mins >= 5 * 60 + 30 && mins < 10 * 60 + 30) return "morning";
  if (mins >= 10 * 60 + 30 && mins < 16 * 60 + 30) return "day";
  if (mins >= 16 * 60 + 30 && mins < 19 * 60) return "golden";
  return "night";
}

export const MOOD_LABELS: Record<MoodId, string> = {
  morning: "Morning",
  day: "Day",
  golden: "Evening",
  night: "Night",
};

export function isDarkHudMood(mood: MoodId): boolean {
  return mood === "night" || mood === "golden";
}

export const CATEGORY_ORDER: readonly CategoryId[] = [
  "academics",
  "hostels",
  "sports",
  "food_canteen",
  "shops",
  "admin",
  "medical",
  "residential",
  "other",
] as const;

export const CATEGORY_INDEX: Record<CategoryId, number> = {
  academics: 0,
  hostels: 1,
  sports: 2,
  food_canteen: 3,
  shops: 4,
  admin: 5,
  medical: 6,
  residential: 7,
  other: 8,
};

export const CATEGORY_ALL_MASK = 0xffffffff >>> 0;

export interface FilterPillMeta {
  readonly id: FilterPillId;
  readonly label: string;
  readonly dotHex: string;
  readonly activeBg: string;
  readonly categories: readonly CategoryId[];
}

export const FILTER_PILLS: readonly FilterPillMeta[] = [
  {
    id: "academics",
    label: "Academics",
    dotHex: "#c05a3e",
    activeBg: "#c05a3e",
    categories: ["academics"],
  },
  {
    id: "hostels",
    label: "Hostels",
    dotHex: "#2e7e99",
    activeBg: "#2e7e99",
    categories: ["hostels"],
  },
  {
    id: "food_shops",
    label: "Food & Shops",
    dotHex: "#d89a38",
    activeBg: "#d88a24",
    categories: ["food_canteen", "shops"],
  },
  {
    id: "sports",
    label: "Sports",
    dotHex: "#e36345",
    activeBg: "#d95035",
    categories: ["sports"],
  },
  {
    id: "admin",
    label: "Admin",
    dotHex: "#8e2e42",
    activeBg: "#8e2e42",
    categories: ["admin"],
  },
  {
    id: "medical",
    label: "Medical",
    dotHex: "#3a9a98",
    activeBg: "#2d8a88",
    categories: ["medical"],
  },
] as const;

export function categoryMaskForFilter(filter: FilterPillId): number {
  if (filter === "all") return CATEGORY_ALL_MASK;
  const pill = FILTER_PILLS.find((p) => p.id === filter);
  if (!pill) return CATEGORY_ALL_MASK;
  let mask = 0;
  for (const cat of pill.categories) {
    mask |= 1 << CATEGORY_INDEX[cat];
  }
  return mask >>> 0;
}

export function filterIncludesCategory(filter: FilterPillId, cat: CategoryId): boolean {
  if (filter === "all") return true;
  const pill = FILTER_PILLS.find((p) => p.id === filter);
  return pill ? pill.categories.includes(cat) : true;
}

export interface CategoryMeta {
  readonly id: CategoryId;
  readonly label: string;
  readonly shortLabel: string;
  readonly wallHex: string;
  readonly trimHex: string;
  readonly badgeBg: string;
  readonly badgeText: string;
  readonly pillActiveBg: string;
}

export const CATEGORY_META: Record<CategoryId, CategoryMeta> = {
  academics: {
    id: "academics",
    label: "Academics",
    shortLabel: "Academics",
    wallHex: "#efe5cf",
    trimHex: "#c05a3e",
    badgeBg: "rgba(192, 90, 62, 0.16)",
    badgeText: "#a94327",
    pillActiveBg: "#c05a3e",
  },
  hostels: {
    id: "hostels",
    label: "Hostels",
    shortLabel: "Hostels",
    wallHex: "#dce4ea",
    trimHex: "#2e7e99",
    badgeBg: "rgba(46, 126, 153, 0.16)",
    badgeText: "#1f6278",
    pillActiveBg: "#2e7e99",
  },
  sports: {
    id: "sports",
    label: "Sports",
    shortLabel: "Sports",
    wallHex: "#f0e8df",
    trimHex: "#c94a38",
    badgeBg: "rgba(201, 74, 56, 0.16)",
    badgeText: "#b33a28",
    pillActiveBg: "#d95035",
  },
  food_canteen: {
    id: "food_canteen",
    label: "Food & Eateries",
    shortLabel: "Food",
    wallHex: "#f3e6cb",
    trimHex: "#d88a24",
    badgeBg: "rgba(216, 138, 36, 0.18)",
    badgeText: "#9c5f0f",
    pillActiveBg: "#d88a24",
  },
  shops: {
    id: "shops",
    label: "Shops & Market",
    shortLabel: "Shops",
    wallHex: "#f2e7d8",
    trimHex: "#2d8ea8",
    badgeBg: "rgba(45, 142, 168, 0.16)",
    badgeText: "#1f6c82",
    pillActiveBg: "#2d8ea8",
  },
  admin: {
    id: "admin",
    label: "Admin & Gates",
    shortLabel: "Admin",
    wallHex: "#e8e3d8",
    trimHex: "#8e2e42",
    badgeBg: "rgba(142, 46, 66, 0.15)",
    badgeText: "#7c2336",
    pillActiveBg: "#8e2e42",
  },
  medical: {
    id: "medical",
    label: "Medical & Pharmacy",
    shortLabel: "Medical",
    wallHex: "#f4faf8",
    trimHex: "#3a9a98",
    badgeBg: "rgba(58, 154, 152, 0.18)",
    badgeText: "#237371",
    pillActiveBg: "#3a9a98",
  },
  residential: {
    id: "residential",
    label: "Residential",
    shortLabel: "Residential",
    wallHex: "#e0d6c2",
    trimHex: "#7b915f",
    badgeBg: "rgba(123, 145, 95, 0.18)",
    badgeText: "#53653e",
    pillActiveBg: "#6f8654",
  },
  other: {
    id: "other",
    label: "TSR & Utilities",
    shortLabel: "Other",
    wallHex: "#dcdcd2",
    trimHex: "#6f7466",
    badgeBg: "rgba(111, 116, 102, 0.16)",
    badgeText: "#4f5448",
    pillActiveBg: "#6f7466",
  },
};

export interface CampusBuildingData {
  readonly pick_id: number;
  readonly mesh_name: string;
  readonly display_name: string | null;
  readonly osm_id: string;
  readonly category: CategoryId;
  readonly is_named: boolean;
  readonly aliases?: readonly string[];
  readonly lat: number;
  readonly lon: number;
  readonly area_m2: number;
  readonly height_m: number;
  readonly levels: number;
  readonly height_source: string;
  readonly wall_hex?: string | null;
  readonly trim_hex?: string | null;
  readonly facade?: "house" | "punched" | "ribbon" | "storefront" | null;
  readonly material_override?: "facade" | "glass" | null;
  readonly roof_type?: string | null;
  readonly source?: string;
  readonly on_campus?: boolean;
  readonly center_xz: readonly [number, number];
  readonly outer_xz: readonly (readonly [number, number])[];
  readonly inners_xz: readonly (readonly (readonly [number, number])[])[];
  readonly roof_parts?: readonly RoofPartData[];
}

/** A roof element traced from satellite imagery. Lengths in metres, `a` in degrees from east towards south. */
export interface RoofPartData {
  readonly t: "hip" | "gable" | "vault" | "rows" | "box" | "dome" | "cone";
  readonly c: readonly [number, number];
  readonly l: number;
  readonly w: number;
  readonly a: number;
  /** Rise above the wall top. */
  readonly h: number;
  readonly col: string;
  /** Vault bays, panel rows, or cone sides. */
  readonly n?: number;
  /** Offset above the wall top. */
  readonly y?: number;
  /** Solar panels on the south-facing slope of a gable. */
  readonly sol?: number;
  readonly ridge?: string;
  /** Surface colour under panel rows. */
  readonly bg?: string;
}

/** Share of each square covered by trees (0-9), row by row from the north-west corner. */
export interface TreeCoverData {
  readonly min_x: number;
  readonly min_z: number;
  readonly cell_m: number;
  readonly rows: readonly string[];
}

export interface CampusRoadData {
  readonly osm_id: string;
  readonly name: string;
  readonly highway: string;
  readonly width_m: number | null;
  readonly points_xz: readonly (readonly [number, number])[];
}

export interface CampusBoundaryData {
  readonly osm_id: string;
  readonly name: string;
  readonly outer_xz: readonly (readonly [number, number])[];
  readonly inners_xz: readonly (readonly (readonly [number, number])[])[];
}

export interface ZoneOverlayData {
  readonly id: string;
  readonly label: string;
  readonly kind: string;
  readonly color_hex: string;
  readonly outer_xz: readonly (readonly [number, number])[];
}

export interface HeroStructureData {
  readonly id: string;
  readonly kind:
    | "gate_1"
    | "gate_2"
    | "gate_3"
    | "admin_portico"
    | "library_dome"
    | "sports_dome"
    | "swimming_pool"
    | "stadium_pitch"
    | "knowledge_park"
    | "rnt_courtyard"
    | "radial_garden"
    | "visvesvaraya_plaza"
    | "tsr_parade_ground"
    | "tsr_water_tower";
  readonly label: string;
  readonly lat: number;
  readonly lon: number;
  readonly angle_deg: number;
  readonly pos_xz: readonly [number, number];
  readonly corners_xz?: readonly (readonly [number, number])[];
}

export interface PoiMarkerData {
  readonly id: string;
  readonly osm_id: string;
  readonly display_name: string;
  readonly category: CategoryId;
  readonly priority?: "primary" | "secondary";
  readonly aliases?: readonly string[];
  readonly lat: number;
  readonly lon: number;
  readonly pos_xz: readonly [number, number];
  readonly note: string;
}

export interface CampusDataset {
  readonly campus: string;
  readonly projection: {
    readonly type: string;
    readonly origin_lat: number;
    readonly origin_lon: number;
    readonly meters_per_deg_lat: number;
    readonly meters_per_deg_lon: number;
  };
  readonly hero_focus: {
    readonly lat: number;
    readonly lon: number;
    readonly label: string;
    readonly pos_xz: readonly [number, number];
  };
  readonly bounds_m: {
    readonly min_x: number;
    readonly max_x: number;
    readonly min_z: number;
    readonly max_z: number;
  };
  readonly campus_boundaries: readonly CampusBoundaryData[];
  readonly zone_overlays: readonly ZoneOverlayData[];
  readonly hero_structures: readonly HeroStructureData[];
  readonly buildings: readonly CampusBuildingData[];
  readonly roads: readonly CampusRoadData[];
  readonly poi_markers: readonly PoiMarkerData[];
  readonly tree_cover: TreeCoverData;
}

export const CAMPUS_DATA = rawData as unknown as CampusDataset;

export const WORLD_SCALE = 0.04;
/** Same for every building so relative heights are true. 1.5x the ground scale keeps the model readable from above. */
export const HEIGHT_SCALE = 0.06;
export const SLAB_TOP_Y = 0.24;
export const SLAB_BOTTOM_Y = -0.75;

export const CENTER_OFFSET_X = (CAMPUS_DATA.bounds_m.min_x + CAMPUS_DATA.bounds_m.max_x) * 0.5;
export const CENTER_OFFSET_Z = (CAMPUS_DATA.bounds_m.min_z + CAMPUS_DATA.bounds_m.max_z) * 0.5;

export function metersToWorldXZ(mx: number, mz: number): [number, number] {
  return [(mx - CENTER_OFFSET_X) * WORLD_SCALE, (mz - CENTER_OFFSET_Z) * WORLD_SCALE];
}

export function gpsToWorldXZ(lat: number, lon: number): [number, number] {
  const { origin_lat, origin_lon, meters_per_deg_lat, meters_per_deg_lon } = CAMPUS_DATA.projection;
  const mx = (lon - origin_lon) * meters_per_deg_lon;
  const mz = -(lat - origin_lat) * meters_per_deg_lat;
  return metersToWorldXZ(mx, mz);
}

export const BOARD_HALF_X = (CAMPUS_DATA.bounds_m.max_x - CAMPUS_DATA.bounds_m.min_x) * 0.5 * WORLD_SCALE;
export const BOARD_HALF_Z = (CAMPUS_DATA.bounds_m.max_z - CAMPUS_DATA.bounds_m.min_z) * 0.5 * WORLD_SCALE;
export const OUTER_HALF_X = BOARD_HALF_X + 2.8;
export const OUTER_HALF_Z = BOARD_HALF_Z + 2.8;

export const HERO_FOCUS_WORLD_XZ: [number, number] = metersToWorldXZ(
  CAMPUS_DATA.hero_focus.pos_xz[0],
  CAMPUS_DATA.hero_focus.pos_xz[1]
);

export function isWithinCampusBounds(lat: number, lon: number): boolean {
  const [wx, wz] = gpsToWorldXZ(lat, lon);
  return Math.abs(wx) <= OUTER_HALF_X + 4 && Math.abs(wz) <= OUTER_HALF_Z + 4;
}

export function buildingWorldHeight(b: CampusBuildingData, heightMultiplier = 1): number {
  return Math.max(0.18, b.height_m * HEIGHT_SCALE * heightMultiplier);
}

export interface SelectedEntity {
  readonly kind: "building" | "poi";
  readonly id: string;
  readonly pickId: number | null;
  readonly osmId: string;
  readonly displayName: string;
  readonly rawName: string | null;
  readonly category: CategoryId;
  readonly isNamed: boolean;
  readonly lat: number;
  readonly lon: number;
  readonly worldXZ: readonly [number, number];
  readonly heightM: number | null;
  readonly levels: number | null;
  readonly areaM2: number | null;
  readonly heightSource: string | null;
  readonly source?: string;
  readonly note?: string;
}

export interface SearchItem {
  readonly key: string;
  readonly kind: "building" | "poi";
  readonly displayName: string;
  readonly meshName: string;
  readonly category: CategoryId;
  readonly categoryLabel: string;
  readonly nicknames: readonly string[];
  readonly pickId: number | null;
  readonly poiId: string | null;
}
