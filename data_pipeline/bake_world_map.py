"""
New Dawn — Chunk 1 Step 1 Offline Earth GIS Baker (800x400 + Real Global DEM)
Rasterizes public-domain Natural Earth 50m vectors, 2048x1024 NASA/GEBCO DEM
(earth_topology.png), and GeoNames cities15000 onto the 800x400 pointy-top odd-r
Miller Cylindrical hex grid and emits:
  - data/world_hexes.bin.gz   (NDM1 SoA binary: terrain, elevation, geoFlags, basePop, ...)
  - data/world_places.json.gz (Canonical world cities from Natural Earth populated places)
"""

import gzip
import heapq
import json
import math
import struct
import time
import zlib
from collections import defaultdict, deque
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = Path(__file__).resolve().parent / "raw"
DATA_DIR = ROOT / "data"

MAP_W = 800
MAP_H = 400
TOTAL_HEXES = MAP_W * MAP_H
BINARY_MAGIC = 0x4E444D31  # "NDM1"

SQRT3 = math.sqrt(3.0)
HEX_R = 1.0 / SQRT3
HEX_DY = 1.5 * HEX_R
WORLD_W = float(MAP_W)

LAT_NORTH = 75.0
LAT_SOUTH = -56.2

TERRAIN_DEEP_OCEAN = 0
TERRAIN_COASTAL_SEA = 1
TERRAIN_PLAINS = 2
TERRAIN_FARMLAND = 3
TERRAIN_FOREST = 4
TERRAIN_BOREAL = 5
TERRAIN_JUNGLE = 6
TERRAIN_HILLS = 7
TERRAIN_MOUNTAINS = 8
TERRAIN_ALPINE = 9
TERRAIN_DESERT = 10
TERRAIN_TUNDRA = 11
TERRAIN_MARSH = 12
TERRAIN_URBAN = 13

GEO_RIVER_MASK = 0x3F
GEO_COASTAL = 1 << 6
GEO_PORT = 1 << 7
GEO_STRAIT = 1 << 8
GEO_IMPASSABLE = 1 << 9
GEO_MAJOR_CITY = 1 << 10
GEO_LAKE = 1 << 11

EVEN_DIRS = [(1, 0), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1)]
ODD_DIRS = [(1, 0), (1, 1), (0, 1), (-1, 0), (0, -1), (1, -1)]

CORNER_OFFS = [
    (0.5, -0.5 * HEX_R),
    (0.5,  0.5 * HEX_R),
    (0.0,  HEX_R),
    (-0.5,  0.5 * HEX_R),
    (-0.5, -0.5 * HEX_R),
    (0.0, -HEX_R),
]


def miller_y(lat_deg):
    phi = np.deg2rad(lat_deg)
    return 1.25 * np.log(np.tan(np.pi * 0.25 + 0.4 * phi))


def inv_miller_y(y):
    return np.rad2deg(2.5 * np.arctan(np.exp(0.8 * y)) - 0.625 * np.pi)


Y_NORTH = float(miller_y(LAT_NORTH))
Y_SOUTH = float(miller_y(LAT_SOUTH))
Y_SPAN = Y_NORTH - Y_SOUTH


def lat_lon_to_world(lat: float, lon: float):
    norm_lon = ((lon + 180.0) % 360.0) / 360.0
    my = float(miller_y(max(LAT_SOUTH, min(LAT_NORTH, lat))))
    y_frac = (Y_NORTH - my) / Y_SPAN
    return norm_lon * MAP_W, y_frac * MAP_H * HEX_DY


def world_to_hex(wx: float, wy: float):
    px = wx - 0.5
    py = wy - HEX_R
    qf = px - py / SQRT3
    rf = (2.0 / SQRT3) * py
    sf = -qf - rf

    q = round(qf)
    r = round(rf)
    s = round(sf)
    qd = abs(q - qf)
    rd = abs(r - rf)
    sd = abs(s - sf)
    if qd > rd and qd > sd:
        q = -r - s
    elif rd > sd:
        r = -q - s

    row = int(r)
    col = int(q) + ((row - (row & 1)) >> 1)
    if row < 0 or row >= MAP_H:
        return col % MAP_W, row, -1
    wcol = col % MAP_W
    return wcol, row, row * MAP_W + wcol


def lat_lon_to_idx(lat: float, lon: float) -> int:
    if lat > LAT_NORTH or lat < LAT_SOUTH:
        return -1
    wx, wy = lat_lon_to_world(lat, lon)
    return world_to_hex(wx, wy)[2]


def build_hex_coords():
    rows = np.repeat(np.arange(MAP_H, dtype=np.float64), MAP_W)
    cols = np.tile(np.arange(MAP_W, dtype=np.float64), MAP_H)
    x_frac = (cols + (rows.astype(np.int32) & 1) * 0.5 + 0.5) / MAP_W
    lons = -180.0 + x_frac * 360.0
    y_frac = (rows + 0.5) / MAP_H
    my = Y_NORTH - y_frac * Y_SPAN
    lats = inv_miller_y(my)
    return lons, lats


def build_neighbors():
    nbrs = np.full((TOTAL_HEXES, 6), -1, dtype=np.int32)
    for r in range(MAP_H):
        dirs = ODD_DIRS if (r & 1) else EVEN_DIRS
        base = r * MAP_W
        for d, (dc, dr) in enumerate(dirs):
            nr = r + dr
            if 0 <= nr < MAP_H:
                cs = (np.arange(MAP_W, dtype=np.int32) + dc) % MAP_W
                nbrs[base:base + MAP_W, d] = nr * MAP_W + cs
    return nbrs


