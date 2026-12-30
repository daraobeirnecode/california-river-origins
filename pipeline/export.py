"""Step 5: write everything the web app ships (public/data/).

ca-rivers.pmtiles   layers: rivers, canals, lakes (tippecanoe, run in WSL)
trace.bin           gzip-compressed column table, one row per drawn reach, row number = trace id
meta.json           names, dams, side-channel links, statistics, tour stops, flow facts
overlay.geojson     California silhouette, four key aqueducts, reservoir label points
"""
from __future__ import annotations

import gzip
import json
import logging
import shutil
import subprocess
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely
from scipy.spatial import ConvexHull

from common import ALBERS, CANAL_TYPES, DESTINATIONS, ORIGIN_KEYS, ORIGIN_ORDER, ORIGINS, PUBLIC, TOUR, WORK, find, read_lakes, setup_logging
from flow import flow_facts
from hillshade import X0, Y0, elevation_grid, to_tile

LOG = logging.getLogger("export")
TIPPECANOE = "$HOME/ca-rivers-tools/mm/envs/tip/bin/tippecanoe"
AQUEDUCTS = {"California Aqueduct": "California Aqueduct", "Delta-Mendota Canal": "Delta-Mendota Canal",
             "Los Angeles Aqueduct": "Los Angeles Aqueduct", "All American Canal": "All-American Canal"}
# Label anchors (lon, lat, smallest zoom), moved to the nearest point on the aqueduct.
AQUEDUCT_LABELS = {
    "California Aqueduct": [(-120.15, 36.1, 4), (-118.0, 34.55, 7), (-120.95, 37.0, 8), (-119.2, 35.05, 7.5)],
    "Delta-Mendota Canal": [(-121.15, 37.38, 5), (-120.6, 36.9, 8)],
    "Los Angeles Aqueduct": [(-117.95, 35.75, 4), (-118.3, 34.85, 7), (-118.15, 36.75, 8)],
    "All-American Canal": [(-115.05, 32.7, 4), (-114.75, 32.76, 8)],
}
MIN_LAKE_KM2 = 0.4
# (label, GNIS name in NHDWaterbody, smallest zoom at which it is labelled)
LAKES: list[tuple[str, str, float]] = [
    ("Shasta Lake", "Shasta Lake", 5.6), ("Lake Oroville", "Lake Oroville", 5.6), ("Lake Tahoe", "Lake Tahoe", 5.2),
    ("Mono Lake", "Mono Lake", 5.6), ("Salton Sea", "Salton Sea", 5.2), ("Trinity Lake", "Trinity Lake", 6.6),
    ("Clear Lake", "Clear Lake", 6.4), ("Lake Berryessa", "Lake Berryessa", 6.4), ("Folsom Lake", "Folsom Lake", 6.6),
    ("Lake Almanor", "Lake Almanor", 6.6), ("New Melones Lake", "New Melones Lake", 7.0), ("Don Pedro Reservoir", "Don Pedro Reservoir", 7.0),
    ("Lake McClure", "Lake McClure", 7.4), ("Millerton Lake", "Millerton Lake", 7.0), ("Pine Flat Lake", "Pine Flat Lake", 6.8),
    ("Lake Isabella", "Isabella Lake", 6.4), ("San Luis Reservoir", "San Luis Reservoir", 6.4), ("Castaic Lake", "Castaic Lake", 7.0),
    ("Lake Sonoma", "Lake Sonoma", 7.4), ("Lake Crowley", "Lake Crowley", 7.4),
    ("Hetch Hetchy", "Hetch Hetchy Reservoir", 7.6), ("Eagle Lake", "Eagle Lake", 7.0), ("Goose Lake", "Goose Lake", 6.8),
    ("Camanche Reservoir", "Camanche Reservoir", 8.0), ("Lake Nacimiento", "Lake Nacimiento", 7.6), ("Lake Cachuma", "Lake Cachuma", 7.6),
    ("New Bullards Bar", "New Bullards Bar Reservoir", 7.8), ("Whiskeytown Lake", "Whiskeytown Lake", 8.0), ("Lake Havasu", "Lake Havasu", 7.0),
]


def write_geojsonl(path: Path, lon_lat: np.ndarray, props: list[dict[str, object]], ids: np.ndarray | None = None) -> None:
    """Write newline-delimited GeoJSON for tippecanoe."""
    geo = shapely.to_geojson(lon_lat)
    with path.open("w", encoding="utf8", newline="\n") as fh:
        for i, (g, p) in enumerate(zip(geo, props)):
            head = f'"id":{int(ids[i])},' if ids is not None else ""
            fh.write(f'{{"type":"Feature",{head}"properties":{json.dumps(p)},"geometry":{g}}}\n')


