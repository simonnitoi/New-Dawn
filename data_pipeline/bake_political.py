"""
New Dawn — Chunk 1 Step 2 Political Baker (Countries & Fixed Regional Districts)
Reads data/world_hexes.bin.gz (800x400), divides all 105,784 land hexes into:
  - ~165-175 real sovereign countries (changeable borders at runtime, ONLY on land)
  - ~950-1,100 fixed regional districts (named from Natural Earth admin-1 + GeoNames admin1)
Updates districtId inside data/world_hexes.bin.gz and writes data/world_meta.json.gz.
"""

import gzip
import heapq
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
    "GMB": "SEN",
    "SAH": "MRT",
    "PSX": "ISR",
}

# Explicit target district counts for desolate regions (combined) & key countries
COUNTRY_TARGET_OVERRIDES = {
    # Desolate Central Asia & Mongolia
    "MNG": 3, "KAZ": 5, "UZB": 3, "TKM": 2, "KGZ": 2, "TJK": 2,
    # Desolate Arabia
    "SAU": 5, "OMN": 2, "YEM": 3, "ARE": 2,
    # Desolate Sahara
    "DZA": 4, "LBY": 3, "MLI": 3, "NER": 3, "TCD": 3, "MRT": 3, "SDN": 4, "EGY": 5,
    # Iceland (split cleanly into 2 organic regions)
    "ISL": 2,
    # Russia handled with West-dense / East-desolate regional balancing
    "RUS": 44,
}

