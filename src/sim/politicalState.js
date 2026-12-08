/**
 * New Dawn — Political State Manager (Countries with Changeable Land Borders & Fixed Districts)
 * Enforces the Chunk 1 Step 2 invariants:
 *   - Districts are FIXED administrative groupings of land hexes (0 on water).
 *   - Country borders (ownerId & wartime controllerId) are CHANGEABLE, ONLY on land.
 */

import { TOTAL_HEXES } from '../core/constants.js';
import { LabelLayoutEngine, buildLabelVariants } from './labelLayout.js';

function cloneLabels(list) {
  return list.map((l) => ({ x: l.x, y: l.y, a: l.a, w: l.w, h: l.h, t: l.t.slice() }));
}

export class PoliticalState {
  constructor(world, meta) {
    this.world = world;
    this.labelEngine = new LabelLayoutEngine();
    this.dirtyLabelCountries = new Set();

    this.countries = meta.countries.map((c) => {
      const initLabels = Array.isArray(c.lb) && c.lb.length > 0
        ? c.lb.map((l) => ({ x: l.x, y: l.y, a: l.a || 0, w: l.w || 4, h: l.h || 1, t: l.t || [c.n.toUpperCase()] }))
        : [{ x: c.lx, y: c.ly, a: c.la || 0, w: c.lw || 4, h: c.lh || 1, t: [c.n.toUpperCase()] }];
      return {
        id: c.id,
        iso: c.iso,
        name: c.n,
        region: c.rg,
        color: c.c,          // [r, g, b]
        capitalHex: c.ch,
        capitalName: c.cn,
        capitalDistrictId: c.cd,
        initialPop: c.p,
        gdpEst: c.gdp,
        labelX: initLabels[0].x,
        labelY: initLabels[0].y,
        labelAngle: initLabels[0].a,
        labelW: initLabels[0].w,
        labelH: initLabels[0].h,
        labels: cloneLabels(initLabels),
        initialLabels: cloneLabels(initLabels),
        labelVariants: buildLabelVariants(c.n, c.iso),
        // Live mutable aggregates
        hexCount: 0,
        controlledHexCount: 0,
        districtCount: 0,
        population: 0,
      };
    });

    this.countryById = new Map();
    for (const c of this.countries) this.countryById.set(c.id, c);

    this.districts = meta.districts.map((d) => ({
      id: d.id,
      name: d.n,
      initialOwnerId: d.o,
      ownerId: d.o,        // Legal majority owner (derived/updated on transfer)
      capitalHex: d.ch,
      population: d.p,
      hexCount: d.h,
      centerX: d.x,
      centerY: d.y,
      isCoastal: !!d.co,
      hasPort: !!d.pt,
      hexes: null,         // Int32Array of fixed land hex indices
    }));

    this.districtById = new Map();
    for (const d of this.districts) this.districtById.set(d.id, d);

    // Precompute fixed hex index lists per district for O(K) district transfers
    const buckets = new Map();
    for (const d of this.districts) buckets.set(d.id, []);
    for (let i = 0; i < TOTAL_HEXES; i++) {
      const did = world.districtId[i];
      if (did > 0) {
        const list = buckets.get(did);
        if (list) list.push(i);
      }
    }
    for (const d of this.districts) {
      d.hexes = Int32Array.from(buckets.get(d.id) || []);
    }

    // Mutable border arrays (ONLY non-zero on land hexes)
    this.ownerId = new Uint16Array(TOTAL_HEXES);
    this.controllerId = new Uint16Array(TOTAL_HEXES);
    this.dirty = true;
    this.changeCount = 0;

    this.resetBorders();
  }

