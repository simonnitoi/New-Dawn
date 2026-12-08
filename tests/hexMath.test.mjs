import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MAP_W, MAP_H, TOTAL_HEXES, TERRAIN } from '../src/core/constants.js';
import {
  wrapCol,
  hexIndex,
  indexToColRow,
  hexToWorld,
  worldToHex,
  hexToLatLon,
  latLonToHex,
  buildNeighborTable,
  hexDistance,
} from '../src/core/hexMath.js';
import { unpackWorldHexes } from '../src/core/binaryCodec.js';
import { SeededRNG } from '../src/core/prng.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

// 1. Wraparound & indexing
assert.equal(wrapCol(0), 0);
assert.equal(wrapCol(-1), MAP_W - 1);
assert.equal(wrapCol(MAP_W), 0);
assert.equal(wrapCol(-MAP_W - 5), MAP_W - 5);
assert.equal(hexIndex(0, -1), -1);
assert.equal(hexIndex(0, MAP_H), -1);
assert.deepEqual(indexToColRow(hexIndex(MAP_W - 1, MAP_H - 1)), { col: MAP_W - 1, row: MAP_H - 1 });

// 2. Round-trip hexToWorld -> worldToHex across the entire grid
for (let r = 0; r < MAP_H; r += 7) {
  for (let c = 0; c < MAP_W; c += 13) {
    const { x, y } = hexToWorld(c, r);
    const hit = worldToHex(x, y);
    assert.equal(hit.col, c, `col mismatch at (${c},${r})`);
    assert.equal(hit.row, r, `row mismatch at (${c},${r})`);
    assert.equal(hit.idx, r * MAP_W + c);
  }
}

// 3. Cylindrical wrap in worldToHex
const westHit = worldToHex(-0.4, hexToWorld(0, 10).y);
assert.equal(westHit.col, MAP_W - 1);
assert.equal(westHit.row, 10);

// 4. Neighbor symmetry & wraparound across antimeridian
const nbrs = buildNeighborTable();
assert.equal(nbrs.length, TOTAL_HEXES * 6);
for (let idx = 0; idx < TOTAL_HEXES; idx += 37) {
  for (let d = 0; d < 6; d++) {
    const n = nbrs[idx * 6 + d];
    if (n !== -1) {
      const opp = (d + 3) % 6;
      assert.equal(nbrs[n * 6 + opp], idx, `Neighbor symmetry broken at idx=${idx} dir=${d}`);
    }
  }
}
// East neighbor of col MAP_W-1 on row 50 must be col 0 on row 50
assert.equal(nbrs[(50 * MAP_W + (MAP_W - 1)) * 6 + 0], 50 * MAP_W + 0);
assert.equal(nbrs[(50 * MAP_W + 0) * 6 + 3], 50 * MAP_W + (MAP_W - 1));

// 5. Cylindrical shortest hexDistance
assert.equal(hexDistance(0, 50, MAP_W - 1, 50), 1);
assert.equal(hexDistance(2, 50, MAP_W - 2, 50), 4);
assert.equal(hexDistance(100, 100, 100, 100), 0);

// 6. Miller projection round-trip
for (const [lat, lon] of [[51.5, -0.1], [35.68, 139.75], [-33.86, 151.2], [0, 0], [65, -170]]) {
  const h = latLonToHex(lat, lon);
  assert.ok(h.idx >= 0);
  const back = hexToLatLon(h.col, h.row);
  assert.ok(Math.abs(back.lat - lat) < 1.2, `lat drift too large for ${lat}: ${back.lat}`);
  const dlon = Math.min(Math.abs(back.lon - lon), 360 - Math.abs(back.lon - lon));
  assert.ok(dlon < 1.2, `lon drift too large for ${lon}: ${back.lon}`);
}

// 7. Binary codec unpack of real baked world_hexes.bin.gz
const gz = fs.readFileSync(path.join(root, 'data', 'world_hexes.bin.gz'));
const raw = zlib.gunzipSync(gz);
const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
const map = unpackWorldHexes(ab);
assert.equal(map.width, MAP_W);
assert.equal(map.height, MAP_H);
assert.equal(map.terrain.length, TOTAL_HEXES);
let land = 0;
let popSum = 0n;
for (let i = 0; i < TOTAL_HEXES; i++) {
  if (map.terrain[i] >= TERRAIN.PLAINS) land++;
  popSum += BigInt(map.basePop[i]);
}
assert.ok(land > 90000 && land < 125000, `Unexpected land hex count ${land}`);
assert.ok(popSum > 7_500_000_000n && popSum < 8_600_000_000n, `Unexpected global pop ${popSum}`);

// 8. PRNG determinism
const r1 = new SeededRNG(42);
const r2 = new SeededRNG(42);
for (let i = 0; i < 50; i++) assert.equal(r1.next(), r2.next());

console.log(`[PASS] hexMath & binaryCodec tests passed (land=${land}, pop=${popSum.toLocaleString()})`);
