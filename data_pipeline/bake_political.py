"""
New Dawn — Chunk 1 Step 2 Political Baker (Countries & Fixed Regional Districts)
Reads data/world_hexes.bin.gz (800x400), divides all 105,784 land hexes into:
  - ~165-175 real sovereign countries (changeable borders at runtime, ONLY on land)
  - ~950-1,100 fixed regional districts (named from Natural Earth admin-1 + GeoNames admin1)
Updates districtId inside data/world_hexes.bin.gz and writes data/world_meta.json.gz.
"""

import gzip
import json
import math
import struct
import time
from collections import Counter, defaultdict, deque
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = Path(__file__).resolve().parent / "raw"
DATA_DIR = ROOT / "data"
HEX_BIN_PATH = DATA_DIR / "world_hexes.bin.gz"
META_PATH = DATA_DIR / "world_meta.json.gz"

MAP_W = 800
MAP_H = 400
TOTAL_HEXES = MAP_W * MAP_H
BINARY_MAGIC = 0x4E444D31

SQRT3 = math.sqrt(3.0)
HEX_R = 1.0 / SQRT3
HEX_DY = 1.5 * HEX_R
LAT_NORTH = 75.0
LAT_SOUTH = -56.2

GEO_COASTAL = 1 << 6
GEO_PORT = 1 << 7

EVEN_DIRS = [(1, 0), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1)]
ODD_DIRS = [(1, 0), (1, 1), (0, 1), (-1, 0), (0, -1), (1, -1)]

# Natural Earth ADM0_A3 -> ISO2 fixups (FRA & NOR have -99 in NE 50m!)
ADM0_TO_ISO2_FIX = {
    "FRA": "FR", "NOR": "NO", "TWN": "TW", "XKX": "XK", "PSX": "PS",
    "SOL": "SO", "CYN": "CY", "SAH": "EH", "SDS": "SS", "KOS": "XK",
}

# Sovereign parent overrides for overseas dependencies -> clean playable world map
DEPENDENCY_PARENT = {
    "GRL": "DNK", "FRO": "DNK",
    "PRI": "USA", "GUM": "USA", "VIR": "USA", "ASM": "USA", "MNP": "USA",
    "FLK": "GBR", "SGS": "GBR", "BMU": "GBR", "CYM": "GBR", "VGB": "GBR",
    "TCA": "GBR", "SHN": "GBR", "MSR": "GBR", "AIA": "GBR", "GIB": "GBR",
    "IMN": "GBR", "JEY": "GBR", "GGY": "GBR",
    "NCL": "FRA", "PYF": "FRA", "SPM": "FRA", "WLF": "FRA", "ATF": "FRA",
    "BLM": "FRA", "MAF": "FRA",
    "ABW": "NLD", "CUW": "NLD", "SXM": "NLD",
    "HKG": "CHN", "MAC": "CHN",
    "COK": "NZL", "NIU": "NZL",
    "NFK": "AUS", "HMD": "AUS",
    "ALA": "FIN",
    "CYN": "CYP",
}

# Iconic gritty Command-Bunker signature colors for major powers (R, G, B)
SIGNATURE_COLORS = {
    "USA": (68, 102, 138),   # Steel Navy Blue
    "RUS": (68, 98, 72),     # Dark Soviet Olive
    "CHN": (146, 72, 62),    # Muted Crimson Ochre
    "IND": (158, 112, 64),   # Weathered Saffron
    "GBR": (132, 74, 84),    # Muted Imperial Burgundy
    "FRA": (76, 106, 146),   # Horizon Blue
    "DEU": (94, 104, 108),   # Field Slate Grey
    "ITA": (84, 122, 86),    # Alpine Olive Green
    "ESP": (152, 126, 68),   # Ochre Gold
    "POL": (142, 86, 92),    # Dusty Rose-Red
    "UKR": (148, 132, 70),   # Steppe Wheat Gold
    "TUR": (146, 82, 74),    # Anatolian Terracotta
    "IRN": (96, 118, 92),    # Persian Sage
    "SAU": (72, 112, 84),    # Desert Emerald
    "EGY": (146, 124, 82),   # Nile Sandstone
    "BRA": (74, 118, 78),    # Deep Forest Green
    "CAN": (138, 84, 78),    # Muted Maple Red
    "MEX": (84, 114, 82),    # Sierra Green
    "ARG": (92, 126, 148),   # Patagonian Steel
    "JPN": (148, 88, 96),    # Weathered Sakura Crimson
    "KOR": (86, 114, 138),   # Tactical Slate Blue
    "PRK": (122, 68, 68),    # Dark Iron Red
    "AUS": (142, 114, 74),   # Outback Ochre
    "IDN": (136, 94, 72),    # Archipelago Bronze
    "PAK": (76, 110, 82),    # Indus Olive
    "ZAF": (126, 112, 76),   # Highveld Khaki
    "NGA": (74, 114, 88),    # Niger Green
    "ETH": (126, 104, 72),   # Highland Umber
    "SWE": (84, 112, 136),   # Nordic Blue
    "NOR": (118, 82, 88),    # Fjord Burgundy
    "FIN": (106, 124, 134),  # Boreal Frost
    "ISR": (88, 122, 152),   # Levant Steel Blue
    "TWN": (104, 132, 116),  # Jade Slate
    "VNM": (136, 92, 76),    # Red River Rust
    "THA": (114, 96, 126),   # Muted Royal Slate
    "KAZ": (96, 126, 126),   # Steppe Teal
    "DZA": (86, 116, 94),    # Maghreb Sage
    "COL": (144, 122, 72),   # Andean Ochre
    "PER": (134, 88, 82),    # Cordillera Rust
    "CHL": (124, 84, 90),    # Southern Crimson
    "COD": (108, 116, 78),   # Congo Olive
}

