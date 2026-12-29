"""Step 1: download every raw dataset into data/raw/, one new directory per archive.

All URLs are the publishers' primary hosts. A manifest with byte size, SHA-256
and Last-Modified is written to data/raw_manifest.json (tracked in git).
"""
from __future__ import annotations

import hashlib
import json
import logging
import zipfile
from concurrent.futures import ProcessPoolExecutor
from datetime import date
from pathlib import Path

import py7zr
import requests

LOG = logging.getLogger("download")
ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
S3 = "https://dmap-data-commons-ow.s3.amazonaws.com/NHDPlusV21/Data"

NHD: dict[str, tuple[str, dict[str, str]]] = {
    # vpu: (prefix, {component: version})
    "18": ("NHDPlusCA/NHDPlusV21_CA_18", {"NHDSnapshot": "05", "NHDPlusAttributes": "08"}),
    "16": ("NHDPlusGB/NHDPlusV21_GB_16", {"NHDSnapshot": "06", "NHDPlusAttributes": "06"}),
    "15": ("NHDPlusCO/NHDPlus15/NHDPlusV21_CO_15", {"NHDSnapshot": "04", "NHDPlusAttributes": "09"}),
    "14": ("NHDPlusCO/NHDPlus14/NHDPlusV21_CO_14", {"NHDSnapshot": "07", "NHDPlusAttributes": "10"}),
}

SOURCES: dict[str, str] = {
    f"nhd{vpu}_{comp}": f"{S3}/{prefix}_{comp}_{ver}.7z"
    for vpu, (prefix, comps) in NHD.items()
    for comp, ver in comps.items()
} | {
    "nid": "https://nid.sec.usace.army.mil/api/nation/csv",
    "eco_l3": "https://dmap-prod-oms-edc.s3.us-east-1.amazonaws.com/ORD/Ecoregions/us/us_eco_l3.zip",
    "tiger_state": "https://www2.census.gov/geo/tiger/TIGER2024/STATE/tl_2024_us_state.zip",
    # Shoreline-clipped version of the same boundary, used only for the dark silhouette.
    "cb_state": "https://www2.census.gov/geo/tiger/GENZ2024/shp/cb_2024_us_state_500k.zip",
}


def fetch(name: str, url: str) -> dict[str, object]:
    """Download one source (skipped when present) and unpack it in its own directory."""
    folder = RAW / name
    folder.mkdir(parents=True, exist_ok=True)
    fname = "nation.csv" if name == "nid" else url.rsplit("/", 1)[1]
    path = folder / fname
    meta = folder / "_download.json"
    if not meta.exists():
        LOG.info("downloading %s", url)
        digest = hashlib.sha256()
        with requests.get(url, stream=True, timeout=120) as res:
            res.raise_for_status()
            with path.open("wb") as fh:
                for chunk in res.iter_content(1 << 20):
                    fh.write(chunk)
                    digest.update(chunk)
            info = {
                "url": url,
                "bytes": path.stat().st_size,
                "sha256": digest.hexdigest(),
                "last_modified": res.headers.get("Last-Modified"),
                "downloaded": date.today().isoformat(),
            }
        out = folder / "x"
        if path.suffix == ".7z":
            with py7zr.SevenZipFile(path) as z:
                z.extractall(out)
        elif path.suffix == ".zip":
            with zipfile.ZipFile(path) as z:
                z.extractall(out)
        meta.write_text(json.dumps(info, indent=1))
    return json.loads(meta.read_text())


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    # Four workers: parallel enough to be quick, light enough for public servers.
    with ProcessPoolExecutor(max_workers=4) as pool:
        manifest = dict(zip(SOURCES, pool.map(fetch, SOURCES.keys(), SOURCES.values())))
    (ROOT / "data" / "raw_manifest.json").write_text(json.dumps(manifest, indent=1))
    LOG.info("done: %d sources, %.0f MB", len(manifest), sum(int(m["bytes"]) for m in manifest.values()) / 1e6)


if __name__ == "__main__":
    main()
