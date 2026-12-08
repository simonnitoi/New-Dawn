/**
 * New Dawn — Step 2 Gritty Command-Bunker HUD Controller
 * Manages 5 Map Modes, 3-Tier Country/District/Tile Dossier, Border Sandbox, and Telemetry.
 */

import { MAP_W, TOTAL_HEXES, TERRAIN_INFO, GEO_FLAG, MAP_MODE } from '../core/constants.js';
import { hexToLatLon, hexWidthKm, latLonToHex, hexToWorld } from '../core/hexMath.js';

const THEATERS = [
  { label: 'Global',        lat: 20,   lon: 15,    zoom: 1.9 },
  { label: 'Europe',        lat: 48,   lon: 14,    zoom: 9.5 },
  { label: 'N. America',    lat: 41,   lon: -88,   zoom: 6.5 },
  { label: 'E. Asia',       lat: 34,   lon: 118,   zoom: 7.2 },
  { label: 'Middle East',   lat: 31,   lon: 38,    zoom: 9.5 },
  { label: 'S. Asia',       lat: 23,   lon: 79,    zoom: 7.5 },
  { label: 'Africa',        lat: 5,    lon: 22,    zoom: 4.8 },
  { label: 'S. America',    lat: -18,  lon: -60,   zoom: 4.8 },
];

