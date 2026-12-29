"""Step 3: deterministic network logic - origin shares, dam regulation, destinations, trace ids.

Reads the parquet files from prepare.py and writes data/work/network.parquet
(one row per NHDPlus reach), data/work/dams.parquet and data/work/network_stats.json.
"""
from __future__ import annotations

import json
import logging
import re

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely

from common import ALBERS, CANAL_TYPES, DESTINATIONS, ORIGIN_KEYS, RAW, WORK, read_lakes, setup_logging

LOG = logging.getLogger("network")

MINOR_SHARE = 0.01          # share of upstream area sent down each minor divergence
MIXED_BELOW = 0.65          # dominant share below this = mixed origin
REGULATED_AT = 0.5          # dam-controlled share of the drainage area
MIN_HEIGHT_FT, MIN_STORAGE_TALL, MIN_STORAGE = 50.0, 1_000.0, 10_000.0
SNAP_NEAR_M, SNAP_NAME_M = 500.0, 1_000.0
DAM_WEIGHT = 0.25           # a named dam must control >= 25% of a reach's controlled area
STATES = ["California", "Nevada", "Oregon", "Arizona", "Utah", "Colorado", "Wyoming", "New Mexico", "Idaho"]
RIVER_WORDS = re.compile(r"\b(?:River|Creek|Wash|Slough|Arroyo|Fork|Gulch|Canyon)\b")
AMERICAN_LEVELPATH = 10005155.0


# ---------------------------------------------------------------- topology
def fill_names(r: pd.DataFrame) -> pd.Series:
    """Fill missing GNIS names inside one river (typically lake centerlines).

    An unnamed reach gets a name only when the same name occurs both upstream
    and downstream of it on the same NHDPlus LevelPath. One override: NHDPlus
    V2.1 leaves the main stem American River unnamed below its North Fork.
    """
    d = r[r.net].sort_values("HYDROSEQ")
    down = d.groupby("LEVELPATHI").GNIS_NAME.ffill()
    up = d.groupby("LEVELPATHI").GNIS_NAME.bfill()
    name = d.GNIS_NAME.where(d.GNIS_NAME.notna(), down.where(down == up))
    amer = (d.LEVELPATHI == AMERICAN_LEVELPATH) & d.GNIS_NAME.isna()
    top = d[(d.LEVELPATHI == AMERICAN_LEVELPATH) & d.GNIS_NAME.notna()].HYDROSEQ.min()
    name[amer & (d.HYDROSEQ < top)] = "American River"
    return name.reindex(r.index).where(r.net, r.GNIS_NAME)


def route(r: pd.DataFrame) -> tuple[pd.DataFrame, np.ndarray]:
    """Sort reaches upstream to downstream and compute how each node splits its flow.

    Returns the sorted network and `frac`, the share of its FromNode's area each
    reach receives. Shares at a node always sum to 1, so area is conserved.
    Canals and pipelines receive nothing, except reaches that carry a GNIS river
    name (a natural river NHD codes as a ditch because it runs in a built channel).
    """
    n = r[r.net].sort_values("HYDROSEQ", ascending=False).reset_index(drop=True)
    canal = n.FTYPE.isin(CANAL_TYPES)
    n["channelized"] = canal & n.name.fillna("").str.contains(RIVER_WORDS)
    n["blocked"] = (canal & ~n.channelized) | (n.FTYPE == "Coastline")
    open_ = n[~n.blocked].copy()
    # Main outflow of a node: NHDPlus main path first, then the most downstream Hydroseq.
    open_["minor"] = open_.DIVERGENCE == 2
    main = open_.sort_values(["FROMNODE", "minor", "HYDROSEQ"]).drop_duplicates("FROMNODE").index
    count = open_.groupby("FROMNODE").size()
    frac = np.zeros(len(n))
    frac[open_.index] = MINOR_SHARE
    frac[main] = 1 - MINOR_SHARE * (count.loc[n.FROMNODE.iloc[main]].values - 1)
    n["is_main"] = False
    n.loc[main, "is_main"] = True
    return n, frac


