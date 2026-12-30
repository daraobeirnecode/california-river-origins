"""Facts the app's flow animation cannot derive from trace.bin, stored as `flow` in meta.json.

inflow  [trace id, km]: reaches that are not a source although no drawn reach leads into them, with the longest distance
        from a source. Either the river crosses the state line, or it goes on below a canal that interrupts it (same
        NHDPlus LevelPathI). Only the timing of the intro uses this; no drainage is routed through a canal.
uphill  trace ids of streams without NHDPlus topology that are digitized uphill. The app plays them the other way round.

`export.py` calls flow_facts(). Run this file on its own to refresh only the `flow` field of an existing meta.json.
"""
from __future__ import annotations

import json
import logging

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely
from scipy.ndimage import map_coordinates

from common import ALBERS, PUBLIC, WORK, setup_logging
from hillshade import X0, Y0, elevation_grid, to_tile
from network import fill_names, route

LOG = logging.getLogger("flow")
UPHILL_M = 30   # a rise that the ~480 m elevation grid cannot get wrong often: 0.9% of the connected reaches exceed it


def source_distance(n: pd.DataFrame) -> tuple[np.ndarray, np.ndarray]:
    """Longest path in km from a source to the start of each reach, for the whole network, and whether that path arrives through a drawn reach."""
    nodes, inv = np.unique(np.concatenate([n.FROMNODE.values, n.TONODE.values]), return_inverse=True)
    frm, to = inv[: len(n)], inv[len(n):]
    at, via_drawn = np.zeros(len(nodes)), np.ones(len(nodes), bool)
    start, ok = np.zeros(len(n)), np.ones(len(n), bool)
    blocked, km, drawn = n.blocked.values, n.LENGTHKM.values, n.drawn.values
    path, stem = n.LEVELPATHI.values, {}
    for i in range(len(n)):   # route() sorts upstream to downstream
        if blocked[i]:
            continue
        start[i], ok[i] = at[frm[i]], via_drawn[frm[i]]
        above = stem.get(path[i], 0.0)
        if above > start[i] + 0.1:
            start[i], ok[i] = above, False
        stem[path[i]] = max(above, start[i] + km[i])
        if start[i] + km[i] > at[to[i]]:
            at[to[i]], via_drawn[to[i]] = start[i] + km[i], drawn[i]
    return start, ok


def uphill_ids(d: pd.DataFrame, geom: np.ndarray) -> list[int]:
    """Unconnected streams whose last point lies clearly above their first."""
    iso = ~d.net.values.astype(bool)
    ends = [shapely.get_point(shapely.get_geometry(geom[iso], k), k) for k in (0, -1)]
    dem = elevation_grid()

    def height(points: np.ndarray) -> np.ndarray:
        ll = shapely.get_coordinates(gpd.GeoSeries(points, crs=ALBERS).to_crs(4326).values)
        tx, ty = to_tile(ll[:, 0], ll[:, 1])
        return map_coordinates(dem, [(ty - Y0) * 256 - 0.5, (tx - X0) * 256 - 0.5], order=1)

    first, last = map(height, ends)
    return [int(i) for i in d.id.values[iso][last - first > UPHILL_M]]


def flow_facts() -> dict[str, list]:
    net = pd.read_parquet(WORK / "network.parquet")
    lines = gpd.read_parquet(WORK / "ca_lines.parquet").set_index("COMID")
    d = net[net.drawn].sort_values("id")
    r = pd.read_parquet(WORK / "reaches.parquet")
    r["name"] = fill_names(r)
    n, _ = route(r)
    ids = net[net.drawn].set_index("COMID").id
    n["id"] = ids.reindex(n.COMID).fillna(-1).astype(int).values
    n["drawn"] = n.id >= 0
    start, ok = source_distance(n)
    pick = np.flatnonzero(n.drawn.values & ~ok & (start > 0))
    inflow = sorted([int(n.id.iloc[i]), round(float(start[i]), 1)] for i in pick)
    uphill = uphill_ids(d, lines.geometry.reindex(d.COMID).values)
    LOG.info("%d reaches that go on from outside the drawn network (longest %.0f km), %d unconnected streams digitized uphill",
             len(inflow), max(km for _, km in inflow), len(uphill))
    return {"inflow": inflow, "uphill": uphill}


if __name__ == "__main__":
    setup_logging()
    path = PUBLIC / "meta.json"
    meta = json.loads(path.read_text(encoding="utf8"))
    meta["flow"] = flow_facts()
    path.write_text(json.dumps(meta, separators=(",", ":"), ensure_ascii=False), encoding="utf8")
