import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { TOTAL_HEXES } from '../src/core/constants.js';
import { unpackWorldHexes } from '../src/core/binaryCodec.js';
import { PoliticalState, makeSliceKey, splitSliceKey } from '../src/sim/politicalState.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const hexRaw = zlib.gunzipSync(fs.readFileSync(path.join(root, 'data', 'world_hexes.bin.gz')));
const world = unpackWorldHexes(hexRaw.buffer.slice(hexRaw.byteOffset, hexRaw.byteOffset + hexRaw.byteLength));
const meta = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(root, 'data', 'world_meta.json.gz'))).toString('utf8'));

const pol = new PoliticalState(world, meta);

function assertGlobalInvariants(label) {
  let totalSliceHexes = 0;
  let totalSlicePop = 0;
  let splitCount = 0;
  for (const d of pol.districts) {
    assert.ok(d.sliceKeys.length >= 1, `${label}: district ${d.name} has no slices`);
    if (d.sliceKeys.length > 1) {
      splitCount++;
      assert.equal(d.isSplit, true, `${label}: district ${d.name} isSplit mismatch`);
      assert.equal(d.soleOwnerId, 0, `${label}: split district ${d.name} should have soleOwnerId=0`);
    } else {
      assert.equal(d.isSplit, false, `${label}: intact district ${d.name} isSplit mismatch`);
      assert.ok(d.soleOwnerId > 0, `${label}: intact district ${d.name} missing soleOwnerId`);
    }
    let dHexes = 0;
    let dPop = 0;
    const seenOwners = new Set();
    for (const key of d.sliceKeys) {
      const s = pol.slices.get(key);
      assert.ok(s, `${label}: missing slice for key ${key}`);
      assert.equal(s.districtId, d.id);
      assert.ok(!seenOwners.has(s.ownerId), `${label}: duplicate slice for (${d.id}, ${s.ownerId})`);
      seenOwners.add(s.ownerId);
      dHexes += s.hexCount;
      dPop += s.population;
      assert.equal(s.controlledHexCount + s.occupiedHexCount, s.hexCount);
    }
    assert.equal(dHexes, d.hexCount, `${label}: slice hex sum mismatch in ${d.name}`);
    assert.equal(dPop, d.population, `${label}: slice pop sum mismatch in ${d.name}`);
    totalSliceHexes += dHexes;
    totalSlicePop += dPop;
  }
  assert.equal(pol.splitDistrictCount, splitCount, `${label}: splitDistrictCount mismatch`);

  let sumCountryHexes = 0;
  let sumCountrySlices = 0;
  for (const c of pol.countries) {
    assert.equal(c.sliceCount, c.sliceKeys.size, `${label}: country ${c.iso} sliceCount mismatch`);
    assert.equal(c.fullDistrictCount + c.splitSliceCount, c.sliceCount, `${label}: country ${c.iso} full+split mismatch`);
    sumCountryHexes += c.hexCount;
    sumCountrySlices += c.sliceCount;
  }
  assert.equal(sumCountryHexes, totalSliceHexes, `${label}: country vs slice hex total mismatch`);
  assert.equal(sumCountrySlices, pol.slices.size, `${label}: country vs map slice count mismatch`);
}

// 0. Slice key encode/decode round-trip
{
  const k = makeSliceKey(847, 171);
  const dec = splitSliceKey(k);
  assert.equal(dec.districtId, 847);
  assert.equal(dec.ownerId, 171);
}

// 1. Land vs Water & Initial Unified Slice invariants
let landHexes = 0;
let waterHexes = 0;
let firstLand = -1;
let firstWater = -1;
for (let i = 0; i < TOTAL_HEXES; i++) {
  if (world.terrain[i] >= 2) {
    landHexes++;
    if (firstLand < 0) firstLand = i;
    assert.ok(world.districtId[i] > 0, `Land hex ${i} missing districtId`);
    assert.ok(pol.ownerId[i] > 0, `Land hex ${i} missing ownerId`);
    assert.equal(pol.controllerId[i], pol.ownerId[i]);
  } else {
    waterHexes++;
    if (firstWater < 0) firstWater = i;
    assert.equal(world.districtId[i], 0, `Water hex ${i} has non-zero districtId`);
    assert.equal(pol.ownerId[i], 0, `Water hex ${i} has non-zero ownerId`);
    assert.equal(pol.controllerId[i], 0, `Water hex ${i} has non-zero controllerId`);
  }
}