  /** Restore initial 2025 borders from fixed district initial owners. */
  resetBorders() {
    const { terrain, districtId } = this.world;
    for (let i = 0; i < TOTAL_HEXES; i++) {
      if (terrain[i] < 2) {
        this.ownerId[i] = 0;
        this.controllerId[i] = 0;
      } else {
        const dist = this.districtById.get(districtId[i]);
        const cid = dist ? dist.initialOwnerId : 0;
        this.ownerId[i] = cid;
        this.controllerId[i] = cid;
      }
    }
    for (const d of this.districts) {
      d.ownerId = d.initialOwnerId;
    }
    for (const c of this.countries) {
      c.labels = cloneLabels(c.initialLabels);
      const p = c.labels[0];
      c.labelX = p ? p.x : 0;
      c.labelY = p ? p.y : 0;
      c.labelAngle = p ? p.a : 0;
      c.labelW = p ? p.w : 0;
      c.labelH = p ? p.h : 0;
    }
    this.dirtyLabelCountries.clear();
    this.labelsResetFlag = true;
    this.recomputeTotals();
    this.dirty = true;
    this.changeCount++;
  }

  /** Recompute fitted labels for all countries whose controlled territory changed. */
  flushDirtyLabels() {
    if (this.dirtyLabelCountries.size === 0) return [];
    const ids = new Set(this.dirtyLabelCountries);
    this.dirtyLabelCountries.clear();
    return this.labelEngine.recomputeForCountries(ids, this);
  }

  /** Change legal ownership & control of a single land hex. Rejects water hexes. */
  setHexOwner(idx, newCountryId) {
    if (idx < 0 || idx >= TOTAL_HEXES) return false;
    if (this.world.terrain[idx] < 2) return false; // Strictly land-only borders
    if (!this.countryById.has(newCountryId)) return false;

    const prevOwner = this.ownerId[idx];
    const prevCtrl = this.controllerId[idx];
    if (prevOwner === newCountryId && prevCtrl === newCountryId) return false;

    const pop = this.world.basePop[idx];
    this._adjustCountryDelta(prevOwner, -1, 0, -pop);
    this._adjustCountryDelta(prevCtrl, 0, -1, 0);
    this.ownerId[idx] = newCountryId;
    this.controllerId[idx] = newCountryId;
    this._adjustCountryDelta(newCountryId, 1, 1, pop);

    this._syncDistrictOwner(this.world.districtId[idx]);
    if (prevCtrl > 0) this.dirtyLabelCountries.add(prevCtrl);
    if (prevOwner > 0) this.dirtyLabelCountries.add(prevOwner);
    this.dirtyLabelCountries.add(newCountryId);
    this.dirty = true;
    this.changeCount++;
    return true;
  }

  /** Change wartime military occupation (controllerId) of a single land hex. Rejects water. */
  setHexController(idx, newCountryId) {
    if (idx < 0 || idx >= TOTAL_HEXES) return false;
    if (this.world.terrain[idx] < 2) return false; // Strictly land-only
    if (!this.countryById.has(newCountryId)) return false;

    const prevCtrl = this.controllerId[idx];
    if (prevCtrl === newCountryId) return false;

    this._adjustCountryDelta(prevCtrl, 0, -1, 0);
    this.controllerId[idx] = newCountryId;
    this._adjustCountryDelta(newCountryId, 0, 1, 0);

    if (prevCtrl > 0) this.dirtyLabelCountries.add(prevCtrl);
    this.dirtyLabelCountries.add(newCountryId);
    this.dirty = true;
    this.changeCount++;
    return true;
  }

  /** Annex an entire fixed district to a new sovereign owner (peace treaty / annexation). */
  transferDistrict(districtId, newCountryId) {
    const dist = this.districtById.get(districtId);
    if (!dist || !this.countryById.has(newCountryId)) return false;

    let changed = false;
    for (let k = 0; k < dist.hexes.length; k++) {
      const idx = dist.hexes[k];
      if (this.world.terrain[idx] < 2) continue;
      const prevOwner = this.ownerId[idx];
      const prevCtrl = this.controllerId[idx];
      if (prevOwner !== newCountryId || prevCtrl !== newCountryId) {
        if (prevCtrl > 0) this.dirtyLabelCountries.add(prevCtrl);
        if (prevOwner > 0) this.dirtyLabelCountries.add(prevOwner);
        this.ownerId[idx] = newCountryId;
        this.controllerId[idx] = newCountryId;
        changed = true;
      }
    }
    if (changed) {
      this.dirtyLabelCountries.add(newCountryId);
      dist.ownerId = newCountryId;
      this.recomputeTotals();
      this.dirty = true;
      this.changeCount++;
    }
    return changed;
  }

