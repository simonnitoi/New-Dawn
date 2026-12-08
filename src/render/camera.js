/**
 * New Dawn — Cylindrical Map Camera (Pan, Cursor-Anchored Zoom, Keyboard & Wraparound)
 */

import { MAP_W, WORLD_W, WORLD_H } from '../core/constants.js';
import { worldToHex } from '../core/hexMath.js';

export class MapCamera {
  constructor(viewportW = 1280, viewportH = 720) {
    this.viewW = viewportW;
    this.viewH = viewportH;

    // Start centered roughly over Europe / Atlantic / Africa (longitude ~15E, latitude ~22N)
    this.x = MAP_W * 0.53;
    this.y = WORLD_H * 0.44;
    this.zoom = Math.max(viewportW / WORLD_W * 1.05, 1.4);
    this.targetZoom = this.zoom;
    this.minZoom = 1.0;
    this.maxZoom = 120.0;

    this.vx = 0;
    this.vy = 0;
    this.keys = new Set();
    this.isDragging = false;
    this.dragMoved = false;
    this.lastMouseX = 0;
    this.lastMouseY = 0;
  }

  resize(w, h) {
    this.viewW = Math.max(1, w);
    this.viewH = Math.max(1, h);
    this.minZoom = Math.max(0.95, (this.viewW / WORLD_W) * 0.72);
    if (this.zoom < this.minZoom) {
      this.zoom = this.minZoom;
      this.targetZoom = this.minZoom;
    }
    this._clamp();
  }

  screenToWorld(sx, sy) {
    return {
      wx: this.x + (sx - this.viewW * 0.5) / this.zoom,
      wy: this.y + (sy - this.viewH * 0.5) / this.zoom,
    };
  }

  worldToScreen(wx, wy) {
    // Choose shortest wrapped horizontal offset relative to camera center
    let dx = wx - this.x;
    dx -= Math.round(dx / WORLD_W) * WORLD_W;
    return {
      sx: this.viewW * 0.5 + dx * this.zoom,
      sy: this.viewH * 0.5 + (wy - this.y) * this.zoom,
    };
  }

  screenToHex(sx, sy) {
    const { wx, wy } = this.screenToWorld(sx, sy);
    return worldToHex(wx, wy);
  }

  panByPixels(dx, dy) {
    this.x -= dx / this.zoom;
    this.y -= dy / this.zoom;
    this._clamp();
  }

  zoomAt(sx, sy, factor) {
    const before = this.screenToWorld(sx, sy);
    const nextZoom = Math.max(this.minZoom, Math.min(this.maxZoom, this.zoom * factor));
    this.zoom = nextZoom;
    this.targetZoom = nextZoom;
    // Keep cursor anchored on the same world point
    this.x = before.wx - (sx - this.viewW * 0.5) / this.zoom;
    this.y = before.wy - (sy - this.viewH * 0.5) / this.zoom;
    this._clamp();
  }

  centerOn(wx, wy, zoom = null) {
    this.x = wx;
    this.y = wy;
    if (zoom !== null) {
      this.zoom = Math.max(this.minZoom, Math.min(this.maxZoom, zoom));
      this.targetZoom = this.zoom;
    }
    this._clamp();
  }

  update(dt) {
    // Keyboard panning (WASD / Arrow keys)
    let kx = 0;
    let ky = 0;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) kx -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) kx += 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) ky -= 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) ky += 1;

    if (kx !== 0 || ky !== 0) {
      const len = Math.hypot(kx, ky);
      const speedPx = 680;
      this.x += (kx / len) * (speedPx / this.zoom) * dt;
      this.y += (ky / len) * (speedPx / this.zoom) * dt;
      this._clamp();
    } else if (!this.isDragging && (Math.abs(this.vx) > 0.05 || Math.abs(this.vy) > 0.05)) {
      this.x -= (this.vx / this.zoom) * dt;
      this.y -= (this.vy / this.zoom) * dt;
      const damp = Math.exp(-9.0 * dt);
      this.vx *= damp;
      this.vy *= damp;
      this._clamp();
    }
  }

  _clamp() {
    // Seamless cylindrical East-West wrap
    this.x = ((this.x % WORLD_W) + WORLD_W) % WORLD_W;
    // Clamp North-South with small breathing margin
    const halfViewWorldH = (this.viewH * 0.5) / this.zoom;
    const minY = Math.min(WORLD_H * 0.5, Math.max(-8.0, halfViewWorldH - 10.0));
    const maxY = Math.max(WORLD_H * 0.5, Math.min(WORLD_H + 8.0, WORLD_H - halfViewWorldH + 10.0));
    if (this.y < minY) this.y = minY;
    if (this.y > maxY) this.y = maxY;
  }
}
