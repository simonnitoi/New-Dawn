/**
 * New Dawn — Main Entrypoint (Chunk 1 Step 1)
 * Inflates embedded gzipped GIS buffers, boots WebGL2 + Canvas2D + HUD, and runs at 60 FPS.
 */

import { MAP_MODE } from './core/constants.js';
import { base64ToBytes, gunzipBytes, unpackWorldHexes } from './core/binaryCodec.js';
import { MapCamera } from './render/camera.js';
import { WebGLHexMap } from './render/webglMap.js';
import { TacticalOverlay } from './render/tacticalOverlay.js';
import { Step1HUD } from './ui/hud.js';

async function bootstrap() {
  const statusEl = document.getElementById('load-status');
  const overlayEl = document.getElementById('loading-overlay');

  try {
    statusEl.textContent = 'DECOMPRESSING 800×400 EARTH HEX THEATER...';
    const embedded = window.__NEW_DAWN_DATA__;
    if (!embedded || !embedded.worldHexesB64) {
      throw new Error('Embedded world_hexes data missing. Rebuild via node tools/build.mjs.');
    }

    const [hexBytes, placesBytes] = await Promise.all([
      gunzipBytes(base64ToBytes(embedded.worldHexesB64)),
      embedded.worldPlacesB64 ? gunzipBytes(base64ToBytes(embedded.worldPlacesB64)) : Promise.resolve(null),
    ]);

    const world = unpackWorldHexes(
      hexBytes.buffer.slice(hexBytes.byteOffset, hexBytes.byteOffset + hexBytes.byteLength)
    );
    const places = placesBytes ? JSON.parse(new TextDecoder().decode(placesBytes)) : [];

    statusEl.textContent = 'INITIALIZING WEBGL2 ANALYTICAL HEX ENGINE...';
    const viewport = document.getElementById('viewport');
    const glCanvas = document.getElementById('map-gl');
    const ovCanvas = document.getElementById('map-overlay');

    const camera = new MapCamera(window.innerWidth, window.innerHeight);
    const renderer = new WebGLHexMap(glCanvas);
    const overlay = new TacticalOverlay(ovCanvas);

    renderer.uploadWorldData(world);
    overlay.setPlaces(places);

    const handleResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const dpr = window.devicePixelRatio || 1;
      camera.resize(w, h);
      renderer.resize(w, h, dpr);
      overlay.resize(w, h, dpr);
    };
    window.addEventListener('resize', handleResize);
    handleResize();

    const hud = new Step1HUD({ world, places, renderer, overlay, camera });

    // Input wiring (mouse drag, cursor-anchored wheel zoom, click-to-inspect, keyboard)
    let dragStartX = 0;
    let dragStartY = 0;
    let lastMoveTime = performance.now();

    viewport.addEventListener('mousedown', (e) => {
      if (e.button !== 0 && e.button !== 1) return;
      camera.isDragging = true;
      camera.dragMoved = false;
      camera.vx = 0;
      camera.vy = 0;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      camera.lastMouseX = e.clientX;
      camera.lastMouseY = e.clientY;
      lastMoveTime = performance.now();
      viewport.classList.add('dragging');
    });

    window.addEventListener('mousemove', (e) => {
      const now = performance.now();
      if (camera.isDragging) {
        const dx = e.clientX - camera.lastMouseX;
        const dy = e.clientY - camera.lastMouseY;
        if (Math.hypot(e.clientX - dragStartX, e.clientY - dragStartY) > 4) {
          camera.dragMoved = true;
        }
        camera.panByPixels(dx, dy);
        const dt = Math.max(0.008, (now - lastMoveTime) / 1000);
        camera.vx = dx / dt * 0.35;
        camera.vy = dy / dt * 0.35;
        camera.lastMouseX = e.clientX;
        camera.lastMouseY = e.clientY;
        lastMoveTime = now;
      }

      if (e.target === glCanvas || e.target === viewport) {
        const hit = camera.screenToHex(e.clientX, e.clientY);
        if (hit.idx >= 0) {
          renderer.hoverHex = { col: hit.col, row: hit.row };
        } else {
          renderer.hoverHex = { col: -1, row: -1 };
        }
        hud.updateHover(hit);
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (!camera.isDragging) return;
      camera.isDragging = false;
      viewport.classList.remove('dragging');
      if (!camera.dragMoved && (e.target === glCanvas || e.target === viewport)) {
        const hit = camera.screenToHex(e.clientX, e.clientY);
        if (hit.idx >= 0) {
          renderer.selectedHex = { col: hit.col, row: hit.row };
          hud.inspectHex(hit);
        } else {
          renderer.selectedHex = { col: -1, row: -1 };
          hud.inspectHex(null);
        }
      }
    });

    viewport.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = Math.pow(1.0016, -e.deltaY);
      camera.zoomAt(e.clientX, e.clientY, factor);
    }, { passive: false });

    window.addEventListener('keydown', (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      camera.keys.add(e.code);
      if (e.key === '1') hud.setMapMode(MAP_MODE.TERRAIN);
      else if (e.key === '2') hud.setMapMode(MAP_MODE.POPULATION);
      else if (e.key === '3') hud.setMapMode(MAP_MODE.ELEVATION);
      else if (e.key === 'Escape') {
        renderer.selectedHex = { col: -1, row: -1 };
        hud.inspectHex(null);
      }
    });

    window.addEventListener('keyup', (e) => {
      camera.keys.delete(e.code);
    });

    // Expose inspection hook for automated verification / future debug tools
    window.__NEW_DAWN__ = { world, places, camera, renderer, overlay, hud };

    // Fade out loading veil
    overlayEl.classList.add('hidden');
    setTimeout(() => overlayEl.remove(), 300);

    // 60 FPS Render Loop
    let lastTs = performance.now();
    let fpsAccum = 0;
    let fpsFrames = 0;
    let smoothFps = 60;

    function frame(ts) {
      const dt = Math.min(0.05, (ts - lastTs) / 1000);
      lastTs = ts;

      camera.update(dt);
      renderer.render(camera, ts * 0.001);
      overlay.render(camera);

      fpsAccum += dt;
      fpsFrames++;
      if (fpsAccum >= 0.4) {
        smoothFps = fpsFrames / fpsAccum;
        hud.updatePerformance(smoothFps, camera.zoom);
        fpsAccum = 0;
        fpsFrames = 0;
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  } catch (err) {
    console.error(err);
    statusEl.style.color = '#df6960';
    statusEl.textContent = `BOOT ERROR: ${err.message}`;
  }
}

bootstrap();
