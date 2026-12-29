"""Shared paths, constants and loaders for the pipeline."""
from __future__ import annotations

import logging
import warnings
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import pyogrio
import shapely

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
WORK = ROOT / "data" / "work"
PUBLIC = ROOT / "public" / "data"
VPUS = ("18", "16", "15", "14")
ALBERS = "EPSG:5070"

# Source regions. Index = the origin code used in every output file.
# "6E" and "6W" are the two sides of Level III ecoregion 6, cut by split_foothills().
ORIGINS: list[dict[str, object]] = [
    {"key": "sierra", "name": "Sierra Nevada", "color": "#4cc3ff", "l3": ["5"]},
    {"key": "foothills", "name": "Sierra foothills", "color": "#22a6a6", "l3": ["6E"]},
    {"key": "cascades", "name": "Cascades & Modoc", "color": "#b07cff", "l3": ["4", "9"]},
    {"key": "klamath", "name": "Klamath Mountains", "color": "#2fe39b", "l3": ["78"]},
    {"key": "coast", "name": "Coast Range", "color": "#ff7a45", "l3": ["1", "6W"]},
    {"key": "socal", "name": "Southern California", "color": "#ff4f8b", "l3": ["8", "85"]},
    {"key": "valley", "name": "Central Valley", "color": "#ffd84a", "l3": ["7"]},
    {"key": "desert", "name": "Mojave & Sonoran Deserts", "color": "#e8b98a", "l3": ["14", "81"]},
    {"key": "basin", "name": "Great Basin", "color": "#8fa6ff", "l3": ["13", "80"]},
    # Everything else inside VPU 14/15 lies outside California.
    {"key": "colorado", "name": "Upper Colorado (out of state)", "color": "#ff5a4f", "l3": []},
]
ORIGIN_KEYS = [str(o["key"]) for o in ORIGINS]
ORIGIN_NAMES = [str(o["name"]) for o in ORIGINS]
# Legend order in the app and the film, and the order in which the film draws the regions.
ORIGIN_ORDER = [ORIGIN_KEYS.index(k) for k in (
    "coast", "sierra", "foothills", "klamath", "cascades", "socal", "valley", "desert", "basin", "colorado")]

DESTINATIONS = [
    "SF Bay via the Delta",
    "Pacific Ocean",
    "Tulare / Closed Basin",
    "Salton Sea",
    "Colorado River / Gulf",
    "Great Basin Sinks",
]

# Waterbodies that NHDPlus V2.1 leaves unnamed, by COMID.
LAKE_NAMES = {12076080: "Lake Oroville", 120054083: "Shasta Lake", 120054084: "Shasta Lake", 120054085: "Shasta Lake"}

# Guided tour, in order. A stop lights up everything upstream of its reaches: (COMID, expected river
# name, expected controlling dam). validate.py checks both. "aqueduct" is a key aqueduct lit up as well;
# the camera fits all of it, or only the part within "aqueduct_frame_km" of the first reach.
TOUR: list[dict[str, object]] = [
    {"key": "shasta", "reaches": [(2782699, "Sacramento River", "Shasta Dam")]},
    {"key": "feather", "reaches": [(7968453, "Feather River", "Oroville Dam")]},
    {"key": "american", "reaches": [(15025029, "American River", "Folsom Dam")]},
    {"key": "delta", "reaches": [(15048261, "Sacramento River", "Shasta Dam"), (1889636, "San Joaquin River", "Don Pedro Main")]},
    {"key": "tuolumne", "reaches": [(17078813, "Tuolumne River", "Don Pedro Main")]},
    {"key": "kern", "reaches": [(17170112, "Kern River", "Isabella Dam")]},
    {"key": "owens", "reaches": [(20267099, "Owens River", "Long Valley")], "aqueduct": "Los Angeles Aqueduct", "aqueduct_frame_km": 25},
    {"key": "aqueduct", "reaches": [], "aqueduct": "California Aqueduct"},
    {"key": "colorado", "reaches": [(10005034, "Colorado River", "Hoover Dam")], "aqueduct": "All-American Canal"},
    {"key": "russian", "reaches": [(8272933, "Russian River", None)]},
]

CANAL_TYPES = ("CanalDitch", "Pipeline")


