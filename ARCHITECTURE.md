# New Dawn — Architectural Blueprint

> **New Dawn** is a HOI4-inspired modern/near-future (2025+) geopolitical grand-strategy game set on real-world Earth, focused on economy, warfare, internal management, and systemic AI.
>
> This document is the single source of architectural truth as we implement each step in [`PLAN.md`](./PLAN.md). Every completed step produces an updated, zero-dependency, one-click playable `NewDawn.html`.

---

## 1. Locked Design Pillars

| Pillar | Decision |
| --- | --- |
| **Map & Setting** | Real-world Earth on an 800×400 Mercator-style (Miller Cylindrical) hexagonal grid (`320,000` tiles, `105,784` land hexes, `214,216` water hexes), cylindrical East–West wraparound, clipped `56.2°S` to `75.0°N`. Modern / Near-Future (2025+) borders, demographics (`~8.08B`), and multipolar geopolitics. |
| **Administrative Hierarchy** | 3-tier + dynamic slice territory model (built in **Chunk 1**): `171` playable real sovereign nations (microstates `<1` hex merged), `847` immutable geographic **Parent Districts**, dynamic **`(districtId, ownerId)` District Slices** that auto-split when borders cross a parent district and auto-merge/reunify when territory consolidates under one owner, and `105,784` land **Hexes**. Wars capture individual hexes (`controllerId`) without fracturing slices; peace treaties can transfer whole parent districts, individual slices, occupied frontlines, or custom hex brushes. |
| **Time Model** | Real-time with pause and speeds 1×–5× (hourly combat/movement ticks; daily production/supply/research; weekly diplomacy/AI/unrest; monthly demographics/fiscal settlement). |
| **Runtime & One-Click Delivery** | Pure Browser Runtime (HTML/CSS/JS + WebGL2 + Web Worker), authored as modular ES files in `src/` and compiled by a zero-dependency Node build script into a single 100% offline, double-clickable `NewDawn.html`. |
| **Earth GIS Data** | Offline build pipeline (`data_pipeline/`) pulls public-domain GIS datasets (Natural Earth 50m borders/admin-1/rivers/lakes/land + NASA/GEBCO elevation + GeoNames cities/admin1) once, rasterizes them onto the 800×400 hex grid, and embeds compact gzipped binary/JSON assets into `NewDawn.html`. |
| **Economy & Internal Management** | Hybrid HOI4 + Victoria-lite (hex-backed physical reality + slice-level administration): physical assets (Population, Development, Infrastructure, Civilian/Military Factories, Dockyards, Strategic Resources, Forts, Damage) live on **hexes** so bombing/occupation/annexation shifts exact local capacity; **District Slices** aggregate controlled vs. occupied rollups, anchor construction queues, and track regional Unrest, Loyalty, Autonomy, and Garrisons. Nations manage Treasury, Taxation, Debt, Mobilization, Trade, Stability, and War Support, with organic separatist revolts and ideological civil wars. |
| **External Politics** | Ideological spectrum & blocs, Alliances/Coalitions, Guarantees, Non-Aggression Pacts, Military Access, Trade & Sanctions/Embargoes, Puppets, Lend-Lease, Covert Rebel Funding (feeding District Unrest), War Justification, and Global Tension. |
| **Warfare Domains** | Deep hex-level Land Warfare & Amphibious Invasions paired with streamlined regional Air Superiority / CAS / Drone / Strike missions and Sea Zone Fleet / Blockade / Convoy Control, plus late-game strategic missiles & nuclear weapons. |
| **Army Production & Logistics** | Military Factory production lines for 7 core land equipment categories + Air/Naval/Missile asset pools; custom Division Designer (battalion grid + support companies); multi-source Hub/Port/Infrastructure Supply Network where encirclements starve pockets. |
| **Battleplans & Control** | HOI4 Hybrid Control: Armies execute automated Frontlines, Fallback Lines, Offensive/Spearhead Arrows, and Amphibious Plans (with stance & planning bonus), while players can manually micro individual divisions anytime. The exact same battleplan engine powers AI armies. |
| **Peace Treaties** | Dual-path resolution: (1) Multi-round War Score Peace Conference on capitulation (Annex Whole District / Annex Slice / Keep Occupied Frontline / Custom Hex Brush, Puppet, Liberate, Demilitarize, Reparations, Resource Rights, Disarmament) with live map preview; (2) Mid-war bilateral Negotiated Ceasefires driven by warscore and war exhaustion. |
| **Tech Tree** | Multi-branch parallel Research Slots across 6 modern-to-near-future domains (Infantry, Armor/Mech, Artillery/Missiles/Nukes, Air/Drones, Naval, Industry/Cyber) with ahead-of-time penalties + mutually exclusive Military & Economic Doctrine trees. |
| **AI Architecture** | 4-stage systemic pipeline: (1) Fog-respecting Perception → (2) 16-stat Abstracted Strategic Vector → (3) Utility-AI Scored Action Planner + Strategic Posture FSM → (4) Dynamic Leaders with 6-axis Personality Vectors & Traits (replaceable via elections, coups, civil wars). Fair non-cheating base AI. |
| **Fog of War** | Soft Fog of War: geography and borders are always visible; enemy divisions and exact stockpiles/stats are hidden outside frontline/ally/recon/drone vision (fuzzy intel ranges in ledgers). Toggleable Observer/Debug View in Settings. |
| **Aesthetic & Audio** | Gritty Command-Bunker / Tactical War-Room: desaturated slate, gunmetal, olive, amber, and crimson palette; topographic shaded hex terrain with tactile grain, NATO unit counters, monospace/technical-sans HUD, and optional procedural Web Audio SFX/ambient. |

---

## 2. System Architecture & Runtime Topology

The game strictly separates **Simulation** (deterministic state machine running in an inline Web Worker) from **Presentation** (60 FPS WebGL2 map renderer + Canvas2D tactical overlay + HTML/CSS gritty war-room HUD on the Main Thread).

```mermaid
flowchart LR
    subgraph MainThread["Main Thread (UI & Rendering)"]
        UI["HTML/CSS War-Room HUD\n(Panels, Designers, Modals)"]
        Input["Camera & Map Input\n(Pan, Zoom, Hex Pick, Drag Plans)"]
        GL["WebGL2 Analytical Hex Engine\n(60 FPS Shaders + Data Textures)"]
        Overlay["Canvas2D Tactical Layer\n(NATO Counters, Arrows, Labels)"]
        Audio["Web Audio Procedural Synth\n(SFX & Bunker Ambient)"]
        Storage["Save Manager\n(IndexedDB + .ndsave File I/O)"]
    end

    subgraph Worker["Inline Web Worker (Deterministic Simulation)"]
        Clock["Tick Scheduler\n(Hour / Day / Week / Month)"]
        World["SoA Hex Buffers + World State\n(Districts, Countries, Armies)"]
        Mechanics["Core Mechanics\n(Econ, Politics, Combat, Supply, Tech)"]
        Battleplan["Unified Battleplan Engine\n(Player + AI Frontlines)"]
        AI["4-Stage AI Pipeline\n(Perception -> Stats -> Utility -> Leaders)"]
    end

    Input -->|"Command Queue (JSON)"| Clock
    UI -->|"Player Actions"| Clock
    Clock --> World
    World <--> Mechanics
    World <--> Battleplan
    World <--> AI
    World -->|"Transferable TypedArrays\n(Dirty Map Textures + Unit/UI Deltas)"| GL
    World -->|"Tactical Snapshot"| Overlay
    World -->|"HUD State Slice"| UI
    World -->|"Audio Triggers"| Audio
    World <-->|"Serialized Snapshot"| Storage
```

### Why Pure Browser + Inline Web Worker + Single-File Build?
1. **Zero-friction one-click launch**: Double-clicking `NewDawn.html` opens directly in the default browser on `file://` with zero servers, zero Python/Node runtime requirements for the player, and zero external internet requests.
2. **High-throughput 320k-hex simulation**: V8 JIT over flat TypedArrays (`Uint8Array`, `Uint16Array`, `Uint32Array`) handles `105,784`-land-hex loops, BFS supply propagation, hierarchical A* pathfinding, and `171` AI brains in single-digit milliseconds without stalling frame rendering.
3. **Zero-stall GPU updates**: Hex states fit in `800×400` data textures (`320 KB` per `R8` channel, `1.28 MB` for `RGBA8UI`, `2.56 MB` for `RGBA16UI`). Uploading dirty state to WebGL2 via `texSubImage2D` takes `< 1 ms`.
4. **`file://` compatibility guarantees**:
   - In Chunk 2+, simulation Worker code is bundled as a string and spawned via `URL.createObjectURL(new Blob([WORKER_SRC], { type: 'application/javascript' }))`. (In Chunk 1, `PoliticalState` and `LabelLayoutEngine` run directly on the main thread alongside WebGL2 for immediate zero-latency map editing.)
   - Binary Earth map data is gzipped at build time, Base64-embedded in `NewDawn.html`, and inflated on startup via native `DecompressionStream('gzip')`.
   - No external font CDNs, image URLs, or `fetch()` calls to local files at runtime.
   - Saves default to `IndexedDB` with automatic fallback/supplement via direct `.ndsave` file download/import (`Blob` + `<input type="file">`).

