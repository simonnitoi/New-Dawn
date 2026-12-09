/**
 * New Dawn — Political State Manager (Changeable Land Borders & Dynamic Splittable District Slices)
 * Enforces Chunk 1 Step 2 territory organization invariants:
 *   - Parent Districts (1..~847) are FIXED geographic groupings of land hexes (0 on water).
 *   - Country borders (ownerId & wartime controllerId) are CHANGEABLE, ONLY on land.
 *   - District Slices are DYNAMIC administrative partitions keyed uniquely by (districtId, ownerId):
 *       * At most one slice exists per (districtId, ownerId) pair.
 *       * Annexing hexes into a parent district you already hold a slice of auto-merges into that slice.
 *       * Losing your last hex in a parent district auto-dissolves that slice.
 *       * Reclaiming all hexes of a parent district auto-reunifies it into a single intact slice.
 *       * Wartime occupation (controllerId != ownerId) NEVER splits or dissolves slices; it only
 *         updates each slice's controlled/occupied hex & population counters.
 */

import { TOTAL_HEXES, GEO_FLAG } from '../core/constants.js';
import { LabelLayoutEngine, buildLabelVariants } from './labelLayout.js';

export function makeSliceKey(districtId, ownerId) {
  return districtId * 65536 + ownerId;
}

