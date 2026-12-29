"""Step 4: mandatory checks on nine known rivers plus structural checks. Exits 1 on any failure."""
from __future__ import annotations

import json
import logging
import sys

import numpy as np
import pandas as pd

from common import DESTINATIONS, ORIGIN_KEYS, ORIGIN_NAMES, TOUR, WORK, setup_logging

LOG = logging.getLogger("validate")


def main() -> None:
    setup_logging()
    n = pd.read_parquet(WORK / "network.parquet")
    dams = pd.read_parquet(WORK / "dams.parquet")
    # Local source only: Delta water with a foothill share does flow through the Bay (1805).
    local = pd.read_parquet(WORK / "reaches.parquet", columns=["REACHCODE", "loc_foothills"])
    n = n[n.drawn].copy()
    n["dam_name"] = n.dam.map(dams.dam)
    n["near_name"] = n.dam_near.map(dams.dam)
    n["o"] = n.origin.map(lambda i: ORIGIN_KEYS[i])
    n["d"] = n.dest.map(lambda i: DESTINATIONS[i])
    rows: list[dict[str, object]] = []

    def river(name: str, huc4: str) -> pd.DataFrame:
        x = n[(n.name == name) & n.net & n.REACHCODE.str.startswith(huc4)]
        assert len(x), f"no reaches named {name} in HUC {huc4}"
        return x

    def below(x: pd.DataFrame, dam: str) -> pd.DataFrame:
        """Reaches of the same river from the dam's own reach downstream."""
        comid = dams.loc[dams.dam == dam, "COMID"].iloc[0]
        at = n.loc[n.COMID == comid, "HYDROSEQ"].iloc[0]
        return x[x.HYDROSEQ <= at]

    def east_side(x: pd.DataFrame, least: float) -> dict[str, pd.Series]:
        """Sierra Nevada plus Sierra foothills supply at least `least`, and Coast Range nothing, on every reach."""
        return {f"Sierra + foothills >= {least:.0%}": x.pct_sierra + x.pct_foothills >= least, "no Coast Range water": x.pct_coast < 0.005}

    def case(label: str, x: pd.DataFrame, tests: dict[str, pd.Series | bool]) -> None:
        """Every test must hold on every reach of the case."""
        failed = [k for k, v in tests.items() if not bool(np.all(v))]
        end = x.sort_values("HYDROSEQ").iloc[0]
        pct = sorted(((float(end[f"pct_{k}"]), ORIGIN_NAMES[i]) for i, k in enumerate(ORIGIN_KEYS)), reverse=True)[:3]
        rows.append({"case": label, "pass": bool(len(x)) and not failed, "reaches": len(x), "failed": failed,
                     "origin": ", ".join(f"{name} {100 * p:.0f}%" for p, name in pct if p > 0.005),
                     "shares_pct": {ORIGIN_NAMES[i]: round(100 * float(end[f"pct_{k}"]), 2) for i, k in enumerate(ORIGIN_KEYS)},
                     "dams_by_reach": x.dam_name.fillna("not regulated").value_counts().to_dict(),
                     "nearest_dams_by_reach": x.near_name.fillna("not regulated").value_counts().to_dict(),
                     "controlled_pct": round(100 * float(end.controlled), 1),
                     "dam": end.dam_name if isinstance(end.dam_name, str) else None, "destination": end.d})

    x = below(river("American River", "1802"), "Folsom Dam")
    case("American River below Folsom Dam", x, {
        "regulated": x.regulated, "dam": x.dam_name == "Folsom Dam", "origin": x.o == "sierra", "dest": x.d == DESTINATIONS[0], **east_side(x, 0.95)})
    sac = river("Sacramento River", "1802")
    x = sac[~sac.index.isin(below(sac, "Shasta Dam").index)]
    case("Upper Sacramento River above Shasta Dam", x, {"origin": x.o.isin(["cascades", "klamath"])})
    x = river("Kern River", "1803")
    case("Kern River", x, {"origin": x.o == "sierra", "dest": x.d == DESTINATIONS[2], **east_side(x, 0.95)})
    x = river("Owens River", "1809")
    case("Owens River", x, {"origin": x.o.isin(["sierra", "basin"]), "dest": x.d == DESTINATIONS[5], "feeds LA Aqueduct": bool(x.feeds_laa.any())})
    x = river("Russian River", "1801")
    # EPA maps the valley above Ukiah as Level III 78, so the top reaches are honestly 'klamath'.
    # The river must be Coast Range at its mouth, over most of its length, and on every reach that
    # carries at least half of its final drainage area.
    x = x.sort_values("HYDROSEQ")
    coast = (x.o == "coast").values
    LOG.info("Russian River: %.0f%% of its length is Coast Range-dominant", 100 * x.LENGTHKM[coast].sum() / x.LENGTHKM.sum())
    case("Russian River", x, {
        "origin at mouth": bool(coast[0]), "origin over most of length": x.LENGTHKM[coast].sum() > 0.5 * x.LENGTHKM.sum(),
        "origin on lower river": coast[(x.area_km2 >= 0.5 * x.area_km2.max()).values], "dest": x.d == DESTINATIONS[1],
        "Coast Range >= 85% at mouth": x.pct_coast.iloc[0] >= 0.85, "no foothill water": x.pct_foothills == 0})
    x = below(pd.concat([river("Putah Creek", "1802"), river("South Fork Putah Creek", "1802")]), "Monticello Dam")
    case("Putah Creek below Monticello Dam", x, {
        "regulated": x.regulated, "dam": x.dam_name == "Monticello Dam", "origin": x.o == "coast",
        "Coast Range >= 95%": x.pct_coast >= 0.95, "no foothill water": x.pct_foothills == 0})
    # Three more dammed rivers that cross the foothills. The valley floor adds up to 17% of their area.
    for name, dam in (("Tuolumne River", "Don Pedro Main"), ("Stanislaus River", "New Melones Dam")):
        x = below(river(name, "1804"), dam)
        case(f"{name} below {dam.removesuffix(' Main').removesuffix(' Dam')}", x, {
            "regulated": x.regulated, "dam": x.dam_name == dam, "origin": x.o == "sierra", "dest": x.d == DESTINATIONS[0], **east_side(x, 0.8)})
    x = below(river("Mokelumne River", "1804"), "Camanche Main Dam")
    # The undammed Cosumnes River joins near the mouth and doubles the drainage area, so the last
    # reaches are honestly not regulated. Every reach above that confluence must be.
    joined = x.area_km2 >= dams.loc[dams.dam == "Camanche Main Dam", "area_km2"].iloc[0] + river("Cosumnes River", "1804").area_km2.max()
    case("Mokelumne River below Camanche", x, {
        "regulated above the Cosumnes": x.regulated | joined, "dam above the Cosumnes": (x.dam_name == "Camanche Main Dam") | joined,
        "most reaches above the Cosumnes": joined.mean() < 0.5, "origin": x.o == "sierra", "dest": x.d == DESTINATIONS[0], **east_side(x, 0.8)})

    big = ["Folsom Dam", "Shasta Dam", "Oroville Dam", "Monticello Dam", "Trinity Dam", "New Melones Dam", "Don Pedro Main",
           "Pine Flat Dam", "Friant Dam", "Isabella Dam", "Exchequer Main Dam", "Hoover Dam"]
    missing = [b for b in big if not dams[(dams.dam == b) & dams.reach.notna()].shape[0]]
    pct = n[[f"pct_{k}" for k in ORIGIN_KEYS]].sum(axis=1)
    extra = {
        "12 major dams snapped": not missing,
        "origin shares sum to 1": bool(np.allclose(pct, 1, atol=1e-6)),
        "every reach has origin and destination": bool(n.origin.between(0, len(ORIGIN_KEYS) - 1).all() and n.dest.between(0, len(DESTINATIONS) - 1).all()),
        "every regulated reach names a dam": bool((n.dam[n.regulated] >= 0).all()),
        "Feather River below Oroville names Oroville Dam": bool((below(river("Feather River", "1802"), "Oroville Dam").dam_name == "Oroville Dam").all()),
        "no foothill source inside coastal basins": bool((local.loc_foothills[local.REACHCODE.str[:4].isin(["1801", "1805", "1806", "1807"])] == 0).all()),
        "tour reaches have the expected river and dam": all(
            len(r := n[n.COMID == comid]) == 1 and r["name"].iloc[0] == name and (r.dam_name.iloc[0] if isinstance(r.dam_name.iloc[0], str) else None) == dam
            for stop in TOUR for comid, name, dam in stop["reaches"]),
        "trace ids are contiguous": bool((np.sort(n.id.values) == np.arange(len(n))).all()),
    }
    for r in rows:
        LOG.info("%s  %-42s n=%-4d %s | %s | %s %s", "PASS" if r["pass"] else "FAIL", r["case"], r["reaches"], r["origin"], r["dam"], r["destination"], r["failed"] or "")
    for k, v in extra.items():
        LOG.info("%s  %s", "PASS" if v else "FAIL", k)
    (WORK / "validation.json").write_text(json.dumps({"cases": rows, "structural": extra}, indent=1))
    if missing or not all(r["pass"] for r in rows) or not all(extra.values()):
        LOG.error("validation failed %s", missing)
        sys.exit(1)
    LOG.info("all %d river cases and %d structural checks passed", len(rows), len(extra))


if __name__ == "__main__":
    main()
