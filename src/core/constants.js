/**
 * New Dawn — Shared Core Constants & Enums
 * Single source of truth for map dimensions, projection bounds, terrains, and bitflags.
 */

export const MAP_W = 600;
export const MAP_H = 300;
export const TOTAL_HEXES = MAP_W * MAP_H;

// Pointy-top hex geometry where horizontal center-to-center spacing = 1.0
export const SQRT3 = Math.sqrt(3);
export const HEX_DX = 1.0;
export const HEX_R = 1.0 / SQRT3;          // Center-to-vertex radius (~0.57735)
export const HEX_DY = 1.5 * HEX_R;         // Vertical row spacing = sqrt(3)/2 (~0.8660254)
export const WORLD_W = MAP_W * HEX_DX;     // 400.0
export const WORLD_H = (MAP_H - 1) * HEX_DY + 2.0 * HEX_R;

// Miller Cylindrical projection bounds tuned so 400x200 equilateral hexes are ~1:1 isotropic
export const LAT_NORTH = 75.0;             // Includes Iceland, Norway, Alaska, Murmansk, S/Central Greenland
export const LAT_SOUTH = -56.2;            // Includes Cape Horn, Falklands, New Zealand, Tasmania
export const LON_WEST = -180.0;
export const LON_EAST = 180.0;

// Terrain IDs (14 types)
export const TERRAIN = Object.freeze({
  DEEP_OCEAN: 0,
  COASTAL_SEA: 1,
  PLAINS: 2,
  FARMLAND: 3,
  FOREST: 4,
  BOREAL: 5,
  JUNGLE: 6,
  HILLS: 7,
  MOUNTAINS: 8,
  ALPINE: 9,
  DESERT: 10,
  TUNDRA: 11,
  MARSH: 12,
  URBAN: 13,
});

export const TERRAIN_INFO = Object.freeze([
  { id: 0,  name: 'Deep Ocean',       land: false, moveCost: 1.0, defBonus: 0.00, supplyPen: 0.00, color: '#0b1620' },
  { id: 1,  name: 'Coastal Sea',      land: false, moveCost: 1.0, defBonus: 0.00, supplyPen: 0.00, color: '#132738' },
  { id: 2,  name: 'Plains',           land: true,  moveCost: 1.0, defBonus: 0.00, supplyPen: 0.00, color: '#525f48' },
  { id: 3,  name: 'Farmland',         land: true,  moveCost: 1.0, defBonus: 0.00, supplyPen: 0.00, color: '#646e48' },
  { id: 4,  name: 'Forest',           land: true,  moveCost: 1.4, defBonus: 0.20, supplyPen: 0.05, color: '#354837' },
  { id: 5,  name: 'Boreal / Taiga',   land: true,  moveCost: 1.5, defBonus: 0.15, supplyPen: 0.15, color: '#2b3e37' },
  { id: 6,  name: 'Jungle',           land: true,  moveCost: 2.0, defBonus: 0.30, supplyPen: 0.25, color: '#243d28' },
  { id: 7,  name: 'Hills',            land: true,  moveCost: 1.5, defBonus: 0.25, supplyPen: 0.10, color: '#615a48' },
  { id: 8,  name: 'Mountains',        land: true,  moveCost: 2.5, defBonus: 0.50, supplyPen: 0.30, color: '#524e4a' },
  { id: 9,  name: 'High Alpine',      land: true,  moveCost: 99,  defBonus: 0.70, supplyPen: 0.60, color: '#787e83' },
  { id: 10, name: 'Desert',           land: true,  moveCost: 1.5, defBonus: -0.05, supplyPen: 0.30, color: '#847355' },
  { id: 11, name: 'Tundra / Arctic',  land: true,  moveCost: 2.0, defBonus: 0.10, supplyPen: 0.35, color: '#657074' },
  { id: 12, name: 'Marsh / Wetland',  land: true,  moveCost: 1.9, defBonus: 0.20, supplyPen: 0.20, color: '#3c4d45' },
  { id: 13, name: 'Urban Metropolis', land: true,  moveCost: 1.2, defBonus: 0.45, supplyPen: -0.15, color: '#62666c' },
]);

// geoFlags bitmask (Uint16 per hex)
export const GEO_FLAG = Object.freeze({
  RIVER_E:     1 << 0,
  RIVER_SE:    1 << 1,
  RIVER_SW:    1 << 2,
  RIVER_W:     1 << 3,
  RIVER_NW:    1 << 4,
  RIVER_NE:    1 << 5,
  RIVER_MASK:  0x3F,
  COASTAL:     1 << 6,
  PORT:        1 << 7,
  STRAIT:      1 << 8,
  IMPASSABLE:  1 << 9,
  MAJOR_CITY:  1 << 10,
  LAKE:        1 << 11,
});

// Map Modes (Step 1 ships Terrain + Population + Elevation; Step 2+ unlock Political/District/etc.)
export const MAP_MODE = Object.freeze({
  TERRAIN: 0,
  POPULATION: 1,
  ELEVATION: 2,
  POLITICAL: 3,
});

export const BINARY_MAGIC = 0x4E444D31; // "NDM1" (New Dawn Map v1)