# 18 balanced, muted Command-Bunker palette entries for graph-coloring all remaining nations
GRITTY_PALETTE = [
    (82, 108, 126),  (124, 94, 76),   (86, 114, 88),   (134, 116, 74),
    (116, 86, 98),   (84, 118, 112),  (132, 88, 78),   (102, 112, 80),
    (96, 98, 126),   (138, 106, 78),  (78, 110, 98),   (126, 92, 92),
    (112, 116, 88),  (90, 104, 120),  (132, 102, 88),  (88, 116, 102),
    (118, 104, 84),  (104, 94, 116),
]


def miller_y(lat_deg):
    phi = np.deg2rad(lat_deg)
    return 1.25 * np.log(np.tan(np.pi * 0.25 + 0.4 * phi))


def inv_miller_y(y):
    return np.rad2deg(2.5 * np.arctan(np.exp(0.8 * y)) - 0.625 * np.pi)


Y_NORTH = float(miller_y(LAT_NORTH))
Y_SOUTH = float(miller_y(LAT_SOUTH))
Y_SPAN = Y_NORTH - Y_SOUTH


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


def lat_lon_to_idx(lat: float, lon: float) -> int:
    if lat > LAT_NORTH or lat < LAT_SOUTH:
        return -1
    norm_lon = ((lon + 180.0) % 360.0) / 360.0
    my = float(miller_y(max(LAT_SOUTH, min(LAT_NORTH, lat))))
    y_frac = (Y_NORTH - my) / Y_SPAN
    wx = norm_lon * MAP_W
    wy = y_frac * MAP_H * HEX_DY
    px = wx - 0.5
    py = wy - HEX_R
    qf = px - py / SQRT3
    rf = (2.0 / SQRT3) * py
    sf = -qf - rf
    q, r, s = round(qf), round(rf), round(sf)
    qd, rd, sd = abs(q - qf), abs(r - rf), abs(s - sf)
    if qd > rd and qd > sd:
        q = -r - s
    elif rd > sd:
        r = -q - s
    row = int(r)
    if row < 0 or row >= MAP_H:
        return -1
    col = (int(q) + ((row - (row & 1)) >> 1)) % MAP_W
    return row * MAP_W + col


def points_in_ring(px: np.ndarray, py: np.ndarray, ring: list) -> np.ndarray:
    arr = np.asarray(ring, dtype=np.float64)
    x1, y1 = arr[:-1, 0], arr[:-1, 1]
    x2, y2 = arr[1:, 0], arr[1:, 1]
    inside = np.zeros(len(px), dtype=bool)
    for i in range(len(x1)):
        yi, yj = y1[i], y2[i]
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
    polys = [geom["coordinates"]] if gtype == "Polygon" else (geom["coordinates"] if gtype == "MultiPolygon" else [])
    for poly in polys:
        if not poly or len(poly[0]) < 4:
            continue
        outer = poly[0]
        xs = [p[0] for p in outer]
        ys = [p[1] for p in outer]
        minx, maxx, miny, maxy = min(xs), max(xs), min(ys), max(ys)
        if maxy < LAT_SOUTH - 0.5 or miny > LAT_NORTH + 0.5:
            continue
        cand = np.nonzero((lons >= minx) & (lons <= maxx) & (lats >= miny) & (lats <= maxy))[0]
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
            hmask = (lons[hits] >= min(hxs)) & (lons[hits] <= max(hxs)) & (lats[hits] >= min(hys)) & (lats[hits] <= max(hys))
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


def load_admin1_names() -> dict:
    """Load GeoNames admin1CodesASCII.txt -> { 'US.CA': 'California', ... }."""
    names = {}
    p = RAW_DIR / "admin1CodesASCII.txt"
    if not p.exists():
        return names
    with open(p, "r", encoding="utf-8") as f:
        for line in f:
            parts = line.rstrip("\n").split("\t")
            if len(parts) >= 3:
                # Prefer ASCII/clean English name (col 2)
                names[parts[0].strip()] = parts[2].strip() or parts[1].strip()
    return names


def wrapped_mean_col(cols: np.ndarray) -> float:
    """Circular mean column on [0, MAP_W) so Russia/USA/Fiji across 180 deg compute accurately."""
    angles = (cols / MAP_W) * (2.0 * math.pi)
    s = float(np.mean(np.sin(angles)))
    c = float(np.mean(np.cos(angles)))
    ang = math.atan2(s, c)
    if ang < 0:
        ang += 2.0 * math.pi
    return (ang / (2.0 * math.pi)) * MAP_W


