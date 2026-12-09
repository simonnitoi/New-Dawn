/**
 * New Dawn — Analytical WebGL2 Pointy-Top Hex Shaders (Chunk 1 Step 2)
 * Renders all 320,000 hexes (800x400) in a single fullscreen pass at 60-120 FPS with:
 *   - 5 Map Modes: Political [0], Districts [1], Terrain [2], Population [3], Elevation [4]
 *   - HOI4-style translucent country fills with strong border gradients & crisp dark-ink borders
 *   - Fixed parent district boundaries + dynamic (district, owner) slice outlines & split-sibling ghosts
 *   - Live wartime 45-deg occupation hatching (ownerId != controllerId) & glowing crimson frontlines
 *   - Real-DEM 3-octave ridged mountain shading, connected dual-graph rivers, coastlines & bathymetry
 */

export const HEX_VERTEX_SHADER = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  vUv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

export const HEX_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp usampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform usampler2D uStaticTex;        // RGBA8UI:  R=terrain, G=elevation, B=geoFlagsLow, A=geoFlagsHigh
uniform usampler2D uPoliticalTex;     // RGBA16UI: R=ownerId, G=controllerId, B=districtId, A=0
uniform sampler2D  uDynamicTex;       // RGBA8:    R=logPopNorm, G=reserved, B=reserved, A=reserved
uniform sampler2D  uCountryColorTex;  // RGBA8:    256x1 muted gritty country colors

uniform vec2  uResolution;
uniform vec2  uCamPos;
uniform float uZoom;
uniform int   uMapMode;               // 0=Political, 1=Districts, 2=Terrain, 3=Population, 4=Elevation
uniform float uGridOpacity;
uniform float uReliefStrength;
uniform ivec2 uHoverHex;
uniform ivec2 uSelectedHex;
uniform int   uSelectedDistrict;
uniform int   uSelectedSliceOwner;
uniform int   uSelectedCountry;
uniform int   uFocusedCountry;
uniform float uTime;

const int   MAP_W     = 800;
const int   MAP_H     = 400;
const float SQRT3     = 1.73205080757;
const float INV_SQRT3 = 0.57735026919;
const float HEX_R     = 0.57735026919;
const float HEX_DY    = 0.86602540378;

const vec2 EDGE_NORM[6] = vec2[6](
  vec2( 1.0,  0.0),
  vec2( 0.5,  0.86602540378),
  vec2(-0.5,  0.86602540378),
  vec2(-1.0,  0.0),
  vec2(-0.5, -0.86602540378),
  vec2( 0.5, -0.86602540378)
);

const ivec2 EVEN_OFF[6] = ivec2[6](
  ivec2( 1,  0), ivec2( 0,  1), ivec2(-1,  1),
  ivec2(-1,  0), ivec2(-1, -1), ivec2( 0, -1)
);

const ivec2 ODD_OFF[6] = ivec2[6](
  ivec2( 1,  0), ivec2( 1,  1), ivec2( 0,  1),
  ivec2(-1,  0), ivec2( 0, -1), ivec2( 1, -1)
);

int wrapCol(int c) {
  int m = c % MAP_W;
  return (m < 0) ? (m + MAP_W) : m;
}

uvec4 fetchStatic(int col, int row) {
  if (row < 0 || row >= MAP_H) return uvec4(0u, 20u, 0u, 0u);
  return texelFetch(uStaticTex, ivec2(wrapCol(col), row), 0);
}

uvec4 fetchPolitical(int col, int row) {
  if (row < 0 || row >= MAP_H) return uvec4(0u);
  return texelFetch(uPoliticalTex, ivec2(wrapCol(col), row), 0);
}

vec4 fetchDynamic(int col, int row) {
  if (row < 0 || row >= MAP_H) return vec4(0.0);
  return texelFetch(uDynamicTex, ivec2(wrapCol(col), row), 0);
}