def accumulate(n: pd.DataFrame, frac: np.ndarray, local: np.ndarray, dam: np.ndarray | None = None) -> np.ndarray:
    """Push area vectors downstream in topological order; dam reaches mark all their area as controlled.

    The last column of `local` is the dam-controlled part; the others are origin areas.
    """
    nodes, inv = np.unique(np.concatenate([n.FROMNODE.values, n.TONODE.values]), return_inverse=True)
    frm, to = inv[: len(n)], inv[len(n):]
    blocked = n.blocked.values
    at_node = np.zeros((len(nodes), local.shape[1]))
    done = np.zeros(len(nodes), bool)
    total = np.zeros_like(local)
    for i in range(len(n)):
        done[frm[i]] = True
        if blocked[i]:
            continue
        a = at_node[frm[i]] * frac[i] + local[i]
        if dam is not None and dam[i]:
            a[-1] = a[:-1].sum()
        total[i] = a
        if done[to[i]]:
            raise ValueError("network is not in topological order")
        at_node[to[i]] += a
    return total


def downstream_index(n: pd.DataFrame) -> np.ndarray:
    """Index of the next main reach downstream, or -1."""
    main = n[n.is_main]
    lookup = pd.Series(main.index.values, index=main.FROMNODE.values)
    dn = lookup.reindex(n.TONODE.values).fillna(-1).astype(int).to_numpy(copy=True)
    dn[n.blocked.values] = -1
    return dn


# ---------------------------------------------------------------- dams
def load_dams() -> tuple[gpd.GeoDataFrame, dict[str, int]]:
    """Read the NID, keep one main record per NID ID, and apply the size threshold."""
    d = pd.read_csv(RAW / "nid" / "nation.csv", skiprows=1, low_memory=False)
    d = d[d.State.isin(STATES)].rename(columns={
        "Dam Name": "dam", "Other Names": "other", "NID ID": "nid", "NID Height (Ft)": "height_ft",
        "NID Storage (Acre-Ft)": "storage_af", "Drainage Area (Sq Miles)": "da_sqmi",
        "River or Stream Name": "river", "Year Completed": "year"})
    stats = {"nid_ca_records": int((d.State == "California").sum())}
    d["assoc"] = d["Is Associated Structure?"] == "Yes"
    d = d.sort_values(["nid", "assoc", "height_ft"], ascending=[True, True, False]).drop_duplicates("nid")
    stats["nid_ca_dams"] = int((d.State == "California").sum())
    big = ((d.height_ft >= MIN_HEIGHT_FT) & (d.storage_af >= MIN_STORAGE_TALL)) | (d.storage_af >= MIN_STORAGE)
    d = d[big & d.Latitude.notna()]
    stats["ca_above_threshold"] = int((d.State == "California").sum())
    cols = ["dam", "other", "nid", "State", "height_ft", "storage_af", "da_sqmi", "river", "year", "Latitude", "Longitude"]
    g = gpd.GeoDataFrame(d[cols], geometry=gpd.points_from_xy(d.Longitude, d.Latitude), crs="EPSG:4326").to_crs(ALBERS)
    return g.reset_index(drop=True), stats


def norm(name: object) -> str:
    """River name reduced for matching; '' for unnamed, tributary ('Tr X') and off-stream ('X Os') sites."""
    s = re.sub(r"[^a-z ]", " ", str(name or "").lower())
    if re.search(r"\b(tr|trib|tributary|os|offstream|nan|none)\b", s):
        return ""
    s = re.sub(r"\bcr\b|\bcrk\b", "creek", re.sub(r"\brv\b", "river", s))
    return " ".join(s.split())


