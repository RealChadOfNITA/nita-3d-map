import {
  CAMPUS_DATA,
  CATEGORY_META,
  filterIncludesCategory,
  type CategoryId,
  type FilterPillId,
  type SelectedEntity,
} from "./types";
import type { Place } from "./routing";

type Pt = readonly [number, number];

/** A named building or landmark, in one shape for lists, cards and directions. */
export interface CampusPlace extends Place {
  readonly kind: "building" | "poi";
  readonly category: CategoryId;
  readonly aliases: readonly string[];
}

export const PLACES: readonly CampusPlace[] = [
  ...CAMPUS_DATA.buildings
    .filter((b) => b.is_named && b.display_name)
    .map((b) => ({
      kind: "building" as const, id: b.mesh_name, name: b.display_name!, xz: b.center_xz, outline: b.outer_xz,
      category: b.category, aliases: b.aliases ?? [],
    })),
  ...CAMPUS_DATA.poi_markers.map((p) => ({
    kind: "poi" as const, id: p.id, name: p.display_name, xz: p.pos_xz, category: p.category, aliases: p.aliases ?? [],
  })),
];
const byId = new Map(PLACES.map((p) => [p.id, p]));
export const placeById = (id: string): CampusPlace | undefined => byId.get(id);

/** Shown in search before anything is typed. */
export const POPULAR_IDS: readonly string[] = [
  "BLDG_administrative_block_ab1",
  "BLDG_golden_jubilee_knowledge_centre_central_library",
  "poi_rnt_hostel",
  "BLDG_health_centre_new_solar_wing",
  "poi_rahul_canteen",
  "poi_pnb_atm",
  "poi_gate_1",
  "poi_sports_complex",
].filter((id) => byId.has(id));

export const metersBetween = (a: Pt, b: Pt): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const formatMeters = (m: number): string => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);

export function gpsToMeters(lat: number, lon: number): Pt {
  const p = CAMPUS_DATA.projection;
  return [(lon - p.origin_lon) * p.meters_per_deg_lon, -(lat - p.origin_lat) * p.meters_per_deg_lat];
}

/** Places in a category: nearest first when the visitor's position is known, otherwise by name. */
export function placesInFilter(filter: FilterPillId, me: Pt | null): CampusPlace[] {
  const list = PLACES.filter((p) => filterIncludesCategory(filter, p.category));
  return list.sort((a, b) => (me ? metersBetween(a.xz, me) - metersBetween(b.xz, me) : a.name.localeCompare(b.name)));
}

const NEARBY_CATEGORIES: readonly CategoryId[] = ["food_canteen", "shops", "medical"];
export function nearbyPlaces(xz: Pt, exceptId: string): CampusPlace[] {
  return PLACES.filter((p) => p.id !== exceptId && (NEARBY_CATEGORIES.includes(p.category) || p.id.endsWith("_atm")) && metersBetween(p.xz, xz) < 350)
    .sort((a, b) => metersBetween(a.xz, xz) - metersBetween(b.xz, xz))
    .slice(0, 3);
}

// Search helpers that say nothing useful on a card.
const GENERIC = new Set(["lab", "annex", "hostel", "mess", "dining", "food", "cafe", "tea", "snacks", "nita", "me", "ee", "bank", "market", "staff", "health", "doctor", "canteen", "hall", "barrack", "print", "vip", "residential", "quarters", "coffee housezdsa"]);
export function knownFor(entity: SelectedEntity): string[] {
  const seen = new Set<string>();
  const name = entity.displayName.toLowerCase();
  return (byId.get(entity.id)?.aliases ?? []).filter((a) => {
    const k = a.toLowerCase();
    // Skip words that only repeat the name, such as "Admin Block" on the Administrative Block.
    if (GENERIC.has(k) || seen.has(k) || name.includes(k) || (k.length > 4 && name.startsWith(k.slice(0, 5)))) return false;
    seen.add(k);
    return true;
  }).slice(0, 7);
}

export const categoryColor = (c: CategoryId): string => CATEGORY_META[c].trimHex;
