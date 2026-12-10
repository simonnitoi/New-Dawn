/**
 * New Dawn — Deterministic Baked Map Border & Flag Fixes (Chunk 1)
 * Applies curated hex-to-district border corrections and clears all deprecated IMPASSABLE geoFlags.
 * Updates data/world_hexes.bin.gz and data/world_meta.json.gz cleanly and idempotently.
 *
 * Usage: node data_pipeline/apply_map_fixes.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { MAP_W, TOTAL_HEXES, GEO_FLAG, BINARY_MAGIC } from '../src/core/constants.js';
import { hexToWorld, buildNeighborTable } from '../src/core/hexMath.js';
import { unpackWorldHexes } from '../src/core/binaryCodec.js';
import { PoliticalState } from '../src/sim/politicalState.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');

const IMPASSABLE_BIT = 1 << 9;

// Curated border corrections: [col, row, targetCountryISO, optionalTargetDistrictName]
// Each hex is assigned to optionalTargetDistrictName if given, else the adjacent parent district
// of targetCountryISO with the most shared edges.
const HEX_REASSIGNMENTS = [
  [557, 126, 'UZB'],
  [556, 127, 'UZB'],
  [557, 128, 'UZB'],
  [243, 250, 'PER'],
  [244, 250, 'BRA'],
  [690, 123, 'RUS'],
  [630, 213, 'KHM'],
  [619, 212, 'MMR'],
  [620, 209, 'THA'],
  [449, 286, 'NAM'],
  [570, 145, 'IND', 'Jammu and Kashmir'],
  [571, 146, 'IND', 'Jammu and Kashmir'],
];

function packWorldHexes(world) {
  const n = world.n;
  const totalBytes = 16 + n * (1 + 1 + 2 + 4 + 2 + 2 + 2 + 1 + 1);
  const out = Buffer.allocUnsafe(totalBytes);
  out.writeUInt32LE(BINARY_MAGIC, 0);
  out.writeUInt16LE(world.width, 4);
  out.writeUInt16LE(world.height, 6);
  out.writeUInt32LE(world.version, 8);
  out.writeUInt32LE(0, 12);

  let off = 16;
  const writeTyped = (ta) => {
    const view = Buffer.from(ta.buffer, ta.byteOffset, ta.byteLength);
    view.copy(out, off);
    off += view.byteLength;
  };
  writeTyped(world.terrain);
  writeTyped(world.elevation);
  writeTyped(world.geoFlags);
  writeTyped(world.basePop);
  writeTyped(world.districtId);
  writeTyped(world.seaZoneId);
  writeTyped(world.airRegionId);
  writeTyped(world.resourceType);
  writeTyped(world.resourceRichness);
  return out;
}

function main() {
  const hexPath = path.join(DATA_DIR, 'world_hexes.bin.gz');
  const metaPath = path.join(DATA_DIR, 'world_meta.json.gz');

  const hexRaw = zlib.gunzipSync(fs.readFileSync(hexPath));
  // Make a clean mutable ArrayBuffer copy
  const ab = hexRaw.buffer.slice(hexRaw.byteOffset, hexRaw.byteOffset + hexRaw.byteLength);
  const world = unpackWorldHexes(ab);
  const meta = JSON.parse(zlib.gunzipSync(fs.readFileSync(metaPath)).toString('utf8'));
  const nbrs = buildNeighborTable();

  const countryByIso = new Map(meta.countries.map((c) => [c.iso, c]));
  const countryById = new Map(meta.countries.map((c) => [c.id, c]));
  const districtById = new Map(meta.districts.map((d) => [d.id, d]));

  // Snapshot original districtId before applying swaps (so simultaneous swaps like [243,250]<->[244,250] resolve cleanly)
  const origDistrictId = new Uint16Array(world.districtId);
  const touchedCountryIds = new Set();

  for (const [col, row, targetIso, targetDistName] of HEX_REASSIGNMENTS) {
    const idx = row * MAP_W + col;
    if (world.terrain[idx] < 2) {
      throw new Error(`Target hex [${col},${row}] is not land!`);
    }
    const targetC = countryByIso.get(targetIso);
    if (!targetC) {
      throw new Error(`Unknown target country ISO: ${targetIso}`);
    }

    const oldDid = origDistrictId[idx];
    const oldDist = districtById.get(oldDid);
    const oldCid = oldDist ? oldDist.o : 0;
    if (oldCid === targetC.id && (!targetDistName || (oldDist && oldDist.n === targetDistName))) {
      console.log(`[fix] [${col},${row}] already in ${targetIso}:${oldDid}(${oldDist.n})`);
      continue;
    }

    let bestDid = 0;
    if (targetDistName) {
      const explicit = meta.districts.find((d) => d.o === targetC.id && d.n === targetDistName);
      if (!explicit) {
        throw new Error(`Could not find district "${targetDistName}" in ${targetIso}`);
      }
      bestDid = explicit.id;
    } else {
      // Pick adjacent parent district belonging to targetC with the most shared edges
      const adjCounts = new Map();
      for (let d = 0; d < 6; d++) {
        const n = nbrs[idx * 6 + d];
        if (n < 0) continue;
        const ndid = origDistrictId[n];
        const nd = districtById.get(ndid);
        if (nd && nd.o === targetC.id) {
          adjCounts.set(ndid, (adjCounts.get(ndid) || 0) + 1);
        }
      }

      let bestCnt = -1;
      for (const [did, cnt] of adjCounts.entries()) {
        if (cnt > bestCnt) {
          bestCnt = cnt;
          bestDid = did;
        }
      }
      if (!bestDid) {
        throw new Error(`Hex [${col},${row}] has no adjacent parent district belonging to ${targetIso}`);
      }
    }

    const newDist = districtById.get(bestDid);
    world.districtId[idx] = bestDid;
    if (oldCid > 0) touchedCountryIds.add(oldCid);
    touchedCountryIds.add(targetC.id);
    console.log(
      `[fix] [${col},${row}] ${countryById.get(oldCid)?.iso || 'NONE'}:${oldDid}(${oldDist?.n || '-'}) -> ${targetIso}:${bestDid}(${newDist.n})`
    );
  }

  // Clear ALL IMPASSABLE flag bits (bit 9)
  let clearedImpassable = 0;
  for (let i = 0; i < TOTAL_HEXES; i++) {
    if (world.geoFlags[i] & IMPASSABLE_BIT) {
      world.geoFlags[i] &= ~IMPASSABLE_BIT;
      clearedImpassable++;
    }
  }
  console.log(`[fix] Cleared IMPASSABLE bit on ${clearedImpassable.toLocaleString()} hexes`);

  // Recompute exact district and country aggregates in world_meta.json.gz (circular X mean for antimeridian wrap)
  const distStats = new Map();
  for (const d of meta.districts) {
    distStats.set(d.id, { h: 0, p: 0, cosX: 0, sinX: 0, sy: 0, co: 0, pt: 0 });
  }
  const countryStats = new Map();
  for (const c of meta.countries) {
    countryStats.set(c.id, { h: 0, p: 0 });
  }

  const TWO_PI_OVER_W = (2 * Math.PI) / MAP_W;
  for (let i = 0; i < TOTAL_HEXES; i++) {
    if (world.terrain[i] < 2) continue;
    const did = world.districtId[i];
    const st = distStats.get(did);
    if (!st) continue;
    const col = i % MAP_W;
    const row = Math.floor(i / MAP_W);
    const w = hexToWorld(col, row);
    const pop = world.basePop[i];
    const flags = world.geoFlags[i];

    st.h++;
    st.p += pop;
    const ang = w.x * TWO_PI_OVER_W;
    st.cosX += Math.cos(ang);
    st.sinX += Math.sin(ang);
    st.sy += w.y;
    if (flags & GEO_FLAG.COASTAL) st.co = 1;
    if (flags & GEO_FLAG.PORT) st.pt = 1;

    const d = districtById.get(did);
    const cst = countryStats.get(d.o);
    if (cst) {
      cst.h++;
      cst.p += pop;
    }
  }

  // Prune any districts or countries that were completely annexed (0 remaining hexes)
  const keptDistricts = [];
  for (const d of meta.districts) {
    const st = distStats.get(d.id);
    if (st.h <= 0) {
      console.log(`[fix] Removed emptied district ${d.id} (${d.n})`);
      continue;
    }
    let meanAng = Math.atan2(st.sinX, st.cosX);
    if (meanAng < 0) meanAng += 2 * Math.PI;
    d.h = st.h;
    d.p = st.p;
    d.x = Number((meanAng / TWO_PI_OVER_W).toFixed(2));
    d.y = Number((st.sy / st.h).toFixed(2));
    d.co = st.co;
    d.pt = st.pt;
    keptDistricts.push(d);
  }
  meta.districts = keptDistricts;

  const distCountByCountry = new Map();
  for (const d of meta.districts) {
    distCountByCountry.set(d.o, (distCountByCountry.get(d.o) || 0) + 1);
  }
  const keptCountries = [];
  for (const c of meta.countries) {
    const st = countryStats.get(c.id);
    if (st.h <= 0) {
      console.log(`[fix] Removed completely annexed country ${c.id} (${c.iso}: ${c.n})`);
      touchedCountryIds.delete(c.id);
      continue;
    }
    c.h = st.h;
    c.p = st.p;
    c.d = distCountByCountry.get(c.id) || 0;
    keptCountries.push(c);
  }
  meta.countries = keptCountries;

  // Refresh fitted labels for touched countries so initial baked labels match exact borders
  const pol = new PoliticalState(world, meta);
  for (const cid of touchedCountryIds) pol.dirtyLabelCountries.add(cid);
  pol.flushDirtyLabels();
  for (const cid of touchedCountryIds) {
    const pc = pol.countryById.get(cid);
    const mc = countryById.get(cid);
    if (pc && mc && pc.labels && pc.labels.length > 0) {
      mc.lb = pc.labels.map((l) => ({
        x: Number(l.x.toFixed(2)),
        y: Number(l.y.toFixed(2)),
        a: Number(l.a.toFixed(3)),
        w: Number(l.w.toFixed(2)),
        h: Number(l.h.toFixed(2)),
        t: l.t.slice(),
      }));
      mc.lx = mc.lb[0].x;
      mc.ly = mc.lb[0].y;
      mc.la = mc.lb[0].a;
      mc.lw = mc.lb[0].w;
      mc.lh = mc.lb[0].h;
    }
  }

  // Write updated gzipped world_hexes.bin.gz and world_meta.json.gz
  const packedBin = packWorldHexes(world);
  const gzBin = zlib.gzipSync(packedBin, { level: 9 });
  fs.writeFileSync(hexPath, gzBin);

  const metaJson = Buffer.from(JSON.stringify(meta), 'utf8');
  const gzMeta = zlib.gzipSync(metaJson, { level: 9 });
  fs.writeFileSync(metaPath, gzMeta);

  console.log(`[fix] Wrote world_hexes.bin.gz (${gzBin.length.toLocaleString()} bytes) & world_meta.json.gz (${gzMeta.length.toLocaleString()} bytes)`);
}

main();