def snap_dams(dams: gpd.GeoDataFrame, n: pd.DataFrame, area: np.ndarray) -> pd.DataFrame:
    """Snap each dam to one natural reach.

    1. Same river name within 1,000 m: the reach with the largest drainage area
       among those within 100 m of the closest match (ignored when that area is
       more than 100x the NID drainage area: conduits named after a big river).
    2. Otherwise within 500 m: the largest drainage area not above 3x the NID
       drainage area. Without an NID drainage area: the nearest reach.
    3. Otherwise within 1,000 m: the largest reach whose drainage area is within
       a factor of 3 of the NID drainage area (Oroville Dam needs this).
    """
    lines = gpd.read_parquet(WORK / "net_lines.parquet")
    pos = pd.Series(n.index.values, index=n.COMID.values)
    keep = ~n.blocked.values[pos.loc[lines.COMID].values]
    lines = lines[keep]
    row = pos.loc[lines.COMID].values
    geom = lines.geometry.values
    tree = shapely.STRtree(geom)
    di, li = tree.query(dams.geometry.values, predicate="dwithin", distance=SNAP_NAME_M)
    c = pd.DataFrame({"d": di, "i": row[li], "dist": shapely.distance(dams.geometry.values[di], geom[li])})
    c["area"] = area[c.i]
    c["name"] = [norm(x) for x in n.name.values[c.i]]
    out = []
    for d, g in c.groupby("d"):
        rec = dams.iloc[d]
        river, da = norm(rec.river), (rec.da_sqmi or 0) * 2.58999
        hit = g[(g.name != "") & (g.name == river)]
        if da > 0:
            hit = hit[hit.area <= 100 * da]
        how = "name"
        if len(hit):
            hit = hit[hit.dist <= hit.dist.min() + 100].nlargest(1, "area")
        else:
            near = g[g.dist <= SNAP_NEAR_M]
            if da > 0:
                how, hit = "area", near[near.area <= 3 * da].nlargest(1, "area")
            else:
                how, hit = "nearest", near.nsmallest(1, "dist")
            if not len(hit) and da > 0:
                how, hit = "area-1km", g[g.area.between(da / 3, da * 3)].nlargest(1, "area")
        if len(hit):
            out.append((d, int(hit.i.iloc[0]), float(hit.dist.iloc[0]), how))
    s = pd.DataFrame(out, columns=["d", "reach", "snap_m", "snap_how"]).set_index("d")
    return dams.join(s)


def reservoir_names(dams: gpd.GeoDataFrame) -> list[str | None]:
    """Name of the largest named NHD waterbody within 600 m, else a lake-like NID alias."""
    w = read_lakes()
    w = w[w.GNIS_NAME.notna()]
    di, wi = shapely.STRtree(w.geometry.values).query(dams.geometry.values, predicate="dwithin", distance=600)
    best = pd.DataFrame({"d": di, "a": w.AREASQKM.values[wi], "n": w.GNIS_NAME.values[wi]}).sort_values("a").groupby("d").n.last()
    names: list[str | None] = []
    for i, other in enumerate(dams.other):
        alias = [p.strip() for p in str(other).split(";") if re.search(r"\b(Lake|Reservoir)\b", p)]
        names.append(alias[0].replace("Clair Engle Lake", "Trinity Lake") if alias else best.get(i))
    return names


def assign_dams(n: pd.DataFrame, dn: np.ndarray, area: np.ndarray, controlled: np.ndarray, dams: pd.DataFrame) -> tuple[np.ndarray, np.ndarray]:
    """For each reach pick the primary (largest storage) and nearest upstream dam.

    Only dams that control at least 25% of the reach's dam-controlled area are
    considered, so a big off-stream reservoir cannot claim a river it barely touches.
    """
    primary, nearest = np.full(len(n), -1), np.full(len(n), -1)
    snapped = dams[dams.reach.notna()].sort_values("storage_af")
    storage = dams.storage_af.fillna(0).values
    for d, reach in zip(snapped.index, snapped.reach.astype(int)):
        own, i = area[reach], reach
        while i >= 0:
            if own >= DAM_WEIGHT * controlled[i]:
                primary[i] = d                      # ascending storage: last write is the largest
                k = nearest[i]
                if k < 0 or dams.reach[k] <= reach:  # higher index = further downstream
                    nearest[i] = d if k < 0 or dams.reach[k] < reach or storage[d] > storage[k] else k
            i = dn[i]
    # Side channels and rivers fed by many small dams inherit from their largest controlled inflow.
    best_in: dict[float, tuple[float, int]] = {}
    for i, (f, t, b) in enumerate(zip(n.FROMNODE.values, n.TONODE.values, n.blocked.values)):
        if b:
            continue
        if primary[i] < 0 and controlled[i] > 0 and f in best_in:
            src = best_in[f][1]
            primary[i], nearest[i] = primary[src], nearest[src]
        if primary[i] >= 0 and controlled[i] > best_in.get(t, (0.0, -1))[0]:
            best_in[t] = (controlled[i], i)
    return primary, nearest


