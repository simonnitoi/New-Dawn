/**
 * New Dawn — Analytical WebGL2 Pointy-Top Hex Shaders (Chunk 1 Step 1)
 * Renders all 80,000 hexes in a single fullscreen pass at 60 FPS with:
 *   - Seamless cylindrical East-West wraparound
 *   - 14 gritty command-bunker tactical terrains + NW topographic hillshade
 *   - Crisp coastlines, bathymetry contours, and hex-edge rivers
 *   - Logarithmic population density heatmap mode & hypsometric elevation mode
 *   - Zoom-adaptive hex grid lines, subtle tactical grain, hover & selection reticles
 */

export const HEX_VERTEX_SHADER = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  // Fullscreen triangle (3 vertices, zero VBO needed)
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

uniform usampler2D uStaticTex;   // RGBA8UI: R=terrain, G=elevation, B=geoFlagsLow, A=geoFlagsHigh
uniform sampler2D  uDynamicTex;  // RGBA8:   R=logPopNorm, G=reserved, B=reserved, A=reserved

uniform vec2  uResolution;       // CSS viewport pixels (W, H)
uniform vec2  uCamPos;           // World (x, y) at screen center
uniform float uZoom;             // Pixels per hex width (HEX_DX = 1.0)
uniform int   uMapMode;          // 0=Terrain, 1=Population, 2=Elevation
uniform float uGridOpacity;      // 0..1 user hex-grid intensity
uniform float uReliefStrength;   // 0..1 topographic hillshade intensity
uniform ivec2 uHoverHex;         // (-1, -1) if none
uniform ivec2 uSelectedHex;      // (-1, -1) if none
uniform float uTime;

const int   MAP_W     = 800;
const int   MAP_H     = 400;
const float SQRT3     = 1.73205080757;
const float INV_SQRT3 = 0.57735026919;
const float HEX_R     = 0.57735026919;
const float HEX_DY    = 0.86602540378;

// Outward unit normals for the 6 pointy-top hex edges [E, SE, SW, W, NW, NE]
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

vec4 fetchDynamic(int col, int row) {
  if (row < 0 || row >= MAP_H) return vec4(0.0);
  return texelFetch(uDynamicTex, ivec2(wrapCol(col), row), 0);
}

// Fast deterministic micro-noise for subtle gritty tactical map texture
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// Smooth 2D value noise in continuous world space (for jagged ridged mountain relief)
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

// 3-octave ridged multifractal height for crisp craggy mountain spines & peaks
float ridgedMountain(vec2 p) {
  float r1 = 1.0 - abs(vnoise(p * 1.15) * 2.0 - 1.0);
  float r2 = 1.0 - abs(vnoise(p * 2.45 + vec2(17.3, 9.1)) * 2.0 - 1.0);
  float r3 = 1.0 - abs(vnoise(p * 5.10 + vec2(3.7, 29.4)) * 2.0 - 1.0);
  r1 *= r1;
  r2 *= r2;
  r3 *= r3;
  return r1 * 0.56 + r2 * 0.30 + r3 * 0.14;
}

// Muted gritty Command-Bunker terrain palette
vec3 terrainBaseColor(uint t, float elev01, float hexNoise) {
  vec3 col;
  if (t == 0u) {
    // Deep Ocean: dark abyssal slate-navy
    col = mix(vec3(0.043, 0.082, 0.122), vec3(0.068, 0.128, 0.184), clamp(elev01 * 2.2, 0.0, 1.0));
  } else if (t == 1u) {
    // Coastal Sea: shallow tactical slate-teal
    col = mix(vec3(0.078, 0.155, 0.215), vec3(0.112, 0.205, 0.265), clamp((elev01 - 0.25) * 3.0, 0.0, 1.0));
  } else if (t == 2u) {
    // Plains / Steppe
    col = vec3(0.325, 0.376, 0.278);
  } else if (t == 3u) {
    // Farmland
    col = vec3(0.396, 0.435, 0.278);
  } else if (t == 4u) {
    // Temperate Forest
    col = vec3(0.212, 0.290, 0.220);
  } else if (t == 5u) {
    // Boreal / Taiga
    col = vec3(0.168, 0.245, 0.218);
  } else if (t == 6u) {
    // Tropical Jungle
    col = vec3(0.135, 0.248, 0.160);
  } else if (t == 7u) {
    // Hills
    col = vec3(0.388, 0.358, 0.285);
  } else if (t == 8u) {
    // Mountains
    col = vec3(0.335, 0.315, 0.295);
  } else if (t == 9u) {
    // High Alpine / Glacier
    col = vec3(0.515, 0.545, 0.570);
  } else if (t == 10u) {
    // Desert / Arid
    col = vec3(0.535, 0.462, 0.338);
  } else if (t == 11u) {
    // Tundra / Arctic
    col = vec3(0.405, 0.448, 0.460);
  } else if (t == 12u) {
    // Marsh / Wetland
    col = vec3(0.232, 0.305, 0.275);
  } else {
    // Urban Metropolis (13): concrete gunmetal with faint amber infrastructure warmth
    col = vec3(0.415, 0.410, 0.405);
  }
  // Subtle organic per-hex tone variation (avoids flat plastic look)
  col *= (0.955 + 0.09 * hexNoise);
  return col;
}

