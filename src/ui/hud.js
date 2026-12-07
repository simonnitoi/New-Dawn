/**
 * New Dawn — Step 1 Gritty Command-Bunker HUD Controller
 * Manages Map Modes, Hex Dossier Inspector, Theater Jumps, Display Controls, and Telemetry.
 */

import { MAP_W, MAP_H, TOTAL_HEXES, TERRAIN_INFO, GEO_FLAG, MAP_MODE } from '../core/constants.js';
import { hexToLatLon, hexWidthKm, latLonToHex, hexToWorld } from '../core/hexMath.js';

const THEATERS = [
  { label: 'Global',        lat: 20,   lon: 15,    zoom: 2.5 },
  { label: 'Europe',        lat: 48,   lon: 14,    zoom: 12.5 },
  { label: 'N. America',    lat: 41,   lon: -88,   zoom: 8.5 },
  { label: 'E. Asia',       lat: 34,   lon: 118,   zoom: 9.5 },
  { label: 'Middle East',   lat: 29,   lon: 43,    zoom: 12.0 },
  { label: 'S. Asia',       lat: 23,   lon: 79,    zoom: 10.0 },
  { label: 'Africa',        lat: 5,    lon: 22,    zoom: 6.5 },
  { label: 'S. America',    lat: -18,  lon: -60,   zoom: 6.5 },
];