# ---------------------------------------------------------------- destinations
def dest_from_huc(huc8: str) -> int:
    """Destination of a watershed whose water ends inside subbasin `huc8`."""
    h4 = huc8[:4]
    if h4[:2] in ("14", "15"):
        return 4
    if h4[:2] == "16" or h4 in ("1808", "1809") or huc8 in ("18020001", "18100100"):
        return 5
    if h4 == "1810":
        return 3
    if h4 == "1803" or huc8 in ("18010204", "18010205", "18060003"):
        return 2
    return 0 if h4 in ("1802", "1804") else 1


def destinations(r: pd.DataFrame, n: pd.DataFrame, area: np.ndarray, dn: np.ndarray) -> pd.Series:
    """Classify each reach by the subbasin holding its NHDPlus terminal reach.

    Reaches without topology use their own subbasin. Paths that pass through the
    Sacramento/San Joaquin watershed end in 'SF Bay via the Delta'.
    """
    huc = pd.Series(n.REACHCODE.str[:8].values, index=n.HYDROSEQ.values)
    own = n.REACHCODE.str[:8]
    term = huc.reindex(n.TERMINALPA.values)
    term = term.where(term.notna(), own.values).values
    out = np.array([dest_from_huc(h) for h in term])
    h4 = own.str[:4].values
    own_dest = np.array([dest_from_huc(h) for h in own])
    # Terminal in the bay (1805): Delta water if it comes from HUC 1802/1804.
    out[np.isin(h4, ["1802", "1804"]) & (out == 1)] = 0
    coastal_closed = np.isin(own.values, ["18010204", "18010205"]) & (term != own.values)
    out[coastal_closed] = 1                                  # Lost River water that does reach the Klamath
    out[(h4 == "1803") & (out != 2)] = 2                     # Kings River flood path to the San Joaquin
    # Everything downstream of a Delta-bound reach is Delta-bound too (Suisun Bay stem).
    delta = (out == 0) & np.isin(h4, ["1802", "1804"])
    for i in range(len(n)):
        if delta[i] and dn[i] >= 0:
            delta[dn[i]] = True
    out[delta & (h4 != "1803")] = 0
    result = pd.Series(out, index=n.COMID.values)
    iso = r[~r.net]
    res = pd.concat([result, pd.Series([dest_from_huc(h) for h in iso.REACHCODE.str[:8].fillna("18")], index=iso.COMID.values)])
    LOG.info("terminal rule differs from own-subbasin rule on %d reaches", int((own_dest != out).sum()))
    return res