// Logarithmic thermal color ramp for Population map mode
vec3 populationRamp(float pNorm, bool isLand) {
  if (!isLand) return vec3(0.038, 0.058, 0.082);
  // Dark bunker slate -> olive-ochre -> tactical amber -> bright orange -> hot crimson-white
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

// Hypsometric tactical Elevation color ramp
vec3 elevationRamp(float elevU8, bool isLand) {
  if (!isLand) {
    float s = clamp(elevU8 / 100.0, 0.0, 1.0);
    return mix(vec3(0.032, 0.065, 0.108), vec3(0.125, 0.245, 0.310), s);
  }
  float h = clamp((elevU8 - 101.0) / 154.0, 0.0, 1.0);
  vec3 c0 = vec3(0.195, 0.305, 0.225); // Lowland coastal
  vec3 c1 = vec3(0.415, 0.445, 0.275); // Plains
  vec3 c2 = vec3(0.555, 0.440, 0.270); // Highlands
  vec3 c3 = vec3(0.460, 0.320, 0.245); // Mountains
  vec3 c4 = vec3(0.760, 0.780, 0.805); // High Alpine snow
  if (h < 0.25) return mix(c0, c1, h / 0.25);
  if (h < 0.52) return mix(c1, c2, (h - 0.25) / 0.27);
  if (h < 0.78) return mix(c2, c3, (h - 0.52) / 0.26);
  return mix(c3, c4, (h - 0.78) / 0.22);
}

void main() {
  // Screen pixel with top-left origin so row 0 is North (top)
  vec2 fragPx = vec2(vUv.x * uResolution.x, (1.0 - vUv.y) * uResolution.y);
  vec2 worldPos = uCamPos + (fragPx - 0.5 * uResolution) / uZoom;

  // Analytical pointy-top axial coordinates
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

  // Out-of-bounds polar margin (north of 75N or south of 56.2S)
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

  // Fetch current hex data
  uvec4 st = fetchStatic(wCol, row);
  vec4 dyn = fetchDynamic(wCol, row);
  uint terrain = st.r;
  float elevU8 = float(st.g);
  uint flagsLow = st.b;
  uint flagsHigh = st.a;
  uint geoFlags = flagsLow | (flagsHigh << 8u);
  bool isLand = (terrain >= 2u);
  float popNorm = dyn.r;

  float hNoise = hash21(vec2(float(wCol), float(row)));

  // Evaluate 6 edges + neighbor relief gradient + coastline/river masks
  float minEdgeDist = 10.0;
  float coastEdge = 0.0;
  float riverCore = 0.0;
  float riverBank = 0.0;
  vec2 grad = vec2(0.0);

  // Screen-space pixel width in world units for razor-sharp anti-aliased strokes
  float pxWorld = 1.0 / max(uZoom, 0.5);

  bool oddRow = ((row & 1) == 1);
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

    // Accumulate elevation gradient (land-to-land or sea-to-sea within map bounds)
    if (inBounds && nLand == isLand) {
      grad += EDGE_NORM[d] * (nElev - elevU8);
    }

    // Coastline stroke along shared in-bounds land/water edges (prevents top polar-row edge artifacts)
    if (inBounds && isLand != nLand) {
      float coastW = clamp(pxWorld * 1.45, 0.025, 0.14);
      coastEdge = max(coastEdge, 1.0 - smoothstep(coastW * 0.35, coastW, eDist));
    }

    // Connected dual-graph river stroke along hex edges tagged in geoFlags bits 0..5
    if (isLand && ((geoFlags & (1u << uint(d))) != 0u)) {
      float coreW = clamp(pxWorld * 1.55, 0.055, 0.18);
      float bankW = clamp(pxWorld * 2.55, 0.100, 0.28);
      riverCore = max(riverCore, 1.0 - smoothstep(coreW * 0.30, coreW, eDist));
      riverBank = max(riverBank, 1.0 - smoothstep(bankW * 0.45, bankW, eDist));
    }
  }

  // Base color by active map mode
  vec3 color;
  if (uMapMode == 0) {
    color = terrainBaseColor(terrain, elevU8 / 255.0, hNoise);
  } else if (uMapMode == 1) {
    color = populationRamp(popNorm, isLand);
  } else {
    color = elevationRamp(elevU8, isLand);
  }

  // Directional NW-to-SE topographic hillshade + procedural ridged peaks on Mountains/Alpine/Hills
  if (isLand) {
    vec2 ridgeGrad = vec2(0.0);
    float ridgeVal = 0.5;
    float ruggedAmt = 0.0;
    if (terrain == 7u) ruggedAmt = 0.35;
    else if (terrain == 8u) ruggedAmt = 0.85;
    else if (terrain == 9u) ruggedAmt = 1.00;

    if (ruggedAmt > 0.01 && uMapMode != 1) {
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
    float reliefAmt = uReliefStrength * (uMapMode == 1 ? 0.32 : 0.92);
    color *= mix(1.0, clamp(0.62 + shade * 0.72, 0.50, 1.38), reliefAmt);

    // Subtle rocky crest highlight & snow-dusted alpine peaks on steep mountain ridges
    if (ruggedAmt > 0.4 && uMapMode == 0) {
      float crest = smoothstep(0.54, 0.88, ridgeVal) * ruggedAmt * uReliefStrength;
      vec3 crestCol = (terrain == 9u) ? vec3(0.84, 0.87, 0.90) : vec3(0.58, 0.57, 0.55);
      float valley = smoothstep(0.45, 0.12, ridgeVal) * ruggedAmt * uReliefStrength;
      color = mix(color, crestCol, crest * (terrain == 9u ? 0.52 : 0.34));
      color *= (1.0 - valley * 0.24);
    }
  } else {
    // Subtle bathymetry contour rings in ocean
    float band = abs(fract(elevU8 * 0.09) - 0.5);
    float contour = 1.0 - smoothstep(0.0, 0.07, band);
    color += vec3(0.015, 0.032, 0.045) * contour * (uMapMode == 1 ? 0.25 : 0.75);
  }

  // Urban core subtle warm amber cluster glow in Terrain mode
  if (uMapMode == 0 && terrain == 13u) {
    float rCenter = length(local);
    float glow = exp(-rCenter * rCenter * 10.0);
    color = mix(color, vec3(0.76, 0.58, 0.28), glow * 0.34);
  }

  // Major Port subtle teal-amber dot indicator on close zoom
  if (uMapMode == 0 && ((geoFlags & 128u) != 0u) && uZoom > 14.0) {
    float dotDist = length(local);
    float portDot = 1.0 - smoothstep(0.06, 0.11, dotDist);
    color = mix(color, vec3(0.45, 0.74, 0.82), portDot * 0.45);
  }

  // Connected Rivers (dark riverbed outline + crisp steel-cyan water core)
  if (riverBank > 0.01) {
    float riverVis = smoothstep(1.6, 4.2, uZoom);
    vec3 bankCol = vec3(0.04, 0.09, 0.13);
    vec3 coreCol = (uMapMode == 1) ? vec3(0.14, 0.34, 0.46) : vec3(0.21, 0.51, 0.67);
    color = mix(color, bankCol, riverBank * 0.65 * riverVis);
    color = mix(color, coreCol, riverCore * 0.96 * riverVis);
  }

  // Crisp Coastline ink + shallow edge highlight
  if (coastEdge > 0.01) {
    vec3 coastCol = isLand ? vec3(0.04, 0.06, 0.07) : vec3(0.18, 0.31, 0.39);
    color = mix(color, coastCol, coastEdge * (isLand ? 0.78 : 0.42));
  }

  // Zoom-adaptive crisp hex grid lines
  float gridFade = smoothstep(4.2, 12.5, uZoom) * uGridOpacity;
  if (gridFade > 0.005) {
    float lineW = clamp(pxWorld * 0.85, 0.012, 0.055);
    float edgeLine = 1.0 - smoothstep(lineW * 0.3, lineW, minEdgeDist);
    vec3 gridCol = isLand ? vec3(0.05, 0.07, 0.08) : vec3(0.14, 0.24, 0.32);
    color = mix(color, gridCol, edgeLine * gridFade * (isLand ? 0.48 : 0.28));
  }

  // Subtle gritty tactile grain (screen-space micro-texture)
  float grain = (hash21(floor(fragPx * 0.5)) - 0.5) * 0.022;
  color += vec3(grain);

  // Hover hex highlight reticle
  if (uHoverHex.x == wCol && uHoverHex.y == row) {
    float hW = clamp(pxWorld * 1.9, 0.04, 0.14);
    float ring = 1.0 - smoothstep(hW * 0.35, hW, minEdgeDist);
    color = mix(color, vec3(0.88, 0.78, 0.48), ring * 0.72 + 0.08);
  }

  // Selected hex pulsing tactical amber border
  if (uSelectedHex.x == wCol && uSelectedHex.y == row) {
    float pulse = 0.82 + 0.18 * sin(uTime * 4.5);
    float sW = clamp(pxWorld * 2.6, 0.06, 0.18);
    float ring = 1.0 - smoothstep(sW * 0.35, sW, minEdgeDist);
    color = mix(color, vec3(0.95, 0.76, 0.30), ring * 0.95 * pulse + 0.13);
  }

  // Subtle command-bunker edge vignette
  vec2 vigUv = vUv * 2.0 - 1.0;
  float vig = 1.0 - dot(vigUv, vigUv) * 0.14;
  color *= clamp(vig, 0.78, 1.0);

  fragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`;
