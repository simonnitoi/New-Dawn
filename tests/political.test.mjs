import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { TOTAL_HEXES } from '../src/core/constants.js';
import { unpackWorldHexes } from '../src/core/binaryCodec.js';
import { PoliticalState } from '../src/sim/politicalState.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const hexRaw = zlib.gunzipSync(fs.readFileSync(path.join(root, 'data', 'world_hexes.bin.gz')));
const world = unpackWorldHexes(hexRaw.buffer.slice(hexRaw.byteOffset, hexRaw.byteOffset + hexRaw.byteLength));
const meta = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(root, 'data', 'world_meta.json.gz'))).toString('utf8'));

const pol = new PoliticalState(world, meta);

// 1. Land vs Water invariants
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

// 2. Water hexes strictly reject border edits
assert.equal(pol.setHexOwner(firstWater, 1), false);
assert.equal(pol.setHexController(firstWater, 1), false);
assert.equal(pol.ownerId[firstWater], 0);
assert.equal(pol.controllerId[firstWater], 0);

// 3. Wartime occupation (controller != owner) & fixed district immutability
const origOwner = pol.ownerId[firstLand];
const origDist = world.districtId[firstLand];
const otherCid = origOwner === 1 ? 2 : 1;
assert.equal(pol.setHexController(firstLand, otherCid), true);
assert.equal(pol.ownerId[firstLand], origOwner);
assert.equal(pol.controllerId[firstLand], otherCid);
assert.equal(world.districtId[firstLand], origDist);
assert.equal(pol.getHexInfo(firstLand).isOccupied, true);

// 4. Whole-district annexation (peace treaty transfer)
const targetDist = pol.districts.find((d) => d.ownerId !== otherCid && d.hexCount >= 10);
assert.ok(targetDist);
const prevOwnerObj = pol.countryById.get(targetDist.ownerId);
const newOwnerObj = pol.countryById.get(otherCid);
const prevHexes = prevOwnerObj.hexCount;
const newHexes = newOwnerObj.hexCount;

assert.equal(pol.transferDistrict(targetDist.id, otherCid), true);
assert.equal(targetDist.ownerId, otherCid);
assert.equal(prevOwnerObj.hexCount, prevHexes - targetDist.hexCount);
assert.equal(newOwnerObj.hexCount, newHexes + targetDist.hexCount);
for (const idx of targetDist.hexes) {
  assert.equal(pol.ownerId[idx], otherCid);
  assert.equal(pol.controllerId[idx], otherCid);
  assert.equal(world.districtId[idx], targetDist.id); // Fixed district never changes!
}

// 5. Dynamic country label refitting when territory grows or shrinks
const aut = pol.countries.find((c) => c.iso === 'AUT');
const deu = pol.countries.find((c) => c.iso === 'DEU');
const bav = pol.districts.find((d) => d.name === 'Bavaria');
assert.ok(aut && deu && bav);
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

// 6. Reset restores exact initial borders & initial labels
pol.resetBorders();
assert.equal(pol.ownerId[firstLand], origOwner);
assert.equal(pol.controllerId[firstLand], origOwner);
assert.equal(targetDist.ownerId, targetDist.initialOwnerId);
assert.equal(aut.labelW, autInitW);
assert.equal(aut.labelX, autInitX);

console.log(`[PASS] politicalState tests passed (${pol.countries.length} countries, ${pol.districts.length} districts, ${landHexes} land, ${waterHexes} water)`);