---

## 3. Repository Structure & Build Pipeline

```text
New-Dawn/
├── PLAN.md                       # Master chunk/step checklist
├── ARCHITECTURE.md               # This architectural blueprint
├── NewDawn.html                  # Generated 1-click standalone playable build (updated every step)
├── data_pipeline/                # Offline one-time GIS build scripts (Python)
│   ├── fetch_gis.py              # Downloads Natural Earth 50m, DEM, GeoNames cities & admin1
│   ├── bake_world_map.py         # Rasterizes 800x400 hexes, terrains, elevation, rivers, pop
│   ├── bake_political.py         # Bakes 171 countries, 847 parent districts & initial label layouts
│   ├── bake_places.mjs           # Builds globally balanced world_places.json.gz (NE + GeoNames)
│   ├── validate_map.py           # Verifies contiguity, pop totals, straits, country counts
│   └── raw/                      # Cached raw public-domain GIS downloads (offline cache)
├── data/                         # Baked static world assets consumed by tools/build.mjs
│   ├── world_hexes.bin.gz        # Compact SoA binary for 320,000 hexes (~425 KB gz)
│   ├── world_meta.json.gz        # 171 countries, 847 parent districts, initial labels (~39 KB gz)
│   ├── world_places.json.gz      # Major cities & capitals for zoom-tiered symbols/labels (~16 KB gz)
│   ├── tech_tree.json            # [Chunk 2] Tech & doctrine definitions
│   ├── units_equipment.json      # [Chunk 2] Equipment categories, battalion definitions, terrain modifiers
│   └── leader_traits.json        # [Chunk 3] Leader trait tables & personality archetypes
├── src/
│   ├── main.js                   # Bootstrapping, input handling, frame loop (Chunk 1 built; worker bridge in Chunk 2)
│   ├── core/
│   │   ├── constants.js          # Grid dimensions (800x400), terrain table, geoFlags, map modes
│   │   ├── hexMath.js            # Odd-r pointy-top coords, wraparound, neighbors, distance, Miller projection
│   │   ├── prng.js               # Deterministic Xoroshiro128** seeded PRNG
│   │   ├── binaryCodec.js        # Pack/unpack NDM1 world_hexes.bin & gzip helpers
│   │   └── eventBus.js           # [Chunk 2] Typed command/event definitions (UI <-> Worker)
│   ├── sim/
│   │   ├── politicalState.js     # [Chunk 1] Changeable borders & dynamic (districtId, ownerId) District Slices
│   │   ├── labelLayout.js        # [Chunk 1] Live multi-component angled country label refitter
│   │   ├── workerEntry.js        # [Chunk 2] Simulation Worker entrypoint & tick scheduler
│   │   ├── worldState.js         # [Chunk 2] Central SoA hex arrays + entity registries
│   │   ├── economy.js            # [Chunk 2] Hex-backed industry/resources + slice/country economy
│   │   ├── internalPolitics.js   # [Chunk 2] Stability, war support, ideologies, slice unrest, revolts, civil wars
│   │   ├── diplomacy.js          # [Chunk 2] Relations, factions, treaties, sanctions, covert ops, tension
│   │   ├── production.js         # [Chunk 2] Equipment lines, division templates, manpower, training
│   │   ├── supply.js             # [Chunk 2] Multi-source BFS/Dijkstra supply hubs, ports, convoys, attrition
│   │   ├── combat.js             # [Chunk 2] Hex land combat, breakthrough/org/HP, encirclement, amphibious
│   │   ├── airNaval.js           # [Chunk 2] Strategic Air Zones, Drones, Naval Sea Zones, Blockades, Missiles
│   │   ├── battleplan.js         # [Chunk 2] Frontline extraction, Hungarian/greedy allocation, advance AI
│   │   ├── peaceConference.js    # [Chunk 2] War score bidding conference + bilateral ceasefire engine
│   │   ├── tech.js               # [Chunk 2] Parallel research slots, ahead-of-time curves, doctrines
│   │   └── saveLoad.js           # [Chunk 2] Deterministic snapshot serialization & migration
│   ├── ai/
│   │   ├── perception.js         # [Chunk 3 Step 1] Fog-respecting info extraction
│   │   ├── abstraction.js        # [Chunk 3 Step 2] 16-stat Strategic State Vector
│   │   ├── brain.js              # [Chunk 3 Step 3] Utility-AI action scorer + Posture FSM
│   │   └── leaders.js            # [Chunk 3 Step 4] Leader personalities, traits, succession
│   ├── render/
│   │   ├── camera.js             # Smooth pan/zoom, horizontal cylindrical wrap, screen<->hex pick
│   │   ├── webglMap.js           # WebGL2 context, 800x400 data textures, shader uniforms, render pass
│   │   ├── hexShaders.js         # Analytical pointy-top hex GLSL shaders + slice/sibling highlights
│   │   └── tacticalOverlay.js    # Canvas2D country labels, cities, graticule (+ counters/arrows in Chunk 2)
│   ├── ui/
│   │   ├── styles.css            # Gritty command-bunker design system
│   │   ├── hud.js                # Chunk 1 HUD: telemetry, theater bar, Border Sandbox, 3-tier dossier, modes
│   │   ├── shell.html            # Base HTML skeleton
│   │   ├── inspectorPanel.js     # [Chunk 2+] Expanded Hex / Slice / Country dossier drawer
│   │   ├── economyPanel.js       # [Chunk 2] Construction, trade, budget, laws, revolt monitor
│   │   ├── diplomacyPanel.js     # [Chunk 2] Country interactions, factions, sanctions, covert ops
│   │   ├── militaryPanel.js      # [Chunk 2] Division designer, production lines, army/theater manager
│   │   ├── peaceModal.js         # [Chunk 2] Interactive Peace Conference & Ceasefire UI
│   │   ├── techModal.js          # [Chunk 2] Multi-tab Tech Tree & Doctrine viewer
│   │   ├── aiDebugPanel.js       # [Chunk 3] Observer/Debug AI Strategic Vector & Brain inspector
│   │   └── menuScreens.js        # [Chunk 4] Main menu, country selector, load/save modal, settings screen
│   └── audio/
│       └── soundEngine.js        # [Chunk 4] Procedural Web Audio tactical SFX & dark bunker ambient
├── tools/
│   └── build.mjs                 # Zero-dependency Node bundler -> generates NewDawn.html
└── tests/
    ├── hexMath.test.mjs          # [Chunk 1] Unit tests for wraparound, neighbors, distances, binary codec
    ├── political.test.mjs        # [Chunk 1] Unit tests for borders, dynamic slice split/merge/reunify & labels
    ├── simSmoke.test.mjs         # [Chunk 2] Headless worker simulation & determinism tests
    └── aiBench.test.mjs          # [Chunk 3] Performance budget checks across 171 AI nations
```

### Build Pipeline (`tools/build.mjs`)
- Pure Node.js (uses standard `fs`, `path`, `zlib` — no `npm install` needed).
- Resolves static ES module imports in topological order into two clean IIFE bundles: `mainBundle` (UI + WebGL2 + Audio) and `workerBundle` (Simulation + AI).
- Reads `data/*.bin.gz` / `data/*.json.gz` (compressing JSON on the fly), Base64-encodes them as embedded `<script>` constants, injects CSS into `<style>`, and writes the standalone `NewDawn.html`.
- Runs in `< 1 second` so iterating and verifying every step is instantaneous.

---

## 4. Chunk 1 — Map Architecture, GIS Pipeline & Rendering

