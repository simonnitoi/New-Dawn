"""
New Dawn — Baked World Map Validator (800x400, Chunk 1 Step 1)
Checks binary integrity, terrain distribution, population calibration,
Great Lakes, Italy/islands, Suez/Turkish Straits/Crimea, real DEM mountains, and rivers.
"""

import gzip
import json
import math
import struct
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
BIN_PATH = ROOT / "data" / "world_hexes.bin.gz"
PLACES_PATH = ROOT / "data" / "world_places.json.gz"

MAP_W = 800
MAP_H = 400
TOTAL_HEXES = MAP_W * MAP_H
BINARY_MAGIC = 0x4E444D31
SQRT3 = math.sqrt(3.0)
HEX_R = 1.0 / SQRT3
HEX_DY = 1.5 * HEX_R
LAT_NORTH = 75.0
LAT_SOUTH = -56.2

GEO_RIVER_MASK = 0x3F
GEO_LAKE = 1 << 11

EVEN_DIRS = [(1, 0), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1)]
ODD_DIRS = [(1, 0), (1, 1), (0, 1), (-1, 0), (0, -1), (1, -1)]


def miller_y(lat_deg: float) -> float:
    phi = math.radians(lat_deg)
    return 1.25 * math.log(math.tan(math.pi * 0.25 + 0.4 * phi))


Y_NORTH = miller_y(LAT_NORTH)
Y_SOUTH = miller_y(LAT_SOUTH)
Y_SPAN = Y_NORTH - Y_SOUTH


def lat_lon_to_idx(lat: float, lon: float) -> int:
    norm_lon = ((lon + 180.0) % 360.0) / 360.0
    my = miller_y(max(LAT_SOUTH, min(LAT_NORTH, lat)))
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
    col = (int(q) + ((row - (row & 1)) >> 1)) % MAP_W
    return row * MAP_W + col