vec3 fetchCountryColor(uint cid) {
  if (cid == 0u) return vec3(0.25);
  return texelFetch(uCountryColorTex, ivec2(int(cid & 255u), 0), 0).rgb;
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float ridgedMountain(vec2 p) {
  float r1 = 1.0 - abs(vnoise(p * 1.15) * 2.0 - 1.0);
  float r2 = 1.0 - abs(vnoise(p * 2.45 + vec2(17.3, 9.1)) * 2.0 - 1.0);
  float r3 = 1.0 - abs(vnoise(p * 5.10 + vec2(3.7, 29.4)) * 2.0 - 1.0);
  r1 *= r1;
  r2 *= r2;
  r3 *= r3;
  return r1 * 0.56 + r2 * 0.30 + r3 * 0.14;
}

vec3 terrainBaseColor(uint t, float elev01, float hexNoise) {
  vec3 col;
  if (t == 0u) {
    col = mix(vec3(0.043, 0.082, 0.122), vec3(0.068, 0.128, 0.184), clamp(elev01 * 2.2, 0.0, 1.0));
  } else if (t == 1u) {
    col = mix(vec3(0.078, 0.155, 0.215), vec3(0.112, 0.205, 0.265), clamp((elev01 - 0.25) * 3.0, 0.0, 1.0));
  } else if (t == 2u) {
    col = vec3(0.325, 0.376, 0.278);
  } else if (t == 3u) {
    col = vec3(0.396, 0.435, 0.278);
  } else if (t == 4u) {
    col = vec3(0.212, 0.290, 0.220);
  } else if (t == 5u) {
    col = vec3(0.168, 0.245, 0.218);
  } else if (t == 6u) {
    col = vec3(0.135, 0.248, 0.160);
  } else if (t == 7u) {
    col = vec3(0.388, 0.358, 0.285);
  } else if (t == 8u) {
    col = vec3(0.335, 0.315, 0.295);
  } else if (t == 9u) {
    col = vec3(0.515, 0.545, 0.570);
  } else if (t == 10u) {
    col = vec3(0.535, 0.462, 0.338);
  } else if (t == 11u) {
    col = vec3(0.405, 0.448, 0.460);
  } else if (t == 12u) {
    col = vec3(0.232, 0.305, 0.275);
  } else {
    col = vec3(0.415, 0.410, 0.405);
  }
  col *= (0.955 + 0.09 * hexNoise);
  return col;
}

vec3 populationRamp(float pNorm, bool isLand) {
  if (!isLand) return vec3(0.038, 0.058, 0.082);
  vec3 c0 = vec3(0.115, 0.135, 0.148);
  vec3 c1 = vec3(0.215, 0.275, 0.210);
  vec3 c2 = vec3(0.580, 0.470, 0.185);
  vec3 c3 = vec3(0.840, 0.420, 0.145);
  vec3 c4 = vec3(0.950, 0.220, 0.180);
  vec3 c5 = vec3(1.000, 0.880, 0.620);
  if (pNorm < 0.20) return mix(c0, c1, pNorm / 0.20);
  if (pNorm < 0.48) return mix(c1, c2, (pNorm - 0.20) / 0.28);
  if (pNorm < 0.72) return mix(c2, c3, (pNorm - 0.48) / 0.24);
  if (pNorm < 0.90) return mix(c3, c4, (pNorm - 0.72) / 0.18);
  return mix(c4, c5, clamp((pNorm - 0.90) / 0.10, 0.0, 1.0));
}

vec3 elevationRamp(float elevU8, bool isLand) {
  if (!isLand) {
    float s = clamp(elevU8 / 100.0, 0.0, 1.0);
    return mix(vec3(0.032, 0.065, 0.108), vec3(0.125, 0.245, 0.310), s);
  }
  float h = clamp((elevU8 - 101.0) / 154.0, 0.0, 1.0);
  vec3 c0 = vec3(0.195, 0.305, 0.225);
  vec3 c1 = vec3(0.415, 0.445, 0.275);
  vec3 c2 = vec3(0.555, 0.440, 0.270);
  vec3 c3 = vec3(0.460, 0.320, 0.245);
  vec3 c4 = vec3(0.760, 0.780, 0.805);
  if (h < 0.25) return mix(c0, c1, h / 0.25);
  if (h < 0.52) return mix(c1, c2, (h - 0.25) / 0.27);
  if (h < 0.78) return mix(c2, c3, (h - 0.52) / 0.26);
  return mix(c3, c4, (h - 0.78) / 0.22);
}

// Muted harmonic district color modulated by owner country color
vec3 districtTintColor(uint did, vec3 countryCol) {
  float h1 = fract(float(did) * 0.61803398875);
  float h2 = fract(float(did) * 0.38196601125 + 0.27);
  vec3 shift = vec3(
    (h1 - 0.5) * 0.26,
    (h2 - 0.5) * 0.24,
    (fract(h1 + h2) - 0.5) * 0.26
  );
  return clamp(countryCol * (0.86 + 0.32 * h1) + shift * 0.65, 0.10, 0.82);
}

void main() {
  vec2 fragPx = vec2(vUv.x * uResolution.x, (1.0 - vUv.y) * uResolution.y);
  vec2 worldPos = uCamPos + (fragPx - 0.5 * uResolution) / uZoom;

  vec2 p = worldPos - vec2(0.5, HEX_R);
  float qf = p.x - p.y * INV_SQRT3;
  float rf = p.y * (2.0 * INV_SQRT3);
  float sf = -qf - rf;

  float q = round(qf);
  float r = round(rf);
  float s = round(sf);

  float qd = abs(q - qf);
  float rd = abs(r - rf);
  float sd = abs(s - sf);

  if (qd > rd && qd > sd) {
    q = -r - s;
  } else if (rd > sd) {
    r = -q - s;
  }

  int row = int(r);
  int col = int(q) + ((row - (row & 1)) >> 1);

  if (row < 0 || row >= MAP_H) {
    vec2 grid = abs(fract(fragPx / 32.0) - 0.5);
    float line = smoothstep(0.46, 0.50, max(grid.x, grid.y));
    vec3 bg = vec3(0.032, 0.044, 0.056) + vec3(0.018, 0.024, 0.030) * line;
    fragColor = vec4(bg, 1.0);
    return;
  }

  int wCol = wrapCol(col);
  vec2 hexCenter = vec2(float(col) + float(row & 1) * 0.5 + 0.5, float(row) * HEX_DY + HEX_R);
  vec2 local = worldPos - hexCenter;

  uvec4 st = fetchStatic(wCol, row);
  uvec4 pol = fetchPolitical(wCol, row);
  vec4 dyn = fetchDynamic(wCol, row);

  uint terrain = st.r;
  float elevU8 = float(st.g);
  uint geoFlags = st.b | (st.a << 8u);
  bool isLand = (terrain >= 2u);
  float popNorm = dyn.r;

  uint ownerId = pol.r;
  uint ctrlId = pol.g;
  uint distId = pol.b;
  bool isOccupied = isLand && (ownerId > 0u) && (ctrlId > 0u) && (ownerId != ctrlId);

  float hNoise = hash21(vec2(float(wCol), float(row)));
  float pxWorld = 1.0 / max(uZoom, 0.5);

  float minEdgeDist = 10.0;
  float coastEdge = 0.0;
  float riverCore = 0.0;
  float riverBank = 0.0;
  float countryBorder = 0.0;
  float countryInnerBand = 0.0;
  float districtBorder = 0.0;
  float selDistrictEdge = 0.0;
  float selParentSiblingEdge = 0.0;
  float selCountryEdge = 0.0;
  float focusCountryEdge = 0.0;
  vec2 grad = vec2(0.0);

  bool oddRow = ((row & 1) == 1);
  bool isSelParent = isLand && (uSelectedDistrict > 0) && (int(distId) == uSelectedDistrict);
  bool isSelSlice = isSelParent && (uSelectedSliceOwner <= 0 || int(ownerId) == uSelectedSliceOwner);
  bool isSelSibling = isSelParent && (uSelectedSliceOwner > 0) && (int(ownerId) != uSelectedSliceOwner);
  bool isSelCountry = isLand && (uSelectedCountry > 0) && (int(ctrlId) == uSelectedCountry);
  bool isFocusCountry = isLand && (uFocusedCountry > 0) && (int(ctrlId) == uFocusedCountry);

  for (int d = 0; d < 6; d++) {
    float eDist = 0.5 - dot(local, EDGE_NORM[d]);
    minEdgeDist = min(minEdgeDist, eDist);

    ivec2 off = oddRow ? ODD_OFF[d] : EVEN_OFF[d];
    int nr = row + off.y;
    int nc = col + off.x;
    bool inBounds = (nr >= 0 && nr < MAP_H);
    uvec4 nst = fetchStatic(nc, nr);
    bool nLand = (nst.r >= 2u);
    float nElev = float(nst.g);

    if (inBounds && nLand == isLand) {
      grad += EDGE_NORM[d] * (nElev - elevU8);
    }

    if (inBounds && isLand != nLand) {
      float coastW = clamp(pxWorld * 1.45, 0.025, 0.14);
      coastEdge = max(coastEdge, 1.0 - smoothstep(coastW * 0.35, coastW, eDist));
      if (isLand && ownerId > 0u) {
        // Painted-on HOI4-style tinted coastal border band (constant hex-relative width)
        float bandW = 0.36;
        countryInnerBand = max(countryInnerBand, 1.0 - smoothstep(0.0, bandW, eDist));
      }
    }

    if (isLand && ((geoFlags & (1u << uint(d))) != 0u)) {
      // Painted-on rivers (constant thickness relative to hexes)
      float coreW = 0.080;
      float rAA = min(pxWorld * 1.1, 0.24);
      float bankW = 0.130;
      float bAA = min(pxWorld * 1.3, 0.30);
      riverCore = max(riverCore, 1.0 - smoothstep(max(0.0, coreW - 0.5 * rAA), coreW + 0.5 * rAA, eDist));
      riverBank = max(riverBank, 1.0 - smoothstep(max(0.0, bankW - 0.5 * bAA), bankW + 0.5 * bAA, eDist));
    }

    // Political & District Slice edges between land hexes
    if (isLand && inBounds && nLand) {
      uvec4 npol = fetchPolitical(nc, nr);
      uint nOwner = npol.r;
      uint nCtrl = npol.g;
      uint nDist = npol.b;

      bool ownerDiff = (ownerId != nOwner);
      bool ctrlDiff = (ctrlId != nCtrl);
      bool distDiff = (distId != nDist);
      bool sliceDiff = distDiff || ownerDiff;

      // Painted-on country border & inner highlight band (constant thickness relative to hexes)
      if (ctrlDiff) {
        float cW = 0.095;
        float cAA = min(pxWorld * 1.1, 0.28);
        countryBorder = max(countryBorder, 1.0 - smoothstep(max(0.0, cW - 0.5 * cAA), cW + 0.5 * cAA, eDist));
        float bandW = 0.44;
        countryInnerBand = max(countryInnerBand, 1.0 - smoothstep(0.0, bandW, eDist));
      }

      if (sliceDiff && !ctrlDiff) {
        float dW = clamp(pxWorld * (uMapMode == 1 ? 1.35 : 0.95), 0.025, 0.14);
        districtBorder = max(districtBorder, 1.0 - smoothstep(dW * 0.30, dW, eDist));
      }

      if (isSelSlice && (nDist != distId || (uSelectedSliceOwner > 0 && nOwner != ownerId))) {
        float sdW = clamp(pxWorld * 2.2, 0.05, 0.22);
        selDistrictEdge = max(selDistrictEdge, 1.0 - smoothstep(sdW * 0.3, sdW, eDist));
      }

      if (isSelSibling && nDist != distId) {
        float spW = clamp(pxWorld * 1.7, 0.038, 0.17);
        selParentSiblingEdge = max(selParentSiblingEdge, 1.0 - smoothstep(spW * 0.3, spW, eDist));
      }

      if (isSelCountry && int(nCtrl) != uSelectedCountry) {
        float scW = 0.125;
        float scAA = min(pxWorld * 1.2, 0.30);
        selCountryEdge = max(selCountryEdge, 1.0 - smoothstep(max(0.0, scW - 0.5 * scAA), scW + 0.5 * scAA, eDist));
      }

      if (isFocusCountry && int(nCtrl) != uFocusedCountry) {
        float fcW = 0.150;
        float fcAA = min(pxWorld * 1.3, 0.34);
        focusCountryEdge = max(focusCountryEdge, 1.0 - smoothstep(max(0.0, fcW - 0.5 * fcAA), fcW + 0.5 * fcAA, eDist));
      }
    } else {
      if (isSelSlice && (!inBounds || !nLand)) {
        float sdW = clamp(pxWorld * 2.2, 0.05, 0.22);
        selDistrictEdge = max(selDistrictEdge, 1.0 - smoothstep(sdW * 0.3, sdW, eDist));
      }
      if (isSelSibling && (!inBounds || !nLand)) {
        float spW = clamp(pxWorld * 1.7, 0.038, 0.17);
        selParentSiblingEdge = max(selParentSiblingEdge, 1.0 - smoothstep(spW * 0.3, spW, eDist));
      }
      if (isSelCountry && (!inBounds || !nLand)) {
        float scW = 0.125;
        float scAA = min(pxWorld * 1.2, 0.30);
        selCountryEdge = max(selCountryEdge, 1.0 - smoothstep(max(0.0, scW - 0.5 * scAA), scW + 0.5 * scAA, eDist));
      }
      if (isFocusCountry && (!inBounds || !nLand)) {
        float fcW = 0.150;
        float fcAA = min(pxWorld * 1.3, 0.34);
        focusCountryEdge = max(focusCountryEdge, 1.0 - smoothstep(max(0.0, fcW - 0.5 * fcAA), fcW + 0.5 * fcAA, eDist));
      }
    }
  }

  // Compute underlying terrain color first
  vec3 terrainCol = terrainBaseColor(terrain, elevU8 / 255.0, hNoise);
  vec3 color;

  if (uMapMode == 0) {
    // POLITICAL MODE: Vivid saturated countries past label fadeout -> translucent terrain reveal on close tactical zoom
    if (isLand && ownerId > 0u) {
      float zoomT = smoothstep(22.0, 68.0, uZoom);
      vec3 cCol = fetchCountryColor(ownerId);
      float luma = dot(cCol, vec3(0.299, 0.587, 0.114));
      cCol = clamp(mix(vec3(luma), cCol, mix(1.48, 0.90, zoomT)), 0.0, 1.0);
      if (isOccupied) {
        vec3 occCol = fetchCountryColor(ctrlId);
        float occLuma = dot(occCol, vec3(0.299, 0.587, 0.114));
        occCol = clamp(mix(vec3(occLuma), occCol, mix(1.45, 0.96, zoomT)), 0.0, 1.0);
        float stripe = step(0.5, fract((fragPx.x + fragPx.y) / 10.0));
        cCol = mix(cCol, occCol * 1.12, stripe * 0.84);
      }

      float baseAlpha = mix(0.80, 0.28, zoomT);
      float fillAlpha = clamp(baseAlpha + countryInnerBand * mix(0.14, 0.34, zoomT), 0.24, 0.92);

      // Right-click Country Focus Mode: spotlight focused country while fading out all other countries' colors
      if (uFocusedCountry > 0) {
        if (isFocusCountry) {
          cCol = clamp(cCol * 1.20 + vec3(0.04, 0.035, 0.02), 0.0, 1.0);
          fillAlpha = clamp(max(fillAlpha, 0.72) + countryInnerBand * 0.16, 0.55, 0.94);
          color = mix(terrainCol, cCol, fillAlpha);
        } else {
          float tLuma = dot(terrainCol, vec3(0.299, 0.587, 0.114));
          vec3 mutedTerrain = mix(vec3(tLuma), terrainCol, 0.48) * 0.78;
          color = mix(mutedTerrain, cCol, 0.04);
        }
      } else {
        color = mix(terrainCol, cCol, fillAlpha);
      }
      if (isSelSlice) color = mix(color, vec3(0.95, 0.82, 0.45), 0.14);
      else if (isSelSibling) color = mix(color, vec3(0.45, 0.78, 0.92), 0.08);
    } else {
      color = (uFocusedCountry > 0) ? (terrainCol * 0.86) : terrainCol;
    }
  } else if (uMapMode == 1) {
    // DISTRICTS MODE: Distinct muted harmonic fill per dynamic district slice
    if (isLand && distId > 0u) {
      vec3 cCol = fetchCountryColor(ownerId);
      vec3 dCol = districtTintColor(distId, cCol);
      if (isOccupied) {
        vec3 occCol = fetchCountryColor(ctrlId);
        float stripe = step(0.5, fract((fragPx.x + fragPx.y) / 10.0));
        dCol = mix(dCol, occCol * 1.15, stripe * 0.78);
      }
      if (uFocusedCountry > 0 && !isFocusCountry) {
        float tLuma = dot(terrainCol, vec3(0.299, 0.587, 0.114));
        color = mix(vec3(tLuma), terrainCol, 0.45) * 0.78;
      } else {
        color = mix(terrainCol, dCol, isFocusCountry ? 0.82 : 0.74);
      }
      if (isSelSlice) color = mix(color, vec3(0.98, 0.84, 0.42), 0.22);
      else if (isSelSibling) color = mix(color, vec3(0.48, 0.82, 0.94), 0.11);
    } else {
      color = terrainCol * 0.85;
    }
  } else if (uMapMode == 2) {
    color = terrainCol;
  } else if (uMapMode == 3) {
    color = populationRamp(popNorm, isLand);
  } else {
    color = elevationRamp(elevU8, isLand);
  }

  // Directional NW-to-SE topographic hillshade + procedural ridged peaks
  if (isLand) {
    vec2 ridgeGrad = vec2(0.0);
    float ridgeVal = 0.5;
    float ruggedAmt = 0.0;
    if (terrain == 7u) ruggedAmt = 0.35;
    else if (terrain == 8u) ruggedAmt = 0.85;
    else if (terrain == 9u) ruggedAmt = 1.00;

    if (ruggedAmt > 0.01 && uMapMode != 3) {
      vec2 wpWrapped = vec2(mod(worldPos.x, float(MAP_W)), worldPos.y);
      float eps = 0.16;
      float rC = ridgedMountain(wpWrapped);
      float rX = ridgedMountain(wpWrapped + vec2(eps, 0.0));
      float rY = ridgedMountain(wpWrapped + vec2(0.0, eps));
      ridgeVal = rC;
      ridgeGrad = vec2(rX - rC, rY - rC) / eps;
    }

    vec3 nrm = normalize(vec3(
      -grad.x * 0.042 - ridgeGrad.x * 0.52 * ruggedAmt,
      -grad.y * 0.042 - ridgeGrad.y * 0.52 * ruggedAmt,
      1.0
    ));
    vec3 lightDir = normalize(vec3(-0.62, -0.58, 0.53));
    float shade = dot(nrm, lightDir);
    float reliefMult = (uMapMode == 3) ? 0.30 : ((uMapMode <= 1) ? 0.68 : 0.92);
    color *= mix(1.0, clamp(0.62 + shade * 0.72, 0.50, 1.38), uReliefStrength * reliefMult);

    if (ruggedAmt > 0.4 && (uMapMode == 0 || uMapMode == 2)) {
      float crest = smoothstep(0.54, 0.88, ridgeVal) * ruggedAmt * uReliefStrength;
      vec3 crestCol = (terrain == 9u) ? vec3(0.84, 0.87, 0.90) : vec3(0.58, 0.57, 0.55);
      float valley = smoothstep(0.45, 0.12, ridgeVal) * ruggedAmt * uReliefStrength;
      float modeScale = (uMapMode == 0) ? 0.58 : 1.0;
      color = mix(color, crestCol, crest * (terrain == 9u ? 0.50 : 0.32) * modeScale);
      color *= (1.0 - valley * 0.22 * modeScale);
    }
  } else {
    float band = abs(fract(elevU8 * 0.09) - 0.5);
    float contour = 1.0 - smoothstep(0.0, 0.07, band);
    color += vec3(0.015, 0.032, 0.045) * contour * (uMapMode == 3 ? 0.25 : 0.75);
  }

  // Urban core warm glow in Terrain & Political modes
  if ((uMapMode == 0 || uMapMode == 2) && terrain == 13u) {
    float rCenter = length(local);
    float glow = exp(-rCenter * rCenter * 10.0);
    color = mix(color, vec3(0.78, 0.60, 0.30), glow * (uMapMode == 0 ? 0.24 : 0.34));
  }

  // Major Port indicator on close zoom
  if ((uMapMode == 0 || uMapMode == 2) && ((geoFlags & 128u) != 0u) && uZoom > 14.0) {
    float portDot = 1.0 - smoothstep(0.06, 0.11, length(local));
    color = mix(color, vec3(0.45, 0.74, 0.82), portDot * 0.45);
  }

  // Connected Rivers
  if (riverBank > 0.01) {
    float riverVis = smoothstep(1.6, 4.2, uZoom);
    vec3 bankCol = vec3(0.04, 0.09, 0.13);
    vec3 coreCol = (uMapMode == 3) ? vec3(0.14, 0.34, 0.46) : vec3(0.21, 0.51, 0.67);
    float rAlpha = (uMapMode == 1) ? 0.55 : 0.94;
    color = mix(color, bankCol, riverBank * 0.60 * riverVis * rAlpha);
    color = mix(color, coreCol, riverCore * rAlpha * riverVis);
  }

  // Fixed District Borders
  if (districtBorder > 0.01) {
    float dVis = (uMapMode == 1) ? 0.82 : (uMapMode == 0 ? smoothstep(4.5, 11.0, uZoom) * 0.42 : 0.0);
    if (dVis > 0.01) {
      vec3 dCol = (uMapMode == 1) ? vec3(0.10, 0.13, 0.16) : vec3(0.12, 0.16, 0.19);
      color = mix(color, dCol, districtBorder * dVis);
    }
  }

  // Country Borders (always clean dark-ink black across differing controllers)
  if (countryBorder > 0.01) {
    float bAlpha = (uMapMode <= 1) ? 0.88 : 0.42;
    vec3 bCol = (uMapMode == 3) ? vec3(0.75, 0.78, 0.82) : vec3(0.05, 0.07, 0.09);
    color = mix(color, bCol, countryBorder * bAlpha);
  }

  // Crisp Coastline ink
  if (coastEdge > 0.01) {
    vec3 coastCol = isLand ? vec3(0.04, 0.06, 0.07) : vec3(0.18, 0.31, 0.39);
    color = mix(color, coastCol, coastEdge * (isLand ? 0.80 : 0.42));
  }

  // Split-sibling parent district dashed ghost outline (shows full parent district when split)
  if (selParentSiblingEdge > 0.01) {
    float dash = step(0.35, fract((fragPx.x - fragPx.y) / 10.0));
    color = mix(color, vec3(0.48, 0.82, 0.94), selParentSiblingEdge * (0.40 + 0.42 * dash));
  }

  // Selected District Slice tactical amber outline
  if (selDistrictEdge > 0.01) {
    color = mix(color, vec3(0.92, 0.74, 0.32), selDistrictEdge * 0.86);
  }

  // Selected Controlling Country crisp pale-ivory perimeter outline
  if (selCountryEdge > 0.01) {
    color = mix(color, vec3(0.93, 0.95, 0.98), selCountryEdge * 0.88);
  }

  // Right-clicked Focused Country luminous gold-white spotlight outline
  if (focusCountryEdge > 0.01) {
    float fPulse = 0.88 + 0.12 * sin(uTime * 3.5);
    color = mix(color, vec3(1.0, 0.90, 0.56), focusCountryEdge * 0.96 * fPulse);
  }

  // Zoom-adaptive crisp hex grid lines
  float gridFade = smoothstep(4.2, 12.5, uZoom) * uGridOpacity;
  if (gridFade > 0.005) {
    float lineW = clamp(pxWorld * 0.85, 0.012, 0.055);
    float edgeLine = 1.0 - smoothstep(lineW * 0.3, lineW, minEdgeDist);
    vec3 gridCol = isLand ? vec3(0.05, 0.07, 0.08) : vec3(0.14, 0.24, 0.32);
    color = mix(color, gridCol, edgeLine * gridFade * (isLand ? 0.44 : 0.26));
  }

  // Subtle gritty tactile grain
  float grain = (hash21(floor(fragPx * 0.5)) - 0.5) * 0.020;
  color += vec3(grain);

  // Hover hex reticle
  if (uHoverHex.x == wCol && uHoverHex.y == row) {
    float hW = clamp(pxWorld * 1.9, 0.04, 0.14);
    float ring = 1.0 - smoothstep(hW * 0.35, hW, minEdgeDist);
    color = mix(color, vec3(0.88, 0.78, 0.48), ring * 0.72 + 0.08);
  }

  // Selected hex pulsing reticle
  if (uSelectedHex.x == wCol && uSelectedHex.y == row) {
    float pulse = 0.82 + 0.18 * sin(uTime * 4.5);
    float sW = clamp(pxWorld * 2.6, 0.06, 0.18);
    float ring = 1.0 - smoothstep(sW * 0.35, sW, minEdgeDist);
    color = mix(color, vec3(0.98, 0.82, 0.34), ring * 0.95 * pulse + 0.14);
  }

  // Command-bunker vignette
  vec2 vigUv = vUv * 2.0 - 1.0;
  float vig = 1.0 - dot(vigUv, vigUv) * 0.14;
  color *= clamp(vig, 0.78, 1.0);

  fragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`;