  /** Militarily occupy an entire fixed district without changing legal ownership. */
  occupyDistrict(districtId, newCountryId) {
    const dist = this.districtById.get(districtId);
    if (!dist || !this.countryById.has(newCountryId)) return false;

    let changed = false;
    for (let k = 0; k < dist.hexes.length; k++) {
      const idx = dist.hexes[k];
      if (this.world.terrain[idx] < 2) continue;
      const prevCtrl = this.controllerId[idx];
      if (prevCtrl !== newCountryId) {
        if (prevCtrl > 0) this.dirtyLabelCountries.add(prevCtrl);
        this.controllerId[idx] = newCountryId;
        changed = true;
      }
    }
    if (changed) {
      this.dirtyLabelCountries.add(newCountryId);
      this.recomputeTotals();
      this.dirty = true;
      this.changeCount++;
    }
    return changed;
  }

  _adjustCountryDelta(cid, dHex, dCtrl, dPop) {
    const c = this.countryById.get(cid);
    if (!c) return;
    c.hexCount += dHex;
    c.controlledHexCount += dCtrl;
    c.population += dPop;
  }

  _syncDistrictOwner(did) {
    const dist = this.districtById.get(did);
    if (!dist) return;
    const prevMajor = dist.ownerId;
    const counts = new Map();
    for (let k = 0; k < dist.hexes.length; k++) {
      const o = this.ownerId[dist.hexes[k]];
      if (o > 0) counts.set(o, (counts.get(o) || 0) + 1);
    }
    let bestId = prevMajor;
    let bestCnt = -1;
    for (const [cid, cnt] of counts.entries()) {
      if (cnt > bestCnt) {
        bestCnt = cnt;
        bestId = cid;
      }
    }
    if (bestId !== prevMajor) {
      const oldC = this.countryById.get(prevMajor);
      const newC = this.countryById.get(bestId);
      if (oldC) oldC.districtCount = Math.max(0, oldC.districtCount - 1);
      if (newC) newC.districtCount++;
      dist.ownerId = bestId;
    }
  }

  recomputeTotals() {
    for (const c of this.countries) {
      c.hexCount = 0;
      c.controlledHexCount = 0;
      c.districtCount = 0;
      c.population = 0;
    }
    const { terrain, basePop } = this.world;
    for (let i = 0; i < TOTAL_HEXES; i++) {
      if (terrain[i] < 2) continue;
      const o = this.ownerId[i];
      const ctrl = this.controllerId[i];
      const oc = this.countryById.get(o);
      if (oc) {
        oc.hexCount++;
        oc.population += basePop[i];
      }
      const cc = this.countryById.get(ctrl);
      if (cc) cc.controlledHexCount++;
    }
    for (const d of this.districts) {
      const oc = this.countryById.get(d.ownerId);
      if (oc) oc.districtCount++;
    }
  }

  getHexInfo(idx) {
    if (idx < 0 || idx >= TOTAL_HEXES) return null;
    const did = this.world.districtId[idx];
    const oid = this.ownerId[idx];
    const cid = this.controllerId[idx];
    return {
      district: did > 0 ? this.districtById.get(did) : null,
      owner: oid > 0 ? this.countryById.get(oid) : null,
      controller: cid > 0 ? this.countryById.get(cid) : null,
      isOccupied: oid > 0 && cid > 0 && oid !== cid,
    };
  }
}
