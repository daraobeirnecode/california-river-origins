"""Shared paths, constants and loaders for the pipeline."""
from __future__ import annotations

import logging
import warnings
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import geopandas as gpd
import pandas as pd
import pyogrio

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
WORK = ROOT / "data" / "work"
PUBLIC = ROOT / "public" / "data"
VPUS = ("18", "16", "15", "14")
ALBERS = "EPSG:5070"

# Source regions. Index = the origin code used in every output file.
ORIGINS: list[dict[str, object]] = [
    {"key": "sierra", "name": "Sierra Nevada", "color": "#4cc3ff", "l3": ["5"]},
    {"key": "cascades", "name": "Cascades & Modoc", "color": "#b07cff", "l3": ["4", "9"]},
    {"key": "klamath", "name": "Klamath Mountains", "color": "#2fe39b", "l3": ["78"]},
    {"key": "coast", "name": "Coast Range", "color": "#ff7a45", "l3": ["1", "6"]},
    {"key": "socal", "name": "Southern California", "color": "#ff4f8b", "l3": ["8", "85"]},
    {"key": "valley", "name": "Central Valley", "color": "#ffd84a", "l3": ["7"]},
    {"key": "desert", "name": "Mojave & Sonoran Deserts", "color": "#e8b98a", "l3": ["14", "81"]},
    {"key": "basin", "name": "Great Basin", "color": "#8fa6ff", "l3": ["13", "80"]},
    # Everything else inside VPU 14/15 lies outside California.
    {"key": "colorado", "name": "Upper Colorado (out of state)", "color": "#ff5a4f", "l3": []},
]
ORIGIN_KEYS = [str(o["key"]) for o in ORIGINS]
ORIGIN_NAMES = [str(o["name"]) for o in ORIGINS]

DESTINATIONS = [
    "SF Bay via the Delta",
    "Pacific Ocean",
    "Tulare / Closed Basin",
    "Salton Sea",
    "Colorado River / Gulf",
    "Great Basin Sinks",
]

# Waterbodies that NHDPlus V2.1 leaves unnamed, by COMID.
LAKE_NAMES = {12076080: "Lake Oroville"}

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


def read_all(kind: str, name: str, geometry: bool = False, vpus: tuple[str, ...] = VPUS) -> pd.DataFrame:
    """Read one NHDPlus table for several VPUs in parallel and concatenate it."""
    with ThreadPoolExecutor(len(vpus)) as pool:
        parts = list(pool.map(lambda v: read(f"nhd{v}_{kind}", name, geometry).assign(VPU=v), vpus))
    return pd.concat(parts, ignore_index=True)
