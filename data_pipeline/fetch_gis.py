"""
Offline GIS fetcher for New Dawn (Chunk 1).
Downloads public-domain Natural Earth 50m GeoJSON vectors and GeoNames cities15000
into data_pipeline/raw/ so all subsequent baking and game builds run 100% offline.
"""

import subprocess
import sys
import time
import urllib.request
import zipfile
from pathlib import Path

RAW_DIR = Path(__file__).resolve().parent / "raw"

NE_MIRRORS = [
    "https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@master/geojson",
    "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson",
]

NE_FILES = [
    "ne_50m_land.geojson",
    "ne_50m_lakes.geojson",
    "ne_50m_rivers_lake_centerlines.geojson",
    "ne_50m_glaciated_areas.geojson",
    "ne_50m_geography_regions_polys.geojson",
    "ne_50m_geography_regions_elevation_points.geojson",
    "ne_50m_admin_0_countries.geojson",
    "ne_50m_admin_1_states_provinces.geojson",
    "ne_50m_populated_places_simple.geojson",
]

EXTRA_FILES = [
    ("cities15000.zip", ["https://download.geonames.org/export/dump/cities15000.zip"]),
    ("admin1CodesASCII.txt", ["https://download.geonames.org/export/dump/admin1CodesASCII.txt"]),
    ("earth_topology.png", [
        "https://cdn.jsdelivr.net/npm/three-globe/example/img/earth-topology.png",
        "https://unpkg.com/three-globe/example/img/earth-topology.png",
    ]),
]


def fetch_url(url: str, dest: Path) -> bool:
    # Try curl.exe first (uses Windows Schannel TLS reliably), then urllib fallback
    try:
        res = subprocess.run(
            ["curl.exe", "-fsSL", "--retry", "2", "--max-time", "45", "-o", str(dest), url],
            capture_output=True,
            text=True,
            timeout=60,
        )
        if res.returncode == 0 and dest.exists() and dest.stat().st_size > 200:
            return True
    except Exception:
        pass

    try:
        req = urllib.request.Request(url, headers={"User-Agent": "NewDawn-GIS-Pipeline/1.0"})
        with urllib.request.urlopen(req, timeout=45) as resp:
            data = resp.read()
        if len(data) > 200:
            dest.write_bytes(data)
            return True
    except Exception as exc:
        print(f"   [mirror failed] {url}: {exc}", file=sys.stderr)
    return False


def download_with_mirrors(name: str, urls: list[str]) -> bool:
    dest = RAW_DIR / name
    if dest.exists() and dest.stat().st_size > 1000:
        print(f"[skip] {name} already cached ({dest.stat().st_size:,} bytes)")
        return True
    for url in urls:
        print(f"[fetch] {name} <- {url}")
        if fetch_url(url, dest):
            print(f"   -> saved {dest.stat().st_size:,} bytes")
            return True
        time.sleep(0.5)
    return False


def main() -> int:
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    for name in NE_FILES:
        urls = [f"{m}/{name}" for m in NE_MIRRORS]
        ok = download_with_mirrors(name, urls)
        if not ok:
            print(f"[WARN] Could not download {name}", file=sys.stderr)
            if name in ("ne_50m_land.geojson", "ne_50m_admin_0_countries.geojson"):
                return 1

    for name, urls in EXTRA_FILES:
        download_with_mirrors(name, urls)

    zip_path = RAW_DIR / "cities15000.zip"
    txt_path = RAW_DIR / "cities15000.txt"
    if zip_path.exists() and not txt_path.exists():
        print("[extract] cities15000.zip -> cities15000.txt")
        with zipfile.ZipFile(zip_path, "r") as zf:
            zf.extract("cities15000.txt", RAW_DIR)
        print(f"   -> extracted {txt_path.stat().st_size:,} bytes")

    print("[done] All raw GIS datasets ready in", RAW_DIR)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