def largest_component_label_box(hexes: np.ndarray, nbrs: np.ndarray, text_aspect: float):
    """
    Compute HOI4-style HOI4-fitted angled label placement strictly inside a country's
    largest contiguous landmass:
      1. Extract largest contiguous component.
      2. Compute PCA principal axis angle + candidate angles (horizontal, PCA, +/-12 deg).
      3. Find the largest rotated rectangle inscribed inside the component's land hexes
         that maximizes readable font height = min(W / text_aspect, H).
    Returns (wx, wy, angle_rad, box_w_hexes, box_h_hexes).
    """
    hex_set = set(int(h) for h in hexes)
    visited = set()
    best_comp = []
    for h in hex_set:
        if h in visited:
            continue
        comp = [h]
        visited.add(h)
        q = deque([h])
        while q:
            cur = q.popleft()
            for d in range(6):
                nb = int(nbrs[cur, d])
                if nb in hex_set and nb not in visited:
                    visited.add(nb)
                    comp.append(nb)
                    q.append(nb)
        if len(comp) > len(best_comp):
            best_comp = comp

    comp_set = set(best_comp)
    arr = np.array(best_comp, dtype=np.int32)
    rows = arr // MAP_W
    cols = arr - rows * MAP_W

    # Unwrapped world coordinates relative to circular mean column
    mc = wrapped_mean_col(cols)
    xs = cols.astype(np.float64) + (rows & 1) * 0.5 + 0.5
    dx = xs - (mc + 0.5)
    dx = np.where(dx > MAP_W * 0.5, dx - MAP_W, np.where(dx < -MAP_W * 0.5, dx + MAP_W, dx))
    ys = rows.astype(np.float64) * HEX_DY + HEX_R
    my = float(np.mean(ys))
    dy = ys - my

    # Distance-from-border (pole of inaccessibility) gives strong interior candidate centers
    dist = {}
    q = deque()
    for h in best_comp:
        for d in range(6):
            if int(nbrs[h, d]) not in comp_set:
                dist[h] = 0
                q.append(h)
                break
    while q:
        cur = q.popleft()
        nd = dist[cur] + 1
        for d in range(6):
            nb = int(nbrs[cur, d])
            if nb in comp_set and nb not in dist:
                dist[nb] = nd
                q.append(nb)

    max_d = max(dist.values()) if dist else 0
    # Candidate anchor centers: centroid + deepest interior pole(s)
    anchors = [(0.0, 0.0)]
    if dist:
        deep = [h for h, dv in dist.items() if dv >= max(0, max_d - 1)]
        d_arr = np.array(deep, dtype=np.int32)
        dr = d_arr // MAP_W
        dc = d_arr - dr * MAP_W
        dxs = dc.astype(np.float64) + (dr & 1) * 0.5 + 0.5 - (mc + 0.5)
        dxs = np.where(dxs > MAP_W * 0.5, dxs - MAP_W, np.where(dxs < -MAP_W * 0.5, dxs + MAP_W, dxs))
        dys = dr.astype(np.float64) * HEX_DY + HEX_R - my
        anchors.append((float(np.mean(dxs)), float(np.mean(dys))))
        # Pick the single deepest hex as well
        deepest_h = max(dist.keys(), key=lambda h: dist[h])
        hr0 = deepest_h // MAP_W
        hc0 = deepest_h - hr0 * MAP_W
        hx0 = hc0 + (hr0 & 1) * 0.5 + 0.5 - (mc + 0.5)
        if hx0 > MAP_W * 0.5: hx0 -= MAP_W
        elif hx0 < -MAP_W * 0.5: hx0 += MAP_W
        hy0 = hr0 * HEX_DY + HEX_R - my
        anchors.append((hx0, hy0))

    # PCA principal axis of landmass
    pca_angle = 0.0
    elongation = 1.0
    if len(best_comp) >= 4:
        cov_xx = float(np.mean(dx * dx))
        cov_yy = float(np.mean(dy * dy))
        cov_xy = float(np.mean(dx * dy))
        tr = cov_xx + cov_yy
        det_term = math.sqrt(max(0.0, (cov_xx - cov_yy) ** 2 + 4.0 * cov_xy * cov_xy))
        lam1 = 0.5 * (tr + det_term)
        lam2 = max(1e-6, 0.5 * (tr - det_term))
        elongation = math.sqrt(lam1 / lam2)
        pca_angle = 0.5 * math.atan2(2.0 * cov_xy, cov_xx - cov_yy)
        # Keep text readable left-to-right within [-72 deg, +72 deg]
        while pca_angle > math.pi * 0.5:
            pca_angle -= math.pi
        while pca_angle < -math.pi * 0.5:
            pca_angle += math.pi
        max_rad = math.radians(72.0)
        pca_angle = max(-max_rad, min(max_rad, pca_angle))

    # Build fast occupancy lookup in local grid around component
    def is_inside(lx_rel: float, ly_rel: float) -> bool:
        wx_abs = (mc + 0.5 + lx_rel) % MAP_W
        wy_abs = my + ly_rel
        px = wx_abs - 0.5
        py = wy_abs - HEX_R
        qf = px - py / SQRT3
        rf = (2.0 / SQRT3) * py
        sf = -qf - rf
        q0, r0, s0 = round(qf), round(rf), round(sf)
        qd, rd, sd = abs(q0 - qf), abs(r0 - rf), abs(s0 - sf)
        if qd > rd and qd > sd:
            q0 = -r0 - s0
        elif rd > sd:
            r0 = -q0 - s0
        row_i = int(r0)
        if row_i < 0 or row_i >= MAP_H:
            return False
        col_i = (int(q0) + ((row_i - (row_i & 1)) >> 1)) % MAP_W
        return (row_i * MAP_W + col_i) in comp_set

    # Candidate angles: prefer crisp horizontal when nearly compact, plus PCA & gentle tilts
    cand_angles = [0.0]
    if abs(pca_angle) > math.radians(8.0):
        cand_angles.append(pca_angle)
        for delta in (-0.22, 0.22):
            a = max(-math.radians(72.0), min(math.radians(72.0), pca_angle + delta))
            cand_angles.append(a)
    else:
        cand_angles.extend([-0.26, 0.26])

    span_est = math.sqrt(len(best_comp))
    best_score = -1.0
    best_res = (0.0, 0.0, 0.0, max(1.6, span_est * 0.7), max(0.6, span_est * 0.22))

    # For each (anchor, angle), binary-search maximum font height h where the full text box
    # (width = h * text_aspect, height = h) stays inside the country's borders!
    sample_us = (-0.48, -0.24, 0.0, 0.24, 0.48)
    sample_vs = (-0.42, 0.0, 0.42)

    for ax, ay in anchors:
        if not is_inside(ax, ay):
            continue
        for ang in cand_angles:
            ca, sa = math.cos(ang), math.sin(ang)
            # First walk along +u and -u from anchor to recenter horizontally along the chord
            step = max(0.35, span_est * 0.04)
            u_pos = 0.0
            while u_pos < span_est * 2.2 and is_inside(ax + (u_pos + step) * ca, ay + (u_pos + step) * sa):
                u_pos += step
            u_neg = 0.0
            while u_neg < span_est * 2.2 and is_inside(ax - (u_neg + step) * ca, ay - (u_neg + step) * sa):
                u_neg += step
            u_shift = 0.5 * (u_pos - u_neg)
            cx = ax + u_shift * ca
            cy = ay + u_shift * sa
            if not is_inside(cx, cy):
                cx, cy = ax, ay

            # Binary-search max inscribed font height h
            lo = 0.35
            hi = max(1.0, min(span_est * 1.4, (u_pos + u_neg) / max(1.5, text_aspect)))
            for _ in range(9):
                mid = 0.5 * (lo + hi)
                bw = mid * text_aspect
                bh = mid * 1.05
                ok = True
                for su in sample_us:
                    for sv in sample_vs:
                        u = su * bw
                        v = sv * bh
                        if not is_inside(cx + u * ca - v * sa, cy + u * sa + v * ca):
                            ok = False
                            break
                    if not ok:
                        break
                if ok:
                    lo = mid
                else:
                    hi = mid

            # Mild preference for horizontal unless angling gives meaningfully larger fit (HOI4 feel!)
            horiz_bonus = 1.12 if abs(ang) < 0.05 else (1.04 if abs(ang) < 0.35 else 1.0)
            score = lo * horiz_bonus
            if score > best_score:
                best_score = score
                # Apply modest 0.90 inner padding so stroke outlines never touch national borders
                fit_h = lo * 0.90
                best_res = (cx, cy, ang, fit_h * text_aspect, fit_h)

    cx, cy, ang, bw, bh = best_res
    wx_final = (mc + 0.5 + cx) % MAP_W
    wy_final = my + cy
    return round(wx_final, 2), round(wy_final, 2), round(ang, 4), round(bw, 2), round(bh, 2)


