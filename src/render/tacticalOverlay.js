/**
 * New Dawn — Canvas2D Tactical Overlay (Map-Painted Country Labels, City Symbols/Labels & Graticule)
 * Rules:
 *   - District names are never drawn on the map (inspectable via Dossier on click).
 *   - Country names occupy fixed map-space width (painted onto the map), take #1 naming priority,
 *     and fade out aggressively as you zoom in.
 *   - Cities render as clean tactical symbols first; city name labels only appear once zoomed in close.
 */

import { WORLD_W, WORLD_H, LAT_NORTH, LAT_SOUTH, MAP_MODE } from '../core/constants.js';
import { hexToWorld, millerY } from '../core/hexMath.js';

const Y_NORTH = millerY(LAT_NORTH);
const Y_SOUTH = millerY(LAT_SOUTH);
const Y_SPAN = Y_NORTH - Y_SOUTH;

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export class TacticalOverlay {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.places = [];
    this.countries = [];
    this.showCountries = true;
    this.showCities = true;
    this.showGraticule = true;
    this.cssWidth = 1;
    this.cssHeight = 1;
    this.dpr = 1;
  }

  setPlaces(places) {
    this.places = places.map((p) => {
      const w = hexToWorld(p.c, p.r);
      return {
        name: p.n,
        col: p.c,
        row: p.r,
        wx: w.x,
        wy: w.y,
        pop: p.p,
        isCapital: !!p.k,
      };
    });
  }

  setPolitical(political) {
    this._political = political;
    const ctx = this.ctx;
    ctx.save();
    ctx.font = '700 10px "Bahnschrift", "Segoe UI", system-ui, sans-serif';

    // Measure exact canvas aspect ratios for each country's 1-line & 2-line label variants
    // so LabelLayoutEngine and TacticalOverlay match pixel-for-pixel!
    for (const c of political.countries) {
      if (c.labelVariants) {
        for (const v of c.labelVariants) {
          let maxW = 10;
          for (const line of v.lines) maxW = Math.max(maxW, ctx.measureText(line).width);
          v.aspect = maxW / 10.0;
        }
      }
    }
    ctx.restore();
    this.syncCountryLabels();
  }

  /** Build flat render list from all countries' multi-component labels (mainland + islands + exclaves). */
  syncCountryLabels() {
    if (!this._political) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.font = '700 10px "Bahnschrift", "Segoe UI", system-ui, sans-serif';

    const entries = [];
    for (const c of this._political.countries) {
      if (!c.labels || c.labels.length === 0) continue;
      for (let i = 0; i < c.labels.length; i++) {
        const lb = c.labels[i];
        if (!lb || lb.h <= 0.05 || lb.w <= 0.05) continue;
        const lines = lb.t && lb.t.length > 0 ? lb.t : [c.name.toUpperCase()];
        let maxW10 = 10;
        for (const line of lines) maxW10 = Math.max(maxW10, ctx.measureText(line).width);
        const aspect = maxW10 / 10.0;
        const worldFontH = Math.min(lb.w / aspect, lb.h);
        entries.push({
          ref: c,
          x: lb.x,
          y: lb.y,
          angle: lb.a || 0,
          lines,
          aspect,
          worldFontH,
        });
      }
    }
    entries.sort((a, b) => b.worldFontH - a.worldFontH);
    this.countries = entries;
    ctx.restore();
  }

  resize(cssW, cssH, dpr = window.devicePixelRatio || 1) {
    this.cssWidth = Math.max(1, cssW);
    this.cssHeight = Math.max(1, cssH);
    this.dpr = Math.min(dpr, 2.0);
    this.canvas.width = Math.round(this.cssWidth * this.dpr);
    this.canvas.height = Math.round(this.cssHeight * this.dpr);
  }

  render(camera, mapMode = MAP_MODE.POLITICAL, focusedCountryId = 0) {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssWidth, this.cssHeight);

    if (this.showGraticule) {
      this._drawGraticule(ctx, camera);
    }

    // Layer order:
    //   1. City symbols (BEHIND country names so icons never cover country text!)
    //   2. Country names (top naming priority, uniform opacity, painted in map space)
    //   3. City text labels (only when zoomed in close, respecting country label boxes)
    const visibleCities = (this.showCities && this.places.length > 0)
      ? this._drawCitySymbols(ctx, camera)
      : [];

    const countryBoxes = [];
    if (this.showCountries && this.countries.length > 0) {
      this._drawCountryLabels(ctx, camera, mapMode, countryBoxes, focusedCountryId);
    }

    if (visibleCities.length > 0) {
      this._drawCityLabels(ctx, camera, visibleCities, countryBoxes);
    }
  }

  _drawGraticule(ctx, camera) {
    ctx.save();
    ctx.lineWidth = 1;
    ctx.font = '10px "Cascadia Mono", Consolas, monospace';
    ctx.fillStyle = 'rgba(145, 168, 185, 0.34)';

    for (const lat of [-30, 0, 30, 60]) {
      const yFrac = (Y_NORTH - millerY(lat)) / Y_SPAN;
      const wy = yFrac * WORLD_H;
      const sy = this.cssHeight * 0.5 + (wy - camera.y) * camera.zoom;
      if (sy < -10 || sy > this.cssHeight + 10) continue;
      ctx.beginPath();
      ctx.strokeStyle = lat === 0 ? 'rgba(200, 162, 75, 0.16)' : 'rgba(130, 165, 190, 0.08)';
      ctx.moveTo(0, sy);
      ctx.lineTo(this.cssWidth, sy);
      ctx.stroke();
      const lbl = lat === 0 ? '0° EQ' : `${Math.abs(lat)}°${lat > 0 ? 'N' : 'S'}`;
      ctx.fillText(lbl, 10, sy - 4);
    }

    const halfWorldW = (this.cssWidth * 0.5) / camera.zoom;
    const minLonStep = Math.floor((camera.x - halfWorldW) / (WORLD_W / 12)) - 1;
    const maxLonStep = Math.ceil((camera.x + halfWorldW) / (WORLD_W / 12)) + 1;
    ctx.strokeStyle = 'rgba(130, 165, 190, 0.07)';
    for (let s = minLonStep; s <= maxLonStep; s++) {
      const wx = s * (WORLD_W / 12);
      const sx = this.cssWidth * 0.5 + (wx - camera.x) * camera.zoom;
      if (sx < -10 || sx > this.cssWidth + 10) continue;
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, this.cssHeight);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawCountryLabels(ctx, camera, mapMode, placedBoxes, focusedCountryId = 0) {
    const zoom = camera.zoom;
    // Uniform opacity curve for ALL country names (every nation fades smoothly together!)
    const globalZoomFade = 1.0 - smoothstep(12.0, 22.0, zoom);
    if (globalZoomFade <= 0.02) return;

    const modeAlpha = (mapMode === MAP_MODE.POLITICAL || mapMode === MAP_MODE.DISTRICTS) ? 0.92 : 0.62;
    const baseAlpha = globalZoomFade * modeAlpha;
    const halfWorldW = (this.cssWidth * 0.5) / zoom;
    const minWrap = Math.floor((camera.x - halfWorldW) / WORLD_W);
    const maxWrap = Math.ceil((camera.x + halfWorldW) / WORLD_W);

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < this.countries.length; i++) {
      const entry = this.countries[i];
      const c = entry.ref;
      if (c.controlledHexCount === 0 || entry.worldFontH <= 0.05) continue;

      const isFocused = focusedCountryId > 0 && c.id === focusedCountryId;
      const alpha = focusedCountryId > 0
        ? (isFocused ? Math.min(1.0, baseAlpha * 1.15) : baseAlpha * 0.22)
        : baseAlpha;

      // Exact painted-on-map size strictly fitted inside the component's rotated box
      // Lower visibility cutoff (4.2px) ensures cramped nations (Netherlands, Balkans) remain legible!
      const rawFontSize = entry.worldFontH * zoom;
      if (rawFontSize < 4.2) continue;
      const fontSize = Math.max(6.8, rawFontSize);

      const nLines = entry.lines.length;
      const lineStep = fontSize * 1.08;
      const textW = fontSize * entry.aspect;
      const textH = nLines === 2 ? fontSize * 2.08 : fontSize;
      const ca = Math.abs(Math.cos(entry.angle));
      const sa = Math.abs(Math.sin(entry.angle));
      const aabbHalfW = (textW * ca + textH * sa) * 0.5 + 3;
      const aabbHalfH = (textW * sa + textH * ca) * 0.5 + 2;

      for (let wrap = minWrap; wrap <= maxWrap; wrap++) {
        const wx = entry.x + wrap * WORLD_W;
        const sx = this.cssWidth * 0.5 + (wx - camera.x) * zoom;
        const sy = this.cssHeight * 0.5 + (entry.y - camera.y) * zoom;
        if (sx < -aabbHalfW * 2 || sx > this.cssWidth + aabbHalfW * 2 || sy < 36 || sy > this.cssHeight - 24) continue;

        placedBoxes.push([sx - aabbHalfW, sy - aabbHalfH, sx + aabbHalfW, sy + aabbHalfH]);

        ctx.save();
        ctx.translate(sx, sy);
        if (entry.angle !== 0) ctx.rotate(entry.angle);
        ctx.font = `700 ${fontSize.toFixed(1)}px "Bahnschrift", "Segoe UI", system-ui, sans-serif`;
        ctx.lineWidth = Math.max(1.8, Math.min(5.0, fontSize * 0.16));
        ctx.strokeStyle = `rgba(7, 11, 15, ${(0.86 * alpha).toFixed(2)})`;
        ctx.fillStyle = isFocused
          ? `rgba(255, 236, 170, ${(0.98 * alpha).toFixed(2)})`
          : `rgba(234, 240, 244, ${(0.95 * alpha).toFixed(2)})`;

        if (nLines === 1) {
          ctx.strokeText(entry.lines[0], 0, 0);
          ctx.fillText(entry.lines[0], 0, 0);
        } else {
          const y0 = -lineStep * 0.5;
          ctx.strokeText(entry.lines[0], 0, y0);
          ctx.fillText(entry.lines[0], 0, y0);
          ctx.strokeText(entry.lines[1], 0, y0 + lineStep);
          ctx.fillText(entry.lines[1], 0, y0 + lineStep);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  }

  _drawCitySymbols(ctx, camera) {
    const zoom = camera.zoom;
    if (zoom < 3.6) return [];

    let minPop = 3_500_000;
    let maxSymbols = 90;
    let showAllCaps = false;
    if (zoom >= 6.0)  { minPop = 1_000_000; maxSymbols = 260; showAllCaps = true; }
    if (zoom >= 11.0) { minPop = 250_000;   maxSymbols = 620; showAllCaps = true; }
    if (zoom >= 18.0) { minPop = 0;         maxSymbols = 1200; showAllCaps = true; }

    const halfWorldW = (this.cssWidth * 0.5) / zoom;
    const minWrap = Math.floor((camera.x - halfWorldW) / WORLD_W);
    const maxWrap = Math.ceil((camera.x + halfWorldW) / WORLD_W);

    const symbolBoxes = [];
    const placed = [];
    let drawn = 0;

    ctx.save();
    for (let i = 0; i < this.places.length && drawn < maxSymbols; i++) {
      const p = this.places[i];
      if (p.pop < minPop && !(p.isCapital && showAllCaps)) continue;

      for (let wrap = minWrap; wrap <= maxWrap; wrap++) {
        const wx = p.wx + wrap * WORLD_W;
        const sx = this.cssWidth * 0.5 + (wx - camera.x) * zoom;
        const sy = this.cssHeight * 0.5 + (p.wy - camera.y) * zoom;
        if (sx < -20 || sx > this.cssWidth + 20 || sy < 44 || sy > this.cssHeight - 36) continue;

        const sBox = [sx - 5, sy - 5, sx + 5, sy + 5];
        let symHit = false;
        for (let b = 0; b < symbolBoxes.length; b++) {
          const o = symbolBoxes[b];
          if (sBox[0] < o[2] && sBox[2] > o[0] && sBox[1] < o[3] && sBox[3] > o[1]) {
            symHit = true;
            break;
          }
        }
        if (symHit) continue;
        symbolBoxes.push(sBox);

        if (p.isCapital) {
          ctx.fillStyle = '#0b0f13';
          ctx.fillRect(sx - 3.6, sy - 3.6, 7.2, 7.2);
          ctx.fillStyle = '#d4ab50';
          ctx.fillRect(sx - 2.3, sy - 2.3, 4.6, 4.6);
        } else {
          ctx.beginPath();
          ctx.arc(sx, sy, 2.5, 0, Math.PI * 2);
          ctx.fillStyle = '#0b0f13';
          ctx.fill();
          ctx.strokeStyle = '#cfd7dd';
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }
        placed.push({ p, sx, sy });
        drawn++;
      }
    }
    ctx.restore();
    return placed;
  }

  _drawCityLabels(ctx, camera, visibleCities, countryBoxes) {
    const zoom = camera.zoom;
    const labelAlpha = smoothstep(14.5, 19.5, zoom);
    if (labelAlpha <= 0.02) return;

    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const fontSize = zoom >= 24 ? 11.5 : 10.5;
    ctx.font = `600 ${fontSize}px "Bahnschrift", "Segoe UI", system-ui, sans-serif`;

    const textBoxes = countryBoxes.slice();
    for (let i = 0; i < visibleCities.length; i++) {
      const { p, sx, sy } = visibleCities[i];
      const labelW = ctx.measureText(p.name).width + 12;
      const tBox = [sx + 4, sy - 8, sx + 4 + labelW, sy + 8];
      let txtHit = false;
      for (let b = 0; b < textBoxes.length; b++) {
        const o = textBoxes[b];
        if (tBox[0] < o[2] && tBox[2] > o[0] && tBox[1] < o[3] && tBox[3] > o[1]) {
          txtHit = true;
          break;
        }
      }
      if (txtHit) continue;
      textBoxes.push(tBox);

      const tx = sx + 7;
      ctx.lineWidth = 2.8;
      ctx.strokeStyle = `rgba(9, 13, 17, ${(0.86 * labelAlpha).toFixed(2)})`;
      ctx.strokeText(p.name, tx, sy);
      ctx.fillStyle = p.isCapital
        ? `rgba(229, 212, 161, ${labelAlpha.toFixed(2)})`
        : `rgba(207, 215, 221, ${labelAlpha.toFixed(2)})`;
      ctx.fillText(p.name, tx, sy);
    }
    ctx.restore();
  }
}
