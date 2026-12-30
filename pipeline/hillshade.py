"""Optional step: build a small static hillshade of California (public/data/hillshade.webp).

Source: Terrain Tiles on AWS Open Data (Terrarium encoding; USGS 3DEP/SRTM in California).
"""
from __future__ import annotations

import io
import json
import logging
from concurrent.futures import ThreadPoolExecutor

import geopandas as gpd
import numpy as np
import requests
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter

from common import PUBLIC, RAW, find, setup_logging

LOG = logging.getLogger("hillshade")
URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
Z, X0, X1, Y0, Y1 = 8, 39, 47, 94, 104   # covers 125.2W-112.5W, 31.9N-43.1N (inclusive tile range)
HALF = 20037508.342789244


def tile(xy: tuple[int, int]) -> np.ndarray:
    """Download (or reuse) one tile and decode it to metres."""
    path = RAW / "terrain" / f"{Z}_{xy[0]}_{xy[1]}.png"
    if not path.exists():
        res = requests.get(URL.format(z=Z, x=xy[0], y=xy[1]), timeout=60)
        res.raise_for_status()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(res.content)
    a = np.asarray(Image.open(io.BytesIO(path.read_bytes())).convert("RGB"), dtype=np.float32)
    return a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768


def to_tile(lon: np.ndarray, lat: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Lon/lat to fractional tile coordinates at zoom Z."""
    return (lon + 180) / 360 * 2**Z, (1 - np.arcsinh(np.tan(np.radians(lat))) / np.pi) / 2 * 2**Z


def elevation_grid() -> np.ndarray:
    """Elevation in metres over all tiles, sea floor set to 0."""
    xs, ys = range(X0, X1 + 1), range(Y0, Y1 + 1)
    with ThreadPoolExecutor(8) as pool:
        tiles = dict(zip([(x, y) for y in ys for x in xs], pool.map(tile, [(x, y) for y in ys for x in xs])))
    return np.block([[tiles[x, y] for x in xs] for y in ys]).clip(0)


def main() -> None:
    setup_logging()
    dem = elevation_grid()
    span = 2 * HALF / 2**Z
    px = span / 256 * 0.79                       # true ground size near 37.5N
    dy, dx = np.gradient(gaussian_filter(dem, 0.8), px)
    slope, aspect = np.arctan(3.0 * np.hypot(dx, dy)), np.arctan2(-dx, dy)
    shade = np.sin(np.pi / 4) * np.cos(slope) + np.cos(np.pi / 4) * np.sin(slope) * np.cos(np.radians(315) - aspect)
    shade = np.clip(shade, 0, 1)
    ca = gpd.read_file(find("cb_state", "cb_2024_us_state_500k.shp"))
    geom = ca[ca.STUSPS == "CA"].to_crs(3857).geometry.iloc[0]
    left, top = -HALF + X0 * span, HALF - Y0 * span
    mask = Image.new("L", (dem.shape[1], dem.shape[0]))
    draw = ImageDraw.Draw(mask)
    for poly in geom.geoms:
        for ring, fill in [(poly.exterior, 255), *[(r, 0) for r in poly.interiors]]:
            draw.polygon([((x - left) / span * 256, (top - y) / span * 256) for x, y in ring.coords], fill=fill)
    flat = np.sin(np.pi / 4)
    grey = (34 + 190 * (shade - flat) + 14 * np.clip(dem / 3000, 0, 1)).clip(6, 150).astype(np.uint8)
    img = np.dstack([grey, (grey * 1.04).clip(0, 255).astype(np.uint8), (grey * 1.18).clip(0, 255).astype(np.uint8), np.asarray(mask)])
    PUBLIC.mkdir(parents=True, exist_ok=True)
    Image.fromarray(img, "RGBA").save(PUBLIC / "hillshade.webp", quality=62, method=6)

    def lonlat(tx: int, ty: int) -> list[float]:
        return [tx / 2**Z * 360 - 180, float(np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * ty / 2**Z)))))]
    corners = [lonlat(X0, Y0), lonlat(X1 + 1, Y0), lonlat(X1 + 1, Y1 + 1), lonlat(X0, Y1 + 1)]
    (PUBLIC / "hillshade.json").write_text(json.dumps(corners))
    LOG.info("hillshade %s, %.0f KB", img.shape, (PUBLIC / "hillshade.webp").stat().st_size / 1e3)


if __name__ == "__main__":
    main()