def decode_grayscale_png(path: Path) -> np.ndarray:
    """Zero-dependency PNG decoder (handles 8-bit grayscale/RGB/RGBA equirectangular DEM)."""
    data = path.read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n", f"Not a PNG: {path}"
    pos = 8
    idat = bytearray()
    w = h = bitd = ctype_p = 0
    while pos < len(data):
        ln, ctype = struct.unpack(">I4s", data[pos:pos + 8])
        chunk = data[pos + 8:pos + 8 + ln]
        pos += 12 + ln
        if ctype == b"IHDR":
            w, h, bitd, ctype_p, _, _, _ = struct.unpack(">IIBBBBB", chunk)
        elif ctype == b"IDAT":
            idat.extend(chunk)
    raw = zlib.decompress(bytes(idat))
    bpp = {0: 1, 2: 3, 4: 2, 6: 4}[ctype_p] * (bitd // 8)
    stride = w * bpp
    rows = np.zeros((h, stride), dtype=np.uint8)
    for y in range(h):
        f = raw[y * (stride + 1)]
        r = np.frombuffer(raw, dtype=np.uint8, count=stride, offset=y * (stride + 1) + 1).astype(np.int32)
        prev = rows[y - 1].astype(np.int32) if y > 0 else np.zeros(stride, dtype=np.int32)
        if f == 0:
            out = r
        elif f == 1:
            out = r.copy()
            for x in range(bpp, stride):
                out[x] = (out[x] + out[x - bpp]) & 0xFF
        elif f == 2:
            out = (r + prev) & 0xFF
        elif f == 3:
            out = r.copy()
            for x in range(stride):
                a = out[x - bpp] if x >= bpp else 0
                out[x] = (out[x] + ((a + prev[x]) >> 1)) & 0xFF
        elif f == 4:
            out = r.copy()
            for x in range(stride):
                a = out[x - bpp] if x >= bpp else 0
                b = prev[x]
                c = prev[x - bpp] if x >= bpp else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                out[x] = (out[x] + pr) & 0xFF
        else:
            raise ValueError(f"Unsupported PNG filter {f}")
        rows[y] = out.astype(np.uint8)
    return rows[:, ::bpp]


def sample_global_dem(lons: np.ndarray, lats: np.ndarray, dem_path: Path):
    """
    Samples real 2048x1024 global elevation DEM (earth_topology.png) returning:
      - dem_mean_m: mean altitude in meters over hex footprint
      - dem_max_m:  peak altitude in meters over hex footprint (preserves sharp ridges!)
      - dem_relief: local max - min relief in meters (distinguishes jagged mountains from flat plateaus!)
    """
    img = decode_grayscale_png(dem_path).astype(np.float64) * 25.0  # 0..248 -> 0..6200 m
    dh, dw = img.shape

    fx = ((lons + 180.0) / 360.0) * dw
    fy = ((90.0 - lats) / 180.0) * dh
    ix0 = np.floor(fx).astype(np.int32) % dw
    iy0 = np.clip(np.floor(fy).astype(np.int32), 0, dh - 1)

    # Sample 3x3 DEM neighborhood (~50 km footprint) to extract mean, peak, and ruggedness
    samples = []
    for dy in (-1, 0, 1):
        ny = np.clip(iy0 + dy, 0, dh - 1)
        for dx in (-1, 0, 1):
            nx = (ix0 + dx) % dw
            samples.append(img[ny, nx])
    stack = np.stack(samples, axis=0)
    dem_mean = np.mean(stack, axis=0)
    dem_max = np.max(stack, axis=0)
    dem_min = np.min(stack, axis=0)
    # Also compute wider 5x5 relief (~90 km) so steep slopes near range margins stand out cleanly
    wide = [
        img[np.clip(iy0 + dy, 0, dh - 1), (ix0 + dx) % dw]
        for dy, dx in [(-2, 0), (2, 0), (0, -2), (0, 2), (-2, -2), (2, 2), (-2, 2), (2, -2)]
    ]
    wide_stack = np.stack(wide, axis=0)
    dem_relief = np.maximum(dem_max - dem_min, (np.max(wide_stack, axis=0) - np.min(wide_stack, axis=0)) * 0.72)
    return dem_mean, dem_max, dem_relief


def points_in_ring(px: np.ndarray, py: np.ndarray, ring: list) -> np.ndarray:
    arr = np.asarray(ring, dtype=np.float64)
    x1 = arr[:-1, 0]
    y1 = arr[:-1, 1]
    x2 = arr[1:, 0]
    y2 = arr[1:, 1]

    inside = np.zeros(len(px), dtype=bool)
    for i in range(len(x1)):
        yi = y1[i]
        yj = y2[i]
        cond = (yi > py) != (yj > py)
        if not np.any(cond):
            continue
        idx = np.nonzero(cond)[0]
        x_int = x1[i] + (py[idx] - yi) * (x2[i] - x1[i]) / (yj - yi)
        inside[idx] ^= (px[idx] < x_int)
    return inside


def rasterize_polygon_mask(lons: np.ndarray, lats: np.ndarray, geom: dict) -> np.ndarray:
    mask = np.zeros(len(lons), dtype=bool)
    gtype = geom.get("type")
    if gtype == "Polygon":
        polys = [geom["coordinates"]]
    elif gtype == "MultiPolygon":
        polys = geom["coordinates"]
    else:
        return mask

    for poly in polys:
        if not poly:
            continue
        outer = poly[0]
        if len(outer) < 4:
            continue
        xs = [p[0] for p in outer]
        ys = [p[1] for p in outer]
        minx, maxx = min(xs), max(xs)
        miny, maxy = min(ys), max(ys)
        if maxy < LAT_SOUTH - 0.5 or miny > LAT_NORTH + 0.5:
            continue

        cand = np.nonzero(
            (lons >= minx) & (lons <= maxx) & (lats >= miny) & (lats <= maxy)
        )[0]
        if len(cand) == 0:
            continue
        in_outer = points_in_ring(lons[cand], lats[cand], outer)
        if not np.any(in_outer):
            continue
        hits = cand[in_outer]
        for hole in poly[1:]:
            if len(hole) < 4 or len(hits) == 0:
                continue
            hxs = [p[0] for p in hole]
            hys = [p[1] for p in hole]
            hmask = (
                (lons[hits] >= min(hxs)) & (lons[hits] <= max(hxs)) &
                (lats[hits] >= min(hys)) & (lats[hits] <= max(hys))
            )
            if np.any(hmask):
                hidx = hits[hmask]
                in_hole = points_in_ring(lons[hidx], lats[hidx], hole)
                if np.any(in_hole):
                    keep = np.ones(len(hits), dtype=bool)
                    keep[np.nonzero(hmask)[0][in_hole]] = False
                    hits = hits[keep]
        if len(hits) > 0:
            mask[hits] = True
    return mask


def rasterize_geojson_mask(lons: np.ndarray, lats: np.ndarray, features: list) -> np.ndarray:
    mask = np.zeros(len(lons), dtype=bool)
    for feat in features:
        geom = feat.get("geometry")
        if geom:
            mask |= rasterize_polygon_mask(lons, lats, geom)
    return mask


def filter_small_components(mask: np.ndarray, nbrs: np.ndarray, min_size: int) -> np.ndarray:
    """Keep only connected hex components with at least min_size hexes (removes 1-hex pond scatter)."""
    out = np.zeros_like(mask)
    visited = np.zeros_like(mask)
    seeds = np.nonzero(mask)[0]
    for s in seeds:
        si = int(s)
        if visited[si]:
            continue
        comp = [si]
        visited[si] = True
        q = deque([si])
        while q:
            cur = q.popleft()
            for d in range(6):
                nb = int(nbrs[cur, d])
                if nb >= 0 and mask[nb] and not visited[nb]:
                    visited[nb] = True
                    comp.append(nb)
                    q.append(nb)
        if len(comp) >= min_size:
            out[comp] = True
    return out


def smooth_hex_field(field: np.ndarray, nbrs: np.ndarray, mask: np.ndarray, iterations: int = 2, alpha: float = 0.45):
    out = field.copy()
    valid = np.nonzero(mask)[0]
    for _ in range(iterations):
        nxt = out.copy()
        n_idx = nbrs[valid]
        ok = (n_idx >= 0)
        safe_idx = np.where(ok, n_idx, 0)
        ok &= mask[safe_idx]
        vals = np.where(ok, out[safe_idx], 0.0)
        cnt = np.sum(ok, axis=1)
        has_n = cnt > 0
        avg = np.divide(np.sum(vals, axis=1), np.maximum(cnt, 1))
        nxt[valid[has_n]] = out[valid[has_n]] * (1.0 - alpha) + avg[has_n] * alpha
        out = nxt
    return out


def bfs_distance_from_mask(seed_mask: np.ndarray, nbrs: np.ndarray, max_dist: int = 32) -> np.ndarray:
    dist = np.full(TOTAL_HEXES, max_dist, dtype=np.int16)
    frontier = np.nonzero(seed_mask)[0]
    dist[frontier] = 0
    for step in range(1, max_dist):
        if len(frontier) == 0:
            break
        cand = nbrs[frontier].ravel()
        cand = cand[cand >= 0]
        cand = np.unique(cand)
        unvisited = cand[dist[cand] > step]
        dist[unvisited] = step
        frontier = unvisited
    return dist


def load_geojson(name: str) -> list:
    path = RAW_DIR / name
    if not path.exists():
        print(f"  [warn] missing {name}")
        return []
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f).get("features", [])


