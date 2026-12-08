/**
 * New Dawn — Dynamic Multi-Component Country Label Layout Engine (HOI4-style Live Refitting)
 * Computes fitted angled labels for ALL major landmasses / islands / exclaves of a country
 * (largest component, capital landmass, plus up to 4 exclaves/islands >= 16 hexes):
 *   - Strong horizontal preference (avoids awkward near-vertical text on Germany/Canada/Kazakhstan)
 *   - Centrality-weighted anchor selection + internal-lake/bay tolerance (zero foreign-land overlap!)
 *   - Automatic 1-line vs 2-line wrapping for multi-word country names
 */

import { MAP_W, MAP_H, TOTAL_HEXES, HEX_R, HEX_DY, SQRT3 } from '../core/constants.js';
import { buildNeighborTable } from '../core/hexMath.js';

const MAX_ANGLE_RAD = (68 * Math.PI) / 180;
const RAD2DEG = 180 / Math.PI;
const SAMPLE_US = [-0.48, -0.24, 0.0, 0.24, 0.48];
const SAMPLE_VS = [-0.42, 0.0, 0.42];
const N_SAMPLES = SAMPLE_US.length * SAMPLE_VS.length;

const MAP_LABEL_OVERRIDES = {
  BIH: 'BOSNIA',
  CAF: 'CENTRAL AFRICAN REP.',
  DOM: 'DOMINICAN REP.',
  MKD: 'N. MACEDONIA',
  COD: 'DR CONGO',
  GBR: 'UNITED KINGDOM',
  USA: 'UNITED STATES',
};

export function buildLabelVariants(name, iso) {
  const raw = (MAP_LABEL_OVERRIDES[iso] || name).toUpperCase().trim();
  const variants = [{ lines: [raw], aspect: Math.max(1.8, raw.length * 0.62) }];
  const words = raw.split(/\s+/);
  if (words.length >= 2 && raw.length >= 10) {
    let bestSplit = null;
    let bestMax = 999;
    for (let i = 1; i < words.length; i++) {
      const l1 = words.slice(0, i).join(' ');
      const l2 = words.slice(i).join(' ');
      const m = Math.max(l1.length, l2.length);
      if (m < bestMax) {
        bestMax = m;
        bestSplit = [l1, l2];
      }
    }
    if (bestSplit) {
      variants.push({ lines: bestSplit, aspect: Math.max(1.6, bestMax * 0.62) });
    }
  }
  return variants;
}

export class LabelLayoutEngine {
  constructor() {
    this.neighbors = buildNeighborTable();
    this._visitStamp = new Int32Array(TOTAL_HEXES);
    this._compStamp = new Int32Array(TOTAL_HEXES);
    this._distStamp = new Int32Array(TOTAL_HEXES);
    this._distVal = new Int32Array(TOTAL_HEXES);
    this._queue = new Int32Array(TOTAL_HEXES);
    this._stamp = 1;
  }

  _nextStamp() {
    this._stamp++;
    if (this._stamp >= 0x7FFFFFF0) {
      this._visitStamp.fill(0);
      this._compStamp.fill(0);
      this._distStamp.fill(0);
      this._stamp = 1;
    }
    return this._stamp;
  }