# Organic named sub-district seeds (lat, lon) for populated Canadian provinces, Greenland & Iceland
ORGANIC_SUBDIVISIONS = {
    ("CAN", "British Columbia"): [
        ("South British Columbia", 49.6, -122.5),
        ("North British Columbia", 56.2, -124.5),
    ],
    ("CAN", "Alberta"): [
        ("South Alberta", 50.8, -113.8),
        ("North Alberta", 55.6, -114.5),
    ],
    ("CAN", "Saskatchewan"): [
        ("South Saskatchewan", 50.8, -105.5),
        ("North Saskatchewan", 56.2, -106.0),
    ],
    ("CAN", "Manitoba"): [
        ("South Manitoba", 50.2, -97.5),
        ("North Manitoba", 56.5, -97.0),
    ],
    ("CAN", "Ontario"): [
        ("Southern Ontario", 43.7, -80.2),
        ("Eastern Ontario", 45.4, -76.0),
        ("Northern Ontario", 49.8, -86.5),
    ],
    ("CAN", "Quebec"): [
        ("Southern Quebec", 45.7, -73.6),
        ("Quebec & Gaspe", 48.2, -68.8),
        ("Northern Quebec", 54.5, -72.0),
    ],
    ("DNK", "Greenland"): [
        ("South Greenland", 62.5, -46.5),
        ("West Greenland", 69.5, -51.5),
        ("East Greenland", 70.5, -26.5),
    ],
    ("ISL", "Iceland"): [
        ("West Iceland", 64.2, -21.5),
        ("East Iceland", 65.4, -16.2),
    ],
    ("GBR", "England"): [
        ("Southern England", 51.5, -1.2),
        ("Northern England", 53.9, -1.8),
    ],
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


# Concise map-painted display labels for awkward long names (Dossier keeps full name)
MAP_LABEL_OVERRIDES = {
    "BIH": "BOSNIA",
    "CAF": "CENTRAL AFRICAN REP.",
    "DOM": "DOMINICAN REP.",
    "MKD": "N. MACEDONIA",
    "COD": "DR CONGO",
    "GBR": "UNITED KINGDOM",
    "USA": "UNITED STATES",
}


def build_label_variants(name: str, iso: str):
    """Return candidate [lines, aspect] variants (single-line and optional 2-line wrap for multi-word names)."""
    raw = MAP_LABEL_OVERRIDES.get(iso, name).upper().strip()
    variants = [([raw], max(1.8, len(raw) * 0.62))]
    words = raw.split()
    if len(words) >= 2 and len(raw) >= 10:
        # Split into 2 balanced lines
        best_split = None
        best_max = 999
        for i in range(1, len(words)):
            l1 = " ".join(words[:i])
            l2 = " ".join(words[i:])
            m = max(len(l1), len(l2))
            if m < best_max:
                best_max = m
                best_split = [l1, l2]
        if best_split:
            # 2-line block height = 2.15 * fontH, width = maxLineLen * 0.62 * fontH
            variants.append((best_split, max(1.6, best_max * 0.62)))
    return variants


def fit_single_component_label(comp_hexes: list, cid: int, owner_id: np.ndarray, nbrs: np.ndarray, variants: list):
    """
    HOI4-style fitted label for ONE contiguous landmass component:
      - Strongly prefers clean horizontal or gentle tilt (only steep angles if elongated >= 1.52!)
      - Allows crossing small internal lakes/bays while strictly forbidding overlap onto ANY foreign country
      - Evaluates multiple interior anchors with a centrality bonus (fixes Canada & Kazakhstan centering!)
      - Evaluates 1-line and 2-line text variants for multi-word names
    Returns dict { x, y, a, w, h, lines }.
    """
    comp_set = set(comp_hexes)
    arr = np.array(comp_hexes, dtype=np.int32)
    rows = arr // MAP_W
    cols = arr - rows * MAP_W

    mc = wrapped_mean_col(cols)
    xs = cols.astype(np.float64) + (rows & 1) * 0.5 + 0.5
    dx = xs - (mc + 0.5)
    dx = np.where(dx > MAP_W * 0.5, dx - MAP_W, np.where(dx < -MAP_W * 0.5, dx + MAP_W, dx))
    ys = rows.astype(np.float64) * HEX_DY + HEX_R
    my = float(np.mean(ys))
    dy = ys - my

    # Boundary-inward BFS for pole of inaccessibility
    dist = {}
    q = deque()
    for h in comp_hexes:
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

    def hex_rel(h_idx):
        r0 = h_idx // MAP_W
        c0 = h_idx - r0 * MAP_W
        rx = c0 + (r0 & 1) * 0.5 + 0.5 - (mc + 0.5)
        if rx > MAP_W * 0.5: rx -= MAP_W
        elif rx < -MAP_W * 0.5: rx += MAP_W
        return rx, r0 * HEX_DY + HEX_R - my

    # Build well-distributed candidate anchors: centroid, central-band medians, and deep interior poles
    anchors = [(0.0, 0.0)]
    if dist:
        deep = [h for h, dv in dist.items() if dv >= max(0, max_d - 1)]
        pts = [hex_rel(h) for h in deep]
        anchors.append((sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)))
        # Best central deep hex (balances depth with closeness to landmass center of mass — fixes Canada!)
        best_central = max(
            comp_hexes,
            key=lambda h: dist.get(h, 0) - 0.14 * math.hypot(*hex_rel(h)),
        )
        anchors.append(hex_rel(best_central))
        # Mid-depth core around median X / median Y (fixes Kazakhstan!)
        med_x, med_y = float(np.median(dx)), float(np.median(dy))
        anchors.append((med_x, med_y))
        anchors.append((0.5 * med_x, 0.5 * med_y))

    # PCA principal axis & elongation
    pca_angle = 0.0
    elongation = 1.0
    if len(comp_hexes) >= 4:
        cov_xx = float(np.mean(dx * dx))
        cov_yy = float(np.mean(dy * dy))
        cov_xy = float(np.mean(dx * dy))
        tr = cov_xx + cov_yy
        det_term = math.sqrt(max(0.0, (cov_xx - cov_yy) ** 2 + 4.0 * cov_xy * cov_xy))
        lam1 = 0.5 * (tr + det_term)
        lam2 = max(1e-6, 0.5 * (tr - det_term))
        elongation = math.sqrt(lam1 / lam2)
        pca_angle = 0.5 * math.atan2(2.0 * cov_xy, cov_xx - cov_yy)
        while pca_angle > math.pi * 0.5:
            pca_angle -= math.pi
        while pca_angle < -math.pi * 0.5:
            pca_angle += math.pi
        max_rad = math.radians(68.0)
        pca_angle = max(-max_rad, min(max_rad, pca_angle))

    def sample_cell(lx_rel: float, ly_rel: float) -> int:
        """Returns 2 if inside this component, 1 if open water/lake (non-foreign), 0 if foreign country or OOB."""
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
            return 0
        col_i = (int(q0) + ((row_i - (row_i & 1)) >> 1)) % MAP_W
        hidx = row_i * MAP_W + col_i
        if hidx in comp_set:
            return 2
        ow = int(owner_id[hidx])
        if ow == 0:
            return 1  # Water / internal lake / coastal bay (allowed sparingly if not foreign!)
        if ow == cid:
            return 2
        return 0  # Foreign country -> strictly forbidden!

    # Candidate angles: ALWAYS test clean horizontal & gentle tilts; only test steep PCA if truly elongated!
    cand_angles = [0.0, -0.18, 0.18]
    if elongation >= 1.48 and abs(pca_angle) > math.radians(14.0):
        cand_angles.append(pca_angle)
        for delta in (-0.18, 0.18):
            a = max(-math.radians(68.0), min(math.radians(68.0), pca_angle + delta))
            cand_angles.append(a)
    elif abs(pca_angle) <= math.radians(28.0) and abs(pca_angle) > math.radians(6.0):
        cand_angles.append(pca_angle)

    span_est = math.sqrt(len(comp_hexes))
    sample_us = (-0.48, -0.24, 0.0, 0.24, 0.48)
    sample_vs = (-0.42, 0.0, 0.42)
    n_samples = len(sample_us) * len(sample_vs)
    # Require >= 60% own-land hits (80% for big countries) and ZERO foreign-land hits
    min_own_hits = int(math.ceil(n_samples * (0.55 if len(comp_hexes) < 60 else 0.72)))

    best_score = -1.0
    best_res = (0.0, 0.0, 0.0, max(1.8, span_est * 0.75), max(0.65, span_est * 0.22), variants[0][0])
    step = max(0.35, span_est * 0.045)

    for ax, ay in anchors:
        if sample_cell(ax, ay) != 2:
            continue
        for ang in cand_angles:
            ca, sa = math.cos(ang), math.sin(ang)
            # Walk chord inside non-foreign space (stopping at foreign borders or wide open ocean)
            u_pos = 0.0
            water_run = 0
            while u_pos < span_est * 2.2:
                st = sample_cell(ax + (u_pos + step) * ca, ay + (u_pos + step) * sa)
                if st == 0:
                    break
                water_run = 0 if st == 2 else water_run + 1
                if water_run > 3:
                    break
                u_pos += step
            u_neg = 0.0
            water_run = 0
            while u_neg < span_est * 2.2:
                st = sample_cell(ax - (u_neg + step) * ca, ay - (u_neg + step) * sa)
                if st == 0:
                    break
                water_run = 0 if st == 2 else water_run + 1
                if water_run > 3:
                    break
                u_neg += step

            u_shift = 0.5 * (u_pos - u_neg)
            cx = ax + u_shift * ca
            cy = ay + u_shift * sa
            if sample_cell(cx, cy) != 2:
                cx, cy = ax, ay

            # Centrality factor gently discourages shoving labels into far corners (fixes Canada & Kazakhstan!)
            dist_from_cm = math.hypot(cx, cy) / max(4.0, span_est)
            central_bonus = 1.0 / (1.0 + 0.28 * dist_from_cm)

            # Balanced HOI4 horizontal preference: keeps Germany/Canada/Kazakhstan clean & natural
            # while letting truly diagonal/elongated shapes (Italy boot, Norway, Chile) angle gracefully!
            abs_deg = math.degrees(abs(ang))
            if abs_deg <= 3.0:
                orient_bonus = 1.24
            elif abs_deg <= 20.0:
                orient_bonus = 1.14
            elif abs_deg <= 42.0:
                orient_bonus = 1.05
            else:
                orient_bonus = 1.00

            for lines, aspect in variants:
                height_mult = 2.10 if len(lines) == 2 else 1.05
                lo = 0.35
                hi = max(1.0, min(span_est * 1.15, (u_pos + u_neg) / max(1.4, aspect)))
                # Refined max font height cap so giants (Russia, Canada, USA, Kazakhstan) stay tasteful
                hi = min(hi, max(1.4, span_est * 0.22), 13.5 / height_mult)
                for _ in range(9):
                    mid = 0.5 * (lo + hi)
                    bw = mid * aspect
                    bh = mid * height_mult
                    own_hits = 0
                    foreign_hit = False
                    for su in sample_us:
                        u = su * bw
                        for sv in sample_vs:
                            v = sv * bh
                            st = sample_cell(cx + u * ca - v * sa, cy + u * sa + v * ca)
                            if st == 0:
                                foreign_hit = True
                                break
                            if st == 2:
                                own_hits += 1
                        if foreign_hit:
                            break
                    if (not foreign_hit) and own_hits >= min_own_hits:
                        lo = mid
                    else:
                        hi = mid

                # Slight preference for clean 1-line unless 2-line gives meaningfully larger font height
                line_bonus = 1.0 if len(lines) == 1 else 0.94
                score = lo * orient_bonus * central_bonus * line_bonus
                if score > best_score:
                    best_score = score
                    pad = 0.88 if len(comp_hexes) < 55 else (0.76 if len(comp_hexes) > 400 else 0.82)
                    fit_h = lo * pad
                    best_res = (cx, cy, ang, fit_h * aspect, fit_h, lines)

    cx, cy, ang, bw, bh, lines = best_res
    wx_final = (mc + 0.5 + cx) % MAP_W
    wy_final = my + cy
    return {
        "x": round(wx_final, 2),
        "y": round(wy_final, 2),
        "a": round(ang, 4),
        "w": round(bw, 2),
        "h": round(bh, 2),
        "t": lines,
    }