# ---------------------------------------------------------------- trace ids
def trace_ids(n: pd.DataFrame, dn: np.ndarray, drawn: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Number drawn reaches so that every upstream tree is one contiguous id range.

    Depth-first preorder on the main-path tree: upstream(x) = [id, id + size).
    Side channels additionally link to the range entering their FromNode.
    """
    size = drawn.astype(np.int64)
    for i in range(len(n)):
        if dn[i] >= 0:
            size[dn[i]] += size[i]
    start, nxt, cursor = np.zeros(len(n), np.int64), np.zeros(len(n), np.int64), 0
    for i in range(len(n) - 1, -1, -1):
        p = dn[i]
        if p >= 0:
            start[i], nxt[p] = nxt[p], nxt[p] + size[i]
        else:
            start[i], cursor = cursor, cursor + size[i]
        nxt[i] = start[i] + int(drawn[i])
    main = n[n.is_main]
    lookup = pd.Series(main.index.values, index=main.FROMNODE.values)
    side = np.flatnonzero(drawn & ~n.is_main.values & ~n.blocked.values)
    m = lookup.loc[n.FROMNODE.values[side]].values
    lo = start[m] + drawn[m]
    links = np.stack([start[side], lo, start[m] + size[m]], 1)
    return start, size, links[links[:, 2] > links[:, 1]]


def main() -> None:
    setup_logging()
    r = pd.read_parquet(WORK / "reaches.parquet")
    r["name"] = fill_names(r)
    n, frac = route(r)
    canal = n.FTYPE.isin(CANAL_TYPES)
    ca18 = n.VPU == "18"
    stats: dict[str, object] = {
        "network_reaches": len(n),
        "canal_reaches_in_topology_vpu18": int((canal & ca18).sum()),
        "canal_reaches_routed_as_rivers_vpu18": int((n.channelized & ca18).sum()),
        "canal_km_routed_as_rivers_vpu18": round(float(n.LENGTHKM[n.channelized & ca18].sum()), 1),
        "canal_reaches_blocked_vpu18": int((canal & ~n.channelized & ca18).sum()),
    }

    # Local area by origin. Reaches without a catchment get a token 0.001 km2 per km.
    km2 = np.where(n.AREASQKM > 0, n.AREASQKM, 1e-3 * n.LENGTHKM.clip(lower=0.01))
    stats["zero_area_reaches"] = int((~(n.AREASQKM > 0)).sum())
    local = np.zeros((len(n), len(ORIGIN_KEYS) + 1))
    local[:, :-1] = n[[f"loc_{k}" for k in ORIGIN_KEYS]].values * km2[:, None]
    first = accumulate(n, frac, local)
    area = first[:, :-1].sum(1)
    dn = downstream_index(n)

    # Conservation: whatever enters the open network must leave at reaches with no open outlet.
    has_out = n.TONODE.isin(n.FROMNODE[~n.blocked]).values
    leaving = area[~n.blocked.values & ~has_out].sum()
    entering = local[~n.blocked.values].sum()
    assert abs(leaving / entering - 1) < 1e-6, "area is not conserved"
    into_canal = ~n.blocked.values & ~has_out & n.TONODE.isin(n.FROMNODE[n.blocked & canal]).values & ca18.values
    stats["conservation_ratio"] = round(leaving / entering, 9)
    stats["natural_area_ending_at_canals_km2_vpu18"] = round(float(area[into_canal].sum()), 0)
    top = n[into_canal].assign(area=area[into_canal]).nlargest(12, "area")
    LOG.info("largest natural streams ending at a canal:\n%s", top[["COMID", "name", "REACHCODE", "area", "TOTDASQKM"]])

    dams, dam_stats = load_dams()
    dams = snap_dams(dams, n, area)
    dams["reservoir"] = reservoir_names(dams)
    ok = dams.reach.notna()
    dams.loc[ok, "area_km2"] = area[dams.reach[ok].astype(int)]
    dams.loc[ok, "COMID"] = n.COMID.values[dams.reach[ok].astype(int)]
    cal = dams[dams.State == "California"]
    dist = cal.snap_m.dropna()
    stats |= dam_stats | {
        "ca_snapped": int(cal.reach.notna().sum()), "ca_unmatched": int(cal.reach.isna().sum()),
        "ca_snap_how": cal.snap_how.value_counts().to_dict(),
        "snap_median_m": round(dist.median(), 1), "snap_p90_m": round(dist.quantile(0.9), 1), "snap_max_m": round(dist.max(), 1),
        "other_state_dams_snapped": int((dams.State != "California").to_numpy()[ok].sum()),
    }
    is_dam = np.zeros(len(n), bool)
    is_dam[dams.reach[ok].astype(int)] = True
    total = accumulate(n, frac, local, is_dam)
    controlled = total[:, -1]
    n["area_km2"] = area
    n["controlled"] = np.divide(controlled, area, out=np.zeros(len(n)), where=area > 0)
    n["regulated"] = n.controlled >= REGULATED_AT
    primary, nearest = assign_dams(n, dn, area, controlled, dams)
    n["dam"], n["dam_near"] = np.where(n.regulated, primary, -1), np.where(n.regulated, nearest, -1)
    share = np.divide(first[:, :-1], area[:, None], out=np.zeros((len(n), len(ORIGIN_KEYS))), where=area[:, None] > 0)
    for i, k in enumerate(ORIGIN_KEYS):
        n[f"pct_{k}"] = share[:, i]

    iso = r[~r.net].copy()
    iso["blocked"] = iso.FTYPE.isin([*CANAL_TYPES, "Coastline"])
    n["drawn"] = n.in_ca & ~n.blocked
    iso["drawn"] = iso.in_ca & ~iso.blocked
    start, size, links = trace_ids(n, dn, n.drawn.values)
    n["id"], n["size"] = np.where(n.drawn, start, -1), size
    first_free = int(n.drawn.sum())
    iso["id"] = -1
    iso.loc[iso.drawn, "id"] = np.arange(first_free, first_free + int(iso.drawn.sum()))
    iso["size"] = 1
    for k in ORIGIN_KEYS:
        iso[f"pct_{k}"] = iso[f"loc_{k}"]
    iso = iso.assign(area_km2=np.nan, controlled=0.0, regulated=False, dam=-1, dam_near=-1, channelized=False)

    # Streams that reach the Los Angeles Aqueduct inside the Mono/Owens subbasins.
    laa = n.name.fillna("").str.contains("Los Angeles Aqueduct") & n.blocked
    feeds = (n.TONODE.isin(n.FROMNODE[laa]) & n.REACHCODE.str[:8].isin(["18090102", "18090103"]) & ~n.blocked).to_numpy(copy=True)
    for i in range(len(n) - 1, -1, -1):
        if dn[i] >= 0 and feeds[dn[i]]:
            feeds[i] = True
    n["feeds_laa"], iso["feeds_laa"] = feeds, False

    dest = destinations(r, n, area, dn)
    out = pd.concat([n, iso], ignore_index=True)
    pct = out[[f"pct_{k}" for k in ORIGIN_KEYS]].values
    out["origin"] = pct.argmax(1)
    out["mixed"] = pct.max(1) < MIXED_BELOW
    out["dest"] = dest.reindex(out.COMID.values).astype(int).values
    ids = np.sort(out.id[out.drawn].values)
    assert (ids == np.arange(len(ids))).all(), "trace ids are not contiguous"
    keep = ["COMID", "id", "size", "name", "FTYPE", "FCODE", "REACHCODE", "VPU", "LENGTHKM", "STREAMORDE", "HYDROSEQ", "LEVELPATHI",
            "net", "in_ca", "drawn", "channelized", "area_km2", "TOTDASQKM", "PATHLENGTH", "origin", "mixed", "controlled", "regulated", "dam",
            "dam_near", "dest", "feeds_laa", "mx", "my", *[f"pct_{k}" for k in ORIGIN_KEYS]]
    out[keep].to_parquet(WORK / "network.parquet")
    np.save(WORK / "links.npy", links)
    dams.to_parquet(WORK / "dams.parquet")

    km = gpd.read_parquet(WORK / "ca_lines.parquet").set_index("COMID").km
    d = out[out.drawn].assign(km=lambda x: km.reindex(x.COMID).values)
    by = d.groupby("origin").km.sum() / d.km.sum() * 100
    stats |= {
        "drawn": len(d), "drawn_km": round(float(d.km.sum()), 0), "drawn_by_ftype": d.FTYPE.value_counts().to_dict(),
        "drawn_without_topology": int((~d.net).sum()),
        "canals_drawn": int((out.in_ca & ~out.drawn & out.FTYPE.isin(CANAL_TYPES)).sum()),
        "length_share_pct": {ORIGIN_KEYS[i]: round(float(v), 2) for i, v in by.items()},
        "regulated_reaches": int(d.regulated.sum()), "regulated_km": round(float(d.km[d.regulated].sum()), 0),
        "mixed_reaches": int(d.mixed.sum()),
        "dest_km": {DESTINATIONS[i]: round(float(v), 0) for i, v in d.groupby("dest").km.sum().items()},
        "side_channel_links": len(links),
    }
    (WORK / "network_stats.json").write_text(json.dumps(stats, indent=1))
    LOG.info("%s", json.dumps(stats, indent=1))


if __name__ == "__main__":
    main()