### 4.1 Hex Grid Specification & Coordinate Math
- **Dimensions**: `MAP_W = 800`, `MAP_H = 400` (`TOTAL_HEXES = 320,000`, ~105,000 land hexes).
- **Orientation**: **Pointy-top, odd-r horizontal offset** `(col, row)`.
  - Odd rows shift right by `+0.5 * hexWidth`.
  - Flat index: `idx = row * 800 + col`.
  - Horizontal wraparound (East–West cylindrical): `wrapCol(c) = ((c % 800) + 800) % 800`.
  - Vertical bounds: Clamped (no North–South wrap). Row `0` maps to `+75.0° N` (Arctic fringe), Row `399` maps to `-56.2° S` (Cape Horn / Southern Ocean).
- **Miller Cylindrical Projection** (Mercator-style without polar inflation; ~1:1 equilateral hexes):
  - Longitude: $\lambda(\text{col}, \text{row}) = -180^\circ + \frac{\text{col} + 0.5 \cdot (\text{row} \bmod 2) + 0.5}{800} \cdot 360^\circ$.
  - Miller $y$: $y(\phi) = \frac{5}{4}\ln\left(\tan\left(\frac{\pi}{4} + \frac{2}{5}\phi\right)\right)$, linearly interpolated between $y(+75.0^\circ)$ and $y(-56.2^\circ)$.
  - Scale reference: ~50 km/hex at the Equator, ~43 km/hex at 30°N (Middle East), ~35 km/hex at 45°N (Europe/US/China), ~25 km/hex at 60°N — high operational fidelity for Suez, Turkish Straits, Crimea, Mediterranean islands, Great Lakes, and the Levant.
- **Precomputed Topology & Real DEM**:
  - `hexNeighbors = Int32Array(320000 * 6)` storing the 6 clockwise neighbor indices `[E, SE, SW, W, NW, NE]` (`-1` off top/bottom edge, wrapped East–West).
  - Elevation & ruggedness sampled directly from real `2048×1024` global NASA/GEBCO topography (`earth_topology.png`) paired with procedural ridged mountain shading in WebGL2.
  - Connected Dual-Graph Rivers: Major rivers are traced continuously along shared hex-corner-to-hex-corner edges (`geoFlags` bits 0–5), guaranteeing unbroken river chains for both crisp rendering and exact combat river-crossing checks.

### 4.2 Struct-of-Arrays (SoA) Hex Data Layout

#### Static Baked Layer (`data/world_hexes.bin.gz` — ~425 KB compressed, `N = 320,000`)
| Buffer | Type | Raw Size | Semantics |
| --- | --- | --- | --- |
| `terrain` | `Uint8Array` | 320 KB | 14 terrain IDs (see table below; `< 2` water, `>= 2` land) |
| `elevation` | `Uint8Array` | 320 KB | 0–255 normalized altitude (0–100 bathymetry, 101–255 land elevation) |
| `geoFlags` | `Uint16Array` | 640 KB | Bits 0–5: river on hex edge `d`; Bit 6: coastal land; Bit 7: major natural port; Bit 8: strait/canal crossing; Bit 9: impassable mountain/ice; Bit 10: capital/major metro; Bit 11: lake |
| `basePop` | `Uint32Array` | 1.28 MB | Calibrated 2025 hex population (global sum ≈ `8.08B`) |
| `districtId` | `Uint16Array` | 640 KB | `0` = ocean/water, `1..847` = immutable Parent District ID |
| `seaZoneId` | `Uint16Array` | 640 KB | `0` = land, `1..~80` = strategic Sea Zone (populated for Chunk 2 naval layer) |
| `airRegionId` | `Uint16Array` | 640 KB | `1..~110` = strategic Air Region (populated for Chunk 2 air layer) |
| `resourceType` | `Uint8Array` | 320 KB | Primary deposit type (0=None, 1=Oil, 2=Steel, 3=RareEarths, 4=Energy, 5=Food) |
| `resourceRichness` | `Uint8Array` | 320 KB | Deposit yield weight (0–255), aggregated up into District Slices |

#### Terrain Table (14 Types)
| ID | Terrain | Land? | Move Cost | Combat Def Bonus | Supply Penalty | Visual Tone |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | Deep Ocean | No | 1.0 (Sea) | — | — | `#0b1620` |
| 1 | Coastal Sea | No | 1.0 (Sea) | — | — | `#122433` |
| 2 | Plains | Yes | 1.0 | 0% | 0% | `#4d5a45` |
| 3 | Farmland | Yes | 1.0 | 0% | 0% | `#5d6644` |
| 4 | Forest | Yes | 1.4 | +20% | 5% | `#334535` |
| 5 | Boreal / Taiga | Yes | 1.5 | +15% | 15% | `#2b3c36` |
| 6 | Jungle | Yes | 2.0 | +30% | 25% | `#253c29` |
| 7 | Hills | Yes | 1.5 | +25% | 10% | `#5c5746` |
| 8 | Mountains | Yes | 2.5 | +50% | 30% | `#4e4b47` |
| 9 | Alpine / Impassable | Yes | ∞ | Impassable | — | `#6e7377` |
| 10 | Desert | Yes | 1.5 | -5% | 30% | `#7b6b4f` |
| 11 | Tundra / Arctic | Yes | 2.0 | +10% | 35% | `#626b6e` |
| 12 | Marsh / Wetland | Yes | 1.9 | +20% | 20% | `#3b4942` |
| 13 | Urban / Metropolis | Yes | 1.2 | +45% | -15% (Hub) | `#595d62` |

#### Dynamic Mutable Layer (Chunk 1 Built + Chunk 2 Expansion)
| Buffer | Type | Raw Size | Phase | Semantics |
| --- | --- | --- | --- | --- |
| `ownerId` | `Uint16Array` | 640 KB | **Chunk 1** | Legal Sovereign Country ID (`0` = water/unclaimed); strictly land-only |
| `controllerId` | `Uint16Array` | 640 KB | **Chunk 1** | Wartime Military Occupier ID (creates hex-level frontlines & 45° occupation hatching) |
| `currentPop` | `Uint32Array` | 1.28 MB | Chunk 2 | Live population reflecting growth, war casualties, and displacement |
| `development` | `Uint8Array` | 320 KB | Chunk 2 | 0–100 local economic density & urbanization per hex |
| `infra` | `Uint8Array` | 320 KB | Chunk 2 | 0–10 local infrastructure (feeds supply throughput, movement, resource yield) |
| `civFac` / `milFac` / `dockyards` | 3× `Uint8Array` | 960 KB | Chunk 2 | Physical industrial installations placed directly on specific land/port hexes |
| `supplyLevel` | `Uint8Array` | 320 KB | Chunk 2 | 0–255 effective supply ratio at hex |
| `fortLevel` | `Uint8Array` | 320 KB | Chunk 2 | 0–10 land/coastal fortification level |
| `damageLevel` | `Uint8Array` | 320 KB | Chunk 2 | 0–255 battle/bombardment/nuclear devastation |
| `visibility` | `Uint8Array` | 320 KB | Chunk 2 | 0 = Fogged, 1 = Recon/Radar Estimate, 2 = Full Vision |

### 4.3 Dynamic Splittable District Territory Model (`src/sim/politicalState.js` — Chunk 1)
To combine organic hex-level border freedom (natural river borders, coastal corridors, exact wartime frontlines) with clean regional management and bounded AI complexity, Chunk 1 organizes land territory into **Fixed Parent Districts** and **Dynamic District Slices**:

1. **Immutable Parent Districts (`847` regions)**:
   - Baked permanently into `world_hexes.bin.gz` (`districtId`) and `world_meta.json.gz`.
   - Preserve permanent geographic identity (`name`, `hexes`, `capitalHex`, `isCoastal`, `hasPort`) and future historical cores.
2. **Dynamic District Slices (`Map<sliceKey, DistrictSlice>`)**:
   - Uniquely keyed by `sliceKey = districtId * 65536 + ownerId` — guaranteeing **at most one slice per `(parent district, legal owner)` pair**.
   - **Auto-Split**: When a country legally annexes a subset of hexes inside another nation's parent district, that parent district splits into per-owner slices (e.g., `Bavaria (DEU)` and `Bavaria (FRA)`).
   - **Auto-Merge (In-Place)**: When a country acquires additional hexes inside a parent district where it already holds a slice, those hexes automatically merge into its existing slice object (preserving object identity for Chunk 2 political state and preventing runaway slice proliferation).
   - **Auto-Dissolve & Reunification**: Losing the last hex in a parent district dissolves that slice; holding 100% of a parent district's hexes automatically reunifies it as an intact district (`isFullDistrict = true`, plain display name `"Bavaria"`).
   - **Wartime Occupation Immunity**: Changing `controllerId` (`setHexController`, `occupyHexes`, `occupySlice`, `occupyDistrict`) **never** splits, creates, or dissolves slices — it only updates each slice's O(1) `controlledHexCount`, `occupiedHexCount`, and `controlledPop` counters. Converting occupied territory into legal ownership (`annexOccupiedBy`) cleanly splits/merges slices along the exact drawn frontline.
   - **Deterministic Hub Selection**: Each slice anchors its `hubHex` to `parent.capitalHex` if owned; otherwise it deterministically selects the slice's highest-priority hex (scored by population, `MAJOR_CITY`, and `PORT` flags).
   - **Territory Mutation API**: `setHexOwner`, `transferHexes`, `transferSlice`, `transferDistrict`, `annexOccupiedBy`, `setHexController`, `occupyHexes`, `occupySlice`, `occupyDistrict`, `resetBorders`.