def compute_country_labels(hexes: np.ndarray, cid: int, cap_hex: int, owner_id: np.ndarray, nbrs: np.ndarray, name: str, iso: str):
    """
    Fit labels for ALL major contiguous landmasses / islands / exclaves of a country:
      - Always labels largest landmass AND capital landmass (e.g. Greenland + Mainland Denmark!)
      - Also labels up to 4 additional major islands/exclaves (>= 16 hexes, e.g. Alaska, Kaliningrad,
        French Guiana, Malaysian Borneo, Hokkaido, Java/Sumatra/Borneo/Papua, NZ North/South, Sicily/Sardinia)
    """
    hex_set = set(int(h) for h in hexes)
    visited = set()
    comps = []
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
        comps.append(comp)

    def comp_center(comp):
        arr = np.array(comp, dtype=np.int32)
        rs = arr // MAP_W
        cs = arr - rs * MAP_W
        return wrapped_mean_col(cs), float(np.mean(rs)) * HEX_DY

    def far_from_selected(comp, sel_centers, min_dist):
        cx, cy = comp_center(comp)
        for sx, sy in sel_centers:
            dx = abs(cx - sx)
            dx = min(dx, MAP_W - dx)
            if math.hypot(dx, cy - sy) < min_dist:
                return False
        return True

    comps.sort(key=len, reverse=True)
    selected = []
    sel_centers = []
    if comps:
        selected.append(comps[0])
        sel_centers.append(comp_center(comps[0]))
    # Always include the capital's landmass if distinct (> 6 hexes away; guarantees Mainland Denmark!)
    for comp in comps[1:]:
        if cap_hex in comp and comp not in selected:
            if far_from_selected(comp, sel_centers, 6.0):
                selected.append(comp)
                sel_centers.append(comp_center(comp))
            break
    # Include other major exclaves & islands (>= 16 hexes AND >= 14 hexes away from already-labeled parts)
    for comp in comps[1:]:
        if len(selected) >= 4:
            break
        if comp in selected:
            continue
        if len(comp) >= 16 and far_from_selected(comp, sel_centers, 14.0):
            selected.append(comp)
            sel_centers.append(comp_center(comp))

    variants = build_label_variants(name, iso)
    return [fit_single_component_label(comp, cid, owner_id, nbrs, variants) for comp in selected]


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