def to_ll(geom: np.ndarray | gpd.GeoSeries) -> np.ndarray:
    """Albers metres to lon/lat rounded to ~1 m."""
    return shapely.set_precision(gpd.GeoSeries(geom, crs=ALBERS).to_crs(4326).values, 1e-5, mode="pointwise")


def upstream_ids(start: int, size: np.ndarray, links: np.ndarray) -> np.ndarray:
    """Every trace id upstream of a reach. Mirrors TraceTable.upstream() in src/trace.ts."""
    seen = np.zeros(len(size), bool)
    queue = [(start, start + int(size[start]))]
    while queue:
        a, b = queue.pop()
        if seen[a:b].all():
            continue
        seen[a:b] = True
        queue += [(int(p), int(q)) for _, p, q in links[(links[:, 0] >= a) & (links[:, 0] < b)]]
    return np.flatnonzero(seen)


def outline(geom: np.ndarray) -> list[list[float]]:
    """Convex hull of lon/lat geometries, used by the app to fit the camera."""
    hull = shapely.convex_hull(shapely.multipoints(shapely.get_coordinates(geom))).simplify(0.01)
    return np.round(shapely.get_coordinates(hull)[:-1], 3).tolist()


def frame(geom: np.ndarray, dem: np.ndarray) -> list[list[float]]:
    """3D convex hull (lon, lat, metres) of lines on the ground. Whatever the camera angle, it bounds the lines on screen."""
    ll = np.unique(np.round(shapely.get_coordinates(geom), 3), axis=0)
    tx, ty = to_tile(ll[:, 0], ll[:, 1])
    row, col = ((ty - Y0) * 256).astype(int), ((tx - X0) * 256).astype(int)
    m = np.round(dem[row, col] / 20) * 20
    hull = ConvexHull(np.column_stack([tx, ty, m / 5000]))
    return [[float(x), float(y), int(z)] for (x, y), z in zip(ll[hull.vertices], m[hull.vertices])]


def lakes_layer(ca: shapely.Geometry) -> tuple[gpd.GeoDataFrame, list[dict[str, object]]]:
    """Reservoirs and lakes in California plus label points for the major ones."""
    w = read_lakes()
    w = w[w.AREASQKM >= MIN_LAKE_KM2].copy()
    w["geometry"] = shapely.make_valid(shapely.force_2d(w.geometry.values))
    w = w[shapely.intersects(ca, w.geometry.values)].copy()
    # NHD V2.1 codes the Salton Sea and some reservoirs in several pieces: label the largest one.
    labels, missing = [], []
    for label, gnis, zoom in LAKES:
        hit = w[w.GNIS_NAME == gnis].nlargest(1, "AREASQKM")
        if hit.empty:
            missing.append(label)
            continue
        p = to_ll(hit.geometry.representative_point())[0]
        labels.append({"type": "Feature", "properties": {"kind": "lake", "name": label, "z": zoom, "km2": round(float(hit.AREASQKM.iloc[0]), 1)},
                       "geometry": json.loads(shapely.to_geojson(p))})
    # Built 1995-2002, after the source mapping: label only, at the NID dam location.
    dams = pd.read_parquet(WORK / "dams.parquet")
    dvl = dams[dams.dam == "Diamond Valley Lake"].iloc[0]
    labels.append({"type": "Feature", "properties": {"kind": "lake", "name": "Diamond Valley Lake", "z": 7.2, "km2": None},
                   "geometry": {"type": "Point", "coordinates": [round(float(dvl.Longitude), 5), round(float(dvl.Latitude), 5)]}})
    LOG.info("%d lakes, %d labels, not in NHDWaterbody by name: %s", len(w), len(labels), missing)
    return w, labels


