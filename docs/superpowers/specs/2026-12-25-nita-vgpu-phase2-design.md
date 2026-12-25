# Phase 2 Design Spec: NIT Agartala 3D Campus Map (`nita-map-vgpu`)

## Intent
Build an interactive, mobile-first **WebGPU** 3D campus map of **NIT Agartala** in `./nita-map-vgpu/` using `example:modular-city` (`vgpu` v0.7.1) as the exact rendering, shader, lighting, picking, and post-processing foundation, driven by real Phase 1 OSM data (`data/campus_features.json` and `output/locations_3d.json`).

## Locked-In Design Decisions (from `/grill-me`)

1. **Building Geometry:** Real OSM building footprints (`159` buildings — preserving courtyards such as `Science Block` and curved footprints such as `RNT Mess` and `Shopping Complex`), extruded with per-wall arc-length UV parameterization so `city.wgsl`'s procedural `facadeSurface()` wraps crisp, unstretched window grids around angled and curved facades. Add instanced `vgpu/scene` modular rooftop details (parapets, HVAC/mechanical boxes, stepped crowns) on top of buildings.
2. **Coordinate & Height Scale:**
   - Horizontal: `WORLD_SCALE = 0.04` (`1,916 m` campus → `~76.6` world units, matching `Modular City`'s `72`-unit diorama board so fog, shadow frustum, lens `fov: 30`, and `orbitRig` behave natively).
   - Vertical: Miniature exaggeration `HEIGHT_SCALE = 0.11` baseline across campus **plus hero boost** (`0.14`) for the 21 named landmark buildings (adjustable in `Shift + D` Dev Mode), producing ~3–5 crisp lit window rows on 4-story buildings and clear landmark hierarchy.
   - GPS → world formula (matching `locations_3d.json`):
     - `x = (lon - 91.4238) * 101820.5099 * 0.04`
     - `z = -(lat - 23.8418) * 110540.0 * 0.04`
3. **Color Palette (Hybrid):** `Modular City`'s warm architectural walls (`ivory`, `sand`, `teal glass`, `sage`, `rose`) paired with subtle category-coded roof parapets, trims, and accent strips (`academics` terracotta, `hostels` slate-blue/teal, `sports` coral/turquoise, `food_canteen` amber/ochre, `admin` burgundy/sandstone, `medical` mint-teal/white, `residential` olive-sage, `other` warm taupe-stone).
4. **Category Filtering:** Grouping into 8 `vgpu/scene` category neighborhoods (`academics`, `hostels`, `sports`, `food_canteen`, `admin`, `medical`, `residential`, `other`). Selecting a category filter pill **dims and softly desaturates** non-matching categories in place while keeping full campus context visible.
5. **Lighting Moods:**
   - Default landing mood: **Day** (exact `Modular City` warm studio daylight, `sunColor [2.7, 2.38, 2.0]`, `fogColor [0.86, 0.83, 0.78]`, `exposure 0.95`).
   - Primary UI toggle: 1-tap **Day ↔ Night** (cool moonlight, deep indigo sky/fog, warm amber per-window glowing emission driven by `cellHash`).
   - Optional **Golden Hour** preset (low-angle amber sunset light, long crisp shadows) available inside `Shift + D` Dev Mode.
6. **Picking, Hover, POI Markers & Unnamed Buildings:**
   - `pick.wgsl` + `PickQueue` (`32×32` GPU ID pass, single readback per request) wired to deterministic `pickId = 1..159` mapped 1-to-1 to `BLDG_*` records.
   - Clicking any building triggers `Modular City`'s inverted-hull outline + stencil X-ray ghost pass + smooth `flyTo` camera animation + Info Panel.
   - Throttled hover picking displays a compact tooltip for **named** buildings.
   - **Always-visible** 3D-projected HTML floating pins for the **5 unmatched OSM named nodes** (`CDAC Building`, `EIE Department`, `Humanities Department`, `Electrical Building`, `RNT Hostel`), clickable to `flyTo` and open the Info Panel.
   - Clicking unnamed buildings selects them displaying their OSM ID; inline renaming and category reassignment unlock in `Shift + D` Dev Mode.
7. **OSM-Only Terrain Fidelity:** Strictly OSM-verified geometry — no fabricated ponds, lakes, or sports fields. Real campus boundary (`way 656848959`) extruded as a `MATERIAL_SLAB` diorama layer (earth-strata edges + lush park-green top), `134` clipped road/footpath ribbons (asphalt grain + dashed centerlines on main roads), and `~1,100` instanced low-poly `vgpu/scene` trees scattered off roads and building footprints.
8. **UI & Dev Mode (`Shift + D`):**
   - Clean glassmorphic React + Tailwind v4 overlay over the WebGPU canvas (mobile bottom sheet / desktop side card):
     - Floating `fuse.js` search bar (names, categories, `mesh_name`, `poi_markers`, and NITA aliases: `"KC"`/`"Knowledge Centre"` → `Library`, `"RNT"`, `"Gargi"`, `"Aryabhatta"`, `"CSE"`, `"ECE"`, `"Civil"`, `"Admin"`, `"SAC"`, `"Hospital"`, `"Guest House"`).
     - Category filter pills (*All, Academics, Hostels, Food & Canteens, Sports, Admin, Medical*).
     - Info Panel (display name, category badge, floors/height, footprint area, **Share Link** `?loc=<mesh_name>`, **Open in Google Maps** `lat, lon`).
     - Toolbar controls: Day/Night toggle, Reset View, **Locate Me** GPS pin.
     - **`Shift + D` Dev Mode drawer:** Inline building naming/categorizing (`localStorage` persistence + `nita_naming_patch.json` export), Golden Hour mood button, Tilt-Shift slider, Idle Orbit toggle, Height Scale slider, and Neighborhood Lift slider.
   - Graceful fallback banner if `navigator.gpu` is unavailable.

## Preserved `example:modular-city` Core
- `vgpu/scene` hierarchy + `instanceGeometry()` bridges + `syncWorlds()` / `publish()`.
- `2048×2048` depth shadow map (re-rendered only when `worldRevision` changes).
- Multisampled scene pass with `ground.wgsl`, `city.wgsl`, `vs_outline`, stencil X-ray `vs_ghost`.
- `32×32` GPU ID pick pass (`pick.wgsl`, `PickQueue`).
- Tilt-shift + vignette post-process (`present.wgsl`).
- Full `dispose()` teardown chain (`picks`, `loop`, `resize`, listeners, `input`, `gpu.dispose()`).

## Verification Plan
1. Validate every `.wgsl` shader with `npx vgpu check <file> --require-validation` (where GPU validation is available) and pass `tsc --noEmit` + `vite build`.
2. Verify in browser: WebGPU init, Day/Night/Golden Hour moods, `Modular City` facade/roof/shadow quality, GPU ID picking on named & unnamed buildings, POI pins, `fuse.js` search (`"KC"`, `"RNT"`), category dimming, `?loc=` deep link, `Shift + D` naming patch export, and clean HMR/unmount teardown without console errors.