def target_district_count(n_hexes: int, pop: int) -> int:
    """Balanced HOI4-scale target number of fixed districts for a nation."""
    if n_hexes <= 18:
        return 1
    if n_hexes <= 55:
        return 2
    if n_hexes <= 110:
        return 3 if pop < 15_000_000 else 4
    if n_hexes <= 240:
        return max(4, min(7, round(n_hexes / 38)))
    if n_hexes <= 650:
        return max(6, min(14, round(n_hexes / 52)))
    if n_hexes <= 2200:
        return max(11, min(26, round(n_hexes / 88)))
    if n_hexes <= 7500:
        return max(22, min(42, round(n_hexes / 185)))
    return min(52, max(36, round(n_hexes / 260)))


def split_giant_district(hexes: np.ndarray, base_name: str, lats: np.ndarray, max_hexes: int = 620):
    """Split overly giant districts (e.g. Sakha, Nunavut, Alaska, WA) into clean balanced pieces."""
    # Scale max_hexes at high latitudes so Arctic Miller stretch doesn't over-fragment Alaska/Siberia/Greenland
    mean_lat = abs(float(np.mean(lats[hexes])))
    lat_scale = 1.0 / max(0.38, math.cos(math.radians(mean_lat)))
    eff_max = int(max_hexes * lat_scale)
    if len(hexes) <= eff_max:
        return [(base_name, hexes)]

    k = min(4, max(2, int(math.ceil(len(hexes) / eff_max))))
    rows = (hexes // MAP_W).astype(np.float64)
    cols = (hexes - rows * MAP_W).astype(np.float64)
    mc = wrapped_mean_col(cols)
    dx = cols - mc
    dx = np.where(dx > MAP_W * 0.5, dx - MAP_W, np.where(dx < -MAP_W * 0.5, dx + MAP_W, dx))
    dy = (rows - np.mean(rows)) * HEX_DY

    wide = np.ptp(dx) >= np.ptp(dy)
    coord = dx if wide else dy
    quantiles = np.quantile(coord, np.linspace(0.0, 1.0, k + 1))
    if k == 2:
        prefixes = ("West", "East") if wide else ("North", "South")
    elif k == 3:
        prefixes = ("West", "Central", "East") if wide else ("North", "Central", "South")
    else:
        prefixes = ("Far West", "West", "East", "Far East") if wide else ("Far North", "North", "South", "Far South")

    out = []
    for i in range(k):
        lo, hi = quantiles[i], quantiles[i + 1]
        if i == 0:
            sub = hexes[coord <= hi]
        elif i == k - 1:
            sub = hexes[coord > lo]
        else:
            sub = hexes[(coord > lo) & (coord <= hi)]
        if len(sub) > 0:
            out.append((f"{prefixes[i]} {base_name}", sub))
    return out or [(base_name, hexes)]


def main():
    t0 = time.time()
    print("[1/6] Loading baked 800x400 world_hexes.bin.gz...")
    raw = gzip.decompress(HEX_BIN_PATH.read_bytes())
    magic, w, h, ver, flags = struct.unpack_from("<IHHII", raw, 0)
    assert magic == BINARY_MAGIC and w == MAP_W and h == MAP_H
    n = TOTAL_HEXES
    off = 16
    terrain = np.frombuffer(raw, dtype="<u1", count=n, offset=off).copy(); off += n
    elevation = np.frombuffer(raw, dtype="<u1", count=n, offset=off).copy(); off += n
    geo_flags = np.frombuffer(raw, dtype="<u2", count=n, offset=off).copy(); off += n * 2
    base_pop = np.frombuffer(raw, dtype="<u4", count=n, offset=off).copy(); off += n * 4
    # Skip old districtId/seaZoneId/airRegionId/res
    off += n * 2  # districtId
    sea_zone_id = np.frombuffer(raw, dtype="<u2", count=n, offset=off).copy(); off += n * 2
    air_region_id = np.frombuffer(raw, dtype="<u2", count=n, offset=off).copy(); off += n * 2
    resource_type = np.frombuffer(raw, dtype="<u1", count=n, offset=off).copy(); off += n
    resource_richness = np.frombuffer(raw, dtype="<u1", count=n, offset=off).copy(); off += n

    is_land = terrain >= 2
    lons, lats = build_hex_coords()
    nbrs = build_neighbors()

    print("[2/6] Rasterizing Natural Earth 50m Sovereign Countries onto Land Hexes...")
    a0_feats = json.loads((RAW_DIR / "ne_50m_admin_0_countries.geojson").read_text(encoding="utf-8"))["features"]

    # Map every admin_0 feature to a canonical playable country ISO3
    country_meta_by_iso = {}
    iso_hex_masks = defaultdict(lambda: np.zeros(TOTAL_HEXES, dtype=bool))
    dep_subregion_masks = defaultdict(list)  # parent_iso -> [(dep_name, mask)]

    # Sort larger -> smaller so enclaves (Lesotho, Swaziland, Gambia, Brunei) paint cleanly on top
    a0_sorted = sorted(
        a0_feats,
        key=lambda f: float((f.get("properties") or {}).get("POP_EST") or 0),
        reverse=True,
    )
    country_iso_grid = np.full(TOTAL_HEXES, "", dtype="U4")

    for feat in a0_sorted:
        props = feat.get("properties") or {}
        adm0 = (props.get("ADM0_A3") or "").strip()
        if not adm0 or adm0 == "ATA":
            continue
        geom = feat.get("geometry")
        if not geom:
            continue
        cmask = rasterize_polygon_mask(lons, lats, geom) & is_land
        if not np.any(cmask):
            continue

        parent = DEPENDENCY_PARENT.get(adm0, adm0)
        country_iso_grid[cmask] = parent
        if parent != adm0:
            dep_subregion_masks[parent].append((props.get("NAME") or adm0, cmask))

        if parent not in country_meta_by_iso or parent == adm0:
            iso2 = (props.get("ISO_A2") or "").strip()
            if iso2 in ("", "-99") or len(iso2) != 2:
                iso2 = ADM0_TO_ISO2_FIX.get(parent, parent[:2])
            name = (props.get("NAME_EN") or props.get("NAME") or props.get("ADMIN") or parent).strip()
            if parent == "USA":
                name = "United States"
            elif parent == "CHN":
                name = "China"
            elif parent == "GBR":
                name = "United Kingdom"
            elif parent == "COD":
                name = "DR Congo"
            elif parent == "CZE":
                name = "Czechia"
            elif parent == "BIH":
                name = "Bosnia & Herz."
            elif parent == "MKD":
                name = "N. Macedonia"
            elif parent == "DOM":
                name = "Dominican Rep."
            elif parent == "CAF":
                name = "Central African Rep."
            elif parent == "ARE":
                name = "UAE"
            region = (props.get("SUBREGION") or props.get("CONTINENT") or "World").strip()
            gdp = float(props.get("GDP_MD") or 0)
            if parent not in country_meta_by_iso:
                country_meta_by_iso[parent] = {
                    "iso": parent, "iso2": iso2, "name": name, "region": region, "gdp": gdp,
                }
            elif parent == adm0:
                country_meta_by_iso[parent].update({
                    "iso2": iso2, "name": name, "region": region, "gdp": max(gdp, country_meta_by_iso[parent]["gdp"]),
                })

    # Assign any coastal land hexes missed by admin_0 coastline via multi-pass BFS over land
    unassigned = is_land & (country_iso_grid == "")
    for _ in range(8):
        u_idx = np.nonzero(unassigned)[0]
        if len(u_idx) == 0:
            break
        changed = False
        for idx in u_idx:
            for d in range(6):
                nb = int(nbrs[idx, d])
                if nb >= 0 and country_iso_grid[nb] != "":
                    country_iso_grid[idx] = country_iso_grid[nb]
                    changed = True
                    break
        if not changed:
            break
        unassigned = is_land & (country_iso_grid == "")

    # Any tiny remote oceanic island hex still unassigned -> attach to nearest assigned land hex
    rem_u = np.nonzero(is_land & (country_iso_grid == ""))[0]
    if len(rem_u) > 0:
        assigned_idx = np.nonzero(is_land & (country_iso_grid != ""))[0]
        alons, alats = lons[assigned_idx], lats[assigned_idx]
        for idx in rem_u:
            d2 = (alons - lons[idx]) ** 2 + (alats - lats[idx]) ** 2
            best = assigned_idx[int(np.argmin(d2))]
            country_iso_grid[idx] = country_iso_grid[best]

    # Fold microstates with < 2 hexes (unless iconic strategic states) into neighboring country
    KEEP_TINY = {"SGP", "LUX", "BHR", "MLT", "BRN", "CYP", "LBN", "KWT", "QAT", "JAM", "TTO", "PSX", "MNE", "DJI", "GMB"}
    counts = Counter(country_iso_grid[is_land])
    for iso, cnt in list(counts.items()):
        if cnt < 2 and iso not in KEEP_TINY:
            m_idx = np.nonzero(country_iso_grid == iso)[0]
            # Find adjacent country
            target = ""
            for idx in m_idx:
                for d in range(6):
                    nb = int(nbrs[idx, d])
                    if nb >= 0 and is_land[nb] and country_iso_grid[nb] != iso and country_iso_grid[nb] != "":
                        target = country_iso_grid[nb]
                        break
            if not target:
                # Nearest other land hex
                other = np.nonzero(is_land & (country_iso_grid != iso))[0]
                d2 = (lons[other] - lons[m_idx[0]]) ** 2 + (lats[other] - lats[m_idx[0]]) ** 2
                target = country_iso_grid[other[int(np.argmin(d2))]]
            country_iso_grid[m_idx] = target

    # Re-index active sovereign countries sorted by population descending (ID 1..N)
    active_isos = sorted(
        set(country_iso_grid[is_land]),
        key=lambda iso: int(np.sum(base_pop[country_iso_grid == iso], dtype=np.uint64)),
        reverse=True,
    )
    iso_to_cid = {iso: i + 1 for i, iso in enumerate(active_isos)}
    owner_id = np.zeros(TOTAL_HEXES, dtype=np.uint16)
    for iso, cid in iso_to_cid.items():
        owner_id[country_iso_grid == iso] = cid

    print(f"   -> Playable Sovereign Countries: {len(active_isos)} (100% of {int(np.sum(is_land)):,} land hexes assigned)")

    print("[3/6] Building Country Graph Coloring (Muted Gritty Command-Bunker Palette)...")
    adj_countries = defaultdict(set)
    land_idx = np.nonzero(is_land)[0]
    for idx in land_idx:
        c1 = int(owner_id[idx])
        for d in range(3):  # E, SE, SW covers all undirected pairs
            nb = int(nbrs[idx, d])
            if nb >= 0 and is_land[nb]:
                c2 = int(owner_id[nb])
                if c2 != c1 and c2 > 0:
                    adj_countries[c1].add(c2)
                    adj_countries[c2].add(c1)

    country_colors = {}
    for iso, cid in iso_to_cid.items():
        if iso in SIGNATURE_COLORS:
            country_colors[cid] = SIGNATURE_COLORS[iso]

    def color_dist(c1, c2):
        return (c1[0] - c2[0]) ** 2 + (c1[1] - c2[1]) ** 2 + (c1[2] - c2[2]) ** 2

    # Greedy max-contrast graph coloring for all non-signature countries
    for cid in range(1, len(active_isos) + 1):
        if cid in country_colors:
            continue
        nbr_cols = [country_colors[nb] for nb in adj_countries[cid] if nb in country_colors]
        best_col = GRITTY_PALETTE[cid % len(GRITTY_PALETTE)]
        best_min_d = -1
        for cand in GRITTY_PALETTE:
            md = min((color_dist(cand, nc) for nc in nbr_cols), default=999999)
            if md > best_min_d:
                best_min_d = md
                best_col = cand
        country_colors[cid] = best_col

    print("[4/6] Partitioning Each Country into Named Fixed Regional Districts...")
    # A) Rasterize Natural Earth 50m admin-1 states/provinces for the 9 large federal countries
    a1_feats = json.loads((RAW_DIR / "ne_50m_admin_1_states_provinces.geojson").read_text(encoding="utf-8"))["features"]
    ne_a1_by_iso = defaultdict(list)
    for feat in a1_feats:
        p = feat.get("properties") or {}
        adm0 = (p.get("adm0_a3") or "").strip()
        if adm0:
            ne_a1_by_iso[adm0].append(feat)

    # B) Parse GeoNames cities + admin1CodesASCII.txt for every country on Earth
    admin1_names = load_admin1_names()
    cities_by_iso2 = defaultdict(list)  # iso2 -> [(idx, admin1_key, admin1_name, pop)]
    gn_path = RAW_DIR / "cities15000.txt"
    if gn_path.exists():
        with open(gn_path, "r", encoding="utf-8") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) < 15:
                    continue
                iso2 = parts[8].strip()
                a1c = parts[10].strip()
                try:
                    clat = float(parts[4])
                    clon = float(parts[5])
                    cpop = int(parts[14]) if parts[14] else 0
                except ValueError:
                    continue
                idx = lat_lon_to_idx(clat, clon)
                if idx < 0:
                    continue
                if not is_land[idx]:
                    for d in range(6):
                        nb = int(nbrs[idx, d])
                        if nb >= 0 and is_land[nb]:
                            idx = nb
                            break
                if idx >= 0 and is_land[idx]:
                    key = f"{iso2}.{a1c}" if a1c else f"{iso2}.00"
                    aname = admin1_names.get(key) or parts[1]
                    cities_by_iso2[iso2].append((idx, key, aname, cpop))

    # Also load canonical Natural Earth capitals for country capital lookup
    ne_places = json.loads((RAW_DIR / "ne_50m_populated_places_simple.geojson").read_text(encoding="utf-8"))["features"]
    cap_by_adm0 = {}
    for feat in ne_places:
        p = feat.get("properties") or {}
        if int(p.get("adm0cap") or 0) == 1:
            adm0 = (p.get("adm0_a3") or "").strip()
            g = feat.get("geometry") or {}
            if g.get("type") == "Point" and adm0:
                clon, clat = g["coordinates"][:2]
                cidx = lat_lon_to_idx(clat, clon)
                if cidx >= 0:
                    cap_by_adm0[adm0] = (p.get("nameascii") or p.get("name") or "Capital", cidx)

    district_id_grid = np.zeros(TOTAL_HEXES, dtype=np.uint16)
    districts_list = []
    next_did = 1

    for iso in active_isos:
        cid = iso_to_cid[iso]
        c_hexes = np.nonzero(owner_id == cid)[0]
        c_pop = int(np.sum(base_pop[c_hexes], dtype=np.uint64))
        c_name = country_meta_by_iso[iso]["name"]
        iso2 = country_meta_by_iso[iso]["iso2"]
        target_d = target_district_count(len(c_hexes), c_pop)

        if target_d <= 1 or len(c_hexes) <= 18:
            # Single-district sovereign nation
            district_id_grid[c_hexes] = next_did
            districts_list.append((next_did, c_name, cid, c_hexes))
            next_did += 1
            continue

        # Local district labeling inside this country (0 = unassigned, 1..K = raw admin-1 regions)
        local_label = {}   # hex_idx -> raw_id
        raw_names = {}     # raw_id -> name
        raw_next = 1

        # 1) Apply explicit overseas dependency names (e.g. Greenland, Puerto Rico, New Caledonia)
        c_hex_set = set(int(x) for x in c_hexes)
        for dep_name, dmask in dep_subregion_masks.get(iso, []):
            d_hexes = np.nonzero(dmask & (owner_id == cid))[0]
            if len(d_hexes) >= 2:
                for h_i in d_hexes:
                    local_label[int(h_i)] = raw_next
                raw_names[raw_next] = dep_name
                raw_next += 1

        # 2) Use Natural Earth 50m admin-1 polygons if available for this country
        if iso in ne_a1_by_iso:
            for feat in ne_a1_by_iso[iso]:
                p = feat.get("properties") or {}
                geom = feat.get("geometry")
                if not geom:
                    continue
                rmask = rasterize_polygon_mask(lons, lats, geom) & (owner_id == cid)
                rhexes = np.nonzero(rmask)[0]
                if len(rhexes) == 0:
                    continue
                rname = (p.get("name_en") or p.get("name") or f"{c_name} Region {raw_next}").strip()
                assigned_any = False
                for h_i in rhexes:
                    hi = int(h_i)
                    if hi not in local_label:
                        local_label[hi] = raw_next
                        assigned_any = True
                if assigned_any:
                    raw_names[raw_next] = rname
                    raw_next += 1
        else:
            # 3) Multi-source BFS seeded from GeoNames cities grouped by real admin-1 region!
            a1_to_raw = {}
            seeds = []
            for c_idx, a1_key, a1_name, cpop in cities_by_iso2.get(iso2, []):
                if c_idx in c_hex_set and c_idx not in local_label:
                    if a1_key not in a1_to_raw:
                        a1_to_raw[a1_key] = raw_next
                        raw_names[raw_next] = a1_name
                        raw_next += 1
                    rid = a1_to_raw[a1_key]
                    local_label[c_idx] = rid
                    seeds.append(c_idx)

            # Flood fill outward strictly inside country's land hexes
            q = deque(seeds)
            while q:
                cur = q.popleft()
                rid = local_label[cur]
                for d in range(6):
                    nb = int(nbrs[cur, d])
                    if nb in c_hex_set and nb not in local_label:
                        local_label[nb] = rid
                        q.append(nb)

        # Fill any remaining coastal/island hexes inside country C via BFS then nearest labeled hex
        q = deque(local_label.keys())
        while q:
            cur = q.popleft()
            rid = local_label[cur]
            for d in range(6):
                nb = int(nbrs[cur, d])
                if nb in c_hex_set and nb not in local_label:
                    local_label[nb] = rid
                    q.append(nb)

        unlabeled = [h_i for h_i in c_hex_set if h_i not in local_label]
        if unlabeled:
            if local_label:
                l_arr = np.array(list(local_label.keys()), dtype=np.int32)
                llons, llats = lons[l_arr], lats[l_arr]
                for h_i in unlabeled:
                    d2 = (llons - lons[h_i]) ** 2 + (llats - lats[h_i]) ** 2
                    local_label[h_i] = local_label[int(l_arr[int(np.argmin(d2))])]
            else:
                for h_i in unlabeled:
                    local_label[h_i] = raw_next
                raw_names[raw_next] = c_name
                raw_next += 1

        # Group hexes by raw region ID
        groups = defaultdict(list)
        for h_i, rid in local_label.items():
            groups[rid].append(h_i)

        # Merge tiny regions / over-fragmented countries down to target_d using longest-shared-border adjacency
        # NEVER merge disconnected exclaves or major islands (>= 5 hexes, e.g. Kaliningrad, Sicily, Sardinia, Corsica, Hawaii)
        min_hexes = max(12, int(len(c_hexes) / (target_d * 2.4)))
        protected_exclaves = set()
        for rid, hlist in groups.items():
            if len(hlist) < 5:
                continue
            has_same_country_nbr = False
            for h_i in hlist:
                for d in range(6):
                    nb = int(nbrs[h_i, d])
                    if nb in local_label and local_label[nb] != rid:
                        has_same_country_nbr = True
                        break
                if has_same_country_nbr:
                    break
            if not has_same_country_nbr:
                protected_exclaves.add(rid)

        while len(groups) > 1:
            mergeable = [r for r in groups.keys() if r not in protected_exclaves]
            if len(mergeable) <= 1:
                break
            rids_sorted = sorted(mergeable, key=lambda r: len(groups[r]))
            smallest = rids_sorted[0]
            if len(mergeable) <= target_d and len(groups[smallest]) >= min_hexes:
                break

            edge_votes = Counter()
            for h_i in groups[smallest]:
                for d in range(6):
                    nb = int(nbrs[h_i, d])
                    if nb in local_label:
                        nrid = local_label[nb]
                        if nrid != smallest and nrid not in protected_exclaves:
                            edge_votes[nrid] += 1

            if edge_votes:
                partner = max(edge_votes.keys(), key=lambda r: edge_votes[r] / math.sqrt(len(groups[r]) + 10))
            else:
                # Tiny disconnected islet (<5 hexes) attaches to nearest group by centroid
                sh = np.array(groups[smallest], dtype=np.int32)
                slon, slat = float(np.mean(lons[sh])), float(np.mean(lats[sh]))
                partner = min(
                    (r for r in groups if r != smallest),
                    key=lambda r: (float(np.mean(lons[groups[r]])) - slon) ** 2 + (float(np.mean(lats[groups[r]])) - slat) ** 2,
                )

            pop_s = int(np.sum(base_pop[groups[smallest]], dtype=np.uint64))
            pop_p = int(np.sum(base_pop[groups[partner]], dtype=np.uint64))
            if pop_s > pop_p:
                raw_names[partner] = raw_names[smallest]
            for h_i in groups[smallest]:
                local_label[h_i] = partner
            groups[partner].extend(groups[smallest])
            del groups[smallest]

        # Split overly giant districts with latitude-aware area caps
        final_country_districts = []
        for rid, hlist in groups.items():
            arr = np.array(hlist, dtype=np.int32)
            dname = raw_names.get(rid, f"{c_name} Region")
            dname = dname.replace("State of ", "").replace(" City", "").replace(" Oblast", "").strip() or f"{c_name} Region"
            final_country_districts.extend(split_giant_district(arr, dname, lats, max_hexes=620))

        # Deduplicate names within the same country
        seen_names = Counter()
        for dname, arr in final_country_districts:
            seen_names[dname] += 1
            if seen_names[dname] > 1:
                dname = f"{dname} {seen_names[dname]}"
            district_id_grid[arr] = next_did
            districts_list.append((next_did, dname, cid, arr))
            next_did += 1

    print(f"   -> Fixed Regional Districts created: {len(districts_list):,}")
    assert int(np.sum((district_id_grid == 0) & is_land)) == 0, "Unassigned land hex found!"
    assert int(np.sum((district_id_grid != 0) & (~is_land))) == 0, "Water hex got a district!"

    print("[5/6] Computing Country & District Metadata, Capitals & Label Positions...")
    districts_meta = []
    country_dist_ids = defaultdict(list)

    for did, dname, cid, arr in districts_list:
        dpop = int(np.sum(base_pop[arr], dtype=np.uint64))
        # Capital hex of district = most populous hex inside district
        cap_hex = int(arr[int(np.argmax(base_pop[arr]))])
        rows = arr // MAP_W
        cols = arr - rows * MAP_W
        cx = round((wrapped_mean_col(cols) + 0.5) % MAP_W, 2)
        cy = round(float(np.mean(rows)) * HEX_DY + HEX_R, 2)
        coastal = bool(np.any((geo_flags[arr] & GEO_COASTAL) != 0))
        port = bool(np.any((geo_flags[arr] & GEO_PORT) != 0))
        districts_meta.append({
            "id": did,
            "n": dname,
            "o": cid,
            "ch": cap_hex,
            "p": dpop,
            "h": int(len(arr)),
            "x": cx,
            "y": cy,
            "co": 1 if coastal else 0,
            "pt": 1 if port else 0,
        })
        country_dist_ids[cid].append(did)

    countries_meta = []
    for iso in active_isos:
        cid = iso_to_cid[iso]
        c_hexes = np.nonzero(owner_id == cid)[0]
        c_pop = int(np.sum(base_pop[c_hexes], dtype=np.uint64))
        meta = country_meta_by_iso[iso]
        cap_name, cap_hex = cap_by_adm0.get(iso, (None, -1))
        if cap_hex < 0 or owner_id[cap_hex] != cid:
            # Fallback to most populous hex in country
            cap_hex = int(c_hexes[int(np.argmax(base_pop[c_hexes]))])
            if not cap_name:
                cap_name = meta["name"]
        cap_dist = int(district_id_grid[cap_hex])
        # Approximate uppercase condensed-sans aspect ratio (~0.64 * charCount)
        text_aspect = max(1.8, len(meta["name"]) * 0.64)
        lx, ly, la, lw, lh = largest_component_label_box(c_hexes, nbrs, text_aspect)
        rgb = country_colors[cid]
        countries_meta.append({
            "id": cid,
            "iso": iso,
            "n": meta["name"],
            "rg": meta["region"],
            "c": [rgb[0], rgb[1], rgb[2]],
            "ch": cap_hex,
            "cn": cap_name,
            "cd": cap_dist,
            "p": c_pop,
            "gdp": int(round(meta["gdp"])),
            "h": int(len(c_hexes)),
            "d": len(country_dist_ids[cid]),
            "lx": lx,
            "ly": ly,
            "la": la,
            "lw": lw,
            "lh": lh,
        })

    print("[6/6] Updating data/world_hexes.bin.gz & Writing data/world_meta.json.gz...")
    header = struct.pack("<IHHII", BINARY_MAGIC, MAP_W, MAP_H, 2, 0)
    raw_bin = b"".join([
        header,
        terrain.astype("<u1").tobytes(),
        elevation.astype("<u1").tobytes(),
        geo_flags.astype("<u2").tobytes(),
        base_pop.astype("<u4").tobytes(),
        district_id_grid.astype("<u2").tobytes(),
        sea_zone_id.astype("<u2").tobytes(),
        air_region_id.astype("<u2").tobytes(),
        resource_type.astype("<u1").tobytes(),
        resource_richness.astype("<u1").tobytes(),
    ])
    with gzip.open(HEX_BIN_PATH, "wb", compresslevel=9) as f:
        f.write(raw_bin)

    meta_payload = {
        "v": 1,
        "countries": countries_meta,
        "districts": districts_meta,
    }
    with gzip.open(META_PATH, "wb", compresslevel=9) as f:
        f.write(json.dumps(meta_payload, separators=(",", ":")).encode("utf-8"))

    elapsed = time.time() - t0
    print(f"[DONE in {elapsed:.1f}s]")
    print(f"   world_hexes.bin.gz : {HEX_BIN_PATH.stat().st_size:,} bytes (version=2, includes districtId)")
    print(f"   world_meta.json.gz : {META_PATH.stat().st_size:,} bytes ({len(countries_meta)} countries, {len(districts_meta)} fixed districts)")
    print("   Top 12 nations:")
    for cm in countries_meta[:12]:
        print(f"     #{cm['id']:3d} {cm['iso']} {cm['n']:18s} | pop={cm['p']:>13,d} | hexes={cm['h']:>6,d} | dists={cm['d']:2d} | cap={cm['cn']}")
    # Show sample districts for USA, FRA, DEU, ITA, UKR
    for sample_iso in ("USA", "FRA", "DEU", "ITA", "UKR"):
        scid = iso_to_cid.get(sample_iso)
        if scid:
            dnames = [d["n"] for d in districts_meta if d["o"] == scid]
            print(f"   {sample_iso} districts ({len(dnames)}): {', '.join(dnames[:10])}{'...' if len(dnames)>10 else ''}")


if __name__ == "__main__":
    main()