def main() -> None:
    setup_logging()
    PUBLIC.mkdir(parents=True, exist_ok=True)
    n = pd.read_parquet(WORK / "network.parquet")
    lines = gpd.read_parquet(WORK / "ca_lines.parquet").set_index("COMID")
    dams = pd.read_parquet(WORK / "dams.parquet")
    n["km"] = lines.km.reindex(n.COMID).values
    d = n[n.drawn].sort_values("id").reset_index(drop=True)
    order = d.STREAMORDE.fillna(1).clip(1, 10).astype(int)

    states = gpd.read_file(find("tiger_state", "tl_2024_us_state.shp"))
    ca = states[states.STUSPS == "CA"].to_crs(ALBERS).geometry.iloc[0]
    shapely.prepare(ca)

    # --- tiles
    geom = to_ll(lines.geometry.reindex(d.COMID).values)
    props = [{"o": int(o), "s": int(s), "r": int(r)} for o, s, r in zip(d.origin, order, d.regulated)]
    write_geojsonl(WORK / "rivers.geojsonl", geom, props, d.id.values + 1)
    c = n[n.in_ca & ~n.drawn & n.FTYPE.isin(CANAL_TYPES)]
    write_geojsonl(WORK / "canals.geojsonl", to_ll(lines.geometry.reindex(c.COMID).values),
                   [{"p": int(t == "Pipeline"), "n": int(isinstance(x, str))} for t, x in zip(c.FTYPE, c.name)])
    lakes, features = lakes_layer(ca)
    write_geojsonl(WORK / "lakes.geojsonl", to_ll(lakes.geometry), [{"a": round(float(a), 1)} for a in lakes.AREASQKM])
    LOG.info("running tippecanoe")
    script = (
        f"set -e; T=$(mktemp -d); {TIPPECANOE} -q -f -o $T/out.pmtiles -Z4 -z11 --no-feature-limit --no-tile-size-limit "
        "--simplification=3 --no-tiny-polygon-reduction --buffer=4 "
        """-j '{"rivers":["any",[">=","$zoom",5],[">=","s",2]],"canals":["any",[">=","$zoom",7],["==","n",1]]}' """
        "-n 'California river origins' -A 'USGS NHDPlus V2.1, USACE NID, EPA Level III Ecoregions' "
        "-L rivers:rivers.geojsonl -L canals:canals.geojsonl -L lakes:lakes.geojsonl; "
        "cp $T/out.pmtiles ../../public/data/ca-rivers.pmtiles; rm -r $T"
    )
    (WORK / "tiles.sh").write_text(script, newline="\n")
    cmd = ["wsl", "-d", "Ubuntu", "--", "bash", "tiles.sh"] if shutil.which("wsl") else ["bash", "tiles.sh"]
    subprocess.run(cmd, cwd=WORK, check=True)

    # --- offline lookup table (little-endian columns, widest types first)
    names = sorted({x for x in d.name.dropna()})
    name_id = {x: i + 1 for i, x in enumerate(names)}
    used = sorted({int(x) for x in pd.concat([d.dam, d.dam_near]) if x >= 0})
    dam_id = {x: i for i, x in enumerate(used)}
    pct = np.rint(d[[f"pct_{k}" for k in ORIGIN_KEYS]].values * 200).astype(np.uint8)   # half-percent steps
    flags = d.regulated * 1 + d.mixed * 2 + d.feeds_laa * 4 + d.net * 8 + d.channelized * 16
    bay = d.REACHCODE.str[:4].eq("1805") & (d.dest == 1)
    flags = flags + bay * 32
    cols: list[tuple[str, np.ndarray]] = [
        ("comid", d.COMID.values.astype("<u4")), ("size", d["size"].values.astype("<u4")),
        ("area", d.area_km2.fillna(-1).values.astype("<f4")),
        ("name", d.name.map(name_id).fillna(0).values.astype("<u2")),
        ("dam", d.dam.map(dam_id).fillna(-1).values.astype("<i2")), ("near", d.dam_near.map(dam_id).fillna(-1).values.astype("<i2")),
        ("km", (d.km * 100).clip(0, 65535).round().values.astype("<u2")),
        ("order", order.values.astype("u1")), ("dest", d.dest.values.astype("u1")), ("flags", flags.values.astype("u1")),
        ("controlled", np.rint(d.controlled.clip(0, 1) * 100).values.astype("u1")),
        *[(f"p{i}", pct[:, i]) for i in range(len(ORIGIN_KEYS))],
    ]
    raw = b"".join(a.tobytes() for _, a in cols)
    (PUBLIC / "trace.bin").write_bytes(gzip.compress(raw, 9, mtime=0))

    # River each dam sits on: the GNIS name of its snapped reach, else the river field in the NID.
    reach_name = n.drop_duplicates("COMID").set_index("COMID").name
    dams_out = []
    for i in used:
        x = dams.loc[i]
        clean = lambda v: " ".join(str(v).split()) if isinstance(v, str) else None  # noqa: E731
        dams_out.append([clean(x.dam), clean(x.reservoir), int(round(x.height_ft)) if x.height_ft == x.height_ft else None,
                         int(round(x.storage_af)) if x.storage_af == x.storage_af else None, None if pd.isna(x.year) else int(x.year),
                         round(float(x.Longitude), 4), round(float(x.Latitude), 4), clean(x.State),
                         clean(reach_name.get(x.COMID)) or clean(x.river)])
    share = d.groupby("origin").km.sum() / d.km.sum() * 100
    meta = {
        "count": len(d), "columns": [[k, a.dtype.str.lstrip("<|")] for k, a in cols], "km": round(float(d.km.sum())),
        "origins": [{"key": o["key"], "name": o["name"], "color": o["color"], "share": round(float(share.get(i, 0)), 2)} for i, o in enumerate(ORIGINS)],
        "originOrder": ORIGIN_ORDER,
        "destinations": DESTINATIONS, "regulatedKm": round(float(d.km[d.regulated].sum())),
        "names": names, "dams": dams_out, "links": np.load(WORK / "links.npy").tolist(),
    }
    # --- overlay
    shore = gpd.read_file(find("cb_state", "cb_2024_us_state_500k.shp"))
    shore = shore[shore.STUSPS == "CA"].to_crs(ALBERS).geometry.simplify(250).iloc[0]
    features.insert(0, {"type": "Feature", "properties": {"kind": "ca"}, "geometry": json.loads(shapely.to_geojson(to_ll([shore])[0]))})
    in_ca = n[n.in_ca & n.name.notna()]
    aqueducts: dict[str, shapely.Geometry] = {}
    for match, label in AQUEDUCTS.items():
        hit = in_ca[in_ca.name.str.contains(match, regex=False)]
        merged = shapely.line_merge(shapely.union_all(lines.geometry.loc[hit.COMID].values)).simplify(60)
        LOG.info("%s: %d segments, %.0f km", label, len(hit), merged.length / 1000)
        aqueducts[label] = to_ll([merged])[0]
        features.append({"type": "Feature", "properties": {"kind": "aqueduct", "name": label, "km": round(merged.length / 1000)},
                         "geometry": json.loads(shapely.to_geojson(to_ll([merged])[0]))})
        spots = gpd.GeoSeries([shapely.Point(x, y) for x, y, _ in AQUEDUCT_LABELS[label]], crs=4326).to_crs(ALBERS)
        for spot, (_, _, z) in zip(spots, AQUEDUCT_LABELS[label]):
            at = shapely.get_point(shapely.shortest_line(merged, spot), 0)
            features.append({"type": "Feature", "properties": {"kind": "aqueduct-label", "name": label, "z": z,
                                                               "anchor": "top-right" if label.startswith("All-") else "left"},
                             "geometry": json.loads(shapely.to_geojson(to_ll([at])[0]))})
    # --- guided tour: which reaches and aqueduct to light up, and the outline the camera fits.
    # The outline holds the whole trace. A long aqueduct may be framed in part and run off screen.
    row = {int(c): i for i, c in enumerate(d.COMID)}
    links = np.load(WORK / "links.npy")
    dem = elevation_grid()
    tour = []
    for stop in TOUR:
        # Exact shares: trace.bin rounds to half a percent, which can shift a whole-number caption by one.
        r = d.iloc[[row[c] for c, _, _ in stop["reaches"]]]
        mix = [round(float((r[f"pct_{k}"] * r.area_km2).sum() / r.area_km2.sum() * 100), 2) for k in ORIGIN_KEYS] if len(r) else []
        ids = [upstream_ids(row[c], d["size"].values, links) for c, _, _ in stop["reaches"]]
        lit = [geom[i] for i in ids]
        if "aqueduct" in stop:
            line = aqueducts[stop["aqueduct"]]
            if "aqueduct_frame_km" in stop:
                near = lines.geometry.loc[stop["reaches"][0][0]].buffer(stop["aqueduct_frame_km"] * 1000)
                line = shapely.intersection(line, to_ll([near])[0])
            lit.append(np.array([line]))
        tour.append({"key": stop["key"], "reaches": [c for c, _, _ in stop["reaches"]], "aqueduct": stop.get("aqueduct"), "mix": mix,
                     "outline": outline(np.concatenate(lit)), "frame": frame(np.concatenate(lit), dem)})
    meta["tour"] = tour
    meta["outline"] = outline(to_ll([shore]))
    meta["flow"] = flow_facts()
    (PUBLIC / "meta.json").write_text(json.dumps(meta, separators=(",", ":"), ensure_ascii=False), encoding="utf8")
    (PUBLIC / "overlay.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": features}, separators=(",", ":")))
    sizes = {p.name: p.stat().st_size for p in sorted(PUBLIC.iterdir())}
    (WORK / "payload.json").write_text(json.dumps(sizes, indent=1))
    LOG.info("payload %s", {k: f"{v / 1e6:.2f} MB" for k, v in sizes.items()})


if __name__ == "__main__":
    main()