function formatPop(n) {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function estimateElevMeters(elevU8, isLand) {
  if (!isLand) {
    // Ocean depth approx 0m..5500m below sea level
    const depth = Math.round(((100 - Math.min(100, elevU8)) / 88) * 5200);
    return `-${depth.toLocaleString()} m`;
  }
  const norm = Math.max(0, (elevU8 - 102) / 153);
  const meters = Math.round(norm * norm * 5600);
  return `${meters.toLocaleString()} m`;
}

function formatLatLon(lat, lon) {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${ns}, ${Math.abs(lon).toFixed(2)}°${ew}`;
}

export class Step1HUD {
  constructor({ world, places, renderer, overlay, camera }) {
    this.world = world;
    this.places = places;
    this.renderer = renderer;
    this.overlay = overlay;
    this.camera = camera;

    // Index places by hex for instant city name lookup in Hex Dossier
    this.placeByHex = new Map();
    for (const p of places) {
      const idx = p.r * MAP_W + p.c;
      if (!this.placeByHex.has(idx) || p.p > this.placeByHex.get(idx).p) {
        this.placeByHex.set(idx, p);
      }
    }

    this.elGlobalStats = document.getElementById('global-stats');
    this.elFps = document.getElementById('fps-readout');
    this.elCursor = document.getElementById('cursor-pill');
    this.elDossier = document.getElementById('dossier-body');
    this.elDossierCoord = document.getElementById('dossier-coord');
    this.elLegend = document.getElementById('legend-body');
    this.elLegendTitle = document.getElementById('legend-title');

    this._initGlobalSummary();
    this._initTheaterBar();
    this._initControls();
    this.setMapMode(MAP_MODE.TERRAIN);
  }

  _initGlobalSummary() {
    let land = 0;
    let totalPop = 0;
    for (let i = 0; i < TOTAL_HEXES; i++) {
      if (this.world.terrain[i] >= 2) land++;
      totalPop += this.world.basePop[i];
    }
    this.elGlobalStats.innerHTML =
      `<span class="telemetry-item">GRID <b>${MAP_W}×${MAP_H}</b> (${TOTAL_HEXES.toLocaleString()})</span>` +
      `<span class="telemetry-item">LAND <b>${land.toLocaleString()}</b></span>` +
      `<span class="telemetry-item accent">WORLD POP <b>${formatPop(totalPop)}</b></span>`;
  }

  _initTheaterBar() {
    const bar = document.getElementById('theater-bar');
    bar.innerHTML = '';
    for (const th of THEATERS) {
      const btn = document.createElement('button');
      btn.className = 'btn-tactical';
      btn.textContent = th.label;
      btn.addEventListener('click', () => {
        const h = latLonToHex(th.lat, th.lon);
        const w = hexToWorld(h.col, h.row);
        const z = th.label === 'Global'
          ? Math.max(this.camera.minZoom, (this.camera.viewW / MAP_W) * 1.02)
          : th.zoom;
        this.camera.centerOn(w.x, w.y, z);
      });
      bar.appendChild(btn);
    }
  }

  _initControls() {
    this.modeButtons = Array.from(document.querySelectorAll('[data-map-mode]'));
    for (const btn of this.modeButtons) {
      btn.addEventListener('click', () => {
        this.setMapMode(Number(btn.dataset.mapMode));
      });
    }

    const gridSlider = document.getElementById('slider-grid');
    gridSlider.addEventListener('input', () => {
      this.renderer.gridOpacity = Number(gridSlider.value) / 100;
    });

    const reliefSlider = document.getElementById('slider-relief');
    reliefSlider.addEventListener('input', () => {
      this.renderer.reliefStrength = Number(reliefSlider.value) / 100;
    });

    const btnCities = document.getElementById('toggle-cities');
    btnCities.addEventListener('click', () => {
      this.overlay.showCities = !this.overlay.showCities;
      btnCities.classList.toggle('active', this.overlay.showCities);
    });

    const btnGrat = document.getElementById('toggle-graticule');
    btnGrat.addEventListener('click', () => {
      this.overlay.showGraticule = !this.overlay.showGraticule;
      btnGrat.classList.toggle('active', this.overlay.showGraticule);
    });
  }

  setMapMode(mode) {
    this.renderer.mapMode = mode;
    for (const btn of this.modeButtons) {
      btn.classList.toggle('active', Number(btn.dataset.mapMode) === mode);
    }
    this._renderLegend(mode);
  }

  _renderLegend(mode) {
    if (mode === MAP_MODE.TERRAIN) {
      this.elLegendTitle.textContent = 'TERRAIN CLASSIFICATION (14)';
      this.elLegend.innerHTML = `<div class="legend-grid">${
        TERRAIN_INFO.map((t) =>
          `<div class="legend-item"><span class="legend-dot" style="background:${t.color}"></span><span>${t.name}</span></div>`
        ).join('')
      }</div>`;
    } else if (mode === MAP_MODE.POPULATION) {
      this.elLegendTitle.textContent = '2025 HEX POPULATION DENSITY (LOG)';
      this.elLegend.innerHTML =
        `<div class="ramp-bar" style="background:linear-gradient(90deg,#1d2226 0%,#374635 20%,#94782f 48%,#d66b25 72%,#f2382e 90%,#ffe09e 100%)"></div>` +
        `<div class="ramp-labels"><span>&lt;1K</span><span>25K</span><span>250K</span><span>2.5M</span><span>25M+</span></div>`;
    } else {
      this.elLegendTitle.textContent = 'ELEVATION & BATHYMETRY RELIEF';
      this.elLegend.innerHTML =
        `<div class="ramp-bar" style="background:linear-gradient(90deg,#08111b 0%,#203e4f 34%,#324e39 36%,#6a7146 54%,#8d7045 72%,#75523e 86%,#c2c7cd 100%)"></div>` +
        `<div class="ramp-labels"><span>-5000m</span><span>Sea</span><span>0m</span><span>1500m</span><span>5000m+</span></div>`;
    }
  }

  updateHover(hex) {
    if (!hex || hex.idx < 0) {
      this.elCursor.innerHTML = `<span>OUT OF BOUNDS</span>`;
      return;
    }
    const tInfo = TERRAIN_INFO[this.world.terrain[hex.idx]];
    const pop = this.world.basePop[hex.idx];
    const ll = hexToLatLon(hex.col, hex.row);
    const place = this.placeByHex.get(hex.idx);
    const cityStr = place ? `<span>CITY <b>${place.n}</b></span>` : '';
    this.elCursor.innerHTML =
      `<span>HEX <b>${hex.col},${hex.row}</b></span>` +
      `<span><b>${formatLatLon(ll.lat, ll.lon)}</b></span>` +
      `<span><b>${tInfo.name}</b></span>` +
      `<span>POP <b>${pop > 0 ? pop.toLocaleString() : '—'}</b></span>` +
      cityStr;
  }

  inspectHex(hex) {
    if (!hex || hex.idx < 0) {
      this.elDossierCoord.textContent = 'NO SELECTION';
      this.elDossier.innerHTML = `<div class="dossier-empty">Click any hex tile on the map to inspect terrain, elevation, rivers, and 2025 population.<br><br>Controls: Drag / WASD to pan · Scroll to zoom · Keys 1–3 switch map modes.</div>`;
      return;
    }

    const idx = hex.idx;
    const tInfo = TERRAIN_INFO[this.world.terrain[idx]];
    const elevU8 = this.world.elevation[idx];
    const flags = this.world.geoFlags[idx];
    const pop = this.world.basePop[idx];
    const ll = hexToLatLon(hex.col, hex.row);
    const widthKm = Math.round(hexWidthKm(ll.lat));
    const place = this.placeByHex.get(idx);

    this.elDossierCoord.textContent = `HEX [${hex.col}, ${hex.row}]`;

    const tags = [];
    if (place) tags.push(`<span class="geo-tag city">${place.k ? '★ ' : ''}${place.n}</span>`);
    if (flags & GEO_FLAG.MAJOR_CITY) tags.push(`<span class="geo-tag city">MEGACITY HUB</span>`);
    if (flags & GEO_FLAG.COASTAL) tags.push(`<span class="geo-tag">COASTAL</span>`);
    if (flags & GEO_FLAG.PORT) tags.push(`<span class="geo-tag">NATURAL PORT</span>`);
    if (flags & GEO_FLAG.RIVER_MASK) tags.push(`<span class="geo-tag">MAJOR RIVER</span>`);
    if (flags & GEO_FLAG.STRAIT) tags.push(`<span class="geo-tag city">STRATEGIC STRAIT</span>`);
    if (flags & GEO_FLAG.LAKE) tags.push(`<span class="geo-tag">INLAND LAKE</span>`);
    if (flags & GEO_FLAG.IMPASSABLE) tags.push(`<span class="geo-tag warn">IMPASSABLE</span>`);

    const defPct = `${tInfo.defBonus >= 0 ? '+' : ''}${Math.round(tInfo.defBonus * 100)}%`;
    const moveText = tInfo.moveCost >= 50 ? 'BLOCKED' : `${tInfo.moveCost.toFixed(1)}×`;

    this.elDossier.innerHTML = `
      <div class="terrain-banner">
        <div class="terrain-swatch" style="background:${tInfo.color}"></div>
        <div>
          <div class="terrain-name">${tInfo.name}</div>
          <div class="terrain-sub">${formatLatLon(ll.lat, ll.lon)} · ~${widthKm} km wide</div>
        </div>
      </div>
      <div class="stat-grid">
        <div class="stat-box">
          <div class="stat-label">2025 Population</div>
          <div class="stat-value ${pop >= 1_000_000 ? 'amber' : ''}">${tInfo.land ? pop.toLocaleString() : 'Uninhabited'}</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">${tInfo.land ? 'Est. Elevation' : 'Est. Depth'}</div>
          <div class="stat-value">${estimateElevMeters(elevU8, tInfo.land)}</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">Move / Defense</div>
          <div class="stat-value ${tInfo.defBonus >= 0.25 ? 'olive' : ''}">${moveText} / ${defPct}</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">Supply Penalty</div>
          <div class="stat-value ${tInfo.supplyPen >= 0.25 ? 'crimson' : ''}">${Math.round(tInfo.supplyPen * 100)}%</div>
        </div>
      </div>
      <div class="tag-row">${tags.length ? tags.join('') : '<span class="panel-subtitle">No special geographic modifiers</span>'}</div>
    `;
  }

  updatePerformance(fps, zoom) {
    this.elFps.innerHTML = `ZOOM <b>${zoom.toFixed(1)}×</b> · <b>${Math.round(fps)}</b> FPS`;
  }
}