function formatPop(n) {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function rgbCss(c) {
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

function estimateElevMeters(elevU8, isLand) {
  if (!isLand) {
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

export class Step2HUD {
  constructor({ world, political, places, renderer, overlay, camera }) {
    this.world = world;
    this.political = political;
    this.places = places;
    this.renderer = renderer;
    this.overlay = overlay;
    this.camera = camera;

    this.brushMode = 'inspect'; // inspect | annex-hex | occupy-hex | annex-dist | occupy-dist
    this.activeBrushCountryId = political.countries[0]?.id || 1;
    this.lastInspectedHex = null;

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
    this.elDossierPanel = document.getElementById('hex-dossier');
    this.elDossier = document.getElementById('dossier-body');
    this.elDossierCoord = document.getElementById('dossier-coord');
    this.elLegend = document.getElementById('legend-body');
    this.elLegendTitle = document.getElementById('legend-title');
    this.elBrushStatus = document.getElementById('brush-status');
    this.elBrushSelect = document.getElementById('brush-country');

    document.getElementById('btn-close-dossier').addEventListener('click', () => {
      this.clearSelection();
    });

    this._initGlobalSummary();
    this._initTheaterBar();
    this._initBorderSandbox();
    this._initControls();
    this.setMapMode(MAP_MODE.POLITICAL);
  }

  _initGlobalSummary() {
    let land = 0;
    let totalPop = 0;
    for (let i = 0; i < TOTAL_HEXES; i++) {
      if (this.world.terrain[i] >= 2) land++;
      totalPop += this.world.basePop[i];
    }
    this.elGlobalStats.innerHTML =
      `<span class="telemetry-item">NATIONS <b>${this.political.countries.length}</b></span>` +
      `<span class="telemetry-item">DISTRICTS <b>${this.political.districts.length}</b></span>` +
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

  _initBorderSandbox() {
    // Populate country selector sorted alphabetically
    const sorted = [...this.political.countries].sort((a, b) => a.name.localeCompare(b.name));
    this.elBrushSelect.innerHTML = sorted
      .map((c) => `<option value="${c.id}">${c.name} (${c.iso})</option>`)
      .join('');
    // Default active brush to United States or first nation
    const usa = sorted.find((c) => c.iso === 'USA') || sorted[0];
    if (usa) {
      this.activeBrushCountryId = usa.id;
      this.elBrushSelect.value = String(usa.id);
    }

    this.elBrushSelect.addEventListener('change', () => {
      this.activeBrushCountryId = Number(this.elBrushSelect.value);
    });

    this.brushButtons = Array.from(document.querySelectorAll('[data-brush]'));
    for (const btn of this.brushButtons) {
      btn.addEventListener('click', () => {
        this.setBrushMode(btn.dataset.brush);
      });
    }

    document.getElementById('btn-pick-selected').addEventListener('click', () => {
      if (this.lastInspectedHex && this.lastInspectedHex.idx >= 0) {
        const info = this.political.getHexInfo(this.lastInspectedHex.idx);
        if (info && info.owner) {
          this.activeBrushCountryId = info.owner.id;
          this.elBrushSelect.value = String(info.owner.id);
        }
      }
    });

    document.getElementById('btn-reset-borders').addEventListener('click', () => {
      this.political.resetBorders();
      if (this.lastInspectedHex) this.inspectHex(this.lastInspectedHex);
    });
  }

  setBrushMode(mode) {
    this.brushMode = mode;
    for (const btn of this.brushButtons) {
      btn.classList.toggle('active', btn.dataset.brush === mode);
    }
    this.elBrushStatus.textContent = mode.toUpperCase().replace('-', ' ');
  }

  /** Apply active Border Sandbox action to a clicked/painted hex. Returns true if border mutated. */
  applyBrushAt(hex) {
    if (!hex || hex.idx < 0 || this.brushMode === 'inspect') return false;
    const idx = hex.idx;
    if (this.world.terrain[idx] < 2) return false; // Strictly land-only borders!
    const cid = this.activeBrushCountryId;
    const did = this.world.districtId[idx];
    let changed = false;
    if (this.brushMode === 'annex-hex') {
      changed = this.political.setHexOwner(idx, cid);
    } else if (this.brushMode === 'occupy-hex') {
      changed = this.political.setHexController(idx, cid);
    } else if (this.brushMode === 'annex-dist' && did > 0) {
      changed = this.political.transferDistrict(did, cid);
    } else if (this.brushMode === 'occupy-dist' && did > 0) {
      changed = this.political.occupyDistrict(did, cid);
    }
    if (changed) {
      this.inspectHex(hex);
    }
    return changed;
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

    const wireToggle = (id, prop) => {
      const btn = document.getElementById(id);
      btn.addEventListener('click', () => {
        this.overlay[prop] = !this.overlay[prop];
        btn.classList.toggle('active', this.overlay[prop]);
      });
    };
    wireToggle('toggle-countries', 'showCountries');
    wireToggle('toggle-cities', 'showCities');
    wireToggle('toggle-graticule', 'showGraticule');
  }

  setMapMode(mode) {
    this.renderer.mapMode = mode;
    for (const btn of this.modeButtons) {
      btn.classList.toggle('active', Number(btn.dataset.mapMode) === mode);
    }
    this._renderLegend(mode);
  }

  _renderLegend(mode) {
    if (mode === MAP_MODE.POLITICAL) {
      this.elLegendTitle.textContent = 'POLITICAL BORDERS & CONTROL';
      this.elLegend.innerHTML =
        `<div class="legend-grid">` +
        `<div class="legend-item"><span class="legend-dot" style="background:#44668a"></span><span>Sovereign Border</span></div>` +
        `<div class="legend-item"><span class="legend-dot" style="background:repeating-linear-gradient(45deg,#44668a,#44668a 3px,#92483e 3px,#92483e 6px)"></span><span>Occupation Hatch</span></div>` +
        `<div class="legend-item"><span class="legend-dot" style="background:#c8a24b"></span><span>Selected District</span></div>` +
        `<div class="legend-item"><span class="legend-dot" style="background:#edf2f7"></span><span>Selected Country</span></div>` +
        `</div>`;
    } else if (mode === MAP_MODE.DISTRICTS) {
      this.elLegendTitle.textContent = `FIXED REGIONAL DISTRICTS (${this.political.districts.length})`;
      this.elLegend.innerHTML =
        `<div style="font-family:var(--font-mono);font-size:10.5px;color:var(--text-muted);line-height:1.45">` +
        `Fixed administrative units holding future economy, industry, and peace-treaty transfers. Click any land tile to outline its District.` +
        `</div>`;
    } else if (mode === MAP_MODE.TERRAIN) {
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
    const pInfo = this.political.getHexInfo(hex.idx);

    if (pInfo && pInfo.owner) {
      const distStr = pInfo.district ? ` / <b>${pInfo.district.name}</b>` : '';
      const occStr = pInfo.isOccupied ? ` · <b style="color:#eb6a60">OCC: ${pInfo.controller.iso}</b>` : '';
      this.elCursor.innerHTML =
        `<span><b>${pInfo.owner.name}</b>${distStr}${occStr}</span>` +
        `<span><b>${tInfo.name}</b></span>` +
        `<span>POP <b>${pop.toLocaleString()}</b></span>` +
        `<span>HEX <b>${hex.col},${hex.row}</b></span>`;
    } else {
      const ll = hexToLatLon(hex.col, hex.row);
      this.elCursor.innerHTML =
        `<span><b>${tInfo.name}</b></span>` +
        `<span><b>${formatLatLon(ll.lat, ll.lon)}</b></span>` +
        `<span>HEX <b>${hex.col},${hex.row}</b></span>`;
    }
  }

  clearSelection() {
    this.renderer.selectedHex = { col: -1, row: -1 };
    this.renderer.selectedDistrict = 0;
    this.renderer.selectedCountry = 0;
    this.lastInspectedHex = null;
    this.elDossierPanel.classList.add('hidden');
  }

  inspectHex(hex) {
    this.lastInspectedHex = hex;
    if (!hex || hex.idx < 0) {
      this.clearSelection();
      return;
    }

    this.elDossierPanel.classList.remove('hidden');

    const idx = hex.idx;
    const tInfo = TERRAIN_INFO[this.world.terrain[idx]];
    const elevU8 = this.world.elevation[idx];
    const flags = this.world.geoFlags[idx];
    const pop = this.world.basePop[idx];
    const ll = hexToLatLon(hex.col, hex.row);
    const widthKm = Math.round(hexWidthKm(ll.lat));
    const place = this.placeByHex.get(idx);
    const pInfo = this.political.getHexInfo(idx);

    this.renderer.selectedDistrict = pInfo?.district ? pInfo.district.id : 0;
    this.renderer.selectedCountry = pInfo?.controller ? pInfo.controller.id : 0;
    this.elDossierCoord.textContent = `HEX [${hex.col}, ${hex.row}]`;

    let headerHtml = '';
    if (pInfo && pInfo.owner) {
      const c = pInfo.owner;
      headerHtml += `
        <div class="country-card">
          <div class="country-left">
            <div class="country-swatch" style="background:${rgbCss(c.color)}"></div>
            <div style="min-width:0">
              <div class="country-name">${c.name} <span style="color:var(--text-muted);font-weight:400;font-size:11px">[${c.iso}]</span></div>
              <div class="country-meta">${c.region} · Cap: ${c.capitalName}</div>
              <div class="country-meta">Pop ${formatPop(c.population)} · ${c.districtCount} dists · ${c.hexCount.toLocaleString()} hexes</div>
            </div>
          </div>
        </div>`;
      if (pInfo.isOccupied && pInfo.controller) {
        headerHtml += `<div class="occupied-banner">OCCUPIED BY ${pInfo.controller.name.toUpperCase()} (${pInfo.controller.iso}) · LEGAL OWNER: ${c.iso}</div>`;
      }
      if (pInfo.district) {
        const d = pInfo.district;
        headerHtml += `
          <div class="district-strip">
            <div>DISTRICT <b>${d.name}</b></div>
            <span>${formatPop(d.population)} · ${d.hexCount} hex${d.coastal ? ' · Coast' : ''}</span>
          </div>`;
      }
    }

    const tags = [];
    if (place) tags.push(`<span class="geo-tag city">${place.k ? '★ ' : ''}${place.n}</span>`);
    if (flags & GEO_FLAG.MAJOR_CITY) tags.push(`<span class="geo-tag city">MEGACITY</span>`);
    if (flags & GEO_FLAG.COASTAL) tags.push(`<span class="geo-tag">COASTAL</span>`);
    if (flags & GEO_FLAG.PORT) tags.push(`<span class="geo-tag">PORT</span>`);
    if (flags & GEO_FLAG.RIVER_MASK) tags.push(`<span class="geo-tag">RIVER</span>`);
    if (flags & GEO_FLAG.STRAIT) tags.push(`<span class="geo-tag city">STRAIT</span>`);
    if (flags & GEO_FLAG.LAKE) tags.push(`<span class="geo-tag">LAKE</span>`);
    if (flags & GEO_FLAG.IMPASSABLE) tags.push(`<span class="geo-tag warn">IMPASSABLE</span>`);

    const defPct = `${tInfo.defBonus >= 0 ? '+' : ''}${Math.round(tInfo.defBonus * 100)}%`;
    const moveText = tInfo.moveCost >= 50 ? 'BLOCKED' : `${tInfo.moveCost.toFixed(1)}×`;

    this.elDossier.innerHTML = `
      ${headerHtml}
      <div class="terrain-banner">
        <div class="terrain-swatch" style="background:${tInfo.color}"></div>
        <div>
          <div class="terrain-name">${tInfo.name}</div>
          <div class="terrain-sub">${formatLatLon(ll.lat, ll.lon)} · ~${widthKm} km wide</div>
        </div>
      </div>
      <div class="stat-grid">
        <div class="stat-box">
          <div class="stat-label">Tile 2025 Pop</div>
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