assert.ok(pol.countries.length >= 150 && pol.countries.length <= 190);
assert.ok(pol.districts.length >= 750 && pol.districts.length <= 1200);
assert.equal(pol.slices.size, pol.districts.length);
assert.equal(pol.splitDistrictCount, 0);
assertGlobalInvariants('initial');

// 2. Water hexes strictly reject border edits
assert.equal(pol.setHexOwner(firstWater, 1), false);
assert.equal(pol.setHexController(firstWater, 1), false);
assert.equal(pol.transferHexes([firstWater], 1), 0);
assert.equal(pol.occupyHexes([firstWater], 1), 0);
assert.equal(pol.ownerId[firstWater], 0);
assert.equal(pol.controllerId[firstWater], 0);

// 3. Wartime occupation NEVER splits or dissolves slices; updates occupation counters accurately
const deu = pol.countries.find((c) => c.iso === 'DEU');
const fra = pol.countries.find((c) => c.iso === 'FRA');
const aut = pol.countries.find((c) => c.iso === 'AUT');
const bav = pol.districts.find((d) => d.name === 'Bavaria');
assert.ok(deu && fra && aut && bav && bav.hexCount >= 20);

const bavSliceInit = pol.getSlice(bav.id, deu.id);
assert.ok(bavSliceInit && bavSliceInit.isFullDistrict);
const halfCount = Math.floor(bav.hexCount / 2);
const bavOccBatch = Array.from(bav.hexes.slice(0, halfCount));
assert.equal(pol.occupyHexes(bavOccBatch, fra.id), halfCount);
assert.equal(bav.isSplit, false, 'Wartime occupation must NOT split parent district');
assert.equal(pol.slices.size, pol.districts.length);
assert.equal(pol.splitDistrictCount, 0);
assert.equal(bavSliceInit.occupiedHexCount, halfCount);
assert.equal(bavSliceInit.controlledHexCount, bav.hexCount - halfCount);
assert.equal(pol.getHexInfo(bav.hexes[0]).isOccupied, true);
assertGlobalInvariants('after-occupation');

// Liberate back to DEU
assert.equal(pol.occupyHexes(bavOccBatch, deu.id), halfCount);
assert.equal(bavSliceInit.occupiedHexCount, 0);
assert.equal(bavSliceInit.controlledPop, bavSliceInit.population);

// 4. Dynamic Split via single-hex annexation + Automatic Merge on further annexation
const initSlices = pol.slices.size;
assert.equal(pol.setHexOwner(bav.hexes[0], fra.id), true);
assert.equal(bav.isSplit, true);
assert.equal(bav.soleOwnerId, 0);
assert.equal(pol.splitDistrictCount, 1);
assert.equal(pol.slices.size, initSlices + 1);

const fraSliceRef = pol.getSlice(bav.id, fra.id);
const deuSliceRef = pol.getSlice(bav.id, deu.id);
assert.ok(fraSliceRef && deuSliceRef);
assert.equal(fraSliceRef.hexCount, 1);
assert.equal(deuSliceRef.hexCount, bav.hexCount - 1);
assert.equal(fraSliceRef.isFullDistrict, false);
assert.equal(deuSliceRef.isFullDistrict, false);
assert.equal(fraSliceRef.displayName, 'Bavaria (FRA)');
assert.equal(deuSliceRef.displayName, 'Bavaria (DEU)');
assert.equal(fra.splitSliceCount, 1);
assert.equal(deu.splitSliceCount, 1);
assertGlobalInvariants('after-split-1');

// Annex 5 more hexes of Bavaria to FRA (including non-adjacent indices): must MERGE into existing fraSliceRef
const mergeBatch = [bav.hexes[1], bav.hexes[2], bav.hexes[5], bav.hexes[8], bav.hexes[11]];
assert.equal(pol.transferHexes(mergeBatch, fra.id), 5);
assert.equal(pol.slices.size, initSlices + 1, 'Additional hexes in same parent district must merge, not create a new slice');
assert.equal(bav.sliceKeys.length, 2);
assert.equal(pol.getSlice(bav.id, fra.id), fraSliceRef, 'Merged slice must preserve object identity');
assert.equal(fraSliceRef.hexCount, 6);
assert.equal(deuSliceRef.hexCount, bav.hexCount - 6);
assertGlobalInvariants('after-merge-into-fra');

// 5. Three-way split + transferSlice auto-merge + reunification
const autBatch = [bav.hexes[12], bav.hexes[13], bav.hexes[14], bav.hexes[15]];
assert.equal(pol.transferHexes(autBatch, aut.id), 4);
assert.equal(bav.sliceKeys.length, 3);
assert.equal(pol.slices.size, initSlices + 2);
assert.equal(pol.splitDistrictCount, 1);
const autSlice = pol.getSlice(bav.id, aut.id);
assert.ok(autSlice && autSlice.hexCount === 4);
assertGlobalInvariants('after-3way-split');