export function splitSliceKey(sliceKey) {
  const ownerId = sliceKey % 65536;
  const districtId = (sliceKey - ownerId) / 65536;
  return { districtId, ownerId };
}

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
        // Live mutable territory aggregates
        hexCount: 0,
        controlledHexCount: 0,
        sliceCount: 0,
        districtCount: 0,      // Kept synced with sliceCount for convenience
        fullDistrictCount: 0,
        splitSliceCount: 0,
        sliceKeys: new Set(),
        population: 0,
        controlledPopulation: 0,
      };
    });

    this.countryById = new Map();
    for (const c of this.countries) this.countryById.set(c.id, c);

    // Fixed parent districts (immutable geographic regions)
    this.districts = meta.districts.map((d) => ({
      id: d.id,
      name: d.n,
      initialOwnerId: d.o,
      soleOwnerId: d.o,      // Country ID if intact (1 owner); 0 if split across multiple owners
      capitalHex: d.ch,
      population: d.p,
      hexCount: d.h,
      centerX: d.x,
      centerY: d.y,
      isCoastal: !!d.co,
      hasPort: !!d.pt,
      hexes: null,           // Int32Array of fixed land hex indices belonging to this parent district
      sliceKeys: [],         // Active dynamic slice keys partitioning this parent district
      isSplit: false,
    }));

    this.districtById = new Map();
    for (const d of this.districts) this.districtById.set(d.id, d);

    // Precompute fixed hex index lists per parent district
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

    // Dynamic district slices keyed uniquely by makeSliceKey(districtId, ownerId)
    this.slices = new Map();
    this.splitDistrictCount = 0;

    // Mutable border arrays (ONLY non-zero on land hexes)
    this.ownerId = new Uint16Array(TOTAL_HEXES);
    this.controllerId = new Uint16Array(TOTAL_HEXES);
    this.dirty = true;
    this.changeCount = 0;

    this.resetBorders();
  }

  /** Restore initial 2025 borders, unified parent slices, and initial labels. */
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
    this.rebuildAllSlicesAndTotals();
    this.dirty = true;
    this.changeCount++;
  }

  /** Rebuild every dynamic district slice and all country aggregates from scratch. */
  rebuildAllSlicesAndTotals() {
    this.slices.clear();
    this.splitDistrictCount = 0;

    for (const c of this.countries) {
      c.hexCount = 0;
      c.controlledHexCount = 0;
      c.sliceCount = 0;
      c.districtCount = 0;
      c.fullDistrictCount = 0;
      c.splitSliceCount = 0;
      c.sliceKeys.clear();
      c.population = 0;
      c.controlledPopulation = 0;
    }

    const { terrain, basePop } = this.world;
    for (let i = 0; i < TOTAL_HEXES; i++) {
      if (terrain[i] < 2) continue;
      const o = this.ownerId[i];
      const ctrl = this.controllerId[i];
      const pop = basePop[i];
      const oc = this.countryById.get(o);
      if (oc) {
        oc.hexCount++;
        oc.population += pop;
      }
      const cc = this.countryById.get(ctrl);
      if (cc) {
        cc.controlledHexCount++;
        cc.controlledPopulation += pop;
      }
    }

    for (const d of this.districts) {
      d.sliceKeys = [];
      d.isSplit = false;
      d.soleOwnerId = 0;
      this._rebuildDistrictSlices(d.id);
    }
  }

  /** Recompute fitted labels for all countries whose controlled territory changed. */
  flushDirtyLabels() {
    if (this.dirtyLabelCountries.size === 0) return [];
    const ids = new Set(this.dirtyLabelCountries);
    this.dirtyLabelCountries.clear();
    return this.labelEngine.recomputeForCountries(ids, this);
  }

  /** Change legal ownership & control of a single land hex. Auto-splits/merges parent district slices. */
  setHexOwner(idx, newCountryId) {
    if (idx < 0 || idx >= TOTAL_HEXES) return false;
    if (this.world.terrain[idx] < 2) return false; // Strictly land-only borders
    if (!this.countryById.has(newCountryId)) return false;

    const prevOwner = this.ownerId[idx];
    const prevCtrl = this.controllerId[idx];
    if (prevOwner === newCountryId && prevCtrl === newCountryId) return false;

    const pop = this.world.basePop[idx];
    this._adjustOwnerDelta(prevOwner, -1, -pop);
    this._adjustControllerDelta(prevCtrl, -1, -pop);
    this.ownerId[idx] = newCountryId;
    this.controllerId[idx] = newCountryId;
    this._adjustOwnerDelta(newCountryId, 1, pop);
    this._adjustControllerDelta(newCountryId, 1, pop);

    this._rebuildDistrictSlices(this.world.districtId[idx]);
    if (prevCtrl > 0) this.dirtyLabelCountries.add(prevCtrl);
    if (prevOwner > 0) this.dirtyLabelCountries.add(prevOwner);
    this.dirtyLabelCountries.add(newCountryId);
    this.dirty = true;
    this.changeCount++;
    return true;
  }

  /**
   * Batch-transfer legal ownership & control of an arbitrary set of land hexes to newCountryId.
   * Each affected parent district is synced exactly once (splitting, merging, or reunifying slices).
   * Returns number of hexes whose owner or controller changed.
   */
  transferHexes(hexIndices, newCountryId) {
    if (!hexIndices || !this.countryById.has(newCountryId)) return 0;
    const { terrain, basePop, districtId } = this.world;
    const touchedDistricts = new Set();
    let changedCount = 0;

    for (let k = 0; k < hexIndices.length; k++) {
      const idx = hexIndices[k];
      if (idx < 0 || idx >= TOTAL_HEXES) continue;
      if (terrain[idx] < 2) continue;

      const prevOwner = this.ownerId[idx];
      const prevCtrl = this.controllerId[idx];
      if (prevOwner === newCountryId && prevCtrl === newCountryId) continue;

      const pop = basePop[idx];
      this._adjustOwnerDelta(prevOwner, -1, -pop);
      this._adjustControllerDelta(prevCtrl, -1, -pop);
      this.ownerId[idx] = newCountryId;
      this.controllerId[idx] = newCountryId;
      this._adjustOwnerDelta(newCountryId, 1, pop);
      this._adjustControllerDelta(newCountryId, 1, pop);

      if (prevCtrl > 0) this.dirtyLabelCountries.add(prevCtrl);
      if (prevOwner > 0) this.dirtyLabelCountries.add(prevOwner);
      const did = districtId[idx];
      if (did > 0) touchedDistricts.add(did);
      changedCount++;
    }

    if (changedCount > 0) {
      for (const did of touchedDistricts) {
        this._rebuildDistrictSlices(did);
      }
      this.dirtyLabelCountries.add(newCountryId);
      this.dirty = true;
      this.changeCount++;
    }
    return changedCount;
  }

  /**
   * Change wartime military occupation (controllerId) of a single land hex. Rejects water.
   * Never splits or dissolves district slices; updates slice occupation counters in O(1).
   */
  setHexController(idx, newCountryId) {
    if (idx < 0 || idx >= TOTAL_HEXES) return false;
    if (this.world.terrain[idx] < 2) return false; // Strictly land-only
    if (!this.countryById.has(newCountryId)) return false;

    const prevCtrl = this.controllerId[idx];
    if (prevCtrl === newCountryId) return false;

    const owner = this.ownerId[idx];
    const pop = this.world.basePop[idx];
    this._adjustControllerDelta(prevCtrl, -1, -pop);
    this.controllerId[idx] = newCountryId;
    this._adjustControllerDelta(newCountryId, 1, pop);

    // Update owning slice's controlled/occupied counters without splitting or dissolving slices
    const did = this.world.districtId[idx];
    const slice = (did > 0 && owner > 0) ? this.slices.get(makeSliceKey(did, owner)) : null;
    if (slice) {
      const wasControlled = (prevCtrl === owner);
      const nowControlled = (newCountryId === owner);
      if (wasControlled && !nowControlled) {
        slice.controlledHexCount--;
        slice.occupiedHexCount++;
        slice.controlledPop -= pop;
      } else if (!wasControlled && nowControlled) {
        slice.controlledHexCount++;
        slice.occupiedHexCount--;
        slice.controlledPop += pop;
      }
    }

    if (prevCtrl > 0) this.dirtyLabelCountries.add(prevCtrl);
    this.dirtyLabelCountries.add(newCountryId);
    this.dirty = true;
    this.changeCount++;
    return true;
  }

  /** Batch wartime occupation of land hexes without altering legal ownership or slices. */
  occupyHexes(hexIndices, newCountryId) {
    if (!hexIndices || !this.countryById.has(newCountryId)) return 0;
    const { terrain, basePop, districtId } = this.world;
    let changedCount = 0;

    for (let k = 0; k < hexIndices.length; k++) {
      const idx = hexIndices[k];
      if (idx < 0 || idx >= TOTAL_HEXES) continue;
      if (terrain[idx] < 2) continue;

      const prevCtrl = this.controllerId[idx];
      if (prevCtrl === newCountryId) continue;

      const owner = this.ownerId[idx];
      const pop = basePop[idx];
      this._adjustControllerDelta(prevCtrl, -1, -pop);
      this.controllerId[idx] = newCountryId;
      this._adjustControllerDelta(newCountryId, 1, pop);

      const did = districtId[idx];
      const slice = (did > 0 && owner > 0) ? this.slices.get(makeSliceKey(did, owner)) : null;
      if (slice) {
        const wasControlled = (prevCtrl === owner);
        const nowControlled = (newCountryId === owner);
        if (wasControlled && !nowControlled) {
          slice.controlledHexCount--;
          slice.occupiedHexCount++;
          slice.controlledPop -= pop;
        } else if (!wasControlled && nowControlled) {
          slice.controlledHexCount++;
          slice.occupiedHexCount--;
          slice.controlledPop += pop;
        }
      }

      if (prevCtrl > 0) this.dirtyLabelCountries.add(prevCtrl);
      changedCount++;
    }

    if (changedCount > 0) {
      this.dirtyLabelCountries.add(newCountryId);
      this.dirty = true;
      this.changeCount++;
    }
    return changedCount;
  }

  /**
   * Annex a single dynamic District Slice to a new sovereign owner.
   * If newCountryId already owns a slice in the same parent district, the hexes merge into it.
   */
  transferSlice(sliceKey, newCountryId) {
    const slice = this.slices.get(sliceKey);
    if (!slice || !this.countryById.has(newCountryId)) return false;
    // Copy slice hex list before rebuilding mutates/dissolves the source slice
    const hexesCopy = Int32Array.from(slice.hexes);
    return this.transferHexes(hexesCopy, newCountryId) > 0;
  }

  /** Militarily occupy a single dynamic District Slice without changing legal ownership. */
  occupySlice(sliceKey, newCountryId) {
    const slice = this.slices.get(sliceKey);
    if (!slice || !this.countryById.has(newCountryId)) return false;
    return this.occupyHexes(slice.hexes, newCountryId) > 0;
  }

  /** Annex an entire fixed Parent District to a new sovereign owner (auto-reunifies any split slices). */
  transferDistrict(districtId, newCountryId) {
    const dist = this.districtById.get(districtId);
    if (!dist || !this.countryById.has(newCountryId)) return false;
    return this.transferHexes(dist.hexes, newCountryId) > 0;
  }

  /** Militarily occupy an entire fixed Parent District without changing legal ownership or slices. */
  occupyDistrict(districtId, newCountryId) {
    const dist = this.districtById.get(districtId);
    if (!dist || !this.countryById.has(newCountryId)) return false;
    return this.occupyHexes(dist.hexes, newCountryId) > 0;
  }

  /**
   * Convert all land hexes currently occupied by occupierId (optionally filtered to a specific
   * legal owner) into legal ownership. Splits/merges parent districts cleanly along the frontline.
   * Returns number of hexes annexed.
   */
  annexOccupiedBy(occupierId, fromOwnerId = 0) {
    if (!this.countryById.has(occupierId)) return 0;
    const { terrain } = this.world;
    const toAnnex = [];
    for (let i = 0; i < TOTAL_HEXES; i++) {
      if (terrain[i] < 2) continue;
      if (this.controllerId[i] !== occupierId) continue;
      const o = this.ownerId[i];
      if (o === occupierId) continue;
      if (fromOwnerId > 0 && o !== fromOwnerId) continue;
      toAnnex.push(i);
    }
    if (toAnnex.length === 0) return 0;
    return this.transferHexes(toAnnex, occupierId);
  }

  /**
   * Synchronize dynamic (districtId, ownerId) slices for a single parent district:
   *   - Preserves existing slice object instances when hexes are added/removed (merge/shrink).
   *   - Creates a new slice object when an owner first acquires hexes in this parent district.
   *   - Dissolves a slice when an owner loses all hexes in this parent district.
   */
  _rebuildDistrictSlices(districtId) {
    const dist = this.districtById.get(districtId);
    if (!dist) return;

    const wasSplit = dist.isSplit;

    // 1. Detach previous slice counts from owning countries
    for (let i = 0; i < dist.sliceKeys.length; i++) {
      const oldKey = dist.sliceKeys[i];
      const oldSlice = this.slices.get(oldKey);
      if (!oldSlice) continue;
      const ownerObj = this.countryById.get(oldSlice.ownerId);
      if (ownerObj) {
        ownerObj.sliceKeys.delete(oldKey);
        ownerObj.sliceCount = Math.max(0, ownerObj.sliceCount - 1);
        ownerObj.districtCount = ownerObj.sliceCount;
        if (oldSlice.isFullDistrict) {
          ownerObj.fullDistrictCount = Math.max(0, ownerObj.fullDistrictCount - 1);
        } else {
          ownerObj.splitSliceCount = Math.max(0, ownerObj.splitSliceCount - 1);
        }
      }
    }

    // 2. Bucket parent district's land hexes by legal ownerId
    const { basePop, geoFlags } = this.world;
    const buckets = new Map();
    const hexes = dist.hexes;
    for (let k = 0; k < hexes.length; k++) {
      const idx = hexes[k];
      const o = this.ownerId[idx];
      if (o <= 0) continue;
      let b = buckets.get(o);
      if (!b) {
        b = {
          hexList: [],
          pop: 0,
          ctrlHexes: 0,
          ctrlPop: 0,
          isCoastal: false,
          hasPort: false,
          hasParentCap: false,
          bestHubHex: idx,
          bestHubScore: -1,
        };
        buckets.set(o, b);
      }
      b.hexList.push(idx);
      const pop = basePop[idx];
      b.pop += pop;
      if (this.controllerId[idx] === o) {
        b.ctrlHexes++;
        b.ctrlPop += pop;
      }
      const flags = geoFlags[idx];
      if (flags & GEO_FLAG.COASTAL) b.isCoastal = true;
      if (flags & GEO_FLAG.PORT) b.hasPort = true;
      if (idx === dist.capitalHex) b.hasParentCap = true;

      // Deterministic hub scoring if this slice does not own the parent district's capital hex
      const hubScore = pop + ((flags & GEO_FLAG.MAJOR_CITY) ? 500_000 : 0) + ((flags & GEO_FLAG.PORT) ? 25_000 : 0);
      if (hubScore > b.bestHubScore) {
        b.bestHubScore = hubScore;
        b.bestHubHex = idx;
      }
    }

    const ownerCount = buckets.size;
    const isSplit = ownerCount > 1;
    const nextSliceKeys = [];
    const activeKeySet = new Set();
    let soleOwnerId = 0;

    // 3. Upsert (merge/create) active slices in place
    for (const [oid, b] of buckets.entries()) {
      const key = makeSliceKey(districtId, oid);
      nextSliceKeys.push(key);
      activeKeySet.add(key);
      if (!isSplit) soleOwnerId = oid;

      const isFull = (!isSplit && b.hexList.length === dist.hexCount);
      const ownerObj = this.countryById.get(oid);
      const displayName = isFull ? dist.name : `${dist.name} (${ownerObj ? ownerObj.iso : oid})`;
      const hubHex = b.hasParentCap ? dist.capitalHex : b.bestHubHex;
      const hexArr = Int32Array.from(b.hexList);

      let slice = this.slices.get(key);
      if (slice) {
        // Merge / shrink in place to preserve object identity across future simulation ticks
        slice.hexes = hexArr;
        slice.hexCount = hexArr.length;
        slice.controlledHexCount = b.ctrlHexes;
        slice.occupiedHexCount = hexArr.length - b.ctrlHexes;
        slice.population = b.pop;
        slice.controlledPop = b.ctrlPop;
        slice.hubHex = hubHex;
        slice.isCoastal = b.isCoastal;
        slice.hasPort = b.hasPort;
        slice.isFullDistrict = isFull;
        slice.displayName = displayName;
      } else {
        slice = {
          key,
          districtId,
          ownerId: oid,
          hexes: hexArr,
          hexCount: hexArr.length,
          controlledHexCount: b.ctrlHexes,
          occupiedHexCount: hexArr.length - b.ctrlHexes,
          population: b.pop,
          controlledPop: b.ctrlPop,
          hubHex,
          isCoastal: b.isCoastal,
          hasPort: b.hasPort,
          isFullDistrict: isFull,
          displayName,
        };
        this.slices.set(key, slice);
      }

      if (ownerObj) {
        ownerObj.sliceKeys.add(key);
        ownerObj.sliceCount++;
        ownerObj.districtCount = ownerObj.sliceCount;
        if (isFull) ownerObj.fullDistrictCount++;
        else ownerObj.splitSliceCount++;
      }
    }

    // 4. Dissolve slices whose owner no longer holds any hex in this parent district
    for (let i = 0; i < dist.sliceKeys.length; i++) {
      const oldKey = dist.sliceKeys[i];
      if (!activeKeySet.has(oldKey)) {
        this.slices.delete(oldKey);
      }
    }

    dist.sliceKeys = nextSliceKeys;
    dist.isSplit = isSplit;
    dist.soleOwnerId = soleOwnerId;

    if (isSplit && !wasSplit) this.splitDistrictCount++;
    else if (!isSplit && wasSplit) this.splitDistrictCount = Math.max(0, this.splitDistrictCount - 1);
  }

  _adjustOwnerDelta(cid, dHex, dPop) {
    const c = this.countryById.get(cid);
    if (!c) return;
    c.hexCount += dHex;
    c.population += dPop;
  }

  _adjustControllerDelta(cid, dCtrl, dCtrlPop) {
    const c = this.countryById.get(cid);
    if (!c) return;
    c.controlledHexCount += dCtrl;
    c.controlledPopulation += dCtrlPop;
  }

  /** Lookup active slice for a (districtId, ownerId) pair, or null if none exists. */
  getSlice(districtId, ownerId) {
    if (districtId <= 0 || ownerId <= 0) return null;
    return this.slices.get(makeSliceKey(districtId, ownerId)) || null;
  }

  /** Lookup the active slice owning a specific land hex index. */
  getSliceForHex(idx) {
    if (idx < 0 || idx >= TOTAL_HEXES) return null;
    const did = this.world.districtId[idx];
    const oid = this.ownerId[idx];
    if (did <= 0 || oid <= 0) return null;
    return this.slices.get(makeSliceKey(did, oid)) || null;
  }

  /** Return all active slices partitioning a parent district, sorted largest-first. */
  getDistrictSlices(districtId) {
    const dist = this.districtById.get(districtId);
    if (!dist) return [];
    const out = [];
    for (let i = 0; i < dist.sliceKeys.length; i++) {
      const s = this.slices.get(dist.sliceKeys[i]);
      if (s) out.push(s);
    }
    out.sort((a, b) => b.hexCount - a.hexCount || a.ownerId - b.ownerId);
    return out;
  }

  /** Return all active slices owned by a country, sorted largest-first. */
  getCountrySlices(countryId) {
    const c = this.countryById.get(countryId);
    if (!c) return [];
    const out = [];
    for (const key of c.sliceKeys) {
      const s = this.slices.get(key);
      if (s) out.push(s);
    }
    out.sort((a, b) => b.population - a.population || b.hexCount - a.hexCount);
    return out;
  }

  getHexInfo(idx) {
    if (idx < 0 || idx >= TOTAL_HEXES) return null;
    const did = this.world.districtId[idx];
    const oid = this.ownerId[idx];
    const cid = this.controllerId[idx];
    const district = did > 0 ? this.districtById.get(did) : null;
    const slice = (did > 0 && oid > 0) ? (this.slices.get(makeSliceKey(did, oid)) || null) : null;
    return {
      district,
      slice,
      owner: oid > 0 ? this.countryById.get(oid) : null,
      controller: cid > 0 ? this.countryById.get(cid) : null,
      isOccupied: oid > 0 && cid > 0 && oid !== cid,
      isSplit: !!(district && district.isSplit),
    };
  }
}