### 4.4 Offline GIS Baking Pipeline (`data_pipeline/`)
To ensure genuine, recognizable coastlines, borders, districts, and realistic population distribution without runtime dependencies:
1. **Datasets** (all public domain / open license):
   - Natural Earth 50m/110m `admin_0_countries` (sovereign countries, ISO-A3 codes, starting colors/regions).
   - Natural Earth 50m/110m `admin_1_states_provinces` (clustered/merged where tiny into ~800–1,000 balanced playable Districts).
   - Natural Earth `land`, `lakes`, `rivers_lake_centerlines`, and `glaciated_areas`.
   - Public low-res DEM + Köppen-Geiger climate / biome raster for accurate terrain classification (Sahara desert, Amazon jungle, Siberia taiga, Himalayas/Andes/Alps/Rockies, European farmland, etc.).
   - GeoNames cities (`cities15000`) + UN/World Bank 2025 country populations & GDP baselines to distribute realistic urban/rural population across every land hex (concentrating metropolises like Tokyo, Delhi, Shanghai, New York, London, Lagos, Cairo onto `Urban` hexes while spreading rural populations organically over habitable terrain).
2. **Topological Cleanup Rules**:
   - Microstates `< 1 hex` merge cleanly into their surrounding/adjacent neighbor (strategic city-states like Singapore or Kuwait retain ≥1 hex if geometry allows).
   - Every country has ≥1 contiguous core district and a designated capital hex.
   - Strategic maritime chokepoints (Suez, Panama, Bosporus, Gibraltar, Malacca, Hormuz, Bab el-Mandeb, Danish Straits) are explicitly validated as navigable sea/strait connections and encoded in `geoFlags`.
   - Land bridges that shouldn't exist (e.g., English Channel, Strait of Gibraltar, Bering Strait, Taiwan Strait) are forced to have ≥1 sea hex separating coasts so amphibious warfare and naval blockades work accurately!
   - Non-contiguous island clusters inside one nation either form dedicated island districts (e.g., Hawaii, Okinawa, Sicily, Crete, Falklands, Corsica) or attach cleanly to their parent coastal district.

### 4.5 WebGL2 Analytical Hex Map Renderer & Chunk 1 Controls (`src/render/`, `src/ui/hud.js`)
Instead of tessellating 320,000 hex meshes (1.92M+ triangles), the WebGL2 renderer draws a **single fullscreen triangle** and computes exact pointy-top hex space in the fragment shader:
- **GPU Textures (all `800×400`, `NEAREST` filtering)**:
  - `uStaticTex` (`RGBA8UI`): `R = terrain`, `G = elevation`, `B = geoFlagsLow`, `A = geoFlagsHigh`.
  - `uPoliticalTex` (`RGBA16UI`): `R = ownerId`, `G = controllerId`, `B = districtId`, `A = reserved`.
  - `uDynamicTex` (`RGBA8`): `R = logPopNormalized`, `G/B/A = reserved for Chunk 2 (supply, damage, visibility/economy)`.
  - `uCountryColorTex` (`256×1 RGBA8`): Base muted gritty country fill palette (expandable to `256×2` in Chunk 2 for diplomatic overlays).
- **Visual Features in Shader (Built in Chunk 1)**:
  - **Seamless Cylindrical Wrap**: Fragment world X wraps modulo `MAP_W`, so panning endlessly around the globe across the Pacific works smoothly without seams.
  - **Real-DEM Hillshade, Ridged Peaks & Coastlines**: Combines NASA/GEBCO elevation gradients with 3-octave ridged mountain shading, bathymetry contours, and connected dual-graph rivers.
  - **Multi-tier Borders & Dynamic Slice Highlights**:
    - Country borders (`controllerId != neighbor.controllerId`): crisp dark-ink border + HOI4-style inner tinted band.
    - Occupation hatching (`ownerId != controllerId`): angled 45° stripes in occupier's color over legal owner's base fill.
    - Slice & Parent District borders (`districtId != neighbor.districtId || ownerId != neighbor.ownerId`): subtle hairline boundary in Political zoom and crisp borders in Districts mode.
    - **Selected Slice vs. Split Sibling Outline** (`uSelectedDistrict` + `uSelectedSliceOwner`): clicking a land hex outlines the active `(districtId, ownerId)` slice in bright tactical amber and renders a faint dashed cyan ghost outline over any sibling slice(s) belonging to the same split parent district.
    - **Country Focus Spotlight**: right-clicking any country spotlights its territory (`uFocusedCountry`) while desaturating the rest of the world.
    - Zoom-adaptive hex grid lines + gritty tactile grain & bunker vignette.
- **Map Modes**:
  - **Chunk 1 Built (hotkeys `1`–`5`)**: `1` Political, `2` Districts & Slices, `3` Terrain, `4` Population, `5` Elevation & Bathymetry.
  - **Chunk 2–3 Expansion (hotkeys `6`–`9`)**: `6` Economy & Industry, `7` Supply & Infrastructure, `8` Unrest & Diplomacy, `9` Air/Naval & Intelligence.
- **Canvas2D Tactical Overlay (`src/render/tacticalOverlay.js`) & Label Engine (`src/sim/labelLayout.js`)**:
  - Live multi-component angled country name refitter (handles mainland + islands/exclaves, 1-line/2-line wrapping, and automatic re-fitting when borders shift).
  - Zoom-tiered city symbols (drawn behind country names) and close-zoom city text labels + lat/lon graticule.
  - Chunk 2 adds NATO division counters, combat progress bubbles, and battleplan vectors onto this same Canvas2D layer.
- **Chunk 1 Border Sandbox (`src/ui/hud.js`)**:
  - Built-in live verification tools for testing Chunk 1 territory organization: `Inspect`, `Annex Hex`, `Occupy Hex`, `Annex Slice`, `Occupy Slice`, `Annex Occupied` (frontline annexation), `Annex District` (reunifies parent district), `Occupy District`, `Pick Country`, and `Reset 2025`.

---

## 5. Chunk 2 — Core Game Mechanics

### 5.1 Simulation Tick Cadence & Determinism
All simulation state advances through a strictly ordered tick pipeline using a deterministic seeded PRNG (`Xoroshiro128**`):

| Cadence | Speed 1× | Speed 5× | Systems Updated |
| --- | --- | --- | --- |
| **Hour** (`1h`) | ~1.5 ticks/s | ~24 ticks/s (CPU-capped) | Division movement, active land combat ticks, amphibious landings, air sorties, missile flight |
| **Day** (`24h`) | — | — | Factory production, equipment delivery, supply BFS recalculation, attrition, training, tech progress, naval sea control/raiding, battleplan order checks, war score accrual |
| **Week** (`7d`) | — | — | Staggered AI strategic updates (~25 nations/day), district unrest/loyalty & guerrilla/revolt rolls, trade & sanctions flow, war exhaustion, truce/justification timers, peace offer checks |
| **Month** (`30d`) | — | — | Population growth/migration, GDP/tax/treasury/debt settlement, infrastructure decay/repair, ideology drift, election/coup/civil-war checks, historical ledger snapshots, periodic AutoSave |

### 5.2 Step 1 — Economy, Industry, Population & Internal Revolts

#### Hex-Backed Physical Layer + Dynamic District Slice Administration
To make individual hexes genuinely matter without forcing hex-by-hex micromanagement, physical assets live on **hex TypedArrays** while regional management, construction queues, and political stability live on the dynamic **District Slices** built in Chunk 1:

