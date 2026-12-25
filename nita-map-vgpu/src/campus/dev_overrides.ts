import type { CategoryId } from "./types";

const STORAGE_KEY = "nita_map_vgpu_dev_overrides_v1";

export interface BuildingOverride {
  readonly mesh_name: string;
  readonly osm_id: string;
  readonly display_name: string;
  readonly category: CategoryId;
  readonly updated_at: string;
}

export type OverrideMap = Record<string, BuildingOverride>;

export function loadOverrides(): OverrideMap {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as OverrideMap;
  } catch {
    return {};
  }
}

export function saveOverrides(overrides: OverrideMap): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export function exportOverridesJson(overrides: OverrideMap): void {
  const payload = {
    schema: "nita-campus-naming-patch-v1",
    exported_at: new Date().toISOString(),
    count: Object.keys(overrides).length,
    overrides: Object.values(overrides).sort((a, b) => a.mesh_name.localeCompare(b.mesh_name)),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "nita_naming_patch.json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
