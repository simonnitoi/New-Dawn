/**
 * New Dawn — Canvas2D Tactical Overlay (Country Labels, District Labels, Cities & Graticule)
 * Synchronized pixel-for-pixel with the cylindrical WebGL2 camera.
 */

import { WORLD_W, WORLD_H, LAT_NORTH, LAT_SOUTH, MAP_MODE } from '../core/constants.js';
import { hexToWorld, millerY } from '../core/hexMath.js';

const Y_NORTH = millerY(LAT_NORTH);
const Y_SOUTH = millerY(LAT_SOUTH);
const Y_SPAN = Y_NORTH - Y_SOUTH;

export class TacticalOverlay {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.places = [];
    this.countries = [];
    this.districts = [];
    this.showCountries = true;
    this.showDistricts = true;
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
    this.countries = political.countries;
    this.districts = political.districts;
  }

  resize(cssW, cssH, dpr = window.devicePixelRatio || 1) {
    this.cssWidth = Math.max(1, cssW);
    this.cssHeight = Math.max(1, cssH);
    this.dpr = Math.min(dpr, 2.0);
    this.canvas.width = Math.round(this.cssWidth * this.dpr);
    this.canvas.height = Math.round(this.cssHeight * this.dpr);
  }

  render(camera, mapMode = MAP_MODE.POLITICAL) {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssWidth, this.cssHeight);

    if (this.showGraticule) {
      this._drawGraticule(ctx, camera);
    }
    // Shared screen-space collision boxes prevent country, district, and city labels from overlapping
    const placedBoxes = [];
    if (this.showCountries && this.countries.length > 0 && mapMode !== MAP_MODE.DISTRICTS) {
      this._drawCountryLabels(ctx, camera, mapMode, placedBoxes);
    }
    if (this.showDistricts && this.districts.length > 0 && (mapMode === MAP_MODE.DISTRICTS || camera.zoom >= 13.5)) {
      this._drawDistrictLabels(ctx, camera, mapMode, placedBoxes);
    }
    if (this.showCities && this.places.length > 0) {
      this._drawCities(ctx, camera, mapMode, placedBoxes);
    }
  }

  _drawGraticule(ctx, camera) {
    ctx.save();
    ctx.lineWidth = 1;
    ctx.font = '10px "Cascadia Mono", Consolas, monospace';
    ctx.fillStyle = 'rgba(145, 168, 185, 0.36)';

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

  _drawCountryLabels(ctx, camera, mapMode, placedBoxes) {
    const zoom = camera.zoom;
    // Fade country labels gently out at deep tactical zoom so cities & hexes dominate
    const zoomAlpha = zoom > 18 ? Math.max(0.18, 1.0 - (zoom - 18) / 22) : 1.0;
    const modeAlpha = mapMode === MAP_MODE.POLITICAL ? 0.92 : 0.62;
    const alpha = zoomAlpha * modeAlpha;
    if (alpha <= 0.05) return;

    const halfWorldW = (this.cssWidth * 0.5) / zoom;
    const minWrap = Math.floor((camera.x - halfWorldW) / WORLD_W);
    const maxWrap = Math.ceil((camera.x + halfWorldW) / WORLD_W);

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < this.countries.length; i++) {
      const c = this.countries[i];
      if (c.hexCount === 0) continue;

      // Pixel width budget of this nation's core landmass
      const approxPx = c.labelSpan * zoom;
      if (approxPx < 24) continue;

      const fontSize = Math.max(9.5, Math.min(24, approxPx * 0.165));
      const label = c.name.toUpperCase();
      ctx.font = `700 ${fontSize.toFixed(1)}px "Bahnschrift", "Segoe UI", system-ui, sans-serif`;
      const textW = ctx.measureText(label).width;
      if (textW > approxPx * 1.45 && zoom < 12) continue;

      for (let wrap = minWrap; wrap <= maxWrap; wrap++) {
        const wx = c.labelX + wrap * WORLD_W;
        const sx = this.cssWidth * 0.5 + (wx - camera.x) * zoom;
        const sy = this.cssHeight * 0.5 + (c.labelY - camera.y) * zoom;
        if (sx < -120 || sx > this.cssWidth + 120 || sy < 44 || sy > this.cssHeight - 30) continue;

        const padX = textW * 0.52 + 6;
        const padY = fontSize * 0.55 + 3;
        const box = [sx - padX, sy - padY, sx + padX, sy + padY];
        let hit = false;
        for (let b = 0; b < placedBoxes.length; b++) {
          const o = placedBoxes[b];
          if (box[0] < o[2] && box[2] > o[0] && box[1] < o[3] && box[3] > o[1]) {
            hit = true;
            break;
          }
        }
        if (hit) continue;
        placedBoxes.push(box);

        ctx.lineWidth = Math.max(2.5, fontSize * 0.22);
        ctx.strokeStyle = `rgba(8, 12, 16, ${(0.82 * alpha).toFixed(2)})`;
        ctx.strokeText(label, sx, sy);
        ctx.fillStyle = `rgba(232, 238, 242, ${(0.92 * alpha).toFixed(2)})`;
        ctx.fillText(label, sx, sy);
      }
    }
    ctx.restore();
  }

  _drawDistrictLabels(ctx, camera, mapMode, placedBoxes) {
    const zoom = camera.zoom;
    const minSpanPx = mapMode === MAP_MODE.DISTRICTS ? 34 : 58;
    const halfWorldW = (this.cssWidth * 0.5) / zoom;
    const minWrap = Math.floor((camera.x - halfWorldW) / WORLD_W);
    const maxWrap = Math.ceil((camera.x + halfWorldW) / WORLD_W);

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const fontSize = mapMode === MAP_MODE.DISTRICTS ? 10.5 : 9.5;
    ctx.font = `600 ${fontSize}px "Cascadia Mono", Consolas, monospace`;

    for (let i = 0; i < this.districts.length; i++) {
      const d = this.districts[i];
      const approxPx = Math.sqrt(d.hexCount) * zoom;
      if (approxPx < minSpanPx) continue;

      const label = d.name;
      const textW = ctx.measureText(label).width;
      if (textW > approxPx * 1.35) continue;

      for (let wrap = minWrap; wrap <= maxWrap; wrap++) {
        const wx = d.centerX + wrap * WORLD_W;
        const sx = this.cssWidth * 0.5 + (wx - camera.x) * zoom;
        const sy = this.cssHeight * 0.5 + (d.centerY - camera.y) * zoom;
        if (sx < -80 || sx > this.cssWidth + 80 || sy < 44 || sy > this.cssHeight - 36) continue;

        const box = [sx - textW * 0.55, sy - 8, sx + textW * 0.55, sy + 8];
        let hit = false;
        for (let b = 0; b < placedBoxes.length; b++) {
          const o = placedBoxes[b];
          if (box[0] < o[2] && box[2] > o[0] && box[1] < o[3] && box[3] > o[1]) {
            hit = true;
            break;
          }
        }
        if (hit) continue;
        placedBoxes.push(box);

        const alpha = mapMode === MAP_MODE.DISTRICTS ? 0.90 : 0.62;
        ctx.lineWidth = 2.6;
        ctx.strokeStyle = `rgba(9, 13, 17, ${(0.82 * alpha).toFixed(2)})`;
        ctx.strokeText(label, sx, sy);
        ctx.fillStyle = mapMode === MAP_MODE.DISTRICTS
          ? `rgba(235, 214, 152, ${alpha})`
          : `rgba(195, 208, 218, ${alpha})`;
        ctx.fillText(label, sx, sy);
      }
    }
    ctx.restore();
  }

  _drawCities(ctx, camera, mapMode, placedBoxes) {
    const zoom = camera.zoom;
    // In Political/Districts mode at global zoom, let country names breathe; reveal cities cleanly on zoom
    if ((mapMode === MAP_MODE.POLITICAL || mapMode === MAP_MODE.DISTRICTS) && zoom < 4.0) {
      return;
    }

    let minPop = 5_000_000;
    let maxLabels = 42;
    let showAllCaps = false;
    if (zoom >= 3.4) { minPop = 1_600_000; maxLabels = 130; }
    if (zoom >= 6.5) { minPop = 450_000;   maxLabels = 360; showAllCaps = true; }
    if (zoom >= 12.0) { minPop = 120_000;  maxLabels = 700; showAllCaps = true; }
    if (zoom >= 20.0) { minPop = 0;        maxLabels = 1200; showAllCaps = true; }

    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const fontSize = zoom >= 16 ? 11.5 : 10.5;
    ctx.font = `600 ${fontSize}px "Bahnschrift", "Segoe UI", system-ui, sans-serif`;

    const halfWorldW = (this.cssWidth * 0.5) / zoom;
    const minWrap = Math.floor((camera.x - halfWorldW) / WORLD_W);
    const maxWrap = Math.ceil((camera.x + halfWorldW) / WORLD_W);

    let drawn = 0;

    for (let i = 0; i < this.places.length && drawn < maxLabels; i++) {
      const p = this.places[i];
      if (p.pop < minPop && !(p.isCapital && showAllCaps)) continue;

      for (let wrap = minWrap; wrap <= maxWrap; wrap++) {
        const wx = p.wx + wrap * WORLD_W;
        const sx = this.cssWidth * 0.5 + (wx - camera.x) * zoom;
        const sy = this.cssHeight * 0.5 + (p.wy - camera.y) * zoom;
        if (sx < -40 || sx > this.cssWidth + 40 || sy < 44 || sy > this.cssHeight - 36) continue;

        const labelW = ctx.measureText(p.name).width + 14;
        const box = [sx - 4, sy - 9, sx + labelW, sy + 9];
        let collides = false;
        for (let b = 0; b < placedBoxes.length; b++) {
          const o = placedBoxes[b];
          if (box[0] < o[2] && box[2] > o[0] && box[1] < o[3] && box[3] > o[1]) {
            collides = true;
            break;
          }
        }
        if (collides) continue;
        placedBoxes.push(box);

        if (p.isCapital) {
          ctx.fillStyle = '#0d1114';
          ctx.fillRect(sx - 3.5, sy - 3.5, 7, 7);
          ctx.fillStyle = '#c8a24b';
          ctx.fillRect(sx - 2.2, sy - 2.2, 4.4, 4.4);
        } else {
          ctx.beginPath();
          ctx.arc(sx, sy, 2.5, 0, Math.PI * 2);
          ctx.fillStyle = '#0d1114';
          ctx.fill();
          ctx.strokeStyle = '#d6dce0';
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }

        const tx = sx + 7;
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(9, 13, 17, 0.85)';
        ctx.strokeText(p.name, tx, sy);
        ctx.fillStyle = p.isCapital ? '#e5d4a1' : '#cfd7dd';
        ctx.fillText(p.name, tx, sy);
        drawn++;
      }
    }
    ctx.restore();
  }
}