- **Per-Hex Physical State** (100% lossless across border splits/merges): `currentPop`, `development`, `infra`, `civFac`, `milFac`, `dockyards`, `damageLevel`, `fortLevel`, `resourceType`/`resourceRichness`.
  - When a player or AI queues a factory/dockyard/infrastructure project on a **District Slice**, the simulation automatically places it onto the best eligible hex in that slice (highest-pop urban/developed hex, or port hex for dockyards), with optional manual hex targeting.
  - During wartime, losing or taking bombardment on industrial/resource hexes immediately reduces active output without waiting for whole-district capture.
- **Dynamic District Slice Extension (`DistrictSlice`, keyed by `(districtId, ownerId)`)**:
```js
{
  // Chunk 1 territory fields (already built):
  key, districtId, ownerId, hexes, hexCount,
  controlledHexCount, occupiedHexCount,
  population, controlledPop, hubHex,
  isCoastal, hasPort, isFullDistrict, displayName,
  // Chunk 2 cached rollups (aggregated from slice hexes, split controlled vs occupied):
  avgDevelopment, avgInfra,
  civFactories, milFactories, dockyards,
  controlledCivFac, controlledMilFac, controlledDockyards,
  airbaseLevel, supplyHubLevel,
  resources: [oil, steel, rareEarths, energy, food],
  // Chunk 2 regional political state (persisted on slice):
  unrest,                 // 0..100 (revolt risk)
  loyalty,                // 0..100 (alignment with current government)
  autonomy,               // 0..100 (local self-rule dampening unrest at tax/manpower cost)
  garrisonStrength        // 0..1 suppression ratio from assigned security/militia
}
```
- **Slice Split/Merge Continuity**:
  - Creating a new slice on annexation initializes `unrest`/`loyalty` from whether the new owner holds a core on the **Parent District** (`coreCountryIds`).
  - Merging incoming hexes into an existing `(districtId, ownerId)` slice computes a **population-weighted average** of `unrest`, `loyalty`, and `autonomy`, preserving object identity and preventing unrest-laundering exploits.

#### Country Economic & Internal State (`Country`)
- **Fiscal Model**:
  - Monthly GDP = $\sum_{\text{districts}} f(\text{population}, \text{development}, \text{civFactories}, \text{infra}, \text{stability}, \text{warDamage})$.
  - Revenue = `GDP * taxRate + resourceExports + warReparationsIn`.
  - Expenses = `armyUpkeep + factorySubsidies + researchBudget + securityGarrison + debtInterest + socialSpending`.
  - Deficit increases `nationalDebt`; exceeding `debt / annualGDP > 1.5` triggers **Fiscal Crisis** (inflation, unrest spike, military readiness penalty).
- **Industrial & Resource Loop**:
  - `CivFactories` split between Consumer Goods (required by Mobilization Law + Population) and Construction Queue (Infrastructure, Factories, Forts, Airbases, Supply Hubs, Nuclear Reactors).
  - 5 Strategic Resources (`Oil`, `Steel`, `RareEarths`, `Energy`, `Food`):
    - Deficits in `Oil` starve mechanized/armor/air combat speed & fuel.
    - Deficits in `Steel`/`RareEarths` penalize Military Factory & high-tech drone/missile output.
    - Deficits in `Food`/`Energy` rapidly drive up **District Unrest** and crash **Stability**.
  - Deficits are filled automatically or manually via **Bilateral Trade Agreements** (paying Treasury or Civilian Factory capacity; subject to Naval Blockades and Sanctions!).
- **Laws & Policies**:
  - *Taxation*: Low / Moderate / High / War Emergency.
  - *Mobilization*: Civilian Economy / Early Mobilization / War Economy / Total Mobilization.
  - *Conscription*: Volunteer (1.5% pop) / Limited (3%) / Extensive (6%) / Service by Requirement (12%) / Desperate (20%).
  - *Internal Security*: Open Society / Standard Policing / Martial Law / Police State.
- **Revolts & Civil Wars**:
  1. **Separatist Revolt**: When a district has `unrest >= 80` (especially non-core or low-loyalty regions subjected to high taxes, food/energy deficits, war exhaustion, or foreign **Covert Rebel Funding**), partisan sabotage damages factories/supply first; if unchecked (`unrest >= 95`), contiguous rebellious districts declare independence as a **Separatist Tag**, seizing local militias and starting a liberation war.
  2. **Ideological Civil War**: When national `stability < 25` AND an opposition ideology exceeds `35%` popularity (or prolonged debt default / catastrophic war exhaustion), a **Civil War** erupts — partitioning districts by local loyalty/ideology, splitting existing divisions, equipment stockpiles, and fleet assets between Government and Rebel Faction, allowing foreign powers to intervene via Lend-Lease or alliances.

### 5.3 Step 2 — External Politics & Diplomacy
- **Ideological Spectrum (4 Axes/Blocs)**:
  - `Democratic` (high trade efficiency, alliance cohesion, higher war-justification friction & war exhaustion sensitivity)
  - `Authoritarian / Nationalist` (faster war justification, lower unrest from conscription, higher expansion drive)
  - `Socialist / Collectivist` (state industrial bonuses, higher factory conversion, ideological solidarity)
  - `Non-Aligned / Pragmatic` (flexible diplomacy, defensive stability, neutral trade)
- **Bilateral & Multilateral Mechanics**:
  - `opinion` (`-100..+100`) driven by ideology compatibility, border friction, trade, guarantees, sanctions, aggressive expansion, and active wars.
  - **Treaties**: Alliance / Coalition membership (e.g., starting major blocs + custom player coalitions), Non-Aggression Pact, Independence Guarantee, Military Access, Trade Agreement, Economic Sanctions / Embargo, Puppet / Vassalage (tribute + forced military access + war call), Truce (`1–5 years`).
  - **Global Tension (`0..100%`)**: Rises from war declarations, annexations, covert escalations, and missile/nuclear strikes; decays slowly in peacetime. Unlocks tighter coalitions, guarantees, and higher mobilization laws.
  - **Covert Operations**:
    - *Intel Network*: Expands vision & sharpens ledger estimates inside target country (counters Soft Fog of War).
    - *Fund Rebels*: Transfers treasury/infantry equipment covertly into targeted enemy districts to spike `unrest` and foment revolts.
    - *Lend-Lease*: Sends monthly equipment stockpiles or treasury to belligerents (travels overland or by convoy subject to naval raiding).

### 5.4 Step 3 — Army Production, Division Designer, Supply & Strategic Air/Naval

#### Equipment Categories (7 Land + 4 Strategic Pools)
- **Land Equipment** (produced by Military Factories on assigned production lines with efficiency `0.15 -> 1.0`):
  1. `Infantry Kit` (small arms, body armor, ATGMs)
  2. `Mechanized / IFV` (APCs, infantry fighting vehicles)
  3. `Armor / MBT` (main battle tanks)
  4. `Artillery` (towed & self-propelled tubes / MLRS)
  5. `Anti-Air` (SHORAD / mobile SAM)
  6. `Drones / Recon` (tactical UAVs, loitering munitions, EW recon)
  7. `Support / Logistics` (trucks, engineering, medical)
- **Strategic Pools**:
  - `Air Superiority Fighters` (Military Factories)
  - `Strike / UCAV Wings` (Military Factories)
  - `Naval Combat Vessels` & `Convoys` (Dockyards)
  - `Strategic Missiles` (Conventional Ballistic/Cruise & Nuclear Warheads via specialized facilities)

#### Division Designer
- **Grid**: Up to 5 regiments × 4 battalions (`20` max combat battalions) + `5` Support Company slots.
- **Battalion Types**: Infantry, Militia/Garrison, Motorized, Mechanized, Armored (MBT), Artillery, Rocket Artillery, Marine (amphibious bonus), Mountain (mountain/hill bonus), Airborne.
- **Support Companies**: Drone Recon, Logistics (cuts supply use), Engineers (entrenchment & river crossing), Mobile AA, Field Hospital (reduces manpower loss & preserves veterancy).
- **Derived Combat Stats**: `maxHP`, `maxOrg`, `softAttack`, `hardAttack`, `defense`, `breakthrough`, `armor`, `piercing`, `combatWidth`, `speed`, `supplyUse`, `fuelUse`, `manpowerCost`, `equipmentRequirements[]`.

#### Hex Land Combat Model
- Combat occurs on the **edge between attacker hex(es) and defender hex** (multi-hex attacks widen `combatWidth` and grant flank bonuses!).
- **Core Modifiers**: Terrain defense/attack, River crossing (`geoFlags` edge check!), Fortifications, Entrenchment, Planning Bonus (from Battleplan), Air Superiority / CAS / Drone support, Supply saturation, Fuel availability, Armor-vs-Piercing check (unpierced armor halves org damage taken and boosts org damage dealt!), Night/Weather variance.
- **Encirclement**: When a defending division reaches `org <= 0`, it attempts to retreat to an adjacent friendly-controlled hex. If no valid retreat hex exists (fully encircled), the division is **destroyed** (manpower captured/lost, fraction of equipment seized by victor).