def get_scalerank(props: dict) -> int:
    val = props.get("scalerank")
    if val is None:
        val = props.get("SCALERANK")
    return 99 if val is None else int(val)


def build_connected_rivers(is_land: np.ndarray, nbrs: np.ndarray, geo_flags: np.ndarray, river_feats: list) -> int:
    """
    Traces Natural Earth rivers & narrow lake centerlines continuously onto the dual
    hex-corner graph so every major river is an unbroken chain of shared land-hex edges.
    """
    half_r = 0.5 * HEX_R
    wrap_ix = MAP_W * 2

    def corner_key(vx: float, vy: float):
        ix = round(vx * 2.0) % wrap_ix
        iy = round(vy / half_r)
        return (ix, iy)

    v_coords = {}
    dual_adj = defaultdict(list)
    hex_corners = {}

    land_indices = np.nonzero(is_land)[0]
    for idx in land_indices:
        idx_i = int(idx)
        r = idx_i // MAP_W
        c = idx_i - r * MAP_W
        cx = c + (r & 1) * 0.5 + 0.5
        cy = r * HEX_DY + HEX_R
        keys = []
        for k in range(6):
            vx = cx + CORNER_OFFS[k][0]
            vy = cy + CORNER_OFFS[k][1]
            vk = corner_key(vx, vy)
            if vk not in v_coords:
                v_coords[vk] = (vx % WORLD_W, vy)
            keys.append(vk)
        hex_corners[idx_i] = keys

        for d in range(6):
            nb = int(nbrs[idx_i, d])
            if nb >= 0 and is_land[nb] and idx_i < nb:
                u = keys[d]
                v = keys[(d + 1) % 6]
                opp = (d + 3) % 6
                dual_adj[u].append((v, idx_i, d, nb, opp))
                dual_adj[v].append((u, idx_i, d, nb, opp))

    def wrap_dx(x1: float, x2: float) -> float:
        dx = x2 - x1
        if dx > WORLD_W * 0.5:
            dx -= WORLD_W
        elif dx < -WORLD_W * 0.5:
            dx += WORLD_W
        return dx

    def v_dist(a, b) -> float:
        ax, ay = v_coords[a]
        bx, by = v_coords[b]
        return math.hypot(wrap_dx(ax, bx), by - ay)

    def nearest_dual_vertex(wx: float, wy: float):
        _, _, hidx = world_to_hex(wx, wy)
        if hidx < 0:
            return None
        cand_hexes = [hidx]
        if not is_land[hidx]:
            for d in range(6):
                nb = int(nbrs[hidx, d])
                if nb >= 0 and is_land[nb]:
                    cand_hexes.append(nb)
        best_v = None
        best_d2 = 1e9
        for ch in cand_hexes:
            ks = hex_corners.get(ch)
            if not ks:
                continue
            for vk in ks:
                if vk not in dual_adj:
                    continue
                vx, vy = v_coords[vk]
                d2 = wrap_dx(wx, vx) ** 2 + (wy - vy) ** 2
                if d2 < best_d2:
                    best_d2 = d2
                    best_v = vk
        return best_v if best_d2 <= 1.35 else None

    def shortest_dual_path(v_start, v_goal, max_expansions: int = 200):
        if v_start == v_goal:
            return []
        for edge in dual_adj[v_start]:
            if edge[0] == v_goal:
                return [edge]
        open_heap = [(v_dist(v_start, v_goal), 0.0, v_start)]
        came_from = {}
        g_score = {v_start: 0.0}
        expansions = 0
        while open_heap and expansions < max_expansions:
            _, g, cur = heapq.heappop(open_heap)
            if cur == v_goal:
                path = []
                node = cur
                while node in came_from:
                    prev, edge = came_from[node]
                    path.append(edge)
                    node = prev
                path.reverse()
                return path
            if g > g_score.get(cur, 1e9) + 1e-6:
                continue
            expansions += 1
            for edge in dual_adj[cur]:
                nxt = edge[0]
                ng = g + HEX_R
                if ng < g_score.get(nxt, 1e9):
                    g_score[nxt] = ng
                    came_from[nxt] = (cur, edge)
                    f = ng + v_dist(nxt, v_goal) * 1.05
                    heapq.heappush(open_heap, (f, ng, nxt))
        return None

    marked_edges = 0
    for feat in river_feats:
        props = feat.get("properties") or {}
        if (props.get("featurecla") or "") not in ("River", "Lake Centerline"):
            continue
        if get_scalerank(props) > 5:
            continue
        geom = feat.get("geometry") or {}
        gtype = geom.get("type")
        if gtype == "LineString":
            lines = [geom["coordinates"]]
        elif gtype == "MultiLineString":
            lines = geom["coordinates"]
        else:
            continue

        for line in lines:
            if len(line) < 2:
                continue
            world_pts = []
            for pt in line:
                lon, lat = pt[0], pt[1]
                if lat > LAT_NORTH or lat < LAT_SOUTH:
                    continue
                wx, wy = lat_lon_to_world(lat, lon)
                if world_pts:
                    px, py = world_pts[-1]
                    dx = wrap_dx(px, wx)
                    dy = wy - py
                    seg_len = math.hypot(dx, dy)
                    if seg_len > 0.45:
                        steps = int(math.ceil(seg_len / 0.42))
                        for s in range(1, steps):
                            t = s / steps
                            world_pts.append(((px + dx * t) % WORLD_W, py + dy * t))
                world_pts.append((wx, wy))

            prev_v = None
            for wx, wy in world_pts:
                cur_v = nearest_dual_vertex(wx, wy)
                if cur_v is None:
                    prev_v = None
                    continue
                if prev_v is not None and cur_v != prev_v:
                    if v_dist(prev_v, cur_v) < 12.0:
                        path = shortest_dual_path(prev_v, cur_v)
                        if path:
                            for (_, hA, dA, hB, dB) in path:
                                before = geo_flags[hA]
                                geo_flags[hA] |= (1 << dA)
                                geo_flags[hB] |= (1 << dB)
                                if geo_flags[hA] != before:
                                    marked_edges += 1
                prev_v = cur_v
    return marked_edges


