/**
 * New Dawn — Canvas2D Tactical Overlay (City Markers, Lat/Lon Graticule & Scale Bar)
 * Synchronized pixel-for-pixel with the cylindrical WebGL2 camera.
 */

import { WORLD_W, WORLD_H, LAT_NORTH, LAT_SOUTH } from '../core/constants.js';
import { hexToWorld, millerY } from '../core/hexMath.js';

const Y_NORTH = millerY(LAT_NORTH);
const Y_SOUTH = millerY(LAT_SOUTH);
const Y_SPAN = Y_NORTH - Y_SOUTH;

export class TacticalOverlay {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.places = [];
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

  resize(cssW, cssH, dpr = window.devicePixelRatio || 1) {
    this.cssWidth = Math.max(1, cssW);
    this.cssHeight = Math.max(1, cssH);
    this.dpr = Math.min(dpr, 2.0);
    this.canvas.width = Math.round(this.cssWidth * this.dpr);
    this.canvas.height = Math.round(this.cssHeight * this.dpr);
  }

  render(camera) {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssWidth, this.cssHeight);

    if (this.showGraticule) {
      this._drawGraticule(ctx, camera);
    }
    if (this.showCities && this.places.length > 0) {
      this._drawCities(ctx, camera);
    }
  }

  _drawGraticule(ctx, camera) {
    ctx.save();
    ctx.strokeStyle = 'rgba(130, 165, 190, 0.10)';
    ctx.lineWidth = 1;
    ctx.font = '10px "Cascadia Mono", Consolas, monospace';
    ctx.fillStyle = 'rgba(145, 168, 185, 0.38)';

    // Latitude parallels (every 30 deg, plus Equator highlighted)
    for (const lat of [-30, 0, 30, 60]) {
      const yFrac = (Y_NORTH - millerY(lat)) / Y_SPAN;
      const wy = yFrac * WORLD_H;
      const sy = this.cssHeight * 0.5 + (wy - camera.y) * camera.zoom;
      if (sy < -10 || sy > this.cssHeight + 10) continue;
      ctx.beginPath();
      ctx.strokeStyle = lat === 0 ? 'rgba(200, 162, 75, 0.17)' : 'rgba(130, 165, 190, 0.09)';
      ctx.moveTo(0, sy);
      ctx.lineTo(this.cssWidth, sy);
      ctx.stroke();
      const lbl = lat === 0 ? '0° EQ' : `${Math.abs(lat)}°${lat > 0 ? 'N' : 'S'}`;
      ctx.fillText(lbl, 10, sy - 4);
    }

    // Longitude meridians every 30 deg (wrapped smoothly across viewport)
    const halfWorldW = (this.cssWidth * 0.5) / camera.zoom;
    const minLonStep = Math.floor((camera.x - halfWorldW) / (WORLD_W / 12)) - 1;
    const maxLonStep = Math.ceil((camera.x + halfWorldW) / (WORLD_W / 12)) + 1;
    ctx.strokeStyle = 'rgba(130, 165, 190, 0.08)';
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

  _drawCities(ctx, camera) {
    const zoom = camera.zoom;
    // Progressive density by zoom so global view stays clean and zooming in reveals ~1,000+ cities
    let minPop = 5_000_000;
    let maxLabels = 42;
    let showAllCaps = false;
    if (zoom >= 3.4) { minPop = 1_600_000; maxLabels = 130; }
    if (zoom >= 6.5) { minPop = 450_000;   maxLabels = 360; showAllCaps = true; }
    if (zoom >= 12.0) { minPop = 120_000;  maxLabels = 700; showAllCaps = true; }
    if (zoom >= 20.0) { minPop = 0;        maxLabels = 1200; showAllCaps = true; }

    ctx.save();
    ctx.textBaseline = 'middle';
    const fontSize = zoom >= 16 ? 11.5 : 10.5;
    ctx.font = `600 ${fontSize}px "Bahnschrift", "Segoe UI", system-ui, sans-serif`;

    // Repeat copies across cylindrical wraps that intersect the viewport
    const halfWorldW = (this.cssWidth * 0.5) / zoom;
    const minWrap = Math.floor((camera.x - halfWorldW) / WORLD_W);
    const maxWrap = Math.ceil((camera.x + halfWorldW) / WORLD_W);

    let drawn = 0;
    const placedBoxes = [];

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

        // Tactical city marker (amber square for capitals, hollow pip for metros)
        if (p.isCapital) {
          ctx.fillStyle = '#0d1114';
          ctx.fillRect(sx - 3.5, sy - 3.5, 7, 7);
          ctx.fillStyle = '#c8a24b';
          ctx.fillRect(sx - 2.2, sy - 2.2, 4.4, 4.4);
        } else {
          ctx.beginPath();
          ctx.arc(sx, sy, 2.6, 0, Math.PI * 2);
          ctx.fillStyle = '#0d1114';
          ctx.fill();
          ctx.strokeStyle = '#d6dce0';
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }

        // Crisp readable haloed label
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