  /** Recompute fitted multi-component labels for every dirty country in one single scan. */
  recomputeForCountries(dirtyCountryIds, political) {
    if (!dirtyCountryIds || dirtyCountryIds.size === 0) return [];

    const buckets = new Map();
    for (const cid of dirtyCountryIds) {
      if (political.countryById.has(cid)) buckets.set(cid, []);
    }
    if (buckets.size === 0) return [];

    const { controllerId } = political;
    for (let i = 0; i < TOTAL_HEXES; i++) {
      const cid = controllerId[i];
      if (cid > 0) {
        const list = buckets.get(cid);
        if (list) list.push(i);
      }
    }

    const updated = [];
    for (const [cid, hexes] of buckets.entries()) {
      const country = political.countryById.get(cid);
      if (!country) continue;
      if (hexes.length === 0) {
        country.labels = [];
        country.labelW = 0;
        country.labelH = 0;
        updated.push(country);
        continue;
      }

      const variants = country.labelVariants || buildLabelVariants(country.name, country.iso);
      const labels = this._fitAllComponents(hexes, cid, country.capitalHex, controllerId, variants);
      country.labels = labels;
      if (labels.length > 0) {
        country.labelX = labels[0].x;
        country.labelY = labels[0].y;
        country.labelAngle = labels[0].a;
        country.labelW = labels[0].w;
        country.labelH = labels[0].h;
      } else {
        country.labelW = 0;
        country.labelH = 0;
      }
      updated.push(country);
    }
    return updated;
  }

  _fitAllComponents(hexes, cid, capitalHex, controllerId, variants) {
    const nbrs = this.neighbors;
    const visitStamp = this._visitStamp;
    const queue = this._queue;
    const vStamp = this._nextStamp();

    // Extract all contiguous controlled components
    const comps = [];
    for (let i = 0; i < hexes.length; i++) {
      const start = hexes[i];
      if (visitStamp[start] === vStamp) continue;

      visitStamp[start] = vStamp;
      let qh = 0;
      let qt = 0;
      queue[qt++] = start;
      const comp = [];

      while (qh < qt) {
        const cur = queue[qh++];
        comp.push(cur);
        const base = cur * 6;
        for (let d = 0; d < 6; d++) {
          const nb = nbrs[base + d];
          if (nb >= 0 && controllerId[nb] === cid && visitStamp[nb] !== vStamp) {
            visitStamp[nb] = vStamp;
            queue[qt++] = nb;
          }
        }
      }
      comps.push(comp);
    }

    const compCenter = (comp) => {
      let sSin = 0;
      let sCos = 0;
      let sY = 0;
      const k2pi = (2 * Math.PI) / MAP_W;
      for (let i = 0; i < comp.length; i++) {
        const h = comp[i];
        const r = (h / MAP_W) | 0;
        const c = h - r * MAP_W;
        const a = c * k2pi;
        sSin += Math.sin(a);
        sCos += Math.cos(a);
        sY += r * HEX_DY;
      }
      let mA = Math.atan2(sSin / comp.length, sCos / comp.length);
      if (mA < 0) mA += 2 * Math.PI;
      return [(mA / (2 * Math.PI)) * MAP_W, sY / comp.length];
    };

    const farFromSelected = (comp, selCenters, minDist) => {
      const [cx, cy] = compCenter(comp);
      for (let i = 0; i < selCenters.length; i++) {
        let dx = Math.abs(cx - selCenters[i][0]);
        dx = Math.min(dx, MAP_W - dx);
        if (Math.hypot(dx, cy - selCenters[i][1]) < minDist) return false;
      }
      return true;
    };

    comps.sort((a, b) => b.length - a.length);
    const selected = [];
    const selCenters = [];
    if (comps.length > 0) {
      selected.push(comps[0]);
      selCenters.push(compCenter(comps[0]));
    }

    // Always include capital component if distinct (> 6 hexes away; guarantees Mainland Denmark)
    for (let i = 1; i < comps.length; i++) {
      if (comps[i].includes(capitalHex)) {
        if (farFromSelected(comps[i], selCenters, 6.0)) {
          selected.push(comps[i]);
          selCenters.push(compCenter(comps[i]));
        }
        break;
      }
    }
    // Include up to 4 major islands / exclaves (>= 16 hexes AND >= 14 hexes from existing labels)
    for (let i = 1; i < comps.length && selected.length < 4; i++) {
      const comp = comps[i];
      if (selected.includes(comp)) continue;
      if (comp.length >= 16 && farFromSelected(comp, selCenters, 14.0)) {
        selected.push(comp);
        selCenters.push(compCenter(comp));
      }
    }

    return selected.map((comp) => this._fitComponent(comp, cid, controllerId, variants));
  }

