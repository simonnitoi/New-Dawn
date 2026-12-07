/**
 * New Dawn — Hex Grid Geometry, Cylindrical Wraparound, Neighbors & Miller Projection
 * Pointy-top, odd-r offset coordinates (col: 0..399, row: 0..199).
 */

import {
  MAP_W,
  MAP_H,
  TOTAL_HEXES,
  HEX_DX,
  HEX_DY,
  HEX_R,
  SQRT3,
  LAT_NORTH,
  LAT_SOUTH,
} from './constants.js';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function millerY(latDeg) {
  const phi = latDeg * DEG2RAD;
  return 1.25 * Math.log(Math.tan(Math.PI * 0.25 + 0.4 * phi));
}

export function invMillerY(y) {
  return (2.5 * Math.atan(Math.exp(0.8 * y)) - 0.625 * Math.PI) * RAD2DEG;
}

const Y_NORTH = millerY(LAT_NORTH);
const Y_SOUTH = millerY(LAT_SOUTH);
const Y_SPAN = Y_NORTH - Y_SOUTH;

/** Wrap column index horizontally across the cylindrical map. */
export function wrapCol(col) {
  const m = col % MAP_W;
  return m < 0 ? m + MAP_W : m;
}

/** Convert (col, row) to flat hex index, or -1 if row is out of vertical bounds. */
export function hexIndex(col, row) {
  if (row < 0 || row >= MAP_H) return -1;
  return row * MAP_W + wrapCol(col);
}

/** Convert flat index back to { col, row }. */
export function indexToColRow(idx) {
  const row = (idx / MAP_W) | 0;
  const col = idx - row * MAP_W;
  return { col, row };
}

/** World Cartesian center of hex (col, row). */
export function hexToWorld(col, row) {
  return {
    x: col + (row & 1) * 0.5 + 0.5,
    y: row * HEX_DY + HEX_R,
  };
}

/** Geographic (lat, lon) in degrees of hex center (col, row). */
export function hexToLatLon(col, row) {
  const xFrac = (col + (row & 1) * 0.5 + 0.5) / MAP_W;
  const lon = -180.0 + xFrac * 360.0;
  const yFrac = (row + 0.5) / MAP_H;
  const my = Y_NORTH - yFrac * Y_SPAN;
  const lat = invMillerY(my);
  return { lat, lon };
}

/** Convert geographic (lat, lon) in degrees to nearest hex { col, row, idx }. */
export function latLonToHex(lat, lon) {
  const normLon = ((((lon + 180) % 360) + 360) % 360) / 360;
  const my = millerY(Math.max(LAT_SOUTH, Math.min(LAT_NORTH, lat)));
  const yFrac = (Y_NORTH - my) / Y_SPAN;
  const wx = normLon * MAP_W;
  const wy = yFrac * MAP_H * HEX_DY;
  return worldToHex(wx, wy);
}

/**
 * Exact analytical world (wx, wy) -> nearest pointy-top odd-r hex { col, row, idx }.
 * Matches the GLSL fragment shader math identically.
 */
export function worldToHex(wx, wy) {
  // Shift so hex (0,0) center is at (0.5, HEX_R)
  const px = wx - 0.5;
  const py = wy - HEX_R;

  // Pointy-top axial coordinates (size R = 1/sqrt(3)):
  // q_f = (sqrt(3)/3 * px - 1/3 * py) / R = px - (1/sqrt(3)) * py
  // r_f = (2/3 * py) / R = (2 / sqrt(3)) * py
  const qf = px - py / SQRT3;
  const rf = (2.0 / SQRT3) * py;
  const sf = -qf - rf;

  let q = Math.round(qf);
  let r = Math.round(rf);
  const s = Math.round(sf);

  const qDiff = Math.abs(q - qf);
  const rDiff = Math.abs(r - rf);
  const sDiff = Math.abs(s - sf);

  if (qDiff > rDiff && qDiff > sDiff) {
    q = -r - s;
  } else if (rDiff > sDiff) {
    r = -q - s;
  }

  // Axial (q, r) -> odd-r offset (col, row)
  const row = r;
  const col = q + ((r - (r & 1)) >> 1);
  if (row < 0 || row >= MAP_H) {
    return { col: wrapCol(col), row, idx: -1 };
  }
  const wCol = wrapCol(col);
  return { col: wCol, row, idx: row * MAP_W + wCol };
}

// Clockwise neighbor offsets [E, SE, SW, W, NW, NE] for even and odd rows
const EVEN_DIRS = [
  [+1,  0], // 0: E
  [ 0, +1], // 1: SE
  [-1, +1], // 2: SW
  [-1,  0], // 3: W
  [-1, -1], // 4: NW
  [ 0, -1], // 5: NE
];

const ODD_DIRS = [
  [+1,  0], // 0: E
  [+1, +1], // 1: SE
  [ 0, +1], // 2: SW
  [-1,  0], // 3: W
  [ 0, -1], // 4: NW
  [+1, -1], // 5: NE
];

/** Precompute flat Int32Array(TOTAL_HEXES * 6) of clockwise neighbors [E, SE, SW, W, NW, NE]. */
export function buildNeighborTable() {
  const table = new Int32Array(TOTAL_HEXES * 6);
  for (let row = 0; row < MAP_H; row++) {
    const dirs = (row & 1) ? ODD_DIRS : EVEN_DIRS;
    const rowBase = row * MAP_W;
    for (let col = 0; col < MAP_W; col++) {
      const base = (rowBase + col) * 6;
      for (let d = 0; d < 6; d++) {
        const nr = row + dirs[d][1];
        if (nr < 0 || nr >= MAP_H) {
          table[base + d] = -1;
        } else {
          table[base + d] = nr * MAP_W + wrapCol(col + dirs[d][0]);
        }
      }
    }
  }
  return table;
}

/** Odd-r offset -> axial (q, r). */
export function offsetToAxial(col, row) {
  const q = col - ((row - (row & 1)) >> 1);
  return { q, r: row };
}

function axialDistance(q1, r1, q2, r2) {
  const dq = q1 - q2;
  const dr = r1 - r2;
  return (Math.abs(dq) + Math.abs(dq + dr) + Math.abs(dr)) * 0.5;
}

/** Shortest hex step distance on the cylindrical wrapped globe. */
export function hexDistance(col1, row1, col2, row2) {
  const a1 = offsetToAxial(col1, row1);
  const a2 = offsetToAxial(col2, row2);
  const d0 = axialDistance(a1.q, a1.r, a2.q, a2.r);
  const dPlus = axialDistance(a1.q, a1.r, a2.q + MAP_W, a2.r);
  const dMinus = axialDistance(a1.q, a1.r, a2.q - MAP_W, a2.r);
  return Math.min(d0, dPlus, dMinus);
}

/** Approximate km width of one hex at a given latitude. */
export function hexWidthKm(latDeg) {
  const eqCircKm = 40075.017;
  return (eqCircKm / MAP_W) * Math.cos(latDeg * DEG2RAD);
}

export { HEX_DX, HEX_DY, HEX_R };
