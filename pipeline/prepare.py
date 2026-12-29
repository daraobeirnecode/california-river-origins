"""Step 2: join NHDPlus flowlines with VAA topology and tag each with its source region.

Outputs data/work/reaches.parquet (all four VPUs, no geometry) and
data/work/ca_lines.parquet (geometry clipped to the TIGER California boundary).
"""
from __future__ import annotations

import json
import logging

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely

from common import ALBERS, CANAL_TYPES, ORIGIN_KEYS, ORIGINS, RAW, WORK, find, read_all, setup_logging

LOG = logging.getLogger("prepare")
VAA = ["COMID", "STREAMORDE", "FROMNODE", "TONODE", "HYDROSEQ", "DNHYDROSEQ", "LEVELPATHI", "TERMINALPA",
       "DIVERGENCE", "STARTFLAG", "TERMINALFL", "AREASQKM", "TOTDASQKM", "DIVDASQKM", "PATHLENGTH"]


def tag_regions(lines: gpd.GeoDataFrame) -> np.ndarray:
    """Return an (n, 9) matrix with the share of each line lying in each source region.

    Every line is sampled at five evenly spaced points; each point takes the
    Level III ecoregion that contains it. Codes not listed in ORIGINS are
    out-of-state: Colorado basin for VPU 14/15, Great Basin otherwise.
    """
    eco = gpd.read_file(find("eco_l3", "us_eco_l3.shp"))[["US_L3CODE", "geometry"]].to_crs(ALBERS)
    code_to_origin = {c: i for i, o in enumerate(ORIGINS) for c in o["l3"]}  # type: ignore[union-attr]
    eco = eco.explode(index_parts=False, ignore_index=True)
    # Cut the few huge ecoregion polygons into 100 km squares: 10-50x faster lookups.
    x0, y0, x1, y1 = lines.total_bounds
    size = 100_000.0
    grid = [shapely.box(x, y, x + size, y + size) for x in np.arange(x0, x1, size) for y in np.arange(y0, y1, size)]
    cells = gpd.GeoDataFrame(geometry=grid, crs=ALBERS)
    eco = gpd.overlay(eco, cells, how="intersection", keep_geom_type=True)
    tree = shapely.STRtree(eco.geometry.values)
    codes = eco.US_L3CODE.values

    fallback = np.where(lines.VPU.isin(["14", "15"]), ORIGIN_KEYS.index("colorado"), ORIGIN_KEYS.index("basin"))
    fallback = np.where(lines.VPU == "18", -1, fallback)
    share = np.zeros((len(lines), len(ORIGINS)), dtype=np.float64)
    geom = lines.geometry.values
    for frac in (0.1, 0.3, 0.5, 0.7, 0.9):
        pts = shapely.line_interpolate_point(shapely.get_geometry(geom, 0), frac, normalized=True)
        pi, ei = tree.query(pts, predicate="intersects")
        region = np.full(len(lines), -2)
        region[pi] = [code_to_origin.get(c, -1) for c in codes[ei]]
        # Offshore points or points in Mexico: nearest ecoregion.
        miss = np.flatnonzero(region == -2)
        if len(miss):
            region[miss] = [code_to_origin.get(c, -1) for c in codes[tree.nearest(pts[miss])]]
        region = np.where(region == -1, fallback, region)
        ok = region >= 0
        np.add.at(share, (np.flatnonzero(ok), region[ok]), 0.2)
    empty = share.sum(1) == 0
    if empty.any():
        LOG.warning("%d VPU 18 lines in unlisted ecoregions, set to Cascades & Modoc", empty.sum())
        share[empty, ORIGIN_KEYS.index("cascades")] = 1
    return share / share.sum(1, keepdims=True)


def main() -> None:
    setup_logging()
    WORK.mkdir(parents=True, exist_ok=True)
    lines = read_all("NHDSnapshot", "NHDFlowline.shp", geometry=True)
    lines = gpd.GeoDataFrame(lines[["COMID", "GNIS_NAME", "LENGTHKM", "REACHCODE", "FTYPE", "FCODE", "WBAREACOMI", "VPU", "geometry"]])
    lines["geometry"] = shapely.force_2d(lines.geometry.values)
    counts = {"downloaded": lines.groupby("VPU").FTYPE.value_counts().unstack(fill_value=0).to_dict("index")}
    vaa = read_all("NHDPlusAttributes", "PlusFlowlineVAA.dbf")[VAA]
    LOG.info("%d flowlines, %d with topology", len(lines), len(vaa))
    lines = lines.drop_duplicates("COMID").merge(vaa, on="COMID", how="left")
    lines["net"] = lines.HYDROSEQ.notna()

    lines = lines.set_crs("EPSG:4269", allow_override=True).to_crs(ALBERS)
    share = tag_regions(lines)
    for i, key in enumerate(ORIGIN_KEYS):
        lines[f"loc_{key}"] = share[:, i]
    mid = shapely.line_interpolate_point(shapely.get_geometry(lines.geometry.values, 0), 0.5, normalized=True)
    lines["mx"], lines["my"] = shapely.get_x(mid), shapely.get_y(mid)

    states = gpd.read_file(find("tiger_state", "tl_2024_us_state.shp"))
    ca = states[states.STUSPS == "CA"].to_crs(ALBERS).geometry.iloc[0]
    shapely.prepare(ca)
    hit = shapely.intersects(ca, lines.geometry.values)
    inside = shapely.covers(ca, lines.geometry.values)
    sel = lines[hit & (lines.FTYPE != "Coastline")][["COMID", "geometry"]].copy()
    edge = ~inside[sel.index]
    LOG.info("%d flowlines touch CA, %d cross the border", len(sel), edge.sum())
    g = sel.geometry.values.copy()
    g[edge] = shapely.intersection(g[edge], ca)
    sel["geometry"] = g
    sel = sel[shapely.length(sel.geometry.values) > 1]
    sel["km"] = shapely.length(sel.geometry.values) / 1000
    lines["in_ca"] = lines.COMID.isin(sel.COMID)
    counts["kept_ca"] = lines[lines.in_ca].FTYPE.value_counts().to_dict()
    (WORK / "counts_prepare.json").write_text(json.dumps(counts, indent=1))
    lines.drop(columns="geometry").to_parquet(WORK / "reaches.parquet")
    # Natural network geometry for every VPU: needed to snap out-of-state dams.
    lines.loc[lines.net & ~lines.FTYPE.isin([*CANAL_TYPES, "Coastline"]), ["COMID", "geometry"]].to_parquet(WORK / "net_lines.parquet")
    sel.to_parquet(WORK / "ca_lines.parquet")
    LOG.info("kept %d flowlines in CA: %s", len(sel), counts["kept_ca"])


if __name__ == "__main__":
    main()