#### Supply Network (`src/sim/supply.js`)
- Recalculated daily (or on hex control change) using multi-source shortest-path flood fill across friendly-controlled land hexes:
  - **Sources**: Capital (base capacity), District Supply Hubs (`hubLevel`), Connected Friendly Ports (capped by Naval Convoy efficiency along sea path to capital!).
  - **Flow Decay**: Each hex step reduces available supply based on `1 / (1 + infra * 0.25)` and terrain penalty; congested divisions sharing a hex split local supply.
  - **Effects**: `supply < 100%` reduces org regeneration, movement speed, and combat effectiveness; `supply < 25%` causes severe attrition and rapid collapse in encirclements.

#### Strategic Air & Naval Layers (`src/sim/airNaval.js`)
- **Air Regions (~110 regions)**: Assign Fighter & Strike/Drone wings from airbases within range. Resolves daily air superiority % (grants speed penalty to enemy divisions & combat modifier), Close Air Support (direct damage in active land battles), Recon (reveals Soft Fog of War), and Strategic Bombing (damages enemy district factories/infra/hubs).
- **Sea Zones (~80 zones)**: Assign Naval Fleets to `Patrol / Sea Control`, `Convoy Escort`, `Convoy Raiding`, or `Blockade / Shore Bombardment`.
  - Sea Control `>= 50%` along sea route is required to launch **Amphibious Invasions** across sea hexes.
  - Blockades & Convoy Raiding choke enemy overseas trade, Lend-Lease, and overseas port supply!
- **Strategic Missiles & Nukes**: Late-game tech unlocks theater ballistic missiles (targeted infrastructure/airbase/factory strikes) and nuclear deterrence (devastating `damageLevel`, massive war-support drop, extreme Global Tension & diplomatic coalition response).

### 5.5 Step 4 — Unified Army Battleplan Algorithm (`src/sim/battleplan.js`)
The exact same algorithm executes **player-drawn battleplans** and **AI war theaters**, guaranteeing consistent, readable warfare:

```mermaid
flowchart TD
    A["1. Extract Active Frontlines\n(Find connected border hex chains\nbetween friendly & enemy controllers)"] --> B["2. Score Frontline Hexes\n(Adjacent enemy strength, terrain,\nsupply hub/VP proximity, spearhead target)"]
    B --> C["3. Assign Divisions to Hexes\n(Min-distance greedy / Hungarian matching\nrespecting combat width & avoiding cross-map shuffling)"]
    C --> D["4. Accrue Planning Bonus\n(Stationary assigned units build +0% to +30% bonus)"]
    D --> E{"Execution Active?\n(or Manual Override?)"}
    E -->|"Manual Order"| M["Execute Player Right-Click Path\n(Bypass battleplan until complete)"]
    E -->|"Hold / Defend"| H["Entrench & Plug Gaps\n(Shift reserves to threatened hexes)"]
    E -->|"Execute Advance"| F["5. Evaluate Local Attacks\n(Compare Win Ratio vs Stance Threshold:\nCautious > 1.6 | Balanced > 1.15 | Aggressive > 0.85)"]
    F --> G["Coordinate Flank & Pocket Closures\n(Prioritize encirclement bottlenecks, undefended gaps,\nsupply hubs, and offensive arrow axis)"]
```

- **Order Types**:
  - *Frontline*: Auto-attaches to border against a target nation/coalition; auto-splits if a pocket forms!
  - *Offensive / Spearhead Line*: Player/AI paints target line or corridor; execution focuses breakthroughs toward the objective axis.
  - *Fallback Line*: Defensive line along rivers/mountains inside friendly territory.
  - *Garrison Order*: Distributes divisions across high-unrest districts, ports, and victory points.
  - *Amphibious Invasion*: Selects origin port + target coastal hex(es); accumulates prep timer, checks naval superiority, lands across coastal sea hexes.
- **Pathfinding**: Hierarchical A* (Parent-District/Slice macro graph + Hex-level local A* with wraparound) so routing hundreds of divisions across `105,784` land hexes stays fast.

### 5.6 Step 5 — Detailed Peace Treaties (`src/sim/peaceConference.js`)
1. **Capitulation Peace Conference**:
   - Triggered when all Major belligerents on a side fall below capitulation threshold (controlled VP/slices `< 20%`, scaled by War Support).
   - **War Participation Score** awarded from enemy casualties inflicted, territory occupied, strategic bombing, and Lend-Lease.
   - **Turn-based Bidding Rounds** with 4 territorial selection tools built directly on Chunk 1's splittable district model:
     - `Annex Whole District` (fast 1-click transfer of a full parent district; auto-reunifies split slices)
     - `Annex District Slice` (transfer a single existing `(districtId, ownerId)` slice; auto-merges if buyer holds a sibling slice)
     - `Keep Occupied Frontline` (one-click annexation of exact occupied hexes via `annexOccupiedBy`, creating natural river/mountain borders)
     - `Custom Hex Brush` (paint corridors, straits, buffer zones, or river lines; priced by hex population/resources with a non-contiguity penalty)
   - Plus diplomatic demands: `Puppet / Install Friendly Regime`, `Liberate Core Nation`, `Demilitarize Slice/District`, `War Reparations` (15–25% monthly treasury/civ output for 5 years), `Resource Rights` (50% strategic resource diversion), and `Force Disarmament`.
   - **Contested Bids**: If two victors bid on overlapping territory in a round, costs escalate until one yields or outbids. Live map preview highlights resulting borders and slices before confirming.
2. **Mid-War Bilateral Negotiated Ceasefire**:
   - Accessible anytime during a war via Diplomacy.
   - Warscore (`-100` to `+100`) combines occupation, battles won, blockade, and capital threat.
   - AI evaluates `acceptance = warScore + (enemyWarExhaustion * 0.6) + (enemyFragility * 0.4) - demandCost - leaderStubbornness`. Enables realistic limited wars ending in negotiated border adjustments, buffer zones, or white peace.

### 5.7 Step 6 — Tech Tree & Doctrines (`src/sim/tech.js`)
- **6 Parallel Tech Tabs** spanning **2025 → 2045** (5 tiers per branch, ~90–110 techs total):
  1. **Infantry & Special Operations**: Modern Infantry Kits, Exoskeleton/Smart Optics, Urban Warfare, Mountain/Amphibious Gear, Counter-Insurgency.
  2. **Armor & Mechanized**: Composite/Reactive Armor, Active Protection Systems (APS), Autonomous UGVs, Next-Gen MBTs & IFVs.
  3. **Artillery, Missiles & Nuclear**: Precision Guided Munitions, Hypersonic Glide Vehicles, Integrated Air Defense (IADS), Ballistic Deterrence & Nuclear Modernization.
  4. **Air & Drones**: 5th/6th-Gen Stealth Fighters, Loitering Munition Swarms, Loyal Wingman UCAVs, Satellite/ISR Recon.
  5. **Naval & Amphibious**: Aegis/Anti-Ship Missiles, Unmanned Sea Drones, Nuclear Submarines, Rapid Amphibious Assault Craft.
  6. **Industry, Economy & Cyber**: Smart Grids, Automated Manufacturing, Synthetic Oil/Rare Earth Refining, Cyber Warfare & Electronic Intel, Internal Surveillance/Civic Resilience.
- **Parallel Research Slots**: Base `2` slots + up to `4` bonus slots unlocked by National Development, GDP tier, and Research Budget allocation.
- **Ahead-of-Time Penalty**: Researching a tech whose historical/era year exceeds `currentYear` incurs a scaling speed penalty (`1 / (1 + 0.8 * yearsAhead)`).
- **Mutually Exclusive Doctrines** (2 Trees):
  - *Military Doctrine*: Combined Arms Maneuver | Mass Precision Firepower | Asymmetric Drone-Swarm | Deep Territorial Defense.
  - *Economic Doctrine*: Globalized Trade Hub | State Industrial Mobilization | Autarkic Fortress Economy.