def setup_logging() -> None:
    """Uniform log format for every step."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    warnings.filterwarnings("ignore", message="Measured")


def find(folder: str, name: str) -> Path:
    """Locate exactly one extracted file by name below data/raw/<folder>."""
    hits = sorted((RAW / folder / "x").rglob(name))
    if len(hits) != 1:
        raise FileNotFoundError(f"expected one {name} in {folder}, found {len(hits)}")
    return hits[0]


def read(folder: str, name: str, geometry: bool = False) -> pd.DataFrame | gpd.GeoDataFrame:
    """Read a shapefile/dbf with upper-cased column names (they differ by VPU)."""
    df = pyogrio.read_dataframe(find(folder, name), read_geometry=geometry)
    return df.rename(columns={c: c.upper() for c in df.columns if c != "geometry"})


def read_lakes() -> gpd.GeoDataFrame:
    """Lakes and reservoirs of all VPUs in Albers, with LAKE_NAMES applied."""
    w = read_all("NHDSnapshot", "NHDWaterbody.shp", geometry=True)
    w = gpd.GeoDataFrame(w[w.FTYPE.isin(["LakePond", "Reservoir"])]).set_crs("EPSG:4269", allow_override=True).to_crs(ALBERS)
    w["GNIS_NAME"] = w.COMID.map(LAKE_NAMES).fillna(w.GNIS_NAME)
    return w


def valley_axis(valley: shapely.Polygon, step: float = 2_000.0, trend: float = 100_000.0, reach: float = 400_000.0) -> shapely.LineString:
    """Centre line of the Central Valley in Albers, north to south, extended past both ends.

    The valley is sliced every 2 km along the Albers y axis. Each slice gives the
    midpoint of its longest piece, so narrow side arms and islands do not pull the
    line. Beyond each tip the line continues straight along the trend of the
    nearest 100 km of valley.
    """
    x0, y0, x1, y1 = valley.bounds
    ys = np.arange(y1 - step / 2, y0, -step)
    slices = shapely.intersection(valley, [shapely.LineString([(x0 - 1, y), (x1 + 1, y)]) for y in ys])
    mids = []
    for piece in slices:
        parts = shapely.get_parts(piece)
        a, _, b, _ = parts[np.argmax(shapely.length(parts))].bounds
        mids.append((a + b) / 2)
    x = np.array(mids)

    def beyond(end: np.ndarray, y: float) -> tuple[float, float]:
        slope, base = np.polyfit(ys[end], x[end], 1)
        return float(slope * y + base), float(y)

    top, bottom = ys > y1 - trend, ys < y0 + trend
    return shapely.LineString([beyond(top, y1 + reach), beyond(top, y1), *zip(x, ys), beyond(bottom, y0), beyond(bottom, y0 - reach)])


def read_ecoregions() -> gpd.GeoDataFrame:
    """Level III ecoregions in Albers as single polygons, with 6 split into 6E and 6W.

    Ecoregion 6 is one ring around the Central Valley (7), so whole polygons
    cannot be sorted by side. The valley axis cuts the ring at both ends.
    """
    eco = gpd.read_file(find("eco_l3", "us_eco_l3.shp"))[["US_L3CODE", "geometry"]].to_crs(ALBERS)
    valley = max(shapely.get_parts(eco[eco.US_L3CODE == "7"].geometry.union_all()), key=lambda g: g.area)
    axis = shapely.get_coordinates(valley_axis(valley))
    far = axis[:, 0].max() + 2_000_000
    east = shapely.make_valid(shapely.Polygon([*axis, (far, axis[-1, 1]), (far, axis[0, 1])]))
    six = eco[eco.US_L3CODE == "6"]
    halves = [six.assign(US_L3CODE="6E", geometry=six.geometry.intersection(east)),
              six.assign(US_L3CODE="6W", geometry=six.geometry.difference(east))]
    eco = pd.concat([eco[eco.US_L3CODE != "6"], *halves]).explode(index_parts=False, ignore_index=True)
    return eco[(eco.geom_type == "Polygon") & ~eco.is_empty].reset_index(drop=True)


def read_all(kind: str, name: str, geometry: bool = False, vpus: tuple[str, ...] = VPUS) -> pd.DataFrame:
    """Read one NHDPlus table for several VPUs in parallel and concatenate it."""
    with ThreadPoolExecutor(len(vpus)) as pool:
        parts = list(pool.map(lambda v: read(f"nhd{v}_{kind}", name, geometry).assign(VPU=v), vpus))
    return pd.concat(parts, ignore_index=True)