// Transfer AUT slice to FRA -> AUT slice dissolves, hexes merge into FRA slice
assert.equal(pol.transferSlice(autSlice.key, fra.id), true);
assert.equal(pol.getSlice(bav.id, aut.id), null);
assert.equal(pol.getSlice(bav.id, fra.id), fraSliceRef);
assert.equal(fraSliceRef.hexCount, 10);
assert.equal(bav.sliceKeys.length, 2);
assert.equal(pol.slices.size, initSlices + 1);
assertGlobalInvariants('after-slice-transfer-merge');

// Transfer FRA slice back to DEU -> Bavaria reunifies cleanly
assert.equal(pol.transferSlice(fraSliceRef.key, deu.id), true);
assert.equal(pol.getSlice(bav.id, fra.id), null);
assert.equal(bav.isSplit, false);
assert.equal(bav.soleOwnerId, deu.id);
assert.equal(deuSliceRef.isFullDistrict, true);
assert.equal(deuSliceRef.displayName, 'Bavaria');
assert.equal(deuSliceRef.hexCount, bav.hexCount);
assert.equal(pol.slices.size, initSlices);
assert.equal(pol.splitDistrictCount, 0);
assert.equal(fra.splitSliceCount, 0);
assert.equal(deu.splitSliceCount, 0);
assertGlobalInvariants('after-reunification');

// 6. annexOccupiedBy converts drawn frontline into legal split slices
assert.equal(pol.occupyHexes(bavOccBatch, aut.id), halfCount);
assert.equal(bav.isSplit, false);
assert.equal(pol.annexOccupiedBy(aut.id), halfCount);
assert.equal(bav.isSplit, true);
assert.equal(pol.splitDistrictCount, 1);
assert.equal(pol.getSlice(bav.id, aut.id).hexCount, halfCount);
assert.equal(pol.getSlice(bav.id, aut.id).occupiedHexCount, 0);
assertGlobalInvariants('after-annex-occupied');

// 7. Whole-district annexation auto-reunifies an already split parent district
assert.equal(pol.transferDistrict(bav.id, fra.id), true);
assert.equal(bav.isSplit, false);
assert.equal(bav.soleOwnerId, fra.id);
assert.equal(pol.slices.size, initSlices);
assert.equal(pol.splitDistrictCount, 0);
assert.equal(pol.getSlice(bav.id, fra.id).isFullDistrict, true);
assert.equal(pol.getSlice(bav.id, fra.id).displayName, 'Bavaria');
for (const idx of bav.hexes) {
  assert.equal(pol.ownerId[idx], fra.id);
  assert.equal(pol.controllerId[idx], fra.id);
  assert.equal(world.districtId[idx], bav.id); // Fixed parent district never changes!
}
assertGlobalInvariants('after-whole-district-transfer');

// 8. Dynamic country label refitting when territory grows or shrinks
pol.resetBorders();
const autInitW = aut.labelW;
const autInitX = aut.labelX;
const deuInitY = deu.labelY;

pol.occupyDistrict(bav.id, aut.id);
assert.ok(pol.dirtyLabelCountries.has(aut.id) && pol.dirtyLabelCountries.has(deu.id));
const updatedLabels = pol.flushDirtyLabels();
assert.ok(updatedLabels.length >= 2);
assert.ok(aut.labelW > autInitW * 1.15, `Expected AUT label to grow after taking Bavaria: ${autInitW} -> ${aut.labelW}`);
assert.ok(aut.labelX < autInitX, `Expected AUT label to shift west toward Bavaria: ${autInitX} -> ${aut.labelX}`);
assert.ok(deu.labelY < deuInitY, `Expected DEU label to shift north after losing Bavaria: ${deuInitY} -> ${deu.labelY}`);

// 9. Reset restores exact initial borders, unified slices & initial labels
pol.resetBorders();
assert.equal(pol.slices.size, pol.districts.length);
assert.equal(pol.splitDistrictCount, 0);
assert.equal(bav.soleOwnerId, bav.initialOwnerId);
assert.equal(aut.labelW, autInitW);
assert.equal(aut.labelX, autInitX);
assertGlobalInvariants('after-reset');

console.log(
  `[PASS] politicalState & dynamic slice tests passed (${pol.countries.length} countries, ${pol.districts.length} parent districts, ${landHexes} land, ${waterHexes} water)`
);