### 5.8 Step 7 — Save System (`src/sim/saveLoad.js`)
- **Deterministic Versioned Snapshot (`SaveFormat v1`)**:
  - Header metadata (save name, timestamp, game date, player country tag, screenshot/preview stats, schema version).
  - Full PRNG state, tick counters, Global Tension, Wars, Peace Conferences, Treaties.
  - Dynamic hex arrays (`ownerId`, `controllerId`, `currentPop`, `supplyLevel`, `fortLevel`, `damageLevel`) RLE-compressed & gzipped (typically `< 150 KB`!).
  - Full Districts, Countries, Production Lines, Templates, Armies, Divisions, Active Battleplans, Tech Progress, Leaders, and AI Memory.
- **Persistence Targets**:
  - `IndexedDB` (`NewDawnSaves` DB): Instant `QuickSave` (`F5`), rolling `AutoSave` (monthly/quarterly configurable), and unlimited named save slots.
  - `.ndsave` File Export / Import: Download any slot to local disk or load any `.ndsave` file directly in the browser.

---

## 6. Chunk 3 — Systemic AI Architecture

The AI follows the exact 4-step pipeline from `PLAN.md`, running staggered across ticks (~25 countries/day → full world reassessment every ~7 game days, keeping CPU cost `< 2 ms/tick`):

```mermaid
flowchart LR
    S1["Step 1: Perception\n(src/ai/perception.js)\nReads self + neighbors +\nFog-filtered intel estimates"] --> S2["Step 2: Abstraction\n(src/ai/abstraction.js)\nCompresses into 16 normalized\nStrategic State indices (0..1)"]
    S2 --> S3["Step 3: Utility Brain & FSM\n(src/ai/brain.js)\nSelects Strategic Posture +\nScores discrete actions"]
    S4["Step 4: Leader Personality\n(src/ai/leaders.js)\n6-axis vector + Traits\nmodulate thresholds & weights"] --> S3
    S3 --> Act["Emits Standard Game Commands\n(Identical API to Player UI\n+ Unified Battleplan Engine)"]
```

### Step 1 — Information Retrieval (`src/ai/perception.js`)
- Queries strictly what the nation can know: exact domestic/district/economic/military stats, exact ally stats, and **Fog-filtered intel estimates** of neighbors and global powers (using the same Soft Fog of War estimator as the player — zero omniscient cheating).
- Extracts border adjacency graphs, shared-border power ratios, resource trade dependencies, active diplomatic threats, and rebel hotspots.

### Step 2 — Abstracted Strategic State Vector (`src/ai/abstraction.js`)
Every AI nation compresses its raw perception into a fixed **16-stat normalized vector (`0.0 – 1.0`)**:
1. `economicHealth` (GDP trend, factory utilization)
2. `fiscalStress` (deficit ratio, debt burden)
3. `resourceDeficit` (weighted shortage of Oil/Steel/RareEarths/Energy/Food)
4. `internalFragility` (inverse stability, opposition ideology momentum)
5. `revoltRisk` (max & mean district unrest across territory)
6. `militaryReadiness` (equipment fill ratio, division org, fuel)
7. `manpowerReserve` (available manpower vs active army demand)
8. `borderThreat` (hostile neighbor strength & mobilization on borders)
9. `relativePowerVsRivals` (local power balance vs declared/natural rivals)
10. `allianceSecurity` (combined defensive strength of allies & guarantees)
11. `expansionOpportunity` (weak/isolated/valuable adjacent targets + low coalition risk)
12. `warProgress` (aggregate warscore & frontline momentum if at war)
13. `warExhaustion` (casualty rate, duration, homefront fatigue)
14. `diplomaticIsolation` (sanctions suffered, hostile neighbors, lack of trade partners)
15. `techLag` (average unlocked tech tier vs global top quartile)
16. `globalTension` (current world escalation level)

### Step 3 — Utility Decision Engine & Posture FSM (`src/ai/brain.js`)
- **Strategic Posture State Machine** (with hysteresis to prevent oscillation):
  1. `PEACETIME_GROWTH` — Focus on Civilian Factories, Development, Infrastructure, Trade, Tech.
  2. `DETERRENCE_BUILDUP` — Shift to Military Factories, Forts, Alliances, Defensive Divisions.
  3. `DIPLOMATIC_CONTAINMENT` — Form coalitions, apply Sanctions, Guarantee threatened buffers, Fund Rival Rebels.
  4. `OPPORTUNISTIC_EXPANSION` — Justify claims, stage Armies on target border, launch limited/regional war.
  5. `TOTAL_WAR` — Full War Economy, Aggressive Conscription, Emergency Production, Coordinated Frontline/Spearhead Battleplans.
  6. `REGIME_SURVIVAL` — Suppress revolts, lower taxes or impose Martial Law, seek negotiated ceasefire, prioritize capital defense.
- **Domain Action Scorers**: For each domain (Fiscal/Laws, Construction, Production/Templates, Research, Diplomacy/Covert, War/Peace, Army Battleplans), candidate actions compute:
  $$\text{Score}(a) = \text{BaseUtility}(a, \mathbf{s}) \times \text{PostureMult}(a, P) \times \text{LeaderWeight}(a, \mathbf{L}) + \epsilon_{\text{prng}}$$
  Top-scoring feasible actions emit standard Simulation Commands (the exact same command pipeline the player uses).

### Step 4 — Leader Personalities & Dynamic Succession (`src/ai/leaders.js`)
- **Leader Schema**: `name`, `title`, `ideology`, `age`, `termRemaining`, `traits[2..3]`, and a **6-Axis Personality Vector** (`-1.0` to `+1.0`):
  - `aggression` (expansion appetite vs peaceful coexistence)
  - `pragmatism` (ideological rigidity vs realpolitik alliances/ceasefires)
  - `authoritarianism` (police-state suppression vs concessions/reforms)
  - `militarism` (defense spending & offensive doctrine vs civilian investment)
  - `globalism` (trade/coalitions vs autarky/isolationism)
  - `riskTolerance` (bold spearheads, covert ops, nuclear brinkmanship vs cautious play)
- **Named Traits** (e.g., *Iron Fist*, *Technocrat*, *Irredentist*, *Cautious Diplomat*, *Arms Industrialist*, *Populist Firebrand*, *Spymaster*, *Reformist*): Apply concrete stat bonuses and utility biases visible in the Country Dossier (when intel allows).
- **Dynamic Succession**: Democratic nations hold periodic elections (incumbent loses when `stability`/`economicHealth` is low); Authoritarian regimes face palace coups or succession on leader death/collapse; Civil Wars install revolutionary leaders.
- **Observer / AI Debug Panel**: When enabled in Settings, clicking any AI nation exposes its live 16-stat bar chart, current Posture, Leader Vector, and top 5 considered actions with scores — invaluable for balancing and tuning!

---

## 7. Chunk 4 — Gritty Command-Bunker UI, Audio & Polish

### 7.1 Visual Design Language
- **Color Tokens**:
  - Surface Primary: `#0d1114` (deep bunker slate)
  - Surface Elevated: `#151b20` / `#1c242b` (gunmetal steel panels with `1px solid #2b3640` chamfered/technical borders)
  - Text Primary / Muted: `#d6dce0` / `#7d8a96`
  - Accent Tactical Amber: `#c8a24b` (active orders, warnings, selection)
  - Accent Operational Olive: `#567d64` (positive balance, allies, high supply)
  - Accent Alert Crimson: `#b83a32` (war, deficits, encirclement, revolt danger)
  - Accent Intel Cyan: `#4a8da8` (air/naval/recon/tech highlights)
- **Typography**: Crisp condensed/geometric technical sans (`'Bahnschrift', 'Segoe UI', system-ui, sans-serif`) for headers & dossiers; monospace (`'Cascadia Mono', 'Consolas', monospace`) for all numbers, coordinates, dates, budgets, and combat stats so figures align cleanly without jitter during live ticks.
- **Tactile Gritty Details**: Subtle SVG noise/grain overlay at 3% opacity, thin tactical corner ticks on modal windows, muted metallic/stamp buttons, clean dark scrollbars, and zero cartoonish neon clutter.