def main() -> int:
    if not BIN_PATH.exists():
        print(f"[FAIL] Missing {BIN_PATH}")
        return 1

    raw = gzip.decompress(BIN_PATH.read_bytes())
    magic, w, h, ver, _ = struct.unpack_from("<IHHII", raw, 0)
    assert magic == BINARY_MAGIC, f"Bad magic: {hex(magic)}"
    assert (w, h) == (MAP_W, MAP_H), f"Bad dims: {w}x{h}"
    assert ver in (1, 2), f"Bad version: {ver}"

    n = w * h
    off = 16
    terrain = np.frombuffer(raw, dtype="<u1", count=n, offset=off); off += n
    elevation = np.frombuffer(raw, dtype="<u1", count=n, offset=off); off += n
    geo_flags = np.frombuffer(raw, dtype="<u2", count=n, offset=off); off += n * 2
    base_pop = np.frombuffer(raw, dtype="<u4", count=n, offset=off); off += n * 4

    is_land = terrain >= 2
    land_cnt = int(np.sum(is_land))
    lake_cnt = int(np.sum((geo_flags & GEO_LAKE) != 0))
    river_hex_cnt = int(np.sum((geo_flags & GEO_RIVER_MASK) != 0))
    water_pop = int(np.sum(base_pop[~is_land], dtype=np.uint64))
    total_pop = int(np.sum(base_pop, dtype=np.uint64))

    print(f"[check] Land hexes : {land_cnt:,} / {n:,} ({land_cnt/n*100:.1f}%)")
    print(f"[check] Lake hexes : {lake_cnt:,} | River-border hexes: {river_hex_cnt:,}")
    print(f"[check] Total Pop  : {total_pop:,} (water pop: {water_pop})")

    errors = []
    if not (90000 <= land_cnt <= 125000):
        errors.append(f"Unexpected land count: {land_cnt}")
    if lake_cnt < 500:
        errors.append(f"Too few lake hexes: {lake_cnt}")
    if river_hex_cnt < 5000:
        errors.append(f"Too few river hexes: {river_hex_cnt}")
    if water_pop != 0:
        errors.append(f"Non-zero population on water hexes: {water_pop}")
    if not (7_200_000_000 <= total_pop <= 8_800_000_000):
        errors.append(f"Total pop out of expected 2025 range: {total_pop:,}")

    for tid in range(14):
        if int(np.sum(terrain == tid)) == 0:
            errors.append(f"Terrain ID {tid} has 0 hexes!")

    # Verify river edge symmetry
    asym = 0
    for idx in np.nonzero((geo_flags & GEO_RIVER_MASK) != 0)[0]:
        idx_i = int(idx)
        r = idx_i // MAP_W
        c = idx_i - r * MAP_W
        dirs = ODD_DIRS if (r & 1) else EVEN_DIRS
        gf = int(geo_flags[idx_i])
        for d in range(6):
            if gf & (1 << d):
                nr = r + dirs[d][1]
                nc = (c + dirs[d][0]) % MAP_W
                if not (geo_flags[nr * MAP_W + nc] & (1 << ((d + 3) % 6))):
                    asym += 1
    if asym > 0:
        errors.append(f"Asymmetric river edges: {asym}")

    # Verify canonical city names include Istanbul (not Esenyurt)
    places = json.loads(gzip.decompress(PLACES_PATH.read_bytes()).decode("utf-8"))
    place_names = {p["n"] for p in places}
    if "Istanbul" not in place_names:
        errors.append("Istanbul missing from canonical places!")

    landmarks = [
        ("Tokyo",         35.68,  139.75, True,  True),
        ("London",        51.51,   -0.13, True,  False),
        ("New York",      40.71,  -74.01, True,  True),
        ("Cairo",         30.04,   31.24, True,  False),
        ("Delhi",         28.61,   77.21, True,  False),
        ("Lake Superior", 47.70,  -87.50, False, False),
        ("Lake Michigan", 43.80,  -87.00, False, False),
        ("Lake Huron",    44.80,  -82.40, False, False),
        ("Lake Victoria", -1.20,   33.00, False, False),
        ("Lake Baikal",   53.50,  108.20, False, False),
        ("Calabria Boot", 38.90,   16.40, True,  False),
        ("Apulia Heel",   40.35,   18.17, True,  False),
        ("Sicily",        37.60,   14.10, True,  False),
        ("Sardinia",      40.00,    9.00, True,  False),
        ("Corsica",       42.15,    9.10, True,  False),
        ("Crimea",        45.20,   34.10, True,  False),
        ("Sea of Azov",   46.00,   36.80, False, False),
        ("Bosporus",      41.15,   29.08, False, False),
        ("Dardanelles",   40.15,   26.35, False, False),
        ("Gulf of Suez",  28.80,   32.95, False, False),
        ("Sinai",         29.50,   33.80, True,  False),
        ("Alps",          46.50,    8.00, True,  False),
        ("S of Moscow",   52.50,   38.50, True,  False),
    ]
    print("[check] Landmark, Strait, Lake, & Real-DEM checks:")
    for name, lat, lon, expect_land, allow_snap in landmarks:
        idx = lat_lon_to_idx(lat, lon)
        got_land = bool(is_land[idx])
        if allow_snap and expect_land and not got_land:
            c0, r0 = idx % MAP_W, idx // MAP_W
            for dc, dr in [(-1, 0), (1, 0), (0, -1), (0, 1)]:
                nidx = (r0 + dr) * MAP_W + ((c0 + dc) % MAP_W)
                if is_land[nidx]:
                    idx = nidx
                    got_land = True
                    break
        print(f"   {name:15s} -> hex ({idx%MAP_W:3d},{idx//MAP_W:3d}) land={str(got_land):5s} terrain={int(terrain[idx]):2d} elev={int(elevation[idx]):3d} pop={int(base_pop[idx]):>10,d}")
        if got_land != expect_land:
            errors.append(f"Landmark {name}: expected land={expect_land}, got {got_land}")

    # Real DEM sanity: South of Moscow should NOT be mountains/hills anymore (flat Russian plain!)
    moscow_s = lat_lon_to_idx(52.50, 38.50)
    if terrain[moscow_s] in (7, 8, 9):
        errors.append(f"South of Moscow still Hills/Mountains (terrain={terrain[moscow_s]})!")

    # Alps should be Mountains or Alpine
    alps = lat_lon_to_idx(46.50, 8.00)
    if terrain[alps] not in (8, 9):
        errors.append(f"Alps expected Mountains/Alpine, got terrain={terrain[alps]}!")

    if errors:
        print("\n[FAIL] Validation errors:")
        for e in errors:
            print("  -", e)
        return 1

    print("\n[PASS] 800x400 Real-DEM world map passed all checks!")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
