/**
 * New Dawn — Main Entrypoint (Chunk 1 Step 2)
 * Inflates embedded gzipped GIS & political buffers, boots PoliticalState + WebGL2 + Overlay + HUD.
 */

import { MAP_MODE } from './core/constants.js';
import { base64ToBytes, gunzipBytes, unpackWorldHexes } from './core/binaryCodec.js';
import { PoliticalState } from './sim/politicalState.js';
import { MapCamera } from './render/camera.js';
import { WebGLHexMap } from './render/webglMap.js';
import { TacticalOverlay } from './render/tacticalOverlay.js';
import { Step2HUD } from './ui/hud.js';

async function bootstrap() {
  const statusEl = document.getElementById('load-status');
  const overlayEl = document.getElementById('loading-overlay');

  try {
    statusEl.textContent = 'DECOMPRESSING 800×400 EARTH THEATER & POLITICAL BORDERS...';
    const embedded = window.__NEW_DAWN_DATA__;
    if (!embedded || !embedded.worldHexesB64 || !embedded.worldMetaB64) {
      throw new Error('Embedded map/political data missing. Rebuild via node tools/build.mjs.');
    }

    const [hexBytes, metaBytes, placesBytes] = await Promise.all([
      gunzipBytes(base64ToBytes(embedded.worldHexesB64)),
      gunzipBytes(base64ToBytes(embedded.worldMetaB64)),
      embedded.worldPlacesB64 ? gunzipBytes(base64ToBytes(embedded.worldPlacesB64)) : Promise.resolve(null),
    ]);

    const world = unpackWorldHexes(
      hexBytes.buffer.slice(hexBytes.byteOffset, hexBytes.byteOffset + hexBytes.byteLength)
    );
    const meta = JSON.parse(new TextDecoder().decode(metaBytes));
    const places = placesBytes ? JSON.parse(new TextDecoder().decode(placesBytes)) : [];
    const political = new PoliticalState(world, meta);

    statusEl.textContent = 'INITIALIZING WEBGL2 POLITICAL & TERRAIN ENGINE...';
    const viewport = document.getElementById('viewport');
    const glCanvas = document.getElementById('map-gl');
    const ovCanvas = document.getElementById('map-overlay');

    const camera = new MapCamera(window.innerWidth, window.innerHeight);
    const renderer = new WebGLHexMap(glCanvas);
    const overlay = new TacticalOverlay(ovCanvas);

    renderer.uploadWorldData(world);
    renderer.uploadCountryPalette(political.countries);
    renderer.uploadPoliticalState(political);
    overlay.setPlaces(places);
    overlay.setPolitical(political);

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

    const hud = new Step2HUD({ world, political, places, renderer, overlay, camera });

    // Input wiring: Left-click inspects (or paints in Border Sandbox); Drag pans (Middle-drag always pans)
    let dragStartX = 0;
    let dragStartY = 0;
    let isPainting = false;
    let lastMoveTime = performance.now();

    viewport.addEventListener('contextmenu', (e) => {
      e.preventDefault();
    });

    viewport.addEventListener('mousedown', (e) => {
      // Right-click: toggle Country Focus spotlight AND clear left-click hex/district selector
      if (e.button === 2) {
        const hit = camera.screenToHex(e.clientX, e.clientY);
        if (hit.idx >= 0) {
          const ctrlId = political.controllerId[hit.idx];
          if (ctrlId > 0) {
            renderer.focusedCountry = (renderer.focusedCountry === ctrlId) ? 0 : ctrlId;
          } else {
            renderer.focusedCountry = 0;
          }
        } else {
          renderer.focusedCountry = 0;
        }
        hud.clearSelection();
        return;
      }

      if (e.button !== 0 && e.button !== 1) return;
      const paintingMode = (e.button === 0 && hud.brushMode !== 'inspect');
      if (paintingMode) {
        isPainting = true;
        const hit = camera.screenToHex(e.clientX, e.clientY);
        if (hit.idx >= 0) {
          renderer.selectedHex = { col: hit.col, row: hit.row };
          hud.applyBrushAt(hit);
        }
        return;
      }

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
      if (isPainting && (e.target === glCanvas || e.target === viewport)) {
        const hit = camera.screenToHex(e.clientX, e.clientY);
        if (hit.idx >= 0) {
          renderer.hoverHex = { col: hit.col, row: hit.row };
          renderer.selectedHex = { col: hit.col, row: hit.row };
          hud.applyBrushAt(hit);
          hud.updateHover(hit);
        }
        return;
      }

      if (camera.isDragging) {
        const dx = e.clientX - camera.lastMouseX;
        const dy = e.clientY - camera.lastMouseY;
        if (Math.hypot(e.clientX - dragStartX, e.clientY - dragStartY) > 4) {
          camera.dragMoved = true;
        }
        camera.panByPixels(dx, dy);
        const dt = Math.max(0.008, (now - lastMoveTime) / 1000);
        camera.vx = (dx / dt) * 0.35;
        camera.vy = (dy / dt) * 0.35;
        camera.lastMouseX = e.clientX;
        camera.lastMouseY = e.clientY;
        lastMoveTime = now;
      }

      if (e.target === glCanvas || e.target === viewport) {
        const hit = camera.screenToHex(e.clientX, e.clientY);
        renderer.hoverHex = hit.idx >= 0 ? { col: hit.col, row: hit.row } : { col: -1, row: -1 };
        hud.updateHover(hit);
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (isPainting) {
        isPainting = false;
        return;
      }
      if (!camera.isDragging) return;
      camera.isDragging = false;
      viewport.classList.remove('dragging');
      if (!camera.dragMoved && (e.target === glCanvas || e.target === viewport)) {
        const hit = camera.screenToHex(e.clientX, e.clientY);
        if (hit.idx >= 0) {
          renderer.selectedHex = { col: hit.col, row: hit.row };
          // If a country is currently right-click highlighted, left-clicking another country switches the highlight to it
          const ctrlId = political.controllerId[hit.idx];
          if (renderer.focusedCountry > 0 && ctrlId > 0) {
            renderer.focusedCountry = ctrlId;
          }
          hud.inspectHex(hit);
        } else {
          hud.clearSelection();
        }
      }
    });

    viewport.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = Math.pow(1.0016, -e.deltaY);
      camera.zoomAt(e.clientX, e.clientY, factor);
    }, { passive: false });

    window.addEventListener('keydown', (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;
      camera.keys.add(e.code);
      if (e.key === '1') hud.setMapMode(MAP_MODE.POLITICAL);
      else if (e.key === '2') hud.setMapMode(MAP_MODE.DISTRICTS);
      else if (e.key === '3') hud.setMapMode(MAP_MODE.TERRAIN);
      else if (e.key === '4') hud.setMapMode(MAP_MODE.POPULATION);
      else if (e.key === '5') hud.setMapMode(MAP_MODE.ELEVATION);
      else if (e.key === 'Escape') {
        hud.setBrushMode('inspect');
        renderer.focusedCountry = 0;
        hud.clearSelection();
      }
    });

    window.addEventListener('keyup', (e) => {
      camera.keys.delete(e.code);
    });

    window.__NEW_DAWN__ = { world, political, places, camera, renderer, overlay, hud };

    overlayEl.classList.add('hidden');
    setTimeout(() => overlayEl.remove(), 300);

    let lastTs = performance.now();
    let lastLabelSyncTs = 0;
    let fpsAccum = 0;
    let fpsFrames = 0;
    let smoothFps = 60;

    function frame(ts) {
      const dt = Math.min(0.05, (ts - lastTs) / 1000);
      lastTs = ts;

      camera.update(dt);
      if (political.dirty) {
        renderer.uploadPoliticalState(political);
      }
      if (political.labelsResetFlag) {
        political.labelsResetFlag = false;
        overlay.syncCountryLabels();
      } else if (political.dirtyLabelCountries.size > 0 && (!isPainting || (ts - lastLabelSyncTs) >= 90)) {
        const updated = political.flushDirtyLabels();
        if (updated.length > 0) overlay.syncCountryLabels(updated);
        lastLabelSyncTs = ts;
      }
      renderer.render(camera, ts * 0.001);
      overlay.render(camera, renderer.mapMode, renderer.focusedCountry);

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