def organic_partition_hexes(hexes: np.ndarray, named_seeds: list, nbrs: np.ndarray, elevation: np.ndarray, lons: np.ndarray, lats: np.ndarray, seed_val: int = 2025):
    """
    Organic terrain- & noise-warped multi-source Dijkstra partition over a set of hexes.
    Produces natural, curved, contiguous district borders instead of straight ruler lines.
    named_seeds: [(name, lat, lon), ...]
    """
    if len(hexes) == 0 or len(named_seeds) <= 1:
        return [(named_seeds[0][0] if named_seeds else "Region", hexes)]

    hex_set = set(int(h) for h in hexes)
    rng = np.random.default_rng(seed_val)
    # Pre-assign deterministic organic step jitter per hex
    hex_noise = {int(h): float(rng.uniform(0.65, 1.45)) for h in hexes}

    # Snap each (lat, lon) anchor to the nearest hex inside hex_set
    hlons = lons[hexes]
    hlats = lats[hexes]
    pq = []
    owner_label = {}
    dist_map = {}

    for k, (sname, slat, slon) in enumerate(named_seeds):
        dlon = hlons - slon
        dlon = np.where(dlon > 180.0, dlon - 360.0, np.where(dlon < -180.0, dlon + 360.0, dlon))
        d2 = (dlon * math.cos(math.radians(slat))) ** 2 + (hlats - slat) ** 2
        best_h = int(hexes[int(np.argmin(d2))])
        if best_h not in dist_map:
            dist_map[best_h] = 0.0
            owner_label[best_h] = k
            heapq.heappush(pq, (0.0, best_h, k))

    while pq:
        cost, cur, lbl = heapq.heappop(pq)
        if cost > dist_map.get(cur, 1e18) + 1e-6:
            continue
        cur_elev = float(elevation[cur])
        for d in range(6):
            nb = int(nbrs[cur, d])
            if nb not in hex_set:
                continue
            step_cost = hex_noise[nb] + abs(float(elevation[nb]) - cur_elev) * 0.025
            nc = cost + step_cost
            if nc < dist_map.get(nb, 1e18):
                dist_map[nb] = nc
                owner_label[nb] = lbl
                heapq.heappush(pq, (nc, nb, lbl))

    # Any disconnected sub-island inside hex_set attaches to nearest seed by geographic distance
    buckets = defaultdict(list)
    for h in hexes:
        hi = int(h)
        if hi in owner_label:
            buckets[owner_label[hi]].append(hi)
        else:
            best_k = min(
                range(len(named_seeds)),
                key=lambda k: (lons[hi] - named_seeds[k][2]) ** 2 + (lats[hi] - named_seeds[k][1]) ** 2,
            )
            buckets[best_k].append(hi)

    out = []
    for k, (sname, _, _) in enumerate(named_seeds):
        if buckets[k]:
            out.append((sname, np.array(buckets[k], dtype=np.int32)))
    return out