def main():
    t0 = time.time()
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    print(f"[1/7] Building {MAP_W}x{MAP_H} hex coordinates & neighbor table...")
    lons, lats = build_hex_coords()
    nbrs = build_neighbors()

    # 7-point hex-footprint supersampling for crisp coastlines & islands
    dlon = (360.0 / MAP_W) * 0.34
    dlat = (LAT_NORTH - LAT_SOUTH) / MAP_H * 0.30
    sample_offsets = [
        (0.0, 0.0),
        (dlon, 0.0), (-dlon, 0.0),
        (dlon * 0.5, dlat), (-dlon * 0.5, dlat),
        (dlon * 0.5, -dlat), (-dlon * 0.5, -dlat),
    ]

    print("[2/7] Rasterizing Natural Earth 50m Land, Clean Major Lakes & Glaciers...")
    land_feats = load_geojson("ne_50m_land.geojson")
    land_votes = np.zeros(TOTAL_HEXES, dtype=np.uint8)
    for ox, oy in sample_offsets:
        slon = ((lons + ox + 180.0) % 360.0) - 180.0
        slat = np.clip(lats + oy, -89.0, 89.0)
        land_votes += rasterize_geojson_mask(slon, slat, land_feats).astype(np.uint8)
    center_land = rasterize_geojson_mask(lons, lats, land_feats)
    is_land = center_land | (land_votes >= 3)

    # Crisp Mediterranean boot & island retention
    med_boot_box = (lats >= 36.4) & (lats <= 43.2) & (lons >= 7.8) & (lons <= 18.8)
    is_land |= (med_boot_box & (land_votes >= 2))

    # Carve major world lakes (filtering out 1-2 hex pond scatter while keeping all major lakes sharp!)
    lake_feats = load_geojson("ne_50m_lakes.geojson")
    raw_lakes = [f for f in lake_feats if get_scalerank(f.get("properties") or {}) <= 5]
    cand_lakes = rasterize_geojson_mask(lons, lats, raw_lakes)
    is_lake = filter_small_components(cand_lakes, nbrs, min_size=3)
    caspian_mask = (~is_land) & (lats >= 36.2) & (lats <= 47.4) & (lons >= 46.5) & (lons <= 54.5)
    is_lake |= caspian_mask
    is_land &= ~is_lake

    # Enforce key strategic maritime chokepoints & open narrow gulfs cleanly at 800x400
    strait_points = [
        # Mediterranean & Black Sea straits
        (35.98, -5.55),   # Strait of Gibraltar
        (41.15, 29.08),   # Bosporus (N)
        (41.00, 29.02),   # Bosporus (S)
        (40.68, 28.00),   # Sea of Marmara
        (40.15, 26.35),   # Dardanelles (N)
        (39.95, 26.15),   # Dardanelles (S)
        (45.28, 36.60),   # Kerch Strait (Crimea -> Sea of Azov)
        (38.12, 15.56),   # Strait of Messina
        (41.32, 9.20),    # Strait of Bonifacio
        # Suez / Gulf of Suez (keep open Gulf up to Suez without pinching off a pond)
        (27.85, 33.75),   # Mouth of Gulf of Suez
        (28.30, 33.25),   # Lower Gulf of Suez
        (28.80, 32.95),   # Mid Gulf of Suez
        (29.35, 32.68),   # Upper Gulf of Suez
        (29.95, 32.55),   # Suez Canal (land/canal marker)
        # Global chokepoints
        (50.95, 1.45),    # Strait of Dover
        (50.55, 0.30),    # English Channel
        (55.70, 12.70),   # Oresund / Danish Straits
        (26.55, 56.35),   # Strait of Hormuz
        (12.60, 43.35),   # Bab el-Mandeb
        (9.10, -79.70),   # Panama Canal (land/canal marker)
        (24.30, 119.50),  # Taiwan Strait
        (23.50, 119.20),  # Taiwan Strait S
        (34.50, 129.30),  # Korea Strait
        (41.45, 140.65),  # Tsugaru Strait
        (1.28, 103.55),   # Strait of Malacca / Singapore
        (2.50, 101.20),   # Strait of Malacca N
        (65.70, -168.90), # Bering Strait
        (-41.25, 174.40), # Cook Strait (NZ)
        (-39.80, 146.50), # Bass Strait
        (-6.05, 105.85),  # Sunda Strait
        (9.60, 79.60),    # Palk Strait
    ]
    canal_land = {(29.95, 32.55), (9.10, -79.70)}
    geo_flags = np.zeros(TOTAL_HEXES, dtype=np.uint16)
    geo_flags[is_lake] |= GEO_LAKE
    for slat, slon in strait_points:
        sidx = lat_lon_to_idx(slat, slon)
        if sidx >= 0:
            geo_flags[sidx] |= GEO_STRAIT
            if (slat, slon) not in canal_land:
                is_land[sidx] = False

    # Re-ensure Crimea's Perekop Isthmus connects Crimea cleanly to mainland Ukraine
    perekop_idx = lat_lon_to_idx(46.15, 33.70)
    if perekop_idx >= 0:
        is_land[perekop_idx] = True

    glacier_feats = load_geojson("ne_50m_glaciated_areas.geojson")
    is_glacier = rasterize_geojson_mask(lons, lats, glacier_feats) & is_land

    print(f"   -> Land hexes: {int(np.sum(is_land)):,} ({np.sum(is_land)/TOTAL_HEXES*100:.1f}%), Clean Lakes: {int(np.sum(is_lake)):,}")

    land_dist = bfs_distance_from_mask(is_land, nbrs, max_dist=30)
    sea_dist = bfs_distance_from_mask(~is_land, nbrs, max_dist=30)
    is_coastal_land = is_land & (sea_dist == 1)
    geo_flags[is_coastal_land] |= GEO_COASTAL

    print("[3/7] Sampling Real 2048x1024 Global Elevation DEM (earth_topology.png)...")
    dem_path = RAW_DIR / "earth_topology.png"
    dem_mean, dem_max, dem_relief = sample_global_dem(lons, lats, dem_path)

    # Also rasterize Desert / Tundra / Marsh / Jungle Basin polygons (NO flat mountain sausages!)
    region_feats = load_geojson("ne_50m_geography_regions_polys.geojson")
    reg_buckets = defaultdict(list)
    for feat in region_feats:
        props = feat.get("properties") or {}
        fc = (props.get("FEATURECLA") or "").strip()
        name = (props.get("NAME") or "").lower()
        if fc == "Desert":
            reg_buckets["desert"].append(feat)
        elif fc == "Tundra":
            reg_buckets["tundra"].append(feat)
        elif fc in ("Wetlands", "Delta"):
            reg_buckets["marsh"].append(feat)
        elif fc == "Basin":
            if "amazon" in name or "congo" in name:
                reg_buckets["jungle_basin"].append(feat)
            elif "tarim" in name or "qaidam" in name or "great basin" in name:
                reg_buckets["desert"].append(feat)

    mask_desert = rasterize_geojson_mask(lons, lats, reg_buckets["desert"]) & is_land
    mask_tundra = rasterize_geojson_mask(lons, lats, reg_buckets["tundra"]) & is_land
    mask_marsh = rasterize_geojson_mask(lons, lats, reg_buckets["marsh"]) & is_land
    mask_jbasin = rasterize_geojson_mask(lons, lats, reg_buckets["jungle_basin"]) & is_land

    print("[4/7] Parsing GeoNames ~32k cities (Population) & Natural Earth Canonical Cities...")
    city_pop_hex = np.zeros(TOTAL_HEXES, dtype=np.float64)
    geonames_path = RAW_DIR / "cities15000.txt"
    if geonames_path.exists():
        with open(geonames_path, "r", encoding="utf-8") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) < 17:
                    continue
                try:
                    clat = float(parts[4])
                    clon = float(parts[5])
                    cpop = int(parts[14]) if parts[14] else 0
                except ValueError:
                    continue
                if cpop <= 0:
                    continue
                idx = lat_lon_to_idx(clat, clon)
                if idx < 0:
                    continue
                if not is_land[idx]:
                    snapped = -1
                    for d in range(6):
                        n = nbrs[idx, d]
                        if n >= 0 and is_land[n]:
                            snapped = int(n)
                            break
                    idx = snapped
                if idx >= 0:
                    city_pop_hex[idx] += cpop

    # Real DEM elevation blend: 65% mean + 35% peak preserves sharp mountain crests without flattening
    elev_m = np.where(is_land, dem_mean * 0.65 + dem_max * 0.35, 0.0)
    # Minimal 1-pass gentle anti-aliasing + subtle isotropic noise
    rng = np.random.default_rng(20250101)
    raw_noise = rng.normal(0.0, 1.0, size=TOTAL_HEXES)
    smooth_noise = smooth_hex_field(raw_noise, nbrs, is_land, iterations=4, alpha=0.55)
    elev_m = np.clip(elev_m + smooth_noise * 35.0, 0.0, 6500.0)

    raw_b = rng.normal(0.0, 1.0, size=TOTAL_HEXES)
    biome_jitter = smooth_hex_field(raw_b, nbrs, is_land, iterations=10, alpha=0.55) * 5.2

    elevation_u8 = np.zeros(TOTAL_HEXES, dtype=np.uint8)
    sea_noise = smooth_hex_field(rng.normal(0.0, 1.0, size=TOTAL_HEXES), nbrs, ~is_land, iterations=4, alpha=0.5)
    sea_depth_val = np.clip(98.0 - land_dist.astype(np.float64) * 4.4 + sea_noise * 4.0, 12.0, 98.0)
    sea_depth_val[is_lake] = 89.0
    elevation_u8[~is_land] = sea_depth_val[~is_land].astype(np.uint8)
    land_norm = np.sqrt(np.clip(elev_m / 5600.0, 0.0, 1.0))
    elevation_u8[is_land] = np.clip(102.0 + land_norm[is_land] * 153.0, 102.0, 255.0).astype(np.uint8)

    print("[5/7] Tracing 100% Connected Dual-Graph Rivers (incl. Lake Centerlines)...")
    river_feats = load_geojson("ne_50m_rivers_lake_centerlines.geojson")
    river_edge_cnt = build_connected_rivers(is_land, nbrs, geo_flags, river_feats)
    print(f"   -> Connected river hex edges marked: {river_edge_cnt:,}")

    print("[6/7] Assigning 14 Real-World Terrains (Real DEM Ruggedness) & Calibrating 2025 Pop...")
    terrain = np.full(TOTAL_HEXES, TERRAIN_DEEP_OCEAN, dtype=np.uint8)
    shallow_seas = (
        (~is_land) & (
            (land_dist <= 4) |
            is_lake |
            ((geo_flags & GEO_STRAIT) != 0) |
            ((lats >= 51.0) & (lats <= 60.0) & (lons >= -3.0) & (lons <= 9.0)) |
            ((lats >= 54.0) & (lats <= 65.5) & (lons >= 10.0) & (lons <= 30.0)) |
            ((lats >= 24.0) & (lats <= 30.5) & (lons >= 48.0) & (lons <= 56.5)) |
            ((lats >= 31.0) & (lats <= 41.0) & (lons >= 117.0) & (lons <= 126.5)) |
            ((lats >= -8.0) & (lats <= 6.0) & (lons >= 100.0) & (lons <= 118.0))
        )
    )
    terrain[shallow_seas] = TERRAIN_COASTAL_SEA
    terrain[is_land] = TERRAIN_PLAINS

    jlat = lats + biome_jitter
    is_boreal = is_land & (
        ((jlat >= 52.0) & (jlat <= 66.5) & (lons >= -165.0) & (lons <= -52.0)) |
        ((jlat >= 58.0) & (jlat <= 69.0) & (lons >= 5.0) & (lons <= 32.0)) |
        ((jlat >= 54.0) & (jlat <= 67.5) & (lons >= 32.0) & (lons <= 170.0))
    )
    terrain[is_boreal] = TERRAIN_BOREAL

    is_forest = is_land & (
        ((jlat >= 31.0) & (jlat <= 52.0) & (lons >= -95.0) & (lons <= -60.0)) |
        ((jlat >= 40.0) & (jlat <= 58.0) & (lons >= -135.0) & (lons <= -116.0)) |
        ((jlat >= 43.0) & (jlat <= 58.0) & (lons >= -10.0) & (lons <= 38.0)) |
        ((jlat >= 22.0) & (jlat <= 45.0) & (lons >= 104.0) & (lons <= 146.0)) |
        ((jlat >= -47.0) & (jlat <= -36.0) & (lons >= -76.0) & (lons <= -70.0)) |
        ((jlat >= -47.0) & (jlat <= -26.0) & (lons >= 145.0) & (lons <= 179.0))
    )
    terrain[is_forest] = TERRAIN_FOREST

    is_jungle = is_land & (
        mask_jbasin |
        ((jlat >= -14.0) & (jlat <= 9.0) & (lons >= -79.0) & (lons <= -47.0)) |
        ((jlat >= 7.0) & (jlat <= 20.0) & (lons >= -92.0) & (lons <= -77.0)) |
        ((jlat >= -7.0) & (jlat <= 8.0) & (lons >= 8.0) & (lons <= 30.0)) |
        ((jlat >= 4.0) & (jlat <= 11.0) & (lons >= -14.0) & (lons <= 8.0)) |
        ((jlat >= -11.0) & (jlat <= 23.0) & (lons >= 92.0) & (lons <= 155.0)) |
        ((jlat >= -22.0) & (jlat <= -12.0) & (lons >= 47.0) & (lons <= 51.0)) |
        ((jlat >= 8.0) & (jlat <= 22.0) & (lons >= 73.0) & (lons <= 77.5))
    )
    terrain[is_jungle] = TERRAIN_JUNGLE

    is_arid = is_land & (
        mask_desert |
        ((jlat >= 15.5) & (jlat <= 32.0) & (lons >= -17.0) & (lons <= 38.0)) |
        ((jlat >= 13.0) & (jlat <= 32.0) & (lons >= 35.0) & (lons <= 60.0)) |
        ((jlat >= 37.0) & (jlat <= 46.5) & (lons >= 53.0) & (lons <= 75.0)) |
        ((jlat >= 37.5) & (jlat <= 45.0) & (lons >= 76.0) & (lons <= 108.0)) |
        ((jlat >= -31.0) & (jlat <= -19.0) & (lons >= 115.0) & (lons <= 141.0)) |
        ((jlat >= -29.0) & (jlat <= -18.0) & (lons >= 12.0) & (lons <= 24.0)) |
        ((jlat >= 24.0) & (jlat <= 36.5) & (lons >= -118.0) & (lons <= -104.0)) |
        ((jlat >= 24.0) & (jlat <= 30.0) & (lons >= 68.0) & (lons <= 74.5))
    )
    terrain[is_arid] = TERRAIN_DESERT

    is_tundra = is_land & (
        mask_tundra |
        (jlat >= 66.8) |
        ((jlat >= 60.0) & (lons >= -105.0) & (lons <= -55.0)) |
        ((jlat >= 63.5) & (lons >= 70.0) & (lons <= 179.0)) |
        ((jlat >= 59.0) & (lons >= -55.0) & (lons <= -15.0))
    )
    terrain[is_tundra] = TERRAIN_TUNDRA

    def organic_ellipse(lat0, lon0, rlat, rlon):
        d = np.hypot((lats - lat0) / rlat, (lons - lon0) / rlon)
        return d + biome_jitter * 0.08 < 1.0

    is_wetland = is_land & (
        mask_marsh |
        organic_ellipse(-18.0, -56.8, 2.6, 2.0) |
        organic_ellipse(8.2, 31.0, 2.0, 1.8) |
        organic_ellipse(52.0, 27.5, 1.3, 3.0) |
        organic_ellipse(59.8, 74.5, 3.4, 7.5) |
        organic_ellipse(30.0, -90.8, 1.2, 2.2) |
        organic_ellipse(22.4, 89.6, 1.2, 2.0) |
        organic_ellipse(-19.5, 22.8, 1.2, 1.4)
    )
    terrain[is_wetland] = TERRAIN_MARSH

    # REAL DEM Hills, Mountains & Alpine based on actual elevation + local slope/ruggedness!
    # Eliminates blobby polygon sausages and reveals genuine valleys, fjords, and passes!
    is_real_hills = is_land & (
        ((dem_max >= 520.0) & (dem_relief >= 250.0)) |
        ((dem_mean >= 850.0) & (dem_relief >= 150.0))
    )
    is_real_mtns = is_land & (
        ((dem_max >= 1350.0) & (dem_relief >= 520.0)) |
        ((dem_max >= 2150.0) & (dem_relief >= 300.0)) |
        ((dem_mean >= 3000.0) & (dem_relief >= 180.0))
    )
    is_real_alpine = is_land & (
        is_glacier |
        (dem_max >= 4250.0) |
        ((dem_mean >= 3900.0) & (dem_relief >= 500.0))
    )
    terrain[is_real_hills] = TERRAIN_HILLS
    terrain[is_real_mtns] = TERRAIN_MOUNTAINS
    terrain[is_real_alpine] = TERRAIN_ALPINE
    geo_flags[terrain == TERRAIN_ALPINE] |= GEO_IMPASSABLE

    # Fertile Nile Valley corridor through Sahara
    nile_strip = is_land & (lats >= 20.5) & (lats <= 31.6) & (lons >= 29.8) & (lons <= 33.2) & ((geo_flags & GEO_RIVER_MASK) != 0)
    terrain[nile_strip] = TERRAIN_FARMLAND

    # Calibrate 2025 Population using Natural Earth admin_0_countries + GeoNames cities
    country_feats = load_geojson("ne_50m_admin_0_countries.geojson")
    country_id_grid = np.zeros(TOTAL_HEXES, dtype=np.int16)
    country_target_pop = {}
    cid = 1
    for feat in country_feats:
        props = feat.get("properties") or {}
        iso = props.get("ISO_A3") or props.get("ADM0_A3") or f"C{cid}"
        if iso == "ATA":
            continue
        geom = feat.get("geometry")
        if not geom:
            continue
        cmask = rasterize_polygon_mask(lons, lats, geom) & is_land
        if not np.any(cmask):
            continue
        country_id_grid[cmask] = cid
        pop_est = float(props.get("POP_EST") or 0)
        country_target_pop[cid] = max(pop_est * 1.052, float(np.sum(city_pop_hex[cmask])))
        cid += 1

    unassigned_land = is_land & (country_id_grid == 0)
    for _ in range(4):
        u_idx = np.nonzero(unassigned_land)[0]
        if len(u_idx) == 0:
            break
        for idx in u_idx:
            for d in range(6):
                n = nbrs[idx, d]
                if n >= 0 and country_id_grid[n] > 0:
                    country_id_grid[idx] = country_id_grid[n]
                    break
        unassigned_land = is_land & (country_id_grid == 0)

    city_halo = city_pop_hex.copy()
    for _ in range(5):
        city_halo = smooth_hex_field(city_halo, nbrs, is_land, iterations=1, alpha=0.55)

    hab_table = np.array([
        0.0, 0.0, 1.6, 3.2, 1.1, 0.22, 0.45, 0.85, 0.22, 0.02, 0.06, 0.03, 0.45, 4.0
    ], dtype=np.float64)

    base_hab = hab_table[terrain]
    base_hab *= np.where((geo_flags & GEO_COASTAL) != 0, 1.45, 1.0)
    base_hab *= np.where((geo_flags & GEO_RIVER_MASK) != 0, 1.55, 1.0)
    lat_taper = np.clip(1.0 - (np.abs(lats) - 55.0) / 14.0, 0.18, 1.0)
    base_hab *= lat_taper

    pop_float = np.zeros(TOTAL_HEXES, dtype=np.float64)
    for c_idx, target_pop in country_target_pop.items():
        cmask = (country_id_grid == c_idx) & is_land
        hexes = np.nonzero(cmask)[0]
        if len(hexes) == 0 or target_pop <= 0:
            continue
        urban_raw = city_pop_hex[hexes]
        urban_sum = float(np.sum(urban_raw))
        w = base_hab[hexes] * 6000.0 + city_halo[hexes] * 0.45 + 80.0
        if urban_sum >= target_pop * 0.88:
            comb = urban_raw * 0.85 + w * (urban_sum / max(float(np.sum(w)), 1.0)) * 0.15
            pop_float[hexes] = comb * (target_pop / max(float(np.sum(comb)), 1.0))
        else:
            rem = target_pop - urban_sum
            pop_float[hexes] = urban_raw + rem * (w / max(float(np.sum(w)), 1.0))

    rem_land = is_land & (country_id_grid == 0)
    pop_float[rem_land] = np.maximum(city_pop_hex[rem_land], 600.0)

    base_pop = np.clip(np.round(pop_float), 0, 4_000_000_000).astype(np.uint32)
    base_pop[~is_land] = 0

    # Promote fertile agricultural regions to FARMLAND (scaled for 800x400 hex area)
    ag_candidate = (
        is_land &
        np.isin(terrain, [TERRAIN_PLAINS, TERRAIN_FOREST]) &
        (base_pop >= 75_000) &
        (np.abs(lats) <= 58.5)
    )
    terrain[ag_candidate] = TERRAIN_FARMLAND

    # Promote true megacities / dense metro hexes to URBAN
    urban_mask = is_land & ((base_pop >= 1_000_000) | (city_pop_hex >= 850_000)) & (terrain != TERRAIN_ALPINE)
    terrain[urban_mask] = TERRAIN_URBAN
    geo_flags[urban_mask] |= GEO_MAJOR_CITY

    port_mask = is_coastal_land & ((base_pop >= 200_000) | (city_pop_hex >= 140_000))
    geo_flags[port_mask] |= GEO_PORT

    district_id = np.zeros(TOTAL_HEXES, dtype=np.uint16)
    sea_zone_id = np.zeros(TOTAL_HEXES, dtype=np.uint16)
    air_region_id = np.zeros(TOTAL_HEXES, dtype=np.uint16)
    resource_type = np.zeros(TOTAL_HEXES, dtype=np.uint8)
    resource_richness = np.zeros(TOTAL_HEXES, dtype=np.uint8)

    print("[7/7] Writing data/world_hexes.bin.gz & canonical data/world_places.json.gz...")
    header = struct.pack("<IHHII", BINARY_MAGIC, MAP_W, MAP_H, 1, 0)
    raw_bin = b"".join([
        header,
        terrain.astype("<u1").tobytes(),
        elevation_u8.astype("<u1").tobytes(),
        geo_flags.astype("<u2").tobytes(),
        base_pop.astype("<u4").tobytes(),
        district_id.astype("<u2").tobytes(),
        sea_zone_id.astype("<u2").tobytes(),
        air_region_id.astype("<u2").tobytes(),
        resource_type.astype("<u1").tobytes(),
        resource_richness.astype("<u1").tobytes(),
    ])
    out_bin = DATA_DIR / "world_hexes.bin.gz"
    with gzip.open(out_bin, "wb", compresslevel=9) as f:
        f.write(raw_bin)

    # Canonical world city labels from Natural Earth populated_places (fixes Esenyurt -> Istanbul!)
    ne_places = load_geojson("ne_50m_populated_places_simple.geojson")
    cand_cities = []
    for feat in ne_places:
        props = feat.get("properties") or {}
        geom = feat.get("geometry") or {}
        if geom.get("type") != "Point":
            continue
        clon, clat = geom["coordinates"][:2]
        idx = lat_lon_to_idx(clat, clon)
        if idx < 0:
            continue
        if not is_land[idx]:
            snapped = -1
            for d in range(6):
                n = nbrs[idx, d]
                if n >= 0 and is_land[n]:
                    snapped = int(n)
                    break
            idx = snapped
        if idx < 0:
            continue
        name = props.get("nameascii") or props.get("name") or ""
        if not name:
            continue
        pop_max = int(props.get("pop_max") or props.get("pop_min") or 0)
        is_cap = int(props.get("adm0cap") or 0) == 1
        col = idx % MAP_W
        row = idx // MAP_W
        if name == "Geneva":
            col, row = 414, 112
        cand_cities.append({
            "name": name,
            "col": col,
            "row": row,
            "pop": pop_max,
            "cap": is_cap,
        })

    cand_cities.sort(key=lambda c: (1 if c["cap"] else 0, c["pop"]), reverse=True)
    selected_places = []
    occupied = []
    for c in cand_cities:
        min_d2 = 999999
        for oc in occupied:
            dx = min(abs(c["col"] - oc[0]), MAP_W - abs(c["col"] - oc[0]))
            dy = abs(c["row"] - oc[1])
            d2 = dx * dx + dy * dy
            if d2 < min_d2:
                min_d2 = d2
        if min_d2 >= 2:
            selected_places.append({
                "n": c["name"],
                "c": c["col"],
                "r": c["row"],
                "p": c["pop"],
                "k": 1 if c["cap"] else 0,
            })
            occupied.append((c["col"], c["row"]))
        if len(selected_places) >= 1250:
            break

    out_places = DATA_DIR / "world_places.json.gz"
    with gzip.open(out_places, "wb", compresslevel=9) as f:
        f.write(json.dumps(selected_places, separators=(",", ":")).encode("utf-8"))

    total_pop = int(np.sum(base_pop, dtype=np.uint64))
    elapsed = time.time() - t0
    print(f"[DONE in {elapsed:.1f}s]")
    print(f"   world_hexes.bin.gz : {out_bin.stat().st_size:,} bytes (raw {len(raw_bin):,} bytes)")
    print(f"   world_places.json.gz: {out_places.stat().st_size:,} bytes ({len(selected_places)} canonical cities)")
    print(f"   Global 2025 Pop    : {total_pop:,}")
    t_names = [
        "Deep Ocean", "Coastal Sea", "Plains", "Farmland", "Forest",
        "Boreal", "Jungle", "Hills", "Mountains", "Alpine",
        "Desert", "Tundra", "Marsh", "Urban"
    ]
    for tid, tname in enumerate(t_names):
        cnt = int(np.sum(terrain == tid))
        print(f"   Terrain {tid:2d} ({tname:12s}): {cnt:7,d}")


if __name__ == "__main__":
    main()