### 7.2 HUD & Screen Layout
1. **Main Menu**: Gritty atmospheric map background, **New Campaign** (interactive world map country picker showing nation tier, starting GDP/Population/Military, Ideology, Leader), **Continue Latest**, **Load Save**, **Settings**, **Observer Mode**.
2. **In-Game HUD**:
   - **Top Command Bar**: Selected Nation Flag/Emblem & Leader badge | Treasury/Income, Stability, War Support, Manpower, Political Power, Global Tension | Resource balance strip (Oil/Steel/RareEarths/Energy/Food) | Date/Hour Clock + Pause & Speed `1–5` controls.
   - **Top-Left Action Rail**: Quick-toggle drawers for `Economy & Laws`, `Diplomacy`, `Production & Division Designer`, `Tech & Doctrines`, `Air & Naval`, `Ledger & Intel`, `AI Debug` (if Observer enabled).
   - **Bottom-Left Dossier**: Context-sensitive Hex / District / Country inspector (terrain, population, factories, resources, unrest, fortifications, supply).
   - **Bottom-Center Army Tray**: Army & Theater selector cards, Battleplan drawing toolbar (Frontline, Offensive Arrow, Fallback, Amphibious, Garrison, Execute/Stop, Stance toggle).
   - **Bottom-Right Control Cluster**: 9 Map-Mode tactical buttons (`1–9`), Minimap/World-jump toggle, Alert feed & Event Log ticker.
3. **Settings Screen**: Display (Hex Grid Opacity, Topographic Shading, Label Density, Fog Style), Audio (Master, Tactical SFX, Bunker Ambient sliders), Gameplay (Difficulty: Fair / Veteran / Brutal, Autosave Cadence, Pause on War/Revolt Events), Controls/Hotkeys reference, and **Observer / AI Inspector Toggle**.
4. **Procedural Web Audio (`src/audio/soundEngine.js`)**: Pure Web Audio API synthesis (zero external assets): muted mechanical relay clicks, paper/stamp confirmation thuds, low brass/radio war-declaration alert, distant muffled combat pulse when zoomed into active fronts, and a subtle filtered dark command-bunker ambient bed (all independently mutable).

---

## 8. Step-by-Step Implementation Roadmap & Verification Gates

Every step below corresponds directly to `PLAN.md`. After each step, we rebuild `NewDawn.html`, run automated Node verification checks, and verify the live playable milestone before moving forward.

| Plan Chunk & Step | Primary Modules Built | Playable Milestone & Acceptance Gate |
| --- | --- | --- |
| **Chunk 1, Step 1** *(COMPLETED)* | `data_pipeline/fetch_gis.py`, `bake_world_map.py`, `src/core/hexMath.js`, `binaryCodec.js`, `src/render/*`, `tools/build.mjs` | Open `NewDawn.html` in 1 click → smooth 60+ FPS pan/zoom/cylindrical wrap over real-world Earth `800×400` hex map (`105,784` land hexes) with 14 terrains, NASA/GEBCO DEM + ridged hillshade, connected dual-graph rivers, coastlines, and realistic 2025 hex population (`8.08B`). |
| **Chunk 1, Step 2** *(COMPLETED)* | `data_pipeline/bake_political.py`, `src/sim/politicalState.js`, `labelLayout.js`, `tacticalOverlay.js`, `src/ui/hud.js`, `tests/political.test.mjs` | `171` real countries, `847` immutable Parent Districts, and **dynamic `(districtId, ownerId)` District Slices** that auto-split, auto-merge, and auto-reunify on land border edits while staying immune to wartime occupation; live multi-component country label refitting; 5 map modes (`Political`, `Districts`, `Terrain`, `Population`, `Elevation`); amber slice + cyan split-sibling shader outlines; right-click country focus spotlight; full Border Sandbox (`Annex/Occupy Hex`, `Slice`, `Occupied Frontline`, `Parent District`, `Reset 2025`). |
| **Chunk 2, Step 1** *(NEXT)* | `src/sim/workerEntry.js`, `worldState.js`, `economy.js`, `internalPolitics.js`, `economyPanel.js` | Real-time clock (pause/1×–5×); hex-backed physical industry/development/infrastructure/resources rolling up into dynamic District Slices and national GDP/Treasury/Manpower; slice-level Construction Queue & Laws; slice unrest/loyalty driving live Separatist Revolts and Ideological Civil Wars. |
| **Chunk 2, Step 2** | `src/sim/diplomacy.js`, `diplomacyPanel.js`, Diplomacy map mode | Full country-to-country diplomacy: Relations, Alliances/Coalitions, Guarantees, Trade Deals, Sanctions/Embargoes, Puppets, Lend-Lease, Covert Rebel Funding (visibly raising target District Unrest), War Justification, and Global Tension. |
| **Chunk 2, Step 3** | `src/sim/production.js`, `supply.js`, `combat.js`, `airNaval.js`, `militaryPanel.js`, NATO counters | Equipment production lines, custom Division Designer, training & deployment onto hexes, Supply Network heatmap & encirclement starvation, hex-level Land Combat + Amphibious Landings + Strategic Air/Naval zones & Soft Fog of War. |
| **Chunk 2, Step 4** | `src/sim/battleplan.js`, Battleplan Canvas2D drawing tools, Army tray | Group divisions into Armies; draw Frontlines, Offensive/Spearhead Arrows, Fallback Lines, and Amphibious Plans; toggle execution & stances while retaining seamless manual division micro override. |
| **Chunk 2, Step 5** | `src/sim/peaceConference.js`, `peaceModal.js` | End wars via multi-round War Score Peace Conference (Annex, Puppet, Liberate, Demilitarize, Reparations, Resource Rights, Disarmament) with live map preview, plus mid-war Negotiated Ceasefires. |
| **Chunk 2, Step 6** | `src/sim/tech.js`, `data/tech_tree.json`, `techModal.js` | 6-branch 2025–2045 Tech Tree with parallel Research Slots, ahead-of-time curves, unlocked equipment/missiles/nukes, and mutually exclusive Military & Economic Doctrine trees. |
| **Chunk 2, Step 7** | `src/sim/saveLoad.js`, IndexedDB + `.ndsave` export/import | Deterministic QuickSave/AutoSave/Named Slots + `.ndsave` file export/import preserving exact simulation state, borders, armies, battleplans, and PRNG continuity. |
| **Chunk 3, Step 1** | `src/ai/perception.js`, Observer Intel hooks | Every AI nation retrieves Fog-respecting local, regional, and global telemetry cleanly within performance budget. |
| **Chunk 3, Step 2** | `src/ai/abstraction.js`, `aiDebugPanel.js` | Raw perception compiles into the 16-stat normalized Strategic State Vector, inspectable live per nation in the AI Debug Panel. |
| **Chunk 3, Step 3** | `src/ai/brain.js` | Utility-AI Action Scorer + 6-state Strategic Posture FSM drives autonomous economic, diplomatic, research, production, war, peace, and battleplan behavior across ~160 nations at `< 2 ms/tick`. |
| **Chunk 3, Step 4** | `src/ai/leaders.js`, `data/leader_traits.json` | Named Leaders with 6-axis Personality Vectors, Traits, and dynamic elections/coups visibly differentiate AI nation behavior and playstyle. |
| **Chunk 4, Step 1** | `src/ui/menuScreens.js` | Full Main Menu, interactive World Country Picker, Load/Save browser, Settings Screen (graphics, audio, difficulty, hotkeys, observer mode), and clean campaign start/restart lifecycle. |
| **Chunk 4, Step 2** | `src/ui/styles.css` polish, shader grain/FX pass, `src/audio/soundEngine.js`, final QA pass | Cohesive gritty command-bunker visual polish, procedural Web Audio SFX/ambient, performance profiling across long multi-year runs, and final 1-click `NewDawn.html` release verification. |

---

## 9. Engineering Invariants & Guardrails

1. **Single Source of Truth for Rules**: No gameplay formulas live in UI code. The UI only renders snapshots and dispatches validated Commands to the Simulation Worker.
2. **Zero Cheating / Shared Mechanics**: AI nations pay the same costs, respect the same Soft Fog of War, obey the same supply/combat rules, and use the same Battleplan Engine as the player (difficulty bonuses are purely explicit optional multipliers in Settings).
3. **Budgeted Performance Targets**:
   - Map Rendering: **60 FPS** at 1080p/1440p with all `320,000` hexes (`800×400`) visible.
   - Simulation Speed 5×: **≤ 16 ms** per simulated day (including supply & staggered AI across `171` nations and `~850–1,300` active slices).
   - Startup time from double-clicking `NewDawn.html`: **≤ 2 seconds** from click to interactive map.
   - Standalone `NewDawn.html` size: target **1–4 MB** total (currently `~785 KB` at end of Chunk 1).
4. **Data-Driven Content**: Tech trees, equipment stats, battalion definitions, terrain modifiers, and leader traits reside in structured JSON files under `data/` so balancing never requires untangling engine code.
5. **Always-Playable Milestones**: Never leave `NewDawn.html` broken at the end of a step. Every step updates `NewDawn.html` cleanly and verifies core invariants via automated tests before advancing.