def split_giant_district(hexes: np.ndarray, base_name: str, lats: np.ndarray, lons: np.ndarray, nbrs: np.ndarray, elevation: np.ndarray, max_hexes: int = 700):
    """Split overly giant districts organically via noise-warped Dijkstra (zero straight ruler cuts!)."""
    mean_lat = abs(float(np.mean(lats[hexes])))
    lat_scale = 1.0 / max(0.36, math.cos(math.radians(mean_lat)))
    eff_max = int(max_hexes * lat_scale)
    if len(hexes) <= eff_max:
        return [(base_name, hexes)]

    k = min(3, max(2, int(math.ceil(len(hexes) / eff_max))))
    rows = (hexes // MAP_W).astype(np.float64)
    cols = (hexes - rows * MAP_W).astype(np.float64)
    mc = wrapped_mean_col(cols)
    dx = cols - mc
    dx = np.where(dx > MAP_W * 0.5, dx - MAP_W, np.where(dx < -MAP_W * 0.5, dx + MAP_W, dx))
    dy = (rows - np.mean(rows)) * HEX_DY
    wide = np.ptp(dx) >= np.ptp(dy)
    coord = dx if wide else dy
    qs = np.quantile(coord, np.linspace(0.18, 0.82, k))
    prefixes = (("West", "East") if wide else ("North", "South")) if k == 2 else (("West", "Central", "East") if wide else ("North", "Central", "South"))

    seeds = []
    for i in range(k):
        idx_near = int(np.argmin(np.abs(coord - qs[i])))
        sh = int(hexes[idx_near])
        seeds.append((f"{prefixes[i]} {base_name}", float(lats[sh]), float(lons[sh])))
    return organic_partition_hexes(hexes, seeds, nbrs, elevation, lons, lats, seed_val=abs(hash(base_name)) & 0xFFFFFFFF)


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

    # Explicit clean manual border polish:
    # 1) Keep (414,112) in Switzerland (Geneva) and give (413,112) to France (Auvergne-Rhone-Alpes)
    if is_land[112 * MAP_W + 414]:
        country_iso_grid[112 * MAP_W + 414] = "CHE"
    if is_land[112 * MAP_W + 413]:
        country_iso_grid[112 * MAP_W + 413] = "FRA"
    # 2) Give hex (410,100) cleanly to Belgium
    if is_land[100 * MAP_W + 410]:
        country_iso_grid[100 * MAP_W + 410] = "BEL"
    # 3) Give hexes (558,141) and (559,141) cleanly to Afghanistan (Laghman)
    for afg_q, afg_r in ((558, 141), (559, 141)):
        if is_land[afg_r * MAP_W + afg_q]:
            country_iso_grid[afg_r * MAP_W + afg_q] = "AFG"

    # Fold microstates with < 2 hexes (unless iconic strategic states) into neighboring country
    KEEP_TINY = {"SGP", "LUX", "BHR", "MLT", "BRN", "CYP", "LBN", "KWT", "QAT", "JAM", "TTO", "MNE", "DJI"}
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
        target_d = COUNTRY_TARGET_OVERRIDES.get(iso, target_district_count(len(c_hexes), c_pop))

        # Special clean organic split for Iceland (2 organic regions across volcanic highlands)
        if iso == "ISL":
            for dname, arr in organic_partition_hexes(c_hexes, ORGANIC_SUBDIVISIONS[("ISL", "Iceland")], nbrs, elevation, lons, lats, seed_val=9101):
                district_id_grid[arr] = next_did
                districts_list.append((next_did, dname, cid, arr))
                next_did += 1
            continue

        # Special clean 3-district layout for Israel (Northern, Central [annexed Palestine], Southern)
        if iso == "ISR":
            psx_mask = np.zeros(TOTAL_HEXES, dtype=bool)
            for _dn, dmask in dep_subregion_masks.get("ISR", []):
                psx_mask |= dmask
            central = np.array([int(h_i) for h_i in c_hexes if psx_mask[h_i]], dtype=np.int32)
            rem = [int(h_i) for h_i in c_hexes if not psx_mask[h_i]]
            north = np.array([h_i for h_i in rem if (h_i // MAP_W) <= 154], dtype=np.int32)
            south = np.array([h_i for h_i in rem if (h_i // MAP_W) > 154], dtype=np.int32)
            for dname, arr in (("Northern Israel", north), ("Central Israel", central), ("Southern Israel", south)):
                if len(arr) > 0:
                    district_id_grid[arr] = next_did
                    districts_list.append((next_did, dname, cid, arr))
                    next_did += 1
            continue

        # Special clean 2-district split for Equatorial Guinea: 2-hex Bioko island vs continental Rio Muni
        if iso == "GNQ":
            bioko = np.array([int(h_i) for h_i in c_hexes if (h_i // MAP_W) <= 232], dtype=np.int32)
            rio_muni = np.array([int(h_i) for h_i in c_hexes if (h_i // MAP_W) > 232], dtype=np.int32)
            for dname, arr in (("Bioko", bioko), ("Rio Muni", rio_muni)):
                if len(arr) > 0:
                    district_id_grid[arr] = next_did
                    districts_list.append((next_did, dname, cid, arr))
                    next_did += 1
            continue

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

        # 1) Apply explicit overseas dependency names (e.g. Greenland, Puerto Rico, Western Sahara)
        c_hex_set = set(int(x) for x in c_hexes)
        for dep_name, dmask in dep_subregion_masks.get(iso, []):
            d_hexes = np.nonzero(dmask & (owner_id == cid))[0]
            if len(d_hexes) >= 2:
                for h_i in d_hexes:
                    local_label[int(h_i)] = raw_next
                raw_names[raw_next] = dep_name
                raw_next += 1

        # 1b) Explicitly separate Angola's northern Cabinda exclave (lat > -5.6) as its own district!
        if iso == "AGO":
            cab_hexes = np.array([h_i for h_i in c_hexes if lats[h_i] > -5.6], dtype=np.int32)
            if len(cab_hexes) >= 2:
                for h_i in cab_hexes:
                    local_label[int(h_i)] = raw_next
                raw_names[raw_next] = "Cabinda"
                raw_next += 1

        # 1c) Explicitly separate Egypt's Sinai peninsula (east of Suez Canal & Gulf of Suez) as its own district!
        if iso == "EGY":
            sinai_hexes = np.array([
                h_i for h_i in c_hexes
                if ((h_i // MAP_W) <= 163 and (h_i % MAP_W) >= 473)
                or ((h_i // MAP_W) in (164, 165) and (h_i % MAP_W) >= 474)
                or ((h_i // MAP_W) == 166 and (h_i % MAP_W) >= 475)
            ], dtype=np.int32)
            if len(sinai_hexes) >= 5:
                for h_i in sinai_hexes:
                    local_label[int(h_i)] = raw_next
                raw_names[raw_next] = "Sinai"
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

        # Protect disconnected exclaves & major islands from merging into distant mainland districts:
        #   - Any disconnected group with >= 5 hexes (Kaliningrad, Sicily, Sardinia, Corsica, Hawaii, Greenland, etc.)
        #   - Any disconnected continental exclave with >= 2 hexes bordering a foreign nation (Cabinda, Nakhchivan, Musandam!)
        min_hexes = max(12, int(len(c_hexes) / (target_d * 2.4)))
        protected_exclaves = set()
        for rid, hlist in groups.items():
            has_same_country_nbr = False
            touches_foreign = False
            for h_i in hlist:
                for d in range(6):
                    nb = int(nbrs[h_i, d])
                    if nb >= 0 and is_land[nb]:
                        if owner_id[nb] == cid:
                            if nb in local_label and local_label[nb] != rid:
                                has_same_country_nbr = True
                        elif owner_id[nb] > 0:
                            touches_foreign = True
            if raw_names.get(rid) == "Sinai":
                protected_exclaves.add(rid)
                continue
            if not has_same_country_nbr and (len(hlist) >= 5 or (len(hlist) >= 2 and touches_foreign)):
                protected_exclaves.add(rid)

        # Russia-specific East/West regional weighting:
        #   Western / European Russia (lon < 63E, lat < 63.5N) -> keep smaller detailed districts!
        #   Desolate Siberia / Far East (lon >= 63E or lat >= 63.5N) -> combine into large sparse districts!
        def region_merge_priority(rid):
            arr = groups[rid]
            sz = len(arr)
            if iso == "RUS":
                mlon = float(np.mean(lons[arr]))
                mlat = float(np.mean(lats[arr]))
                is_siberia = (mlon >= 63.0) or (mlat >= 63.5)
                # Make Siberian regions look ~8x smaller to the merger so sparse Siberia combines first
                # while keeping populated Western Russian oblasts crisp and detailed!
                return sz * 0.12 if is_siberia else sz * 1.45
            return float(sz)

        while len(groups) > 1:
            mergeable = [r for r in groups.keys() if r not in protected_exclaves]
            if len(mergeable) <= 1:
                break
            rids_sorted = sorted(mergeable, key=region_merge_priority)
            smallest = rids_sorted[0]
            eff_min = 24 if (iso == "RUS" and float(np.mean(lons[groups[smallest]])) < 63.0) else min_hexes
            if len(mergeable) <= target_d and len(groups[smallest]) >= eff_min:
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
                # For Russia, prefer merging Siberia with Siberia & West with West
                if iso == "RUS":
                    s_sib = (float(np.mean(lons[groups[smallest]])) >= 63.0) or (float(np.mean(lats[groups[smallest]])) >= 63.5)
                    partner = max(
                        edge_votes.keys(),
                        key=lambda r: edge_votes[r] * (2.5 if ((float(np.mean(lons[groups[r]])) >= 63.0 or float(np.mean(lats[groups[r]])) >= 63.5) == s_sib) else 0.5) / math.sqrt(len(groups[r]) + 10),
                    )
                else:
                    partner = max(edge_votes.keys(), key=lambda r: edge_votes[r] / math.sqrt(len(groups[r]) + 10))
            else:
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

        # Organic splits for Canadian southern provinces, Greenland, populated Western Russia, and giant regions
        final_country_districts = []
        for rid, hlist in groups.items():
            arr = np.array(hlist, dtype=np.int32)
            dname = raw_names.get(rid, f"{c_name} Region")
            dname = dname.replace("State of ", "").replace(" City", "").replace(" Oblast", "").strip() or f"{c_name} Region"

            # Split Turkey's Istanbul district across the Bosphorus into European (East Thrace) & Asian (Istanbul)
            if iso == "TUR" and dname == "Istanbul":
                ist_set = set(int(x) for x in arr)
                ist_vis = set()
                ist_comps = []
                for h_i in ist_set:
                    if h_i in ist_vis:
                        continue
                    comp = []
                    dq = deque([h_i])
                    ist_vis.add(h_i)
                    while dq:
                        cur = dq.popleft()
                        comp.append(cur)
                        for d in range(6):
                            nb = int(nbrs[cur, d])
                            if nb in ist_set and nb not in ist_vis:
                                ist_vis.add(nb)
                                dq.append(nb)
                    ist_comps.append(np.array(comp, dtype=np.int32))
                for comp_arr in ist_comps:
                    mean_col = float(np.mean(comp_arr % MAP_W))
                    cname = "East Thrace" if mean_col < 463.0 else "Istanbul"
                    final_country_districts.append((cname, comp_arr))
                continue

            # Explicit curated organic subdivisions (Southern Canada, Greenland)
            if (iso, dname) in ORGANIC_SUBDIVISIONS:
                final_country_districts.extend(
                    organic_partition_hexes(arr, ORGANIC_SUBDIVISIONS[(iso, dname)], nbrs, elevation, lons, lats, seed_val=abs(hash((iso, dname))) & 0xFFFFFFFF)
                )
            elif iso == "RUS":
                mlon = float(np.mean(lons[arr]))
                mlat = float(np.mean(lats[arr]))
                dpop = int(np.sum(base_pop[arr], dtype=np.uint64))
                # Split large populated Western Russian districts organically into 2-3; keep desolate Siberia huge!
                if mlon < 63.0 and mlat < 63.5 and (len(arr) > 220 or (len(arr) > 130 and dpop > 3_500_000)):
                    final_country_districts.extend(split_giant_district(arr, dname, lats, lons, nbrs, elevation, max_hexes=140))
                else:
                    # Desolate Siberia: only split truly continental-scale territories (> 2400 hexes)
                    final_country_districts.extend(split_giant_district(arr, dname, lats, lons, nbrs, elevation, max_hexes=2400))
            elif iso in ("MNG", "KAZ", "SAU", "DZA", "LBY", "MLI", "NER", "TCD", "MRT", "SDN", "EGY"):
                # Keep combined desolate regions intact without re-splitting them
                final_country_districts.append((dname, arr))
            else:
                final_country_districts.extend(split_giant_district(arr, dname, lats, lons, nbrs, elevation, max_hexes=700))

        # Deduplicate names within the same country
        seen_names = Counter()
        for dname, arr in final_country_districts:
            seen_names[dname] += 1
            if seen_names[dname] > 1:
                dname = f"{dname} {seen_names[dname]}"
            district_id_grid[arr] = next_did
            districts_list.append((next_did, dname, cid, arr))
            next_did += 1

    # Explicit single-hex district polish helper
    def move_hex_to_district(hex_col: int, hex_row: int, target_dist_name: str):
        h_idx = hex_row * MAP_W + hex_col
        cur_did = int(district_id_grid[h_idx])
        dst_pos = next((i for i, item in enumerate(districts_list) if item[1] == target_dist_name), None)
        if dst_pos is None:
            return
        dst_did, dst_name, dst_cid, dst_arr = districts_list[dst_pos]
        if cur_did == dst_did:
            return
        src_pos = next((i for i, item in enumerate(districts_list) if item[0] == cur_did), None)
        district_id_grid[h_idx] = dst_did
        districts_list[dst_pos] = (dst_did, dst_name, dst_cid, np.append(dst_arr, h_idx))
        if src_pos is not None:
            src_did, src_name, src_cid, src_arr = districts_list[src_pos]
            districts_list[src_pos] = (src_did, src_name, src_cid, src_arr[src_arr != h_idx])

    # 1) Give Ottawa (231, 115) cleanly to Eastern Ontario
    move_hex_to_district(231, 115, "Eastern Ontario")
    # 2) Give hex (413, 112) cleanly to France's Auvergne-Rhone-Alpes
    move_hex_to_district(413, 112, "Auvergne-Rhone-Alpes")
    # 3) Give hexes (558, 141) and (559, 141) cleanly to Afghanistan's Laghman
    move_hex_to_district(558, 141, "Laghman")
    move_hex_to_district(559, 141, "Laghman")
    # 4) Give hex (517, 168) cleanly to Iran's Fars
    move_hex_to_district(517, 168, "Fars")
    # 5) Give hexes (474, 134), (473, 135), (473, 136), (474, 135), (474, 136) cleanly to Turkey's Konya
    for kon_col, kon_row in ((474, 134), (473, 135), (473, 136), (474, 135), (474, 136)):
        move_hex_to_district(kon_col, kon_row, "Konya")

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
        c_labels = compute_country_labels(c_hexes, cid, cap_hex, owner_id, nbrs, meta["name"], iso)
        primary = c_labels[0]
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
            "lx": primary["x"],
            "ly": primary["y"],
            "la": primary["a"],
            "lw": primary["w"],
            "lh": primary["h"],
            "lb": c_labels,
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