  _fitComponent(comp, cid, controllerId, variants) {
    const nbrs = this.neighbors;
    const compLen = comp.length;
    const cStamp = this._nextStamp();
    const compStamp = this._compStamp;
    const distStamp = this._distStamp;
    const distVal = this._distVal;
    const queue = this._queue;

    let sumSin = 0;
    let sumCos = 0;
    let sumY = 0;
    const twoPiOverW = (2 * Math.PI) / MAP_W;

    for (let k = 0; k < compLen; k++) {
      const h = comp[k];
      compStamp[h] = cStamp;
      const r = (h / MAP_W) | 0;
      const c = h - r * MAP_W;
      const ang = c * twoPiOverW;
      sumSin += Math.sin(ang);
      sumCos += Math.cos(ang);
      sumY += r * HEX_DY + HEX_R;
    }

    let meanAng = Math.atan2(sumSin / compLen, sumCos / compLen);
    if (meanAng < 0) meanAng += 2 * Math.PI;
    const mc = (meanAng / (2 * Math.PI)) * MAP_W;
    const my = sumY / compLen;

    const dStamp = this._nextStamp();
    let qh = 0;
    let qt = 0;
    let covXX = 0;
    let covYY = 0;
    let covXY = 0;
    const dxs = new Float64Array(compLen);
    const dys = new Float64Array(compLen);

    for (let k = 0; k < compLen; k++) {
      const h = comp[k];
      const r = (h / MAP_W) | 0;
      const c = h - r * MAP_W;
      let dx = c + (r & 1) * 0.5 - mc;
      if (dx > MAP_W * 0.5) dx -= MAP_W;
      else if (dx < -MAP_W * 0.5) dx += MAP_W;
      const dy = r * HEX_DY + HEX_R - my;
      dxs[k] = dx;
      dys[k] = dy;
      covXX += dx * dx;
      covYY += dy * dy;
      covXY += dx * dy;

      const base = h * 6;
      for (let d = 0; d < 6; d++) {
        const nb = nbrs[base + d];
        if (nb < 0 || compStamp[nb] !== cStamp) {
          distStamp[h] = dStamp;
          distVal[h] = 0;
          queue[qt++] = h;
          break;
        }
      }
    }

    let maxD = 0;
    while (qh < qt) {
      const cur = queue[qh++];
      const nd = distVal[cur] + 1;
      const base = cur * 6;
      for (let d = 0; d < 6; d++) {
        const nb = nbrs[base + d];
        if (nb >= 0 && compStamp[nb] === cStamp && distStamp[nb] !== dStamp) {
          distStamp[nb] = dStamp;
          distVal[nb] = nd;
          if (nd > maxD) maxD = nd;
          queue[qt++] = nb;
        }
      }
    }

    // Build interior candidate anchors with centrality balance
    const anchors = [[0, 0]];
    let deepX = 0;
    let deepY = 0;
    let deepCnt = 0;
    let bestCentralScore = -1e9;
    let bestCentralX = 0;
    let bestCentralY = 0;
    const threshD = Math.max(0, maxD - 1);

    for (let k = 0; k < compLen; k++) {
      const h = comp[k];
      const dv = distStamp[h] === dStamp ? distVal[h] : 0;
      const rx = dxs[k];
      const ry = dys[k];
      if (dv >= threshD) {
        deepX += rx;
        deepY += ry;
        deepCnt++;
      }
      const cScore = dv - 0.14 * Math.hypot(rx, ry);
      if (cScore > bestCentralScore) {
        bestCentralScore = cScore;
        bestCentralX = rx;
        bestCentralY = ry;
      }
    }
    if (deepCnt > 0) anchors.push([deepX / deepCnt, deepY / deepCnt]);
    anchors.push([bestCentralX, bestCentralY]);

    // Median anchor
    const sortedX = Float64Array.from(dxs).sort();
    const sortedY = Float64Array.from(dys).sort();
    const medX = sortedX[compLen >> 1];
    const medY = sortedY[compLen >> 1];
    anchors.push([medX, medY], [0.5 * medX, 0.5 * medY]);

    // PCA principal axis & elongation
    let pcaAngle = 0;
    let elongation = 1.0;
    if (compLen >= 4) {
      const xx = covXX / compLen;
      const yy = covYY / compLen;
      const xy = covXY / compLen;
      const tr = xx + yy;
      const detTerm = Math.sqrt(Math.max(0, (xx - yy) * (xx - yy) + 4 * xy * xy));
      const lam1 = 0.5 * (tr + detTerm);
      const lam2 = Math.max(1e-6, 0.5 * (tr - detTerm));
      elongation = Math.sqrt(lam1 / lam2);
      pcaAngle = 0.5 * Math.atan2(2 * xy, xx - yy);
      while (pcaAngle > Math.PI * 0.5) pcaAngle -= Math.PI;
      while (pcaAngle < -Math.PI * 0.5) pcaAngle += Math.PI;
      pcaAngle = Math.max(-MAX_ANGLE_RAD, Math.min(MAX_ANGLE_RAD, pcaAngle));
    }

    const candAngles = [0.0, -0.18, 0.18];
    if (elongation >= 1.48 && Math.abs(pcaAngle) > (14 * Math.PI) / 180) {
      candAngles.push(pcaAngle);
      candAngles.push(Math.max(-MAX_ANGLE_RAD, Math.min(MAX_ANGLE_RAD, pcaAngle - 0.18)));
      candAngles.push(Math.max(-MAX_ANGLE_RAD, Math.min(MAX_ANGLE_RAD, pcaAngle + 0.18)));
    } else if (Math.abs(pcaAngle) <= (28 * Math.PI) / 180 && Math.abs(pcaAngle) > (6 * Math.PI) / 180) {
      candAngles.push(pcaAngle);
    }

    // 2 = own component/country, 1 = water/lake (non-foreign), 0 = foreign country or OOB
    const sampleCell = (lxRel, lyRel) => {
      let wx = mc + 0.5 + lxRel;
      wx = ((wx % MAP_W) + MAP_W) % MAP_W;
      const wy = my + lyRel;
      const px = wx - 0.5;
      const py = wy - HEX_R;
      const qf = px - py / SQRT3;
      const rf = (2.0 / SQRT3) * py;
      const sf = -qf - rf;
      let q0 = Math.round(qf);
      let r0 = Math.round(rf);
      const s0 = Math.round(sf);
      const qd = Math.abs(q0 - qf);
      const rd = Math.abs(r0 - rf);
      const sd = Math.abs(s0 - sf);
      if (qd > rd && qd > sd) q0 = -r0 - s0;
      else if (rd > sd) r0 = -q0 - s0;
      if (r0 < 0 || r0 >= MAP_H) return 0;
      let col0 = q0 + ((r0 - (r0 & 1)) >> 1);
      col0 = ((col0 % MAP_W) + MAP_W) % MAP_W;
      const hidx = r0 * MAP_W + col0;
      if (compStamp[hidx] === cStamp) return 2;
      const ctrl = controllerId[hidx];
      if (ctrl === 0) return 1;
      if (ctrl === cid) return 2;
      return 0;
    };

    const spanEst = Math.sqrt(compLen);
    const minOwnHits = Math.ceil(N_SAMPLES * (compLen < 60 ? 0.55 : 0.72));
    const step = Math.max(0.35, spanEst * 0.045);
    const maxChord = spanEst * 2.2;

    let bestScore = -1;
    let bestRes = {
      x: 0,
      y: 0,
      a: 0,
      w: Math.max(1.8, spanEst * 0.75),
      h: Math.max(0.65, spanEst * 0.22),
      t: variants[0].lines,
    };

    for (let a = 0; a < anchors.length; a++) {
      const ax = anchors[a][0];
      const ay = anchors[a][1];
      if (sampleCell(ax, ay) !== 2) continue;

      for (let g = 0; g < candAngles.length; g++) {
        const ang = candAngles[g];
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);

        let uPos = 0;
        let wRun = 0;
        while (uPos < maxChord) {
          const st = sampleCell(ax + (uPos + step) * ca, ay + (uPos + step) * sa);
          if (st === 0) break;
          wRun = st === 2 ? 0 : wRun + 1;
          if (wRun > 3) break;
          uPos += step;
        }
        let uNeg = 0;
        wRun = 0;
        while (uNeg < maxChord) {
          const st = sampleCell(ax - (uNeg + step) * ca, ay - (uNeg + step) * sa);
          if (st === 0) break;
          wRun = st === 2 ? 0 : wRun + 1;
          if (wRun > 3) break;
          uNeg += step;
        }

        const uShift = 0.5 * (uPos - uNeg);
        let cx = ax + uShift * ca;
        let cy = ay + uShift * sa;
        if (sampleCell(cx, cy) !== 2) {
          cx = ax;
          cy = ay;
        }

        const distFromCm = Math.hypot(cx, cy) / Math.max(4.0, spanEst);
        const centralBonus = 1.0 / (1.0 + 0.28 * distFromCm);

        const absDeg = Math.abs(ang) * RAD2DEG;
        let orientBonus = 1.00;
        if (absDeg <= 3.0) orientBonus = 1.24;
        else if (absDeg <= 20.0) orientBonus = 1.14;
        else if (absDeg <= 42.0) orientBonus = 1.05;

        for (let vi = 0; vi < variants.length; vi++) {
          const { lines, aspect } = variants[vi];
          const heightMult = lines.length === 2 ? 2.10 : 1.05;
          let lo = 0.35;
          let hi = Math.max(1.0, Math.min(spanEst * 1.15, (uPos + uNeg) / Math.max(1.4, aspect)));
          hi = Math.min(hi, Math.max(1.4, spanEst * 0.22), 13.5 / heightMult);

          for (let iter = 0; iter < 9; iter++) {
            const mid = 0.5 * (lo + hi);
            const bw = mid * aspect;
            const bh = mid * heightMult;
            let ownHits = 0;
            let foreignHit = false;
            for (let ui = 0; ui < SAMPLE_US.length && !foreignHit; ui++) {
              const u = SAMPLE_US[ui] * bw;
              for (let vj = 0; vj < SAMPLE_VS.length; vj++) {
                const v = SAMPLE_VS[vj] * bh;
                const st = sampleCell(cx + u * ca - v * sa, cy + u * sa + v * ca);
                if (st === 0) {
                  foreignHit = true;
                  break;
                }
                if (st === 2) ownHits++;
              }
            }
            if (!foreignHit && ownHits >= minOwnHits) lo = mid;
            else hi = mid;
          }

          const lineBonus = lines.length === 1 ? 1.0 : 0.94;
          const score = lo * orientBonus * centralBonus * lineBonus;
          if (score > bestScore) {
            bestScore = score;
            const pad = compLen < 55 ? 0.88 : (compLen > 400 ? 0.76 : 0.82);
            const fitH = lo * pad;
            bestRes = {
              x: cx,
              y: cy,
              a: ang,
              w: fitH * aspect,
              h: fitH,
              t: lines,
            };
          }
        }
      }
    }

    const wxFinal = (((mc + 0.5 + bestRes.x) % MAP_W) + MAP_W) % MAP_W;
    return {
      x: wxFinal,
      y: my + bestRes.y,
      a: bestRes.a,
      w: bestRes.w,
      h: bestRes.h,
      t: bestRes.t,
    };
  }
}
